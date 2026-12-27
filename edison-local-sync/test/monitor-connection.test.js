'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { once } = require('node:events');
const { setTimeout: delay, setImmediate: flush } = require('node:timers/promises');
const { startServer } = require('../server');
const request = globalThis.fetch;

// Only loopback servers, ephemeral ports, generated tokens and test rosters.
async function host(t, id, nodes = []) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'edison-bridge-'));
  fs.writeFileSync(path.join(dir, 'chrome-shortcuts.json'), '{"accounts":[{"account":"fixture"}]}');
  fs.writeFileSync(path.join(dir, 'remote-nodes.json'), JSON.stringify({ nodes }));
  const instance = startServer({ dataDir: dir, port: 0, quiet: true, disableExternalIpProbe: true });
  t.after(async () => {
    await new Promise(resolve => instance.shutdown(resolve));
    fs.rmSync(dir, { recursive: true, force: true });
  });
  await once(instance.server, 'listening');
  const url = 'http://127.0.0.1:' + instance.server.address().port;
  const token = instance.keys.token;
  const api = async (route, body) => {
    const response = await request(url + '/api/monitor/' + route, {
      method: body === undefined ? 'GET' : 'POST',
      headers: { 'X-Edison-Token': token, 'Content-Type': 'application/json' },
      body: JSON.stringify(body)
    });
    return response.json();
  };
  return {
    cfg: { id, url, token }, api, snapshot: () => api('snapshot'),
    report: extra => api('report', sample(extra)),
    control: targets => api('control', { action: 'ping-title', targets, humanStagger: false })
  };
}
const sample = extra => ({
  type: 'telemetry', server: 's2', tabId: 'tab', charId: 1, charName: '角色', hp: 100,
  inWorld: true, controlCapable: true, ...extra
});
async function waitUntil(read, check) {
  for (let i = 0; i < 100; i++) {
    const value = await read();
    if (check(value)) return value;
    await delay(35);
  }
  assert.fail('timed out waiting for the local bridge');
}

test('late telemetry and bye do not regress, revive, or drain another report’s commands', async t => {
  const a = await host(t, 'a');
  const first = await a.report({ reportSeq: 10, nativeAuto: { test: 1 } });
  assert.ok(first.bootId);
  assert.equal(first.bootId, (await a.snapshot()).bootId);
  assert.equal((await a.control(['tab'])).dispatchedCount, 1);
  for (const extra of [{ reportSeq: 9, hp: 1 }, { reportSeq: 10 }, { type: 'telemetry-bye', reportSeq: 7 }, {}]) {
    const r = await a.report(extra);
    assert.equal(r.ignored, true);
    assert.deepEqual(r.commands, []);
  }
  assert.equal((await a.snapshot()).characters[0].hp, 100);
  assert.equal((await a.report({ reportSeq: 11 })).commands.length, 1);
  assert.equal((await a.report({ reportSeq: 12 })).commands.length, 0);
  assert.equal((await a.report({ reportSeq: 12.1 })).error, 'INVALID_REPORT_SEQ');
  await a.control(['tab']);
  const next = await a.report({ charId: 2, reportSeq: 13 });
  assert.deepEqual(next.commands, []);
  assert.equal((await a.snapshot()).characters[0].nativeAuto, null);
  await a.report({ type: 'telemetry-bye', reportSeq: 15 });
  assert.equal((await a.report({ reportSeq: 14 })).ignored, true);
  assert.equal((await a.snapshot()).characters.length, 0);
  assert.equal((await a.report({ reportSeq: 16 })).ok, true);
  assert.equal((await a.report({ tabId: 'legacy', charId: 3 })).ok, true);
  assert.equal((await a.snapshot()).characters.length, 2);
});

test('a real tab socket cannot use another tab or keep stale telemetry alive with ping', async t => {
  t.mock.timers.enable({ apis: ['Date', 'setInterval'], now: Date.now() });
  const a = await host(t, 'a');
  await a.report({ reportSeq: 1 });
  await a.control(['tab']);
  const ws = new WebSocket(a.cfg.url.replace('http:', 'ws:') + '/api/squad/ws?mode=monitor&tabId=tab&tk=' + a.cfg.token);
  const received = [];
  ws.addEventListener('message', e => received.push(JSON.parse(e.data)));
  const send = data => ws.send(JSON.stringify(data));
  const ping = async () => {
    const n = received.length;
    send({ type: 'ping', keepalive: true });
    await waitUntil(() => received.slice(n), list => list.some(m => m.type === 'pong'));
  };
  await waitUntil(() => received, list => list[0]?.type === 'welcome');
  send(sample({ tabId: 'other', reportSeq: 9 }));
  send(sample({ charId: 2, reportSeq: 2 }));
  await ping();
  assert.equal(received.some(m => m.type === 'monitor-cmd'), false);
  assert.deepEqual((await a.snapshot()).characters.map(c => c.charKey), ['s2:2']);
  assert.equal((await a.control(['tab'])).dispatched[0].via, 'ws');
  t.mock.timers.setTime(Date.now() + 31000);
  await ping();
  const c = (await a.snapshot()).characters[0];
  assert.equal(c.ageMs, 31000);
  assert.equal(c.online, false);
  assert.equal(received.filter(m => m.type === 'monitor-cmd').length, 1);
  ws.close();
});

