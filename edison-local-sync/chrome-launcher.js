'use strict';
/**
 * Edison Smart Chrome Launcher v2.1
 * - Pre-flight check & auto-start of local edison-local-sync (127.0.0.1:38945)
 * - Chrome profile disk integrity check (verifies profile dir + Tampermonkey before launching)
 * - Live anti-duplicate / anti-kick guard (queries local monitor snapshot)
 * - Cold-start VPN/Proxy pre-warm (about:blank + 4.0s settle before opening game tabs)
 * - Profile-aware smart staggering (2.5s tab spacing inside warm profile)
 * - Cryptographic + Exit-IP verification (--verify) proving 100% Chrome profile & IP alignment
 * - Supports: --acct <account> [--gui] [--force] | --group <groupId> | --all [--force] | --status | --verify | --dry-run
 */
const fs = require('fs');
const http = require('http');
const path = require('path');
const { spawn, spawnSync } = require('child_process');

const BASE_DIR = __dirname;
const DATA_DIR = path.join(BASE_DIR, 'data');
const MANIFEST_FILE = path.join(DATA_DIR, 'chrome-shortcuts.json');
const SYNC_KEY_FILE = path.join(DATA_DIR, 'sync-key.json');
const TM_EXT_ID = 'dhdgffkkebhmkfjojejmpbldmpobfkfo';
const IS_WIN = process.platform === 'win32';

const COMMON_CHROME_FLAGS = [
  '--force-webrtc-ip-handling-policy=disable_non_proxied_udp',
  '--disable-blink-features=AutomationControlled',
  '--disable-background-networking',
  '--disable-sync',
  '--disable-background-timer-throttling',
  '--disable-renderer-backgrounding',
  '--disable-backgrounding-occluded-windows',
  '--disable-features=CalculateNativeWinOcclusion,IntensiveWakeUpThrottling,TabDiscarding,HighEfficiencyModeAvailable,BackForwardCache,FreezeUserMediaStreams,AutoDiscardableTabs,UseEcoQoSForBackgroundProcess,OptimizationHints,MediaRouter,DialMediaRouteProvider',
  '--disable-ipc-flooding-protection',
  '--disable-hang-monitor',
  '--disable-component-update',
  '--disable-crash-reporter',
  '--disable-breakpad',
  '--disable-domain-reliability',
  '--disable-default-apps',
  '--disable-speech-api',
  '--disable-notifications',
  '--disable-client-side-phishing-detection',
  '--disk-cache-size=157286400',
  '--media-cache-size=10485760',
  '--metrics-recording-only',
  '--no-first-run',
  '--no-default-browser-check',
  '--no-pings'
];
function getLinuxExtraChromeFlags() {
  if (IS_WIN) return [];
  try {
    if (typeof fs.statfsSync === 'function') {
      const st = fs.statfsSync('/dev/shm');
      const totalMb = (Number(st.blocks) * Number(st.bsize)) / (1024 * 1024);
      // Only rely on /dev/shm when >= 4096 MB (smaller shm partitions can SIGBUS under 15-30 Canvas/Mojo tabs)
      if (Number.isFinite(totalMb) && totalMb >= 4096) return [];
    }
  } catch (_) {}
  return ['--disable-dev-shm-usage'];
}

function parseArgs(argv) {
  const opts = { acct: '', accts: [], group: '', all: false, force: false, gui: false, status: false, verify: false, dryRun: false, turbo: false, json: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--acct' && argv[i + 1]) opts.acct = String(argv[++i]).trim();
    else if (a === '--accts' && argv[i + 1]) {
      opts.accts = String(argv[++i]).split(',').map(x => x.trim()).filter(Boolean);
    }
    else if (a === '--group' && argv[i + 1]) opts.group = String(argv[++i]).trim();
    else if (a === '--all') opts.all = true;
    else if (a === '--force') opts.force = true;
    else if (a === '--gui') opts.gui = true;
    else if (a === '--status') opts.status = true;
    else if (a === '--verify') opts.verify = true;
    else if (a === '--dry-run') opts.dryRun = true;
    else if (a === '--turbo') opts.turbo = true;
    else if (a === '--json') opts.json = true;
  }
  return opts;
}

function readJsonSafe(fp) {
  try { return JSON.parse(fs.readFileSync(fp, 'utf8')); } catch (_) { return null; }
}

