'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const zlib = require('node:zlib');
const { once } = require('node:events');
const { startServer } = require('../server');
const aiEngine = require('../ai-engine');
const { createMonitorLog } = require('../monitor-log');

async function startIsolatedServer(t, extraOpts = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'edison-adv-'));
  const prevDir = process.env.EDISON_SYNC_DATA_DIR;
  process.env.EDISON_SYNC_DATA_DIR = dir;
  const instance = startServer({
    host: '127.0.0.1',
    port: 0,
    dataDir: dir,
    quiet: true,
    disableExternalIpProbe: true,
    disableAutoBackup: true,
    ...extraOpts
  });
  await once(instance.server, 'listening');
  const addr = instance.server.address();
  const baseUrl = `http://127.0.0.1:${addr.port}`;
  t.after(async () => {
    if (instance?.server?.listening) await new Promise(resolve => instance.shutdown(resolve));
    if (prevDir == null) delete process.env.EDISON_SYNC_DATA_DIR;
    else process.env.EDISON_SYNC_DATA_DIR = prevDir;
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch (_) {}
  });
  const reqJson = async (urlPath, { method = 'GET', body, headers = {} } = {}) => {
    const res = await fetch(`${baseUrl}${urlPath}`, {
      method,
      headers: {
        ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
        'X-Edison-Token': instance.keys.token,
        ...headers
      },
      body: body !== undefined ? JSON.stringify(body) : undefined
    });
    const text = await res.text();
    let json = null;
    try { json = JSON.parse(text); } catch (_) {}
    return { status: res.status, headers: res.headers, text, json };
  };
  return { dir, instance, baseUrl, port: addr.port, reqJson };
}

test('R1: /script/meta enforces loader header + origin rules while preserving zero-config Tampermonkey startup', async t => {
  const { reqJson } = await startIsolatedServer(t);
  const noHdr = await reqJson('/script/meta', { headers: { 'X-Edison-Token': '' } });
  assert.equal(noHdr.status, 403);
  assert.equal(noHdr.json?.error, 'MISSING_LOADER_HEADER');

  const evilOrigin = await reqJson('/script/meta', {
    headers: { 'X-Edison-Token': '', 'X-Edison-Loader': '1', 'Origin': 'https://evil.example.com' }
  });
  assert.equal(evilOrigin.status, 403);
  assert.equal(evilOrigin.json?.error, 'FORBIDDEN_ORIGIN');

  // Zero-config Tampermonkey GM_xmlhttpRequest (empty Origin + X-Edison-Loader: 1, no token needed)
  const okZeroCfg = await reqJson('/script/meta', {
    headers: { 'X-Edison-Token': '', 'X-Edison-Loader': '1' }
  });
  assert.equal(okZeroCfg.status, 200);
  assert.equal(okZeroCfg.json?.ok, true);
  assert.ok(typeof okZeroCfg.json?.version === 'string' && okZeroCfg.json.version.length > 0);
  assert.ok(typeof okZeroCfg.json?.sha1 === 'string' && okZeroCfg.json.sha1.length >= 32);

  // /install/loader.user.js rejects cross-site <script> inclusion
  const badDest = await reqJson('/install/loader.user.js', {
    headers: { 'X-Edison-Token': '', 'Sec-Fetch-Dest': 'script' }
  });
  assert.equal(badDest.status, 403);
  assert.equal(badDest.json?.error, 'FORBIDDEN_SCRIPT_INCLUDE');
});

test('R1: corrupt sync-key.json fails closed and creates a backup instead of silently overwriting keys', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'edison-key-corrupt-'));
  const prevDir = process.env.EDISON_SYNC_DATA_DIR;
  process.env.EDISON_SYNC_DATA_DIR = dir;
  t.after(() => {
    if (prevDir == null) delete process.env.EDISON_SYNC_DATA_DIR;
    else process.env.EDISON_SYNC_DATA_DIR = prevDir;
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch (_) {}
  });
  fs.writeFileSync(path.join(dir, 'sync-key.json'), '{broken json', 'utf8');
  assert.throws(() => {
    startServer({ host: '127.0.0.1', port: 0, dataDir: dir, quiet: true, disableExternalIpProbe: true, disableAutoBackup: true });
  }, /拒絕自動覆寫既有 sync-key\.json/);
  const backups = fs.readdirSync(path.join(dir, 'backups')).filter(f => f.startsWith('sync-key.json.corrupt.'));
  assert.ok(backups.length >= 1, 'must preserve corrupt sync-key.json copy in backups/');
});

