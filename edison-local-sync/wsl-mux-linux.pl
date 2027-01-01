#!/usr/bin/env perl
# Persistent multiplexed TCP proxy over a single Windows node.exe child process
# Eliminates WSL2->Windows per-request fork latency (~200-500ms -> ~1-3ms)
use strict;
use warnings;
use IO::Socket::INET;
use IO::Poll qw(POLLIN POLLOUT POLLHUP POLLERR);
use IPC::Open2;
use Fcntl qw(F_GETFL F_SETFL O_NONBLOCK);
use Socket qw(IPPROTO_TCP TCP_NODELAY SOL_SOCKET SO_KEEPALIVE);
use Errno qw(EAGAIN EWOULDBLOCK EINTR);
use POSIX qw(:sys_wait_h);

my $LISTEN_PORT = $ARGV[0] || 38945;
my $WIN_NODE    = $ARGV[1] || '/mnt/c/Program Files/nodejs/node.exe';
my $WIN_SCRIPT  = $ARGV[2] || 'E:\edisonProject\edison-local-sync\wsl-mux-win.js';

$SIG{PIPE} = 'IGNORE';

sub set_nonblock {
    my ($fh) = @_;
    my $flags = fcntl($fh, F_GETFL, 0) or return;
    fcntl($fh, F_SETFL, $flags | O_NONBLOCK);
}

my $server = IO::Socket::INET->new(
    LocalAddr => '127.0.0.1',
    LocalPort => $LISTEN_PORT,
    Proto     => 'tcp',
    Listen    => 256,
    ReuseAddr => 1,
) or die "[wsl-mux] cannot listen 127.0.0.1:$LISTEN_PORT: $!\n";
set_nonblock($server);

my $MAX_CONNS      = 512;
my $MAX_CONN_WBUF  = 4 * 1024 * 1024;
my $MAX_W_QUEUED   = 4 * 1024 * 1024;
my $HALF_CLOSE_TTL = 60;

my ($w_out, $w_in, $w_pid);
my $w_rbuf = '';
my $w_roff = 0;         # Read cursor into $w_rbuf to avoid per-frame front memmove
my $w_wbuf = '';        # Currently in-flight frame slice (never modified in front!)
my $w_woff = 0;         # Write cursor into $w_wbuf
my @w_hi_q = ();        # Priority control frames (PING) queued on frame boundaries
my @w_lo_q = ();        # Normal data/open/close frames
my $w_q_bytes = 0;      # Total queued bytes in @w_hi_q + @w_lo_q + remaining($w_wbuf)
my $w_last_rx = 0;
my $w_last_pong = 0;
my $w_ping_pending = 0;
my $w_last_ping = 0;

my %conns;      # id => { sock, wq, woff, wbytes, eof_in, eof_out, close_after_flush, half_at, in_rset, in_wset }
my %fd_to_id;   # fileno => id
my $next_id = 1;

my $poll = IO::Poll->new();
my $server_in_rset = 0;
my $w_in_in_wset = 0;
my $clients_reading = 1;

sub sync_fh_poll {
    my ($fh, $want_r, $want_w) = @_;
    return if !defined $fh;
    my $mask = 0;
    $mask |= POLLIN  if $want_r;
    $mask |= POLLOUT if $want_w;
    if ($mask) {
        $poll->mask($fh => $mask);
    } else {
        eval { $poll->remove($fh); };
    }
}

sub set_w_in_watch {
    my ($want) = @_;
    return if !defined $w_in;
    if ($want && !$w_in_in_wset) {
        $poll->mask($w_in => POLLOUT);
        $w_in_in_wset = 1;
    } elsif (!$want && $w_in_in_wset) {
        eval { $poll->remove($w_in); };
        $w_in_in_wset = 0;
    }
}

sub set_server_watch {
    my ($want) = @_;
    if ($want && !$server_in_rset) {
        $poll->mask($server => POLLIN);
        $server_in_rset = 1;
    } elsif (!$want && $server_in_rset) {
        eval { $poll->remove($server); };
        $server_in_rset = 0;
    }
}

sub sync_client_read_bp {
    my $want = ($w_q_bytes < 1048576) ? 1 : 0;
    return if $want == $clients_reading;
    $clients_reading = $want;
    for my $id (keys %conns) {
        my $c = $conns{$id};
        if ($want && !$c->{eof_in} && !$c->{in_rset}) {
            $c->{in_rset} = 1;
            sync_fh_poll($c->{sock}, $c->{in_rset}, $c->{in_wset});
        } elsif (!$want && $c->{in_rset}) {
            $c->{in_rset} = 0;
            sync_fh_poll($c->{sock}, $c->{in_rset}, $c->{in_wset});
        }
    }
}

