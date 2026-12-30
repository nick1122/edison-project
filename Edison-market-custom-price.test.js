const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const SRC = fs.readFileSync(path.join(__dirname, 'Edison修改器-latest.user.js'), 'utf8');

function sliceBetween(startMarker, endMarker) {
  const s = SRC.indexOf(startMarker);
  assert.notEqual(s, -1, `missing start marker: ${startMarker}`);
  const e = SRC.indexOf(endMarker, s);
  assert.notEqual(e, -1, `missing end marker: ${endMarker}`);
  return SRC.slice(s, e);
}

function buildMarketEnv(opts = {}) {
  const listHelpers = sliceBetween(
    "const TOWN_LIST_FORMAT='edison-town-sell-list';",
    'function cleanProfileName(raw)'
  );
  const marketBlock = sliceBetween(
    'const MARKET_LOG_MAX=30;',
    'let autoConsecutiveErrors=0,autoErrorRestUntil=0;'
  );

  const calls = {
    browse: [],
    requestPrice: [],
    listItem: [],
    cancelListing: [],
    requestSummary: 0,
    saveSettings: 0,
  };
  let bagItems = Array.isArray(opts.items) ? opts.items.slice() : [];
  let gold = opts.gold ?? 500000;

  const __r0 = {
    L1_MOD: {
      autoMarketListOn: true,
      autoMarketTypes: [],
      autoMarketTypeNames: Object.create(null),
      autoMarketItemFloors: Object.create(null),
      autoMarketItemPrices: Object.create(null),
      autoMarketDelayMinSec: 2.2,
      autoMarketDelayMaxSec: 4.8,
      autoMarketPriceAdjPct: -10,
      autoMarketPriceMode: 'smart-low',
      autoMarketMinUnitPrice: 0,
      autoMarketPriorityMode: 'smart',
      autoMarketMaxPerRun: 10,
      autoMarketBulkMinQty: 1,
      autoMarketBulkScope: 'off',
      autoMarketSkipNoRef: true,
      autoMarketExcludeOwn: true,
      autoMarketIncludeEnch: false,
      autoMarketRelistSmartCheck: true,
      ...(opts.cfg || {}),
    },
    G: { inWorld: true, dead: false, reconnecting: false, autoOn: false },
    __L1_marketCtl: {
      ready: () => true,
      needCard: () => false,
      hasPriceApi: () => true,
      hasRelistApi: () => true,
      hasClaimApi: () => true,
      items: () => bagItems,
      gold: () => gold,
      requestSummary: () => { calls.requestSummary++; return true; },
      browse: (cat, sort, q, page) => { calls.browse.push({ cat, sort, q, page }); return true; },
      requestPrice: (objId) => { calls.requestPrice.push(objId); return true; },
      listItem: (objId, count, unitPrice) => { calls.listItem.push({ objId, count, unitPrice }); return true; },
      cancelListing: (id) => { calls.cancelListing.push(id); return true; },
    },
  };

  const ctx = {
    __r0,
    Math,
    Date,
    Number,
    String,
    Array,
    Object,
    Set,
    Map,
    Boolean,
    Error,
    RegExp,
    JSON,
    patchReady: true,
    pk: { enabled: false },
    myAutoOn: false,
    tripRun: null,
    clamp: (n, a, b, f) => (Number.isFinite(+n) ? Math.max(a, Math.min(b, +n)) : f),
    edHumanProfileInfo: () => ({ on: false }),
    edHumanEnsurePersona: () => ({ baseMult: 1, fatigue: 1 }),
    autoEscapeInFlight: () => false,
    uiEl: () => null,
    bgEcoUiActive: () => true,
    uiSectionActive: () => false,
    anomalyLogAdd: () => {},
    saveSettings: () => { calls.saveSettings++; },
    setMyAuto: () => {},
  };

  vm.createContext(ctx);
  vm.runInContext(
    listHelpers +
      '\n' +
      marketBlock +
      '\n' +
      'this.__api = { cleanMarketItemFloors, makeTownMarketList, mergeTownMarketList, marketItemFloorFor, marketItemCustomPriceFor, marketCalcCustomPriceQuote, marketQuoteForCount, marketApplyItemQuoteResult, marketTick, marketState, getRun: () => marketRun, setRun: (v) => { marketRun = v; } };',
    ctx
  );

  return {
    api: ctx.__api,
    __r0,
    calls,
    setItems(next) { bagItems = next; },
    setGold(g) { gold = g; },
  };
}

