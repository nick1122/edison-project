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

function createHarness(opts = {}) {
  const tpHelpersCode = sliceBetween(
    SRC,
    'const pkRandomLock={',
    'function pkRandomLockResetMiss('
  );
  const maybeTpCode = sliceBetween(
    SRC,
    'function pkRandomLockMaybeNoEnemyTp(',
    'function pkRandomLockTryAcquire('
  );

  const tpCalls = [];
  const logs = [];
  let noTpMapFlag = !!opts.noTpMap;
  let tpResult = opts.tpResult || { ok: true, via: 'scroll', name: '瞬間移動卷軸' };

  const __r0 = {
    G: { inWorld: true, mapId: 4, me: { x: 33000, y: 33000 } },
    L1_MOD: Object.assign(
      {
        pkRandomMissLimit: 12,
        pkRandomNoEnemyTpOn: true,
        pkRandomNoEnemyTpSecs: 1,
        pkRandomNoEnemyTpMethod: 'scroll-first',
        pkRandomNoEnemyTpMinMp: 15,
      },
      opts.cfg || {}
    ),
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
    Map,
    NaN,
    __r0,
    autoIsNoTpMap: () => noTpMapFlag,
    anomalyLogAdd: (cat, tag, msg) => logs.push({ cat, tag, msg }),
  };
  ctx.globalThis = ctx;
  vm.runInNewContext(
    tpHelpersCode +
      '\n' +
      maybeTpCode +
      '\nglobalThis.__out = { pkRandomLock, pkRandomNoEnemyTpEnabled, pkRandomNoEnemyTpSecsVal, pkRandomNoEnemyTpMethodVal, pkRandomNoEnemyTpMinMpVal, pkRandomLockMaybeNoEnemyTp };',
    ctx
  );

  return {
    ...ctx.__out,
    __r0,
    tpCalls,
    logs,
    setNoTpMap: (v) => {
      noTpMapFlag = !!v;
    },
    setTpResult: (r) => {
      tpResult = r;
    },
  };
}

test('settings defaults, sanitizer, and UI wiring for PK random no-enemy auto-teleport', () => {
  assert.match(
    SRC,
    /pkRandomMissLimit:12,pkRandomNoEnemyTpOn:true,pkRandomNoEnemyTpSecs:10,pkRandomNoEnemyTpVer:2,pkRandomNoEnemyTpMethod:'scroll-first',pkRandomNoEnemyTpMinMp:15/
  );
  assert.match(SRC, /pkRandomNoEnemyTpOn:s\.pkRandomNoEnemyTpOn!==false/);
  assert.match(SRC, /pkRandomNoEnemyTpVer:2/);
  assert.match(SRC, /id="l1-pkf-rand-tp-on"/);
  assert.match(SRC, /id="l1-pkf-rand-tp-state"/);
  assert.match(SRC, /id="s-pk-random-noenemy-tp"/);
  assert.match(SRC, /id="s-pk-random-tp-secs"/);
  assert.match(SRC, /id="s-pk-random-tp-method"/);
  assert.match(SRC, /id="s-pk-random-tp-minmp"/);
  assert.match(SRC, /if\(typeof pkRandomLock==='object'&&pkRandomLock\?\.active\)\{pkRandomLock\.tpLandedAt=now;pkRandomLock\.noEnemySince=0;pkRandomLock\.lastScanAt=0;\}/);
});

test('default 10s setting patrols first on empty screen (even on justStarted) and teleports after 10s without doubling post-TP delay', () => {
  const h = createHarness({ cfg: { pkRandomNoEnemyTpSecs: 10 } });
  h.pkRandomLock.active = true;
  const emptyScan = { meSafe: false, list: [], totalHostile: 0, blockedCount: 0, cooldownCount: 0 };

  // On justStarted with 10s default: does NOT immediately teleport; starts 10s patrol window
  const r0 = h.pkRandomLockMaybeNoEnemyTp(10000, emptyScan, { justStarted: true });
  assert.equal(r0.acted, false);
  assert.equal(r0.waitingMs, 10000);
  assert.equal(h.tpCalls.length, 0);

  // At 16s (6s elapsed): still patrolling (4s left)
  const r1 = h.pkRandomLockMaybeNoEnemyTp(16000, emptyScan);
  assert.equal(r1.acted, false);
  assert.equal(r1.waitingMs, 4000);
  assert.equal(h.tpCalls.length, 0);

  // At 20s (10s elapsed): fires teleport and logs patrol duration
  const r2 = h.pkRandomLockMaybeNoEnemyTp(20000, emptyScan);
  assert.equal(r2.acted, true);
  assert.equal(h.tpCalls.length, 1);
  assert.match(h.pkRandomLock.status, /巡航 10s 畫面無敵人/);

  // Simulate landing at 20200 -> settle until 20900 -> patrol starts right after settle and fires at ~30900 (NOT 40000!)
  h.pkRandomLock.tpLandedAt = 20200;
  assert.equal(h.pkRandomLockMaybeNoEnemyTp(20600, emptyScan).settling, true);
  const afterSettle = h.pkRandomLockMaybeNoEnemyTp(20950, emptyScan);
  assert.equal(afterSettle.acted, false);
  assert.equal(afterSettle.cooling, true);
  assert.equal(h.pkRandomLock.noEnemySince, 20950);
  // At 30950 (exact 10s after settle): fires 2nd TP
  const r3 = h.pkRandomLockMaybeNoEnemyTp(30950, emptyScan);
  assert.equal(r3.acted, true);
  assert.equal(h.tpCalls.length, 2);

  // Sanitizer migrates legacy saved v1 default (1s) -> 10s, while preserving user-customized values (e.g. 5s)
  const sanExpr = sliceBetween(SRC, 'pkRandomNoEnemyTpOn:s.pkRandomNoEnemyTpOn!==false', ',pkRandomWhitelist:');
  const clamp = (v, lo, hi, fb) => { const n = Number(v); return Number.isFinite(n) ? Math.max(lo, Math.min(hi, n)) : fb; };
  const san = new Function('s', 'clamp', `return ({${sanExpr}});`);
  assert.equal(san({ pkRandomNoEnemyTpSecs: 1 }, clamp).pkRandomNoEnemyTpSecs, 10);
  assert.equal(san({ pkRandomNoEnemyTpSecs: 5 }, clamp).pkRandomNoEnemyTpSecs, 5);
  assert.equal(san({ pkRandomNoEnemyTpVer: 2, pkRandomNoEnemyTpSecs: 1 }, clamp).pkRandomNoEnemyTpSecs, 1);
});

