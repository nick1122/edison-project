'use strict';

// Exercise the real tab transport, payload builder and lifecycle with no browser,
// game, network, credentials, or local service. Run with node --test.
const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const source = readFileSync(join(__dirname, 'Edison修改器-latest.user.js'), 'utf8');
function section(start, end) {
  const i = source.indexOf(start), j = source.indexOf(end, i);
  assert.ok(i >= 0 && j > i, start);
  return source.slice(i, j);
}
const transport = new vm.Script([
  section('const SQUAD_MAX_DIRECT_POLLERS=', 'function squadRelayPost('),
  section('const monitorTelemetry=', 'function monitorFormatTabTitle('),
  section('function monitorPostReport(', 'function squadPostMessage('),
  section("__edOn(window,'pagehide',ev=>{\n  monitorTelemetry.suspended", 'function squadPrunePeers('),
  '({relay:squadRelay, state:monitorTelemetry, tick:monitorTelemetryTick, sync:squadRelaySyncState})'
].join('\n'));

function fixture(ws = true, boot = {gen: 1}) {
  let time = 1750000000000, nextTimer = 0;
  const timers = new Map(), events = {}, requests = [], sockets = [], commands = [], jobs = [];
  const set = (fn, ms, repeat = false) => {
    const id = ++nextTimer;
    timers.set(id, {fn, at: time + ms, repeat: repeat ? ms : 0});
    return id;
  };
  const advance = ms => {
    const until = time + ms;
    for (;;) {
      const [id, timer] = [...timers].sort((a,b) => a[1].at - b[1].at)[0] || [];
      if (!timer || timer.at > until) break;
      time = timer.at;
      if (timer.repeat) timer.at += timer.repeat;
      else timers.delete(id);
      timer.fn();
    }
    time = until;
  };
  class Socket {
    constructor(url) { this.url = url; this.sent = []; this.readyState = 0; sockets.push(this); }
    open() { this.readyState = 1; this.onopen(); }
    send(text) { this.sent.push(JSON.parse(text)); }
    receive(data) { this.onmessage({data: JSON.stringify(data)}); }
    close() { this.readyState = 3; } // deliberately no close event
  }
  const no = () => {}, empty = () => ({});
  const g = {inWorld: true, myId: 7, st: {name: '角色甲'}};
  const root = {
    G: g, L1_MOD: {squadRole: 'off'}, __L1_aiCoreCtl: {aiBrief: empty},
    __L1_nativeAutoCtl: {read: empty}, __L1_petSettingsCtl: {read: empty}, __L1_bagAutoSellCtl: {read: empty}
  };
  const scope = {disposers: []};
  const ctx = {
    Date: {now: () => time}, performance: {now: () => time}, window: {}, document: {title: '測試'},
    setTimeout: set, setInterval: (fn, ms) => set(fn, ms, true),
    clearTimeout: id => timers.delete(id), clearInterval: id => timers.delete(id),
    queueMicrotask: fn => jobs.push(fn), WebSocket: ws ? Socket : undefined,
    __bootState: boot, __edGen: boot.gen, __edScope: scope, __r0: root, __ED_CORE_ARGS_SYM: Symbol(),
    __serverHostKey: 's2', EDISON_VERSION: 'test', EDISON_CORE_ABI: 'test', MONITOR_CLASS_NAMES: {},
    __edOn: (_, name, fn) => { events[name] = fn; }, __edRegisterBeforeDispose: no, squadTabId: 'tab', squadBrowserId: 'browser', squadBc: null,
    squadRefreshUI: no, squadBroadcastNow: no, squadPostMessage: no, squadSyncClockOffset: no,
    squadArmDelay(ms, fn) { const id = set(fn, ms); return {cancel: () => timers.delete(id)}; },
    cfg: {url: 'http://localhost:1', token: 'one'}, localSyncReadCfg: () => ctx.cfg, localSyncHasXhr: () => true,
    GM_xmlhttpRequest(options) {
      const req = {
        ...options, body: options.data && JSON.parse(options.data),
        reply(data = {ok:true}, status = 200) { options.onload({status, responseText: JSON.stringify(data)}); },
        abort() { this.aborted = true; options.onabort?.(); }
      };
      requests.push(req);
      return req;
    },
    monitorHandleControlCmd: cmd => commands.push(cmd.id), monitorSyncTabTitle: no, monitorProbeOutboundIp: no,
    monitorBuildHuntCatalog: () => [{id: 1}], monitorGetDeviceSpecInfo: empty, monitorOutboundIpState: {},
    edHumanEnsurePersona: empty, __edHumanRt: {}, __edSpotRt: {}, edIsCharDeadNow: () => false, liveStats: {}, squad: {},
    groupHunt: {}, groupHuntTerminalReason: () => '', edKnockoutRt: {}, autoMessage: '', autoStopReason: '',
    myAutoOn: false, loginState: empty, loginComputeStage: () => 'in-world', loginResolveTabAccount: empty,
    loginPassword: '', readLoginSecret: no, loginIsSharedProfile: () => true, loginFlow: {}, loginReloadState: empty,
    loginEffectiveSlot: no, loginEffectiveCharName: no, loginEffectiveAutoOn: no, chromeFpRt: {}
  };
  const api = transport.runInNewContext(ctx);
  return {
    ...api, ctx, g, requests, sockets, events, advance, commands, scope, now: () => time,
    force: () => api.tick(time, false, true), flush: () => { while (jobs.length) jobs.shift()(); }
  };
}
const heavy = ['autoLootItems','aiBrief','huntTeleports','nativeAuto','bagInv','petState'];
function checkFields(body, full) {
  for (const name of heavy) assert.equal(Object.hasOwn(body, name), full, name);
}