test('L1_MOD defaults and sanitizeSettingsObject include autoMarketItemPrices', () => {
  assert.match(SRC, /autoMarketItemFloors:\{\},autoMarketItemPrices:\{\},/);
  assert.match(
    SRC,
    /autoMarketItemFloors:cleanMarketItemFloors\(s\.autoMarketItemFloors\),autoMarketItemPrices:cleanMarketItemFloors\(s\.autoMarketItemPrices\),/
  );
  assert.match(SRC, /pBtn\.textContent=itemPrice>0\?'🏷':'定價'/);
});

test('makeTownMarketList and mergeTownMarketList export/import customUnitPrice cleanly', () => {
  const { api, __r0 } = buildMarketEnv();
  __r0.L1_MOD.autoMarketTypes = [40087, 40074];
  __r0.L1_MOD.autoMarketTypeNames = { 40087: '對武器施法的卷軸', 40074: '對盔甲施法的卷軸' };
  __r0.L1_MOD.autoMarketItemFloors = { 40087: 50000 };
  __r0.L1_MOD.autoMarketItemPrices = { 40087: 68000 };

  const exported = api.makeTownMarketList();
  assert.equal(exported.schemaVersion, 1);
  assert.deepEqual(JSON.parse(JSON.stringify(exported.items)), [
    { templateId: 40087, name: '對武器施法的卷軸', minUnitPrice: 50000, customUnitPrice: 68000 },
    { templateId: 40074, name: '對盔甲施法的卷軸' },
  ]);

  const target = buildMarketEnv();
  const res = target.api.mergeTownMarketList(exported);
  assert.equal(res.added, 2);
  assert.equal(target.__r0.L1_MOD.autoMarketItemFloors[40087], 50000);
  assert.equal(target.__r0.L1_MOD.autoMarketItemPrices[40087], 68000);
  assert.equal(target.__r0.L1_MOD.autoMarketItemPrices[40074], undefined);
});

test('marketCalcCustomPriceQuote honors exact custom price, maxPrice cap, and fee guard', () => {
  const { api, __r0 } = buildMarketEnv({
    cfg: {
      autoMarketMinUnitPrice: 999999,
      autoMarketPriceAdjPct: -15,
      autoMarketItemPrices: { 40087: 42000 },
    },
  });

  const item = { id: 101, tplId: 40087, name: '對武器施法的卷軸', count: 5 };
  assert.equal(api.marketItemCustomPriceFor(item, __r0.L1_MOD), 42000);

  const q = api.marketCalcCustomPriceQuote(42000, item, {
    maxPrice: 100000,
    listPct: 1,
    listMin: 100,
    listMax: 100000000,
    salePct: 5,
    checkFeeProfit: true,
  });
  assert.equal(q.ok, true);
  assert.equal(q.fromCustomPrice, true);
  assert.equal(q.unitPrice, 42000);
  assert.equal(q.adjPct, 0);
  // 42000 * 5 = 210000 > maxPrice 100000 => capped to count = 2
  assert.equal(q.count, 2);
  assert.equal(q.total, 84000);
  assert.equal(q.fee, 840);
  assert.equal(q.saleFee, 4200);
  assert.equal(q.netTotal, 84000 - 840 - 4200);

  // Fee unprofitable guard when listing min fee eats >= 40% of total
  const badQ = api.marketCalcCustomPriceQuote(50, { id: 102, tplId: 40087, count: 1 }, {
    maxPrice: 2000000000,
    listPct: 1,
    listMin: 100,
    listMax: 100000000,
    salePct: 0,
    checkFeeProfit: true,
  });
  assert.equal(badQ.ok, false);
  assert.equal(badQ.reason, 'fee-unprofitable');
});