test('three hosts with identical tab and character IDs are isolated, including nested bulk controls', async t => {
  const leaf = await host(t, 'leaf');
  await leaf.report({ hp: 3 });
  const a = await host(t, 'a', [leaf.cfg]);
  const b = await host(t, 'b');
  await a.report({ hp: 1 });
  await b.report({ hp: 2 });
  await waitUntil(a.snapshot, s => s.characters.length === 2);
  const hub = await host(t, 'hub', [a.cfg, b.cfg]);
  await hub.report({ hp: 0 });
  const snap = await waitUntil(hub.snapshot, s => s.serverStats.remoteNodes.every(n => n.transport === 'ws'));
  assert.deepEqual(Object.fromEntries(snap.characters.map(c => [c.tabId, c.hp])), {
    tab: 0, 'remote:a:tab': 1, 'remote:b:tab': 2
  });
  assert.equal(snap.characters.length, 3);
  assert.equal((await hub.control(['remote:b:s2:1'])).dispatchedCount, 1);
  for (const h of [a, b, leaf, hub]) assert.equal((await h.report({})).commands.length, h === b ? 1 : 0);
  const batch = await hub.control('all');
  assert.equal(batch.dispatchedCount, 3);
  for (const h of [a, b, leaf, hub]) assert.equal((await h.report({})).commands.length, h === leaf ? 0 : 1);
  const reboot = await hub.api('system/action', { action: 'reconnect-node', nodeId: 'a', restartSsh: false });
  assert.equal(reboot.reconnected, 1);
  const after = await waitUntil(hub.snapshot, s => s.serverStats.remoteNodes.every(n => n.connected));
  assert.deepEqual(after.serverStats.remoteNodes.map(n => n.wsReconnects), [1, 0]);
});

// Exercise the real server and its timers while isolating the upstream link.
// close() deliberately emits no event, like a half-open socket.
async function simulatedBridge(t, upstream, config = {}) {
  // Allow Undici to dispose the preceding loopback server's parser timers
  // before Node's next mock timer queue starts reusing their positions.
  for (let i = 0; i < 4; i++) await flush();
  const sockets = [];
  const RealWS = globalThis.WebSocket;
  class Socket {
    constructor() { this.readyState = 0; this.sent = []; sockets.push(this); }
    open() { this.readyState = 1; this.onopen(); }
    receive(msg) { this.onmessage({ data: JSON.stringify(msg) }); }
    send(data) { this.sent.push(JSON.parse(data).type); }
    close() { this.readyState = 3; }
  }
  globalThis.WebSocket = Socket;
  t.after(() => { globalThis.WebSocket = RealWS; });
  t.mock.method(globalThis, 'fetch', async (url, opts) => {
    assert.ok(url.startsWith('http://127.0.0.1:38947/'));
    return upstream(url, opts);
  });
  t.mock.timers.enable({ apis: ['Date', 'setInterval', 'setTimeout'], now: Date.now() });
  const hub = await host(t, 'hub', [{ id: 'a', localPort: 38947, token: 'fixture', ...config }]);
  const advance = async ms => {
    while (ms > 0) {
      const dt = Math.min(250, ms);
      t.mock.timers.tick(dt);
      ms -= dt;
      await flush();
    }
  };
  const status = async () => (await hub.snapshot()).serverStats.remoteNodes[0];
  return { ...hub, sockets, advance, status };
}
const frame = (hp, extra) => ({
  type: 'snapshot', ok: true, bootId: 'boot', now: Date.now(),
  characters: [{ ...sample({ hp }), charKey: 's2:1', ageMs: 25, online: true, ...extra }]
});

