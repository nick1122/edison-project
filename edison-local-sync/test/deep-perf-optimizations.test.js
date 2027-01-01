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
  assert.ok(userSrc.includes("loader!=='local'") && userSrc.includes('if(!txt&&hasFetch){txt=await fetchGet(u);}'),
    'monitorProbeOutboundIp must fall back to native fetch under local loader where scopedXhr blocks non-local URLs');
});

test('Zero-handshake bridge WS control fast-path skips HTTP POST and fails closed on mid-RPC socket drop', async t => {
  // 1) Real upstream + real hub: control goes over warm bridge WS with zero HTTP /api/monitor/control requests
  let remoteHttpCtrlHits = 0;
  const upDir = fs.mkdtempSync(path.join(os.tmpdir(), 'edison-wsctrl-up-'));
  const hubDir = fs.mkdtempSync(path.join(os.tmpdir(), 'edison-wsctrl-hub-'));
  fs.writeFileSync(path.join(upDir, 'chrome-shortcuts.json'), '{"accounts":[{"account":"remoteAcct1"}]}');
  fs.writeFileSync(path.join(upDir, 'remote-nodes.json'), '{"nodes":[]}');
  const upInst = startServer({ dataDir: upDir, port: 0, quiet: true, disableExternalIpProbe: true });
  t.after(async () => {
    await new Promise(resolve => upInst.shutdown(resolve));
    fs.rmSync(upDir, { recursive: true, force: true });
  });
  await once(upInst.server, 'listening');
  upInst.server.on('request', (req) => {
    if (String(req.url || '').startsWith('/api/monitor/control')) remoteHttpCtrlHits++;
  });
  const upUrl = 'http://127.0.0.1:' + upInst.server.address().port;
  const upTk = upInst.keys.token;
  await fetch(upUrl + '/api/monitor/report', {
    method: 'POST',
    headers: { 'X-Edison-Token': upTk, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      type: 'telemetry', server: 's2', tabId: 'tab-r1', charId: 501, charName: '快徑騎士',
      hp: 950, maxHp: 1000, inWorld: true, controlCapable: true, reportSeq: 1, sessionStartedAt: Date.now() - 5000
    })
  });

  fs.writeFileSync(path.join(hubDir, 'chrome-shortcuts.json'), '{"accounts":[]}');
  fs.writeFileSync(path.join(hubDir, 'remote-nodes.json'), JSON.stringify({
    nodes: [{ id: 'up1', label: '測試遠端', url: upUrl, token: upTk, enabled: true }]
  }));
  const hubInst = startServer({ dataDir: hubDir, port: 0, quiet: true, disableExternalIpProbe: true });
  t.after(async () => {
    await new Promise(resolve => hubInst.shutdown(resolve));
    fs.rmSync(hubDir, { recursive: true, force: true });
  });
  await once(hubInst.server, 'listening');
  const hubUrl = 'http://127.0.0.1:' + hubInst.server.address().port;
  const hubTk = hubInst.keys.token;
  const hubApi = async (route, body) => {
    const r = await fetch(hubUrl + route, {
      method: body === undefined ? 'GET' : 'POST',
      headers: { 'X-Edison-Token': hubTk, 'Content-Type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body)
    });
    return r.json();
  };

  const snap = await waitUntil(async () => {
    const s = await hubApi('/api/monitor/snapshot');
    const rn = (s.serverStats?.remoteNodes || []).find(n => n.id === 'up1');
    return (rn && rn.connected && rn.wsControlCapable && (s.characters || []).length === 1) ? s : null;
  });
  const remoteTabId = snap.characters[0].tabId;
  assert.ok(remoteTabId.startsWith('remote:up1:'));
  assert.ok(Number.isFinite(snap.characters[0].ageMs) && snap.characters[0].ageMs >= 0);
  assert.ok(Number.isFinite(snap.characters[0].sessionMs) && snap.characters[0].sessionMs >= 1000);

  const ctrlRes = await hubApi('/api/monitor/control', {
    action: 'ping-title', targets: [remoteTabId], payload: {}, humanStagger: false
  });
  assert.equal(ctrlRes.ok, true);
  assert.equal(ctrlRes.dispatchedCount, 1);
  assert.equal(remoteHttpCtrlHits, 0, 'remote control must travel over warm bridge WS without HTTP POST');

  // Verify the command actually arrived on the upstream tab
  const drain = await (await fetch(upUrl + '/api/monitor/report', {
    method: 'POST',
    headers: { 'X-Edison-Token': upTk, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      type: 'telemetry', server: 's2', tabId: 'tab-r1', charId: 501, charName: '快徑騎士',
      hp: 940, maxHp: 1000, inWorld: true, controlCapable: true, reportSeq: 2
    })
  })).json();
  assert.equal(drain.commands.length, 1);
  assert.equal(drain.commands[0].action, 'ping-title');

  // 2) Mid-RPC WS disconnect settles immediately with REMOTE_RESULT_UNKNOWN (no 6s hang, no blind HTTP replay)
  const dropHubDir = fs.mkdtempSync(path.join(os.tmpdir(), 'edison-wsctrl-drop-'));
  fs.writeFileSync(path.join(dropHubDir, 'chrome-shortcuts.json'), '{"accounts":[]}');
  fs.writeFileSync(path.join(dropHubDir, 'remote-nodes.json'), JSON.stringify({
    nodes: [{ id: 'drop1', label: '斷線模擬', url: 'http://127.0.0.1:1', token: 'tok', enabled: true }]
  }));
  const sockets = [];
  let dropHttpHits = 0;
  const origWs = globalThis.WebSocket;
  const origFetch = globalThis.fetch;
  globalThis.WebSocket = class FakeWs {
    constructor(u) {
      this.url = u; this.readyState = 0; this.sent = [];
      sockets.push(this);
      queueMicrotask(() => {
        if (this.readyState !== 0) return;
        this.readyState = 1;
        this.onopen?.();
        this.onmessage?.({
          data: JSON.stringify({
            type: 'snapshot', ok: true, now: Date.now(), bootId: 'boot-drop-1', bridge: true, wsControl: 1,
            serverStats: { shortcutAccounts: ['accDrop'] },
            characters: [{ tabId: 't-drop', charId: 9, charKey: 's2:9', charName: '斷線測試', hp: 100, inWorld: true, online: true, controlCapable: true, updatedAt: Date.now() }]
          })
        });
      });
    }
    send(raw) {
      this.sent.push(raw);
      const parsed = JSON.parse(raw);
      if (parsed.type === 'control') {
        // Simulate abrupt socket drop AFTER remote received the control frame
        queueMicrotask(() => { this.readyState = 3; this.onclose?.(); });
      }
    }
    close() { this.readyState = 3; }
  };
  globalThis.fetch = async (u, init) => {
    if (String(u).startsWith('http://127.0.0.1:1/api/monitor/control')) {
      dropHttpHits++;
      throw new Error('should not retry over HTTP');
    }
    if (String(u).startsWith('http://127.0.0.1:1/')) throw new Error('offline fixture');
    return origFetch(u, init);
  };
  t.after(() => { globalThis.WebSocket = origWs; globalThis.fetch = origFetch; });

  const dropHub = startServer({ dataDir: dropHubDir, port: 0, quiet: true, disableExternalIpProbe: true });
  t.after(async () => {
    await new Promise(resolve => dropHub.shutdown(resolve));
    fs.rmSync(dropHubDir, { recursive: true, force: true });
  });
  await once(dropHub.server, 'listening');
  const dropUrl = 'http://127.0.0.1:' + dropHub.server.address().port;
  const dropTk = dropHub.keys.token;
  await waitUntil(async () => {
    const r = await origFetch(dropUrl + '/api/monitor/snapshot', { headers: { 'X-Edison-Token': dropTk } });
    const s = await r.json();
    const rn = (s.serverStats?.remoteNodes || []).find(n => n.id === 'drop1');
    return rn && rn.connected && rn.wsControlCapable && s.characters.length === 1;
  });
  const t0 = Date.now();
  const rDrop = await (await origFetch(dropUrl + '/api/monitor/control', {
    method: 'POST',
    headers: { 'X-Edison-Token': dropTk, 'Content-Type': 'application/json' },
    body: JSON.stringify({ action: 'ping-title', targets: ['remote:drop1:t-drop'], humanStagger: false })
  })).json();
  const elapsed = Date.now() - t0;
  assert.ok(elapsed < 2000, `mid-RPC disconnect must settle fast, took ${elapsed}ms`);
  assert.equal(dropHttpHits, 0, 'mid-RPC WS disconnect must never replay over HTTP');
  assert.ok(JSON.stringify(rDrop).includes('REMOTE_RESULT_UNKNOWN'), 'must surface REMOTE_RESULT_UNKNOWN');
});

