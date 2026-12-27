'use strict';

// Drive the production command, planner, strict step executor and arrival
// checks together. Only the map, objects and the clock are simulated.
const test = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const vm = require('node:vm');
const fixture = join(__dirname, 'Edison-spot-navigation.test.js');
const text = readFileSync(fixture, 'utf8');
const end = text.indexOf("test('live movement masks");
assert.ok(end > 0);
const { setup, key, u, f, autoDist, section } = vm.compileFunction(
  text.slice(0, end) + '\nreturn {setup, key, u, f, autoDist, section};',
  ['require', '__dirname'], { filename: fixture }
)(require, __dirname);

const start = 1798350000000;
const stride = 240;
function createActor(size, x, y, seed = 37) {
  const env = setup(size);
  const { context: ctx, In, masks } = env;
  const me = In.me;
  Object.assign(me, { x, y, stepMs: stride, walking: false });
  ctx.now = start;
  ctx.Date = class extends Date { static now() { return ctx.now; } };
  ctx.Math = Object.create(Math);
  ctx.Math.random = () => (seed = (Math.imul(1664525, seed) + 1013904223) >>> 0) / 4294967296;
  Object.assign(ctx.__r0.L1_MOD, { squadHumanCmdOn: true, squadHumanProfile: 'natural' });
  let sequence = 0, target = null;
  const reports = [], steps = [], blocked = [];
  const mark = ctx.__navMarkBlocked;
  ctx.__navMarkBlocked = (x, y, reason, ms) => {
    blocked.push({ x, y, reason, at: ctx.now });
    mark(x, y, reason, ms);
  };
  ctx.autoStatus = msg => reports.push(msg);

  function depart(tx, ty, mode = 'none') {
    assert.ok(!env.hunt.active);
    target = { spotRun: true, x: tx, y: ty, mapId: 42, arriveRadius: 1, autoMode: mode };
    assert.equal(env.cmd(++sequence, 'group-hunt', target), true);
  }
  function check() {
    const arrived = !env.hunt.active && env.hunt.lastOutcome === 'arrived';
    if (arrived || In.autoOn) {
      assert.equal(In.mapId, target.mapId);
      assert.ok(autoDist(me, target) <= target.arriveRadius, 'arrival must be on the actual target');
      assert.equal(env.hunt.lastCmdId, 'mc_' + sequence + '_1000');
    }
    if (In.autoOn) assert.ok(arrived && target.autoMode === 'game', 'premature AUTO');
    return arrived;
  }
  function tick(ms = stride) {
    ctx.now += ms;
    me.walking = false;
    env.tick(ctx.now);
    check();
  }
  function advance() {
    if (!In.path?.length) return;
    const step = ctx.__r0.__L1_mapNavCtl.spotStep(false, d => {
      const nx = me.x + u[d], ny = me.y + f[d], k = key(nx, ny);
      assert.ok(env.canStep(me.x, me.y, d), 'no wall crossing or diagonal clipping');
      assert.ok(env.reg[(ny >> 3) * (size / 8) + (nx >> 3)]?.ready, 'unloaded cell');
      for (const kind of ['occupiedInt', 'pcInt', 'unsafeInt', 'portalExactInt', 'dynBlockInt', 'dynHardInt']) {
        assert.ok(!masks[kind].has(k), 'entered ' + kind + ' at ' + nx + ',' + ny);
      }
      Object.assign(me, { x: nx, y: ny, walking: true });
      steps.push({ x: nx, y: ny, d, at: ctx.now });
      return true;
    });
    assert.ok(step?.stepped || step?.replan, 'the route must remain under the spot controller');
    check();
    return step;
  }
  function finish(maxTicks) {
    for (let i = 0; i < maxTicks && env.hunt.active; i++) {
      tick();
      advance();
    }
    assert.ok(check(), 'failed to arrive: ' + (env.hunt.lastReason || env.hunt.status));
  }
  return { ...env, me, depart, tick, advance, check, finish, steps, blocked, reports };
}