sub queue_worker {
    my ($type, $id, $data, $priority) = @_;
    $data = '' unless defined $data;
    my $frame = pack('aNN', $type, $id, length($data)) . $data;
    if ($priority) {
        push @w_hi_q, $frame;
    } else {
        push @w_lo_q, $frame;
    }
    $w_q_bytes += length($frame);
    set_w_in_watch(1);
}

sub pull_next_wbuf {
    return if $w_woff < length($w_wbuf);
    $w_wbuf = '';
    $w_woff = 0;
    if (@w_hi_q) {
        $w_wbuf = shift @w_hi_q;
    } elsif (@w_lo_q) {
        $w_wbuf = shift @w_lo_q;
    }
}

sub enqueue_conn_data {
    my ($c, $body) = @_;
    my $blen = length($body);
    return unless $blen > 0;
    push @{ $c->{wq} }, $body;
    $c->{wbytes} += $blen;
    if (!$c->{in_wset}) {
        $c->{in_wset} = 1;
        sync_fh_poll($c->{sock}, $c->{in_rset}, $c->{in_wset});
    }
}

sub drop_conn {
    my ($id, $notify_worker) = @_;
    my $c = delete $conns{$id};
    return unless $c;
    if ($c->{in_rset} || $c->{in_wset}) {
        eval { $poll->remove($c->{sock}); };
        $c->{in_rset} = 0;
        $c->{in_wset} = 0;
    }
    my $fn = fileno($c->{sock});
    delete $fd_to_id{$fn} if defined $fn;
    eval { close($c->{sock}); };
    queue_worker('C', $id, '') if $notify_worker && defined $w_pid;
}

sub reset_worker {
    my ($reason) = @_;
    warn "[wsl-mux] resetting worker ($reason)\n";
    for my $id (keys %conns) {
        drop_conn($id, 0);
    }
    if (defined $w_in)  {
        if ($w_in_in_wset) { eval { $poll->remove($w_in); }; $w_in_in_wset = 0; }
        eval { close($w_in); };  $w_in  = undef;
    }
    if (defined $w_out) {
        eval { $poll->remove($w_out); };
        eval { close($w_out); }; $w_out = undef;
    }
    set_server_watch(0);
    if (defined $w_pid) {
        kill('TERM', $w_pid);
        my $reaped = 0;
        for (1..10) {
            if (waitpid($w_pid, WNOHANG) > 0) { $reaped = 1; last; }
            select(undef, undef, undef, 0.05);
        }
        if (!$reaped) {
            kill('KILL', $w_pid);
            # Bounded non-blocking reap so a D-state WSL interop child never wedges the mux forever
            for (1..6) {
                last if waitpid($w_pid, WNOHANG) > 0;
                select(undef, undef, undef, 0.05);
            }
        }
        $w_pid = undef;
    }
    $w_wbuf = '';
    $w_woff = 0;
    $w_rbuf = '';
    $w_roff = 0;
    @w_hi_q = ();
    @w_lo_q = ();
    $w_q_bytes = 0;
    $clients_reading = 1;
}

$SIG{TERM} = $SIG{INT} = sub { reset_worker('signal'); exit(0); };

sub spawn_worker {
    while (waitpid(-1, WNOHANG) > 0) {}
    $w_pid = open2($w_out, $w_in, $WIN_NODE, $WIN_SCRIPT);
    binmode($w_out);
    binmode($w_in);
    set_nonblock($w_out);
    set_nonblock($w_in);
    $poll = IO::Poll->new();
    $poll->mask($w_out => POLLIN);
    $server_in_rset = 0;
    $w_in_in_wset = 0;
    $clients_reading = 1;
    $w_wbuf = '';
    $w_woff = 0;
    $w_rbuf = '';
    $w_roff = 0;
    @w_hi_q = ();
    @w_lo_q = ();
    $w_q_bytes = 0;
    $w_last_rx = time();
    $w_last_pong = time();
    $w_ping_pending = 0;
    $w_last_ping = time();
    warn "[wsl-mux] spawned persistent Windows node worker pid=$w_pid listening 127.0.0.1:$LISTEN_PORT\n";
}