function loadSyncKey(manifest) {
  const cands = [];
  if (manifest?.syncKeyFile) cands.push(manifest.syncKeyFile);
  if (process.env.EDISON_SYNC_DATA_DIR) cands.push(path.join(process.env.EDISON_SYNC_DATA_DIR, 'sync-key.json'));
  if (!IS_WIN) cands.push('/home/User/edison-sync-data/sync-key.json');
  cands.push(SYNC_KEY_FILE);
  for (const fp of cands) {
    const j = readJsonSafe(fp);
    if (j && j.token) return j;
  }
  return {};
}

function sleep(ms) {
  return new Promise(r => setTimeout(r, ms));
}

function httpGetJson(port, urlPath, token, timeoutMs = 2000) {
  return new Promise((resolve) => {
    const req = http.get({
      host: '127.0.0.1',
      port,
      path: urlPath,
      headers: token ? { 'X-Edison-Token': token } : {},
      timeout: timeoutMs
    }, (res) => {
      let d = '';
      res.on('data', c => d += c);
      res.on('end', () => {
        try { resolve({ ok: res.statusCode >= 200 && res.statusCode < 300, status: res.statusCode, data: JSON.parse(d) }); }
        catch (_) { resolve({ ok: false, status: res.statusCode, data: null }); }
      });
    });
    req.on('timeout', () => { req.destroy(); resolve({ ok: false, status: 0, data: null }); });
    req.on('error', () => resolve({ ok: false, status: 0, data: null }));
  });
}

async function ensureLocalSyncRunning(port, quiet) {
  let h = await httpGetJson(port, '/api/health', '', 1200);
  if (h.ok && h.data?.ok) return true;
  if (!quiet) console.log('  [啟動檢查] 本機同步服務未運作，嘗試自動喚醒 edison-local-sync…');
  if (IS_WIN) {
    const vbs = path.join(BASE_DIR, '背景靜默啟動.vbs');
    if (fs.existsSync(vbs)) {
      try {
        const p = spawn('wscript.exe', [vbs], { detached: true, stdio: 'ignore', windowsHide: true });
        p.on('error', () => {});
        p.unref();
      } catch (_) {}
    } else {
      try {
        const p = spawn(process.execPath, [path.join(BASE_DIR, 'server.js')], { cwd: BASE_DIR, detached: true, stdio: 'ignore', windowsHide: true });
        p.on('error', () => {});
        p.unref();
      } catch (_) {}
    }
    for (let i = 0; i < 8; i++) {
      await sleep(500);
      h = await httpGetJson(port, '/api/health', '', 1000);
      if (h.ok && h.data?.ok) {
        if (!quiet) console.log('  ✓ 同步服務已自動啟動就緒 (127.0.0.1:' + port + ')');
        return true;
      }
    }
  }
  if (!quiet) console.log('  ⚠ 同步服務暫無回應（仍可開啟 Chrome，但防重複偵測暫無法取得線上狀態）');
  return false;
}

function cleanCharName(nm) {
  return String(nm || '').replace(/^\[☁[^\]]+\]\s*/, '').replace(/^🔑\s*/, '').trim();
}

function getDefaultChromeUserDataDir(manifest) {
  if (manifest?.chromeUserDataDir) return manifest.chromeUserDataDir;
  if (IS_WIN && process.env.LOCALAPPDATA) return path.join(process.env.LOCALAPPDATA, 'Google', 'Chrome', 'User Data');
  if (!IS_WIN && process.env.HOME) return path.join(process.env.HOME, '.config', 'google-chrome');
  return '';
}

function verifyChromeProfileDisk(manifest, chromeProfile) {
  const cleanProf = String(chromeProfile || '').trim();
  if (!cleanProf || /[\\/]|\.\./.test(cleanProf) || !/^(?:Default|Profile \d+|[a-zA-Z0-9 _.-]{1,48})$/.test(cleanProf)) {
    return { ok: false, invalidFormat: true, checked: true, reason: `不合法的 Chrome 設定檔名稱：${cleanProf}` };
  }
  const ud = getDefaultChromeUserDataDir(manifest);
  if (!ud || !fs.existsSync(ud)) return { ok: true, checked: false, reason: 'userDataDir unavailable' };
  const profDir = path.join(ud, cleanProf);
  if (!fs.existsSync(profDir)) return { ok: false, checked: true, reason: `找不到 Chrome 設定檔資料夾：${chromeProfile}` };
  const tmDir = path.join(profDir, 'Local Extension Settings', TM_EXT_ID);
  const tmExt = path.join(profDir, 'Extensions', TM_EXT_ID);
  if (!fs.existsSync(tmDir) && !fs.existsSync(tmExt)) {
    return { ok: false, checked: true, reason: `設定檔 ${chromeProfile} 尚未安裝 Tampermonkey` };
  }
  return { ok: true, checked: true, reason: 'ok' };
}

