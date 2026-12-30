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

test('autoEat defaults to always and migrates legacy saved profiles (autoEatScopeVer < 2) to always', () => {
  assert.match(SRC, /autoEatOn:false,autoEatPct:80,autoEatScope:'always',autoEatScopeVer:2/);
  const expr = sliceBetween(SRC, 'autoEatScope:(Number(s.autoEatScopeVer)', ',autoEatTplId:');
  const sanitizeScope = new Function('s', `return ({${expr}});`);

  assert.deepEqual(sanitizeScope({ autoEatScope: 'both' }), { autoEatScope: 'always', autoEatScopeVer: 2 });
  assert.deepEqual(sanitizeScope({ autoEatScope: 'edison' }), { autoEatScope: 'always', autoEatScopeVer: 2 });
  assert.deepEqual(sanitizeScope({ autoEatScope: 'both', autoEatScopeVer: 1 }), { autoEatScope: 'always', autoEatScopeVer: 2 });
  assert.deepEqual(sanitizeScope({}), { autoEatScope: 'always', autoEatScopeVer: 2 });

  assert.deepEqual(sanitizeScope({ autoEatScope: 'both', autoEatScopeVer: 2 }), { autoEatScope: 'both', autoEatScopeVer: 2 });
  assert.deepEqual(sanitizeScope({ autoEatScope: 'edison', autoEatScopeVer: 2 }), { autoEatScope: 'edison', autoEatScopeVer: 2 });
  assert.deepEqual(sanitizeScope({ autoEatScope: 'always', autoEatScopeVer: 2 }), { autoEatScope: 'always', autoEatScopeVer: 2 });
});

test('autoEatTick eats when AUTO is OFF (both myAutoOn=false and G.autoOn=false)', () => {
  const code = sliceBetween(SRC, 'const autoEatState=', 'const autoSummonState=');
  const eatCalls = [];
  const ctx = {
    Date,
    Math,
    Number,
    String,
    clamp: (v, lo, hi, fb) => {
      const n = Number(v);
      return Number.isFinite(n) ? Math.max(lo, Math.min(hi, n)) : fb;
    },
    edHumanThreshold: (_k, base) => base,
    myAutoOn: false,
    __r0: {
      G: { inWorld: true, autoOn: false },
      L1_MOD: { autoEatOn: true, autoEatPct: 80, autoEatScope: 'always', autoEatTplId: 0, autoEatName: '' },
      __L1_autoEatCtl: {
        info: () => ({ inWorld: true, dead: false, reconnecting: false, stunned: false, foodKnown: true, food: 120, foodPct: 53, totalCount: 10 }),
        eat: (tplId, name) => {
          eatCalls.push({ tplId, name });
          return { ok: true, name: '肉', remainCount: 9, foodBefore: 120, foodPctBefore: 53 };
        },
      },
      __L1_autoEatUiRefresh() {},
    },
  };
  ctx.globalThis = ctx;
  vm.runInNewContext(code + '\nglobalThis.__out = { autoEatState, autoEatScopeActive, autoEatTick };', ctx);

  assert.equal(ctx.__out.autoEatScopeActive(ctx.__r0.G), true);
  assert.equal(ctx.__out.autoEatTick(Date.now(), false), true);
  assert.equal(eatCalls.length, 1);

  delete ctx.__r0.L1_MOD.autoEatScope;
  assert.equal(ctx.__out.autoEatScopeActive(ctx.__r0.G), true);

  ctx.__r0.L1_MOD.autoEatScope = 'both';
  assert.equal(ctx.__out.autoEatScopeActive(ctx.__r0.G), false);
});

