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
});
