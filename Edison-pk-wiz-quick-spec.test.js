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

function buildWizSpecHarness(opts = {}) {
  const classCode = sliceBetween(SRC, 'const __pkCharClass=()=>', '__r0.__L1_pkCtl={');
  const wizCode = sliceBetween(SRC, 'const PK_WIZ_NODRAIN_CD_MS=', 'const pkAttackerMark=');
  const randLockDefs = sliceBetween(SRC, 'const PK_RANDOM_LOCK_MAX_RANGE=', 'function pkRandomLockResetMiss(');
  const maybeTpCode = sliceBetween(SRC, 'function pkRandomLockMaybeNoEnemyTp(', 'function pkRandomLockTryAcquire(');

  const classType = opts.classType !== undefined ? opts.classType : 3;
  const baseGfx = opts.baseGfx !== undefined ? opts.baseGfx : 734;
  let curMp = opts.mp !== undefined ? opts.mp : 120;
  const maxMp = opts.maxMp !== undefined ? opts.maxMp : 500;
  let curHp = opts.hp !== undefined ? opts.hp : 400;
  const maxHp = opts.maxHp !== undefined ? opts.maxHp : 500;

  const logs = [];
  const tpCalls = [];
  const finishCalls = [];
  const weaveCalls = [];
  const chaseCastCalls = [];
  let atkStopped = 0;
  let chaseStopped = 0;
  let noTpMapFlag = !!opts.noTpMap;
  let tpResult = opts.tpResult || { ok: true, via: 'scroll', name: '瞬間移動卷軸' };
  let finishBehavior = opts.finishBehavior || 'no-other'; // 'switch' | 'no-other'

  const uiEls = Object.create(null);
  function makeEl(id) {
    const el = { id, dataset: {}, textContent: '', title: '', checked: false, value: '', disabled: false };
    uiEls[id] = el;
    return el;
  }
  [
    'l1-pkf-wizspec',
    'l1-pkf-wizspec-state',
    'l1-pk-quick-wizspec-row',
    's-pk-quick-wizspec-on',
    'l1-pk-quick-wizspec-pill',
    's-pk-wiz-nodrain-secs',
    's-pk-wiz-mpunlock-secs',
    'l1-pk-float-win',
  ].forEach(makeEl);
  uiEls['l1-pk-float-win'].dataset.open = 'true';

  const me = { id: 1, x: 100, y: 100, baseGfx, gfx: baseGfx, walking: false };
  const enemyA = { id: 101, name: '敵人A', isPc: true, x: 101, y: 100, dead: false, act: 'stand', hp: 300, maxHp: 500 };
  const enemyB = { id: 102, name: '敵人B', isPc: true, x: 103, y: 100, dead: false, act: 'stand', hp: 400, maxHp: 500 };

  const In = {
    inWorld: true,
    dead: false,
    reconnecting: false,
    autoOn: false,
    myId: 1,
    mapId: 4,
    me,
    objs: new Map([[1, me], [101, enemyA], [102, enemyB]]),
    st: {
      type: classType,
      get mp() { return curMp; },
      set mp(v) { curMp = v; },
      maxMp,
      get hp() { return curHp; },
      set hp(v) { curHp = v; },
      maxHp,
      int: 18,
    },
    curChar: { type: classType },
  };

  const pk = Object.assign(
    {
      enabled: true,
      phase: 'holding',
      targetId: 101,
      targetName: '敵人A',
      targetRawName: '敵人A',
      targetIsBoss: false,
      fromRandom: true,
      attacks: 1,
      spellCasts: 0,
      scrollCasts: 0,
      lastEffSpellRange: 10,
      spellReadyAt: 999999999,
      spellReadyPerfAt: 999999999,
      spellStatus: '',
    },
    opts.pk || {}
  );

  const __r0 = {
    G: In,
    L1_MOD: Object.assign(
      {
        pkWizQuickSpecOn: true,
        pkWizNoDrainSwitchSecs: 25,
        pkWizMpUnlockSecs: 15,
        pkRandomMissLimit: 12,
        pkRandomNoEnemyTpOn: true,
        pkRandomNoEnemyTpSecs: 10,
        pkRandomNoEnemyTpMethod: 'scroll-first',
        pkRandomNoEnemyTpMinMp: 15,
        pkDualSpellOn: false,
        pkDualMinMp: 0,
        pkSpellLockOn: false,
        pkSpellRules: [
          { enabled: false, kind: 'skill', mp: 0, mpMode: 'above', mpUnit: 'val', hp: 0, hpMode: 'above', hpUnit: 'val', id: 0, range: 10 },
          { enabled: false, kind: 'skill', mp: 0, mpMode: 'above', mpUnit: 'val', hp: 0, hpMode: 'above', hpUnit: 'val', id: 0, range: 10 },
          { enabled: false, kind: 'skill', mp: 0, mpMode: 'above', mpUnit: 'val', hp: 0, hpMode: 'above', hpUnit: 'val', id: 0, range: 10 },
        ],
      },
      opts.cfg || {}
    ),
    atkStop() { atkStopped++; },
    __L1_syncPkFloatWin() {},
    __L1_autoTpCtl: {
      randomTeleport(method, minMp) {
        tpCalls.push({ method, minMp });
        return typeof tpResult === 'function' ? tpResult(method, minMp) : tpResult;
      },
    },
  };

  const ctx = {
    Date,
    Math,
    Number,
    String,
    Array,
    Map,
    Set,
    NaN,
    Infinity,
    __r0,
    In,
    pk,
    pkQuickPlayersCache: [],
    uiEl: (id) => uiEls[id] || null,
    uiActiveEl: () => null,
    saveSettings: () => {},
    pkRenderQuickList: () => {},
    pkSpellKeepCastEnabled: () => true,
    pkScheduleWeave: (ms) => weaveCalls.push(ms),
    pkScheduleChaseCast: (ms) => chaseCastCalls.push(ms),
    autoIsNoTpMap: () => noTpMapFlag,
    anomalyLogAdd: (cat, tag, msg) => logs.push({ cat, tag, msg }),
    pkFinishRandomEngagement(reason, putOnCd, fOpts) {
      finishCalls.push({ reason, putOnCd, fOpts });
      if (finishBehavior === 'switch') {
        pk.targetId = 102;
        pk.targetName = '敵人B';
        pk.targetRawName = '敵人B';
        return true;
      }
      // Simulate no other reachable enemy -> calls pkRandomLockMaybeNoEnemyTp with urgentTp
      const scan = {
        meSafe: false,
        list: [],
        totalHostile: 1,
        blockedCount: 0,
        wallCooldownCount: 0,
        missCooldownCount: 0,
        noDrainCooldownCount: 1,
        cooldownCount: 0,
      };
      ctx.__out.pkRandomLockMaybeNoEnemyTp(ctx.__nowForFinish || Date.now(), scan, { urgentTp: !!fOpts?.urgentTp });
      pk.targetId = 0;
      pk.phase = 'armed';
      return true;
    },
  };
  ctx.globalThis = ctx;

  const script = `
    ${classCode}
    __r0.__L1_pkCtl = {
      charClass: () => __pkCharClass(),
      isKnight: () => __pkIsKnight(),
      isWizard: () => __pkIsWizard(),
      isDarkElf: () => __pkIsDarkElf(),
      stopChase: () => { globalThis.__chaseStopped++; },
    };
    globalThis.__chaseStopped = 0;
    ${randLockDefs}
    ${maybeTpCode}
    ${wizCode}
    globalThis.__out = {
      __pkCharClass,
      __pkIsWizard,
      __pkWizMpLimitUnlocked,
      pkRandomLock,
      pkRandomLockMaybeNoEnemyTp,
      pkWizQuick,
      pkWizQuickEnabled,
      pkWizQuickNoDrainSecsVal,
      pkWizQuickMpUnlockSecsVal,
      pkWizQuickHasMpReserve,
      pkWizQuickResetTarget,
      pkWizQuickIsMpUnlocked,
      pkWizQuickNoteCombat,
      pkWizQuickOnManaDrained,
      pkWizQuickTick,
      pkWizQuickSyncControls,
      pkWizQuickSetEnabled,
    };
  `;
  vm.runInNewContext(script, ctx);
  ctx.__out.pkRandomLock.active = opts.randomActive !== undefined ? !!opts.randomActive : true;

  return {
    ...ctx.__out,
    ctx,
    __r0,
    In,
    pk,
    enemyA,
    enemyB,
    uiEls,
    logs,
    tpCalls,
    finishCalls,
    weaveCalls,
    chaseCastCalls,
    setMp: (v) => { curMp = v; },
    setNoTpMap: (v) => { noTpMapFlag = !!v; },
    setTpResult: (r) => { tpResult = r; },
    setFinishBehavior: (b) => { finishBehavior = b; },
    getAtkStopped: () => atkStopped,
    getChaseStopped: () => ctx.__chaseStopped,
  };
}