test('a late HTTP body cannot overwrite recovered WS or its delta baseline', async t => {
  let finish, signal;
  const hub = await simulatedBridge(t, async (url, opts) => {
    signal = opts.signal;
    return { ok: true, text: () => new Promise(resolve => { finish = resolve; }) };
  });
  const ws = hub.sockets[0];
  ws.open();
  await hub.advance(3300);
  assert.ok(signal);
  assert.equal((await hub.status()).connected, false);
  ws.receive(frame(90, { nativeAuto: { version: 2 } }));
  assert.equal(signal.aborted, true);
  finish(JSON.stringify(frame(80, { nativeAuto: { version: 1 } })));
  await flush();
  assert.equal((await hub.snapshot()).characters[0].hp, 90);
  ws.receive(frame(95, { _omit: 2 }));
  assert.equal((await hub.snapshot()).characters[0].nativeAuto.version, 2);
  ws.receive(frame(10, { charKey: 's2:2', _omit: 2 }));
  ws.receive(frame(11, { charKey: 's2:2', _omit: 2 }));
  assert.equal(ws.sent.filter(s => s === 'refresh').length, 1);
  assert.equal((await hub.snapshot()).characters[0].hp, 95);
  ws.receive({ ...frame(99, { charKey: 's2:2' }), bootId: 'new', now: 10 });
  const c = (await hub.snapshot()).characters[0];
  assert.equal(c.charKey, 'remote:a:s2:2');
  assert.equal(c.nativeAuto, undefined);
});

test('working HTTP cannot hide missing WS pongs or reset the reconnect deadline', async t => {
  let calls = 0;
  const hub = await simulatedBridge(t, async () => {
    calls++;
    return new Response(JSON.stringify(frame(22)));
  });
  const ws = hub.sockets[0];
  ws.open();
  ws.receive(frame(11));
  const oldMessage = ws.onmessage;
  await hub.advance(7000);
  assert.equal(calls, 0);
  await hub.advance(3000);
  assert.equal((await hub.status()).transport, 'http');
  await hub.advance(5000);
  assert.equal(ws.readyState, 3);
  assert.equal(ws.sent.filter(s => s === 'ping').length, 1);
  assert.equal(hub.sockets.length, 2);
  hub.sockets[1].open();
  hub.sockets[1].receive(frame(33));
  oldMessage({ data: JSON.stringify(frame(44)) });
  assert.equal((await hub.snapshot()).characters[0].hp, 33);
  assert.equal((await hub.status()).transport, 'ws');
});

test('pong and health checks cannot renew stale rows or enable dispatch', async t => {
  const hub = await simulatedBridge(t, async url => {
    if (url.endsWith('/api/health')) return new Response('{}');
    return new Response('unavailable', { status: 503 });
  });
  const ws = hub.sockets[0];
  ws.open();
  ws.receive(frame(55));
  for (let i = 0; i < 4; i++) {
    await hub.advance(3500);
    ws.receive({ type: 'pong' });
  }
  assert.equal((await hub.api('system/action', { action: 'ping-nodes' })).results[0].ok, true);
  const stale = (await hub.snapshot()).characters[0];
  assert.equal(stale.online, false);
  assert.equal(stale.controlCapable, false);
  assert.equal(stale.ageMs, 14025);
  assert.equal((await hub.control(['remote:a:tab'])).error, 'REMOTE_OFFLINE');
  await hub.advance(4800);
  assert.equal(ws.readyState, 3);
  assert.equal(hub.sockets.length, 2);
  await hub.advance(8000);
  assert.equal(hub.sockets[1].readyState, 3);
  assert.ok(hub.sockets.length >= 3);
  await hub.advance(70000);
  assert.equal((await hub.snapshot()).characters.length, 0);
});

test('empty snapshots keep rows visible briefly without extending online status', async t => {
  const hub = await simulatedBridge(t, async () => new Response('{}'));
  const ws = hub.sockets[0];
  ws.open();
  ws.receive(frame(55));
  const empty = () => ws.receive({ ...frame(0), characters: [] });
  empty();
  const c = (await hub.snapshot()).characters[0];
  assert.equal(c.stale, true);
  assert.equal(c.online, false);
  assert.equal((await hub.status()).connected, true);
  empty(); empty(); empty();
  assert.equal((await hub.snapshot()).characters.length, 0);
});

