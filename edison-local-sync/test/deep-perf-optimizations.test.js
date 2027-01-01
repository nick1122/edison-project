'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const { once } = require('node:events');
const { setTimeout: delay } = require('node:timers/promises');
const { startServer } = require('../server');
const { createMonitorLog } = require('../monitor-log');

const ROOT_DIR = path.resolve(__dirname, '..', '..');

async function startTempServer(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'edison-perf-opt-'));
  fs.writeFileSync(path.join(dir, 'chrome-shortcuts.json'), '{"accounts":[]}');
  fs.writeFileSync(path.join(dir, 'remote-nodes.json'), '{"nodes":[]}');
  const instance = startServer({ dataDir: dir, port: 0, quiet: true, disableExternalIpProbe: true });
  t.after(async () => {
    await new Promise(resolve => instance.shutdown(resolve));
    fs.rmSync(dir, { recursive: true, force: true });
  });
  await once(instance.server, 'listening');
  const url = 'http://127.0.0.1:' + instance.server.address().port;
  const token = instance.keys.token;
  const api = async (route, body) => {
    const resp = await fetch(url + route, {
      method: body === undefined ? 'GET' : 'POST',
      headers: { 'X-Edison-Token': token, 'Content-Type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body)
    });
    return resp.json();
  };
  return { url, token, api, dir };
}

async function waitUntil(fn, timeoutMs = 4000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const val = await fn();
    if (val) return val;
    await delay(25);
  }
  assert.fail('waitUntil timed out');
}

test('Delta v2 omits unchanged static collections & charSpots maps while keeping Delta v1 backwards compatible', async t => {
  const srv = await startTempServer(t);
  await srv.api('/api/monitor/report', {
    type: 'telemetry', server: 's2', tabId: 'tab-perf-1', charId: 101, charName: '測試騎士',
    hp: 900, maxHp: 1000, inWorld: true, controlCapable: true, reportSeq: 1,
    nativeAuto: { enabled: true, hpPct: 65 }
  });
  await srv.api('/api/monitor/locations', {
    action: 'save', name: '龍谷測試點', mapId: 4, x: 33440, y: 32800
  });

  const wsV1 = new WebSocket(srv.url.replace('http:', 'ws:') + '/api/monitor/ws?delta=1&tk=' + srv.token);
  const wsV2 = new WebSocket(srv.url.replace('http:', 'ws:') + '/api/monitor/ws?delta=2&tk=' + srv.token);
  const framesV1 = [], framesV2 = [];
  const rawSizesV2 = [];
  wsV1.addEventListener('message', e => framesV1.push(JSON.parse(e.data)));
  wsV2.addEventListener('message', e => {
    rawSizesV2.push(Buffer.byteLength(e.data, 'utf8'));
    framesV2.push(JSON.parse(e.data));
  });
  t.after(() => { try { wsV1.close(); } catch (_) {} try { wsV2.close(); } catch (_) {} });

  await waitUntil(() => framesV1.length >= 1 && framesV2.length >= 1);
  // Initial frames must be full baselines
  assert.equal(framesV2[0].delta, false);
  assert.ok(Array.isArray(framesV2[0].customLocations));
  assert.ok(framesV2[0].charSpots && !framesV2[0].charSpots._spotsOmitted);
  assert.ok(typeof framesV2[0].charSpots.spots === 'object');

  // Trigger a lightweight HP change
  await srv.api('/api/monitor/report', {
    type: 'telemetry', server: 's2', tabId: 'tab-perf-1', charId: 101, charName: '測試騎士',
    hp: 850, maxHp: 1000, inWorld: true, controlCapable: true, reportSeq: 2
  });
  await waitUntil(() => framesV1.some(f => f.delta && f.characters[0]?.hp === 850) &&
                        framesV2.some(f => f.delta && f.characters[0]?.hp === 850));

  const d1 = framesV1.findLast(f => f.delta && f.characters[0]?.hp === 850);
  const d2 = framesV2.findLast(f => f.delta && f.characters[0]?.hp === 850);
  // Delta v1 retains customLocations and charSpots.spots for older clients
  assert.ok(Array.isArray(d1.customLocations));
  assert.ok(!d1.charSpots?._spotsOmitted);
  // Delta v2 omits unchanged static collections and shrinks wire bytes
  assert.equal(d2.customLocations, undefined);
  assert.equal(d2.recentLocations, undefined);
  assert.equal(d2.groupAutoPresets, undefined);
  assert.equal(d2.huntBookmarks, undefined);
  assert.equal(d2.accountFilter, undefined);
  assert.equal(d2.charSpots._spotsOmitted, true);
  assert.equal(d2.charSpots.spots, undefined);
  assert.equal(d2.charSpots.plans, undefined);
  assert.ok(d2.charSpots.summary, 'live charSpots summary must remain in Delta v2');
  assert.ok(rawSizesV2.at(-1) < rawSizesV2[0], `expected delta v2 (${rawSizesV2.at(-1)}B) < full (${rawSizesV2[0]}B)`);

  // Mutating a custom location must immediately re-include customLocations in the next Delta v2 frame
  await srv.api('/api/monitor/locations', {
    action: 'save', name: '龍谷測試點2', mapId: 4, x: 33450, y: 32810
  });
  await waitUntil(() => framesV2.some(f => f.delta && Array.isArray(f.customLocations) && f.customLocations.length >= 2));
});

