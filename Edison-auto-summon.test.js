'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const SOURCE = fs.readFileSync(path.join(__dirname, 'Edison修改器-latest.user.js'), 'utf8');

function extractSummonCtlHarness(opts = {}) {
  const start = SOURCE.indexOf('const __sumNormSkillPref=');
  const end = SOURCE.indexOf(';try{__sumSyncState', start);
  assert.ok(start > 0 && end > start, 'could not locate summon controller block');

  const skills = {
    51: { sid: 51, name: '召喚術', lv: 7, bit: 1 << 2, mp: 40, hp: 0, target: 'none', item: 40318, itemN: 1, itemName: '魔法寶石' },
    154: { sid: 154, name: '召喚屬性精靈', lv: 19, bit: 1 << 1, mp: 30, hp: 0, target: 'none', item: 40319, itemN: 1, itemName: '精靈玉' },
    162: { sid: 162, name: '召喚強力屬性精靈', lv: 20, bit: 1 << 1, mp: 50, hp: 0, target: 'none', item: 40319, itemN: 1, itemName: '精靈玉' }
  };

  const usedSkills = [];
  const npcActions = [];
  const In = {
    inWorld: true,
    me: { id: 1, name: opts.name || 'ElfTester' },
    dead: false,
    reconnecting: false,
    autoOn: false,
    mapId: 4,
    st: { type: opts.clsType ?? 2, cha: opts.cha ?? 12, int: opts.int ?? 12, level: opts.level ?? 52, mp: opts.mp ?? 200, hp: 500, silenced: false },
    elfAttr: opts.elfAttr !== undefined ? opts.elfAttr : 2,
    skillMasks: new Array(22).fill(0),
    comps: opts.comps || [],
    inv: new Map(),
    castUntil: 0,
    castActUntil: 0,
    atk: false,
    atkNext: 0
  };
  for (const sid of (opts.learned || [])) {
    const sp = skills[sid];
    if (sp) In.skillMasks[sp.lv - 1] |= sp.bit;
  }

  const invCounts = Object.assign({ 40318: 20, 40319: 20 }, opts.items || {});
  const ctx = {
    __r0: { L1_MOD: Object.assign({ autoSummonSkill: opts.autoSummonSkill ?? 'auto', autoSummonEquipSwapOn: true, autoSummonEquipSet: 2 }, opts.mod || {}) },
    __lv: {
      En: {
        useSkill: (sid) => usedSkills.push(sid),
        npcAction: (cid, act) => npcActions.push({ cid, act }),
        gearSet: () => {},
        handlers: {}
      }
    },
    __edH: (conn, ev) => { conn.handlers[ev] = conn.handlers[ev] || []; return conn.handlers[ev]; },
    __edWrapMethod: () => {},
    __edisonSummon: opts.edisonSummon || { blocked: () => opts.wizBlocked || '' },
    __sumTable: { auto: { cost: 8, cap: 34, bonus: 6 }, ringId: 20284 },
    __sumEnsureTable: () => {},
    __sumResolveRingEntry: () => null,
    __sumCalcSlotsLeft: () => opts.wizSlotsLeft ?? 2,
    __sumCheckBusy: () => '',
    __sumWorldAt: 0,
    __sumCompsSynced: true,
    __sumWasInWorld: true,
    __sumLastCount: 0,
    __sumLastMapId: 4,
    __sumAutoCastAt: 0,
    __sumAutoPickFails: 0,
    __sumLastAutoPickAt: 0,
    __sumLastPickFailAt: 0,
    __sumAggroSent: new Map(),
    __hookedSummonConns: new WeakSet(),
    __wrappedSummonObjs: new WeakSet(),
    __gsState: { on: true, sum: false, sets: [[], []] },
    __gsHandleState: () => {},
    __gsReadCur: () => 1,
    __gsJob: null,
    __gsClearJob: () => {},
    __gsFinishJob: () => {},
    __gsEquippedSig: () => '',
    __soBySid: (sid) => skills[sid] || null,
    In,
    zn: { ready: true },
    Ba: new Set(),
    Qa: () => '',
    Ka: (tid) => Number(invCounts[tid]) || 0,
    M: (x) => x,
    W: new Map(),
    Oa: () => {},
    Xa: () => {},
    v: () => 0,
    yc: () => false,
    performance: { now: () => 5000 },
    setTimeout: (fn) => { fn(); return 1; },
    clearTimeout: () => {},
    Date, Math, Number, String, Boolean, Array, Object, Set, Map
  };

  const snippet = SOURCE.slice(start, end);
  vm.runInNewContext(snippet, ctx);
  return { ctl: ctx.__r0.__L1_autoSummonCtl, ctx, usedSkills, npcActions, In };
}