test('a burst reaches both delta subscribers without waiting for a keepalive or losing the last row', async t => {
  // Disable periodic keepalives so only the actual push scheduler can pass.
  t.mock.timers.enable({ apis: ['setInterval'] });
  const a = await host(t, 'a');
  await a.report({ nativeAuto: { slot: 1 } });
  const streams = ['', '&role=bridge'].map(role => {
    const ws = new WebSocket(a.cfg.url.replace('http:', 'ws:') + '/api/monitor/ws?delta=1&tk=' + a.cfg.token + role);
    const frames = [];
    ws.addEventListener('message', e => frames.push(JSON.parse(e.data)));
    return { ws, frames };
  });
  await waitUntil(() => streams, list => list.every(s => s.frames.length));
  const burst = Array.from({ length: 16 }, (_, i) => a.report({ reportSeq: i + 1, hp: i + 1 }));
  await Promise.all(burst);
  await waitUntil(() => streams, list => list.every(s => s.frames.at(-1).characters[0].hp === 16));
  for (const { frames } of streams) {
    assert.equal(frames[0].characters[0].nativeAuto.slot, 1);
    assert.ok(frames.at(-1).characters[0]._omit & 2);
    assert.ok(frames.length < burst.length);
  }
  await a.report({ reportSeq: 17, charId: 2, nativeAuto: { slot: 2 } });
  await waitUntil(() => streams, list => list.every(s => s.frames.at(-1).characters[0].charKey === 's2:2'));
  for (const { ws, frames } of streams) {
    assert.equal(frames.at(-1).characters[0].nativeAuto.slot, 2);
    ws.close();
  }
});

test('bridge events reach the local UI once and are not echoed to monitoring peers', async t => {
  const a = await host(t, 'a');
  const hub = await host(t, 'hub', [a.cfg]);
  await waitUntil(hub.snapshot, s => s.serverStats.remoteNodes[0].connected);
  const watchers = ['', '&role=bridge'].map(role => {
    const ws = new WebSocket(hub.cfg.url.replace('http:', 'ws:') + '/api/monitor/ws?tk=' + hub.cfg.token + role);
    const messages = [];
    ws.addEventListener('message', e => messages.push(JSON.parse(e.data)));
    return { ws, messages };
  });
  await waitUntil(() => watchers, list => list.every(w => w.messages.length));
  await a.api('ack', { action: 'ping-title', tabId: 'tab', cmdId: 'ack-1', ok: true });
  await waitUntil(() => watchers[0].messages, list => list.some(m => m.type === 'control-ack'));
  for (const w of watchers) w.ws.send('{"type":"ping"}');
  await waitUntil(() => watchers, list => list.every(w => w.messages.some(m => m.type === 'pong')));
  assert.deepEqual(watchers[0].messages.filter(m => m.cmdId === 'ack-1').map(m => m.tabId), ['remote:a:tab']);
  assert.equal(watchers[1].messages.filter(m => m.cmdId === 'ack-1').length, 0);
  for (const w of watchers) w.ws.close();
});

test('replayed frames and delayed frames from a previous boot do not refresh the new roster', async t => {
  const hub = await simulatedBridge(t, async () => new Response('{}'));
  const ws = hub.sockets[0];
  ws.open();
  const old = frame(1);
  const reboot = { ...frame(2), now: 20, bootId: 'reboot' };
  ws.receive(old);
  ws.receive(reboot);
  ws.receive(old);
  assert.equal((await hub.snapshot()).characters[0].hp, 2);
  for (let i = 0; i < 5; i++) {
    await hub.advance(2500);
    ws.receive({ type: 'pong' });
    ws.receive(reboot);
  }
  const row = (await hub.snapshot()).characters[0];
  assert.equal(row.online, false);
  assert.equal(row.ageMs, 12525);
  assert.equal(row.updatedAt, Date.now() - 12525);
  ws.receive({ ...reboot, now: 50 });
  assert.equal((await hub.snapshot()).characters[0].online, true);
});

test('three upstreams keep 72 independently addressed characters current during concurrent report bursts', async t => {
  const hosts = await Promise.all(['east', 'west', 'north'].map(id => host(t, id)));
  const tabs = Array.from({ length: 24 }, (_, i) => ({ tabId: 'tab' + i, charId: i + 1, charName: '角色' + i }));
  const send = seq => Promise.all(hosts.map(async (h, n) => {
    for (let i = 0; i < tabs.length; i += 8) {
      const replies = await Promise.all(tabs.slice(i, i + 8).map(c => h.report({
        ...c, reportSeq: seq, hp: seq * 100 + 30 * n + c.charId,
        ...(seq === 1 ? { nativeAuto: { host: h.cfg.id, id: c.charId } } : {})
      })));
      assert.ok(replies.every(r => r.ok && !r.ignored));
    }
  }));
  await send(1);
  const hub = await host(t, 'hub', hosts.map(h => h.cfg));
  await waitUntil(hub.snapshot, snap => snap.characters.length === 72);
  await send(2);
  await send(3);
  const snap = await waitUntil(hub.snapshot, s => s.characters.length === 72 && s.characters.every(c => c.hp > 300));
  assert.equal(new Set(snap.characters.map(c => c.tabId)).size, 72);
  assert.equal(snap.summary.onlineCount, 72);
  for (const c of snap.characters) {
    const n = hosts.findIndex(h => h.cfg.id === c.remoteNodeId);
    assert.ok(n >= 0);
    assert.equal(c.hp, 300 + n * 30 + c.charId);
    assert.deepEqual(c.nativeAuto, { host: c.remoteNodeId, id: c.charId });
  }
});