eval { spawn_worker(); };
warn "[wsl-mux] initial spawn failed: $@\n" if $@;

while (1) {
    if (!defined $w_pid) {
        select(undef, undef, undef, 0.4);
        eval { spawn_worker(); };
        if ($@) { warn "[wsl-mux] spawn failed: $@\n"; next; }
    }

    pull_next_wbuf();
    my $can_accept = ($w_q_bytes < $MAX_W_QUEUED && scalar(keys %conns) < $MAX_CONNS) ? 1 : 0;
    set_server_watch($can_accept);
    set_w_in_watch(($w_woff < length($w_wbuf)) ? 1 : 0);
    sync_client_read_bp();

    my $nready = $poll->poll(0.25);
    my @rready = $nready > 0 ? $poll->handles(POLLIN | POLLHUP | POLLERR) : ();
    my @wready = $nready > 0 ? $poll->handles(POLLOUT) : ();

    if (@rready) {
        RREADY: for my $fh (@rready) {
            if ($fh == $server) {
                next RREADY unless defined $w_pid;
                while ($w_q_bytes < $MAX_W_QUEUED && scalar(keys %conns) < $MAX_CONNS && (my $client = $server->accept())) {
                    binmode($client);
                    set_nonblock($client);
                    eval { setsockopt($client, IPPROTO_TCP, TCP_NODELAY, 1); };
                    eval { setsockopt($client, SOL_SOCKET, SO_KEEPALIVE, 1); };
                    my $id = $next_id++;
                    $next_id = 1 if $next_id > 0x7fffffff;
                    my $add_r = $clients_reading ? 1 : 0;
                    $poll->mask($client => POLLIN) if $add_r;
                    $conns{$id} = { sock => $client, wq => [], woff => 0, wbytes => 0, eof_in => 0, eof_out => 0, close_after_flush => 0, half_at => 0, in_rset => $add_r, in_wset => 0 };
                    $fd_to_id{fileno($client)} = $id;
                    queue_worker('O', $id, '');
                }
            } elsif (defined $w_out && $fh == $w_out) {
                for (my $reads = 0; $reads < 8 && defined $w_out; $reads++) {
                    my $buf = '';
                    my $n = sysread($w_out, $buf, 65536);
                    if (!defined $n) {
                        last if $! == EAGAIN || $! == EWOULDBLOCK || $! == EINTR;
                        reset_worker("worker read error: $!");
                        last RREADY;
                    } elsif ($n == 0) {
                        reset_worker("worker EOF");
                        last RREADY;
                    } else {
                        $w_last_rx = time();
                        $w_rbuf .= $buf;
                        my $rlen = length($w_rbuf);
                        while (($rlen - $w_roff) >= 9) {
                            my ($type, $id, $len) = unpack('aNN', substr($w_rbuf, $w_roff, 9));
                            if ($len > 1048576) { reset_worker("bad frame len=$len"); last RREADY; }
                            last if ($rlen - $w_roff) < 9 + $len;
                            my $body = $len > 0 ? substr($w_rbuf, $w_roff + 9, $len) : '';
                            $w_roff += 9 + $len;
                            if ($type eq 'Q') {
                                $w_ping_pending = 0;
                                $w_last_pong = time();
                            } elsif (my $c = $conns{$id}) {
                                if ($type eq 'D') {
                                    if ($c->{wbytes} + length($body) > $MAX_CONN_WBUF) {
                                        drop_conn($id, 1);
                                    } else {
                                        enqueue_conn_data($c, $body);
                                    }
                                } elsif ($type eq 'E') {
                                    $c->{eof_out} = 1;
                                    $c->{half_at} ||= time();
                                    if ($c->{wbytes} == 0) {
                                        eval { shutdown($c->{sock}, 1); };
                                        drop_conn($id, 0) if $c->{eof_in};
                                    }
                                } elsif ($type eq 'C') {
                                    if ($c->{wbytes} > 0) {
                                        $c->{eof_out} = 1;
                                        $c->{close_after_flush} = 1;
                                        $c->{half_at} ||= time();
                                    } else {
                                        drop_conn($id, 0);
                                    }
                                }
                            }
                        }
                        if ($w_roff >= $rlen) {
                            $w_rbuf = '';
                            $w_roff = 0;
                        } elsif ($w_roff >= 65536) {
                            $w_rbuf = substr($w_rbuf, $w_roff);
                            $w_roff = 0;
                        }
                        last if $n < 65536;
                    }
                }
            } else {
                my $fn = fileno($fh);
                my $id = defined $fn ? $fd_to_id{$fn} : undef;
                next unless defined $id && exists $conns{$id};
                my $c = $conns{$id};
                for (my $reads = 0; $reads < 6 && exists $conns{$id} && $w_q_bytes < 1048576; $reads++) {
                    my $buf = '';
                    my $n = sysread($fh, $buf, 32768);
                    if (!defined $n) {
                        last if $! == EAGAIN || $! == EWOULDBLOCK || $! == EINTR;
                        drop_conn($id, 1);
                        last;
                    } elsif ($n == 0) {
                        $c->{eof_in} = 1;
                        if ($c->{in_rset}) { $c->{in_rset} = 0; sync_fh_poll($c->{sock}, $c->{in_rset}, $c->{in_wset}); }
                        $c->{half_at} ||= time();
                        queue_worker('E', $id, '');
                        drop_conn($id, 0) if $c->{eof_out} && $c->{wbytes} == 0;
                        last;
                    } else {
                        queue_worker('D', $id, $buf);
                        last if $n < 32768;
                    }
                }
            }
        }
    }

    if (defined $w_pid && @wready) {
        for my $fh (@wready) {
            if (defined $w_in && $fh == $w_in) {
                pull_next_wbuf();
                while ($w_woff < length($w_wbuf)) {
                    my $rem = length($w_wbuf) - $w_woff;
                    my $chunk_len = $rem > 65536 ? 65536 : $rem;
                    my $n = syswrite($w_in, $w_wbuf, $chunk_len, $w_woff);
                    if (!defined $n) {
                        last if $! == EAGAIN || $! == EWOULDBLOCK || $! == EINTR;
                        reset_worker("worker write error: $!");
                        last;
                    }
                    last if $n == 0;
                    $w_woff += $n;
                    $w_q_bytes -= $n;
                    $w_q_bytes = 0 if $w_q_bytes < 0;
                    pull_next_wbuf() if $w_woff >= length($w_wbuf);
                }
            } else {
                my $fn = fileno($fh);
                my $id = defined $fn ? $fd_to_id{$fn} : undef;
                next unless defined $id && exists $conns{$id};
                my $c = $conns{$id};
                while ($c->{wbytes} > 0 && @{ $c->{wq} }) {
                    my $head = $c->{wq}[0];
                    my $rem = length($head) - $c->{woff};
                    my $chunk_len = $rem > 65536 ? 65536 : $rem;
                    my $n = syswrite($fh, $head, $chunk_len, $c->{woff});
                    if (!defined $n) {
                        last if $! == EAGAIN || $! == EWOULDBLOCK || $! == EINTR;
                        drop_conn($id, 1);
                        last;
                    }
                    last if $n == 0;
                    $c->{woff} += $n;
                    $c->{wbytes} -= $n;
                    $c->{wbytes} = 0 if $c->{wbytes} < 0;
                    if ($c->{woff} >= length($head)) {
                        shift @{ $c->{wq} };
                        $c->{woff} = 0;
                    }
                }
                if (exists $conns{$id} && $c->{wbytes} == 0) {
                    if ($c->{in_wset}) { $c->{in_wset} = 0; sync_fh_poll($c->{sock}, $c->{in_rset}, $c->{in_wset}); }
                    if ($c->{eof_out}) {
                        eval { shutdown($c->{sock}, 1); };
                        drop_conn($id, 0) if $c->{eof_in} || $c->{close_after_flush};
                    }
                }
            }
        }
    }

    my $now = time();
    for my $id (keys %conns) {
        my $c = $conns{$id};
        if ($c->{half_at} && ($now - $c->{half_at}) >= $HALF_CLOSE_TTL) {
            drop_conn($id, 1);
        }
    }
    if (defined $w_pid) {
        if ($now - $w_last_ping >= 15) {
            $w_last_ping = $now;
            $w_ping_pending = 1;
            queue_worker('P', 0, '', 1);
        }
        if (($now - $w_last_rx >= 45) || ($w_ping_pending && ($now - $w_last_pong) >= 45)) {
            reset_worker("worker heartbeat timeout");
        } elsif (waitpid($w_pid, WNOHANG) > 0) {
            $w_pid = undef;
            reset_worker("worker exited");
        }
    }
}
