'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const SRC = fs.readFileSync(path.join(__dirname, 'Edison修改器-latest.user.js'), 'utf8');

function sliceBetween(src, startNeedle, endNeedle) {
  const s = src.indexOf(startNeedle);
  assert.ok(s >= 0, 'missing startNeedle: ' + startNeedle);
  const e = src.indexOf(endNeedle, s);
  assert.ok(e > s, 'missing endNeedle: ' + endNeedle);
  return src.slice(s, e);
}

function buildToiHarness({ rawTeleports = [], invItems = [], curMap = 4, allowDown = true, passes = [] } = {}) {
  const rangeDef = sliceBetween(SRC, 'const HUNT_WARP_WAIT_MS=', 'const ANT_HUNT_ID_BASE=');
  const funcsCode = sliceBetween(SRC, 'let huntWarpPending=null;', 'function huntWarpCancel(');
  const passSet = new Set(passes);

  const ctx = {
    Number,
    Math,
    String,
    Array,
    Set,
    Map,
    Object,
    ANT_CAVE_HUNT_ENTRIES: [],
    OUM_DUNGEON_ENTRY: { id: 93001, map: 310, name: '歐姆', shortName: '歐姆', kind: '跨圖地監', cost: 0, portalX: 0, portalY: 0, routeHint: '' },
    CAVERN400_NORTH_ENTRY: { id: 94001, map: 400, name: '大洞穴北區', shortName: '北區', kind: '跨圖地監', cost: 0, portalX: 0, portalY: 0, routeHint: '' },
    LAS_DUNGEON_ENTRIES: [],
    __r0: {
      G: { inWorld: true, mapId: curMap, me: { x: 33400, y: 32800 } },
      L1_MOD: { autoToiDownwardShortcutOn: allowDown },
      __L1_tripTeleports: () => rawTeleports,
      __L1_toiNavCtl: {
        listItems: () => invItems,
        checkTeleportAccess: (tp) => {
          if (!tp.need) return { usable: true, via: 'warp', consumesScroll: false, label: '傳送點' };
          if (passSet.has(Number(tp.need))) return { usable: true, via: 'pass', consumesScroll: false, label: '已開通' };
          return { usable: false };
        },
      },
    },
  };
  ctx.globalThis = ctx;
  vm.runInNewContext(
    `${rangeDef}\n${funcsCode}\nglobalThis.__out = { TOI_HUNT_ID_BASE, TOI_HUNT_FLOOR_RANGES, toiCanWalkBetween, huntAvailableTeleports, huntResolveToiPlan };`,
    ctx
  );
  return ctx.__out;
}

test('toiCanWalkBetween enforces one-way downward barriers at 11F/21F/31F/41F', () => {
  const { toiCanWalkBetween } = buildToiHarness();

  // Blocked downward across 10-floor tier boundaries
  assert.equal(toiCanWalkBetween(11, 10), false);
  assert.equal(toiCanWalkBetween(21, 20), false);
  assert.equal(toiCanWalkBetween(31, 30), false);
  assert.equal(toiCanWalkBetween(41, 40), false);
  assert.equal(toiCanWalkBetween(15, 10), false);
  assert.equal(toiCanWalkBetween(25, 18), false);

  // Allowed downward within the same 10-floor tier
  assert.equal(toiCanWalkBetween(2, 1), true);
  assert.equal(toiCanWalkBetween(10, 5), true);
  assert.equal(toiCanWalkBetween(15, 11), true);
  assert.equal(toiCanWalkBetween(20, 12), true);
  assert.equal(toiCanWalkBetween(25, 21), true);

  // Allowed upward across all floors including tier boundaries
  assert.equal(toiCanWalkBetween(2, 10), true);
  assert.equal(toiCanWalkBetween(10, 11), true);
  assert.equal(toiCanWalkBetween(11, 20), true);
  assert.equal(toiCanWalkBetween(20, 21), true);
  assert.equal(toiCanWalkBetween(21, 30), true);
  assert.equal(toiCanWalkBetween(31, 40), true);
});

test('10F/20F/30F/40F NEVER warp into 11F/21F/31F/41F even when all passes/scrolls & allowDown=true', () => {
  const out = buildToiHarness({
    rawTeleports: [
      { id: 52, map: 102, x: 32796, y: 32800, name: '傲慢之塔 2樓', kind: '地監', lv: 45, cost: 2000 },
      { id: 61, map: 111, x: 32796, y: 32800, name: '傲慢之塔 11樓', kind: '地監', need: 40289 },
      { id: 71, map: 121, x: 32796, y: 32800, name: '傲慢之塔 21樓', kind: '地監', need: 40290 },
      { id: 81, map: 131, x: 32796, y: 32800, name: '傲慢之塔 31樓', kind: '地監', need: 40291 },
      { id: 91, map: 141, x: 32796, y: 32800, name: '傲慢之塔 41樓', kind: '地監', need: 40292 },
    ],
    passes: [40289, 40290, 40291, 40292],
    invItems: [
      { id: 901, floor: 11, kind: 'scroll', name: '傲慢之塔 11樓傳送卷軸' },
      { id: 902, floor: 21, kind: 'scroll', name: '傲慢之塔 21樓傳送卷軸' },
      { id: 903, floor: 31, kind: 'scroll', name: '傲慢之塔 31樓傳送卷軸' },
      { id: 904, floor: 41, kind: 'scroll', name: '傲慢之塔 41樓傳送卷軸' },
    ],
    curMap: 4,
    allowDown: true,
  });

  // 10F must start at 2F (climb UP 8), NEVER 11F!
  const p10 = out.huntResolveToiPlan(10);
  assert.equal(p10.ok, true);
  assert.equal(p10.entry.floor, 2);
  assert.equal(p10.entry.dir, 'up');
  assert.equal(p10.entry.floors, 8);

  // 20F must start at 11F (climb UP 9), NEVER 21F!
  const p20 = out.huntResolveToiPlan(20);
  assert.equal(p20.ok, true);
  assert.equal(p20.entry.floor, 11);
  assert.equal(p20.entry.dir, 'up');
  assert.equal(p20.entry.floors, 9);

  // 30F must start at 21F (climb UP 9), NEVER 31F!
  const p30 = out.huntResolveToiPlan(30);
  assert.equal(p30.ok, true);
  assert.equal(p30.entry.floor, 21);
  assert.equal(p30.entry.dir, 'up');
  assert.equal(p30.entry.floors, 9);

  // 40F must start at 31F (climb UP 9), NEVER 41F!
  const p40 = out.huntResolveToiPlan(40);
  assert.equal(p40.ok, true);
  assert.equal(p40.entry.floor, 31);
  assert.equal(p40.entry.dir, 'up');
  assert.equal(p40.entry.floors, 9);
});

