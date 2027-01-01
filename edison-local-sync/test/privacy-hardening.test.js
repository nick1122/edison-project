'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { once } = require('node:events');
const { startServer } = require('../server');
const aiEngine = require('../ai-engine');
const launcher = require('../chrome-launcher');

async function startIsolatedServer(t, extraOpts = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'edison-priv-'));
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

test('Privacy Hardening: reverse-proxy header bypass blocked on /script/meta, /script/latest.js, /monitor, OPTIONS; ScriptCat origin unified + CORP/Referrer-Policy headers', async t => {
  const { reqJson } = await startIsolatedServer(t);

  const proxyHeadersList = [
    { 'X-Forwarded-For': '203.0.113.9' },
    { 'X-Forwarded-Host': 'evil.tailnet.ts.net' },
    { 'Forwarded': 'for=203.0.113.9;proto=https' },
    { 'Tailscale-User-Login': 'intruder@example.com' },
    { 'Via': '1.1 caddy' }
  ];

  for (const ph of proxyHeadersList) {
    const rMeta = await reqJson('/script/meta', {
      headers: { 'X-Edison-Token': '', 'X-Edison-Loader': '1', ...ph }
    });
    assert.equal(rMeta.status, 403, `proxy header ${Object.keys(ph)[0]} must block /script/meta`);
    assert.equal(rMeta.json?.error, 'LOOPBACK_ONLY');

    const rLatest = await reqJson('/script/latest.js', {
      headers: { 'X-Edison-Token': '', 'X-Edison-Loader': '1', ...ph }
    });
    assert.equal(rLatest.status, 403, `proxy header ${Object.keys(ph)[0]} must block /script/latest.js`);
    assert.equal(rLatest.json?.error, 'LOOPBACK_ONLY');
  }

  // /monitor with X-Forwarded-For and no token must require remote auth (401), never treat as loopback
  const rMon = await reqJson('/monitor', {
    headers: { 'X-Edison-Token': '', 'X-Forwarded-For': '203.0.113.10' }
  });
  assert.equal(rMon.status, 401);

  // OPTIONS preflight with X-Forwarded-For must be blocked even with allowed extension origin
  const scriptCatOrigin = 'chrome-extension://ndcooeababalnlpkfedmmbbbgkljhpjf';
  const rOptProxy = await reqJson('/script/meta', {
    method: 'OPTIONS',
    headers: { 'X-Edison-Token': '', 'Origin': scriptCatOrigin, 'X-Forwarded-For': '198.51.100.2' }
  });
  assert.equal(rOptProxy.status, 403);

  // Direct loopback ScriptCat extension origin works cleanly on OPTIONS, /script/meta, and /api/health
  const rOptOk = await reqJson('/script/meta', {
    method: 'OPTIONS',
    headers: { 'X-Edison-Token': '', 'Origin': scriptCatOrigin }
  });
  assert.equal(rOptOk.status, 204);
  assert.equal(rOptOk.headers.get('access-control-allow-origin'), scriptCatOrigin);

  const rMetaOk = await reqJson('/script/meta', {
    headers: { 'X-Edison-Token': '', 'X-Edison-Loader': '1', 'Origin': scriptCatOrigin }
  });
  assert.equal(rMetaOk.status, 200);
  assert.equal(rMetaOk.json?.ok, true);

  const rHealth = await reqJson('/api/health', {
    headers: { 'X-Edison-Token': '', 'Origin': scriptCatOrigin }
  });
  assert.equal(rHealth.status, 200);
  assert.equal(rHealth.headers.get('cross-origin-resource-policy'), 'same-origin');
  assert.equal(rHealth.headers.get('referrer-policy'), 'no-referrer');

  // Unified ALLOWED_EXT_IDS_GLOBAL: ScriptCat origin allowed on /api/monitor/snapshot, unknown extension rejected
  const rSnapExtOk = await reqJson('/api/monitor/snapshot', {
    headers: { 'Origin': scriptCatOrigin }
  });
  assert.equal(rSnapExtOk.status, 200);
  const rSnapExtBad = await reqJson('/api/monitor/snapshot', {
    headers: { 'Origin': 'chrome-extension://aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa' }
  });
  assert.equal(rSnapExtBad.status, 403);
});