test('autoSummon: auto mode selects Elf 162 -> 154 -> Wizard 51 and supports explicit override', () => {
  const elfBoth = extractSummonCtlHarness({ clsType: 2, learned: [154, 162] });
  const info1 = elfBoth.ctl.info();
  assert.equal(info1.sid, 162);
  assert.equal(info1.isElfSummon, true);
  assert.equal(info1.learned, true);
  assert.equal(info1.itemId, 40319);
  assert.equal(info1.itemName, '精靈玉');
  assert.equal(info1.slotsLeft, 1);
  assert.deepEqual(Array.from(info1.learnedSids), [154, 162]);

  // Explicit override to 154
  elfBoth.ctx.__r0.L1_MOD.autoSummonSkill = 154;
  const info154 = elfBoth.ctl.info();
  assert.equal(info154.sid, 154);
  assert.equal(info154.spellName, '召喚屬性精靈');
  const cast154 = elfBoth.ctl.cast(0);
  assert.equal(cast154.ok, true);
  assert.equal(cast154.sid, 154);
  assert.equal(cast154.isElf, true);
  assert.equal(cast154.ringOn, false);
  assert.deepEqual(elfBoth.usedSkills, [154]);

  // Wizard auto mode still selects 51
  const wiz = extractSummonCtlHarness({ clsType: 3, learned: [51] });
  const wizInfo = wiz.ctl.info();
  assert.equal(wizInfo.sid, 51);
  assert.equal(wizInfo.isElfSummon, false);
  assert.equal(wizInfo.itemId, 40318);
  assert.equal(wizInfo.itemName, '魔法寶石');
});

test('autoSummon: Elf enforces max-1 companion rule, elfAttr check, reagent check, and aggressive mode on kind 4/5', () => {
  // 1) Active elemental spirit (kind=5) -> count=1, slotsLeft=0, aggressive works
  const activeElf = extractSummonCtlHarness({
    clsType: 2,
    learned: [162],
    comps: [{ id: 8801, kind: 5, name: '火之強力精靈', hp: 300, st: 2, endAt: 65000 }]
  });
  const aInfo = activeElf.ctl.info();
  assert.equal(aInfo.count, 1);
  assert.equal(aInfo.slotsLeft, 0);
  assert.equal(aInfo.blocked, '');
  assert.equal(aInfo.nonAggroCount, 1);
  const aggRes = activeElf.ctl.setAggressive(true);
  assert.equal(aggRes.ok, true);
  assert.equal(aggRes.sent, 1);
  assert.deepEqual(activeElf.npcActions, [{ cid: 8801, act: 'aggressive' }]);

  // 2) Pet (kind=1) occupying companion slot -> blocked
  const petElf = extractSummonCtlHarness({
    clsType: 2,
    learned: [154],
    comps: [{ id: 9001, kind: 1, name: '牧羊犬', hp: 100, st: 1 }]
  });
  const pInfo = petElf.ctl.info();
  assert.equal(pInfo.count, 0);
  assert.equal(pInfo.slotsLeft, 0);
  assert.equal(pInfo.blocked, '身邊已經有寵物或召喚獸');
  const pCast = petElf.ctl.cast(0);
  assert.equal(pCast.wait, 'blocked');
  assert.equal(pCast.reason, '身邊已經有寵物或召喚獸');

  // 3) Missing elemental attribute (elfAttr=0) -> attrBlocked
  const noAttrElf = extractSummonCtlHarness({ clsType: 2, learned: [154], elfAttr: 0 });
  const naInfo = noAttrElf.ctl.info();
  assert.equal(naInfo.learned, false);
  assert.match(naInfo.attrBlocked, /精靈屬性/);
  const naCast = noAttrElf.ctl.cast(0);
  assert.equal(naCast.wait, 'blocked');

  // 4) Out of 精靈玉 -> wait: no-item
  const noGemElf = extractSummonCtlHarness({ clsType: 2, learned: [162], items: { 40319: 0 } });
  const ngCast = noGemElf.ctl.cast(0);
  assert.equal(ngCast.wait, 'no-item');
  assert.equal(ngCast.itemName, '精靈玉');
});

