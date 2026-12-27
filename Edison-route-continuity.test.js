'use strict';

// Reuse the isolated grid and the extracted production functions without
// registering the other test file's test cases a second time.
const test = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const { compileFunction } = require('node:vm');
const fixture = join(__dirname, 'Edison-spot-navigation.test.js');
const code = readFileSync(fixture, 'utf8');
const end = code.indexOf("test('live movement masks");
assert.ok(end > 0, 'spot navigation fixture boundary');
const { setup, trace, key, u, f } = compileFunction(
  code.slice(0, end) + '\nreturn {setup, trace, key, u, f};',
  ['require', '__dirname'], { filename: fixture }
)(require, __dirname);

function consumeStep(env) {
  const { me, path } = env.In;
  const dir = path.shift();
  assert.ok(env.canStep(me.x, me.y, dir));
  me.x += u[dir];
  me.y += f[dir];
}

function endpoint(env, x, y) {
  const pos = trace(env, env.In.path);
  assert.deepEqual([pos.x, pos.y], [x, y]);
  return pos;
}

test('a pause between steps keeps the current route without repeating the first movement', () => {
  const env = setup(128);
  env.In.me.walking = false;
  const run = { run: 'interstep' };
  assert.ok(env.walk(80, 40, run).ok);
  const path = env.In.path;
  const searches = env.context.__navMem.smartAstarHits;
  for (let i = 0; i < 3; i++) {
    env.context.now += 260;
    assert.ok(env.walk(80, 40, run).ok);
    assert.ok(env.In.path === path, 'path was unnecessarily replaced');
    assert.equal(env.context.__navMem.smartAstarHits, searches);
    consumeStep(env);
  }
  endpoint(env, 80, 40);
});

test('an immediate movement during commit and subsequent shifts stay aligned', () => {
  const env = setup();
  const commit = env.context.__autoCommitPath;
  let commits = 0;
  env.context.__autoCommitPath = (path, x, y, kick) => {
    commits++;
    commit(path, x, y);
    if (kick) {
      consumeStep(env);
      env.In.me.walking = true;
    }
  };
  const run = { run: 'kick' };
  assert.ok(env.walk(20, 5, run).ok);
  assert.equal(env.In.me.x, 6);
  assert.equal(env.In.path.length, 14);
  for (const walking of [true, false, true]) {
    consumeStep(env);
    env.context.now += 350;
    env.In.me.walking = walking;
    assert.ok(env.walk(20, 5, run).ok);
    assert.equal(commits, 1);
    endpoint(env, 20, 5);
  }
});

test('a position correction invalidates the suffix even if the goal is unchanged', () => {
  const env = setup(128);
  env.walk(80, 40);
  env.In.me.y = 7;
  env.In.me.walking = true;
  env.context.now += 350;
  assert.ok(env.walk(80, 40).ok);
  endpoint(env, 80, 40);
});

test('a long wall in a loaded region is routed around before walking into a dead end', () => {
  const env = setup(128);
  Object.assign(env.In.me, { x: 45, y: 60 });
  for (let y = 30; y <= 90; y++) env.walls.add(key(50, y));
  const leg = env.walk(57, 60);
  assert.ok(leg.ok);
  assert.equal(leg.partial, false);
  const { cells } = endpoint(env, 57, 60);
  assert.ok(cells.some(cell => (cell >> 16) === 50 && Math.abs((cell & 65535) - 60) > 30));
});

test('a transient occupant in a single-file corridor clears before the next attempt', () => {
  const env = setup();
  for (let x = 1; x <= 46; x++) {
    env.walls.add(key(x, 4));
    env.walls.add(key(x, 6));
  }
  const run = { run: 'corridor' };
  env.walk(20, 5, run);
  env.In.me.walking = true;
  env.masks.occupiedInt.add(key(6, 5));
  env.context.now += 350;
  env.walk(20, 5, run);
  assert.ok(!env.In.path?.length, 'blocked step must not remain queued');
  assert.equal(env.In.me.x, 5);
  env.In.me.walking = false;
  env.masks.occupiedInt.clear();
  env.context.now += 400;
  assert.ok(env.walk(20, 5, run).ok);
  endpoint(env, 20, 5);
  assert.ok(!env.masks.dynBlockInt.has(key(6, 5)), 'transient occupancy is not a failed move');
});

test('by default an occupied next tile with open flanks causes an immediate detour', () => {
  const env = setup();
  env.walk(20, 5);
  env.In.me.walking = true;
  env.masks.occupiedInt.add(key(6, 5));
  const next = env.walk(20, 5);
  assert.ok(next.ok && !next.moving);
  assert.ok(!endpoint(env, 20, 5).cells.includes(key(6, 5)));
});

test('a replacement command rechecks the route including hazards beyond the lookahead', () => {
  const env = setup();
  env.walk(20, 5, { run: 'old' });
  env.In.me.walking = true;
  const hazard = key(16, 5);
  env.masks.unsafeInt.add(hazard);
  assert.ok(env.walk(20, 5, { run: 'replacement' }).ok);
  assert.ok(!endpoint(env, 20, 5).cells.includes(hazard));
});
