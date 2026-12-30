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

function createMorphHarness(overrides = {}) {
  const morphCode = sliceBetween(
    SRC,
    'try{const __hookedMorphConns=new WeakSet();',
    'try{const __hookedWpnSwapConns=new WeakSet();'
  );

  let nowMs = overrides.startNow ?? 50000;
  const usedItems = [];
  const preloadCalls = [];
  const changedEvents = [];
  let uiRefreshCount = 0;

  const polys = overrides.polys || [
    { g: 3871, c: '萊肯', n: 'lycanthrope', lv: 15, w: 511, s: 1 },
    { g: 6137, c: '死亡騎士', n: 'death knight', lv: 52, w: 511, s: 1 },
    { g: 9206, c: '屠宰者', n: 'slayer', lv: 70, w: 511, s: 1 },
    { g: 6284, c: '黑妖刺客', n: 'darkelf_fast', lv: 55, w: 511, s: 1 },
  ];

  const vo = overrides.vo || {
    61: { 1: 800, 5: 800, 18: 900, 19: 900 },
    3871: { 1: 720, 5: 720, 18: 800, 19: 800 },
    6137: { 1: 560, 5: 560, 18: 680, 19: 680 },
    9206: { 1: 440, 5: 440, 18: 480, 19: 460 },
    6284: { 1: 600, 5: 600, 18: 600, 19: 600 },
  };

  const sprWalk = overrides.sprWalk || {
    61: { 0: 667, 4: 667 },
    3871: { 0: 640, 4: 640 },
    6137: { 0: 560, 4: 560 },
    9206: { 0: 540, 4: 540 },
    6284: { 0: 450, 4: 450 },
  };

  const conn = {
    handlers: {},
    useItem(itemId, writerCb) {
      let strVal = '';
      if (typeof writerCb === 'function') {
        writerCb({
          s(v) {
            strVal = String(v);
            return this;
          },
        });
      }
      usedItems.push({ itemId, polyKey: strVal });
    },
  };

  const In = {
    inWorld: true,
    myId: 1001,
    dead: false,
    reconnecting: false,
    autoOn: false,
    actAt: 0,
    st: { level: overrides.level ?? 55 },
    me: { id: 1001, gfx: overrides.initialGfx ?? 3871, weapon: overrides.initialWeapon ?? 4, oneH: false, act: 'stand' },
    inv: new Map(),
    effRaw: { at: nowMs, list: overrides.effList || [{ id: 67, sec: 1200 }] },
    polyGuard: { on: false, until: 0 },
  };

  const invItems = overrides.invItems || [
    {
      raw: { id: 9001, count: 5, useType: 16 },
      p: { id: 9001, count: 5, equipped: false, base: '象牙塔變形卷軸', full: '象牙塔變形卷軸', it: { useType: 16 } },
      tid: 40088,
    },
  ];

  const equippedItem = { tpl: { type: overrides.equippedType || 'sword' } };
  let aoGuardFlag = false;
  let ycFlag = false;

  const L1_MOD = Object.assign(
    {
      enabled: true,
      polyMorphOn: true,
      polyMorphSrc: 'any',
      polyMorphDst: 'auto',
      polyMorphSyncAtk: true,
      polyMorphSyncSpell: true,
      polyMorphSyncWalk: true,
      polyMorphVisualMode: 'sync',
      polyMorphAntiDoubleMult: true,
      polyMorphSafeFloor: 0.85,
      polyMorphSpeedCapOn: false,
      polyMorphAutoRenewOn: false,
      polyMorphAutoRenewSec: 45,
      polyMorphWpnCompatOnly: true,
      polyMorphAutoSpellOkOnly: false,
    },
    overrides.cfg || {}
  );

  const __r0 = {
    L1_MOD,
    __L1_pk: { enabled: false },
    __L1_pkPolyCtl: { isRestoring: () => false },
    __L1_morphOnChanged: (active, realGfx, tgtGfx) => changedEvents.push({ active, realGfx, tgtGfx }),
    __L1_morphOnUiRefresh: () => {
      uiRefreshCount++;
    },
    __L1_aoInfo: () => ({ hasTable: false, recvCount: 0, recvAt: 0, sig: '' }),
  };

  const __lv = {
    En: conn,
    polys,
    vo,
    sprWalk,
    ft: overrides.ft || { a: {}, s: {}, m: {} },
    baseGfxMap: { 61: true, 48: true },
  };

  const microtasks = [];
  const ctx = {
    Date,
    Math,
    Number,
    String,
    Boolean,
    Array,
    Object,
    Set,
    Map,
    WeakSet,
    RegExp,
    EDISON_VERSION: '7.2.43-gemini',
    performance: { now: () => nowMs },
    queueMicrotask: (fn) => microtasks.push(fn),
    __r0,
    __lv,
    In,
    U: { preloadMe: (g) => preloadCalls.push(g) },
    ms: () => equippedItem,
    yc: () => ycFlag,
    __invRev: 1,
    __getParsedInv: () => invItems,
    __edH: (c, k) => {
      c.handlers[k] = c.handlers[k] || [];
      return c.handlers[k];
    },
    __polyByGfx: (g) => polys.find((p) => Number(p.g) === Number(g)) || null,
    __edisonSpeedBuff: () => 1,
    __aoGuard: () => aoGuardFlag,
    __aoRecvCount: 0,
    __aoRecvAt: 0,
    __aoSig: '',
    __aoLastPkt: null,
    __coreZhCmp: (a, b) => String(a).localeCompare(String(b)),
  };
  ctx.globalThis = ctx;
  vm.runInNewContext(morphCode, ctx);

  return {
    ctl: __r0.__L1_morphCtl,
    __r0,
    __lv,
    In,
    conn,
    L1_MOD,
    usedItems,
    preloadCalls,
    changedEvents,
    getUiRefreshCount: () => uiRefreshCount,
    setNow: (v) => {
      nowMs = v;
    },
    advanceNow: (dt) => {
      nowMs += dt;
    },
    setAoGuard: (v) => {
      aoGuardFlag = !!v;
    },
    setYc: (v) => {
      ycFlag = !!v;
    },
    flushMicrotasks: () => {
      while (microtasks.length) {
        const fn = microtasks.shift();
        fn();
      }
    },
  };
}