test('pick-next skips browse and requestPrice completely for custom-priced items and lists at exact custom price', () => {
  const customItem = { id: 201, tplId: 40087, base: '對武器施法的卷軸', name: '對武器施法的卷軸', count: 3, bless: 1, ench: 0 };
  const normalItem = { id: 202, tplId: 40074, base: '對盔甲施法的卷軸', name: '對盔甲施法的卷軸', count: 2, bless: 1, ench: 0 };
  const env = buildMarketEnv({
    items: [customItem, normalItem],
    cfg: {
      autoMarketTypes: [40087, 40074],
      autoMarketItemPrices: { 40087: 55000 },
      autoMarketPriceAdjPct: -10,
      autoMarketMinUnitPrice: 900000, // custom price must not be blocked by global floor
    },
  });

  const now = 1_000_000;
  env.api.setRun({
    mode: 'list',
    stage: 'pick-next',
    stageAt: now,
    startedAt: now,
    nextAt: 0,
    previewOnly: false,
    queue: [customItem, normalItem],
    totalQueued: 2,
    attemptedIds: new Set(),
    curItem: null,
    curQuote: null,
    priceCache: new Map(),
    summary: { maxPrice: 2000000000, listPct: 1, listMin: 10, listMax: 100000000, salePct: 3, maxN: 20, active: 0 },
    activeSlots: 0,
    maxSlots: 20,
    maxPerRun: 10,
    listed: 0,
    previewed: 0,
    skipped: 0,
    failed: 0,
    totalValue: 0,
    paceDrift: 1,
  });

  // Step 1: pick-next picks customItem -> must skip browse & requestPrice and jump straight to think-pause
  env.api.marketTick(now);
  assert.equal(env.calls.browse.length, 0);
  assert.equal(env.calls.requestPrice.length, 0);
  const run = env.api.getRun();
  assert.equal(run.stage, 'think-pause');
  assert.equal(run.curQuote.fromCustomPrice, true);
  assert.equal(run.curQuote.unitPrice, 55000);
  assert.match(env.api.marketState.status, /自訂定價·免查價/);

  // Step 2: advance past think-pause -> must call listItem with exact custom price 55000 and count 3
  env.api.marketTick(run.nextAt + 10);
  assert.equal(env.calls.browse.length, 0);
  assert.equal(env.calls.listItem.length, 1);
  assert.deepEqual(env.calls.listItem[0], { objId: 201, count: 3, unitPrice: 55000 });
  assert.equal(run.stage, 'wait-list-ack');

  // Step 3: server ack -> logs custom price tag, then next pick-next picks normalItem and DOES call browse
  env.__r0.__L1_onMarketPacket({ result: { op: 3, code: 0 } });
  assert.match(env.api.marketState.logs[0].msg, /自訂定價·免查價/);
  assert.equal(run.stage, 'cooldown-next');

  env.api.marketTick(run.nextAt + 10);
  assert.equal(env.calls.browse.length, 1);
  assert.equal(env.calls.browse[0].q, '對盔甲施法的卷軸');
  assert.equal(run.stage, 'wait-browse');
});

