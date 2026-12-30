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

function buildDarkElfHarness({
  classType = 4,
  baseGfx = 2786,
  learnedBurn = true,
  hp = 600,
  maxHp = 600,
  mp = 200,
  targetDist = 1,
  targetIsPc = true,
  targetIsMob = true,
  initialInv = null,
} = {}) {
  const events = [];
  const usedItems = [];
  const usedSkills = [];
  const logs = [];

  const invMap = new Map();
  const parsedByRaw = new WeakMap();
  const tplIdMap = new Map();
  const defaultInv = initialInv || [
    { id: 1001, tplId: 5001, full: '+9 幽暗雙刀', base: '幽暗雙刀', type: 'edoryu', en: 9, equipped: true },
    { id: 2001, tplId: 4001, full: '骰子匕首', base: '骰子匕首', type: 'dagger', en: 0, equipped: false },
    { id: 2002, tplId: 4001, full: '骰子匕首', base: '骰子匕首', type: 'dagger', en: 0, equipped: false },
  ];

  function addItem(it) {
    const raw = {
      id: it.id,
      name: it.full,
      equipped: !!it.equipped,
      bless: it.bless ?? 1,
      count: 1,
    };
    const parsed = {
      id: it.id,
      full: it.full,
      base: it.base || it.full,
      en: it.en || 0,
      slot: 'wpn',
      cat: '武器',
      get equipped() { return raw.equipped; },
      set equipped(v) { raw.equipped = !!v; },
      tpl: { id: it.tplId || 0, type: it.type || 'sword', k: 'w' },
    };
    invMap.set(it.id, raw);
    parsedByRaw.set(raw, parsed);
    tplIdMap.set(it.id, it.tplId || 0);
    return { raw, parsed };
  }
  for (const it of defaultInv) addItem(it);

  const me = { id: 99, x: 100, y: 100, baseGfx, gfx: baseGfx, weapon: 0, dead: false, act: 'stand' };
  const enemy = { id: 555, name: '敵人A', isPc: targetIsPc, isMob: targetIsMob, x: 100 + targetDist, y: 100, dead: false, act: 'stand', _hidden: false, sunk: false };
  const objs = new Map([[99, me], [555, enemy]]);

  const conn = {
    handlers: {},
    useItem(id) {
      usedItems.push(Number(id));
      events.push({ kind: 'useItem', id: Number(id) });
    },
    useSkill(sid, tgt) {
      usedSkills.push({ sid: Number(sid), targetId: Number(tgt?.id || 0), x: tgt?.x, y: tgt?.y });
      events.push({ kind: 'useSkill', sid: Number(sid), targetId: Number(tgt?.id || 0) });
    },
  };

  function emitConn(ev, arg) {
    const arr = conn.handlers[ev] || [];
    for (const fn of [...arr]) fn(arg);
  }

  function setEquippedItem(itemId, equipped) {
    for (const raw of invMap.values()) {
      if (raw.id === itemId) raw.equipped = !!equipped;
      else if (equipped) raw.equipped = false;
    }
    emitConn('invUpdate', { id: itemId, equipped: !!equipped });
  }

  function shatterItem(itemId, unequipFirst = false) {
    if (unequipFirst) {
      const raw = invMap.get(itemId);
      if (raw) {
        raw.equipped = false;
        emitConn('invUpdate', { id: itemId, equipped: false });
      }
    }
    const arr = conn.handlers.invDel || [];
    for (const fn of [...arr]) fn(itemId);
    invMap.delete(itemId);
  }

  const In = {
    inWorld: true,
    dead: false,
    reconnecting: false,
    autoOn: false,
    myId: 99,
    me,
    objs,
    inv: invMap,
    atk: { id: 555 },
    lock: { id: 0 },
    castUntil: 0,
    castActUntil: 0,
    actAt: 0,
    castShot: null,
    skillMasks: learnedBurn ? Array.from({ length: 22 }, () => 0xff) : Array.from({ length: 22 }, () => 0),
    st: {
      type: classType,
      hp,
      maxHp,
      mp,
      int: 12,
      silenced: false,
      paralysis: false,
      paralysis2: false,
      sleep: false,
      freeze: false,
      stun: false,
      bind: false,
    },
    curChar: { type: classType },
  };

  const uiEls = Object.create(null);
  function makeEl(id) {
    const el = { id, dataset: {}, textContent: '', title: '', checked: false };
    uiEls[id] = el;
    return el;
  }
  ['l1-pkf-dediceburn', 'l1-pkf-dediceburn-state', 'l1-pk-quick-dediceburn-row', 's-pk-quick-dediceburn-on', 'l1-pk-quick-dediceburn-pill', 'l1-pk-float-win'].forEach(makeEl);
  uiEls['l1-pk-float-win'].dataset.open = 'true';

  const __r0 = {
    G: In,
    L1_MOD: {
      pkKnightStunOn: false,
      pkKnightDiceDaggerOn: false,
      pkKnightStunDiceOn: false,
      pkDarkElfDiceBurnOn: false,
    },
    __L1_pkTrackTargetId: 555,
    __L1_lastPkMoveCastAt: 0,
    __atSet() {},
    __L1_syncPkFloatWin() {},
    __L1_castCtl: {
      ensureHook() {},
      relaxCastUntil(expectedUntil, fallbackUntil) {
        if (Math.abs((In.castUntil || 0) - expectedUntil) <= 50) In.castUntil = fallbackUntil || 0;
      },
    },
  };

  const finalBurnSpell = { sid: 108, lv: 14, bit: 8, name: '會心一擊', target: 'attack', range: 1, mp: 10, hp: 0, cd: 0, gfx: 500 };
  const __lv = { En: conn, so: [finalBurnSpell] };
  const pk = { enabled: true, targetId: 555, targetName: '敵人A', targetRawName: '敵人A', phase: 'attacking' };

  const classCode = sliceBetween(SRC, 'const __pkCharClass=()=>', '__r0.__L1_pkCtl={');
  const darkElfCtlCode = sliceBetween(SRC, 'darkElfBurnInfo:()=>', ',mummySkillInfo:()=>');
  const ddStart = SRC.indexOf('const __ddHookedConns=new WeakSet();');
  const ddEndMarker = 'lastMsg:__ddLastMsg};}};';
  const ddEnd = SRC.indexOf(ddEndMarker, ddStart);
  assert.ok(ddStart >= 0 && ddEnd > ddStart, 'missing __dd block');
  const ddCode = SRC.slice(ddStart, ddEnd + ddEndMarker.length);
  const deStateCode = sliceBetween(SRC, 'const DARKELF_BURN_WINDOW_MS=', 'const pkAttackerMark=');

  let ccActive = false;
  const ctx = {
    console,
    Date,
    Math,
    Number,
    String,
    Array,
    Set,
    Map,
    WeakSet,
    WeakMap,
    Object,
    performance: { now: () => Date.now() },
    setTimeout,
    clearTimeout,
    queueMicrotask,
    __r0,
    In,
    __lv,
    zn: { ready: true },
    pk,
    patchReady: true,
    myAutoOn: false,
    pkQuickPlayersCache: [],
    W: tplIdMap,
    S: new Set(),
    Ba: new Set(),
    __csPendingAck: false,
    __csLastSentAt: 0,
    M: (raw) => parsedByRaw.get(raw) || null,
    ms: () => {
      for (const raw of invMap.values()) {
        if (raw.equipped) return parsedByRaw.get(raw) || null;
      }
      return null;
    },
    __getParsedInv: () => {
      const out = [];
      for (const raw of invMap.values()) {
        const p = parsedByRaw.get(raw);
        if (p) out.push({ raw, p, tid: tplIdMap.get(raw.id) || 0 });
      }
      return out;
    },
    yc: () => ccActive,
    __edH: (c, ev) => ({
      push(fn) { (c.handlers[ev] = c.handlers[ev] || []).push(fn); },
      unshift(fn) { (c.handlers[ev] = c.handlers[ev] || []).unshift(fn); },
    }),
    __soBySid: (sid) => (Number(sid) === 108 ? finalBurnSpell : null),
    __isAutoLearnedSpell: () => !!learnedBurn,
    __asGetVitals: () => ({ mp: In.st.mp, hp: In.st.hp, maxHp: In.st.maxHp }),
    v: () => 0,
    Pa: () => 500,
    Ka: () => 10,
    Oa: () => { In.castUntil = Date.now() + 500; In.castActUntil = Date.now() + 500; },
    s: (x) => String(x || ''),
    __pkIsValidTarget: (t) => !!(t && !t.dead && t.act !== 'death' && !t._hidden && !t.sunk && (t.isPc || t.isMob)),
    __pkSafeBlocked: () => false,
    __hookedCastConns: new WeakSet(),
    __edisonSpellGlance: () => true,
    uiEl: (id) => uiEls[id] || null,
    saveSettings: () => {},
    bgEcoUiActive: () => false,
    pkAnyProbeRunning: () => false,
    pkRenderQuickList: () => {},
    isGamePartyMember: () => false,
    pkResolveDisplayName: (o) => o?.name || '',
    anomalyLogAdd: (cat, tag, msg) => logs.push({ cat, tag, msg }),
  };
  ctx.globalThis = ctx;

  const script = `
    ${classCode}
    __r0.__L1_pkCtl = {
      charClass: () => __pkCharClass(),
      isKnight: () => __pkIsKnight(),
      isDarkElf: () => __pkIsDarkElf(),
      ${darkElfCtlCode}
    };
    ${ddCode}
    ${deStateCode}
    globalThis.__exports = {
      pkDarkElfDiceBurn,
      pkDarkElfDiceBurnSetEnabled,
      pkDarkElfDiceBurnTick,
      pkDarkElfDiceBurnSyncControls,
      pkDarkElfDiceBurnTryCastBurn,
      pkDarkElfDiceBurnClearAckTimer,
      pkDarkElfDiceBurnClearTimer,
      __pkCharClass,
      __pkIsDarkElf,
      __pkIsKnight,
    };
  `;
  vm.runInNewContext(script, ctx);

  return {
    ctx,
    __r0,
    In,
    pk,
    enemy,
    uiEls,
    events,
    usedItems,
    usedSkills,
    logs,
    emitConn,
    setEquippedItem,
    shatterItem,
    setCc(v) { ccActive = !!v; },
    cleanup() {
      ctx.__exports.pkDarkElfDiceBurnClearAckTimer();
      ctx.__exports.pkDarkElfDiceBurnClearTimer();
    },
    exports: ctx.__exports,
  };
}