test('settings defaults, sanitizer, and conn bus scheduler wire polyMorphAutoRenew cleanly', () => {
  assert.match(SRC, /polyMorphAutoRenewOn:false,polyMorphAutoRenewSec:45/);
  assert.match(SRC, /polyMorphAutoRenewOn:s\.polyMorphAutoRenewOn===true/);
  assert.match(SRC, /polyMorphAutoRenewSec:Math\.round\(clamp\(s\.polyMorphAutoRenewSec\?\?45,15,300,45\)\)/);
  assert.match(SRC, /if\(__r0\.__L1_morphCtl\?\.needsTick\?\.\(\)\)\{try\{__r0\.__L1_morphCtl\.tickConn\(\);\}catch\(_\)\{\}\}/);
});

test('resolveWalkBase respects polyMorphSafeFloor and 25% speed cap without silent 0.88x override', () => {
  const h = createMorphHarness({ cfg: { polyMorphSafeFloor: 0.70, polyMorphSyncWalk: true } });
  h.ctl.tickConn();
  assert.equal(h.ctl.isActive(), true);

  // Real walk = 640 (lycan), fastest walk = 450 (6284).
  // Floor 0.70 * 640 = 448 => fastWalk 450 is allowed (previously silently clamped to 563 by 0.88x!).
  assert.equal(h.ctl.resolveWalkBase(h.In.me, 640), 450);

  // Safe floor 0.85 * 640 = 544 => clamped to 544
  h.L1_MOD.polyMorphSafeFloor = 0.85;
  assert.equal(h.ctl.resolveWalkBase(h.In.me, 640), 544);

  // Safe floor 0 => extreme clamp 0.65 * 640 = 416 => fastWalk 450
  h.L1_MOD.polyMorphSafeFloor = 0;
  assert.equal(h.ctl.resolveWalkBase(h.In.me, 640), 450);

  // Safe floor 1.00 => matches real walk 640
  h.L1_MOD.polyMorphSafeFloor = 1;
  assert.equal(h.ctl.resolveWalkBase(h.In.me, 640), 640);

  // 25% speed cap on with floor 0 => filters out >25% candidates (like 6284 walk=450/+42%)
  // and picks the fastest candidate within +25% (add 7001 with walk=540/+18.5%, atk=600/+20%, spell=700/+14%)
  h.__lv.polys.push({ g: 7001, c: '安全快步', n: 'safe_fast', lv: 45, w: 511, s: 1 });
  h.__lv.vo[7001] = { 1: 600, 5: 600, 18: 700, 19: 700 };
  h.__lv.sprWalk[7001] = { 0: 540, 4: 540 };
  h.L1_MOD.polyMorphSafeFloor = 0;
  h.L1_MOD.polyMorphSpeedCapOn = true;
  h.L1_MOD.polyMorphDst = '7001';
  h.ctl.applyNow();
  assert.equal(h.ctl.isActive(), true);
  assert.equal(h.ctl.resolveWalkBase(h.In.me, 640), 540);
});