test('SSH retries an error without exit, keeps a healthy tunnel during WS failures and ignores old probes', async t => {
  const { EventEmitter } = require('node:events');
  const procs = [];
  t.mock.method(require('node:child_process'), 'spawn', command => {
    assert.equal(command, 'ssh');
    const proc = Object.assign(new EventEmitter(), {
      pid: procs.length ? 100 + procs.length : undefined,
      kill() { this.killed = true; }
    });
    procs.push(proc);
    if (!proc.pid) queueMicrotask(() => proc.emit('error', new Error('spawn failed')));
    return proc;
  });
  const net = require('node:net');
  const realConnect = net.connect;
  let holdNext = false;
  let release;
  t.mock.method(net, 'connect', function (options, ...args) {
    if (options?.port !== 38947) return realConnect.call(this, options, ...args);
    const probe = Object.assign(new EventEmitter(), { destroy() {} });
    if (holdNext) {
      holdNext = false;
      release = () => probe.emit('error', new Error('old port unavailable'));
    } else queueMicrotask(() => probe.emit('connect'));
    return probe;
  });
  const hub = await simulatedBridge(t, async url => new Response(
    JSON.stringify(url.endsWith('/api/health') ? { ok: true } : frame(80))
  ), { ssh: { host: 'fixture.invalid' } });
  await hub.advance(5000);
  assert.equal(procs.length, 2);
  assert.equal((await hub.status()).sshReconnects, 1);
  // Never open the sockets. All WS handshakes time out but HTTP is working.
  await hub.advance(57000);
  assert.ok(hub.sockets.length >= 5);
  assert.equal((await hub.status()).transport, 'http');
  assert.equal(procs.length, 2);
  assert.equal(procs[1].killed, undefined);
  holdNext = true;
  const restart = () => hub.api('system/action', { action: 'reconnect-node', nodeId: 'a', restartSsh: true });
  assert.equal((await restart()).reconnected, 1);
  assert.equal((await restart()).reconnected, 1);
  const latest = hub.sockets.at(-1);
  latest.open();
  latest.receive(frame(99));
  release();
  await hub.advance(1000);
  assert.equal(hub.sockets.at(-1), latest);
  assert.equal(latest.readyState, 1);
  assert.equal((await hub.status()).transport, 'ws');
  assert.equal(procs.length, 4);
});

// The upstream sends sparse row updates only after explicit negotiation.
test('compact bridge rejects a gap and wrong identity, then accepts a fresh baseline', async t => {
  const hub = await simulatedBridge(t, async () => new Response('{}'));
  const ws = hub.sockets[0];
  ws.open();
  ws.receive({ ...frame(10, { _rev: 1, nativeAuto: { live: true }, loginStatus: 'ok' }), compact: 1 });
  await hub.advance(20);
  const delta = (base, extra = {}) => ({
    type: 'snapshot', bootId: 'boot', now: Date.now(), compact: 1,
    characters: [{ tabId: 'tab', charKey: 's2:1', hp: 2, _omit: 15, _base: base, _rev: base+1, ...extra }]
  });
  ws.receive(delta(1, { _drop: ['loginStatus'] }));
  let c = (await hub.snapshot()).characters[0];
  assert.equal(c.hp, 2);
  assert.equal(c.loginStatus, undefined);
  assert.deepEqual(c.nativeAuto, { live: true });
  assert.equal(c._rev, undefined);
  await hub.advance(20);
  ws.receive(delta(3, { hp: 1 }));
  ws.receive(delta(2, { hp: 1, charKey: 's2:2' }));
  assert.equal(ws.sent.filter(s => s === 'refresh').length, 1);
  assert.equal((await hub.snapshot()).characters[0].hp, 2);
  ws.receive({ ...frame(90, { _rev: 1, charKey: 's2:2' }), compact: 1 });
  c = (await hub.snapshot()).characters[0];
  assert.equal(c.hp, 90);
  assert.equal(c.nativeAuto, undefined);
});