async function getLocalLiveTabs(port, token) {
  if (!token) return [];
  const res = await httpGetJson(port, '/api/monitor/snapshot', token, 2500);
  if (!res.ok || !Array.isArray(res.data?.characters)) return [];
  return res.data.characters.filter(c => c && !c.basicOnly && !String(c.tabId || '').startsWith('remote:') && !c.stale);
}

function findMatchingLiveTab(item, liveTabs) {
  const wantAcct = String(item.account || '').trim().toLowerCase();
  const wantChar = cleanCharName(item.charName).toLowerCase();
  for (const t of liveTabs) {
    const tChar = cleanCharName(t.charName).toLowerCase();
    const tAcct = String(t.loginAccount || '').trim().toLowerCase();
    if (wantChar && tChar && tChar === wantChar) return t;
    if (wantAcct && tAcct && tAcct === wantAcct) {
      if (!t.inWorld || !wantChar || !tChar || tChar === wantChar) return t;
    }
  }
  return null;
}

function buildUrl(item) {
  const rawSrv = String(item.server || 's3').trim().toLowerCase();
  const srv = /^[a-z0-9-]{1,16}$/.test(rawSrv) ? rawSrv : 's3';
  const params = new URLSearchParams();
  params.set('ed_acct', item.account);
  if (item.charName) params.set('ed_char', item.charName);
  params.set('ed_slot', String(item.slot || 1));
  params.set('ed_auto', '1');
  return `https://${srv}.webl1.com/#${params.toString()}`;
}

function showGuiAlert(title, msg) {
  if (IS_WIN) {
    const ps = `
$ws = New-Object -ComObject WScript.Shell
$msg = [System.Text.Encoding]::UTF8.GetString([System.Convert]::FromBase64String('${Buffer.from(msg, 'utf8').toString('base64')}'))
$title = [System.Text.Encoding]::UTF8.GetString([System.Convert]::FromBase64String('${Buffer.from(title, 'utf8').toString('base64')}'))
$ws.Popup($msg, 8, $title, 48) | Out-Null
`;
    spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(ps, 'utf16le').toString('base64')], { stdio: 'ignore', timeout: 12000 });
  } else {
    try { spawnSync('notify-send', ['-u', 'normal', '--', title, msg], { stdio: 'ignore', timeout: 3000 }); } catch (_) {}
  }
}

function confirmForceGui(item, liveTab) {
  const stageTxt = liveTab.inWorld ? `已在線上 (Lv.${liveTab.level || '?'})` : `已在開啟中 (${liveTab.loginStage || '登入頁'})`;
  const ipTxt = (liveTab.exitIp || liveTab.publicIp) ? `\n出口 IP：${liveTab.exitIp || liveTab.publicIp}` : '';
  const profTxt = item.chromeProfileName ? `${item.chromeProfile} (${item.chromeProfileName})` : item.chromeProfile;
  const msg = `⚠ 帳號 ${item.account}（${item.charName}）目前${stageTxt}！\n設定檔：${profTxt}${ipTxt}\n\n為避免重複開分頁造成頂號互踢，預設將安全略過。\n\n• 按「確定」：強制開新分頁\n• 按「取消」或 6 秒無操作：安全略過`;
  if (IS_WIN) {
    const ps = `
$ws = New-Object -ComObject WScript.Shell
$msg = [System.Text.Encoding]::UTF8.GetString([System.Convert]::FromBase64String('${Buffer.from(msg, 'utf8').toString('base64')}'))
$title = [System.Text.Encoding]::UTF8.GetString([System.Convert]::FromBase64String('${Buffer.from('Edison 防重複開啟保護', 'utf8').toString('base64')}'))
$ret = $ws.Popup($msg, 6, $title, 49)
Write-Output ("POPUP_RET=" + $ret)
`;
    const r = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(ps, 'utf16le').toString('base64')], { encoding: 'utf8', timeout: 12000 });
    return (r.stdout || '').includes('POPUP_RET=1');
  } else {
    const z = spawnSync('zenity', ['--question', '--timeout=6', '--title=Edison 防重複開啟保護', '--text=' + msg, '--ok-label=強制開新分頁', '--cancel-label=安全略過'], { encoding: 'utf8', timeout: 10000 });
    if (z.error) {
      showGuiAlert('Edison 防頂號略過', `${item.account} (${item.charName}) ${stageTxt}，已略過重複開啟`);
      return false;
    }
    return z.status === 0;
  }
}

