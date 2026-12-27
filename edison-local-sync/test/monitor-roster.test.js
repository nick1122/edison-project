'use strict';

// No HTTP server, game session or saved browser profile. The browser test runs
// when Playwright and its Chromium are installed locally.
const test = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync, existsSync } = require('node:fs');
const { join } = require('node:path');
const { compileFunction, Script } = require('node:vm');
const html = readFileSync(join(__dirname, '..', 'monitor-web.html'), 'utf8');
const section = (first, last) => {
  const start = html.indexOf(first), end = html.indexOf(last, start);
  assert.ok(start >= 0 && end > start, first);
  return html.slice(start, end);
};
const keys = new Set(['t2']);
const abnormal = new Set(['t7']);
const { sortRoster, setRosterSort } = compileFunction([
  section('const charSelKey =', 'function filterVisibleChars'),
  section('const isCharDead =', 'let maSearchQuery'),
  section('const cleanCharName =', 'const isCharPath'),
  section('function spotRunState(', 'function isSpotIssue('),
  section('const rosterCollator =', 'function getFilteredChars('),
  'return {sortRoster, setRosterSort};'
].join('\n'), ['selectedKeys', 'lastOpStatus', 'num'])(keys, {abnKeys: abnormal}, Number);
const actor = (id, more = {}) => ({tabId:'t'+id, charName:'角色'+id, ...more});
const ids = (rows, key, dir = 'asc') => sortRoster(rows, key, dir).map(c => c.tabId);
const spot = (stage, data={}) => ({assigned:true, enabled:true, stage, ...data});

test('monitor inline script parses and all roster sort fields are distinct', () => {
  new Script(section('<script>', '</script>').slice('<script>'.length));
  const fields = [...section('id="sort-sel"', '</select>').matchAll(/option value="([^"]+)"/g)].map(m=>m[1]);
  assert.equal(new Set(fields).size, 18);
  assert.equal(fields.length, 18);
  assert.equal(typeof setRosterSort, 'function');
});

test('in either direction missing data trails known zero, numeric strings and losses', () => {
  for (const [mode, field] of Object.entries({hp:'hpPct', mp:'mpPct', weightPct:'weightPct', gold:'gold',
    gold10m:'gold10m', goldNet10m:'goldNet10m', exp10m:'exp10m', level:'level'})) {
    const rows = [actor(1,{[field]:null}), actor(2,{[field]:'  '}), actor(3,{[field]:'20'}),
      actor(4,{[field]:0}), actor(5,{[field]:NaN})];
    assert.deepEqual(ids(rows, mode), ['t4','t3','t1','t2','t5'], mode);
    assert.deepEqual(ids(rows, mode, 'desc'), ['t3','t4','t1','t2','t5'], mode);
  }
  assert.deepEqual(ids([actor(1), actor(2,{goldNet10m:-12}), actor(3,{goldNet10m:0})], 'goldNet10m'), ['t2','t3','t1']);
  assert.deepEqual(ids([actor(1,{updatedAt:0}), actor(2,{updatedAt:5}), actor(3,{updatedAt:6})], 'updatedAt','desc'), ['t3','t2','t1']);
});

test('natural names, map and spot labels, deterministic ties and selection leave source order untouched', () => {
  const rows = [actor(10,{charName:'[☁2] 角色10',mapName:'地圖10',charSpot:spot('moving',{spotName:'洞穴10'})}),
    actor(2,{mapName:'地圖2',charSpot:spot('moving',{spotLabel:'洞穴2'})}), actor(1,{charName:''})];
  for (const field of ['name','map','spotName','gold','selected']) {
    assert.deepEqual(ids(rows, field, field === 'selected' ? 'desc' : 'asc'), ['t2','t10','t1']);
  }
  assert.deepEqual(rows.map(c => c.tabId), ['t10','t2','t1']);
  const same = [actor(3,{charName:'A',mpPct:1}),actor(1,{charName:'A',mpPct:1})];
  assert.deepEqual(ids(same,'mp'),ids(same.slice().reverse(),'mp','desc'));
  assert.deepEqual(ids([actor(1,{mapId:11}),actor(2,{mapId:3})],'map'),['t2','t1']);
});