test('Settings defaults, sanitizer, CSS, and UI wiring for Wizard PK quick-lock specialization', () => {
  assert.match(SRC, /pkWizQuickSpecOn:true,pkWizNoDrainSwitchSecs:25,pkWizMpUnlockSecs:15/);
  assert.match(
    SRC,
    /pkWizQuickSpecOn:s\.pkWizQuickSpecOn!==false,pkWizNoDrainSwitchSecs:Math\.round\(clamp\(s\.pkWizNoDrainSwitchSecs\?\?25,0,180,25\)\),pkWizMpUnlockSecs:Math\.round\(clamp\(s\.pkWizMpUnlockSecs\?\?15,0,180,15\)\)/
  );
  assert.match(SRC, /#l1-mod-panel #l1-pk-quick-wizspec-row\[data-wizard="false"\]\{display:none !important\}/);
  assert.match(SRC, /\.l1-pkf-wizspecbar\[data-wizard="false"\]\{display:none !important\}/);
  assert.match(SRC, /id="l1-pkf-wizspec"/);
  assert.match(SRC, /id="l1-pkf-wizspec-state"/);
  assert.match(SRC, /id="l1-pk-quick-wizspec-row"/);
  assert.match(SRC, /id="s-pk-quick-wizspec-on"/);
  assert.match(SRC, /id="s-pk-wiz-nodrain-secs"/);
  assert.match(SRC, /id="s-pk-wiz-mpunlock-secs"/);
});

test('Wizard class detection & UI visibility strictly match Wizard class (3 / baseGfx 734, 1186)', () => {
  const wiz = buildWizSpecHarness({ classType: 3 });
  wiz.pkWizQuickSyncControls(10000);
  assert.equal(wiz.__pkIsWizard(), true);
  assert.equal(wiz.uiEls['l1-pkf-wizspec'].dataset.wizard, 'true');
  assert.equal(wiz.uiEls['l1-pk-quick-wizspec-row'].dataset.wizard, 'true');

  for (const bg of [734, 1186]) {
    const wizGfx = buildWizSpecHarness({ classType: null, baseGfx: bg });
    wizGfx.In.st.type = null;
    wizGfx.In.curChar.type = null;
    wizGfx.pkWizQuickSyncControls(10000);
    assert.equal(wizGfx.__pkIsWizard(), true, 'baseGfx ' + bg + ' should be Wizard');
    assert.equal(wizGfx.uiEls['l1-pkf-wizspec'].dataset.wizard, 'true');
  }

  for (const cls of [0, 1, 2, 4]) {
    const other = buildWizSpecHarness({ classType: cls, baseGfx: 61 });
    other.pkWizQuickSyncControls(10000);
    assert.equal(other.__pkIsWizard(), false);
    assert.equal(other.uiEls['l1-pkf-wizspec'].dataset.wizard, 'false');
    assert.equal(other.uiEls['l1-pk-quick-wizspec-row'].dataset.wizard, 'false');
  }
});

test('Rule 1: Random PK 25s no mana drain switches to another target when available without teleporting', () => {
  const h = buildWizSpecHarness({ mp: 200, maxMp: 500, finishBehavior: 'switch' });
  const st = { canHit: true, targetDist: 1, meSafe: false, targetSafe: false, dead: false, reconnecting: false };

  // Start fighting at t=10000
  assert.equal(h.pkWizQuickTick(10000, h.__r0.__L1_pkCtl, st, h.enemyA), false);
  assert.equal(h.pkWizQuick.noDrainSince, 10000);

  // At 24s (t=34000): still within 25s, must NOT switch yet
  assert.equal(h.pkWizQuickTick(34000, h.__r0.__L1_pkCtl, st, h.enemyA), false);
  assert.equal(h.finishCalls.length, 0);

  // At 25s (t=35000): switches to enemy B without wasting a teleport
  h.ctx.__nowForFinish = 35000;
  assert.equal(h.pkWizQuickTick(35000, h.__r0.__L1_pkCtl, st, h.enemyA), true);
  assert.equal(h.finishCalls.length, 1);
  assert.equal(h.finishCalls[0].fOpts.noDrainSwitch, true);
  assert.equal(h.finishCalls[0].fOpts.urgentTp, true);
  assert.equal(h.pk.targetId, 102);
  assert.equal(h.tpCalls.length, 0);
  assert.equal(h.pkWizQuick.noDrainSwitches, 1);
  assert.equal(h.getAtkStopped(), 1);
});

test('Rule 1: Random PK 25s no mana drain teleports immediately when no other enemy is available (bypassing 10s patrol)', () => {
  const h = buildWizSpecHarness({ mp: 200, maxMp: 500, finishBehavior: 'no-other', cfg: { pkRandomNoEnemyTpSecs: 10 } });
  const st = { canHit: true, targetDist: 1, meSafe: false, targetSafe: false, dead: false, reconnecting: false };

  assert.equal(h.pkWizQuickTick(10000, h.__r0.__L1_pkCtl, st, h.enemyA), false);

  // At 25s (t=35000): no other enemy -> immediately calls randomTeleport without waiting 10s patrol
  h.ctx.__nowForFinish = 35000;
  assert.equal(h.pkWizQuickTick(35000, h.__r0.__L1_pkCtl, st, h.enemyA), true);
  assert.equal(h.tpCalls.length, 1);
  assert.deepEqual(h.tpCalls[0], { method: 'scroll-first', minMp: 15 });
  assert.equal(h.pkRandomLock.tpCount, 1);
  assert.equal(h.pkWizQuick.noDrainTps, 1);
  assert.match(h.pkWizQuick.status, /瞬間移動換目標/);
});

test('Rule 1: Mana drain success resets the 25s timer, bystander drain does not, and full MP pauses no-drain timeout', () => {
  const h = buildWizSpecHarness({ mp: 200, maxMp: 500, finishBehavior: 'no-other' });
  const st = { canHit: true, targetDist: 1, meSafe: false, targetSafe: false, dead: false, reconnecting: false };

  // Start at t=10000
  h.pkWizQuickTick(10000, h.__r0.__L1_pkCtl, st, h.enemyA);

  // Bystander (id=999) drained at t=25000 -> must NOT reset enemyA's timer
  assert.equal(h.pkWizQuickOnManaDrained(10, 'md-spell', 999, 25000), false);
  assert.equal(h.pkWizQuick.noDrainSince, 10000);

  // Real mana drain from enemyA (id=101) at t=30000 -> resets noDrainSince to 30000!
  assert.equal(h.pkWizQuickOnManaDrained(4, 'mana-staff', 101, 30000), true);
  assert.equal(h.pkWizQuick.noDrainSince, 30000);
  assert.equal(h.pkWizQuick.drainCount, 1);

  // At t=50000 (40s total, but only 20s since last drain) -> must NOT switch/TP
  assert.equal(h.pkWizQuickTick(50000, h.__r0.__L1_pkCtl, st, h.enemyA), false);
  assert.equal(h.tpCalls.length, 0);

  // Full MP (500/500) at t=54000 -> resets noDrainSince because MP is capped
  h.setMp(500);
  assert.equal(h.pkWizQuickTick(54000, h.__r0.__L1_pkCtl, st, h.enemyA), false);
  assert.equal(h.pkWizQuick.noDrainSince, 54000);

  // Drops below max MP -> starts counting fresh from 54000 -> triggers at 79000
  h.setMp(450);
  assert.equal(h.pkWizQuickTick(78000, h.__r0.__L1_pkCtl, st, h.enemyA), false);
  h.ctx.__nowForFinish = 79000;
  assert.equal(h.pkWizQuickTick(79000, h.__r0.__L1_pkCtl, st, h.enemyA), true);
  assert.equal(h.tpCalls.length, 1);
});

test('Rule 1: Transient TP wait (e.g., cast cooldown) arms urgentTpUntil so next tick teleports immediately', () => {
  const h = buildWizSpecHarness({
    mp: 200,
    maxMp: 500,
    finishBehavior: 'no-other',
    tpResult: { wait: 'cooldown' },
    cfg: { pkRandomNoEnemyTpSecs: 10 },
  });
  const st = { canHit: true, targetDist: 1, meSafe: false, targetSafe: false, dead: false, reconnecting: false };

  h.pkWizQuickTick(10000, h.__r0.__L1_pkCtl, st, h.enemyA);
  h.ctx.__nowForFinish = 35000;
  h.pkWizQuickTick(35000, h.__r0.__L1_pkCtl, st, h.enemyA);

  assert.equal(h.tpCalls.length, 1);
  assert.ok(h.pkRandomLock.urgentTpUntil >= 39000, 'urgentTpUntil must stay armed for immediate retry');

  // 200ms later cooldown clears -> next pkRandomLockMaybeNoEnemyTp fires TP immediately without 10s wait
  h.setTpResult({ ok: true, via: 'spell', name: '瞬間移動' });
  const retryOut = h.pkRandomLockMaybeNoEnemyTp(35200, {
    meSafe: false,
    list: [],
    totalHostile: 1,
    blockedCount: 0,
    wallCooldownCount: 0,
    missCooldownCount: 0,
    noDrainCooldownCount: 1,
    cooldownCount: 0,
  });
  assert.equal(retryOut.acted, true);
  assert.equal(h.tpCalls.length, 2);
  assert.equal(h.pkRandomLock.urgentTpUntil, 0);
});

test('Rule 2: Unlocks PK Dual Spell MP reserve after 15s continuous attack on living enemy and resets on target change', () => {
  const h = buildWizSpecHarness({
    mp: 120,
    maxMp: 500,
    randomActive: false,
    pk: { fromRandom: false },
    cfg: { pkDualSpellOn: true, pkDualMinMp: 200 },
  });
  const st = { canHit: true, targetDist: 5, meSafe: false, targetSafe: false, dead: false, reconnecting: false };

  assert.equal(h.pkWizQuickHasMpReserve(), true);
  assert.equal(h.pkWizQuickIsMpUnlocked(101), false);

  // Start attacking at t=10000
  h.pkWizQuickTick(10000, h.__r0.__L1_pkCtl, st, h.enemyA);
  assert.equal(h.pkWizQuickIsMpUnlocked(101), false);

  // At 14.9s (t=24900): still locked
  h.pkWizQuickTick(24900, h.__r0.__L1_pkCtl, st, h.enemyA);
  assert.equal(h.pkWizQuickIsMpUnlocked(101), false);

  // At 15s (t=25000): enemyA is still alive -> unlocks MP limit immediately!
  h.pkWizQuickTick(25000, h.__r0.__L1_pkCtl, st, h.enemyA);
  assert.equal(h.pkWizQuickIsMpUnlocked(101), true);
  assert.equal(h.__pkWizMpLimitUnlocked(101), true);
  assert.equal(h.pk.spellReadyAt, 0);
  assert.equal(h.pk.spellReadyPerfAt, 0);
  assert.equal(h.weaveCalls.length, 1);
  // Original user setting is NEVER mutated
  assert.equal(h.__r0.L1_MOD.pkDualMinMp, 200);
  assert.equal(h.uiEls['l1-pkf-wizspec'].dataset.unlock, 'true');

  // Other target ID is NOT unlocked
  assert.equal(h.pkWizQuickIsMpUnlocked(102), false);

  // Switching target resets unlock back to false (MP reserve restored!)
  h.pkWizQuickResetTarget(102, '敵人B');
  h.pk.targetId = 102;
  assert.equal(h.pkWizQuickIsMpUnlocked(102), false);
  assert.equal(h.pkWizQuickIsMpUnlocked(101), false);
});

test('Rule 2: PK Spell Rules bypasses above-threshold MP reserve when unlocked while keeping below-threshold rules intact', () => {
  // Verify live __r0.__L1_pkCtl.castRules / selfSkillStatus / effectiveSpellRange / hasAttackSpellReady wiring in source
  assert.match(SRC, /const __mpUnlCast=__pkWizMpLimitUnlocked\(targetId\);const __mpOk=\(rule\)=>\(__mpUnlCast&&rule\?\.mpMode!=='below'\)\?true:__asStatOk\(mp,vt\.mpPct,rule\?\.mp,rule\?\.mpMode,rule\?\.mpUnit\);/);
  assert.match(SRC, /const __mpUnlSelf=__pkWizMpLimitUnlocked\(targetId\);/);
  assert.match(SRC, /const minMp=pkWizQuickIsMpUnlocked\(pk\.targetId\)\?0:Math\.max\(0,Number\(c\.pkDualMinMp\)\|\|0\)/);

  // Behavioral check with pkSpellLockOn + MP above 30% rule
  const h = buildWizSpecHarness({
    mp: 100,
    maxMp: 500, // 20% MP (below 30% reserve)
    randomActive: false,
    pk: { fromRandom: false },
    cfg: {
      pkSpellLockOn: true,
      pkSpellRules: [
        { enabled: true, kind: 'skill', mp: 30, mpMode: 'above', mpUnit: 'pct', hp: 0, hpMode: 'above', hpUnit: 'val', id: 46, range: 10 },
        { enabled: true, kind: 'skill', mp: 50, mpMode: 'below', mpUnit: 'pct', hp: 0, hpMode: 'above', hpUnit: 'val', id: 39, range: 10 },
        { enabled: false, kind: 'skill', mp: 0, mpMode: 'above', mpUnit: 'val', hp: 0, hpMode: 'above', hpUnit: 'val', id: 0, range: 10 },
      ],
    },
  });
  const st = { canHit: true, targetDist: 6, meSafe: false, targetSafe: false, dead: false, reconnecting: false };

  assert.equal(h.pkWizQuickHasMpReserve(), true);
  h.pkWizQuickTick(10000, h.__r0.__L1_pkCtl, st, h.enemyA);
  h.pkWizQuickTick(25000, h.__r0.__L1_pkCtl, st, h.enemyA);
  assert.equal(h.pkWizQuickIsMpUnlocked(101), true);

  // When only a below-mode rule exists (e.g., MP < 50% cast mana drain), it is NOT a reserve floor
  const hNoRes = buildWizSpecHarness({
    mp: 100,
    maxMp: 500,
    randomActive: false,
    pk: { fromRandom: false },
    cfg: {
      pkSpellLockOn: true,
      pkSpellRules: [
        { enabled: true, kind: 'skill', mp: 50, mpMode: 'below', mpUnit: 'pct', hp: 0, hpMode: 'above', hpUnit: 'val', id: 39, range: 10 },
        { enabled: false, kind: 'skill', mp: 0, mpMode: 'above', mpUnit: 'val', hp: 0, hpMode: 'above', hpUnit: 'val', id: 0, range: 10 },
        { enabled: false, kind: 'skill', mp: 0, mpMode: 'above', mpUnit: 'val', hp: 0, hpMode: 'above', hpUnit: 'val', id: 0, range: 10 },
      ],
    },
  });
  assert.equal(hNoRes.pkWizQuickHasMpReserve(), false);
  hNoRes.pkWizQuickTick(10000, hNoRes.__r0.__L1_pkCtl, st, hNoRes.enemyA);
  hNoRes.pkWizQuickTick(30000, hNoRes.__r0.__L1_pkCtl, st, hNoRes.enemyA);
  assert.equal(hNoRes.pkWizQuickIsMpUnlocked(101), false);
});

test('Non-wizard class and toggled-OFF state never unlock MP limit or trigger 25s no-drain switch', () => {
  const knight = buildWizSpecHarness({
    classType: 1,
    baseGfx: 61,
    cfg: { pkDualSpellOn: true, pkDualMinMp: 200 },
  });
  const st = { canHit: true, targetDist: 1, meSafe: false, targetSafe: false, dead: false, reconnecting: false };
  knight.pkWizQuickTick(10000, knight.__r0.__L1_pkCtl, st, knight.enemyA);
  knight.pkWizQuickTick(40000, knight.__r0.__L1_pkCtl, st, knight.enemyA);
  assert.equal(knight.pkWizQuickIsMpUnlocked(101), false);
  assert.equal(knight.finishCalls.length, 0);
  assert.equal(knight.tpCalls.length, 0);

  const wizOff = buildWizSpecHarness({
    classType: 3,
    cfg: { pkWizQuickSpecOn: false, pkDualSpellOn: true, pkDualMinMp: 200 },
  });
  wizOff.pkWizQuickTick(10000, wizOff.__r0.__L1_pkCtl, st, wizOff.enemyA);
  wizOff.pkWizQuickTick(40000, wizOff.__r0.__L1_pkCtl, st, wizOff.enemyA);
  assert.equal(wizOff.pkWizQuickIsMpUnlocked(101), false);
  assert.equal(wizOff.finishCalls.length, 0);
  assert.equal(wizOff.tpCalls.length, 0);
});

test('Core castRules, selfSkillStatus, effectiveSpellRange, and hasAttackSpellReady actually bypass MP reserve when unlocked', () => {
  const classCode = sliceBetween(SRC, 'const __pkCharClass=()=>', '__r0.__L1_pkCtl={');
  const effRangeCode = sliceBetween(SRC, 'effectiveSpellRange:(rules,targetId=0,scrollSpec=null)=>{', ',castSpell:(targetId,spellId,expectedName)=>{');

  let unlocked = false;
  let curMp = 100; // 20% of 500
  const maxMp = 500;
  const usedSkills = [];
  const fireSpell = { sid: 46, lv: 6, bit: 32, name: '烈炎術', target: 'attack', range: 10, mp: 20, hp: 0, cd: 0 };
  const drainSpell = { sid: 39, lv: 5, bit: 64, name: '魔力奪取', target: 'attack', range: 10, mp: 5, hp: 0, cd: 0 };
  const me = { id: 1, x: 100, y: 100, baseGfx: 734, gfx: 734, walking: false };
  const enemy = { id: 101, name: '敵人A', isPc: true, x: 104, y: 100, dead: false, act: 'stand' };
  const In = {
    inWorld: true,
    dead: false,
    reconnecting: false,
    autoOn: false,
    myId: 1,
    me,
    objs: new Map([[1, me], [101, enemy]]),
    skillMasks: Array.from({ length: 22 }, () => 0xff),
    castUntil: 0,
    castActUntil: 0,
    actAt: 0,
    st: { type: 3, hp: 400, maxHp: 500, get mp() { return curMp; }, maxMp, int: 18 },
    curChar: { type: 3 },
  };
  const __r0 = {
    L1_MOD: {
      enabled: true,
      pkDualSpellOn: false,
      pkDualSlot1Id: 46,
      pkDualSlot2Id: 0,
      pkDualSlot3Id: 0,
      pkDualRange: 10,
      pkDualMinMp: 200,
      pkSpellLockOn: true,
      castPerSkillCdOn: false,
    },
    __L1_pkWizIsMpLimitUnlocked: (tid) => unlocked && Number(tid) === 101,
  };
  const ctx = {
    Math,
    Number,
    String,
    Array,
    Set,
    Map,
    WeakMap,
    Object,
    Infinity,
    performance: { now: () => 50000 },
    __r0,
    In,
    zn: { ready: true },
    __lv: {
      En: {
        useSkill(sid, payload) {
          usedSkills.push({ sid, payload });
        },
      },
      so: [fireSpell, drainSpell],
    },
    __pkOpenerUsed: new WeakMap(),
    __pkManaDrainStopped: new WeakMap(),
    __pkPerSkillUntil: new Map(),
    __pkIsValidTarget: (t) => !!(t && !t.dead),
    __pkSafeBlocked: () => false,
    __edisonSpellGlance: () => true,
    __isAutoLearnedSpell: (sp) => !!sp,
    __autoSpellCastMode: () => 'enemy',
    __isManaDrainSpell: (r, sp) => Number(r?.id) === 39 || Number(sp?.sid) === 39,
    __soBySid: (sid) => (Number(sid) === 46 ? fireSpell : Number(sid) === 39 ? drainSpell : null),
    __asGetVitals: () => ({ mp: curMp, mpMax: maxMp, mpPct: (curMp / maxMp) * 100, hp: 400, hpMax: 500, hpPct: 80 }),
    __asStatOk: (val, pct, th, mode, unit) => {
      const t = Number(th) || 0;
      if (!(t > 0)) return true;
      const cur = unit === 'pct' ? pct : val;
      return mode === 'below' ? cur < t : cur > t;
    },
    __pkMdCheckNow: () => {},
    __pkMdStart: () => {},
    __pkMdClearPending: () => {},
    __listAllActiveSpells: () => [],
    v: () => 0,
    Ka: () => 0,
    Xa: (sp, tgt) => {
      usedSkills.push({ sid: sp.sid, tgtId: tgt.id });
      In.castUntil = 50500;
      In.castActUntil = 50500;
    },
    Oa: () => {
      In.castUntil = 50500;
      In.castActUntil = 50500;
    },
    ci: () => {},
  };
  ctx.globalThis = ctx;

  vm.runInNewContext(
    `${classCode}\nconst ctl = { ${effRangeCode} }; globalThis.__ctl = ctl;`,
    ctx
  );

  const rules = [
    { enabled: true, kind: 'skill', mp: 30, mpMode: 'above', mpUnit: 'pct', hp: 0, hpMode: 'above', hpUnit: 'val', id: 46, range: 10 },
    { enabled: true, kind: 'skill', mp: 15, mpMode: 'below', mpUnit: 'pct', hp: 0, hpMode: 'above', hpUnit: 'val', id: 39, range: 10 },
  ];

  // 1) PK Spell Rules: MP is 100/500 (20%): blocked by >30% rule when locked
  unlocked = false;
  assert.equal(ctx.__ctl.effectiveSpellRange(rules, 101), 0);
  assert.equal(ctx.__ctl.hasAttackSpellReady(101, rules).ready, false);
  assert.equal(ctx.__ctl.selfSkillStatus(101, rules).canCastAny, false);
  assert.equal(ctx.__ctl.castRules(101, rules).wait, 'threshold');

  // Unlock after 15s -> >30% rule is bypassed & casts 烈炎術 (46), while <15% rule stays gated!
  unlocked = true;
  assert.equal(ctx.__ctl.effectiveSpellRange(rules, 101), 10);
  assert.equal(ctx.__ctl.hasAttackSpellReady(101, rules).ready, true);
  assert.equal(ctx.__ctl.selfSkillStatus(101, rules).canCastAny, true);
  const castRes = ctx.__ctl.castRules(101, rules);
  assert.equal(castRes.cast, true);
  assert.equal(castRes.spellId, 46);

  // Below-mode rule alone still enforces <15% even when unlocked (MP=20% >= 15%)
  In.castUntil = 0;
  In.castActUntil = 0;
  const belowOnly = [{ enabled: true, kind: 'skill', mp: 15, mpMode: 'below', mpUnit: 'pct', hp: 0, hpMode: 'above', hpUnit: 'val', id: 39, range: 10 }];
  assert.equal(ctx.__ctl.castRules(101, belowOnly).wait, 'threshold');

  // 2) PK Dual Spell: MP=100 < pkDualMinMp(200) -> blocked when locked, ready when unlocked
  __r0.L1_MOD.pkSpellLockOn = false;
  __r0.L1_MOD.pkDualSpellOn = true;
  unlocked = false;
  assert.equal(ctx.__ctl.effectiveSpellRange([], 101), 0);
  assert.equal(ctx.__ctl.hasAttackSpellReady(101, []).ready, false);
  assert.equal(ctx.__ctl.selfSkillStatus(101, []).canCastAny, false);
  assert.equal(ctx.__ctl.selfSkillStatus(101, []).noMp, true);

  unlocked = true;
  assert.equal(ctx.__ctl.effectiveSpellRange([], 101), 10);
  assert.equal(ctx.__ctl.hasAttackSpellReady(101, []).ready, true);
  assert.equal(ctx.__ctl.selfSkillStatus(101, []).canCastAny, true);
  assert.equal(ctx.__ctl.selfSkillStatus(101, []).noMp, false);
});