test('death pauses visual override and resurrect recovers equipped weapon instead of getting stuck at 0', () => {
  const h = createMorphHarness({ initialGfx: 3871, initialWeapon: 4, equippedType: 'sword' });
  h.ctl.tickConn();
  assert.equal(h.ctl.isActive(), true);
  assert.equal(h.In.me.gfx, 9206); // morphed to fastest

  // Simulate death via object packet status=8 & In.dead=true
  h.In.dead = true;
  h.In.me.act = 'death';
  h.In.me.weapon = 0;
  for (const fn of h.conn.handlers.object) {
    fn({ id: 1001, gfx: 3871, status: 8 });
  }
  assert.equal(h.ctl.isActive(), false);
  assert.equal(h.ctl.realWeapon(), 0);
  // Corpse shows real gfx, not morphed target gfx
  assert.equal(h.In.me.gfx, 3871);

  // Simulate resurrect packet (live server only sends { id, gfx }, no weapon!)
  h.In.dead = false;
  h.In.me.act = 'stand';
  h.In.me.weapon = 0;
  for (const fn of h.conn.handlers.resurrect) {
    fn({ id: 1001, gfx: 3871 });
  }
  h.flushMicrotasks();

  // Weapon recovered from equipped sword (4), and morph re-applied cleanly
  assert.equal(h.ctl.realWeapon(), 4);
  assert.equal(h.ctl.isActive(), true);
  assert.equal(h.In.me.gfx, 9206);
  assert.equal(h.In.me.weapon, 4);
});

test('info() exposes true effective clamped speeds and clamp tags for safe floor and AoGuard', () => {
  const h = createMorphHarness({ cfg: { polyMorphSafeFloor: 0.85, polyMorphSyncAtk: true, polyMorphSyncSpell: true, polyMorphSyncWalk: true } });
  h.ctl.tickConn();

  const inf1 = h.ctl.info();
  // Real atk=720, raw target=440, floor 0.85*720 = 612
  assert.equal(inf1.realEffMs, 720);
  assert.equal(inf1.targetEffMs, 440);
  assert.equal(inf1.effTargetAtkMs, 612);
  assert.equal(inf1.atkClampTag, '底線0.85×');

  // Real spell=800, fast spell=480, floor 0.85*800 = 680
  assert.equal(inf1.realSpellMs, 800);
  assert.equal(inf1.fastSpellMs, 480);
  assert.equal(inf1.effTargetSpellMs, 680);
  assert.equal(inf1.spellClampTag, '底線0.85×');

  // Real walk = round(0.96 * 640) = 614, fast walk = round(0.96 * 450) = 432, floor 0.85*614 = 522
  assert.equal(inf1.realWalkMs, 614);
  assert.equal(inf1.fastWalkMs, 432);
  assert.equal(inf1.effTargetWalkMs, 522);
  assert.equal(inf1.walkClampTag, '底線0.85×');

  // When AoGuard is active, effective speeds clamp to real speeds and show Ao嚴格
  h.setAoGuard(true);
  const inf2 = h.ctl.info();
  assert.equal(inf2.effTargetAtkMs, 720);
  assert.equal(inf2.atkClampTag, 'Ao嚴格');
  assert.equal(inf2.effTargetSpellMs, 800);
  assert.equal(inf2.spellClampTag, 'Ao嚴格');
  assert.equal(inf2.effTargetWalkMs, 614);
  assert.equal(inf2.walkClampTag, 'Ao嚴格');
});

