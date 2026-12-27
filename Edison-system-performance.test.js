'use strict';

// Run just the system clock, render limiter, and audio policy. All browser objects and time are local fakes.
const test = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const vm = require('node:vm');
const source = readFileSync(join(__dirname, 'Edison修改器-latest.user.js'), 'utf8');
function section(first, last) {
  const i = source.indexOf(first), j = source.indexOf(last, i);
  assert.ok(i >= 0 && j > i, first);
  return source.slice(i, j);
}
const clock = new vm.Script(
  section('let __edisonBgTimer=0', 'function __edisonBgBindWsConn(') +
  section('function __edisonBgSync(){', "__edOn(document,'visibilitychange',__edisonBgSync)") +
  '({sync:__edisonBgSync, pulse:__edisonBgPulse, stats:__edisonBgStats})'
);
function clockFixture(withWorker = true) {
  const intervals = new Map(), workers = [], cfg = { bgTickMs: 50 };
  const state = { active: false, need: true, now: 1000, scans: 0, hidden: true };
  const ctx = {
    __lv: {}, In: {}, __edScope: {}, navigator: {}, Dc() {},
    __r0: {
      L1_MOD: cfg, __L1_backgroundAutoActive: () => state.active, __L1_backgroundNeedClock: () => state.need
    },
    document: { get hidden() { return state.hidden; }, querySelectorAll() { state.scans++; return []; } },
    performance: { now: () => state.now }, requestAnimationFrame: () => 1, cancelAnimationFrame() {},
    setInterval(fn, ms) { intervals.set(fn, ms); return fn; }, clearInterval: fn => intervals.delete(fn),
    setTimeout: fn => fn, clearTimeout() {}, Blob, URL: { createObjectURL: () => 'mock', revokeObjectURL() {} }
  };
  if (withWorker) ctx.Worker = class {
    constructor() { workers.push(this); this.commands = []; }
    postMessage({ ms }) { this.commands.push(ms); }
    terminate() { this.dead = true; }
  };
  const api = clock.runInNewContext(ctx);
  api.sync();
  return { ...api, cfg, ctx, state, workers, timers: () => [...intervals.values()] };
}

test('worker follows idle, native and active intervals in place, with no recurring DOM scan', () => {
  const { ctx, state, workers, timers, pulse } = clockFixture();
  const w = workers[0];
  assert.deepEqual(timers(), [350]);
  w.onmessage({ data: 0 });
  assert.deepEqual(timers(), [1200]);
  ctx.In.autoOn = true;
  pulse();
  state.active = true;
  pulse();
  pulse();
  state.need = state.active = false;
  pulse();
  state.need = true;
  pulse();
  assert.deepEqual(w.commands, [350, 120, 50, 0, 120]);
  assert.equal(state.scans, 1);
  assert.equal(workers.length, 1);
});

test('worker failure restores the requested timer immediately and ignores late worker messages', () => {
  const { state, workers, timers, stats, sync } = clockFixture();
  state.active = true;
  const w = workers[0];
  w.onmessage({ data: 0 });
  w.onerror({});
  assert.equal(w.dead, true);
  assert.deepEqual(timers(), [50]);
  w.onmessage({ data: 0 });
  w.onmessage({ data: 1 });
  assert.deepEqual(timers(), [50]);
  assert.equal(stats.ticks, 0);
  state.hidden = false;
  sync();
  assert.deepEqual(timers(), []);
});

test('switching boost off while a worker is starting keeps the timer fallback', () => {
  const { cfg, workers, timers, sync } = clockFixture();
  cfg.bgBoostOn = false;
  sync();
  workers[0].onmessage({ data: 0 });
  assert.deepEqual(workers[0].commands, [350, 0]);
  assert.deepEqual(timers(), [350]);
});

test('timer-only mode follows adaptive load and parks when idle', () => {
  const { state, timers, pulse } = clockFixture(false);
  assert.deepEqual(timers(), [350]);
  state.active = true;
  pulse();
  assert.deepEqual(timers(), [50]);
  state.need = state.active = false;
  pulse();
  assert.deepEqual(timers(), [1200]);
});

test('a pending Web Lock cannot survive disposal of its clock', () => {
  const { ctx, sync } = clockFixture(false);
  let grant;
  ctx.navigator.locks = {
    request(name, options, fn) { grant = fn; return Promise.resolve(); }
  };
  sync();
  ctx.__edScope.disposed = true;
  assert.equal(grant({}), undefined);
});

const limiter = new vm.Script(section('const __renderPerf=', 'const __sysMutedOrig='));
function renderFixture() {
  const cfg = { bgFgFps: 30, bgUnfocusedFps: 10 };
  const state = { now: 0, focused: true, hidden: false, lagMs: 0 };
  const api = { L1_MOD: cfg };
  limiter.runInNewContext({
    __r0: api, __edOn() {}, sysHealthState: state, performance: { now: () => state.now },
    document: { hasFocus: () => state.focused, get hidden() { return state.hidden; } }
  });
  return { cfg, state, stats: api.__L1_renderPerfStats, skip: api.__L1_shouldSkipRender };
}