test('triggers teleport immediately on justStarted with empty screen and clears stale cooldowns', () => {
  const h = createHarness();
  h.pkRandomLock.active = true;
  h.pkRandomLock.lastTargetId = 999;
  h.pkRandomLock.cooldowns.set('999', 999999);

  const emptyScan = { meSafe: false, list: [], totalHostile: 0, blockedCount: 0, cooldownCount: 0 };
  const out = h.pkRandomLockMaybeNoEnemyTp(10000, emptyScan, { justStarted: true });

  assert.equal(out.acted, true);
  assert.equal(out.ok, true);
  assert.equal(h.tpCalls.length, 1);
  assert.deepEqual(h.tpCalls[0], { method: 'scroll-first', minMp: 15 });
  assert.equal(h.pkRandomLock.tpCount, 1);
  assert.equal(h.pkRandomLock.lastTargetId, 0);
  assert.equal(h.pkRandomLock.cooldowns.size, 0);
  assert.equal(h.logs.length, 1);
  assert.equal(h.logs[0].tag, 'PK隨機瞬移');
});

test('waits configured delay after screen becomes empty, respects post-landing settle window and TP cooldown', () => {
  const h = createHarness({ cfg: { pkRandomNoEnemyTpSecs: 1.5, pkRandomNoEnemyTpMethod: 'spell-first', pkRandomNoEnemyTpMinMp: 25 } });
  h.pkRandomLock.active = true;
  const emptyScan = { meSafe: false, list: [], totalHostile: 0, blockedCount: 0, cooldownCount: 0 };

  // First empty tick starts timer
  const r1 = h.pkRandomLockMaybeNoEnemyTp(10000, emptyScan);
  assert.equal(r1.acted, false);
  assert.equal(r1.waitingMs, 1500);
  assert.equal(h.tpCalls.length, 0);

  // 800ms later: still waiting
  const r2 = h.pkRandomLockMaybeNoEnemyTp(10800, emptyScan);
  assert.equal(r2.acted, false);
  assert.equal(r2.waitingMs, 700);
  assert.equal(h.tpCalls.length, 0);

  // 1500ms elapsed: fires teleport using spell-first & minMp 25
  const r3 = h.pkRandomLockMaybeNoEnemyTp(11500, emptyScan);
  assert.equal(r3.acted, true);
  assert.equal(h.tpCalls.length, 1);
  assert.deepEqual(h.tpCalls[0], { method: 'spell-first', minMp: 25 });

  // Simulate teleport landing at 11700 -> must settle for 700ms so new screen players can load
  h.pkRandomLock.tpLandedAt = 11700;
  const r4 = h.pkRandomLockMaybeNoEnemyTp(12100, emptyScan);
  assert.equal(r4.acted, false);
  assert.equal(r4.settling, true);
  assert.equal(h.tpCalls.length, 1);

  // After landing settle (12500), still within minCdMs (1500ms from tpLastAt=11500)
  const r5 = h.pkRandomLockMaybeNoEnemyTp(12500, emptyScan);
  assert.equal(r5.acted, false);
  assert.equal(r5.cooling, true);
  assert.equal(h.tpCalls.length, 1);
});

