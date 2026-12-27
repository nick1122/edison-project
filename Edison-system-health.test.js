'use strict';

// Run just the userscript's health service. No game, browser storage or real timers.
const test = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const vm = require('node:vm');
const source = readFileSync(join(__dirname, 'Edison修改器-latest.user.js'), 'utf8');
const start = source.indexOf('const __SYS_RELOAD_GUARD_KEY=');
const end = source.indexOf('__r0.__L1_sysBuildReport=', start);
assert.ok(start >= 0 && end > start);
const health = new vm.Script(source.slice(start, end) + '\n({tick:sysHealthTick,state:sysHealthState})');
const epoch = 1800000000000;

function setup(options = {}) {
  let now = epoch;
  const intervals = {}, listeners = {}, tasks = {}, calls = { reload:0, mute:[], timing:0, snapshots:0 };
  const config = { sysMemWarnMb:1000, sysMuteMode:'off', sysFreezeReloadOn:true, sysFreezeReloadMins:2, ...options };
  const link = { inWorld:true, rxAgeMs:100, linkState:'open', reconnecting:false };
  const storage = {
    value:null,
    getItem(key) { assert.equal(key, '__sr_test'); return this.value; },
    setItem(key, value) { assert.equal(key, '__sr_test'); this.value = value; }
  };
  const timing = () => { calls.timing++; };
  const context = {
    __r0:{ L1_MOD:config, __L1_liveCtl:{ linkStatus:() => link, snapshot() { calls.snapshots++; return link; } } },
    __edOn:(_, event, callback) => { listeners[event] = callback; },
    setInterval:(callback, ms) => { intervals[ms] = callback; },
    __installTag:'test', __sysMuteActive:false, __sysAudioCtxs:new Set(),
    sysMuteSync() { calls.mute.push(state.memEmergencyEco); },
    clamp:(n, lo, hi) => Math.max(lo, Math.min(n, hi)),
    atkLab:{ emaRttMs:35 }, patchFailed:false, pk:{enabled:false}, loginFlow:{hadWorld:true},
    Date:{now:() => now}, document:{hidden:false}, navigator:{onLine:true}, sessionStorage:storage,
    location:{reload:() => { calls.reload++; }},
    performance:{
      now:() => now - epoch + 1,
      memory:{usedJSHeapSize:150 * 1048576, jsHeapSizeLimit:4096 * 1048576},
      getEntriesByType:() => [{}], clearResourceTimings:timing, clearMarks:timing, clearMeasures:timing
    },
    PerformanceObserver:class {
      static supportedEntryTypes = ['longtask'];
      constructor(fn) { tasks.callback = fn; }
      observe() {}
    },
    Map, Set
  };
  const { tick, state } = health.runInNewContext(context);
  return {
    state, calls, config, link, storage, context, intervals, listeners,
    tick(ms = 0) { now += ms; tick(); },
    advance(ms) { now += ms; },
    heap(mb) { context.performance.memory.usedJSHeapSize = mb * 1048576; },
    emit(...durations) { tasks.callback({getEntries:() => durations.map(duration => ({duration}))}); },
    snapshot:context.__r0.__L1_sysHealthSnapshot, clean:context.__r0.__L1_sysCleanCaches
  };
}

test('memory pressure obeys both switches and restores background audio when it recedes', () => {
  const env = setup({sysMemAutoCleanOn:false, sysMemAutoGuardOn:false});
  env.heap(1300);
  env.tick();
  env.tick(300000);
  assert.equal(env.state.memTier, 3);
  assert.equal(env.state.memEmergencyEco, false);
  assert.equal(env.calls.reload, 0);
  env.config.sysMemAutoGuardOn = true;
  env.tick();
  assert.equal(env.state.memEmergencyEco, true);
  env.heap(850);
  env.tick(5000);
  assert.equal(env.state.memEmergencyEco, true);
  env.heap(849);
  env.tick(5000);
  assert.equal(env.state.memEmergencyEco, false);
  assert.equal(env.calls.mute.at(-1), false);
  assert.equal(env.state.cleanCount, 0);
  env.heap(1000);
  env.tick();
  env.config.sysMemAutoGuardOn = false;
  env.tick();
  assert.equal(env.state.memEmergencyEco, false);
});