test('alert priority and training status match the desktop categories', () => {
  const rows = [actor(8), actor(7), actor(6,{devDupWarn:true}), actor(5,{weightWarn:'over'}),
    actor(4,{charSpot:spot('recovering')}), actor(3,{hpPct:28}), actor(2,{stale:true}), actor(1,{dead:true})];
  assert.deepEqual(ids(rows, 'alert','desc'), ['t1','t2','t3','t4','t5','t6','t7','t8']);
  const stages = ['recovering','moving','waiting-return','hunting','paused','stopped'];
  const chars = stages.map((stage,i)=>actor(i,{charSpot:spot(stage)})).reverse().concat(actor(9));
  assert.deepEqual(ids(chars,'spot'), ['t0','t1','t2','t3','t4','t5','t9']);
  assert.deepEqual(ids(chars,'spot','desc'), ['t5','t4','t3','t2','t1','t0','t9']);
  const distances = [actor(1), actor(2,{charSpot:spot('hunting',{distance:0})}),
    actor(3,{charSpot:spot('moving',{dist:21})}), actor(4,{charSpot:spot('offline',{distance:null})})];
  assert.deepEqual(ids(distances,'distance'),['t2','t3','t1','t4']);
  assert.deepEqual(ids(distances,'distance','desc'),['t3','t2','t1','t4']);
});

test('server, channel, role and remote hosting use natural grouping', () => {
  const rows = [actor(1,{server:'s10',squadChannel:1}),actor(2,{server:'s2',squadChannel:12}),
    actor(3,{server:'s2',squadChannel:4,squadRole:'member'}),actor(4,{server:'s2',squadChannel:4,squadRole:'leader'})];
  assert.deepEqual(ids(rows,'default'),['t4','t3','t2','t1']);
  assert.deepEqual(ids([actor(1,{remoteNodeId:'a10'}),actor(2,{remoteNodeId:'a2'}),actor(3)],'host'),['t3','t2','t1']);
});

// Compile the real scope functions against isolated snapshots. No control API
// or browser is required to exercise disconnects and account filter changes.
function rosterScopes(selected, group = 'all', scope = 'char:alpha') {
  const controls = new Map();
  const node = () => ({
    dataset: {}, children: [], value: '',
    appendChild(child) { this.children.push(child); },
    replaceChildren(fragment) { this.children = fragment?.children || []; }
  });
  const $ = id => {
    if (!controls.has(id)) controls.set(id, node());
    return controls.get(id);
  };
  const document = {activeElement:null, createElement:node, createDocumentFragment:node};
  return compileFunction([
    section('const charSelKey =', 'function filterVisibleChars'),
    section('function isOnlineTab(', 'function updateSelectionUi('),
    section('function resolveActionTargets(', 'function populateLocationPresetSelect('),
    section('function charGroupKey(', 'let hostFilterVal'),
    section('function updateGroupSelect()', 'function updateFilterPillCounts()'),
    section('function getNaTargetChars()', 'function renderNaTargetSummary()'),
    section('function getBagScopeChars()', 'function collectBagCatalogForScope()'),
    section('function getLootTargetChars()', 'function buildLootRows('),
    section('function syncLootScopeOptions()', 'let lootPreSig'),
    `let allChars = [], onlySelectedMode = false, accountFilter = {}, lootLastScopeSig = '';
     let bagScopeVal = scope, lootScope = scope;
     const showToast = () => {}, cleanCharName = v => v, num = Number;
     return chars => {
       allChars = chars;
       updateGroupSelect();
       syncBagScopeSelect();
       syncLootScopeOptions();
       return {bulk: resolveActionTargets(), native: getNaTargetChars(),
         bag: getBagScopeChars(), loot: getLootTargetChars(),
         scope: [$('bag-scope').value, $('loot-scope-sel').value, $('grp-sel').value]};
     };`
  ].join('\n'), ['selectedKeys','selectedGroup','scope','$','document'])(new Set(selected), group, scope, $, document);
}