test('compact bridge shrinks 18 unchanged rows, preserves updates and responds to refresh', async t => {
  const a = await host(t, 'a');
  const seed = Array.from({ length: 18 }, (_, i) => ({
    tabId: 't' + i, charId: i + 1, reportSeq: 1, nativeAuto: { idx: i },
    loginStage: 'in-world', loginCharName: 'hero'+i, inWorld: true
  }));
  await Promise.all(seed.map(s => a.report(s)));
  const messages = [];
  const socket = new WebSocket(a.cfg.url.replace('http:', 'ws:') + '/api/monitor/ws?tk=' + a.cfg.token + '&role=bridge&delta=1&compact=1');
  t.after(() => socket.close());
  socket.onmessage = e => { const s = JSON.parse(e.data); if (s.type === 'snapshot') messages.push(s); };
  await waitUntil(() => messages, ms => ms.length);
  const full = messages[0];
  assert.equal(full.compact, 1);
  assert.equal(full.characters.length, 18);
  await a.report({ ...seed[0], reportSeq: 2, hp: 23, nativeAuto: { idx: 99 } });
  await waitUntil(() => messages, ms => ms.some(m => m.characters.some(x => x.hp === 23)));
  const delta = messages.find(m => m.characters.some(x => x.hp === 23));
  assert.ok(JSON.stringify(delta).length < JSON.stringify(full).length * 0.4);
  assert.equal(delta.characters.find(x => x.tabId === 't0').nativeAuto.idx, 99);
  const num = messages.length;
  socket.send('{"type":"refresh"}');
  await waitUntil(() => messages, ms => ms.slice(num).some(m => m.characters.every(x => x._rev === 1)));
  const hub = await host(t, 'hub', [a.cfg]);
  await waitUntil(hub.snapshot, s => s.characters.length === 18);
  await a.report({ ...seed[1], reportSeq: 2, hp: 42, loginStage: 'reconnecting' });
  const s = await waitUntil(hub.snapshot, s => s.characters.some(c => c.hp === 42));
  const c = s.characters.find(x => x.hp === 42);
  assert.equal(c.loginCharName, 'hero1');
  assert.equal(c.loginStage, 'reconnecting');
  assert.equal(c.nativeAuto.idx, 1);
  assert.equal(s.serverStats.remoteNodes[0].compact, true);
  assert.equal(s.serverStats.remoteNodes[0].pid, process.pid);
  assert.equal(s.serverStats.remoteNodes[0].bootId, full.bootId);
});

test('automatic rescue binds the live account, server and local tab, respecting pauses and cooldowns', () => {
  const source = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
  const eligible = require('node:vm').compileFunction(source.slice(source.indexOf('function recoveryTarget('),
    source.indexOf('function makePaths(')) + '\nreturn recoveryTarget')();
  const tab = { tabId:'remote:win:one', remoteNodeId:'win', loginStage:'login-screen', loginAccount:'only',
    loginCharName:'hero', server:'s2', online:true, controlCapable:true, loginAutoOn:true };
  const acct = {account:'only',server:'s2',charName:'hero',autoLoginOn:true,enabled:true};
  assert.deepEqual(eligible(tab,acct), {autoRecovery:true,account:'only',server:'s2',targetTabId:'one',charName:'hero'});
  for (const change of [{loginAccount:'other'},{loginCharName:'other'},{server:'s3'},{online:false},{stale:true},
    {reconnecting:true},{loginQueuePos:0},{loginStage:'queued'},{loginStage:'logging-in'},{loginStage:'maint'},
    {inWorld:true},{loginManualPause:true},{loginKicked:true},{loginBlocked:true},{loginRetryInSec:2},{loginAutoOn:false},
    {pkEnabled:true},{remoteNodeId:'wrong'}]) assert.equal(eligible({...tab,...change},acct),null);
  assert.equal(eligible(tab,{...acct,autoLoginOn:false},true),null);
  assert.equal(eligible(tab,{...acct,enabled:false},true),null);
  assert.ok(eligible({...tab,loginAutoOn:false},acct,true));
});