test('respects safety guards (off, safe zone, no-tp map, enemy on brief cooldown) and allows TP when enemies are all walled off', () => {
  const h = createHarness({ cfg: { pkRandomNoEnemyTpSecs: 0 } });
  h.pkRandomLock.active = true;

  // Safe zone -> never teleports
  assert.equal(h.pkRandomLockMaybeNoEnemyTp(10000, { meSafe: true, list: [], totalHostile: 0, blockedCount: 0, cooldownCount: 0 }).acted, false);

  // Enemy present on brief cooldown -> does NOT teleport away from live target
  assert.equal(h.pkRandomLockMaybeNoEnemyTp(10000, { meSafe: false, list: [], totalHostile: 1, blockedCount: 0, cooldownCount: 1 }).acted, false);

  // No-TP map -> reports noTpMap and does NOT call randomTeleport
  h.setNoTpMap(true);
  const noTpOut = h.pkRandomLockMaybeNoEnemyTp(10000, { meSafe: false, list: [], totalHostile: 0, blockedCount: 0, cooldownCount: 0 });
  assert.equal(noTpOut.acted, false);
  assert.equal(noTpOut.noTpMap, true);
  h.setNoTpMap(false);

  // Feature toggled OFF -> never teleports
  h.__r0.L1_MOD.pkRandomNoEnemyTpOn = false;
  assert.equal(h.pkRandomLockMaybeNoEnemyTp(10000, { meSafe: false, list: [], totalHostile: 0, blockedCount: 0, cooldownCount: 0 }).acted, false);
  h.__r0.L1_MOD.pkRandomNoEnemyTpOn = true;

  // Walled-off unreachable enemies only -> DOES teleport to find reachable enemy
  const walledOut = h.pkRandomLockMaybeNoEnemyTp(10000, { meSafe: false, list: [], totalHostile: 2, blockedCount: 2, cooldownCount: 0 });
  assert.equal(walledOut.acted, true);
  assert.equal(h.tpCalls.length, 1);
  assert.match(h.pkRandomLock.status, /隔牆受阻/);

  // Low MP error -> returns descriptive message and backs off
  h.setTpResult({ err: 'low-mp', mp: 8, need: 15 });
  const errOut = h.pkRandomLockMaybeNoEnemyTp(15000, { meSafe: false, list: [], totalHostile: 0, blockedCount: 0, cooldownCount: 0 });
  assert.equal(errOut.acted, false);
  assert.equal(errOut.err, 'low-mp');
  assert.match(errOut.msg, /MP 不足/);
});