test('selected or hidden accounts cannot widen bulk and native AUTO actions after a disconnect', () => {
  const inspect = rosterScopes(['alpha']);
  const a = actor(1,{charKey:'alpha',online:true,inWorld:true});
  const b = actor(2,{charKey:'beta',online:true,inWorld:true});
  for (const lost of [[],[{...a,online:false}],[{...a,stale:true}],[{...a,reconnecting:true}],[{...a,tabId:''}]]) {
    const state = inspect([...lost,b]);
    assert.equal(state.bulk.ok,false);
    assert.deepEqual(state.bulk.targets,[]);
    assert.deepEqual(state.native,[]);
  }
  assert.deepEqual(inspect([a,b]).bulk.targets,['t1']);
  assert.deepEqual(rosterScopes(['alpha','beta'])([b]).bulk.targets,['t2']);
  assert.equal(rosterScopes([])([]).bulk.ok,false);
});

test('a channel disappearing keeps its original scope and blocks empty dispatch', () => {
  const a = actor(1,{online:true,squadRole:'member',squadChannel:1,server:'s2'});
  const b = actor(2,{online:true,squadRole:'member',squadChannel:2,server:'s2'});
  const inspect = rosterScopes([],'local:s2:1');
  assert.deepEqual(inspect([a,b]).bulk.targets,['t1']);
  const missing = inspect([b]);
  assert.equal(missing.scope[2],'local:s2:1');
  assert.equal(missing.bulk.ok,false);
  assert.deepEqual(inspect([a,b]).bulk.targets,['t1']);
});

test('bag rules and loot reset keep role identity through offline, tab reuse and reconnect', () => {
  const inspect = rosterScopes([]);
  const a = actor(1,{charKey:'alpha',online:true,inWorld:true});
  const b = actor(2,{charKey:'beta',online:true,inWorld:true});
  assert.deepEqual(inspect([a,b]).bag,[a]);
  const gone = inspect([{...b,tabId:a.tabId}]);
  assert.deepEqual(gone.scope,['char:alpha','char:alpha','all']);
  assert.deepEqual(gone.bag,[]);
  assert.deepEqual(gone.loot,[]);
  assert.deepEqual(inspect([{...a,stale:true},b]).bag,[]);
  const restored = {...a,tabId:'reconnected'};
  const ready = inspect([b,restored]);
  assert.deepEqual(ready.bag,[restored]);
  assert.deepEqual(ready.loot,[restored]);
});