test('R6B & R7A: ai-engine fast-path guards, sanitizer safety, coerced booleans & fleet health quick parity', () => {
  // Negation / conditional sentences must bail out of fast-path (return null)
  const sampleSnap = {
    characters: [
      { charKey: 's2:1', charName: '法師甲', tabId: 't1', online: true, inWorld: true, mapId: 8, autoMode: 'edison', hp: 100, maxHp: 100, gold: 50000, goldPerHour: 12000, aiBrief: { pot: 80, tp: 40 } },
      { charKey: 's2:2', charName: '騎士乙', tabId: 't2', online: true, inWorld: true, mapId: 8, autoMode: 'off', dead: false, hp: 100, maxHp: 100, gold: 30000, goldPerHour: 0, aiBrief: { pot: 10, tp: 5 } },
      { charKey: 's2:3', charName: '妖精丙', tabId: 't3', online: true, inWorld: true, mapId: 4, autoMode: 'off', dead: true, hp: 0, maxHp: 100, gold: 10000, goldPerHour: 0, weightPct: 85, aiBrief: { pot: 50, tp: 50 } }
    ],
    loginSummary: { enabled: 4, inWorld: 3, kicked: 1, blocked: 0, error: 0 },
    deviceIpAudit: { ipOverLimitCount: 1, deviceOverLimitCount: 0 },
    serverStats: { remoteNodes: [{ name: 'n1', connected: true }, { name: 'n2', connected: false }] }
  };

  assert.equal(aiEngine.tryFastLocalPlan('不要回村', sampleSnap.characters, sampleSnap, aiEngine.DEFAULT_AI_CONFIG), null);
  assert.equal(aiEngine.tryFastLocalPlan('別賣紅水', sampleSnap.characters, sampleSnap, aiEngine.DEFAULT_AI_CONFIG), null);
  assert.equal(aiEngine.tryFastLocalPlan('如果沒水就回村', sampleSnap.characters, sampleSnap, aiEngine.DEFAULT_AI_CONFIG), null);

  // Subject-object follow ordering:
  // "法師甲跟隨" (subject only) must NOT mis-target 法師甲; "全體跟隨法師甲" (object) targets 法師甲
  assert.equal(aiEngine.tryFastLocalPlan('法師甲跟隨走', sampleSnap.characters, sampleSnap, aiEngine.DEFAULT_AI_CONFIG), null);
  const followRes = aiEngine.tryFastLocalPlan('全體跟隨法師甲', sampleSnap.characters, sampleSnap, aiEngine.DEFAULT_AI_CONFIG);
  assert.ok(followRes && followRes.plan?.steps?.length === 1);
  assert.equal(followRes.plan.steps[0].op, 'follow-char');
  assert.equal(followRes.plan.steps[0].targetName, '法師甲');

  // market-list without valid price must be rejected; shop-sell treasure or <2 chars must be rejected
  assert.throws(() => {
    aiEngine.sanitizeAiPlan({ steps: [{ op: 'market-list', itemName: '祝瞬', qty: 1, price: 0 }] }, aiEngine.DEFAULT_AI_CONFIG, sampleSnap);
  });
  assert.throws(() => {
    aiEngine.sanitizeAiPlan({ steps: [{ op: 'shop-sell', mode: 'item', itemName: '召喚控制戒指' }] }, aiEngine.DEFAULT_AI_CONFIG, sampleSnap);
  });
  assert.throws(() => {
    aiEngine.sanitizeAiPlan({ steps: [{ op: 'shop-sell', mode: 'item', itemName: '水' }] }, aiEngine.DEFAULT_AI_CONFIG, sampleSnap);
  });

  // Coerced boolean "false" must stay false (not truthy non-empty string)
  const sanitized = aiEngine.sanitizeAiPlan({
    steps: [{ op: 'shop-buy', itemName: '強力體力恢復劑', qty: 50, goTownIfNeeded: 'false' }]
  }, aiEngine.DEFAULT_AI_CONFIG, sampleSnap);
  assert.equal(sanitized.steps[0].goTownIfNeeded, false);

  // R8A: computeFleetHealthQuick must match full analyzeFleetQuery score & grade exactly
  const quick = aiEngine.computeFleetHealthQuick(sampleSnap);
  const full = aiEngine.analyzeFleetQuery('艦隊總覽', sampleSnap);
  assert.equal(quick.healthScore, full.healthScore);
  assert.equal(quick.grade, full.grade);
});