test('Standing on 11F wanting 10F (or 21F wanting 20F) does NOT try to walk down via hereCand', () => {
  const rawTeleports = [
    { id: 52, map: 102, x: 32796, y: 32800, name: '傲慢之塔 2樓', kind: '地監', lv: 45, cost: 2000 },
    { id: 61, map: 111, x: 32796, y: 32800, name: '傲慢之塔 11樓', kind: '地監', need: 40289 },
  ];

  // Currently on 11F (map 111), target 10F -> must warp to 2F and climb up
  const from11 = buildToiHarness({ rawTeleports, passes: [40289], curMap: 111, allowDown: true });
  const p10 = from11.huntResolveToiPlan(10);
  assert.equal(p10.ok, true);
  assert.equal(p10.mode, 'warp-climb');
  assert.equal(p10.entry.via, 'warp');
  assert.equal(p10.entry.floor, 2);

  // Currently on 21F (map 121), target 20F -> must warp to 11F and climb up
  const from21 = buildToiHarness({ rawTeleports, passes: [40289], curMap: 121, allowDown: true });
  const p20 = from21.huntResolveToiPlan(20);
  assert.equal(p20.ok, true);
  assert.equal(p20.mode, 'warp-climb');
  assert.equal(p20.entry.via, 'warp');
  assert.equal(p20.entry.floor, 11);

  // Currently on 15F (map 115), target 14F (same tier, 1 floor down vs 3 floors up from 11F) -> walks down directly
  const from15 = buildToiHarness({ rawTeleports, passes: [40289], curMap: 115, allowDown: true });
  const p14 = from15.huntResolveToiPlan(14);
  assert.equal(p14.ok, true);
  assert.equal(p14.mode, 'climb');
  assert.equal(p14.entry.via, 'here');
  assert.equal(p14.entry.dir, 'down');
  assert.equal(p14.entry.floors, 1);
});

test('huntAvailableTeleports includes all Tower of Insolence 1F-10F even when teleports.json has 2F directly', () => {
  const out = buildToiHarness({
    rawTeleports: [
      { id: 52, map: 102, x: 32796, y: 32800, name: '傲慢之塔 2樓', kind: '地監', lv: 45, cost: 2000 },
      { id: 61, map: 111, x: 32796, y: 32800, name: '傲慢之塔 11樓', kind: '地監', need: 40289 },
    ],
  });

  const list = out.huntAvailableTeleports();
  for (let fl = 1; fl <= 10; fl++) {
    const entry = list.find((t) => t.id === out.TOI_HUNT_ID_BASE + fl);
    assert.ok(entry, `missing TOI ${fl}F entry`);
    assert.equal(entry.map, 100 + fl);
    assert.equal(entry.toiFloor, fl);
    assert.equal(entry.toiClimb, true);
    assert.equal(entry.name, `傲慢之塔 ${fl}樓`);
    if (fl === 2) {
      assert.equal(entry.directWarpId, 52);
      assert.equal(entry.noTp, false);
    }
  }
});

test('huntResolveToiPlan routes TOI 1F via 2F downward when only 2F warp exists, and prefers direct 1F if available', () => {
  const only2 = buildToiHarness({
    rawTeleports: [
      { id: 52, map: 102, x: 32796, y: 32800, name: '傲慢之塔 2樓', kind: '地監', lv: 45, cost: 2000 },
    ],
    curMap: 4,
    allowDown: false,
  });
  const p1via2 = only2.huntResolveToiPlan(1);
  assert.equal(p1via2.ok, true);
  assert.equal(p1via2.entry.floor, 2);
  assert.equal(p1via2.entry.dir, 'down');
  assert.equal(p1via2.entry.floors, 1);

  const has1 = buildToiHarness({
    rawTeleports: [
      { id: 51, map: 101, x: 32796, y: 32800, name: '傲慢之塔 1樓', kind: '地監', lv: 45, cost: 1000 },
      { id: 52, map: 102, x: 32796, y: 32800, name: '傲慢之塔 2樓', kind: '地監', lv: 45, cost: 2000 },
    ],
    curMap: 4,
  });
  const p1direct = has1.huntResolveToiPlan(1);
  assert.equal(p1direct.ok, true);
  assert.equal(p1direct.entry.floor, 1);
  assert.equal(p1direct.entry.floors, 0);
  assert.equal(p1direct.entry.warpId, 51);
});

test('UI includes 1~10F quick-select band and optgroup', () => {
  assert.match(SRC, /data-toi-band="1-10"/);
  assert.match(SRC, /傲慢之塔 1～10 樓/);
});
