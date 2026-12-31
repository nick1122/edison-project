#!/usr/bin/perl
use strict;
use warnings;
use IO::Socket::INET;
use IO::Select;
use Socket qw(IPPROTO_TCP TCP_NODELAY);
use IPC::Open2;
use Fcntl qw(F_GETFL F_SETFL O_NONBLOCK);
use Errno qw(EAGAIN EWOULDBLOCK EINTR);
use POSIX qw(:sys_wait_h);

$SIG{PIPE} = 'IGNORE';

my $LISTEN_PORT = $ENV{EDISON_RELAY_LISTEN_PORT} || 38945;
my $WIN_NODE    = $ENV{EDISON_WIN_NODE} || '/mnt/c/Program Files/nodejs/node.exe';
my $WIN_SCRIPT  = $ENV{EDISON_WIN_SCRIPT} || 'wsl-mux-win.js';
my $MAX_CONNS   = 512;

sub set_nonblock {
    my ($fh) = @_;
    my $fl = fcntl($fh, F_GETFL, 0);
    return unless defined $fl;
    fcntl($fh, F_SETFL, $fl | O_NONBLOCK);
}

my $server = IO::Socket::INET->new(
    LocalAddr => '127.0.0.1',
    LocalPort => $LISTEN_PORT,
    Proto     => 'tcp',
    Listen    => 128,
    ReuseAddr => 1,
) or die "[wsl-mux] Cannot bind 127.0.0.1:$LISTEN_PORT: $!\n";
set_nonblock($server);

my $w_pid;
my ($w_out, $w_in);
my $w_wbuf = '';
my $w_rbuf = '';
my $w_last_rx = time();
my $w_last_ping = time();

my %conns;      # id => { sock, wbuf, eof_in, eof_out }
my %fd_to_id;   # fileno => id
my $next_id = 1;

sub queue_worker {
    my ($type, $id, $data) = @_;
    $data = '' unless defined $data;
    $w_wbuf .= pack('aNN', $type, $id, length($data)) . $data;
}

sub drop_conn {
    my ($id, $notify_worker) = @_;
    my $c = delete $conns{$id};
    return unless $c;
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
    if (defined $w_in)  { eval { close($w_in); };  $w_in  = undef; }
    if (defined $w_out) { eval { close($w_out); }; $w_out = undef; }
    if (defined $w_pid) {
        kill('TERM', $w_pid);
        waitpid($w_pid, WNOHANG);
        $w_pid = undef;
    }
    $w_wbuf = '';
    $w_rbuf = '';
}

sub spawn_worker {
    while (waitpid(-1, WNOHANG) > 0) {}
    $w_pid = open2($w_out, $w_in, $WIN_NODE, $WIN_SCRIPT);
    binmode($w_out);
    binmode($w_in);
    set_nonblock($w_out);
    set_nonblock($w_in);
    $w_wbuf = '';
    $w_rbuf = '';
    $w_last_rx = time();
    $w_last_ping = time();
    warn "[wsl-mux] spawned persistent Windows node worker pid=$w_pid listening 127.0.0.1:$LISTEN_PORT\n";
}

spawn_worker();

