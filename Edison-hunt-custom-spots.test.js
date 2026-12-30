'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const SRC = fs.readFileSync(path.join(__dirname, 'Edison修改器-latest.user.js'), 'utf8');
const SRV_SRC = fs.readFileSync(path.join(__dirname, 'edison-local-sync', 'server.js'), 'utf8');

function sliceBetween(src, startNeedle, endNeedle) {
  const s = src.indexOf(startNeedle);
  assert.ok(s >= 0, 'missing startNeedle: ' + startNeedle);
  const e = src.indexOf(endNeedle, s);
  assert.ok(e > s, 'missing endNeedle: ' + endNeedle);
  return src.slice(s, e);
}

function buildSpotHarness({ monitorItems = [], bookmarks = [], curMap = 4, curX = 33400, curY = 32800 } = {}) {
  const spotCode = sliceBetween(SRC, 'const SPOT_HUNT_ID_BASE=', 'function huntRawTeleports(');
  const sameMapCode = sliceBetween(SRC, 'function huntSameMapNear(', 'function huntWarpNow(');

  const ghCalls = [];
  const autoStarts = [];
  const statuses = [];

  const ctx = {
    Number,
    Math,
    String,
    Array,
    Set,
    Map,
    Object,
    Date,
    __r0: {
      G: { inWorld: true, mapId: curMap, autoOn: false, me: { x: curX, y: curY } },
      L1_MOD: { autoHuntBookmarks: bookmarks, autoTownSpot: null },
      __L1_autoIsSafePos: () => false,
    },
    myAutoOn: false,
    huntWarpPending: null,
    huntWarpCancel() {},
    readSharedHuntBookmarks: () => bookmarks,
    autoDist: (a, b) => Math.max(Math.abs(a.x - b.x), Math.abs(a.y - b.y)),
    autoStatus: (msg, tone) => statuses.push({ msg, tone }),
    setMyAuto: (on, reason, skip) => autoStarts.push({ on, reason, skip }),
    groupHuntStart: (opts, cid) => {
      ghCalls.push({ opts, cid });
      return { ok: true, msg: 'started ' + opts.spotName };
    },
  };
  ctx.globalThis = ctx;
  vm.runInNewContext(
    `${spotCode}\n${sameMapCode}\nglobalThis.__out = { SPOT_HUNT_ID_BASE, huntMonitorLocState, huntCustomSpotId, huntCustomSpotEntries, huntStartCustomSpot, huntSameMapNear };`,
    ctx
  );
  ctx.__out.huntMonitorLocState.items = monitorItems;
  return { out: ctx.__out, ctx, ghCalls, autoStarts, statuses };
}

test('huntCustomSpotEntries merges monitor locations + shared bookmarks, deduplicates by map:x:y, and sorts cleanly', () => {
  const { out } = buildSpotHarness({
    monitorItems: [
      { id: 'loc_1', name: '地下監獄 (32830,32852)', mapId: 496, mapName: '地下監獄', x: 32830, y: 32852, useCount: 19, pinned: false },
      { id: 'loc_2', name: '3樓 冥法軍左下', mapId: 473, mapName: '3樓 冥法軍訓練場', x: 32733, y: 32827, useCount: 10, pinned: true },
    ],
    bookmarks: [
      { name: '地下監獄書籤', map: 496, x: 32830, y: 32852 }, // same map:x:y as loc_1 -> deduped as 'both'
      { name: '傲慢10樓掛點', map: 110, x: 32790, y: 32780 }, // bookmark-only
    ],
  });

  const list = out.huntCustomSpotEntries();
  assert.equal(list.length, 3);

  // Pinned item comes first
  assert.equal(list[0].name, '3樓 冥法軍左下');
  assert.equal(list[0].source, 'monitor');
  assert.equal(list[0].pinned, true);

  // Merged item has source='both' and higher useCount
  assert.equal(list[1].map, 496);
  assert.equal(list[1].x, 32830);
  assert.equal(list[1].y, 32852);
  assert.equal(list[1].source, 'both');
  assert.equal(list[1].monitorId, 'loc_1');
  assert.ok(list[1].bmRef);

  // Bookmark-only TOI item auto-computes toiFloor=10
  assert.equal(list[2].map, 110);
  assert.equal(list[2].toiFloor, 10);
  assert.equal(list[2].source, 'bookmark');
  assert.ok(list[2].id > out.SPOT_HUNT_ID_BASE);
});

test('huntStartCustomSpot dispatches cross-map groupHuntStart and starts AUTO immediately when already at coordinate', () => {
  const { out, ctx, ghCalls, autoStarts } = buildSpotHarness({ curMap: 4, curX: 33400, curY: 32800 });
  const spot = { id: out.huntCustomSpotId(496, 32830, 32852), map: 496, x: 32830, y: 32852, name: '地下監獄 (32830,32852)', customSpot: true };

  // From another map -> dispatches groupHuntStart with exact x,y and autoMode='edison'
  const r1 = out.huntStartCustomSpot(spot, true);
  assert.equal(r1.ok, true);
  assert.equal(ghCalls.length, 1);
  assert.equal(ghCalls[0].opts.mapId, 496);
  assert.equal(ghCalls[0].opts.x, 32830);
  assert.equal(ghCalls[0].opts.y, 32852);
  assert.equal(ghCalls[0].opts.autoMode, 'edison');
  assert.deepEqual({ ...ctx.__r0.L1_MOD.autoTownSpot }, { map: 496, x: 32830, y: 32852 });

  // Same map but 30 tiles away -> huntSameMapNear must be false so we walk to exact coordinate
  ctx.__r0.G.mapId = 496;
  ctx.__r0.G.me = { x: 32800, y: 32852 };
  assert.equal(out.huntSameMapNear(ctx.__r0.G, spot, 12), false);

  // Within 2 tiles -> already arrived, starts Edison AUTO directly without re-running groupHuntStart
  ctx.__r0.G.me = { x: 32829, y: 32852 };
  assert.equal(out.huntSameMapNear(ctx.__r0.G, spot, 12), true);
  const r2 = out.huntStartCustomSpot(spot, true);
  assert.equal(r2.ok, true);
  assert.equal(r2.already, true);
  assert.equal(ghCalls.length, 1);
  assert.equal(autoStarts.length, 1);
});

test('UI markup, catalog exclusion, and local-sync server origin allowlist are properly wired', () => {
  assert.match(SRC, /id="l1-spot-hunt-card"/);
  assert.match(SRC, /id="l1-hunt-spot-list"/);
  assert.match(SRC, /id="l1-hunt-spot-save"/);
  assert.match(SRC, /appendGroup\('📌 掛機常用座標',customSpots\)/);
  assert.match(SRC, /if\(!t\|\|t\.customSpot\|\|!Number\.isInteger\(\+t\.id\)/);
  assert.match(SRV_SRC, /isGameClientApiPath =[^\n]*\/api\/monitor\/locations/);
});