function flushMicrotasks() {
  return new Promise((r) => setImmediate(r));
}
function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

test('PK Dark Elf Dice+FinalBurn UI visibility strictly matches Dark Elf class (4 / baseGfx 2786,2796)', () => {
  const de = buildDarkElfHarness({ classType: 4 });
  de.exports.pkDarkElfDiceBurnSyncControls();
  assert.equal(de.uiEls['l1-pkf-dediceburn'].dataset.darkelf, 'true');
  assert.equal(de.uiEls['l1-pk-quick-dediceburn-row'].dataset.darkelf, 'true');

  const deGfx = buildDarkElfHarness({ classType: null, baseGfx: 2796 });
  deGfx.In.st.type = null;
  deGfx.In.curChar.type = null;
  deGfx.exports.pkDarkElfDiceBurnSyncControls();
  assert.equal(deGfx.exports.__pkIsDarkElf(), true);
  assert.equal(deGfx.uiEls['l1-pkf-dediceburn'].dataset.darkelf, 'true');

  for (const cls of [0, 1, 2, 3]) {
    const other = buildDarkElfHarness({ classType: cls, baseGfx: 61 });
    other.exports.pkDarkElfDiceBurnSyncControls();
    assert.equal(other.uiEls['l1-pkf-dediceburn'].dataset.darkelf, 'false');
    assert.equal(other.uiEls['l1-pk-quick-dediceburn-row'].dataset.darkelf, 'false');
  }
});