function enableRegionStreaming(a, cold) {
  const { context: ctx, reg } = a;
  const d = ctx.zn.map.d, pending = new Set();
  if (cold) reg.forEach(r => { r.ready = false; });
  ctx.zn.wantRegions = (x0, y0, x1, y1) => {
    for (let ry = Math.max(0, y0 >> 3); ry <= Math.min(d.rny - 1, y1 >> 3); ry++) {
      for (let rx = Math.max(0, x0 >> 3); rx <= Math.min(d.rnx - 1, x1 >> 3); rx++) {
        const i = ry * d.rnx + rx;
        if (!reg[i].ready) pending.add(i);
      }
    }
  };
  // Unlike setup's all-region stub, the game loads ONLY requested tiles.
  ctx.__mmEnsureNavRegions = vm.runInContext('(()=>{let __mmLastBgDropAt=0;' +
    section('const __mmEnsureNavRegions=', 'const __mmSnapLoadedTile=') +
    ';return __mmEnsureNavRegions;})()', ctx);
  return () => {
    for (const index of pending) reg[index].ready = true;
    pending.clear();
  };
}

test('cold regions beyond a long wall are requested before declaring a nearby goal unreachable', () => {
  const a = createActor(192, 80, 80);
  for (let y = 37; y <= 123; y++) a.walls.add(key(84, y));
  const completeLoads = enableRegionStreaming(a, true);
  a.depart(88, 80);
  for (let i = 0; i < 170 && a.hunt.active; i++) {
    completeLoads();
    a.tick();
    a.advance();
  }
  assert.ok(a.check(), a.hunt.lastReason || a.hunt.status);
  assert.ok(a.steps.some(p => p.x === 84 && (p.y < 37 || p.y > 123)));
  assert.ok(a.steps.length >= 88);
});

for (const cold of [false, true]) {
  test('a 149-cell wall needs a 75-cell detour before approaching the goal (' +
       (cold ? 'streaming regions' : 'preloaded map') + ')', () => {
    const a = createActor(224, 96, 104);
    for (let y = 30; y <= 178; y++) a.walls.add(key(100, y));
    // Narrow side corridors keep the expansion count small. The three cells
    // directly ahead end at the wall, with no way out except backtracking.
    for (let y = 1; y < 223; y++) {
      a.walls.add(key(94, y));
      a.walls.add(key(106, y));
    }
    for (let x = 97; x < 100; x++) {
      a.walls.add(key(x, 103));
      a.walls.add(key(x, 105));
    }
    const completeLoads = enableRegionStreaming(a, cold);
    a.depart(104, 104);
    for (let i = 0; i < 260 && a.hunt.active; i++) {
      completeLoads();
      a.tick();
      a.advance();
      assert.ok(!(a.me.x > 96 && a.me.x < 100 && a.me.y === 104),
        'do not commit a partial route into the blind alley');
    }
    assert.ok(a.check(), a.hunt.lastReason || a.hunt.status);
    assert.ok(a.steps.some(p => p.x === 100 && Math.abs(p.y - 104) >= 75));
    assert.ok(a.steps.length >= 149);
  });
}

test('opposing travelers pass without stepping onto each other or giving up', () => {
  const a = createActor(40, 4, 18), b = createActor(40, 32, 18);
  a.depart(32, 18);
  b.depart(4, 18);
  for (let t = 0; t < 70 && (a.hunt.active || b.hunt.active); t++) {
    for (const [self, other] of [[a, b], [b, a]]) {
      if (!self.hunt.active) continue;
      const occupied = key(other.me.x, other.me.y);
      for (const set of [self.masks.pcInt, self.masks.occupiedInt]) {
        set.clear();
        set.add(occupied);
      }
      self.tick();
      self.advance();
      assert.ok(autoDist(self.me, other.me) > 0);
    }
  }
  assert.ok(a.check() && b.check());
  assert.ok([...a.steps, ...b.steps].some(p => p.y !== 18));
});