test('preview mode skips browse for custom-priced item and logs custom price preview without listing', () => {
  const customItem = { id: 301, tplId: 40087, base: '對武器施法的卷軸', name: '對武器施法的卷軸', count: 2, bless: 1, ench: 0 };
  const env = buildMarketEnv({
    items: [customItem],
    cfg: {
      autoMarketTypes: [40087],
      autoMarketItemPrices: { 40087: 62000 },
    },
  });

  const now = 2_000_000;
  env.api.setRun({
    mode: 'list',
    stage: 'pick-next',
    stageAt: now,
    startedAt: now,
    nextAt: 0,
    previewOnly: true,
    queue: [customItem],
    totalQueued: 1,
    attemptedIds: new Set(),
    curItem: null,
    curQuote: null,
    priceCache: new Map(),
    summary: { maxPrice: 2000000000, listPct: 1, listMin: 10, listMax: 100000000, salePct: 0, maxN: 20, active: 0 },
    activeSlots: 0,
    maxSlots: 20,
    maxPerRun: 10,
    listed: 0,
    previewed: 0,
    skipped: 0,
    failed: 0,
    totalValue: 0,
    paceDrift: 1,
  });

  env.api.marketTick(now);
  const run = env.api.getRun();
  assert.equal(env.calls.browse.length, 0);
  assert.equal(run.stage, 'think-pause');

  env.api.marketTick(run.nextAt + 10);
  assert.equal(env.calls.browse.length, 0);
  assert.equal(env.calls.listItem.length, 0);
  assert.equal(run.previewed, 1);
  assert.match(env.api.marketState.logs[0].msg, /\[試算\].*自訂定價·免查價.*62,000/);
});

test('relist smart precheck skips browse for custom-priced shelf items (keeps match, queues mismatch)', () => {
  const env = buildMarketEnv({
    cfg: {
      autoMarketItemPrices: { 40087: 65000, 40074: 30000 },
    },
  });

  const now = 3_000_000;
  const shelfMatch = { id: 901, itemId: 40087, bless: 1, ench: 0, hasAttr: false, attr: '', count: 2, unit: 65000, base: '對武器施法的卷軸', full: '對武器施法的卷軸' };
  const shelfMismatch = { id: 902, itemId: 40074, bless: 1, ench: 0, hasAttr: false, attr: '', count: 1, unit: 35000, base: '對盔甲施法的卷軸', full: '對盔甲施法的卷軸' };
  const shelfNormal = { id: 903, itemId: 40088, bless: 1, ench: 0, hasAttr: false, attr: '', count: 1, unit: 12000, base: '變身卷軸', full: '變身卷軸' };

  env.api.setRun({
    mode: 'relist',
    stage: 'relist-precheck-delay',
    stageAt: now,
    startedAt: now,
    nextAt: now,
    previewOnly: false,
    precheckQueue: [shelfMatch, shelfMismatch, shelfNormal],
    curPrecheck: null,
    cancelQueue: [],
    totalToCancel: 0,
    keptCount: 0,
    savedFee: 0,
    priceCache: new Map(),
    summary: { maxPrice: 2000000000, listPct: 1, listMin: 10, listMax: 100000000, salePct: 0, claims: 0 },
    paceDrift: 1,
  });

  // 1) shelfMatch: matches custom price 65000 -> kept without browse
  env.api.marketTick(now);
  const run = env.api.getRun();
  assert.equal(env.calls.browse.length, 0);
  assert.equal(run.keptCount, 1);
  assert.equal(run.savedFee, 1300); // 1% of 65000*2
  assert.equal(run.cancelQueue.length, 0);
  assert.match(env.api.marketState.logs[0].msg, /自訂定價 65,000 已吻合，免查價/);

  // 2) shelfMismatch: unit 35000 != custom 30000 -> queued to cancelQueue without browse
  env.api.marketTick(run.nextAt + 10);
  assert.equal(env.calls.browse.length, 0);
  assert.equal(run.keptCount, 1);
  assert.equal(run.cancelQueue.length, 1);
  assert.equal(run.cancelQueue[0].id, 902);
  assert.match(env.api.marketState.logs[0].msg, /自訂定價重擺.*35,000 → 自訂 30,000，免查價/);

  // 3) shelfNormal: no custom price -> calls browse normally
  env.api.marketTick(run.nextAt + 10);
  assert.equal(env.calls.browse.length, 1);
  assert.equal(env.calls.browse[0].q, '變身卷軸');
  assert.equal(run.stage, 'wait-precheck-browse');
});
