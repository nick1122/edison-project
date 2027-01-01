'use strict';
const net = require('net');
const TARGET_HOST = process.env.EDISON_RELAY_HOST || '127.0.0.1';
const TARGET_PORT = Number(process.env.EDISON_RELAY_PORT) || 38945;
const TYPE_OPEN = 0x4f;  // 'O'
const TYPE_DATA = 0x44;  // 'D'
const TYPE_EOF = 0x45;   // 'E'
const TYPE_CLOSE = 0x43; // 'C'
const TYPE_PING = 0x50;  // 'P'
const TYPE_PONG = 0x51;  // 'Q'

const conns = new Map();
const MAX_CONNS = 512;
const MAX_UPSTREAM_WBUF = 2 * 1024 * 1024;
const UPSTREAM_STALL_MS = 15000;
let outPaused = false;

function sendFrame(type, id, payload) {
  const len = payload ? payload.length : 0;
  const frame = Buffer.allocUnsafe(9 + len);
  frame[0] = type;
  frame.writeUInt32BE(id >>> 0, 1);
  frame.writeUInt32BE(len >>> 0, 5);
  if (len > 0) payload.copy(frame, 9);
  const ok = process.stdout.write(frame);
  if (!ok && !outPaused) {
    outPaused = true;
    for (const s of conns.values()) { try { s.pause(); } catch (_) {} }
  }
}

process.stdout.on('drain', () => {
  if (!outPaused) return;
  outPaused = false;
  for (const s of conns.values()) { try { s.resume(); } catch (_) {} }
});

function clearStallTimer(s) {
  if (s && s._edStallTimer) {
    clearTimeout(s._edStallTimer);
    s._edStallTimer = null;
  }
}

function closeConn(id, notify) {
  const s = conns.get(id);
  if (!s) return;
  conns.delete(id);
  clearStallTimer(s);
  try { s.destroy(); } catch (_) {}
  if (notify) sendFrame(TYPE_CLOSE, id, null);
}

function handleFrame(type, id, body) {
  if (type === TYPE_PING) {
    sendFrame(TYPE_PONG, id, null);
    return;
  }
  if (type === TYPE_OPEN) {
    closeConn(id, false);
    if (conns.size >= MAX_CONNS) { sendFrame(TYPE_CLOSE, id, null); return; }
    const s = net.connect({ host: TARGET_HOST, port: TARGET_PORT, allowHalfOpen: true });
    s._edRemoteEnd = false;
    s._edLocalEnd = false;
    s.setNoDelay(true);
    s.setKeepAlive(true, 10000);
    conns.set(id, s);
    if (outPaused) { try { s.pause(); } catch (_) {} }
    s.on('drain', () => clearStallTimer(s));
    s.on('data', (chunk) => {
      if (conns.get(id) !== s) return;
      for (let off = 0; off < chunk.length; off += 32768) {
        sendFrame(TYPE_DATA, id, chunk.subarray(off, Math.min(chunk.length, off + 32768)));
      }
    });
    s.on('end', () => {
      if (conns.get(id) !== s) return;
      s._edRemoteEnd = true;
      sendFrame(TYPE_EOF, id, null);
      if (s._edLocalEnd) {
        try { s.destroy(); } catch (_) {}
      }
    });
    s.on('error', () => {
      closeConn(id, true);
    });
    s.on('close', () => {
      clearStallTimer(s);
      if (conns.get(id) === s) {
        conns.delete(id);
        sendFrame(TYPE_CLOSE, id, null);
      }
    });
    return;
  }
  const s = conns.get(id);
  if (!s) return;
  if (type === TYPE_DATA) {
    if (body && body.length) {
      if (s.writableLength + body.length > MAX_UPSTREAM_WBUF) { closeConn(id, true); return; }
      try {
        if (!s.write(body) && s.writableLength > 524288 && !s._edStallTimer) {
          // Enforce per-connection drain timeout instead of pausing global stdin (which would starve PING/PONG)
          s._edStallTimer = setTimeout(() => {
            s._edStallTimer = null;
            if (conns.get(id) === s && s.writableLength > 524288) closeConn(id, true);
          }, UPSTREAM_STALL_MS);
          if (typeof s._edStallTimer.unref === 'function') s._edStallTimer.unref();
        }
      } catch (_) { closeConn(id, true); }
    }
  } else if (type === TYPE_EOF) {
    s._edLocalEnd = true;
    try { s.end(); } catch (_) { closeConn(id, true); }
    if (s._edRemoteEnd && s.writableLength === 0) {
      try { s.destroy(); } catch (_) {}
    }
  } else if (type === TYPE_CLOSE) {
    closeConn(id, false);
  }
}

let rxChunks = [];
let rxTotal = 0;
function peekHeader9() {
  if (rxTotal < 9) return null;
  if (rxChunks.length === 1) return rxChunks[0];
  const hdr = Buffer.allocUnsafe(9);
  let copied = 0;
  for (let i = 0; i < rxChunks.length && copied < 9; i++) {
    const c = rxChunks[i];
    const take = Math.min(9 - copied, c.length);
    c.copy(hdr, copied, 0, take);
    copied += take;
  }
  return hdr;
}
function compactRx() {
  if (rxChunks.length === 0) return Buffer.alloc(0);
  if (rxChunks.length === 1) return rxChunks[0];
  const merged = Buffer.concat(rxChunks, rxTotal);
  rxChunks = [merged];
  return merged;
}
process.stdin.on('data', (chunk) => {
  if (!chunk || !chunk.length) return;
  rxChunks.push(chunk);
  rxTotal += chunk.length;
  // Avoid O(N^2) Buffer.concat when a large frame spans many 64KB chunks:
  // peek 9-byte header first and only compact once a complete frame has arrived!
  const hdr = peekHeader9();
  if (!hdr) return;
  const firstLen = hdr.readUInt32BE(5);
  if (firstLen > 1048576) { process.exit(2); }
  if (rxTotal < 9 + firstLen) return;
  let rxBuf = compactRx();
  let off = 0;
  while (rxBuf.length - off >= 9) {
    const type = rxBuf[off];
    const id = rxBuf.readUInt32BE(off + 1);
    const len = rxBuf.readUInt32BE(off + 5);
    if (len > 1048576) { process.exit(2); }
    if (rxBuf.length - off < 9 + len) break;
    const body = len > 0 ? rxBuf.subarray(off + 9, off + 9 + len) : null;
    off += 9 + len;
    handleFrame(type, id, body);
  }
  if (off > 0) {
    const rem = rxBuf.subarray(off);
    rxChunks = rem.length ? [rem] : [];
    rxTotal = rem.length;
  }
});

const shutdown = (code = 0) => {
  for (const s of conns.values()) { try { s.destroy(); } catch (_) {} }
  conns.clear();
  process.exit(code);
};
process.stdin.on('end', () => shutdown(0));
process.stdin.on('close', () => shutdown(0));
process.stdout.on('error', () => shutdown(0));
process.on('uncaughtException', () => shutdown(1));