test('start and stop events match the authenticated health endpoint', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'edison-audit-'));
  const a = startServer({ dataDir: dir, port: 0, quiet: true, disableExternalIpProbe: true });
  t.after(() => fs.rmSync(dir,{force:true,recursive:true}));
  await once(a.server, 'listening');
  const url = 'http://127.0.0.1:' + a.server.address().port + '/api/health';
  const s = await (await request(url,{headers:{'X-Edison-Token':a.keys.token}})).json();
  const plain = await (await request(url)).json();
  await new Promise(done => a.shutdown(done));
  assert.equal(plain.bootId, undefined);
  assert.equal(plain.pid, undefined);
  assert.equal(s.pid,process.pid);
  const events = fs.readFileSync(path.join(dir,'monitor-events.log'),'utf8').trim().split('\n').map(JSON.parse);
  assert.deepEqual(events.filter(e=>e.message.includes(s.bootId)).map(e=>e.code),['startup','shutdown']);
});

async function simulatedSshTunnel(t, portReady, peerRequest = null) {
  const { EventEmitter } = require('node:events');
  const procs = [];
  t.mock.method(require('node:child_process'), 'spawn', command => {
    assert.equal(command, 'ssh');
    const proc = Object.assign(new EventEmitter(), {
      pid: 500 + procs.length, stderr: new EventEmitter(),
      kill() { this.killed = true; queueMicrotask(() => this.emit('exit', null)); }
    });
    procs.push(proc);
    return proc;
  });
  const net = require('node:net');
  const connect = net.connect;
  t.mock.method(net, 'connect', function (options, ...args) {
    if (options?.port !== 38947) return connect.call(this, options, ...args);
    const socket = Object.assign(new EventEmitter(), {destroy() {}});
    const ready = typeof portReady === 'function' ? portReady() : portReady;
    queueMicrotask(() => ready ? socket.emit('connect') : socket.emit('error', new Error('not bound')));
    return socket;
  });
  const hub = await simulatedBridge(t, peerRequest || (async () => { throw new Error('fixture offline'); }),
    {ssh: {host: 'fixture.invalid'}, profileSync: !!peerRequest});
  await flush();
  assert.equal(procs.length, 1);
  return {hub, procs};
}

test('SSH handshake survives fast WS failures and a real failed exit observes the reconnect backoff', async t => {
  const {hub, procs} = await simulatedSshTunnel(t, false);
  // Unbound forwarding port: each WS attempt fails immediately, not after
  // its own handshake timeout. Keep this pressure up during the SSH backoff.
  async function offline(ms) {
    for (let elapsed = 0; elapsed < ms; elapsed += 250) {
      await hub.advance(250);
      const ws = hub.sockets.at(-1);
      if (ws?.readyState === 0) ws.onerror();
      await flush();
    }
  }
  await offline(16000);
  assert.equal(procs.length, 1, 'WS retries must not restart an SSH handshake');
  assert.equal(procs[0].killed, undefined);
  assert.equal(hub.sockets.length, 0, 'wait for the forward to bind before opening WS');
  procs[0].stderr.emit('data', 'Connection timed out');
  procs[0].emit('exit', 255);
  await offline(3500);
  assert.equal(procs.length, 1, 'a pending probe must not bypass the SSH backoff');
  await offline(1000);
  assert.equal(procs.length, 2);
  assert.equal((await hub.status()).sshReconnects, 1);
});

test('SSH exit after a valid WS snapshot promptly rebuilds the tunnel and restores the roster', async t => {
  const {hub, procs} = await simulatedSshTunnel(t, true);
  const first = hub.sockets[0];
  first.open();
  first.receive(frame(70));
  assert.equal((await hub.status()).transport, 'ws');
  procs[0].emit('exit', 255);
  await hub.advance(1500);
  assert.equal(procs.length, 2, 'a known-good tunnel needs one prompt replacement');
  assert.equal(first.readyState, 3);
  const second = hub.sockets.at(-1);
  assert.notEqual(second, first);
  second.open();
  second.receive(frame(90));
  await hub.advance(4000);
  assert.equal(procs.length, 2, 'no delayed duplicate replacement');
  assert.equal((await hub.status()).transport, 'ws');
  assert.equal((await hub.snapshot()).characters[0].hp, 90);
});

test('an SSH child that never binds is stopped once after its full handshake allowance', async t => {
  const {hub, procs} = await simulatedSshTunnel(t, false);
  procs[0].stderr.emit('error', new Error('pipe interrupted'));
  await hub.advance(24500);
  assert.equal(procs[0].killed, undefined);
  assert.equal(hub.sockets.length, 0);
  await hub.advance(1250);
  assert.equal(procs[0].killed, true);
  assert.equal(procs.length, 1);
  await hub.advance(4500);
  assert.equal(procs.length, 2);
  assert.equal((await hub.status()).sshReconnects, 1);
});