test('PK random whitelist pre-populates all 38 names, migrates v0/v1/v2/v3/v4 profiles, supports batch add/remove/clear, and filters in pkRandomLockScan', () => {
  const EXPECTED_V1 = ['三小', '林老酥', '林老娘', '林妹妹', '林一', '林二', '林三', '小甜青青', '甜甜青青', '甜兒青青'];
  const EXPECTED_V2 = ['可愛的女生', '我不是男生不要打我', '我是女生不要打我', 'aaaaaa', '勃大莖深', '名字', '王老先生有塊地', '大杯冰奶茶', '大杯冰紅茶', '大杯冰卡布', '菊島之星'];
  const EXPECTED_V3 = ['魯拉克斯部落', '早安唷'];
  const EXPECTED_V4 = ['BBB', 'CCC', 'DDD', 'kissmyass', 'kissmydick', 'suckmydick', '包皮', '包魚', '安估安估', '懶登空賽包', '篤嘛買', '鮭頭'];
  const EXPECTED_V5 = ['是咘咘唷', '東區小騷妹', '超可愛的辣'];
  const EXPECTED_ALL = [...EXPECTED_V1, ...EXPECTED_V2, ...EXPECTED_V3, ...EXPECTED_V4, ...EXPECTED_V5];
  assert.match(SRC, /const PK_RANDOM_WL_V3_ADD=\['魯拉克斯部落','早安唷'\]/);
  assert.match(SRC, /const PK_RANDOM_WL_V4_ADD=\['BBB','CCC','DDD','kissmyass','kissmydick','suckmydick','包皮','包魚','安估安估','懶登空賽包','篤嘛買','鮭頭'\]/);
  assert.match(SRC, /const PK_RANDOM_WL_V5_ADD=\['是咘咘唷','東區小騷妹','超可愛的辣'\]/);
  assert.match(SRC, /id="l1-pkf-tab-white"/);
  assert.match(SRC, /id="l1-pkf-pane-white"/);
  assert.match(SRC, /id="l1-pk-rand-wl-box"/);
  assert.match(SRC, /if\(pkRandomIsWhitelisted\(p\.name\)\|\|pkRandomIsWhitelisted\(p\.rawName\)\)continue;/);

  // Test sanitizer migration & CRUD via live code slices
  const cleanCode = sliceBetween(SRC, 'const PK_RANDOM_WL_LIMIT=', 'function cleanPkBlacklist(');
  const crudCode = sliceBetween(SRC, 'function pkRandomIsWhitelisted(', 'function pkRandomWhitelistRenderPanel(');
  const sanExpr = sliceBetween(SRC, 'pkRandomWhitelist:(Number(s.pkRandomWhitelistVer)', ',pkClearOn:');

  let saveCount = 0;
  let syncCount = 0;
  const finishCalls = [];
  const ctx = {
    Set,
    Array,
    Number,
    String,
    Boolean,
    cleanMobName: (v) => String(v ?? '').trim(),
    mobNameKey: (v) => String(v ?? '').normalize('NFKC').trim().toLocaleLowerCase(),
    saveSettings: () => saveCount++,
    pkRandomLockSyncUI: () => syncCount++,
    pkFinishRandomEngagement: (reason, putOnCd) => finishCalls.push({ reason, putOnCd }),
    pk: { enabled: true, fromRandom: true, targetId: 888, targetName: '測試路人', targetRawName: '測試路人' },
    __r0: { L1_MOD: { pkRandomWhitelist: [...EXPECTED_ALL], pkRandomWhitelistVer: 5 } },
  };
  ctx.globalThis = ctx;
  vm.runInNewContext(
    cleanCode +
      '\npkRandomWhitelistKeys = new Set(PK_RANDOM_WL_DEFAULTS.map(mobNameKey));\n' +
      crudCode +
      `\nglobalThis.__sanitize = (s) => ({${sanExpr}});\n` +
      'globalThis.__out = { PK_RANDOM_WL_DEFAULTS, pkRandomIsWhitelisted, pkRandomWhitelistAdd, pkRandomWhitelistRemove, pkRandomWhitelistClearAll };',
    ctx
  );

  // Legacy profile (no ver) gets all 38 defaults merged with any existing custom entries
  const migrated = ctx.__sanitize({ pkRandomWhitelist: ['自訂友軍'] });
  assert.equal(migrated.pkRandomWhitelistVer, 5);
  assert.deepEqual([...migrated.pkRandomWhitelist], [...EXPECTED_ALL, '自訂友軍']);

  // v1 profile automatically merges v2 + v3 + v4 + v5 names
  const migratedV1 = ctx.__sanitize({ pkRandomWhitelistVer: 1, pkRandomWhitelist: ['三小', '林一'] });
  assert.equal(migratedV1.pkRandomWhitelistVer, 5);
  assert.deepEqual([...migratedV1.pkRandomWhitelist], ['三小', '林一', ...EXPECTED_V2, ...EXPECTED_V3, ...EXPECTED_V4, ...EXPECTED_V5]);

  // v2 profile automatically merges v3 + v4 + v5 names while preserving existing list
  const migratedV2 = ctx.__sanitize({ pkRandomWhitelistVer: 2, pkRandomWhitelist: ['三小', '菊島之星'] });
  assert.equal(migratedV2.pkRandomWhitelistVer, 5);
  assert.deepEqual([...migratedV2.pkRandomWhitelist], ['三小', '菊島之星', ...EXPECTED_V3, ...EXPECTED_V4, ...EXPECTED_V5]);

  // v3 profile automatically merges v4 + v5 names while preserving existing list
  const migratedV3 = ctx.__sanitize({ pkRandomWhitelistVer: 3, pkRandomWhitelist: ['三小', '早安唷'] });
  assert.equal(migratedV3.pkRandomWhitelistVer, 5);
  assert.deepEqual([...migratedV3.pkRandomWhitelist], ['三小', '早安唷', ...EXPECTED_V4, ...EXPECTED_V5]);

  // v4 profile automatically merges v5 names while preserving existing list
  const migratedV4 = ctx.__sanitize({ pkRandomWhitelistVer: 4, pkRandomWhitelist: ['三小', '鮭頭'] });
  assert.equal(migratedV4.pkRandomWhitelistVer, 5);
  assert.deepEqual([...migratedV4.pkRandomWhitelist], ['三小', '鮭頭', ...EXPECTED_V5]);

  // Already-migrated profile (ver=5) preserves user edits/removals
  const edited = ctx.__sanitize({ pkRandomWhitelistVer: 5, pkRandomWhitelist: ['三小', '林一'] });
  assert.deepEqual([...edited.pkRandomWhitelist], ['三小', '林一']);

  // All 38 default names are whitelisted
  for (const nm of EXPECTED_ALL) {
    assert.equal(ctx.__out.pkRandomIsWhitelisted(nm), true, 'expected whitelisted: ' + nm);
  }
  assert.equal(ctx.__out.pkRandomIsWhitelisted('測試路人'), false);

  // Batch add (newlines + commas + spaces) adds new names and drops active random lock on newly whitelisted target
  const addRes = ctx.__out.pkRandomWhitelistAdd('測試路人, 友軍甲\n林一 友軍乙');
  assert.equal(addRes.ok, true);
  assert.deepEqual([...addRes.added], ['測試路人', '友軍甲', '友軍乙']);
  assert.equal(ctx.__out.pkRandomIsWhitelisted('測試路人'), true);
  assert.equal(finishCalls.length, 1);
  assert.match(finishCalls[0].reason, /白名單/);

  // Remove single name
  assert.equal(ctx.__out.pkRandomWhitelistRemove('林三'), true);
  assert.equal(ctx.__out.pkRandomIsWhitelisted('林三'), false);
  assert.equal(ctx.__out.pkRandomIsWhitelisted('林二'), true);

  // Clear all
  assert.equal(ctx.__out.pkRandomWhitelistClearAll(), true);
  assert.equal(ctx.__r0.L1_MOD.pkRandomWhitelist.length, 0);
  assert.equal(ctx.__out.pkRandomIsWhitelisted('三小'), false);
});