test('auto-renew triggers on expiring timer or base-form drop, remembers last real morph, respects cooldown and PK guard', () => {
  const h = createMorphHarness({
    initialGfx: 6137, // Death Knight (Lv52 <= player Lv55)
    level: 55,
    effList: [{ id: 67, sec: 600 }],
    cfg: { polyMorphAutoRenewOn: true, polyMorphAutoRenewSec: 45, polyMorphSrc: 'any' },
  });
  h.ctl.tickConn();
  assert.equal(h.ctl.needsTick(), true);
  assert.equal(h.usedItems.length, 0);
  assert.equal(h.ctl.info().renewLabel, '死亡騎士');

  // Drop timer to 30s (<= 45s) while PK is active => must NOT cast
  h.In.effRaw = { at: 50000, list: [{ id: 67, sec: 30 }] };
  h.__r0.__L1_pk.enabled = true;
  h.ctl.tickConn();
  assert.equal(h.usedItems.length, 0);

  // PK off, but pkPolyCtl is restoring => must NOT cast
  h.__r0.__L1_pk.enabled = false;
  h.__r0.__L1_pkPolyCtl.isRestoring = () => true;
  h.ctl.tickConn();
  assert.equal(h.usedItems.length, 0);

  // Clear restoring => should auto-renew remembered Death Knight ('death knight')
  h.__r0.__L1_pkPolyCtl.isRestoring = () => false;
  h.ctl.tickConn();
  assert.equal(h.usedItems.length, 1);
  assert.equal(h.usedItems[0].itemId, 9001);
  assert.equal(h.usedItems[0].polyKey, 'death knight');
  assert.equal(h.ctl.info().autoRenewCount, 1);

  // Cooldown (12s): advancing 5s must NOT re-cast
  h.advanceNow(5000);
  h.ctl.tickConn();
  assert.equal(h.usedItems.length, 1);

  // Simulate base-form drop after 13s => casts remembered Death Knight again
  h.advanceNow(8000);
  h.In.effRaw = { at: 63000, list: [] };
  for (const fn of h.conn.handlers.poly) {
    fn({ id: 1001, gfx: 61, weapon: 4 });
  }
  h.ctl.tickConn();
  assert.equal(h.usedItems.length, 2);
  assert.equal(h.usedItems[1].polyKey, 'death knight');
});

test('castScrollForGfx enforces level requirement and sends scroll packet cleanly', () => {
  const h = createMorphHarness({ level: 50 });
  h.ctl.tickConn();

  // Lv70 morph rejected for Lv50 player
  const deny = h.ctl.castScrollForGfx(9206);
  assert.equal(deny.ok, false);
  assert.match(deny.msg, /等級不足/);
  assert.equal(h.usedItems.length, 0);

  // Lv15 Lycanthrope allowed
  const ok = h.ctl.castScrollForGfx(3871);
  assert.equal(ok.ok, true);
  assert.equal(h.usedItems.length, 1);
  assert.equal(h.usedItems[0].polyKey, 'lycanthrope');
});

test('UI upgrades: Alt+M hotkey, favorites bar, Lv內 filter, auto-renew toggle, per-row scroll button, collapsible 3-track speed cap, and minimized badge tick', () => {
  assert.match(SRC, /🎭 超級變變變 3\.5/);
  assert.match(SRC, /id="l1-morphf-fav-bar"/);
  assert.match(SRC, /id="s-morph-auto-renew"/);
  assert.match(SRC, /id="l1-morphf-real-only"/);
  assert.match(SRC, /id="l1-morphf-cap-box"/);
  assert.match(SRC, /id="l1-morphf-cap-sum"/);
  assert.match(SRC, /id="s-morph-cap-atk"/);
  assert.match(SRC, /id="s-morph-cap-spell"/);
  assert.match(SRC, /id="s-morph-cap-walk"/);
  assert.match(SRC, /class="l1-morphf-cap-pre"/);
  assert.match(SRC, /polyMorphSpeedCapAtkPct:25,polyMorphSpeedCapSpellPct:25,polyMorphSpeedCapWalkPct:25/);
  assert.match(SRC, /class="l1-morphf-tk" id="l1-morphf-tk-atk"/);
  assert.match(SRC, /scBtn\.className='l1-morphf-scbtn'/);
  assert.match(SRC, /else if\(k==='m'\)toggleMorphFloat\(\);/);
  assert.match(SRC, /String\(ev\.key\|\|''\)\.toLowerCase\(\)==='m'/);
  assert.match(SRC, /if\(morphFloatWin\.dataset\.open==='true'\)refreshMorphFloatUI\(false\);/);
});