test('a missing pong expires the original probe even when close events never arrive', () => {
  const f = fixture();
  f.sync();
  const s = f.sockets[0];
  s.open();
  f.advance(8000);
  const pingAt = f.relay.lastPingSentAt;
  f.advance(8000);
  f.sync();
  s.receive({type:'ping-req'});
  assert.equal(f.relay.lastPingSentAt, pingAt);
  assert.equal(s.sent.filter(m => m.type === 'ping').length, 1);
  f.advance(1999);
  assert.equal(f.relay.wsConnected, true);
  f.advance(1);
  assert.equal(f.relay.wsConnected, false);
  assert.equal(s.readyState, 3);
  f.advance(250);
  checkFields(f.requests[0].body, true);
  f.advance(600);
  assert.equal(f.sockets.length, 2, 'one retry');
});

test('pong clears the deadline, blocked buffers fail over and detached callbacks do nothing', () => {
  const f = fixture();
  f.sync();
  const s = f.sockets[0];
  s.open();
  const old = s.onmessage;
  f.advance(8000);
  s.receive({type:'pong'});
  f.advance(11000);
  assert.equal(f.relay.wsConnected, true);
  s.bufferedAmount = 300000;
  f.force();
  old({data: JSON.stringify({type:'monitor-cmd',id:'detached'})});
  assert.deepEqual(f.commands, []);
  assert.equal(s.readyState, 3);
  checkFields(f.requests[0].body, true);
});

test('a stalled handshake retries without a close event and restores the squad WS after HTTP polling', () => {
  const f = fixture();
  f.ctx.__r0.L1_MOD.squadRole = 'member';
  f.sync();
  f.advance(3500);
  assert.equal(f.sockets[0].readyState, 3);
  assert.match(f.requests[0].url, /squad\/poll/);
  f.advance(1400);
  f.sockets[1].open();
  assert.equal(f.relay.transport, 'ws');
  assert.equal(f.requests[0].aborted, true);
  checkFields(f.sockets[1].sent[0], true);
});

test('HTTP capability hints cannot drive a tight WS loop when sockets immediately fail', () => {
  const f = fixture();
  f.sync();
  for (let i=0; i<2; i++) {
    const s = f.sockets[i];
    s.open();
    s.onerror();
    f.advance(250);
    f.requests[i].reply({ok:true,wsCap:1});
  }
  assert.equal(f.sockets.length, 2, 'only the first HTTP response may prompt an early retry');
  f.advance(600);
  assert.equal(f.sockets.length, 3);
});

test('forced HTTP bursts coalesce into one fresh snapshot and character changes restore every delta', () => {
  const f = fixture(false);
  f.force();
  checkFields(f.requests[0].body, true);
  for (let i=0; i<20; i++) f.force();
  assert.equal(f.requests.length, 1);
  f.requests[0].reply();
  f.flush();
  assert.equal(f.requests.length, 2);
  checkFields(f.requests[1].body, false);
  f.g.myId++;
  f.g.st.name = '角色乙';
  f.requests[1].reply({ok:true, commands:[{id:'old character'}]});
  f.flush();
  checkFields(f.requests[2].body, true);
  assert.equal(f.requests[2].body.charName, '角色乙');
  assert.deepEqual(f.commands, []);
  f.requests[2].reply();
  f.ctx.__serverHostKey = 's3';
  f.advance(260);
  assert.equal(f.tick(), true);
  checkFields(f.requests[3].body, true);
});