let chromium;
try { chromium = require('playwright').chromium; } catch (e) { if (e.code !== 'MODULE_NOT_FOUND') throw e; }
test('offline roster UI preserves KPI behavior, checked rows, scroll, persistence and layout', {
  skip: (!chromium || !existsSync(process.env.ROSTER_CHROMIUM || chromium.executablePath())) && 'Playwright Chromium unavailable',
  timeout: Number(process.env.ROSTER_UI_TIMEOUT_MS) || 45000
}, async () => {
  const browser = await chromium.launch({headless:true, executablePath:process.env.ROSTER_CHROMIUM || chromium.executablePath()});
  try {
    const page = await browser.newPage({viewport:{width:1450,height:950},serviceWorkers:'block'});
    const errors = [];
    page.on('pageerror', e => errors.push(e.message));
    const mock = html.replace('__EDISON_MONITOR_TOKEN__','"offline"')
      .replace(/  connectWs\(\);\r?\n  pullHttpSnapshot\(\);/, '  window.rosterSnapshot=applySnapshotCore; return;');
    assert.ok(mock.includes('window.rosterSnapshot='));
    await page.route('**/*',route => route.request().url() === 'https://roster.test/'
      ? route.fulfill({status:200,contentType:'text/html; charset=utf-8',body:mock}) : route.abort());
    const rows = Array.from({length:18},(_,i)=>actor(i+1, {
      online:true, inWorld:true, updatedAt:Date.now()-1000*i, server:'s2', squadRole:i?'member':'leader',
      className:'騎士', level:72, weightPct:i+20, gold:20000+i*500, gold10m:1350, goldNet10m:1200-350*i,
      hpPct:95, mpPct:i*4, mapName:'地下城 '+(i+1)+' 樓', x:32727, y:32877, gameAutoOn:i%2===0,
      stateSummary:i%2?'移動中':'守點掛機', squadBlocker:'✅ 就緒',
      charSpot:spot(i%2?'moving':'hunting',{spotName:'地下城獵場'+(i+1),stageLabel:i%2?'步行尋路中':'守點掛機',distance:i%2?13:0})
    }));
    rows[4].charName = '角色名稱示範'.repeat(9);
    rows[4].charSpot.diagnosis = '路徑重算'.repeat(12);
    const hydrate = () => page.evaluate(characters => window.rosterSnapshot({now:Date.now(),characters,
      charSpots:{config:{guardEnabled:true},summary:{},spots:{},plans:[]}}),rows);
    const order = () => page.locator('#chars .ccard').evaluateAll(els=>els.map(el=>el.dataset.tid));
    const click = selector => page.locator(selector).first().evaluate(el => el.click());
    const sort = value => page.selectOption('#sort-sel',value);
    await page.goto('https://roster.test/');
    assert.deepEqual(errors,[]);
    await hydrate();
    await click('[data-view="list"]');
    await sort('name');
    assert.equal((await order())[1],'t2');
    await click('[data-tid="t2"] .ccard-chk');
    await sort('selected');
    assert.equal((await order())[0],'t2');
    await click('[data-tid="t2"] .roster-more');
    assert.ok(await page.isVisible('[data-tid="t2"] .extra-action'));
    await click('[data-kpi="goldNet10m"]');
    assert.equal((await order())[0],'t1');
    await click('[data-kpi="goldNet10m"]');
    assert.equal((await order())[0],'t18');
    await click('[data-kpi="goldNet10m"]');
    assert.equal(await page.inputValue('#sort-sel'),'default');
    await click('[data-kpi="auto"]');
    assert.equal((await order()).length,9);
    await click('[data-kpi="auto"]');
    await sort('mp');
    await click('#sort-direction');
    assert.equal((await order())[0],'t18');
    const scroll = await page.evaluate(() => {
      window.scrollBy(0, document.querySelector('#chars').getBoundingClientRect().top+380);
      return window.scrollY;
    });
    rows[0].mpPct = 99;
    await hydrate();
    assert.equal((await order())[0],'t1');
    assert.equal(await page.evaluate(()=>window.scrollY),scroll);
    await page.reload();
    await hydrate();
    assert.equal(await page.inputValue('#sort-sel'),'mp');
    assert.equal((await order())[0],'t1');
    assert.ok(await page.isChecked('[data-tid="t2"] .ccard-chk'));
    for (const [width,side] of [[1450,'both'], [1450,'hide'], [750,'both'], [360,'both']]) {
      await page.setViewportSize({width,height:950});
      await click('[data-side="'+side+'"]');
      const dock = await page.locator('#floating-sel-dock').boundingBox();
      assert.ok(dock && dock.height < 65 && dock.width <= width, 'batch controls fit a single line');
      for(const view of ['list','compact','card']) {
        await click('[data-view="'+view+'"]');
        const issues = await page.locator('.roster-panel').evaluate(el => {
          const r = el.getBoundingClientRect();
          const bad = [...el.querySelectorAll('.ccard, .panel-hd, .ccard button, .roster-sort, .cspot-strip, .bars')].filter(item=>{
            const rect = item.getBoundingClientRect();
            return rect.width && (rect.left < r.left-1 || rect.right > r.right+1 || item.scrollWidth > item.clientWidth+1);
          });
          return [r.right <= innerWidth+1,...bad.map(it=>it.className).slice(0,5)];
        });
        assert.deepEqual(issues,[true],width+' '+side+' '+view);
        if (process.env.ROSTER_CAPTURE && view === 'list' && (width===360 || width===1450 && side==='both')) {
          await page.locator('.roster-panel').evaluate(el=>{
            const top = document.querySelector('.top');
            scrollBy(0,el.getBoundingClientRect().top-(getComputedStyle(top).position === 'sticky' ? top.offsetHeight + 15 : 10));
          });
          const r = await page.locator('.roster-panel').boundingBox();
          await page.screenshot({path:join(process.env.ROSTER_CAPTURE,'roster-'+width+'.png'),clip:{...r,height:Math.min(820,860-r.y)}});
        }
      }
    }
    assert.deepEqual(errors,[]);
  } finally { await browser.close(); }
});