test('blacklist resets once via pkBlacklistResetVer, excludes retaliators from auto-blacklist, and draws overhead symbols during Random PK', () => {
  // Overhead draw wiring during Random PK
  assert.match(SRC, /const __rwOh=__r0\.__L1_pkRandomOverheadState\?\.\(\);const drawRandList=!!\(__rwOh&&__rwOh\.active\);/);
  assert.match(SRC, /'🛡 白'/);
  assert.match(SRC, /'☠ 黑'/);
  assert.match(SRC, /'🛡白·☠黑'/);

  // Sanitizer resets old polluted blacklists once (pkBlacklistResetVer < 1 -> []) and preserves ver >= 1
  const blSanExpr = sliceBetween(SRC, 'pkBlacklist:(Number(s.pkBlacklistResetVer)', ',pkBlacklistResumeAuto:');
  const sanBl = new Function('s', 'cleanPkBlacklist', `return ({${blSanExpr}});`);
  const cleanFn = (a) => (Array.isArray(a) ? a : []);
  assert.deepEqual(sanBl({ pkBlacklist: ['舊路人A', '舊路人B'] }, cleanFn), { pkBlacklist: [], pkBlacklistResetVer: 1 });
  assert.deepEqual(sanBl({ pkBlacklistResetVer: 1, pkBlacklist: ['手動加入A'] }, cleanFn), { pkBlacklist: ['手動加入A'], pkBlacklistResetVer: 1 });

  // Auto-under-attack skips auto-blacklist when __isRetaliation or __isWlSkip
  assert.match(SRC, /const __isRetaliation=typeof pkIsProvokedRetaliation==='function'&&pkIsProvokedRetaliation\(__h\.id,__atkNm,now\);/);
  assert.match(SRC, /if\(__atkNm&&__atkNm!=='敵對玩家'&&!__isRetaliation&&!__isWlSkip\)/);

  // Test live pkMarkProvokedTarget & pkIsProvokedRetaliation behavior
  const provokeCode = sliceBetween(SRC, 'const PK_PROVOKE_TTL_MS=', '__r0.__L1_pkMarkProvoked=pkMarkProvokedTarget;');
  const activeAttackers = new Set();
  const objs = new Map([
    [101, { id: 101, isPc: true, name: '目標甲' }],
    [102, { id: 102, isPc: true, name: '路人乙' }],
    [103, { id: 103, isPc: true, name: '偷襲丙' }],
    [201, { id: 201, isPc: false, name: '怪物' }],
  ]);
  const ctx = {
    Date,
    Number,
    String,
    Map,
    pk: { enabled: false, targetId: 0, targetName: '', targetRawName: '', fromPvpCounter: false, fromBlacklist: false },
    mobNameKey: (v) => String(v ?? '').normalize('NFKC').trim().toLocaleLowerCase(),
    pkResolveDisplayName: (o) => o?.name || '',
    __r0: {
      G: { mapId: 4, objs },
      __L1_pkAtkMarkCtl: {
        getState: (tid) => (activeAttackers.has(Number(tid)) ? { active: true } : null),
      },
    },
  };
  ctx.globalThis = ctx;
  vm.runInNewContext(
    provokeCode + '\nglobalThis.__out = { pkProvokedPcs, pkMarkProvokedTarget, pkIsProvokedRetaliation };',
    ctx
  );

  // 1) Proactive attacker (we never hit them): NOT retaliation -> allowed to auto-blacklist
  assert.equal(ctx.__out.pkIsProvokedRetaliation(102, '路人乙', 10000), false);

  // 2) We attack 目標甲 first -> marked as provoked -> hitting us back IS retaliation -> NOT auto-blacklisted
  assert.equal(ctx.__out.pkMarkProvokedTarget(101, '目標甲', 10000), true);
  assert.equal(ctx.__out.pkIsProvokedRetaliation(101, '目標甲', 15000), true);
  // Even by name alone (e.g., pet hit resolved to owner name)
  assert.equal(ctx.__out.pkIsProvokedRetaliation(0, '目標甲', 15000), true);

  // 3) Bystander 路人乙 hits us while we're fighting 目標甲 in Random PK -> NOT retaliation!
  ctx.pk.enabled = true;
  ctx.pk.targetId = 101;
  ctx.pk.targetName = '目標甲';
  assert.equal(ctx.__out.pkIsProvokedRetaliation(101, '目標甲', 15000), true);
  assert.equal(ctx.__out.pkIsProvokedRetaliation(102, '路人乙', 15000), false);

  // 4) 偷襲丙 attacked us FIRST (activeAttackers has 103), then we counter-attack -> must NOT mark as provoked!
  activeAttackers.add(103);
  assert.equal(ctx.__out.pkMarkProvokedTarget(103, '偷襲丙', 16000), false);
  ctx.pk.targetId = 103;
  ctx.pk.targetName = '偷襲丙';
  ctx.pk.fromPvpCounter = true;
  assert.equal(ctx.__out.pkIsProvokedRetaliation(103, '偷襲丙', 17000), false);

  // 5) Provocation expires after 90s TTL or map change
  ctx.pk.enabled = false;
  assert.equal(ctx.__out.pkIsProvokedRetaliation(101, '目標甲', 10000 + 91000), false);
  assert.equal(ctx.__out.pkMarkProvokedTarget(101, '目標甲', 200000), true);
  ctx.__r0.G.mapId = 5;
  assert.equal(ctx.__out.pkIsProvokedRetaliation(101, '目標甲', 201000), false);

  // 6) Mobs are ignored by pkMarkProvokedTarget
  assert.equal(ctx.__out.pkMarkProvokedTarget(201, '怪物', 201000), false);
});