test('periodic and pressure cleanup coalesce without discarding page timings or hot-update command IDs', () => {
  const env = setup();
  const seen = new Set(Array.from({length:64}, (_, i) => i));
  env.context.monitorTelemetry = {seenCmdIds:seen};
  env.context.atkLab.sent = Array.from({length:50}, (_, i) => i);
  env.tick(299999);
  assert.equal(env.state.cleanCount, 0);
  env.heap(1100);
  env.tick(1);
  assert.equal(env.state.cleanCount, 1);
  assert.equal(env.context.atkLab.sent.length, 20);
  assert.equal(env.context.atkLab.sent[0], 30);
  assert.equal(env.context.monitorTelemetry.seenCmdIds, seen);
  assert.equal(seen.size, 64);
  assert.equal(env.calls.timing, 0);
  env.config.sysMemAutoCleanOn = false;
  env.tick(300000);
  assert.equal(env.state.cleanCount, 1);
  assert.equal(env.clean(true).trimmed, 0);
  assert.equal(env.state.cleanCount, 2);
});

test('manual cleanup retains the newest records and unexpired entries', () => {
  const env = setup();
  const entries = { old:epoch - 1, live:epoch + 1 };
  const squad = {
    goneTargets:new Map([['old', {until:epoch - 1}], ['live', {until:epoch + 1}]]),
    healClaims:new Map(Object.entries(entries)),
    intelTombstones:new Map([['mixed', {...entries}], ['old', {old:epoch - 1}]])
  };
  env.context.squad = squad;
  env.context.anomalyLog = {items:Array.from({length:70}, (_, i) => 70 - i)};
  env.context.castLab = {acks:Array.from({length:45}, (_, i) => i)};
  assert.equal(env.clean(true).trimmed, 50);
  assert.deepEqual([...squad.goneTargets.keys()], ['live']);
  assert.deepEqual([...squad.healClaims.keys()], ['live']);
  assert.deepEqual([...squad.intelTombstones], [['mixed', {live:epoch + 1}]]);
  assert.equal(env.context.anomalyLog.items.at(-1), 21);
  assert.equal(env.context.castLab.acks[0], 25);
  assert.equal(env.clean(true).trimmed, 0);
});

test('two watchdog causes reserve a single reload even if navigation is delayed', () => {
  const env = setup();
  env.heap(1250);
  env.link.rxAgeMs = 60000;
  env.tick();
  env.tick(119999);
  assert.equal(env.calls.reload, 0);
  env.tick(1);
  env.tick(5000);
  assert.equal(env.calls.reload, 1);
  assert.deepEqual(JSON.parse(env.storage.value), [epoch + 120000]);
});

test('blocked browser navigation is reported once until the connection recovers', () => {
  const env = setup();
  env.context.location.reload = () => { env.calls.reload++; throw new Error('navigation blocked'); };
  env.link.rxAgeMs = 60000;
  env.tick();
  env.tick(120000);
  env.tick(5000);
  assert.equal(env.calls.reload, 1);
  assert.equal(env.snapshot().reloadBlocked, true);
  env.link.rxAgeMs = 100;
  env.tick();
  assert.equal(env.snapshot().reloadBlocked, false);
  assert.equal(env.state.reloadPending, false);
});

test('memory watchdog enforces three reloads per rolling 15 minutes, then releases', () => {
  const env = setup();
  env.storage.value = JSON.stringify([epoch - 779999, epoch - 200000, epoch]);
  env.heap(1250);
  env.tick();
  env.tick(120000);
  assert.equal(env.calls.reload, 0);
  assert.equal(env.snapshot().reloadBlocked, true);
  env.tick(1);
  assert.equal(env.calls.reload, 1);
  assert.equal(JSON.parse(env.storage.value).length, 3);
  assert.equal(env.snapshot().reloadBlocked, false);
});