test('R6A & R7A: locations guardPolicy preserves routePolicy & freeHuntReturnMin; ai/execute rejects duplicate runId with 409', async t => {
  const { reqJson } = await startIsolatedServer(t);

  // Register a character so AI execution & location assignment have a valid target
  const rep = await reqJson('/api/monitor/report', {
    method: 'POST',
    body: {
      server: 's2', charId: 77, tabId: 'tab77', charName: '守點測',
      controlCapable: true, inWorld: true, mapId: 8, x: 100, y: 100, hp: 100, maxHp: 100
    }
  });
  assert.equal(rep.status, 200);

  // Save a named location with full guardPolicy including routePolicy + guard-free mode
  const locSave = await reqJson('/api/monitor/locations', {
    method: 'POST',
    body: {
      action: 'save',
      name: '騎士洞4F測試',
      mapId: 8,
      x: 120,
      y: 130,
      autoMode: 'game',
      guardPolicy: {
        driftMode: 'guard-free',
        driftRadius: 0,
        freeHuntReturnMin: 12,
        routePolicy: 'retry-3-pause',
        maxReturns: 4,
        onLimitAction: 'fallback'
      }
    }
  });
  assert.equal(locSave.status, 200);
  const savedLoc = (locSave.json?.items || []).find(l => l.name === '騎士洞4F測試');
  assert.ok(savedLoc, 'saved location must be returned');
  assert.equal(savedLoc.guardPolicy?.driftMode, 'guard-free');
  assert.equal(savedLoc.guardPolicy?.freeHuntReturnMin, 12);
  assert.equal(savedLoc.guardPolicy?.routePolicy, 'retry-3-pause');

  // Execute an AI plan once, then verify duplicate execution with same runId returns 409 ALREADY_EXECUTED
  const exec1 = await reqJson('/api/monitor/ai/execute', {
    method: 'POST',
    body: {
      targets: ['tab77'],
      plan: { summary: '測試等待', steps: [{ op: 'wait', seconds: 1 }] }
    }
  });
  assert.equal(exec1.status, 200);
  assert.equal(exec1.json?.ok, true);
  const runId = exec1.json?.run?.runId;
  assert.ok(runId);

  const execDup = await reqJson('/api/monitor/ai/execute', {
    method: 'POST',
    body: { runId, targets: ['tab77'] }
  });
  assert.equal(execDup.status, 409);
  assert.equal(execDup.json?.error, 'ALREADY_EXECUTED');
});

test('R8A: large snapshot responses compress cleanly with async gzip & monitor-log flush/dedup works', async t => {
  const { port, instance, reqJson } = await startIsolatedServer(t);
  // Register 25 chars to push snapshot well past the 8KB async gzip threshold
  for (let i = 1; i <= 25; i++) {
    await reqJson('/api/monitor/report', {
      method: 'POST',
      body: {
        server: 's2', charId: 500 + i, tabId: `gz${i}`, charName: `壓縮測試角色${i}`,
        controlCapable: true, inWorld: true, mapId: 8, x: 100 + i, y: 100, hp: 500, maxHp: 500,
        mapName: '騎士洞穴 4樓 四通路測試區域', note: 'x'.repeat(200)
      }
    });
  }
  const gzRes = await new Promise((resolve, reject) => {
    const req = http.request({
      host: '127.0.0.1',
      port,
      path: '/api/monitor/snapshot',
      headers: { 'X-Edison-Token': instance.keys.token, 'Accept-Encoding': 'gzip' }
    }, res => {
      const chunks = [];
      res.on('data', d => chunks.push(d));
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, buf: Buffer.concat(chunks) }));
    });
    req.on('error', reject);
    req.end();
  });
  assert.equal(gzRes.status, 200);
  assert.equal(gzRes.headers['content-encoding'], 'gzip');
  const decoded = JSON.parse(zlib.gunzipSync(gzRes.buf).toString('utf8'));
  assert.equal(decoded.ok, true);
  assert.equal(decoded.characters.length, 25);

  // monitor-log: route dedup + synchronous flush() guarantees disk write
  const logDir = fs.mkdtempSync(path.join(os.tmpdir(), 'edison-mlog-'));
  t.after(() => { try { fs.rmSync(logDir, { recursive: true, force: true }); } catch (_) {} });
  const mlog = createMonitorLog(logDir, { capacity: 50 });
  mlog.recordRoute({ charKey: 's2:1', charName: '甲', groupHuntOutcome: 'failed', groupHuntCmdId: 'cmd1', groupHuntReason: 'blocked', online: true, inWorld: true, mapId: 8 });
  mlog.recordRoute({ charKey: 's2:1', charName: '甲', groupHuntOutcome: 'failed', groupHuntCmdId: 'cmd1', groupHuntReason: 'blocked', online: true, inWorld: true, mapId: 8 });
  mlog.add('error', 'system', 'test-err', 'urgent error log');
  mlog.flush();
  const logFile = path.join(logDir, 'monitor-events.log');
  assert.ok(fs.existsSync(logFile), 'flush() must synchronously persist monitor-events.log');
  const lines = fs.readFileSync(logFile, 'utf8').trim().split('\n').map(l => JSON.parse(l));
  assert.equal(lines.filter(e => e.code === 'route-failed').length, 1, 'identical groupHuntCmdId must be deduplicated');
  assert.equal(lines.filter(e => e.level === 'error' && e.code === 'test-err').length, 1);
});