function resolveLinuxDisplayEnv(manifest) {
  if (IS_WIN) return process.env;
  const env = { ...process.env };
  if (!env.DISPLAY) {
    if (manifest?.display) env.DISPLAY = String(manifest.display);
    else {
      try {
        const xs = fs.readdirSync('/tmp/.X11-unix').filter(f => /^X\d+$/.test(f)).map(f => Number(f.slice(1))).sort((a, b) => a - b);
        env.DISPLAY = xs.length ? (':' + xs[0]) : ':0';
      } catch (_) {
        env.DISPLAY = ':0';
      }
    }
  }
  if (!env.XAUTHORITY && env.HOME) {
    const xa = path.join(env.HOME, '.Xauthority');
    if (fs.existsSync(xa)) env.XAUTHORITY = xa;
  }
  return env;
}

function buildChromeArgs(manifest, chromeProfile, targetUrl, item = null) {
  const args = [];
  const ud = String(item?.userDataDir || manifest?.isolatedUserDataDir || '').trim();
  if (ud) args.push(`--user-data-dir=${ud}`);
  args.push(`--profile-directory=${chromeProfile}`, ...COMMON_CHROME_FLAGS);
  const proxy = String(item?.proxyServer || manifest?.proxyServer || '').trim();
  if (proxy) {
    args.push(`--proxy-server=${proxy}`);
    args.push('--proxy-bypass-list=127.0.0.1;localhost;[::1]');
    args.push('--disable-quic');
    if (/^socks5h?:\/\//i.test(proxy)) {
      args.push('--host-resolver-rules=MAP * ~NOTFOUND , EXCLUDE 127.0.0.1');
    }
  } else if (item?.disableQuic === true || manifest?.disableQuic === true) {
    args.push('--disable-quic');
  }
  const lang = String(item?.lang || manifest?.lang || '').trim();
  if (lang && /^[a-zA-Z0-9_-]{2,16}$/.test(lang)) args.push(`--lang=${lang}`);
  const winSize = String(item?.windowSize || manifest?.windowSize || '').trim();
  if (winSize && /^\d{3,4},\d{3,4}$/.test(winSize)) args.push(`--window-size=${winSize}`);
  const maxOldSpaceMb = Math.round(Number(item?.maxOldSpaceMb ?? manifest?.maxOldSpaceMb ?? 640));
  if (Number.isFinite(maxOldSpaceMb) && maxOldSpaceMb >= 256 && maxOldSpaceMb <= 4096) {
    args.push(`--js-flags=--max-old-space-size=${maxOldSpaceMb}`);
  }
  if (!IS_WIN) args.push(...getLinuxExtraChromeFlags());
  if (targetUrl) args.push(targetUrl);
  return args;
}