test('Privacy Hardening: shared profiles strip privacyFpSalt and reset pinned privacyVirtualProfile to auto while keeping personal profiles intact', async t => {
  const { reqJson } = await startIsolatedServer(t);
  const now = Date.now();
  const res = await reqJson('/api/sync', {
    method: 'POST',
    body: {
      profilesData: {
        profiles: {
          '預設共用': {
            updatedAt: now,
            charName: 'leakedChar',
            account: 'leakedAcct',
            settings: {
              privacyFpSalt: 'fixed-shared-salt-999',
              privacyVirtualProfile: 'rtx4090',
              loginAccount: 'leakedAcct',
              autoHp: 70
            }
          },
          '隊員共用': {
            updatedAt: now,
            settings: {
              privacyFpSalt: 'member-salt-123',
              privacyVirtualProfile: 'm3pro'
            }
          },
          '專屬騎士': {
            updatedAt: now,
            charName: '專屬騎士',
            settings: {
              privacyFpSalt: 'personal-salt-abc',
              privacyVirtualProfile: 'rtx4060'
            }
          }
        }
      }
    }
  });
  assert.equal(res.status, 200);
  const profs = res.json?.profilesData?.profiles || {};
  assert.equal(profs['預設共用'].settings.privacyFpSalt, '');
  assert.equal(profs['預設共用'].settings.privacyVirtualProfile, 'auto');
  assert.equal(profs['預設共用'].settings.loginAccount, '');
  assert.equal(profs['預設共用'].settings.autoHp, 70);
  assert.equal(profs['隊員共用'].settings.privacyFpSalt, '');
  assert.equal(profs['隊員共用'].settings.privacyVirtualProfile, 'auto');
  // Personal profile stays untouched
  assert.equal(profs['專屬騎士'].settings.privacyFpSalt, 'personal-salt-abc');
  assert.equal(profs['專屬騎士'].settings.privacyVirtualProfile, 'rtx4060');
});