test('/api/rev exposes scriptSha1 and loaderSha1 for zero-upload peer script-sync skip', async t => {
  const srv = await startTempServer(t);
  const rev = await srv.api('/api/rev');
  assert.equal(rev.ok, true);
  assert.match(String(rev.scriptSha1 || ''), /^[0-9a-f]{40}$/i);
  assert.match(String(rev.loaderSha1 || ''), /^[0-9a-f]{40}$/i);
});

test('monitor-web.html rehydrateDeltaSnapshot carries forward Delta v2 fields and fails closed without baseline', () => {
  const html = fs.readFileSync(path.join(ROOT_DIR, 'edison-local-sync', 'monitor-web.html'), 'utf8');
  assert.ok(html.includes('&delta=2'), 'Web console WS must opt into delta=2');
  const start = html.indexOf('let prevCharHeavyByTab = new Map();');
  const end = html.indexOf('function applySnapshotCore(snap)');
  assert.ok(start > 0 && end > start);
  const snippet = html.slice(start, end) + '\nthis.rehydrateDeltaSnapshot = rehydrateDeltaSnapshot;';
  const sandbox = {
    Map,
    num: (v, d = 0) => (Number.isFinite(Number(v)) ? Number(v) : d)
  };
  vm.runInNewContext(snippet, sandbox);

  // Without baseline, a _spotsOmitted delta must fail closed
  const orphan = {
    delta: true,
    characters: [{ tabId: 't1', charKey: 's2:1', remoteNodeId: '' }],
    charSpots: { _spotsOmitted: true, summary: { totalOnline: 1 } }
  };
  assert.equal(sandbox.rehydrateDeltaSnapshot(orphan), false);

  // Full baseline establishes cache
  const full = {
    delta: false,
    characters: [{ tabId: 't1', charKey: 's2:1', remoteNodeId: '', bagInv: { items: [{ tid: 1 }] } }],
    bagCatalog: { charCount: 1, items: [] },
    petCatalog: { items: [] },
    huntTeleports: [{ id: 1 }],
    customLocations: [{ id: 'loc1', name: 'A' }],
    recentLocations: [{ id: 'rec1' }],
    groupAutoPresets: [{ name: 'P1' }],
    huntBookmarks: [{ name: 'B1' }],
    accountFilter: { enabled: false, keys: [] },
    charSpots: {
      summary: { totalOnline: 1 },
      spots: { 's2:1': { charKey: 's2:1' } },
      plans: [{ id: 'pl1' }],
      planSchedules: [{ id: 'sc1' }]
    }
  };
  assert.equal(sandbox.rehydrateDeltaSnapshot(full), true);

  // Delta v2 omits all static fields; rehydrate must restore them cleanly
  const delta = {
    delta: true,
    characters: [{ tabId: 't1', charKey: 's2:1', remoteNodeId: '', _omit: 1 }],
    charSpots: { _spotsOmitted: true, summary: { totalOnline: 1, huntingCount: 1 } }
  };
  assert.equal(sandbox.rehydrateDeltaSnapshot(delta), true);
  assert.deepEqual(delta.characters[0].bagInv, full.characters[0].bagInv);
  assert.deepEqual(delta.customLocations, full.customLocations);
  assert.deepEqual(delta.recentLocations, full.recentLocations);
  assert.deepEqual(delta.groupAutoPresets, full.groupAutoPresets);
  assert.deepEqual(delta.huntBookmarks, full.huntBookmarks);
  assert.deepEqual(delta.accountFilter, full.accountFilter);
  assert.deepEqual(delta.charSpots.spots, full.charSpots.spots);
  assert.deepEqual(delta.charSpots.plans, full.charSpots.plans);
  assert.deepEqual(delta.charSpots.planSchedules, full.charSpots.planSchedules);
  assert.equal(delta.charSpots.summary.huntingCount, 1);
});