test('independent 3-track speed cap (atk / spell / walk) evaluates, blocks, and clamps each track separately', () => {
  // Real morph 3871 (atk=720, spell=800, walk=640) -> target 6137 (atk=560/+28.6%, spell=680/+17.6%, walk=560/+14.3%)
  const h = createMorphHarness({
    initialGfx: 3871,
    cfg: {
      polyMorphDst: '6137',
      polyMorphSafeFloor: 0,
      polyMorphSpeedCapOn: true,
      polyMorphSpeedCapAtkPct: 25,
      polyMorphSpeedCapSpellPct: 25,
      polyMorphSpeedCapWalkPct: 25,
    },
  });
  h.ctl.tickConn();

  // Blocked by atk (+28.6% > 25%)
  assert.equal(h.ctl.isActive(), false);
  assert.equal(h.ctl.isSpeedCapBlocked(), true);
  assert.match(h.ctl.evalSpeedCap(6137).reasons.join('、'), /攻速\+29%\(限25%\)/);

  // Raise atk cap to 35% => 6137 is now allowed (atk 28.6% <= 35, spell 17.6% <= 25, walk 14.3% <= 25)
  h.L1_MOD.polyMorphSpeedCapAtkPct = 35;
  h.ctl.applyNow();
  assert.equal(h.ctl.isActive(), true);
  assert.equal(h.ctl.isSpeedCapBlocked(), false);

  // Lower spell cap to 10% => blocked specifically by spell
  h.L1_MOD.polyMorphSpeedCapSpellPct = 10;
  h.ctl.applyNow();
  assert.equal(h.ctl.isActive(), false);
  assert.equal(h.ctl.isSpeedCapBlocked(), true);
  assert.match(h.ctl.evalSpeedCap(6137).reasons.join('、'), /施法\+18%\(限10%\)/);

  // Restore spell cap to 25%, lower walk cap to 10% => blocked specifically by walk
  h.L1_MOD.polyMorphSpeedCapSpellPct = 25;
  h.L1_MOD.polyMorphSpeedCapWalkPct = 10;
  h.ctl.applyNow();
  assert.equal(h.ctl.isActive(), false);
  assert.equal(h.ctl.isSpeedCapBlocked(), true);
  assert.match(h.ctl.evalSpeedCap(6137).reasons.join('、'), /移動\+14%\(限10%\)/);

  // With 3871 as target (active) and custom per-track caps (atk 30%, spell 15%, walk 10%),
  // resolveSpellPa / resolveWalkBase / info() clamp each track independently with matching tags
  h.L1_MOD.polyMorphDst = '3871';
  h.L1_MOD.polyMorphSpeedCapAtkPct = 30;
  h.L1_MOD.polyMorphSpeedCapSpellPct = 15;
  h.L1_MOD.polyMorphSpeedCapWalkPct = 10;
  // Add candidate 7002 (atk=580/+24.1%, spell=700/+14.3%, walk=590/+8.5%) and 7003 (atk=680/+5.9%, spell=740/+8.1%, walk=615/+4.1%)
  h.__lv.polys.push(
    { g: 7002, c: '三軌測試A', n: 'tri_fast_a', lv: 40, w: 511, s: 1 },
    { g: 7003, c: '三軌測試B', n: 'tri_fast_b', lv: 40, w: 511, s: 1 }
  );
  h.__lv.vo[7002] = { 1: 580, 5: 580, 18: 700, 19: 700 };
  h.__lv.sprWalk[7002] = { 0: 590, 4: 590 };
  h.__lv.vo[7003] = { 1: 680, 5: 680, 18: 740, 19: 740 };
  h.__lv.sprWalk[7003] = { 0: 615, 4: 615 };
  h.ctl.applyNow();
  assert.equal(h.ctl.isActive(), true);
  // At { atk: 30, spell: 15, walk: 10 }, 7002 passes all 3 caps -> spell=700, walk=590
  assert.equal(h.ctl.resolveSpellPa({ act: 18 }, 800), 700);
  assert.equal(h.ctl.resolveWalkBase(h.In.me, 640), 590);
  // Lower spell cap to 10% and walk cap to 5% => 7002 is filtered out, falls back cleanly to 7003 (spell=740, walk=615)
  h.L1_MOD.polyMorphSpeedCapSpellPct = 10;
  h.L1_MOD.polyMorphSpeedCapWalkPct = 5;
  assert.equal(h.ctl.resolveSpellPa({ act: 18 }, 800), 740);
  assert.equal(h.ctl.resolveWalkBase(h.In.me, 640), 615);
  const inf = h.ctl.info();
  assert.deepEqual({ ...inf.speedCapLimits }, { atk: 30, spell: 10, walk: 5 });
});