test('Privacy Hardening: telemetry rejects RFC1918 publicIp, audits entire active fleet across account visibility filter, redacts debug-bundle for monitorToken, accepts privacy-shield-cfg', async t => {
  const { instance, reqJson } = await startIsolatedServer(t);

  // Report 4 tabs:
  // - tabA & tabB visible, tabC & tabD hidden by monitorAccountFilter
  // - tabA has RFC1918 publicIp (must be rejected/cleared) & exposed privacyShieldOn:false
  // - tabB & tabC share the SAME devFp across TWO different browserIds -> clone-browser fpCollision!
  // - tabD is deepHardened:true with a valid public IP
  const reports = [
    {
      tabId: 'tabA', charKey: 's3:CharA', charName: 'CharA', server: 's3',
      online: true, inWorld: true, controlCapable: true, level: 55, mapId: 4,
      loginAccount: 'acctA', browserId: 'b-aaaa-s3',
      devMode: 'real', privacyShieldOn: false, deepHardened: false,
      devSpec: '真實硬體', devSpecKey: 'real', devFp: 'fp-real-1',
      publicIp: '192.168.1.99', publicIpSource: 'browser', beaconBlockedCount: 3
    },
    {
      tabId: 'tabB', charKey: 's3:CharB', charName: 'CharB', server: 's3',
      online: true, inWorld: true, level: 55, mapId: 4,
      loginAccount: 'acctB', browserId: 'b-bbbb-s3',
      devMode: 'virtual', privacyShieldOn: true, deepHardened: true,
      devSpec: 'Win11 · RTX 4060', devSpecKey: 'spec:rtx4060', devFp: 'fp-clone-99',
      publicIp: '198.51.100.20', publicIpSource: 'browser', beaconBlockedCount: 7
    },
    {
      tabId: 'tabC', charKey: 's3:CharC', charName: 'CharC', server: 's3',
      online: true, inWorld: true, level: 55, mapId: 4,
      loginAccount: 'acctC', browserId: 'b-cccc-s3',
      devMode: 'virtual', privacyShieldOn: true, deepHardened: true,
      devSpec: 'Win11 · RTX 4060', devSpecKey: 'spec:rtx4060', devFp: 'fp-clone-99',
      publicIp: '100.64.5.12', publicIpSource: 'browser', needsReloadForNewIdentity: true
    },
    {
      tabId: 'tabD', charKey: 's3:CharD', charName: 'CharD', server: 's3',
      online: true, inWorld: true, level: 55, mapId: 4,
      loginAccount: 'acctD', browserId: 'b-dddd-s3',
      devMode: 'real', privacyShieldOn: false, deepHardened: false,
      devSpec: '真實硬體', devSpecKey: 'real', devFp: 'fp-real-2',
      publicIp: '203.0.113.55', publicIpSource: 'browser'
    }
  ];

  for (const rep of reports) {
    const r = await reqJson('/api/monitor/report', { method: 'POST', body: rep });
    assert.equal(r.status, 200);
    assert.equal(r.json?.ok, true);
  }

  // Enable account visibility filter to ONLY show CharA & CharB
  const rVis = await reqJson('/api/monitor/visible-accounts', {
    method: 'POST',
    body: { enabled: true, keys: ['s3:CharA', 's3:CharB'] }
  });
  assert.equal(rVis.status, 200);

  const snapRes = await reqJson('/api/monitor/snapshot');
  assert.equal(snapRes.status, 200);
  const snap = snapRes.json;
  const charByKey = new Map(snap.characters.map(c => [c.charKey, c]));

  // RFC1918 & CGNAT browser IPs must be rejected (rawPublicIp cleared; publicIp must NOT accept private IP or source='browser'), valid public IPs preserved
  assert.equal(charByKey.get('s3:CharA').rawPublicIp || '', '');
  assert.notEqual(charByKey.get('s3:CharA').publicIp, '192.168.1.99');
  assert.notEqual(charByKey.get('s3:CharA').publicIpSource, 'browser');
  assert.equal(charByKey.get('s3:CharC').rawPublicIp || '', '');
  assert.notEqual(charByKey.get('s3:CharC').publicIp, '100.64.5.12');
  assert.notEqual(charByKey.get('s3:CharC').publicIpSource, 'browser');
  assert.equal(charByKey.get('s3:CharB').publicIp, '198.51.100.20');
  assert.equal(charByKey.get('s3:CharB').publicIpSource, 'browser');
  assert.equal(charByKey.get('s3:CharD').publicIp, '203.0.113.55');
  assert.equal(charByKey.get('s3:CharD').publicIpSource, 'browser');

  // Deep privacy telemetry ingested cleanly
  assert.equal(charByKey.get('s3:CharB').deepHardened, true);
  assert.equal(charByKey.get('s3:CharB').beaconBlockedCount, 7);
  assert.equal(charByKey.get('s3:CharC').needsReloadForNewIdentity, true);

  // Fleet-wide deviceIpAudit MUST include hidden tabs CharC & CharD!
  const audit = snap.deviceIpAudit;
  assert.equal(audit.warn, true);
  assert.equal(audit.auditedCount, 4);
  assert.equal(audit.hiddenAuditedCount, 2);
  assert.equal(audit.exposedRealCount, 2, 'must count both visible CharA and hidden CharD');
  assert.equal(audit.exposedRealChars.length, 2);
  assert.ok(audit.exposedRealChars.some(x => x.charName.includes('CharD') && x.charName.includes('[隱]')));
  assert.equal(audit.deepHardenedCount, 2);
  assert.equal(audit.needsReloadIdentityCount, 1);
  assert.equal(audit.fpCollisions.length, 1);
  assert.equal(audit.fpCollisions[0].fp, 'fp-clone-99');
  assert.equal(audit.fpCollisions[0].kind, 'clone-browser');
  assert.equal(audit.fpCollisions[0].browserCount, 2);

  // Server security status flags exposed in serverStats.security
  assert.equal(snap.serverStats?.security?.proxyHeaderGuard, true);
  assert.equal(snap.serverStats?.security?.sharedProfileFpStrip, true);
  assert.equal(snap.serverStats?.security?.extAllowlistUnified, true);

  // debug-bundle redacts sensitive identifiers for monitorToken, retains full data for master token
  const monTk = instance.keys.monitorToken;
  assert.ok(monTk && monTk !== instance.keys.token);
  const dbgRedacted = await reqJson('/api/monitor/debug-bundle', { headers: { 'X-Edison-Token': monTk } });
  assert.equal(dbgRedacted.status, 200);
  assert.equal(dbgRedacted.json?.redacted, true);
  const redB = dbgRedacted.json.snapshot.characters.find(c => c.charKey === 's3:CharB');
  assert.equal(redB.publicIp, '[masked]');
  assert.equal(redB.loginAccount, '[masked]');
  assert.equal(redB.browserId, '[masked]');
  assert.equal(redB.devFp, '[masked]');

  const dbgMaster = await reqJson('/api/monitor/debug-bundle');
  assert.equal(dbgMaster.status, 200);
  assert.equal(dbgMaster.json?.redacted, false);
  const masB = dbgMaster.json.snapshot.characters.find(c => c.charKey === 's3:CharB');
  assert.equal(masB.publicIp, '198.51.100.20');
  assert.equal(masB.loginAccount, 'acctB');
  assert.equal(masB.devFp, 'fp-clone-99');

  // Control action 'privacy-shield-cfg' accepted and dispatched cleanly
  const ctrlRes = await reqJson('/api/monitor/control', {
    method: 'POST',
    body: {
      targets: ['tabA'],
      action: 'privacy-shield-cfg',
      payload: { harden: true, rotate: true, profileKey: 'rtx4060' }
    }
  });
  assert.equal(ctrlRes.status, 200);
  assert.equal(ctrlRes.json?.ok, true);
  assert.equal(ctrlRes.json?.dispatched?.length, 1);
});