test('R9-02, R9-06 & R9-10: corrupt state files quarantine & fail closed, invalid port recovers, and out-of-range timestamps clamp', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'edison-r9-chaos-'));
  const prevDir = process.env.EDISON_SYNC_DATA_DIR;
  process.env.EDISON_SYNC_DATA_DIR = dir;
  // Seed valid sync-key with invalid out-of-range port (R9-10), corrupt AI config + array profiles.json (R9-02), and poison monitor-events.log (R9-06)
  fs.writeFileSync(path.join(dir, 'sync-key.json'), JSON.stringify({
    token: 'a'.repeat(64),
    encKey: 'b'.repeat(64),
    monitorToken: 'c'.repeat(64),
    port: 99999
  }), 'utf8');
  fs.writeFileSync(path.join(dir, 'monitor-ai-config.json'), '{broken ai json', 'utf8');
  fs.writeFileSync(path.join(dir, 'monitor-spot-history.json'), 'not-json', 'utf8');
  fs.writeFileSync(path.join(dir, 'profiles.json'), '[]', 'utf8');
  fs.writeFileSync(path.join(dir, 'monitor-attacker-blacklist.json'), JSON.stringify({
    version: 1,
    updatedAt: Date.now(),
    items: [{ name: '紅人甲', server: 's3', hitCount: 3, lastAt: Date.now() }]
  }), 'utf8');
  fs.writeFileSync(path.join(dir, 'monitor-events.log'), [
    JSON.stringify({ id: Number.MAX_SAFE_INTEGER, ts: Date.now(), level: 'info', category: 'system', code: 'bad-id', message: 'overflow' }),
    JSON.stringify({ id: 5, ts: 9007199254740000, level: 'info', category: 'system', code: 'bad-ts', message: 'future' }),
    JSON.stringify({ id: 6, ts: Date.now(), level: 'info', category: 'system', code: 'good', message: 'valid record' })
  ].join('\n') + '\n', 'utf8');

  const instance = startServer({
    host: '127.0.0.1',
    port: 0,
    dataDir: dir,
    quiet: true,
    disableExternalIpProbe: true,
    disableAutoBackup: true
  });
  await once(instance.server, 'listening');
  const port = instance.server.address().port;
  t.after(async () => {
    if (instance?.server?.listening) await new Promise(resolve => instance.shutdown(resolve));
    if (prevDir == null) delete process.env.EDISON_SYNC_DATA_DIR;
    else process.env.EDISON_SYNC_DATA_DIR = prevDir;
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch (_) {}
  });

  // R9-10: out-of-range port fell back safely without ERR_SOCKET_BAD_PORT
  assert.ok(instance.keys.port >= 1024 && instance.keys.port <= 65535);

  // R9-02: corrupt files quarantined in backups/ & surfaced in snapshot.serverStats.security
  const backups = fs.readdirSync(path.join(dir, 'backups'));
  assert.ok(backups.some(f => f.startsWith('monitor-ai-config-corrupt-')), 'corrupt AI config must be quarantined');
  assert.ok(backups.some(f => f.startsWith('monitor-spot-history-corrupt-')), 'corrupt spot history must be quarantined');
  assert.ok(backups.some(f => f.startsWith('profiles-corrupt-')), 'array profiles.json must be quarantined');

  // R9-02: AI config fails closed (autoExecute: false, maxUnitPrice: 0, maxTotalSpend: 0)
  const aiRes = await fetch(`http://127.0.0.1:${port}/api/monitor/ai/status`, {
    headers: { 'X-Edison-Token': instance.keys.token }
  });
  const aiJson = await aiRes.json();
  assert.equal(aiJson.config?.autoExecute, false);
  assert.equal(aiJson.config?.maxUnitPrice, 0);
  assert.equal(aiJson.config?.maxTotalSpend, 0);

  // R9-06: telemetry with absurd 9e15 autoStartAt is clamped, and monitor-events.log ignores MAX_SAFE_INTEGER id & future ts
  await fetch(`http://127.0.0.1:${port}/api/monitor/report`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Edison-Token': instance.keys.token },
    body: JSON.stringify({
      server: 's2', charId: 99, tabId: 'ts-tab', charName: '時間測',
      controlCapable: true, inWorld: true, mapId: 4, x: 10, y: 10, hp: 100, maxHp: 100,
      autoStartAt: 9007199254740000
    })
  });
  const snapRes = await fetch(`http://127.0.0.1:${port}/api/monitor/snapshot`, {
    headers: { 'X-Edison-Token': instance.keys.token }
  });
  const snap = await snapRes.json();
  assert.equal(snap.serverStats?.security?.vaultHealthy, false);
  assert.ok(Array.isArray(snap.serverStats?.security?.corruptFiles) && snap.serverStats.security.corruptFiles.includes('monitor-ai-config.json'));
  const tsChar = (snap.characters || []).find(c => c.tabId === 'ts-tab');
  assert.equal(tsChar?.autoStartAt, 0, 'absurd future autoStartAt must be clamped to 0');

  const logRes = await fetch(`http://127.0.0.1:${port}/api/monitor/char-spots/logs`, {
    headers: { 'X-Edison-Token': instance.keys.token }
  });
  const logJson = await logRes.json();
  assert.ok((logJson.events || []).some(e => e.code === 'good'), 'valid log line after bad-id/bad-ts must still load');
  assert.ok(!(logJson.events || []).some(e => e.code === 'bad-id' || e.code === 'bad-ts'), 'overflow id / future ts log lines must be dropped');

  // R10-01: populated monitor-attacker-blacklist.json must boot cleanly without TDZ ReferenceError & preserve entries
  assert.equal(snap.attackerBlacklist?.totalCount, 1);
  assert.equal(snap.attackerBlacklist?.items?.[0]?.name, '紅人甲');
  assert.equal(snap.attackerBlacklist?.items?.[0]?.server, 's3');
});