const peerReply = (rev = 1) => new Response(JSON.stringify({ok: true, rev, profilesData: {profiles: {}}}));
const peerRound = ['GET /api/rev', 'GET /api/sync', 'POST /api/sync'];

test('SSH probes back off to two seconds and an unbound tunnel coalesces startup, poll and forced peer sync', async t => {
  const probes = [], calls = [];
  let bound = false;
  const {hub} = await simulatedSshTunnel(t, () => {
    probes.push(Date.now());
    return bound;
  }, async (url, opts) => {
    calls.push(opts.method + ' ' + new URL(url).pathname);
    return peerReply();
  });
  await hub.advance(16000);
  const gaps = probes.slice(1).map((stamp, i) => stamp - probes[i]);
  assert.deepEqual(gaps.slice(0, 4), [250, 250, 250, 250]);
  assert.deepEqual(gaps.slice(-3), [2000, 2000, 2000]);
  assert.ok(probes.length <= 14);
  for (let i = 0; i < 2; i++) {
    const forced = await hub.api('system/action', {action: 'force-peer-sync', nodeId: 'a'});
    assert.equal(forced.synced, 0);
    assert.equal(forced.total, 1);
  }
  assert.deepEqual(calls, []);
  assert.equal((await hub.status()).profileSync.lastCheckAt, 0);
  bound = true;
  await hub.advance(1750);
  assert.equal(hub.sockets.length, 1);
  assert.deepEqual(calls, peerRound);
  assert.equal((await hub.status()).profileSync.ok, true);
});

test('an SSH exit during peer GET retry cancels the old attempt and resumes once on the next bind', async t => {
  const calls = [];
  const {hub, procs} = await simulatedSshTunnel(t, true, async (url, opts) => {
    calls.push(opts.method + ' ' + new URL(url).pathname);
    if (calls.length === 1) throw new Error('fetch failed');
    return peerReply();
  });
  hub.sockets[0].open();
  hub.sockets[0].receive(frame(70));
  await hub.advance(4000);
  assert.deepEqual(calls, ['GET /api/rev']);
  procs[0].emit('exit', 255);
  await hub.advance(400);
  assert.deepEqual(calls, ['GET /api/rev'], 'no GET retry during SSH backoff');
  await hub.advance(1100);
  assert.equal(procs.length, 2);
  assert.deepEqual(calls, ['GET /api/rev', ...peerRound]);
  assert.equal((await hub.status()).profileSync.failStreak, 0);
});

test('a late peer body from the previous SSH child cannot overwrite a fresh sync or queue another one', async t => {
  const calls = [];
  let finish, signal;
  const {hub, procs} = await simulatedSshTunnel(t, true, async (url, opts) => {
    calls.push(opts.method + ' ' + new URL(url).pathname);
    if (calls.length === 2) {
      signal = opts.signal;
      return {ok: true, text: () => new Promise(resolve => { finish = resolve; })};
    }
    return peerReply(2);
  });
  hub.sockets[0].open();
  hub.sockets[0].receive(frame(70));
  await hub.advance(4000);
  assert.equal(signal.aborted, false);
  await hub.api('system/action', {action: 'force-peer-sync', nodeId: 'a'});
  procs[0].emit('exit', 255);
  assert.equal(signal.aborted, true);
  await hub.advance(1500);
  hub.sockets[1].open();
  hub.sockets[1].receive(frame(75));
  assert.equal((await hub.status()).profileSync.remoteRev, 2);
  finish(await peerReply(1).text());
  await flush();
  await hub.advance(500);
  assert.equal((await hub.status()).profileSync.remoteRev, 2);
  assert.deepEqual(calls, ['GET /api/rev', 'GET /api/sync', ...peerRound]);
});

test('reload readiness is positive-only and never inherited across reports or character changes', async t => {
  const a=await host(t,'node');
  const status=async()=>{const c=(await a.snapshot()).characters[0];return [c.loginEnterCap,c.loginReloadReady,c.loginSessionReady]};
  await a.report({reportSeq:1, inWorld:false, loginEnterCap:true,loginReloadReady:true,loginSessionReady:true});
  assert.deepEqual(await status(),[true,true,true]);
  await a.report({reportSeq:2, inWorld:false});
  assert.deepEqual(await status(),[false,false,false]);
  await a.report({reportSeq:3, loginEnterCap:true,loginReloadReady:true});
  await a.report({reportSeq:4, charId:2,loginSessionReady:'true',loginReloadReady:1});
  assert.deepEqual(await status(),[false,false,false]);
});
