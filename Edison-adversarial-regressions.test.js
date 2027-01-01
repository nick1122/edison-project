'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const USER_SRC = fs.readFileSync(path.join(__dirname, 'Edison修改器-latest.user.js'), 'utf8');
const WEB_SRC = fs.readFileSync(path.join(__dirname, 'edison-local-sync', 'monitor-web.html'), 'utf8');
const HOLO3D_SRC = fs.readFileSync(path.join(__dirname, 'edison-local-sync', 'monitor-3d.html'), 'utf8');

function extractFn(src, sig) {
  const start = src.indexOf(sig);
  assert.notEqual(start, -1, `Missing signature: ${sig}`);
  let i = src.indexOf('{', start);
  assert.notEqual(i, -1, `Missing opening brace for ${sig}`);
  let depth = 0;
  let inStr = null;
  let esc = false;
  for (; i < src.length; i++) {
    const ch = src[i];
    if (inStr) {
      if (esc) { esc = false; continue; }
      if (ch === '\\') { esc = true; continue; }
      if (ch === inStr) inStr = null;
      continue;
    }
    if (ch === '"' || ch === "'" || ch === '`') { inStr = ch; continue; }
    if (ch === '{') depth++;
    else if (ch === '}') {
      depth--;
      if (depth === 0) return src.slice(start, i + 1);
    }
  }
  throw new Error(`Unclosed function for ${sig}`);
}

test('R5B-03: userscript clamp() never coerces null, blank string, or boolean into 0', () => {
  const clampCode = extractFn(USER_SRC, 'function clamp(v,min,max,fallback)');
  const sandbox = {};
  vm.runInNewContext(clampCode + '; this.clamp = clamp;', sandbox);
  const { clamp } = sandbox;
  assert.equal(clamp(null, 1, 10, 5), 5);
  assert.equal(clamp(undefined, 1, 10, 5), 5);
  assert.equal(clamp('', 1, 10, 5), 5);
  assert.equal(clamp('   ', 1, 10, 5), 5);
  assert.equal(clamp(false, 1, 10, 5), 5);
  assert.equal(clamp(true, 1, 10, 5), 5);
  assert.equal(clamp(NaN, 1, 10, 5), 5);
  assert.equal(clamp(0, 1, 10, 5), 1);
  assert.equal(clamp('7', 1, 10, 5), 7);
  assert.equal(clamp(99, 1, 10, 5), 10);
});

test('R8B-12: OffscreenCanvas.prototype.convertToBlob uses quietCanvas(this,w,h) and __edOrigGetImageData (no ReferenceError)', () => {
  const idx = USER_SRC.indexOf('OffscreenCanvas.prototype.convertToBlob=nativeToString(');
  assert.notEqual(idx, -1, 'Missing OffscreenCanvas.prototype.convertToBlob hook');
  const lineEnd = USER_SRC.indexOf('\n', idx);
  const line = USER_SRC.slice(idx, lineEnd > idx ? lineEnd : idx + 600);
  assert.ok(line.includes('if(quietCanvas(this,w,h))'), 'Must gate on quietCanvas(this,w,h), not inverted !quietCanvas');
  assert.ok(!line.includes('!quietCanvas(this,w,h)'), 'Inverted !quietCanvas must not exist');
  assert.ok(line.includes('__edOrigGetImageData'), 'Must reference declared __edOrigGetImageData');
  assert.ok(!/\borigGetImageData\b/.test(line), 'Must not reference undeclared origGetImageData');
});

test('R5B-02: bag auto-sell/delete protection includes 49900/40312/20284 and has no undeclared __edHomeStone', () => {
  assert.ok(!/\b__edHomeStone\b/.test(USER_SRC), 'Undeclared __edHomeStone must not exist');
  const baseIdx = USER_SRC.indexOf('__bagProtectedBase');
  assert.notEqual(baseIdx, -1, 'Missing __bagProtectedBase');
  const snippet = USER_SRC.slice(baseIdx, baseIdx + 400);
  assert.ok(snippet.includes('49900'), 'Must protect 49900 home teleport stone');
  assert.ok(snippet.includes('40312'), 'Must protect 40312');
  assert.ok(snippet.includes('20284'), 'Must protect 20284');
});

test('R4A-04: Royal Male baseGfx === 0 is preserved via nullish coalescing and explicit 0 base check', () => {
  assert.ok(USER_SRC.includes('const bg=Number(In.me?.baseGfx??In.me?.gfx);if(bg===0||bg===1)return 0;'), 'Must classify baseGfx === 0 as Royal');
  assert.ok(USER_SRC.includes('__pkMapleBaseSet=new Set([0,1,48,61,37,138,734,1186,2786,2796])'), 'Base gfx set must include Royal Male 0');
});

test('R5A-08 & R5A-09: portal guard checks real followChar stages and edIsPathfindingActive excludes assist-auto / wait-invite', () => {
  const pgIdx = USER_SRC.indexOf('__L1_isAutoPortalGuardActive=');
  assert.notEqual(pgIdx, -1);
  const pgSnippet = USER_SRC.slice(pgIdx, pgIdx + 700);
  assert.ok(pgSnippet.includes("'following'") && pgSnippet.includes("'chase'") && pgSnippet.includes("'assist-auto'"), 'Portal guard must check real followChar stages');

  const pfIdx = USER_SRC.indexOf('function edIsPathfindingActive');
  const pfPos = pfIdx >= 0 ? pfIdx : USER_SRC.indexOf('edIsPathfindingActive=');
  assert.notEqual(pfPos, -1);
  const pfSnippet = USER_SRC.slice(pfPos, pfPos + 500);
  assert.ok(pfSnippet.includes('assist-auto'), 'edIsPathfindingActive must exclude assist-auto');
  assert.ok(pfSnippet.includes('wait-invite'), 'edIsPathfindingActive must exclude wait-invite');
});