test('unavailable, corrupt or non-persistent session storage cannot cause a reload loop', () => {
  for (const mode of ['read', 'write', 'silent', 'corrupt']) {
    const env = setup();
    env.context.patchFailed = true;
    const fail = () => { throw new Error('storage unavailable'); };
    if (mode === 'read') env.storage.getItem = fail;
    if (mode === 'write') env.storage.setItem = fail;
    if (mode === 'silent') env.storage.setItem = () => {};
    if (mode === 'corrupt') env.storage.value = '{';
    env.tick();
    env.tick(120000);
    assert.equal(env.calls.reload, 0, mode);
    assert.equal(env.snapshot().reloadBlocked, true, mode);
    env.config.sysFreezeReloadOn = false;
    env.tick();
    assert.equal(env.snapshot().reloadBlocked, false);
    assert.equal(env.snapshot().downSec, 0);
  }
});

test('manual stops, PK, offline or disabled watchdog reset both timers including a failed core', () => {
  for (const [key, prop, value] of [
    ['loginFlow','manualPause',true], ['loginFlow','kickedStop',true], ['loginFlow','blocked',true],
    ['pk','enabled',true], ['navigator','onLine',false], ['config','sysFreezeReloadOn',false]
  ]) {
    const env = setup();
    env.heap(1260);
    env.context.patchFailed = true;
    env.tick();
    const obj = key === 'config' ? env.config : env.context[key];
    obj[prop] = value;
    env.tick(120000);
    obj[prop] = !value;
    env.tick(120000);
    assert.equal(env.calls.reload, 0, prop);
    env.tick(120000);
    assert.equal(env.calls.reload, 1, prop);
  }
});

test('initial login, reconnecting and transient link loss do not trigger the disconnect watchdog', () => {
  const env = setup();
  env.context.loginFlow.hadWorld = false;
  Object.assign(env.link, {inWorld:false, linkState:'down'});
  env.tick(50000);
  env.tick(120000);
  assert.equal(env.calls.reload, 0);
  env.link.inWorld = true;
  env.tick();
  env.link.inWorld = false;
  env.tick();
  env.link.reconnecting = true;
  env.tick(120000);
  assert.equal(env.calls.reload, 0);
  env.link.reconnecting = false;
  env.tick();
  env.tick(120000);
  assert.equal(env.calls.reload, 1);
});

test('health snapshots use lightweight link status, tolerate missing heap data and expire old trends', () => {
  const env = setup();
  env.tick();
  env.heap(165);
  env.context.atkLab.emaRttMs = 20;
  env.tick(180000);
  const h = env.snapshot();
  assert.equal(h.memTrendMbPerHr, 300);
  assert.equal(h.rxAgeSec, 0.1);
  assert.equal(h.rttMinMs, 20);
  assert.equal(h.rttMaxMs, 35);
  assert.equal(env.calls.snapshots, 0);
  env.tick(3600001);
  assert.equal(env.snapshot().memTrendMbPerHr, 0);
  delete env.context.performance.memory;
  delete env.context.__r0.__L1_liveCtl.linkStatus;
  env.tick();
  assert.equal(env.snapshot().memOk, false);
  assert.ok(env.calls.snapshots > 0);
});

test('long-task totals and maxima reflect only the ten-minute window, even after bursts', () => {
  const env = setup();
  env.emit(49, 700, ...new Array(180).fill(55));
  assert.equal(env.snapshot().longTask10m, 181);
  assert.equal(env.snapshot().longTaskMaxMs, 700);
  env.advance(5000);
  env.emit(70);
  env.advance(595001);
  assert.equal(env.snapshot().longTask10m, 1);
  assert.equal(env.snapshot().longTaskMaxMs, 70);
  env.tick(5000);
  assert.equal(env.snapshot().longTaskMaxMs, 0);
});

test('suspending a hidden tab does not inflate the next foreground lag sample', () => {
  const env = setup();
  env.intervals[2000]();
  env.advance(2200);
  env.intervals[2000]();
  assert.equal(env.snapshot().lagMs, 200);
  env.listeners.visibilitychange();
  env.advance(300000);
  env.intervals[2000]();
  assert.equal(env.snapshot().lagMs, 0);
  assert.equal(env.snapshot().maxLagMs, 200);
});