test('autoEatTick at 99% threshold eats at 98% food without being capped to 98% and runs in background fallback', () => {
  const code = sliceBetween(SRC, 'const autoEatState=', 'const autoSummonState=');
  const eatCalls = [];
  const ctx = {
    Date,
    Math,
    Number,
    String,
    clamp: (v, lo, hi, fb) => {
      const n = Number(v);
      return Number.isFinite(n) ? Math.max(lo, Math.min(hi, n)) : fb;
    },
    edHumanThreshold: (_k, base, _span, lo, hi) => Math.max(lo, Math.min(hi, base - 2)),
    myAutoOn: false,
    __r0: {
      G: { inWorld: true, autoOn: false },
      L1_MOD: { autoEatOn: true, autoEatPct: 99, autoEatScope: 'always', autoEatTplId: 0, autoEatName: '' },
      __L1_autoEatCtl: {
        info: () => ({ inWorld: true, dead: false, reconnecting: false, stunned: false, foodKnown: true, food: 221, foodPct: 98, totalCount: 10 }),
        eat: (tplId, name) => {
          eatCalls.push({ tplId, name });
          return { ok: true, name: '肉', remainCount: 9, foodBefore: 221, foodPctBefore: 98 };
        },
      },
      __L1_autoEatUiRefresh() {},
    },
  };
  ctx.globalThis = ctx;
  vm.runInNewContext(code + '\nglobalThis.__out = { autoEatTick };', ctx);

  // At 99% threshold, 98% food MUST trigger eating even when AUTO is OFF and human drift would subtract 2%
  assert.equal(ctx.__out.autoEatTick(Date.now(), false), true);
  assert.equal(eatCalls.length, 1);

  // Background 2s fallback interval also ticks autoEatTick when document.hidden
  assert.match(SRC, /if\(!document\.hidden\)return;const tNow=Date\.now\(\);if\(__r0\.L1_MOD\?\.autoEatOn&&tNow-bgDispatch\.eatAt>=1000\)\{bgDispatch\.eatAt=tNow;try\{autoEatTick\(tNow,false\);\}catch\(e\)\{edCatch\('自動吃肉',e\);\}\}/);
});

test('__eatInspect excludes 幼龍翅膀 and non-food monster drops while keeping real meats and foods', () => {
  const eatCode = sliceBetween(SRC, 'const __eatExcludeTids=', 'const __eatList=');
  const ctx = {
    Set,
    String,
    Number,
    S: new Set(),
    L: 40308,
    __scrollWeaponTypes: new Set(['sword', 'dagger', 'bow']),
    __scrollMeta: (raw, p) => ({
      tid: p.tid || 0,
      keyId: p.tid || 0,
      ut: p.ut || 0,
      cnt: p.count || 1,
      dispNm: p.name,
      fullNm: p.name,
      combinedNm: p.name,
    }),
    __inspectScroll: () => ({ ok: false }),
  };
  ctx.globalThis = ctx;
  vm.runInNewContext(eatCode + '\nglobalThis.__eatInspect = __eatInspect;', ctx);

  const inspect = (name, opts = {}) =>
    ctx.__eatInspect(
      { id: opts.id || 1 },
      {
        id: opts.id || 1,
        name,
        tid: opts.tid || 0,
        ut: opts.ut ?? 0,
        count: 5,
        equipped: false,
        cat: opts.cat || '道具',
        tpl: { type: opts.type || 'etc' },
      }
    );

  // Must NEVER eat 幼龍翅膀 or other monster drops/materials/eggs/scrolls (even if server tags food/ut=21!)
  assert.equal(inspect('幼龍翅膀', { tid: 40072, type: 'food', ut: 21 }).ok, false);
  assert.equal(inspect('幼龍翅膀', { tid: 40520, ut: 21 }).ok, false);
  assert.equal(inspect('黑暗安特的水果', { tid: 40507, type: 'food', ut: 21 }).ok, false);
  assert.equal(inspect('安特的水果', { tid: 40506, type: 'food', ut: 21 }).ok, false);
  assert.equal(inspect('飛龍翅膀', { type: 'food' }).ok, false);
  assert.equal(inspect('漂浮之眼魔眼', { type: 'food' }).ok, false);
  assert.equal(inspect('精靈玉', { type: 'food' }).ok, false);
  assert.equal(inspect('龍鱗', { type: 'food' }).ok, false);
  assert.equal(inspect('彩蛋', { type: 'food' }).ok, false);
  assert.equal(inspect('對盔甲施法的卷軸', { tid: 40074 }).ok, false);

  // Must still accept real meats (prio 1), other foods (prio 2), and floating eye meat (prio 3)
  const rMeat = inspect('肉', { tid: 40056, type: 'food', ut: 21 });
  assert.equal(rMeat.ok, true);
  assert.equal(rMeat.prio, 1);

  const rRoast = inspect('烤肉', { type: 'food', ut: 21 });
  assert.equal(rRoast.ok, true);
  assert.equal(rRoast.prio, 1);

  const rApple = inspect('蘋果', { tid: 40060, type: 'food', ut: 21 });
  assert.equal(rApple.ok, true);
  assert.equal(rApple.prio, 2);

  const rEgg = inspect('雞蛋', { tid: 40063, type: 'food', ut: 21 });
  assert.equal(rEgg.ok, true);
  assert.equal(rEgg.prio, 2);

  const rEye = inspect('漂浮之眼肉', { tid: 40057, type: 'food', ut: 21 });
  assert.equal(rEye.ok, true);
  assert.equal(rEye.prio, 3);
});