test('Compact bridge delta omits unchanged traces, shortcutAccounts, sessionMs & ageMs and honors refresh', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'edison-bridge-slim-'));
  fs.writeFileSync(path.join(dir, 'chrome-shortcuts.json'), '{"accounts":[{"account":"acctAlpha"},{"account":"acctBeta"}]}');
  fs.writeFileSync(path.join(dir, 'remote-nodes.json'), '{"nodes":[]}');
  const inst = startServer({ dataDir: dir, port: 0, quiet: true, disableExternalIpProbe: true });
  t.after(async () => {
    await new Promise(resolve => inst.shutdown(resolve));
    fs.rmSync(dir, { recursive: true, force: true });
  });
  await once(inst.server, 'listening');
  const url = 'http://127.0.0.1:' + inst.server.address().port;
  const tk = inst.keys.token;
  const api = async (route, body) => (await fetch(url + route, {
    method: 'POST',
    headers: { 'X-Edison-Token': tk, 'Content-Type': 'application/json' },
    body: JSON.stringify(body)
  })).json();

  await api('/api/monitor/report', {
    type: 'telemetry', server: 's2', tabId: 'tab-slim-1', charId: 202, charName: '精簡測試',
    hp: 900, maxHp: 1000, inWorld: true, controlCapable: true, reportSeq: 1, sessionStartedAt: Date.now() - 8000
  });
  await api('/api/monitor/trace', {
    server: 's2', ch: 1, cmdId: 'tr-1', cmd: 'follow', tabId: 'tab-slim-1', leaderName: '隊長'
  });

  const frames = [];
  const ws = new WebSocket(url.replace('http:', 'ws:') + '/api/monitor/ws?role=bridge&delta=1&compact=1&tk=' + tk);
  ws.addEventListener('message', e => frames.push(JSON.parse(e.data)));
  t.after(() => { try { ws.close(); } catch (_) {} });

  await waitUntil(() => frames.length >= 1);
  const f0 = frames[0];
  assert.equal(f0.wsControl, 1);
  assert.equal(f0.compact, 1);
  assert.deepEqual(f0.serverStats.shortcutAccounts, ['acctAlpha', 'acctBeta']);
  assert.ok(Array.isArray(f0.squadTraces) && f0.squadTraces.length >= 1);
  assert.equal(f0.characters[0]._rev, 1);
  assert.equal(f0.characters[0]._base, undefined);
  assert.equal(f0.characters[0].sessionMs, undefined);
  assert.equal(f0.characters[0].ageMs, undefined);

  // Trigger a small HP change; unchanged shortcutAccounts & squadTraces must be omitted on compact delta
  await api('/api/monitor/report', {
    type: 'telemetry', server: 's2', tabId: 'tab-slim-1', charId: 202, charName: '精簡測試',
    hp: 860, maxHp: 1000, inWorld: true, controlCapable: true, reportSeq: 2
  });
  await waitUntil(() => frames.some(f => f.characters?.[0]?.hp === 860));
  const f1 = frames.findLast(f => f.characters?.[0]?.hp === 860);
  assert.equal(f1.serverStats.shortcutAccounts, undefined, 'unchanged shortcutAccounts should be omitted on delta');
  assert.equal(f1.squadTraces, undefined, 'unchanged squadTraces should be omitted on delta');
  assert.equal(f1.characters[0]._base, 1);
  assert.equal(f1.characters[0].sessionMs, undefined);
  assert.equal(f1.characters[0].ageMs, undefined);

  // Explicit refresh must reset baseline (_rev: 1, _base: undefined) and re-include traces & shortcuts
  const prevLen = frames.length;
  ws.send('{"type":"refresh"}');
  await waitUntil(() => frames.length > prevLen);
  const fRef = frames[frames.length - 1];
  assert.deepEqual(fRef.serverStats.shortcutAccounts, ['acctAlpha', 'acctBeta']);
  assert.ok(Array.isArray(fRef.squadTraces) && fRef.squadTraces.length >= 1);
  assert.equal(fRef.characters[0]._rev, 1);
  assert.equal(fRef.characters[0]._base, undefined);
});

