'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const { compileFunction } = require('node:vm');

// Exercise the production scheduler with a deterministic clock and writable
// sockets. No network, production configuration or account state is loaded.
const source = readFileSync(join(__dirname, '..', 'server.js'), 'utf8');
function section(first, last) {
  const start = source.indexOf(first), end = source.indexOf(last, start);
  assert.ok(start >= 0 && end > start, first);
  return source.slice(start, end);
}
const scheduler = compileFunction([
  'let monitorPushTimer = null, monitorPushDueAt = 0;',
  'const remoteNodeStates = new Map(), wsEncodeFrame = (op, bytes) => bytes;',
  section('function wsSendRawFrame(', 'function wsSendText('),
  section('const nextMonitorPushAt =', 'const getSharedCoordChars ='),
  'return {scheduleMonitorBroadcast, broadcastMonitorSnapshotNow, wsSendRawFrame, attach(mc) {',
  section('const dropMon =', "socket.on('data'"),
  "mc.socket.on('close', dropMon); }};"
].join('\n'), ['monitorWsClients', 'monitorHeavyRevs', 'buildMonitorSnapshot']);

function fixture(t) {
  t.mock.timers.enable({apis:['setTimeout','Date'], now: 100000});
  const clients = new Set(), rev = { epoch:1, bagRev:1 };
  const builds = [];
  const api = scheduler(clients, new Map([['a', rev]]), (now, opts) => {
    builds.push(opts?.bridge ? 'bridge' : 'ui');
    if (opts?.bridge) opts.pendingCommit = {sentHeavy: new Map([['a',{...rev}]])};
    return {now, characters:[{tabId:'a',bagInv:{version:rev.bagRev}}]};
  });
  function client(isBridge = false, useDelta = true) {
    const socket = Object.assign(new EventEmitter(), {
      writable: true, destroyed: false, writableNeedDrain: false, writableLength: 0,
      frames: [],
      write(bytes) { this.frames.push(JSON.parse(bytes)); return !this.writableNeedDrain; },
      destroy() { this.destroyed = true; this.emit('close'); },
      release() { this.writableNeedDrain = false; this.writableLength = 0; this.emit('drain'); }
    });
    const mc = {socket, isBridge, useDelta, sentHeavy:new Map(), bagCatRev:-1};
    clients.add(mc);
    api.attach(mc);
    return mc;
  }
  return {api, rev, client, builds, clients, tick: ms => t.mock.timers.tick(ms)};
}

test('a blocked bridge coalesces bursts until drain and does not delay UI or control events', t => {
  const {api,rev,client,builds,tick} = fixture(t);
  const slow = client(true), ui = client();
  slow.socket.writableNeedDrain = true;
  api.scheduleMonitorBroadcast();
  tick(1);
  for (let i = 0; i < 25; i++) {
    rev.bagRev++;
    api.scheduleMonitorBroadcast(true);
    tick(20);
  }
  assert.ok(ui.socket.frames.length >= 2);
  assert.equal(builds.includes('bridge'), false);
  assert.equal(slow.socket.listenerCount('drain'), 1);
  assert.equal(slow.sentHeavy.size, 0);
  assert.equal(slow.pending, 2);
  assert.equal(api.wsSendRawFrame(slow.socket, Buffer.from('{"type":"pong"}')), true);
  assert.equal(slow.socket.frames[0].type, 'pong');
  slow.socket.release();
  tick(2);
  assert.equal(slow.socket.frames.length, 2);
  assert.equal(slow.socket.frames[1].characters[0].bagInv.version, 26);
  assert.equal(slow.sentHeavy.get('a').bagRev, 26);
  assert.equal(slow.pending, 0);
  assert.equal(slow.socket.listenerCount('drain'), 0);
});

test('a pending UI delta survives queue pressure and advances only after a successful send', t => {
  const {api,rev,client,builds,tick} = fixture(t);
  const mc = client();
  api.scheduleMonitorBroadcast();
  tick(1);
  assert.equal(mc.sentHeavy.get('a').bagRev, 1);
  rev.bagRev++;
  mc.socket.writableLength = 300000;
  api.scheduleMonitorBroadcast();
  tick(400);
  assert.equal(builds.length, 1);
  assert.equal(mc.sentHeavy.get('a').bagRev, 1);
  rev.bagRev++;
  mc.socket.release();
  tick(1);
  assert.equal(mc.socket.frames.length, 2);
  assert.equal(mc.socket.frames[1].characters[0].bagInv.version, 3);
  assert.equal(mc.sentHeavy.get('a').bagRev, 3);
  api.scheduleMonitorBroadcast();
  tick(400);
  assert.equal(mc.socket.frames[2].characters[0]._omit & 1, 1);
});

test('keepalive never serializes for blocked clients and the wait expires even under load', t => {
  const {api,client,builds,tick,clients} = fixture(t);
  const stuck = client(true), gone = client(false,false), overflow = client();
  stuck.socket.writableNeedDrain = true;
  gone.socket.writableLength = 300000;
  overflow.socket.writableLength = 4194305;
  api.broadcastMonitorSnapshotNow({keepaliveOnly:true});
  assert.equal(overflow.socket.destroyed, true);
  assert.equal(gone.socket.listenerCount('drain'), 1);
  gone.socket.destroy();
  assert.equal(gone.socket.listenerCount('drain'), 0);
  for (let i = 0; i < 10; i++) {
    api.scheduleMonitorBroadcast(true);
    tick(1000);
  }
  assert.equal(stuck.socket.destroyed, true);
  assert.equal(stuck.socket.listenerCount('drain'), 0);
  assert.equal(clients.size, 0);
  assert.deepEqual(builds, []);
});