test('autoSummon: autoSummonNeedsMore caps Elf at 1 and never triggers Wizard gear-swap', () => {
  const start = SOURCE.indexOf('function autoSummonNeedsMore(');
  const end = SOURCE.indexOf('function autoSummonEquipClearTimers(', start);
  assert.ok(start > 0 && end > start);
  const fnCtx = {
    autoSummonIsMapBlocked: (t) => Boolean(t && /地圖|安全區|禁止召喚/.test(String(t))),
    autoSummonState: { peakCount: 0, swapCap: {}, capAtCount: 0 },
    autoSummonEffectiveSwap: () => ({ active: true, setNum: 2, fromGameSum: false }),
    autoSummonCapSig: () => '',
    __r0: {}
  };
  vm.runInNewContext(SOURCE.slice(start, end), fnCtx);

  const emptyNeed = fnCtx.autoSummonNeedsMore(
    { isElfSummon: true, count: 0, slotsLeft: 1, blocked: '' },
    { autoSummonEquipSwapOn: true, autoSummonTargetCount: 4 },
    { phase: 'idle' }
  );
  assert.equal(emptyNeed.need, true);
  assert.equal(emptyNeed.goal, 1);
  assert.equal(emptyNeed.canSwapLiftBlock, false);
  assert.equal(emptyNeed.effSwap.active, false);

  const fullNeed = fnCtx.autoSummonNeedsMore(
    { isElfSummon: true, count: 1, slotsLeft: 0, blocked: '' },
    { autoSummonEquipSwapOn: true, autoSummonTargetCount: 4 },
    { phase: 'idle' }
  );
  assert.equal(fullNeed.need, false);
  assert.equal(fullNeed.reason, 'full');
  assert.equal(fullNeed.goal, 1);
});

test('autoSummon UI includes Elf summon skill selector and dynamic reagent labels', () => {
  assert.match(SOURCE, /id="s-auto-summon-skill"/);
  assert.match(SOURCE, /妖精・召喚強力屬性精靈/);
  assert.match(SOURCE, /妖精・召喚屬性精靈/);
  assert.match(SOURCE, /魔法寶石／精靈玉不足時自動購買/);
  assert.match(SOURCE, /value="remote-or-market"/);
  assert.match(SOURCE, /value="market-only"/);
  assert.match(SOURCE, /id="s-auto-summon-buygem-maxprice"/);
  assert.match(SOURCE, /autoSummonBuyGemMarketMaxUnit:40/);
});