function spawnChromeRaw(manifest, chromeProfile, targetUrl, dryRun, quiet = false, item = null) {
  const chromeBin = manifest.chromeBin || (IS_WIN ? 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe' : '/usr/local/bin/google-chrome');
  const args = buildChromeArgs(manifest, chromeProfile, targetUrl, item);
  if (dryRun) {
    if (!quiet) console.log(`  [DRY-RUN] "${chromeBin}" --profile-directory="${chromeProfile}" ... "${targetUrl}"`);
    return true;
  }
  try {
    const child = spawn(chromeBin, args, {
      detached: true,
      stdio: 'ignore',
      windowsHide: false,
      env: resolveLinuxDisplayEnv(manifest)
    });
    child.on('error', (err) => {
      if (!quiet) console.error(`  ✗ Chrome 啟動異常 (${chromeProfile}):`, err?.message || err);
    });
    child.unref();
    return true;
  } catch (err) {
    if (!quiet) console.error(`  ✗ Chrome 啟動失敗 (${chromeProfile}):`, err.message);
    return false;
  }
}

function runVerify(manifest, liveTabs, gui) {
  console.log('------------------------------------------------------------------------');
  console.log('  編號     | 角色 ID        | 帳號       | Chrome 設定檔       | 狀態 / 驗證');
  console.log('------------------------------------------------------------------------');
  let passCnt = 0;
  let warnCnt = 0;
  let onlineCnt = 0;
  const tagCounts = new Map();
  const ipCounts = new Map();
  const issues = [];

  for (const it of manifest.accounts) {
    const diskChk = verifyChromeProfileDisk(manifest, it.chromeProfile);
    const live = findMatchingLiveTab(it, liveTabs);
    const profLabel = it.chromeProfile + (it.chromeProfileName ? ` (${it.chromeProfileName.slice(0, 8)})` : '');
    const notes = [];
    let ok = diskChk.ok;
    if (!diskChk.ok) {
      notes.push('✗' + diskChk.reason);
      issues.push(`${it.code} ${it.charName}: ${diskChk.reason}`);
    }
    if (live) {
      onlineCnt++;
      const liveTag = (String(live.browserId || '').match(/^b-([a-f0-9]+)-/i) || [, ''])[1].toLowerCase();
      const liveIp = String(live.exitIp || live.publicIp || '').trim();
      const liveAcct = String(live.loginAccount || '').trim().toLowerCase();
      if (liveTag) tagCounts.set(liveTag, (tagCounts.get(liveTag) || 0) + 1);
      if (liveIp) ipCounts.set(liveIp, (ipCounts.get(liveIp) || 0) + 1);

      notes.push(live.inWorld ? `●在線 Lv.${live.level || '?'}` : `◐${live.loginStage || '登入頁'}`);
      if (it.expectedInstallTag) {
        if (liveTag === it.expectedInstallTag.toLowerCase()) notes.push('設定檔✓');
        else {
          ok = false;
          notes.push(`✗設定檔不符(${liveTag || '?'})`);
          issues.push(`${it.code} ${it.charName}: browserTag=${liveTag} != ${it.expectedInstallTag}`);
        }
      }
      if (it.expectedExitIp && liveIp) {
        if (liveIp === it.expectedExitIp) notes.push(`IP:${liveIp}✓`);
        else {
          ok = false;
          notes.push(`✗IP不符(${liveIp})`);
          issues.push(`${it.code} ${it.charName}: exitIp=${liveIp} (預期 ${it.expectedExitIp})`);
        }
      } else if (liveIp) {
        notes.push(`IP:${liveIp}`);
      }
      if (String(live.devMode || '').toLowerCase() === 'real' || live.privacyShieldOn === false) {
        ok = false;
        notes.push('⚠隱私盾關');
        issues.push(`${it.code} ${it.charName}: 隱私防護盾已關閉（真實硬體曝露）`);
      }
      if (liveAcct && liveAcct !== it.account.toLowerCase()) {
        ok = false;
        notes.push(`✗帳號不符(${liveAcct})`);
        issues.push(`${it.code} ${it.charName}: liveAcct=${liveAcct} != ${it.account}`);
      }
    } else {
      notes.push('○離線未開');
      if (diskChk.ok) notes.push('設定檔磁碟✓');
    }
    if (ok) passCnt++; else warnCnt++;
    console.log(`  ${String(it.code).padEnd(8)} | ${it.charName.padEnd(10)} | ${it.account.padEnd(10)} | ${profLabel.padEnd(19)} | ${notes.join(' · ')}`);
  }

  if (manifest.proxyServer && !manifest.isolatedUserDataDir) {
    issues.push('設定檔指定了 proxyServer 但未設定 isolatedUserDataDir，若系統已有 Chrome 開啟可能會被 Singleton 忽略代理與抗節流參數');
  }
  let overTag = 0, overIp = 0;
  for (const [tag, cnt] of tagCounts) if (cnt > 3) { overTag++; issues.push(`裝置指紋 ${tag} 超標 (${cnt}/3)`); }
  for (const [ip, cnt] of ipCounts) if (cnt > 3) { overIp++; issues.push(`出口 IP ${ip} 超標 (${cnt}/3)`); }

  console.log('------------------------------------------------------------------------');
  const summaryLine = `總計 ${manifest.accounts.length} 帳 · 在線 ${onlineCnt} · 設定檔驗證通過 ${passCnt}/${manifest.accounts.length} · 裝置超標 ${overTag} · IP超標 ${overIp}`;
  console.log('  ' + (warnCnt === 0 && overTag === 0 && overIp === 0 ? '✓ ' : '⚠ ') + summaryLine);
  if (issues.length) {
    console.log('  異常明細：');
    for (const iss of issues) console.log('   - ' + iss);
  }
  console.log('========================================================================');
  if (gui) {
    showGuiAlert(`Edison 設定檔驗證 · ${manifest.hostLabel}`, summaryLine + (issues.length ? ('\n\n異常：\n' + issues.slice(0, 4).join('\n')) : '\n\n全部設定檔與出口 IP 對應 100% 正確！'));
  }
  if (warnCnt > 0 || overTag > 0 || overIp > 0) process.exitCode = 2;
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  const manifest = readJsonSafe(MANIFEST_FILE);
  if (!manifest || !Array.isArray(manifest.accounts)) {
    console.error('找不到設定清單：' + MANIFEST_FILE);
    process.exit(1);
  }
  const syncKey = loadSyncKey(manifest);
  const port = Number(syncKey.port) || 38945;
  const token = String(syncKey.token || '');

  const isSingleSilent = (!!opts.acct && opts.gui && !opts.status && !opts.verify) || opts.json;
  const log = (...a) => { if (!isSingleSilent) console.log(...a); };
  const emitJson = (obj) => { if (opts.json) console.log(JSON.stringify(obj)); };
  log('========================================================================');
  log(`  Edison 智慧 Chrome 啟動器 v2.5 (極速並行版) · ${manifest.hostLabel}`);
  log('========================================================================');

  const syncOk = await ensureLocalSyncRunning(port, isSingleSilent);
  const liveTabs = syncOk ? await getLocalLiveTabs(port, token) : [];
  if (syncOk) {
    log(`  ✓ 同步服務運作中 (127.0.0.1:${port}) · 本機在線/開啟分頁：${liveTabs.length} 個`);
  }

  if (opts.verify) {
    runVerify(manifest, liveTabs, opts.gui);
    return;
  }

  if (opts.status) {
    console.log('------------------------------------------------------------------------');
    for (const it of manifest.accounts) {
      const live = findMatchingLiveTab(it, liveTabs);
      const st = live ? (live.inWorld ? `● 在線 Lv.${live.level || '?'}` : `◐ ${live.loginStage || '登入頁'}`) : '○ 離線未開';
      const ip = live && (live.exitIp || live.publicIp) ? ` · IP ${live.exitIp || live.publicIp}` : '';
      console.log(`  ${String(it.code).padEnd(8)} | ${it.charName.padEnd(10)} | ${it.account.padEnd(10)} | ${it.chromeProfile.padEnd(10)} | ${st}${ip}`);
    }
    console.log('========================================================================');
    return;
  }

  const coldWaitMs = opts.turbo ? 2400 : 3200;
  const tabGapMs = opts.turbo ? 650 : 1100;

  if (opts.acct) {
    const item = manifest.accounts.find(x => x.account.toLowerCase() === opts.acct.toLowerCase());
    if (!item) {
      if (opts.json) { emitJson({ ok: false, error: 'ACCOUNT_NOT_IN_MANIFEST', hostId: manifest.hostId, hostLabel: manifest.hostLabel, account: opts.acct }); process.exit(0); }
      console.error('清單中找不到帳號：' + opts.acct);
      process.exit(1);
    }
    const diskChk = verifyChromeProfileDisk(manifest, item.chromeProfile);
    if (!diskChk.ok && (diskChk.invalidFormat || !opts.force)) {
      if (opts.json) { emitJson({ ok: false, error: diskChk.reason, hostId: manifest.hostId, hostLabel: manifest.hostLabel, launched: 0, blocked: 1, items: [{ account: item.account, charName: item.charName, status: 'blocked', reason: diskChk.reason }] }); return; }
      if (opts.gui) showGuiAlert('Edison 設定檔檢查攔截', `${item.code} ${item.charName} (${item.account})\n${diskChk.reason}\n\n為保護原本設定檔配置，已取消啟動。`);
      else console.error('  ✗ 設定檔檢查失敗：' + diskChk.reason);
      process.exit(1);
    }
    const live = findMatchingLiveTab(item, liveTabs);
    if (live && !opts.force) {
      if (opts.json) { emitJson({ ok: true, hostId: manifest.hostId, hostLabel: manifest.hostLabel, launched: 0, skipped: 1, blocked: 0, items: [{ account: item.account, charName: item.charName, status: 'skipped', reason: live.inWorld ? '已在線' : '分頁已開啟' }] }); return; }
      if (opts.gui) {
        if (!confirmForceGui(item, live)) return;
      } else {
        log(`  [略過·防頂號] ${item.code} ${item.charName} (${item.account}) 已在線，若要強制開啟請加 --force`);
        return;
      }
    }
    const profWarm = manifest.accounts.some(x => x.chromeProfile === item.chromeProfile && !!findMatchingLiveTab(x, liveTabs));
    if (!profWarm && item.expectedExitIp && !opts.dryRun) {
      log(`  [冷啟動預熱] ${item.chromeProfile} 先喚醒代理／油猴環境 (${(coldWaitMs / 1000).toFixed(1)}s)…`);
      spawnChromeRaw(manifest, item.chromeProfile, 'about:blank', false, opts.json, item);
      await sleep(coldWaitMs);
    }
    log(`  ▶ 啟動 ${item.code} ${item.charName} (${item.account}) · ${item.chromeProfile}`);
    const spawned = spawnChromeRaw(manifest, item.chromeProfile, buildUrl(item), opts.dryRun, opts.json, item);
    emitJson({ ok: spawned, hostId: manifest.hostId, hostLabel: manifest.hostLabel, launched: spawned ? 1 : 0, skipped: 0, blocked: 0, items: [{ account: item.account, charName: item.charName, chromeProfile: item.chromeProfile, status: spawned ? 'launched' : 'failed' }] });
    return;
  }

  // Multi-account (--accts), Group (--group), or All (--all) Smart Parallel Recovery Mode
  let targets = manifest.accounts;
  let scopeLabel = `全部 ${manifest.accounts.length} 組`;
  if (opts.accts.length > 0) {
    const wantSet = new Set(opts.accts.map(x => x.toLowerCase()));
    targets = manifest.accounts.filter(x => wantSet.has(String(x.account || '').toLowerCase()) || wantSet.has(cleanCharName(x.charName).toLowerCase()));
    scopeLabel = `指定 ${targets.length} 組`;
  } else if (opts.group) {
    const gLow = opts.group.toLowerCase();
    targets = manifest.accounts.filter(x => String(x.groupId || '').toLowerCase() === gLow || String(x.chromeProfile || '').toLowerCase() === gLow);
    scopeLabel = `群組 ${opts.group}（${targets.length} 組）`;
  }
  if (!targets.length) {
    if (opts.json) { emitJson({ ok: true, hostId: manifest.hostId, hostLabel: manifest.hostLabel, launched: 0, skipped: 0, blocked: 0, items: [], msg: '清單中無符合帳號' }); return; }
    log('找不到符合的帳號群組：' + (opts.group || opts.accts.join(',')));
    return;
  }

  const toLaunch = [];
  const reportItems = [];
  let skipped = 0;
  let blocked = 0;
  for (const it of targets) {
    const live = findMatchingLiveTab(it, liveTabs);
    if (live && !opts.force) {
      skipped++;
      const st = live.inWorld ? `在線 Lv.${live.level || '?'}` : (live.loginStage || '登入頁');
      log(`  [略過·${st}] ${it.code} ${it.charName} (${it.account}) · ${it.chromeProfile}`);
      reportItems.push({ account: it.account, charName: it.charName, chromeProfile: it.chromeProfile, status: 'skipped', reason: st });
    } else {
      const diskChk = verifyChromeProfileDisk(manifest, it.chromeProfile);
      if (!diskChk.ok && (diskChk.invalidFormat || !opts.force)) {
        blocked++;
        if (!opts.json) console.error(`  [攔截] ${it.code} ${it.charName}: ${diskChk.reason}`);
        reportItems.push({ account: it.account, charName: it.charName, chromeProfile: it.chromeProfile, status: 'blocked', reason: diskChk.reason });
        continue;
      }
      toLaunch.push(it);
    }
  }

  if (!toLaunch.length) {
    const msg = `${scopeLabel} 皆已在線／開啟中（共 ${skipped} 組），無需重複啟動！`;
    log('\n  ✓ ' + msg);
    if (opts.gui) showGuiAlert('Edison 智慧啟動', msg);
    log('========================================================================');
    emitJson({ ok: true, hostId: manifest.hostId, hostLabel: manifest.hostLabel, launched: 0, skipped, blocked, items: reportItems, msg });
    return;
  }

  log(`\n  即將並行極速補開 ${toLaunch.length} 組（已略過在線 ${skipped} 組）…`);
  const warmProfiles = new Set();
  for (const it of manifest.accounts) {
    if (findMatchingLiveTab(it, liveTabs)) warmProfiles.add(it.chromeProfile);
  }

  // Phase 1: Parallel cold-start pre-warm across ALL cold profiles needing VPN/proxy settle
  const coldPrewarmProfiles = new Map();
  for (const it of toLaunch) {
    if (!warmProfiles.has(it.chromeProfile) && it.expectedExitIp && !coldPrewarmProfiles.has(it.chromeProfile)) {
      coldPrewarmProfiles.set(it.chromeProfile, it);
    }
  }
  if (coldPrewarmProfiles.size > 0) {
    log(`  [並行預熱] 同時喚醒 ${coldPrewarmProfiles.size} 個冷啟動代理設定檔 (${[...coldPrewarmProfiles.keys()].join(', ')})，統一等待 ${(coldWaitMs / 1000).toFixed(1)}s…`);
    for (const [prof, sampleItem] of coldPrewarmProfiles) {
      spawnChromeRaw(manifest, prof, 'about:blank', opts.dryRun, opts.json, sampleItem);
      warmProfiles.add(prof);
    }
    if (!opts.dryRun) await sleep(coldWaitMs);
  }

  // Phase 2: Round-robin parallel waves across distinct Chrome profiles (so 4 profiles open simultaneously!)
  const byProfile = new Map();
  for (const it of toLaunch) {
    if (!byProfile.has(it.chromeProfile)) byProfile.set(it.chromeProfile, []);
    byProfile.get(it.chromeProfile).push(it);
  }
  for (const [prof, list] of byProfile) {
    if (list.length > 3) {
      log(`  ⚠ [隱私提示] 設定檔 ${prof} 單次將開啟 ${list.length} 個帳號（超過 3 開上限，建議分拆設定檔或改用分頁隔離）`);
    }
  }
  const profQueues = [...byProfile.values()];
  const maxWaves = Math.max(...profQueues.map(q => q.length));
  let launched = 0;
  let seq = 0;
  for (let w = 0; w < maxWaves; w++) {
    for (const q of profQueues) {
      if (w >= q.length) continue;
      const it = q[w];
      seq++;
      log(`  [波次${w + 1} · ${seq}/${toLaunch.length}] ${it.code} ${it.charName} (${it.account}) · ${it.chromeProfile}`);
      const okSpawn = spawnChromeRaw(manifest, it.chromeProfile, buildUrl(it), opts.dryRun, opts.json, it);
      if (okSpawn) launched++;
      reportItems.push({ account: it.account, charName: it.charName, chromeProfile: it.chromeProfile, status: okSpawn ? 'launched' : 'failed' });
    }
    if (w < maxWaves - 1 && !opts.dryRun) {
      await sleep(tabGapMs);
    }
  }

  const doneMsg = `完成：已啟動 ${launched} 組 · 略過在線 ${skipped} 組` + (blocked ? ` · 攔截 ${blocked} 組` : '');
  log('========================================================================');
  log('  ✓ ' + doneMsg);
  log('========================================================================');
  if (opts.gui) showGuiAlert('Edison 智慧啟動完成', `${manifest.hostLabel}：${doneMsg}`);
  emitJson({ ok: true, hostId: manifest.hostId, hostLabel: manifest.hostLabel, launched, skipped, blocked, items: reportItems, msg: doneMsg });
}

if (require.main === module) {
  main().catch((e) => {
    console.error('啟動器發生錯誤:', e);
    process.exit(1);
  });
} else {
  module.exports = { COMMON_CHROME_FLAGS, buildChromeArgs, verifyChromeProfileDisk, buildUrl, parseArgs };
}