test('R9-04: /api/squad/ws survives malicious non-primitive coercion payloads without crashing', async t => {
  const { port, instance } = await startIsolatedServer(t);
  const net = require('node:net');
  const crypto = require('node:crypto');
  const wsKey = crypto.randomBytes(16).toString('base64');

  const makeMaskedTextFrame = (str) => {
    const payload = Buffer.from(str, 'utf8');
    const mask = crypto.randomBytes(4);
    const hdr = payload.length < 126
      ? Buffer.from([0x81, 0x80 | payload.length])
      : Buffer.from([0x81, 0x80 | 126, (payload.length >> 8) & 0xff, payload.length & 0xff]);
    const masked = Buffer.allocUnsafe(payload.length);
    for (let i = 0; i < payload.length; i++) masked[i] = payload[i] ^ mask[i & 3];
    return Buffer.concat([hdr, mask, masked]);
  };

  await new Promise((resolve, reject) => {
    const sock = net.connect(port, '127.0.0.1', () => {
      sock.write(
        `GET /api/squad/ws?ch=1&srv=s2&tabId=chaos-tab&tk=${instance.keys.token} HTTP/1.1\r\n` +
        `Host: 127.0.0.1:${port}\r\n` +
        `Upgrade: websocket\r\n` +
        `Connection: Upgrade\r\n` +
        `Sec-WebSocket-Key: ${wsKey}\r\n` +
        `Sec-WebSocket-Version: 13\r\n\r\n`
      );
    });
    let upgraded = false;
    let acc = '';
    sock.on('data', chunk => {
      if (!upgraded) {
        acc += chunk.toString('utf8');
        if (acc.includes('\r\n\r\n')) {
          upgraded = true;
          // Send poison object with non-callable toString/valueOf + follow-up valid ping
          sock.write(makeMaskedTextFrame(JSON.stringify({ type: 'delay', ms: { toString: 1, valueOf: 1 }, id: { toString: 1, valueOf: 1 } })));
          sock.write(makeMaskedTextFrame(JSON.stringify({ type: 'telemetry', charName: { toString: 1, valueOf: 1 } })));
          sock.write(makeMaskedTextFrame(JSON.stringify({ type: 'ping' })));
        }
      } else if (chunk.toString('utf8').includes('"pong"')) {
        sock.end();
        resolve();
      }
    });
    sock.on('error', reject);
    setTimeout(() => { sock.destroy(); reject(new Error('WS_PING_TIMEOUT')); }, 4000);
  });

  // Server must still be completely healthy after hostile WS frames
  const health = await fetch(`http://127.0.0.1:${port}/api/health`);
  assert.equal(health.status, 200);
});