test('Settings defaults and sanitizeSettingsObject include pkDarkElfDiceBurnOn', () => {
  assert.match(SRC, /pkKnightStunDiceOn:false,pkDarkElfDiceBurnOn:false/);
  assert.match(SRC, /pkKnightStunDiceOn:s\.pkKnightStunDiceOn===true,pkDarkElfDiceBurnOn:s\.pkDarkElfDiceBurnOn===true/);
  assert.match(SRC, /#l1-pk-quick-dediceburn-row\[data-darkelf="false"\]\{display:none !important\}/);
  assert.match(SRC, /\.l1-pkf-dediceburnbar\[data-darkelf="false"\]\{display:none !important\}/);
});

test('Dark Elf Dice Dagger shatter -> 0ms equips saved main weapon -> 0ms casts Final Burn (108) and confirms on HP drop ACK', async () => {
  const h = buildDarkElfHarness({ classType: 4, hp: 600, mp: 200, targetDist: 1 });
  try {
    h.exports.pkDarkElfDiceBurnSetEnabled(true);
    assert.equal(h.exports.pkDarkElfDiceBurn.phase, 'armed-dice');
    assert.equal(h.exports.pkDarkElfDiceBurn.savedWpn.id, 1001);
    assert.deepEqual(h.usedItems, [2001]);

    h.setEquippedItem(2001, true);
    await flushMicrotasks();

    h.usedItems.length = 0;
    h.shatterItem(2001);
    assert.equal(h.exports.pkDarkElfDiceBurn.phase, 'swap-wpn');
    assert.equal(h.__r0.__L1_pkDarkElfDiceBurnWantsDice(), false);

    await flushMicrotasks();
    assert.deepEqual(h.usedItems, [1001]);
    assert.equal(h.usedSkills.length, 0);

    h.setEquippedItem(1001, true);
    assert.equal(h.usedSkills.length, 1);
    assert.equal(h.usedSkills[0].sid, 108);
    assert.equal(h.usedSkills[0].targetId, 555);
    assert.equal(h.exports.pkDarkElfDiceBurn.phase, 'cast-burn');
    assert.equal(h.exports.pkDarkElfDiceBurn.pendingBurn.awaitingAck, true);

    // Server confirms Final Burn by dropping Dark Elf HP to 1
    h.__r0.__L1_pkDarkElfDiceBurnOnAck('hp', { hp: 1, maxHp: 600, prevHp: 600 });
    assert.equal(h.exports.pkDarkElfDiceBurn.burns, 1);
    assert.equal(h.exports.pkDarkElfDiceBurn.phase, 'post-burn');
    assert.deepEqual(h.usedItems, [1001]);
  } finally {
    h.cleanup();
  }
});

test('Server drops 1st useSkill(108) -> automatic retry fires 2nd useSkill(108) after 240ms and confirms on ACK', async () => {
  const h = buildDarkElfHarness({ classType: 4, hp: 600, mp: 200, targetDist: 1 });
  try {
    h.exports.pkDarkElfDiceBurnSetEnabled(true);
    h.setEquippedItem(2001, true);
    await flushMicrotasks();

    h.shatterItem(2001);
    await flushMicrotasks();
    h.setEquippedItem(1001, true);
    assert.equal(h.usedSkills.length, 1);

    // No ACK arrives -> wait past 240ms ACK timeout -> auto-retries bypassing stale client CD!
    await sleep(280);
    assert.equal(h.usedSkills.length, 2, 'must retry useSkill(108) when 1st packet is dropped by server');
    assert.equal(h.usedSkills[1].sid, 108);

    // Now server confirms via HP drop
    h.__r0.__L1_pkDarkElfDiceBurnOnAck('hp', { hp: 1, maxHp: 600, prevHp: 600 });
    assert.equal(h.exports.pkDarkElfDiceBurn.burns, 1);
    assert.equal(h.exports.pkDarkElfDiceBurn.phase, 'post-burn');
  } finally {
    h.cleanup();
  }
});

test('invUpdate(equipped:false) arriving right before invDel still detects Dice Dagger shatter and fires Final Burn', async () => {
  const h = buildDarkElfHarness({ classType: 4, hp: 600, mp: 200, targetDist: 1 });
  try {
    h.exports.pkDarkElfDiceBurnSetEnabled(true);
    h.setEquippedItem(2001, true);
    await flushMicrotasks();

    h.usedItems.length = 0;
    // Simulate server sending invUpdate(equipped:false) before invDel
    h.shatterItem(2001, true);
    await flushMicrotasks();
    assert.deepEqual(h.usedItems, [1001]);

    h.setEquippedItem(1001, true);
    assert.equal(h.usedSkills.length, 1);
    assert.equal(h.usedSkills[0].sid, 108);
  } finally {
    h.cleanup();
  }
});

test('Works on training scarecrow / non-mob active attack target when pk.enabled=false', async () => {
  const h = buildDarkElfHarness({ classType: 4, targetIsPc: false, targetIsMob: false, targetDist: 1 });
  try {
    h.pk.enabled = false;
    h.pk.targetId = 0;
    h.__r0.__L1_pkTrackTargetId = 0;
    h.In.atk = { id: 555 };

    h.exports.pkDarkElfDiceBurnSetEnabled(true);
    h.setEquippedItem(2001, true);
    await flushMicrotasks();

    h.shatterItem(2001);
    await flushMicrotasks();
    h.setEquippedItem(1001, true);

    assert.equal(h.usedSkills.length, 1);
    assert.equal(h.usedSkills[0].sid, 108);
    assert.equal(h.usedSkills[0].targetId, 555);
  } finally {
    h.cleanup();
  }
});

test('Fallback main weapon when mode is turned ON while already wielding a Dice Dagger', async () => {
  const h = buildDarkElfHarness({
    classType: 4,
    initialInv: [
      { id: 2001, tplId: 4001, full: '骰子匕首', base: '骰子匕首', type: 'dagger', en: 0, equipped: true },
      { id: 3001, tplId: 6001, full: '+7 銀長劍', base: '銀長劍', type: 'sword', en: 7, equipped: false },
      { id: 3002, tplId: 6002, full: '+9 暗黑鋼爪', base: '暗黑鋼爪', type: 'claw', en: 9, equipped: false },
    ],
  });
  try {
    h.exports.pkDarkElfDiceBurnSetEnabled(true);
    assert.equal(h.exports.pkDarkElfDiceBurn.savedWpn.id, 3002);

    h.shatterItem(2001);
    await flushMicrotasks();
    assert.deepEqual(h.usedItems, [3002]);

    h.setEquippedItem(3002, true);
    assert.equal(h.usedSkills.length, 1);
    assert.equal(h.usedSkills[0].sid, 108);
  } finally {
    h.cleanup();
  }
});

test('Target out of range on equip -> waits in cast-burn and fires immediately on range wake', async () => {
  const h = buildDarkElfHarness({ classType: 4, targetDist: 3 });
  try {
    h.exports.pkDarkElfDiceBurnSetEnabled(true);
    h.setEquippedItem(2001, true);
    await flushMicrotasks();

    h.shatterItem(2001);
    await flushMicrotasks();
    h.setEquippedItem(1001, true);

    assert.equal(h.usedSkills.length, 0);
    assert.equal(h.exports.pkDarkElfDiceBurn.phase, 'cast-burn');
    assert.equal(h.exports.pkDarkElfDiceBurn.lastWait, 'range');

    h.enemy.x = 101;
    h.__r0.__L1_pkDarkElfDiceBurnOnRangeWake(555);
    assert.equal(h.usedSkills.length, 1);
    assert.equal(h.usedSkills[0].sid, 108);
  } finally {
    h.cleanup();
  }
});

test('CC active during Dice Dagger shatter -> restores main weapon on CC end -> casts Final Burn', async () => {
  const h = buildDarkElfHarness({ classType: 4, targetDist: 1 });
  try {
    h.exports.pkDarkElfDiceBurnSetEnabled(true);
    h.setEquippedItem(2001, true);
    await flushMicrotasks();

    h.usedItems.length = 0;
    h.setCc(true);
    h.shatterItem(2001);
    await flushMicrotasks();
    assert.equal(h.usedItems.length, 0);
    assert.equal(h.__r0.__L1_pkDiceCtl.info().wantRestoreAfterCc, true);

    h.setCc(false);
    h.emitConn('paralysis', {});
    await flushMicrotasks();
    assert.deepEqual(h.usedItems, [1001]);

    h.setEquippedItem(1001, true);
    assert.equal(h.usedSkills.length, 1);
    assert.equal(h.usedSkills[0].sid, 108);
  } finally {
    h.cleanup();
  }
});

test('Toggling OFF while wielding Dice Dagger restores saved main weapon', async () => {
  const h = buildDarkElfHarness({ classType: 4 });
  try {
    h.exports.pkDarkElfDiceBurnSetEnabled(true);
    h.setEquippedItem(2001, true);
    await flushMicrotasks();

    h.usedItems.length = 0;
    h.exports.pkDarkElfDiceBurnSetEnabled(false);
    assert.equal(h.exports.pkDarkElfDiceBurn.phase, 'idle');
    assert.deepEqual(h.usedItems, [1001]);
  } finally {
    h.cleanup();
  }
});