test('autoSummon: Exchange spirit gem buyer buys 100 under <=40 gold cap (multi-stack + partial) and skips >40', () => {
  const start = SOURCE.indexOf('function autoSummonGemBuyThreshold(');
  const end = SOURCE.indexOf('function autoSummonTick(', start);
  assert.ok(start > 0 && end > start, 'could not locate autoSummonGemBuy block');

  const browseCalls = [];
  const buyCalls = [];
  let gold = 100000;
  let npcWait = 'no-merchant';
  let fastScheduled = 0;

  const autoSummonState = {
    gemBuy: {
      busy: false, lastTryAt: 0, pauseUntil: 0, failStreak: 0,
      totalBought: 0, totalSpent: 0, lastBoughtAt: 0, lastMsg: '',
      waitingNpcsAt: 0, waitingNpcsMap: null, lastNoMerchantMap: null, lastNoMerchantAt: 0,
      mkt: null
    },
    status: ''
  };

  const ctx = {
    __r0: {
      L1_MOD: {
        autoSummonOn: true,
        autoSummonScope: 'always',
        autoSummonBuyGemOn: true,
        autoSummonBuyGemMin: 10,
        autoSummonBuyGemQty: 100,
        autoSummonBuyGemMode: 'remote-or-market',
        autoSummonBuyGemMarketMaxUnit: 40,
      },
      G: { inWorld: true, mapId: 101, autoOn: false },
      __L1_gemBuyCtl: {
        isBusy: () => false,
        startBuy: () => ({ wait: npcWait }),
      },
      __L1_marketCtl: {
        ready: () => true,
        nativeOpen: () => false,
        gold: () => gold,
        parseEntry: (e) => e,
        browse: (cat, sort, q, page) => { browseCalls.push({ cat, sort, q, page }); return true; },
        buyListing: (id, qty) => { buyCalls.push({ id, qty }); return true; },
      },
    },
    autoSummonState,
    autoSummonScopeActive: () => true,
    autoSummonEquipBusy: () => false,
    autoSummonScheduleFast: () => { fastScheduled++; },
    autoEscapeInFlight: () => false,
    marketRunActive: () => false,
    anomalyLogAdd: () => {},
    pk: { enabled: false },
    huntWarpPending: null,
    tripRun: null,
    tripNpcFn: {},
    tripNpcFnFails: 0,
    tripLoadNpcFn: () => {},
    patchReady: true,
    clamp: (n, a, b, f) => (Number.isFinite(+n) ? Math.max(a, Math.min(b, +n)) : f),
    Date, Math, Number, String, Boolean, Array, Object, Set, Map
  };

  vm.runInNewContext(SOURCE.slice(start, end), ctx);

  const info = { inWorld: true, dead: false, reconnecting: false, stunned: false, mapId: 101, itemId: 40319, itemName: '精靈玉', itemHave: 8, itemNeed: 1 };
  const t0 = 5_000_000;

  // 1) remote-or-market on dungeon map with no NPC -> auto-starts Exchange browse for 精靈玉 (qty 100, cap <=40)
  assert.equal(ctx.autoSummonGemBuyTick(info, t0, false), true);
  assert.equal(browseCalls.length, 1);
  assert.deepEqual(browseCalls[0], { cat: 0, sort: 0, q: '精靈玉', page: 0 });
  assert.equal(autoSummonState.gemBuy.mkt.targetQty, 100);
  assert.equal(autoSummonState.gemBuy.mkt.maxUnit, 40);

  // 2) Browse result contains: own listing (30), wrong item (20), valid stack1 (60 @ 35), valid stack2 (200 @ 40), overpriced (50 @ 41)
  ctx.autoSummonGemMarketOnPacket({
    list: {
      cat: 0, sort: 0, page: 0, total: 5,
      list: [
        { id: 1, itemId: 40319, unit: 30, count: 100, mine: true, ench: 0, base: '精靈玉' },
        { id: 2, itemId: 40318, unit: 20, count: 100, mine: false, ench: 0, base: '魔法寶石' },
        { id: 3, itemId: 40319, unit: 41, count: 500, mine: false, ench: 0, base: '精靈玉' },
        { id: 4, itemId: 40319, unit: 40, count: 200, mine: false, ench: 0, base: '精靈玉' },
        { id: 5, itemId: 40319, unit: 35, count: 60, mine: false, ench: 0, base: '精靈玉' },
      ]
    }
  });
  // Must pick cheapest eligible id=5 (60 @ 35), full stack => buyArg=0
  assert.equal(buyCalls.length, 1);
  assert.deepEqual(buyCalls[0], { id: 5, qty: 0 });

  // 3) Ack buy 1 (60 bought, 40 remaining) -> enters wait-retry, then re-browses
  ctx.autoSummonGemMarketOnPacket({ result: { op: 4, code: 0 } });
  assert.equal(autoSummonState.gemBuy.mkt.bought, 60);
  assert.equal(autoSummonState.gemBuy.mkt.remQty, 40);
  assert.equal(autoSummonState.gemBuy.mkt.phase, 'wait-retry');

  // Drive retry tick after nextAt
  ctx.autoSummonGemBuyTick(info, autoSummonState.gemBuy.mkt.nextAt + 50, false);
  assert.equal(browseCalls.length, 2);

  // 4) Second browse returns stack id=4 (200 @ 40) and overpriced id=3 (500 @ 41) -> must partial-buy EXACTLY 40 from id=4!
  ctx.autoSummonGemMarketOnPacket({
    list: {
      cat: 0, sort: 0, page: 0, total: 2,
      list: [
        { id: 4, itemId: 40319, unit: 40, count: 200, mine: false, ench: 0, base: '精靈玉' },
        { id: 3, itemId: 40319, unit: 41, count: 500, mine: false, ench: 0, base: '精靈玉' },
      ]
    }
  });
  assert.equal(buyCalls.length, 2);
  assert.deepEqual(buyCalls[1], { id: 4, qty: 40 });

  // 5) Ack buy 2 -> total 100 bought (60*35 + 40*40 = 3700 gold), completes cleanly and schedules fast summon!
  ctx.autoSummonGemMarketOnPacket({ result: { op: 4, code: 0 } });
  assert.equal(autoSummonState.gemBuy.mkt, null);
  assert.equal(autoSummonState.gemBuy.totalBought, 100);
  assert.equal(autoSummonState.gemBuy.totalSpent, 3700);
  assert.ok(fastScheduled >= 1);
  assert.match(autoSummonState.gemBuy.lastMsg, /交易所已購得精靈玉 ×100/);

  // 6) market-only mode when all listings are > 40 (e.g. 41 gold): buys 0 and sets 60s cooldown!
  ctx.__r0.L1_MOD.autoSummonBuyGemMode = 'market-only';
  autoSummonState.gemBuy.pauseUntil = 0;
  assert.equal(ctx.autoSummonGemBuyTick(info, t0 + 5000, false), true);
  assert.equal(browseCalls.length, 3);
  ctx.autoSummonGemMarketOnPacket({
    list: {
      cat: 0, sort: 0, page: 0, total: 1,
      list: [{ id: 9, itemId: 40319, unit: 41, count: 500, mine: false, ench: 0, base: '精靈玉' }]
    }
  });
  assert.equal(buyCalls.length, 2, 'must NEVER buy listings priced above 40 gold');
  assert.equal(autoSummonState.gemBuy.mkt, null);
  assert.ok(autoSummonState.gemBuy.pauseUntil > Date.now() + 50000);
  assert.match(autoSummonState.gemBuy.lastMsg, /無 ≤40 金/);
});