test('WS takeover preserves already-drained commands but never adopts old HTTP status or snapshots', () => {
  for (const failure of [false,true]) {
    const f = fixture();
    f.force();
    const req = f.requests[0], s = f.sockets[0];
    s.open();
    checkFields(s.sent[0], true);
    assert.ok(s.sent[0].reportSeq > req.body.reportSeq);
    if (failure) req.onerror();
    else req.reply({ok:true, commands:[{id:'already-drained'}]});
    req.ontimeout();
    assert.deepEqual(f.commands, failure ? [] : ['already-drained']);
    assert.equal(f.state.failStreak, 0);
    assert.equal(f.state.nextRetryAfter, 0);
    f.force();
    checkFields(s.sent.at(-1), false);
  }
});

test('changed endpoint aborts HTTP, ignores stale callbacks, and resets WS and deltas', () => {
  const f = fixture();
  f.force();
  const old = f.requests[0];
  f.ctx.cfg = {url:'http://localhost:2',token:'two'};
  f.force();
  assert.equal(old.aborted, true);
  assert.equal(f.sockets[0].readyState, 3);
  assert.match(f.sockets[1].url, /^ws:\/\/localhost:2\//);
  old.reply({ok:true,commands:[{id:'wrong endpoint'}]});
  assert.ok(f.state.pendingReport);
  f.requests[1].reply({ok:true,ignored:true,commands:[{id:'stale'}]});
  assert.deepEqual(f.commands, []);
  f.force();
  checkFields(f.requests[2].body, true);
});

test('HTTP detects service restart, repopulates deltas once and backs off on invalid responses', () => {
  const f = fixture(false);
  f.force();
  f.requests[0].reply({ok:true,bootId:'a'});
  f.force();
  checkFields(f.requests[1].body, false);
  f.requests[1].reply({ok:true,bootId:'b'});
  f.flush();
  checkFields(f.requests[2].body, true);
  f.requests[2].onload({status:200,responseText:'not JSON'});
  assert.equal(f.state.failStreak, 1);
  assert.equal(f.force(), false);
  f.advance(1000);
  f.force();
  assert.equal(f.requests.length, 4);
  f.advance(5500);
  assert.equal(f.requests[3].aborted, true);
  assert.equal(f.state.failStreak, 2);
  f.events.online();
  assert.equal(f.requests.length, 5);
});

test('bye, BFCache restoration and hot updates share a monotonic safe sequence and release HTTP', () => {
  const boot = {gen:1};
  const f = fixture(false, boot);
  f.force();
  f.events.pagehide({persisted:true});
  assert.equal(f.requests[0].aborted, true);
  assert.equal(f.requests[1].body.type, 'telemetry-bye');
  assert.equal(f.force(), false);
  f.events.pageshow({persisted:true});
  checkFields(f.requests[2].body, true);
  f.scope.disposers[0]();
  assert.equal(f.requests[2].aborted, true);
  f.requests[2].reply({ok:true,commands:[{id:'obsolete'}]});
  assert.deepEqual(f.commands, []);
  boot.gen++;
  const next = fixture(false,boot);
  next.force();
  const seqs = [...f.requests, ...next.requests].map(r => r.body.reportSeq);
  assert.equal(seqs.length,4);
  assert.ok(seqs.every((n,i) => Number.isSafeInteger(n) && (i===0 ? n===f.now()*1000 : n>seqs[i-1])));
});

test('HTTP squad polling uses a short hold with a breathing gap and yields for monitor reports', () => {
  const f = fixture(false);
  f.ctx.__r0.L1_MOD.squadRole = 'member';
  f.sync();
  assert.equal(f.requests.length, 1);
  const poll1 = f.requests[0];
  assert.match(poll1.url, /\/api\/squad\/poll\?/);
  const waitMatch = poll1.url.match(/[?&]wait=(\d+)/);
  assert.ok(waitMatch && Number(waitMatch[1]) <= 2000, 'HTTP poll wait should stay well under report timeout');
  poll1.reply({ok: true, seq: 1, bootId: 'b1', events: []});
  f.flush();
  assert.equal(f.requests.length, 1, 'empty poll leaves a breathing gap before reopening');
  f.advance(140);
  assert.equal(f.requests.length, 2);
  const poll2 = f.requests[1];
  assert.match(poll2.url, /\/api\/squad\/poll\?/);
  f.force();
  assert.equal(poll2.aborted, true, 'telemetry report yields the active HTTP long-poll');
  assert.match(f.requests[2].url, /\/api\/monitor\/report\?/);
});