test('Privacy Hardening: ai-engine computeFleetHealthQuick and analyzeFleetQuery parity with exposedRealCount penalty', () => {
  const baseSnap = {
    characters: [
      { tabId: 't1', charKey: 's3:K1', charName: 'K1', online: true, inWorld: true, mapId: 101, autoMode: 'game', goldPerHour: 120000, gold10m: 20000, kills10m: 40, exp10m: 1000, sessionMs: 600000 }
    ],
    summary: { totalGoldPerHour: 120000 },
    loginSummary: { enabled: 1, total: 1, inWorld: 1 },
    deviceIpAudit: { warn: false, exposedRealCount: 0, deviceOverLimitCount: 0, ipOverLimitCount: 0, dupDevices: [], dupIps: [] },
    serverStats: { remoteNodes: [] }
  };
  const cleanQuick = aiEngine.computeFleetHealthQuick(baseSnap);
  const cleanFull = aiEngine.analyzeFleetQuery('健康狀態', baseSnap);
  assert.equal(cleanQuick.healthScore, 100);
  assert.equal(cleanFull.healthScore, cleanQuick.healthScore);

  const exposedSnap = {
    ...baseSnap,
    deviceIpAudit: { ...baseSnap.deviceIpAudit, warn: true, exposedRealCount: 2 }
  };
  const expQuick = aiEngine.computeFleetHealthQuick(exposedSnap);
  const expFull = aiEngine.analyzeFleetQuery('健康狀態', exposedSnap);
  assert.equal(expQuick.healthScore, 92, '2 exposed real tabs should subtract 8 points');
  assert.equal(expFull.healthScore, expQuick.healthScore, 'quick and full health scores must stay in parity');
});

test('Privacy Hardening: chrome-launcher buildChromeArgs enforces WebRTC/automation/proxy privacy flags and Win11 optimizer enforces hardened policies', () => {
  assert.ok(launcher.COMMON_CHROME_FLAGS.includes('--force-webrtc-ip-handling-policy=disable_non_proxied_udp'));
  assert.ok(launcher.COMMON_CHROME_FLAGS.includes('--disable-blink-features=AutomationControlled'));
  assert.ok(launcher.COMMON_CHROME_FLAGS.includes('--disable-background-networking'));
  assert.ok(launcher.COMMON_CHROME_FLAGS.includes('--disable-sync'));

  const argsPlain = launcher.buildChromeArgs({}, 'Profile 1', 'https://s3.webl1.com/', {});
  assert.ok(argsPlain.includes('--profile-directory=Profile 1'));
  assert.ok(argsPlain.includes('--force-webrtc-ip-handling-policy=disable_non_proxied_udp'));
  assert.equal(argsPlain[argsPlain.length - 1], 'https://s3.webl1.com/');

  const argsSocks = launcher.buildChromeArgs({}, 'Profile 2', 'https://s3.webl1.com/', {
    userDataDir: 'C:\\ChromeIso\\P2',
    proxyServer: 'socks5://127.0.0.1:1080',
    lang: 'zh-TW',
    windowSize: '1280,800'
  });
  assert.ok(argsSocks.includes('--user-data-dir=C:\\ChromeIso\\P2'));
  assert.ok(argsSocks.includes('--proxy-server=socks5://127.0.0.1:1080'));
  assert.ok(argsSocks.includes('--proxy-bypass-list=127.0.0.1;localhost;[::1]'));
  assert.ok(argsSocks.includes('--disable-quic'));
  assert.ok(argsSocks.includes('--host-resolver-rules=MAP * ~NOTFOUND , EXCLUDE 127.0.0.1'));
  assert.ok(argsSocks.includes('--lang=zh-TW'));
  assert.ok(argsSocks.includes('--window-size=1280,800'));

  const ps1Src = fs.readFileSync(path.join(__dirname, '..', 'optimize-win-chrome.ps1'), 'utf8');
  assert.match(ps1Src, /WebRtcIPHandling\s*=\s*'disable_non_proxied_udp'/);
  assert.match(ps1Src, /QuicAllowed\s*=\s*0/);
  assert.match(ps1Src, /BackgroundModeEnabled\s*=\s*0/);
  assert.match(ps1Src, /SyncDisabled\s*=\s*1/);
  assert.match(ps1Src, /BrowserSignin\s*=\s*0/);
  assert.match(ps1Src, /WebRtcEventLogCollectionAllowed\s*=\s*0/);
});