test('wallCooldownCount & missCooldownCount allow no-enemy TP instead of deadlocking', () => {
  const h = createHarness({ cfg: { pkRandomNoEnemyTpSecs: 0 } });
  h.pkRandomLock.active = true;

  // All screen enemies on wall-blocked cooldown -> DOES teleport immediately
  const wallCdOut = h.pkRandomLockMaybeNoEnemyTp(10000, {
    meSafe: false,
    list: [],
    totalHostile: 1,
    blockedCount: 0,
    wallCooldownCount: 1,
    missCooldownCount: 0,
    cooldownCount: 0,
  });
  assert.equal(wallCdOut.acted, true);
  assert.equal(h.tpCalls.length, 1);
  assert.match(h.pkRandomLock.status, /隔牆受阻/);

  // All screen enemies on 12-MISS cooldown -> DOES teleport instead of stalling 6-15s
  const missCdOut = h.pkRandomLockMaybeNoEnemyTp(15000, {
    meSafe: false,
    list: [],
    totalHostile: 2,
    blockedCount: 0,
    wallCooldownCount: 0,
    missCooldownCount: 2,
    cooldownCount: 0,
  });
  assert.equal(missCdOut.acted, true);
  assert.equal(h.tpCalls.length, 2);
  assert.match(h.pkRandomLock.status, /連MISS略過/);

  // Mixed wall-blocked + miss-cooldown covering all hostiles -> DOES teleport
  const mixOut = h.pkRandomLockMaybeNoEnemyTp(20000, {
    meSafe: false,
    list: [],
    totalHostile: 2,
    blockedCount: 1,
    wallCooldownCount: 0,
    missCooldownCount: 1,
    cooldownCount: 0,
  });
  assert.equal(mixOut.acted, true);
  assert.equal(h.tpCalls.length, 3);
});

test('pkRandomLockEffDist penalizes long U-wall detours and pkRandomLockPickTarget prioritizes attackers > ally attackers > blacklisted', () => {
  const scoreCode = sliceBetween(
    SRC,
    'function pkRandomLockEffDist(',
    'function pkRandomLockSyncUI('
  );
  const ctx = { Math, Number, String, Array, Infinity, NaN };
  ctx.globalThis = ctx;
  vm.runInNewContext(
    scoreCode + '\nglobalThis.__out = { pkRandomLockEffDist, pkRandomLockPickTarget };',
    ctx
  );
  const { pkRandomLockEffDist, pkRandomLockPickTarget } = ctx.__out;

  // Direct-hit target (reachSteps=0) beats walking target at same distance
  const directEff = pkRandomLockEffDist({ distance: 8, reachSteps: 0 });
  const walkEff = pkRandomLockEffDist({ distance: 8, reachSteps: 8 });
  assert.ok(directEff < walkEff, `directEff(${directEff}) should be < walkEff(${walkEff})`);

  // Open-field target (d=14, rs=14) clearly beats U-wall detour (d=5, rs=25)
  const uWallEff = pkRandomLockEffDist({ distance: 5, reachSteps: 25 });
  const openEff = pkRandomLockEffDist({ distance: 14, reachSteps: 14 });
  assert.ok(openEff < uWallEff - 6, `openEff(${openEff}) should clearly beat uWallEff(${uWallEff})`);

  // Tier priority: attackingMe > attackingAlly > blacklisted > normal
  const normal = { id: 1, name: '路人', distance: 2, reachSteps: 2, blacklisted: false, attackingMe: false, attackingAlly: false, atkTier: 0 };
  const bl = { id: 2, name: '仇人', distance: 12, reachSteps: 12, blacklisted: true, attackingMe: false, attackingAlly: false, atkTier: 0 };
  const allyAtk = { id: 3, name: '打隊友', distance: 15, reachSteps: 15, blacklisted: false, attackingMe: false, attackingAlly: true, atkTier: 1 };
  const meAtk = { id: 4, name: '打我', distance: 18, reachSteps: 18, blacklisted: false, attackingMe: true, attackingAlly: false, atkTier: 2 };

  assert.equal(pkRandomLockPickTarget([normal, bl], 0).id, 2);
  assert.equal(pkRandomLockPickTarget([normal, bl, allyAtk], 0).id, 3);
  assert.equal(pkRandomLockPickTarget([normal, bl, allyAtk, meAtk], 0).id, 4);

  // Among normal targets, open-field enemy beats heavily walled target deterministically (outside nearCut)
  const walledNear = { id: 10, name: '隔牆', distance: 5, reachSteps: 25, blacklisted: false };
  const openMid = { id: 11, name: '空曠', distance: 14, reachSteps: 14, blacklisted: false };
  for (let i = 0; i < 10; i++) {
    assert.equal(pkRandomLockPickTarget([walledNear, openMid], 0).id, 11);
  }
});

