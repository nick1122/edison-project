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
let outPaused = false;

function sendFrame(type, id, payload) {
  const len = payload ? payload.length : 0;
  const hdr = Buffer.allocUnsafe(9);
  hdr[0] = type;
  hdr.writeUInt32BE(id >>> 0, 1);
  hdr.writeUInt32BE(len >>> 0, 5);
  let ok = process.stdout.write(hdr);
  if (len > 0) ok = process.stdout.write(payload) && ok;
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

function closeConn(id, notify) {
  const s = conns.get(id);
  if (!s) return;
  conns.delete(id);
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
    const s = net.connect({ host: TARGET_HOST, port: TARGET_PORT });
    s.setNoDelay(true);
    s.setKeepAlive(true, 10000);
    conns.set(id, s);
    if (outPaused) { try { s.pause(); } catch (_) {} }
    s.on('data', (chunk) => {
      if (conns.get(id) !== s) return;
      for (let off = 0; off < chunk.length; off += 32768) {
        sendFrame(TYPE_DATA, id, chunk.subarray(off, Math.min(chunk.length, off + 32768)));
      }
    });
    s.on('end', () => {
      if (conns.get(id) === s) sendFrame(TYPE_EOF, id, null);
    });
    s.on('error', () => {
      closeConn(id, true);
    });
    s.on('close', () => {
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
      try { s.write(body); } catch (_) { closeConn(id, true); }
    }
  } else if (type === TYPE_EOF) {
    try { s.end(); } catch (_) { closeConn(id, true); }
  } else if (type === TYPE_CLOSE) {
    closeConn(id, false);
  }
}

let rxBuf = Buffer.alloc(0);
process.stdin.on('data', (chunk) => {
  rxBuf = rxBuf.length ? Buffer.concat([rxBuf, chunk]) : chunk;
  while (rxBuf.length >= 9) {
    const type = rxBuf[0];
    const id = rxBuf.readUInt32BE(1);
    const len = rxBuf.readUInt32BE(5);
    if (len > 1048576) { process.exit(2); }
    if (rxBuf.length < 9 + len) break;
    const body = len > 0 ? rxBuf.subarray(9, 9 + len) : null;
    rxBuf = rxBuf.subarray(9 + len);
    handleFrame(type, id, body);
  }
});

const shutdown = () => {
  for (const s of conns.values()) { try { s.destroy(); } catch (_) {} }
  conns.clear();
  process.exit(0);
};
process.stdin.on('end', shutdown);
process.stdin.on('close', shutdown);
process.stdout.on('error', shutdown);
process.on('uncaughtException', () => {});