test('monitor-log incremental level/category counters and route caching stay exact', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'edison-mlog-perf-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const log = createMonitorLog(dir, { capacity: 5 });
  t.after(() => log.flush());

  for (let i = 0; i < 8; i++) {
    log.add(
      i % 2 === 0 ? 'info' : 'warn',
      i % 3 === 0 ? 'spot' : 'control',
      'perf-' + i,
      'msg ' + i
    );
  }
  const q = log.query(new URLSearchParams('limit=3'));
  assert.equal(q.total, 5, 'ring buffer capped at capacity=5');
  assert.equal(q.events.length, 3);
  assert.equal((q.counts.info || 0) + (q.counts.warn || 0), 5);
  assert.equal(q.hasMore, true);

  // Repeated identical route ticks should be deduplicated by fast cache
  const routeRec = {
    tabId: 't1', charKey: 's2:1', charName: 'A',
    groupHuntCmdId: 'cmd1', groupHuntStage: 'moving', groupHuntOutcome: '',
    groupHuntTarget: '龍谷', groupHuntStatus: '走路中', groupHuntUpdatedAt: 1000, mapId: 4
  };
  const beforeLen = log.query(new URLSearchParams('limit=20')).events.length;
  log.recordRoute(routeRec);
  const afterFirst = log.query(new URLSearchParams('limit=20')).events.length;
  log.recordRoute({ ...routeRec });
  const afterDup = log.query(new URLSearchParams('limit=20')).events.length;
  assert.equal(afterDup, afterFirst, 'identical route snapshot must not append duplicate event');
  assert.ok(afterFirst >= beforeLen);
});

test('userscript and local loader performance hardening invariants hold', () => {
  const loaderSrc = fs.readFileSync(path.join(ROOT_DIR, 'Edison修改器-本機自動載入殼.user.js'), 'utf8');
  const userSrc = fs.readFileSync(path.join(ROOT_DIR, 'Edison修改器-latest.user.js'), 'utf8');

  // Loader releases 10.8MB cachedCode after warm boot & staggers before reading GM cache
  assert.ok(loaderSrc.includes("cachedCode = '';"), 'loader must release warm-boot cachedCode string');
  const listenerIdx = loaderSrc.indexOf('GM_addValueChangeListener(META_KEY');
  const staggerIdx = loaderSrc.indexOf('await sleep(staggerMs)', listenerIdx);
  const readCacheIdx = loaderSrc.indexOf('tryReadVerifiedGmCache(newSha)', listenerIdx);
  assert.ok(listenerIdx > 0 && staggerIdx > listenerIdx && readCacheIdx > staggerIdx,
    'cross-tab GM update must stagger BEFORE reading 5.4MB GM cache');

  // Userscript optimizations present
  assert.ok(userSrc.includes("'peer-hb'"), 'chromeFpSyncLease must heartbeat via BroadcastChannel');
  assert.ok(userSrc.includes("(!o.isPc&&o.type!=='pc')"), 'spotTelemetry must check o.isPc');
  assert.ok(userSrc.includes('webglcontextlost'), 'WebGL context loss monitoring must be installed');
  assert.ok(userSrc.includes('const stepBytes=stride*4') && userSrc.includes('idx+=stepBytes'), 'perturbPixels must step directly by stride*4');
});