test('pkRandomLockRoamStep homes onto distant hostiles, explores safely avoiding safe zones, and escapes dead ends via BFS', () => {
  const lockCode = sliceBetween(
    SRC,
    'const PK_RANDOM_LOCK_MAX_RANGE=',
    'function pkRandomLockResetMiss('
  );
  const roamCode = sliceBetween(
    SRC,
    'function pkRandomFindFarHostileHint(',
    'function pkRandomLockMaybePreempt('
  );

  const moveCalls = [];
  let bfsCalls = 0;
  let allowMove = true;
  const objs = new Map([
    [1, { id: 1, isPc: true, name: '我自己', x: 100, y: 100 }],
    [2, { id: 2, isPc: true, name: '白名友軍', x: 132, y: 100 }],
    [3, { id: 3, isPc: true, name: '安全區敵', x: 130, y: 100 }],
    [4, { id: 4, isPc: true, name: '遠距目標', x: 134, y: 100 }],
  ]);

  const __r0 = {
    G: { inWorld: true, myId: 1, mapId: 4, me: { x: 100, y: 100, walking: false }, objs, path: null, goal: null },
    L1_MOD: {},
    __L1_pkCtl: { state: () => ({ myClan: '', myClanId: 0 }) },
    __L1_autoIsSafePos: (x, y) => x === 130 && y === 100,
    __L1_autoRayScan: (avoidSafe, maxDepth, fx, fy) => [
      { dir: 2, dx: 1, dy: 0, depth: 12, endX: fx + 12, endY: fy, midX: fx + 6, midY: fy },
      { dir: 6, dx: -1, dy: 0, depth: 8, endX: fx - 8, endY: fy, midX: fx - 4, midY: fy },
    ],
    __L1_autoSafePatrolMove: (tx, ty, preview, instantKick, opts) => {
      moveCalls.push({ tx, ty, opts });
      if (!allowMove) return null;
      return { x: tx, y: ty, steps: Math.max(Math.abs(tx - 100), Math.abs(ty - 100)) };
    },
    __L1_navCtl: {
      bfsEscape: (avoidSafe, maxD) => {
        bfsCalls++;
        return { x: 105, y: 105, steps: 5 };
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
    mobNameKey: (v) => String(v ?? '').normalize('NFKC').trim().toLocaleLowerCase(),
    pkRandomWhitelistKeys: new Set(['白名友軍']),
    pkIsBlacklisted: () => false,
    pkRandomLockIsGhost: () => false,
    pkResolveDisplayName: (o) => String(o?.name || ''),
    pkClassifyPlayer: (p) => ({ hostile: true, blacklisted: p.name === '遠距黑名' }),
  };
  ctx.globalThis = ctx;
  vm.runInNewContext(
    lockCode +
      '\n' +
      roamCode +
      '\nglobalThis.__out = { pkRandomLock, pkRandomFindFarHostileHint, pkRandomLockRoamStep };',
    ctx
  );

  // 1) Never roams when in safe zone
  assert.equal(ctx.__out.pkRandomLockRoamStep(10000, { meSafe: true }, '禁瞬圖').moved, false);
  assert.equal(moveCalls.length, 0);

  // 2) Homes onto distant hostile (dist=34 > 26), ignoring whitelisted & safe-zone PCs
  const r1 = ctx.__out.pkRandomLockRoamStep(10000, { meSafe: false }, '禁瞬圖');
  assert.equal(r1.moved, true);
  assert.equal(r1.farHint.name, '遠距目標');
  assert.equal(moveCalls[0].opts.avoidSafeZone, true);
  assert.ok(moveCalls[0].tx > 100, 'should step eastward toward 遠距目標 at x=134');

  // 3) Without far hostiles, explores along open rays
  objs.delete(4);
  ctx.__out.pkRandomLock.roamGoal = null;
  const r2 = ctx.__out.pkRandomLockRoamStep(11000, { meSafe: false }, '步行尋敵');
  assert.equal(r2.moved, true);
  assert.equal(r2.farHint, null);
  assert.match(r2.status, /主動巡航尋敵/);

  // 4) After 3 consecutive failures, triggers BFS dead-end escape
  allowMove = false;
  ctx.__out.pkRandomLock.roamGoal = null;
  ctx.__out.pkRandomLock.roamFails = 0;
  assert.equal(ctx.__out.pkRandomLockRoamStep(12000, { meSafe: false }, '禁瞬圖').moved, false);
  assert.equal(ctx.__out.pkRandomLockRoamStep(13000, { meSafe: false }, '禁瞬圖').moved, false);
  const esc = ctx.__out.pkRandomLockRoamStep(14000, { meSafe: false }, '禁瞬圖');
  assert.equal(esc.moved, true);
  assert.equal(esc.escaped, true);
  assert.equal(bfsCalls, 1);
  assert.match(esc.status, /BFS 脫困尋敵/);
});

test('core PK pathfinding guards safe zones in blockers, uses smartAstar fallback, and shortens dynamic-block cache', () => {
  assert.match(SRC, /const __pkMakeBlockers=\(occ,avoidSafe=false\)=>\{/);
  assert.match(SRC, /banSafe&&zn\.safeZone\(x,y\)/);
  assert.match(SRC, /reason:'unit-blocked',dynamicBlock:true/);
  assert.match(SRC, /const negTtl=cached\.dynamicBlock\?900:3500;/);
  assert.match(SRC, /const smartChaseFn=__r0\.__L1_navCtl\?\.smartAstar;/);
  assert.match(SRC, /const randOsc=pk\.fromRandom&&__r0\.__L1_navCtl\?\.isOscillating\?\.\(\);/);
});

test('AUTO range PK whitelist links with PK quick-lock whitelist (autoPkIsWhitelisted + live abort + UI sync)', () => {
  // Source wiring checks
  assert.match(SRC, /autoPkIsWhitelisted\(p\.name\)\|\|autoPkIsWhitelisted\(p\.rawName\)/);
  assert.match(SRC, /pk\.enabled&&pk\.fromAuto&&!pk\.fromBlacklist&&pk\.targetId&&\(pkRandomIsWhitelisted\(pk\.targetName\)\|\|pkRandomIsWhitelisted\(pk\.targetRawName\)\)/);
  assert.match(SRC, /__r0\.__L1_renderAutoPkWhitelist=renderAutoPkWhitelist;/);
  assert.match(SRC, /已連動 PK 快鎖白名單/);

  // Behavioral test of autoPkIsWhitelisted & autoPkAddWhitelist + pkRandomWhitelistAdd stopping active AUTO PK
  const autoWlCode = sliceBetween(SRC, 'function autoPkIsWhitelisted(', 'function autoPkRemoveWhitelist(');
  const randWlCode = sliceBetween(SRC, 'function pkRandomIsWhitelisted(', 'function pkRandomWhitelistRenderPanel(');

  const finishAutoCalls = [];
  const finishRandCalls = [];
  const ctx = {
    Set,
    Array,
    String,
    Boolean,
    AUTO_PK_WL_LIMIT: 100,
    PK_RANDOM_WL_LIMIT: 100,
    autoPkWhitelistKeys: new Set(['自訂友軍']),
    pkRandomWhitelistKeys: new Set(['三小', '菊島之星']),
    cleanMobName: (v) => String(v ?? '').trim(),
    mobNameKey: (v) => String(v ?? '').normalize('NFKC').trim().toLocaleLowerCase(),
    saveSettings: () => {},
    pkRandomLockSyncUI: () => {},
    pkFinishRandomEngagement: (reason, cd) => finishRandCalls.push({ reason, cd }),
    pkFinishAutoEngagement: (reason, cd) => finishAutoCalls.push({ reason, cd }),
    pk: { enabled: true, fromAuto: true, fromRandom: false, fromBlacklist: false, targetId: 777, targetName: '新加入友軍', targetRawName: '新加入友軍' },
    __r0: { L1_MOD: { autoPkWhitelist: ['自訂友軍'], pkRandomWhitelist: ['三小', '菊島之星'], pkRandomWhitelistVer: 3 } },
  };
  ctx.globalThis = ctx;
  vm.runInNewContext(
    autoWlCode +
      '\n' +
      randWlCode +
      '\nglobalThis.__out = { autoPkIsWhitelisted, autoPkAddWhitelist, pkRandomWhitelistAdd, pkRandomWhitelistRemove };',
    ctx
  );

  // 1) Own AUTO whitelist and linked PK quick-lock whitelist are BOTH protected
  assert.equal(ctx.__out.autoPkIsWhitelisted('自訂友軍'), true);
  assert.equal(ctx.__out.autoPkIsWhitelisted('三小'), true);
  assert.equal(ctx.__out.autoPkIsWhitelisted('菊島之星'), true);
  assert.equal(ctx.__out.autoPkIsWhitelisted('陌生敵人'), false);

  // 2) Adding a name already in PK quick-lock whitelist avoids duplicating into autoPkWhitelist
  const dupRes = ctx.__out.autoPkAddWhitelist('三小');
  assert.equal(dupRes.ok, false);
  assert.match(dupRes.message, /PK 快鎖白名單/);

  // 3) Adding the active AUTO PK target to PK quick-lock whitelist immediately stops AUTO PK on them
  const addRes = ctx.__out.pkRandomWhitelistAdd('新加入友軍');
  assert.equal(addRes.ok, true);
  assert.equal(ctx.__out.autoPkIsWhitelisted('新加入友軍'), true);
  assert.equal(finishAutoCalls.length, 1);
  assert.match(finishAutoCalls[0].reason, /PK 快鎖白名單/);

  // 4) Removing from PK quick-lock whitelist immediately unprotects in AUTO PK as well
  assert.equal(ctx.__out.pkRandomWhitelistRemove('新加入友軍'), true);
  assert.equal(ctx.__out.autoPkIsWhitelisted('新加入友軍'), false);
});