test('SSH tunnel uses Compression=no, IPQoS=lowdelay and alternates to fallbackHost on failed exits', async t => {
  const { EventEmitter } = require('node:events');
  const childProcess = require('node:child_process');
  const spawned = [];
  t.mock.method(childProcess, 'spawn', (cmd, args) => {
    const proc = Object.assign(new EventEmitter(), {
      pid: 9000 + spawned.length,
      stderr: new EventEmitter(),
      kill() { this.killed = true; queueMicrotask(() => this.emit('exit', null)); }
    });
    spawned.push({ cmd, args: [...args], proc });
    return proc;
  });

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'edison-ssh-fb-'));
  fs.writeFileSync(path.join(dir, 'chrome-shortcuts.json'), '{"accounts":[]}');
  fs.writeFileSync(path.join(dir, 'remote-nodes.json'), JSON.stringify({
    nodes: [{
      id: 'gcp1', label: 'GCP雙路徑', localPort: 38991, token: 'tok', enabled: true,
      ssh: { enabled: true, user: 'User', host: '34.87.84.39', fallbackHost: '100.106.241.29', remotePort: 38945 }
    }]
  }));
  const inst = startServer({ dataDir: dir, port: 0, quiet: true, disableExternalIpProbe: true });
  t.after(async () => {
    await new Promise(resolve => inst.shutdown(resolve));
    fs.rmSync(dir, { recursive: true, force: true });
  });
  await once(inst.server, 'listening');
  await waitUntil(() => spawned.length >= 1);

  // First SSH spawn: Compression=no, IPQoS=lowdelay, primary host
  const first = spawned[0];
  assert.equal(first.cmd, 'ssh');
  assert.ok(first.args.includes('Compression=no'), 'SSH must disable zlib compression by default');
  assert.ok(first.args.includes('IPQoS=lowdelay'), 'SSH must set IPQoS=lowdelay');
  assert.equal(first.args.at(-1), 'User@34.87.84.39');

  // Unhealthy exit must flip to fallbackHost on the next reconnect attempt
  first.proc.emit('exit', 255);
  await waitUntil(() => spawned.length >= 2, 5000);
  const second = spawned[1];
  assert.equal(second.args.at(-1), 'User@100.106.241.29', 'failed primary SSH exit must switch to fallbackHost');

  const url = 'http://127.0.0.1:' + inst.server.address().port;
  const snap = await (await fetch(url + '/api/monitor/snapshot', {
    headers: { 'X-Edison-Token': inst.keys.token }
  })).json();
  const rn = (snap.serverStats?.remoteNodes || []).find(n => n.id === 'gcp1');
  assert.equal(rn.usingFallbackHost, true);
  assert.equal(rn.host, '100.106.241.29');
});