test('R8B-01 & R8B-02: privacy store uses cached fast reader and peer lease mode avoids GM_setValue broadcast storms', () => {
  assert.ok(USER_SRC.includes('function __cfpReadStoreFast()'), 'Must cache store reads via __cfpReadStoreFast');
  assert.ok(USER_SRC.includes('const st=__cfpReadStoreFast();'), 'getPrivacyIdentityScope must use __cfpReadStoreFast');
  assert.ok(USER_SRC.includes("mode==='peer'"), 'chromeFpSyncLease must support peer mode to throttle GM_setValue');
  assert.ok(USER_SRC.includes("chromeFpSyncLease('peer')"), 'BroadcastChannel handlers must use peer lease mode');
  assert.ok(USER_SRC.includes('__deepProfKey===ck'), 'parsedProfile() must memoize per state key');
});

test('R8B-06: 60 FPS overhead draw hooks avoid Canvas2D shadowBlur and cache pill text widths', () => {
  const pillIdx = USER_SRC.indexOf('const __pkMapleDrawPill=');
  assert.notEqual(pillIdx, -1);
  const drawBlock = USER_SRC.slice(pillIdx - 40, pillIdx + 2400);
  assert.ok(!drawBlock.includes('shadowBlur'), 'Overhead pill/attacker draws must not invoke Canvas2D shadowBlur');
  assert.ok(drawBlock.includes('__pkPillWCache'), 'Pill text widths must be cached');
});

test('R7A-01 & R7A-08: monitor-web parseEdisonBuildNum handles 7.2.x and parseDriftRadius enforces [0, 6..300] with blank fallback', () => {
  const fn1 = extractFn(WEB_SRC, 'function parseDriftRadius(');
  const fn2 = extractFn(WEB_SRC, 'function parseEdisonBuildNum(');
  const sandbox = {};
  vm.runInNewContext(`${fn1}\n${fn2}\nthis.parseDriftRadius=parseDriftRadius;this.parseEdisonBuildNum=parseEdisonBuildNum;`, sandbox);
  const { parseDriftRadius, parseEdisonBuildNum } = sandbox;

  assert.equal(parseDriftRadius('', 28), 28);
  assert.equal(parseDriftRadius('  ', 28), 28);
  assert.equal(parseDriftRadius(null, 28), 28);
  assert.equal(parseDriftRadius('0', 28), 0);
  assert.equal(parseDriftRadius(0, 28), 0);
  assert.equal(parseDriftRadius('3', 28), 6);
  assert.equal(parseDriftRadius('24', 28), 24);
  assert.equal(parseDriftRadius('999', 28), 300);

  assert.ok(parseEdisonBuildNum('7.2.85-gemini') > parseEdisonBuildNum('7.1.99'));
  assert.ok(parseEdisonBuildNum('7.1.0') > parseEdisonBuildNum('7.0.323'));
  assert.equal(parseEdisonBuildNum('7.0.323'), 323);
  assert.equal(parseEdisonBuildNum('invalid'), 0);
});

test('R7A-09 & R8B-08: monitor-3d caps map-change events and uses pre-instantiated Intl.Collator', () => {
  assert.ok(HOLO3D_SRC.includes('const ZH_COLLATOR_3D = new Intl.Collator'), 'monitor-3d must hoist Intl.Collator');
  assert.ok(HOLO3D_SRC.includes("st.events.unshift({ ts: now, text: '切圖 → ' + (c.mapName || ('地圖 ' + c.mapId)) });\n            if (st.events.length > 24) st.events.length = 24;"), 'monitor-3d must cap st.events on map change');
  assert.ok(HOLO3D_SRC.includes("'boot-deploying'") && HOLO3D_SRC.includes("'moving'"), 'monitor-3d classifyDynamic must recognize moving & boot-deploying');
});

test('R9-07: userscript blocks auto-overwrite of corrupt profile store and checks quota failures in localSyncApplySnapshot', () => {
  const pIdx = USER_SRC.indexOf('function persistProfileStore(');
  assert.notEqual(pIdx, -1);
  const pSnippet = USER_SRC.slice(pIdx, pIdx + 350);
  assert.ok(pSnippet.includes('disk.corrupted&&!opts.fromLocalSync&&!opts.forceOverwriteCorrupt'), 'persistProfileStore must refuse silent overwrite of corrupt disk profiles');

  assert.ok(USER_SRC.includes('if(!writeGmProfileSecretMap(nextGmProf)||!writeGmSecretMap(nextGmAcct))throw Object.assign'), 'localSyncApplySnapshot must abort rev advance on secret write quota failure');
  assert.ok(USER_SRC.includes('if(!localSyncWriteMeta(meta))throw Object.assign'), 'localSyncApplySnapshot must abort rev advance on meta write quota failure');
});
