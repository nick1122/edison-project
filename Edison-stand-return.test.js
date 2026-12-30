'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const SOURCE = fs.readFileSync(path.join(__dirname, 'Edison修改器-latest.user.js'), 'utf8');

function extractStandHarness(opts = {}) {
  const iPatrolStyle = SOURCE.indexOf('function autoEffectivePatrolStyle(');
  const iPatrolStyleEnd = SOURCE.indexOf('function huntFindSelected(', iPatrolStyle);
  const iLeash = SOURCE.indexOf('function autoEnforceHomeLeash(');
  const iLeashEnd = SOURCE.indexOf('let autoSpellStatus=', iLeash);
  const iStuck = SOURCE.indexOf('function autoCheckStuck(');
  const iStuckEnd = SOURCE.indexOf('function autoRangedMove(', iStuck);
  assert.ok(iPatrolStyle > 0 && iPatrolStyleEnd > iPatrolStyle);
  assert.ok(iLeash > 0 && iLeashEnd > iLeash);
  assert.ok(iStuck > 0 && iStuckEnd > iStuck);

  const moveCalls = [];
  const statusLogs = [];
  let tileOccupied = !!opts.homeOccupied;

  const autoState = Object.assign({
    home: { x: 32750, y: 32810 },
    goal: null,
    target: null,
    castHitTarget: null,
    returningHome: false,
    returnHomeAt: 0,
    returnHomeStartedAt: 0,
    returnHomeBestDist: Infinity,
    returnHomeBestAt: 0,
    returnHomeFails: 0,
    returnHomeBackoffUntil: 0,
    navFailures: 0,
    navBackoffUntil: 0,
    navSegments: 0,
    navLastSuccessAt: 0,
    lastCommandAt: 0,
    lastMovedAt: 0,
    lastProgressAt: 0,
    stuckCount: 0,
    flank: 0,
    idleTpRoam: false,
    navModeLabel: ''
  }, opts.state || {});

  const G = {
    inWorld: true,
    mapId: 4,
    me: { x: opts.meX ?? 32750, y: opts.meY ?? 32810, walking: false },
    path: null,
    goal: null
  };

  const ctx = {
    AUTO_STUCK_MS: 1600,
    __r0: {
      G,
      L1_MOD: Object.assign({
        autoHuntMode: 'current',
        autoPatrolStyle: 'stand',
        autoPatrol: false,
        autoFreeFind: false,
        autoPatrolRadius: 10,
        autoAvoidSafeZone: true,
        autoNoMobTpOn: false
      }, opts.mod || {}),
      __L1_isTileOccupied: (x, y) => tileOccupied && x === autoState.home.x && y === autoState.home.y,
      __L1_autoSafePatrolMove: (tx, ty, preview, instant, mOpts) => {
        moveCalls.push({ tx, ty, preview, instant, opts: mOpts });
        if (opts.blockMove) return null;
        return { x: tx, y: ty, steps: Math.max(Math.abs(tx - G.me.x), Math.abs(ty - G.me.y)) };
      }
    },
    autoState,
    squadIsFollowAutoActive: () => !!opts.squadFollow,
    autoDist: (a, b) => Math.max(Math.abs(Math.round(a.x) - Math.round(b.x)), Math.abs(Math.round(a.y) - Math.round(b.y))),
    autoStopAttack: () => {},
    autoClearOwnRoute: () => { autoState.goal = null; G.path = null; G.goal = null; },
    autoSpellClearTimer: () => {},
    autoStatus: (msg, tone) => statusLogs.push({ msg, tone }),
    autoCheckNoMobTeleport: () => false,
    autoRange: () => 1,
    autoRangedInRange: () => false,
    autoHasLOS: () => false,
    autoSkipTarget: () => {},
    Date, Math, Number, String, Boolean, Array, Object, Infinity
  };

  vm.runInNewContext(
    SOURCE.slice(iPatrolStyle, iPatrolStyleEnd) + '\n' +
    SOURCE.slice(iLeash, iLeashEnd) + '\n' +
    SOURCE.slice(iStuck, iStuckEnd),
    ctx
  );

  return {
    ctx, G, autoState, moveCalls, statusLogs,
    setHomeOccupied: (v) => { tileOccupied = !!v; }
  };
}

test('stand mode: stays idle on exact starting tile and walks back when drifted by >= 1 tile', () => {
  const h = extractStandHarness({ meX: 32750, meY: 32810 });
  assert.equal(h.ctx.autoEnforceHomeLeash(h.G, 10000), false);
  assert.equal(h.moveCalls.length, 0);

  // Drift 3 tiles away in 'current' mode -> must walk back to exact starting tile (32750, 32810)
  h.G.me.x = 32753;
  h.G.me.y = 32811;
  assert.equal(h.ctx.autoEnforceHomeLeash(h.G, 11000), true);
  assert.equal(h.autoState.returningHome, true);
  assert.equal(h.moveCalls.length, 1);
  assert.equal(h.moveCalls[0].tx, 32750);
  assert.equal(h.moveCalls[0].ty, 32810);
  assert.equal(h.moveCalls[0].opts.returnHome, true);
  assert.equal(h.moveCalls[0].opts.exactHome, true);

  // Moving to 1 tile away: autoCheckStuck must NOT prematurely clear return-home goal in stand mode!
  h.G.me.x = 32751;
  h.G.me.y = 32810;
  h.G.me.walking = true;
  assert.equal(h.ctx.autoCheckStuck(11500), false);
  assert.ok(h.autoState.goal && h.autoState.goal.kind === 'return-home', 'stand mode must keep return-home goal at dist=1 until dist=0');

  // Arrive on exact starting tile -> finishes return cleanly
  h.G.me.x = 32750;
  h.G.me.y = 32810;
  h.G.me.walking = false;
  assert.equal(h.ctx.autoEnforceHomeLeash(h.G, 12000), false);
  assert.equal(h.autoState.returningHome, false);
  assert.equal(h.autoState.goal, null);
  assert.match(h.autoState.navModeLabel, /原地待命/);
});

test('stand mode: when adjacent to occupied starting tile, yields to clear mob then returns once free', () => {
  const h = extractStandHarness({ meX: 32751, meY: 32810, homeOccupied: true });
  // 1 tile away and exact starting tile is occupied -> yield briefly so AUTO can kill the mob
  assert.equal(h.ctx.autoEnforceHomeLeash(h.G, 20000), false);
  assert.equal(h.autoState.returningHome, false);
  assert.equal(h.moveCalls.length, 0);
  assert.match(h.autoState.navModeLabel, /起點被佔用/);

  // Mob dies and tile clears -> after short 1.8s backoff, steps right back onto exact starting tile
  h.setHomeOccupied(false);
  assert.equal(h.ctx.autoEnforceHomeLeash(h.G, 22000), true);
  assert.equal(h.autoState.returningHome, true);
  assert.equal(h.moveCalls.length, 1);
  assert.equal(h.moveCalls[0].tx, 32750);
  assert.equal(h.moveCalls[0].ty, 32810);
});