test('render caps track target on a 144 Hz display, including the 60 FPS setting', () => {
  for (const fps of [15, 20, 30, 60]) {
    const { cfg, state, stats, skip } = renderFixture();
    cfg.bgFgFps = fps;
    for (let i = 0; i < 1440; i++) {
      state.now = i * 1000 / 144;
      skip(false);
    }
    assert.equal(stats().drawn, fps * 10);
    assert.equal(stats().drawn + stats().skipped, 1440);
    assert.equal(stats().estFps, fps);
  }
});

test('stop-render mode measures half FPS, then clears stale readings on focus, hidden and native mode', () => {
  const { state, stats, cfg, skip } = renderFixture();
  state.focused = false;
  cfg.bgUnfocusedStopRenderOn = true;
  for (let i = 0; i <= 240; i++) {
    state.now = i * 1000 / 60;
    skip(false);
  }
  assert.equal(stats().estFps, 0.5);
  assert.equal(stats().drawn, 3);
  state.focused = true;
  assert.equal(skip(false), false);
  assert.equal(stats().capFps, 30);
  assert.equal(stats().estFps, 0);
  state.hidden = true;
  assert.equal(skip(false), true);
  assert.equal(stats().capFps, 0);
  state.hidden = false;
  cfg.bgEcoRenderOn = false;
  for (let i = 0; i <= 120; i++) {
    state.now = 5000 + i * 1000 / 120;
    assert.equal(skip(false), false);
  }
  assert.equal(stats().capFps, null);
  assert.equal(stats().estFps, 120);
});

test('memory and lag shedding release their low caps as load recovers', () => {
  const { state, stats, skip } = renderFixture();
  state.focused = false;
  for (const [lagMs, memEmergencyEco, expected] of [
    [0, false, 10], [80, false, 2], [150, false, 0.5], [45, false, 2],
    [35, false, 10], [0, true, 0.5], [0, false, 10]
  ]) {
    state.lagMs = lagMs;
    state.memEmergencyEco = memEmergencyEco;
    skip(false);
    assert.equal(stats().capFps, expected);
  }
  state.now = 10000;
  assert.equal(skip(false), false);
  state.now += 5;
  assert.equal(skip(false), true);
});

const audio = new vm.Script(section('const __sysMutedOrig=', 'const __SYS_RELOAD_GUARD_KEY='));
const settle = () => new Promise(resolve => setImmediate(resolve));
function audioFixture() {
  const cfg = { sysMuteMode: 'off' }, hooks = {}, elements = [], listeners = new Map();
  const state = { focused: true, memEmergencyEco: false };
  const window = { AudioContext: class {
    constructor(state = 'running') { this.state = state; this.resumed = 0; this.suspended = 0; }
    async resume() { this.resumed++; this.state = 'running'; }
    async suspend() { this.suspended++; this.state = 'suspended'; }
  } };
  function attach() {
    const api = { L1_MOD: cfg };
    audio.runInNewContext({
      __r0: api, __bootState: { globalHooks: hooks }, sysHealthState: state, window,
      __edOn: (target, name, fn) => listeners.set(name, fn),
      document: { hidden: false, hasFocus: () => state.focused, querySelectorAll: () => elements }
    });
    return api.__L1_sysMuteSync;
  }
  return { state, cfg, elements, listeners, window, attach, sync: attach() };
}

test('mute only resumes contexts it suspended, even after a hot update', async () => {
  const { cfg, sync, window, attach } = audioFixture();
  const idle = new window.AudioContext('suspended'), playing = new window.AudioContext();
  sync();
  cfg.sysMuteMode = 'all';
  sync();
  const late = new window.AudioContext();
  await settle();
  cfg.sysMuteMode = 'off';
  attach()();
  await settle();
  assert.equal(idle.resumed, 0);
  assert.equal(playing.resumed, 1);
  assert.equal(late.resumed, 1);
});

test('a quick unmute while suspend is pending restores sound exactly once', async () => {
  const { cfg, sync, window } = audioFixture();
  const player = new window.AudioContext();
  let finish;
  player.suspend = () => new Promise(resolve => {
    player.suspended++;
    finish = () => { player.state = 'suspended'; resolve(); };
  });
  cfg.sysMuteMode = 'all';
  sync();
  sync();
  cfg.sysMuteMode = 'off';
  sync();
  finish();
  await settle();
  assert.equal(player.suspended, 1);
  assert.equal(player.resumed, 1);
  assert.equal(player.state, 'running');
});

test('background and memory mute preserve original and dynamically added media across a hot update', () => {
  const { state, cfg, elements, sync, attach, listeners } = audioFixture();
  elements.push({ muted: false }, { muted: true });
  cfg.sysMuteMode = 'bg';
  state.focused = false;
  assert.equal(sync(), true);
  elements.push({ muted: false });
  listeners.get('play')({ target: elements[2] });
  assert.deepEqual(elements.map(e => e.muted), [true, true, true]);
  const next = attach();
  cfg.sysMuteMode = 'off';
  state.memEmergencyEco = true;
  assert.equal(next(), true);
  state.memEmergencyEco = false;
  assert.equal(next(), false);
  assert.deepEqual(elements.map(e => e.muted), [false, true, false]);
});