test('deterministic repeated trips repair newly blocked steps without crossing known hazards', t => {
  const kinds = ['occupiedInt', 'unsafeInt', 'dynHardInt', 'portalExactInt'];
  // Keep the usual regression fast. EDISON_NAV_ENDURANCE=1 drives each actor
  // for an hour of simulated movement, with no wall-clock sleeps.
  const trips = process.env.EDISON_NAV_ENDURANCE === '1' ? 400 : 8;
  let interrupted = 0, total = 0, shortest = Infinity;
  for (let actor = 0; actor < 4; actor++) {
    const a = createActor(48, 5, 16, 12345 + actor);
    for (let trip = 0; trip < trips; trip++) {
      const r = a.context.Math.random;
      const kind = kinds[(actor + trip) % kinds.length];
      a.depart(trip % 2 ? 5 : 41, 16 + Math.floor(r() * 10));
      for (let n = 3 + Math.floor(r() * 7); n > 0; n--) {
        a.tick();
        a.advance();
      }
      a.tick();
      const d = a.In.path[0];
      const k = key(a.me.x + u[d], a.me.y + f[d]);
      a.masks[kind].add(k);
      assert.ok(a.advance().replan, 'a new obstacle invalidates the queued step');
      interrupted++;
      a.finish(60);
      a.masks[kind].delete(k);
    }
    total += a.steps.length;
    shortest = Math.min(shortest, a.context.now - start);
  }
  assert.equal(interrupted, 4 * trips);
  assert.ok(total > 4 * trips * 32);
  if (trips === 400) assert.ok(shortest >= 3600000);
  t.diagnostic('4 simulated actors, ' + interrupted + ' interruptions, ' + total +
    ' legal steps, shortest simulated duration ' + (shortest / 1000) + ' s');
});

test('one-lane blockage triggers a short yield and recovers after the lane reopens', () => {
  const a = createActor(32, 4, 9);
  for (let x = 1; x < 31; x++) {
    a.walls.add(key(x, 8));
    a.walls.add(key(x, 10));
  }
  a.depart(26, 9, 'game');
  a.tick();
  a.advance();
  a.tick();
  const k = key(6, 9);
  a.masks.pcInt.add(k);
  a.masks.occupiedInt.add(k);
  assert.ok(a.advance().replan);
  a.tick();
  assert.ok(a.reports.some(s => s.includes('等待行人')));
  for (let i = 0; i < 7; i++) {
    a.tick();
    a.advance();
    assert.equal(a.me.x, 5);
    assert.ok(!a.In.autoOn);
  }
  a.masks.pcInt.clear();
  a.masks.occupiedInt.clear();
  a.finish(45);
  assert.ok(a.In.autoOn);
  assert.equal(a.blocked.length, 0, 'a passing player is not a permanent wall');
});

test('a frozen actor rejects its failed next cell and takes a different legal route after recovery', () => {
  const a = createActor(40, 4, 17);
  a.depart(28, 17, 'game');
  for (let i = 0; i < 10; i++) a.tick();
  assert.ok(a.blocked.some(p => p.x === 5 && p.y === 17 && p.reason === 'stalled-step'));
  assert.equal(a.me.x, 4);
  assert.ok(!a.In.autoOn);
  a.finish(50);
  assert.ok(a.In.autoOn);
  assert.ok(a.steps[0].y !== 17);
});

test('a real skill lock longer than the stationary threshold is not classified as a failed walk', () => {
  const a = createActor(32, 4, 9);
  a.depart(26, 9);
  a.In.castActUntil = start + 2600;
  while (a.context.now + stride < a.In.castActUntil) {
    a.tick();
    assert.equal(a.hunt.walkRetry, 0, 'waiting for the skill is not a stalled move');
    assert.ok(!a.In.path?.length, 'queued a path before the skill ended');
    assert.ok(a.hunt.active);
  }
  a.finish(40);
  assert.ok(a.steps[0].at >= a.In.castActUntil);
  assert.equal(a.blocked.length, 0);
});