while (1) {
    if (!defined $w_pid) {
        select(undef, undef, undef, 0.4);
        eval { spawn_worker(); };
        if ($@) { warn "[wsl-mux] spawn failed: $@\n"; next; }
    }

    my $rset = IO::Select->new($server, $w_out);
    my $wset = IO::Select->new();
    $wset->add($w_in) if length($w_wbuf) > 0;

    for my $id (keys %conns) {
        my $c = $conns{$id};
        $rset->add($c->{sock}) if !$c->{eof_in} && length($w_wbuf) < 1048576;
        $wset->add($c->{sock}) if length($c->{wbuf}) > 0;
    }

    my ($rready, $wready) = IO::Select->select($rset, $wset, undef, 0.25);

    if ($rready) {
        for my $fh (@$rready) {
            if ($fh == $server) {
                while (my $client = $server->accept()) {
                    if (scalar(keys %conns) >= $MAX_CONNS) {
                        close($client);
                        next;
                    }
                    binmode($client);
                    set_nonblock($client);
                    eval { setsockopt($client, IPPROTO_TCP, TCP_NODELAY, 1); };
                    my $id = $next_id++;
                    $next_id = 1 if $next_id > 0x7fffffff;
                    $conns{$id} = { sock => $client, wbuf => '', eof_in => 0, eof_out => 0 };
                    $fd_to_id{fileno($client)} = $id;
                    queue_worker('O', $id, '');
                }
            } elsif (defined $w_out && $fh == $w_out) {
                my $buf = '';
                my $n = sysread($w_out, $buf, 65536);
                if (!defined $n) {
                    next if $! == EAGAIN || $! == EWOULDBLOCK || $! == EINTR;
                    reset_worker("worker read error: $!");
                    last;
                } elsif ($n == 0) {
                    reset_worker("worker EOF");
                    last;
                } else {
                    $w_last_rx = time();
                    $w_rbuf .= $buf;
                    while (length($w_rbuf) >= 9) {
                        my ($type, $id, $len) = unpack('aNN', substr($w_rbuf, 0, 9));
                        if ($len > 1048576) { reset_worker("bad frame len=$len"); last; }
                        last if length($w_rbuf) < 9 + $len;
                        my $body = $len > 0 ? substr($w_rbuf, 9, $len) : '';
                        substr($w_rbuf, 0, 9 + $len, '');
                        if ($type eq 'Q') {
                            # pong
                        } elsif (my $c = $conns{$id}) {
                            if ($type eq 'D') {
                                $c->{wbuf} .= $body;
                            } elsif ($type eq 'E') {
                                $c->{eof_out} = 1;
                                if (length($c->{wbuf}) == 0) {
                                    eval { shutdown($c->{sock}, 1); };
                                }
                            } elsif ($type eq 'C') {
                                drop_conn($id, 0);
                            }
                        }
                    }
                }
            } else {
                my $fn = fileno($fh);
                my $id = defined $fn ? $fd_to_id{$fn} : undef;
                next unless defined $id && exists $conns{$id};
                my $c = $conns{$id};
                my $buf = '';
                my $n = sysread($fh, $buf, 32768);
                if (!defined $n) {
                    next if $! == EAGAIN || $! == EWOULDBLOCK || $! == EINTR;
                    drop_conn($id, 1);
                } elsif ($n == 0) {
                    $c->{eof_in} = 1;
                    queue_worker('E', $id, '');
                    drop_conn($id, 0) if $c->{eof_out} && length($c->{wbuf}) == 0;
                } else {
                    queue_worker('D', $id, $buf);
                }
            }
        }
    }

    if (defined $w_pid && $wready) {
        for my $fh (@$wready) {
            if (defined $w_in && $fh == $w_in) {
                while (length($w_wbuf) > 0) {
                    my $n = syswrite($w_in, $w_wbuf, 65536);
                    if (!defined $n) {
                        last if $! == EAGAIN || $! == EWOULDBLOCK || $! == EINTR;
                        reset_worker("worker write error: $!");
                        last;
                    }
                    substr($w_wbuf, 0, $n, '');
                }
            } else {
                my $fn = fileno($fh);
                my $id = defined $fn ? $fd_to_id{$fn} : undef;
                next unless defined $id && exists $conns{$id};
                my $c = $conns{$id};
                while (length($c->{wbuf}) > 0) {
                    my $n = syswrite($fh, $c->{wbuf}, 65536);
                    if (!defined $n) {
                        last if $! == EAGAIN || $! == EWOULDBLOCK || $! == EINTR;
                        drop_conn($id, 1);
                        last;
                    }
                    substr($c->{wbuf}, 0, $n, '');
                }
                if (exists $conns{$id} && $c->{eof_out} && length($c->{wbuf}) == 0) {
                    eval { shutdown($c->{sock}, 1); };
                    drop_conn($id, 0) if $c->{eof_in};
                }
            }
        }
    }

    my $now = time();
    if (defined $w_pid) {
        if ($now - $w_last_ping >= 15) {
            $w_last_ping = $now;
            queue_worker('P', 0, '');
        }
        if ($now - $w_last_rx >= 45) {
            reset_worker("worker heartbeat timeout");
        } elsif (waitpid($w_pid, WNOHANG) > 0) {
            $w_pid = undef;
            reset_worker("worker exited");
        }
    }
}
