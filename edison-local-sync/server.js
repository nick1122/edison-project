'use strict';

const http = require('http');
const https = require('https');
const net = require('net');
const os = require('os');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const zlib = require('zlib');
const childProcess = require('child_process');
const aiEngine = require('./ai-engine');
const spotRuntime = require('./spot-runtime');
const { createMonitorLog } = require('./monitor-log');
const zhCollator = new Intl.Collator('zh-Hant');
let atomicWriteSeq = 0;
const lastBackupAtByPrefix = new Map();
const BACKUP_MIN_GAP_MS = 60000;
const syncSleepBuf = new Int32Array(new SharedArrayBuffer(4));
function syncSleepMs(ms) {
  try { Atomics.wait(syncSleepBuf, 0, 0, Math.max(1, Math.min(500, ms))); } catch (_) {}
}

const ROOT_DIR = __dirname;
const PROJECT_DIR = path.resolve(ROOT_DIR, '..');
const DEFAULT_LATEST_SCRIPT = path.join(PROJECT_DIR, 'Edison修改器-latest.user.js');
const DEFAULT_LOADER_SCRIPT = path.join(PROJECT_DIR, 'Edison修改器-本機自動載入殼.user.js');
const DATA_DIR = process.env.EDISON_SYNC_DATA_DIR ? path.resolve(process.env.EDISON_SYNC_DATA_DIR) : path.join(ROOT_DIR, 'data');
const BACKUP_DIR = path.join(DATA_DIR, 'backups');
const KEY_FILE = path.join(DATA_DIR, 'sync-key.json');
const CONFIG_JS_FILE = path.join(DATA_DIR, 'local-sync-config.js');
const PROFILES_FILE = path.join(DATA_DIR, 'profiles.json');
const SECRETS_FILE = path.join(DATA_DIR, 'secrets.enc.json');
const DEFAULT_PROFILE_NAME = '預設共用';
const PROFILE_LIMIT = 40;
const TOMBSTONE_TTL_MS = 30 * 24 * 3600 * 1000;
const MAX_BACKUPS = 8;
const MAX_BODY_BYTES = 12 * 1024 * 1024;
const HOST = '127.0.0.1';
const PORT = Math.max(1024, Math.min(65535, Number(process.env.EDISON_SYNC_PORT) || 38945));

// An omitted scope is meaningful for some bulk operations. An explicitly
// empty selection never grants permission to expand to every tab.
function monitorScopeError(targets, { required = false, filters = false } = {}) {
  if (targets === undefined && !required) return null;
  if (targets === 'all' || (filters && (targets === 'outdated' || targets === 'stale'))) return null;
  if (!Array.isArray(targets)) return { ok: false, error: 'INVALID_TARGETS', msg: '角色範圍格式不正確' };
  if (!targets.some(id => typeof id === 'string' && id.trim())) {
    return { ok: false, error: 'NO_TARGETS', msg: '清單沒有有效的角色，未派送指令' };
  }
  return null;
}

function monitorBodyScopeError(body, { legacyNull = false } = {}) {
  if (body == null || typeof body !== 'object' || Array.isArray(body)) {
    return { ok: false, error: 'INVALID_BODY', msg: '請提供指令與角色範圍' };
  }
  // Some existing clients encode an omitted selector as null, never as [].
  return monitorScopeError(legacyNull ? body.targets ?? undefined : body.targets);
}

// A dropped response from a mutating POST is not evidence that the command
// was not delivered. Only retry failures before the connection was made.
function controlConnectFailed(err) {
  const cause = err?.cause || err;
  return ['ECONNREFUSED', 'ENETUNREACH', 'EHOSTUNREACH', 'ENOTFOUND', 'EAI_AGAIN', 'UND_ERR_CONNECT_TIMEOUT'].includes(cause?.code)
    || (cause?.code === 'ETIMEDOUT' && cause?.syscall === 'connect');
}

// A selected tab list limits the scope. It does not by itself authorize
// restarting healthy walkers, earlier cancellations or a replacement mission.
function moveRetryAllowed(member, mode) {
  if (!member || member.status === 'arrived' || member.status === 'self') return false;
  if (mode == null) return true; // legacy requests and individual manual retries
  if (member.status === 'queued') return false;
  if (mode === 'pk-skipped') return member.code === 'pk-skipped';
  return mode === 'retryable' && member.retryable === true &&
    !['pk', 'pk-skipped', 'cancelled', 'dead', 'offline', 'reconnecting', 'not-in-world'].includes(member.code);
}

function retainMoveBudget(previous, next) {
  if (previous) {
    next.autoRetryCount = previous.autoRetryCount || 0;
    next.lastAutoRetryAt = previous.lastAutoRetryAt || 0;
    next.autoKickCount = previous.autoKickCount || 0;
    next.lastAutoKickAt = previous.lastAutoKickAt || 0;
  }
  return next;
}

function classifyMoveAllMovingState(c, m, { dueAt = 0, now = Date.now(), curLoc = '', dist = null, defaultCat = '' } = {}) {
  const debList = Array.isArray(c?.debuffs) ? c.debuffs : [];
  const ccHit = debList.find(d => /麻痺|衝暈|冰凍|沉睡|束縛|木乃伊/.test(String(d || '')));
  const stageName = String(c?.groupHuntStage || '');
  let detail = c?.groupHuntStatus || ('目前在 ' + curLoc + (dist != null ? (' · 剩 ' + dist + ' 格') : ''));
  let category = defaultCat || ('🧭 ' + stageName);
  const isLoadingWait = /等待載圖|地圖載入中|切圖同步|等待切圖確認|傳點目的地衝突/.test(detail);
  const isReviveWait = stageName === 'reviving' || /自動復活|等待回血|復活回城/.test(detail);
  const isWarpOrSettle = stageName === 'warp' || /-warp$/.test(stageName) || stageName === 'settle' || /-settle$/.test(stageName);
  const isYieldWait = /避讓|等待行人|等待通道|等待當前動作/.test(detail);
  const moveClockBase = Math.max(Number(m?.lastMovedAt) || 0, Number(dueAt) || 0, Number(m?.ackAt) || 0);
  const stalledSec = Math.max(0, Math.round((now - moveClockBase) / 1000));
  const stallLimitSec = String(c?.tabId || '').startsWith('remote:') ? 28 : 25;
  let stalled = false;
  let resetMovedAt = false;
  if (ccHit || /異常狀態|等待解除/.test(detail)) {
    category = '⚡ 異常受控中';
    if (!/異常狀態|等待解除/.test(detail)) detail = '受「' + ccHit + '」控制暫無法移動 · ' + detail;
    resetMovedAt = true;
  } else if (/保命逃生/.test(detail)) {
    category = '🛡 保命暫停';
    resetMovedAt = true;
  } else if (isLoadingWait) {
    category = '🗺 載圖同步中';
    resetMovedAt = true;
  } else if (isReviveWait || c?.walking || isYieldWait) {
    resetMovedAt = true;
  } else if (isWarpOrSettle && stalledSec < 35) {
    // Normal warp/settle transitions are not movement stalls.
  } else if (stalledSec >= stallLimitSec) {
    stalled = true;
    category = '⚠ 移動停滯 ' + stalledSec + 's';
    detail = '原地停滯 ' + stalledSec + 's（' + curLoc + (dist != null ? (' · 距 ' + dist + ' 格') : '') + '）· ' + detail;
  }
  return { category, detail, stalled, stalledSec, resetMovedAt };
}

function shouldMarkMoveAllArrivedFromAck(autoMode, detail) {
  const text = String(detail || '');
  if (!/✓\s*已抵達|已抵達/.test(text)) return false;
  const reqAuto = String(autoMode || 'none');
  if (reqAuto === 'none') return true;
  if (/啟動.*AUTO.*中|驗證中|驗證重試中/.test(text)) return false;
  if (reqAuto === 'game') return /並確認遊戲\s*AUTO\s*運行中/.test(text);
  if (reqAuto === 'edison') return /並啟動修改器\s*AUTO|並確認修改器\s*AUTO\s*運行中/.test(text);
  return false;
}

// Only a definite "endpoint absent" permits falling back from a scoped
// merge to single-profile writes. Never replay an unknown or partial result.
async function deliverSpotSettings(post, route, payload) {
  const first = await post(route, payload);
  if (first.ok || ![404,405].includes(first.status) || route !== '/api/monitor/char-spots/import' ||
      payload.merge !== true || payload.config || payload.plans || !payload.spots || Array.isArray(payload.spots)) return first;
  const entries = Object.entries(payload.spots);
  if (!entries.length || entries.some(([key, value]) => !key.trim() || !value || typeof value !== 'object' ||
      Array.isArray(value) || (value.charKey && value.charKey !== key))) return first;
  let completed = 0;
  for (const [charKey, profile] of entries) {
    const r = await post('/api/monitor/char-spots/set', {
      ...profile, charKey, resetState: false, dispatchNow: false, enableGuard: false, remove: false, clear: false
    });
    if (!r.ok) return { ...r, legacy: true, completed };
    completed++;
  }
  return { ok: true, legacy: true, completed };
}

// Compact frames are negotiated only by direct bridge peers. The heavy
// revisions and the row baseline are committed by the same socket write.
const bridgeHeavyKeys = new Set(['bagInv', 'nativeAuto', 'petState', 'autoLootItems']);
function compactBridgeRows(rows, sent, next) {
  return rows.map(row => {
    const state = next.get(row.tabId);
    if (!state) return row;
    const old = sent.get(row.tabId);
    const base = old?.epoch === state.epoch && old?.wireKey === row.charKey ? old : null;
    const keys = Object.create(null);
    const patch = { tabId: row.tabId, charKey: row.charKey, _omit: row._omit || 0 };
    for (const key of Object.keys(row)) {
      const val = row[key];
      if (key === '_omit' || val === undefined) continue;
      if (bridgeHeavyKeys.has(key)) { patch[key] = val; continue; }
      const sig = val && typeof val === 'object' ? JSON.stringify(val) : val;
      // Retain a type tag for JSON strings such as "[]" versus real arrays.
      keys[key] = typeof val === 'string' ? ':' + val : sig;
      if (base?.wireFields?.[key] !== keys[key]) patch[key] = val;
    }
    state.wireFields = keys;
    state.wireKey = row.charKey;
    state.wireSeq = (base?.wireSeq || 0) + 1;
    if (!base?.wireSeq) return { ...row, _rev: 1 };
    const drop = Object.keys(base.wireFields).filter(k => !(k in keys));
    if (drop.length) patch._drop = drop;
    patch._base = base.wireSeq;
    patch._rev = state.wireSeq;
    return patch;
  });
}

function expandBridgeRow(row, prev) {
  if (!Number.isSafeInteger(row._rev) || row._rev <= 0) return null;
  if (row._base === undefined) return row._rev === 1 ? row : null;
  if (!prev?.light || row._base !== prev.rev || row._base + 1 !== row._rev ||
      row.charKey !== prev.light.charKey || row.tabId !== prev.light.tabId) return null;
  const expanded = { ...prev.light, ...row };
  if (row._drop !== undefined) {
    if (!Array.isArray(row._drop)) return null;
    for (const key of row._drop) {
      if (typeof key !== 'string' || key === 'tabId' || key === 'charKey' || key.startsWith('_')) return null;
      delete expanded[key];
    }
  }
  return expanded;
}

// Dispatched recoveries can wait behind commands for another tab. Bind them
// to a verified live identity, and let the page recheck it at execution.
function recoveryTarget(tab, acct, shortcut = false) {
  const allowedStages = shortcut
    ? ['login-screen', 'idle', 'char-select', 'error', 'maint']
    : ['login-screen', 'idle', 'char-select', 'error'];
  if (!tab || !acct || acct.enabled === false || acct.autoLoginOn === false ||
      !tab.controlCapable || tab.inWorld || tab.reconnecting || tab.pkEnabled ||
      tab.stale || tab.online === false || tab.loginManualPause || tab.loginBlocked ||
      tab.loginKicked || tab.loginRetryInSec > 0 || tab.loginQueuePos >= 0 ||
      !allowedStages.includes(tab.loginStage)) return null;
  if (!shortcut && (!tab.loginAutoOn || tab.online !== true)) return null;
  const account = String(tab.loginAccount || '').trim();
  const server = String(tab.server || '').trim().toLowerCase();
  if (!account || !server || account.toLowerCase() !== String(acct.account || '').trim().toLowerCase() ||
      (acct.server && String(acct.server).toLowerCase() !== server)) return null;
  if (acct.charName && tab.loginCharName && acct.charName !== tab.loginCharName) return null;
  const prefix = tab.remoteNodeId ? 'remote:' + tab.remoteNodeId + ':' : '';
  const id = String(tab.tabId || '');
  if (!id.startsWith(prefix) || !id.slice(prefix.length) || id.slice(prefix.length).startsWith('remote:')) return null;
  return { autoRecovery: true, account, server, targetTabId: id.slice(prefix.length),
    charName: acct.charName || tab.loginCharName || '' };
}

function makePaths(baseDataDir) {
  const dataDir = baseDataDir || DATA_DIR;
  return {
    dataDir,
    backupDir: path.join(dataDir, 'backups'),
    keyFile: path.join(dataDir, 'sync-key.json'),
    configJsFile: path.join(dataDir, 'local-sync-config.js'),
    profilesFile: path.join(dataDir, 'profiles.json'),
    secretsFile: path.join(dataDir, 'secrets.enc.json')
  };
}

function ensureDirs(p = makePaths()) {
  fs.mkdirSync(p.dataDir, { recursive: true });
  fs.mkdirSync(p.backupDir, { recursive: true });
}

function atomicWriteFile(filePath, content) {
  const rand = crypto.randomBytes(3).toString('hex');
  const tmpPath = filePath + '.' + process.pid + '.' + (++atomicWriteSeq) + '.' + rand + '.tmp';
  let fd = null;
  try {
    fd = fs.openSync(tmpPath, 'w', 0o600);
    fs.writeFileSync(fd, content, 'utf8');
    try { fs.fsyncSync(fd); } catch (_) {}
    fs.closeSync(fd);
    fd = null;
    const retryCodes = new Set(['EPERM', 'EBUSY', 'EACCES']);
    let lastErr = null;
    for (let attempt = 0; attempt < 7; attempt++) {
      try {
        fs.renameSync(tmpPath, filePath);
        return;
      } catch (err) {
        lastErr = err;
        if (!err || !retryCodes.has(err.code) || attempt === 6) throw err;
        syncSleepMs(15 * (attempt + 1));
      }
    }
    if (lastErr) throw lastErr;
  } catch (err) {
    if (fd !== null) { try { fs.closeSync(fd); } catch (_) {} }
    try { if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath); } catch (_) {}
    throw err;
  }
}

function rotateBackups(srcFile, prefix, backupDir = BACKUP_DIR) {
  if (!fs.existsSync(srcFile)) return;
  const now = Date.now();
  const prevAt = lastBackupAtByPrefix.get(prefix) || 0;
  if ((now - prevAt) < BACKUP_MIN_GAP_MS) return;
  lastBackupAtByPrefix.set(prefix, now);
  try {
    const stamp = new Date(now).toISOString().replace(/[:.]/g, '-');
    const dst = path.join(backupDir, prefix + '-' + stamp + '.json');
    fs.copyFileSync(srcFile, dst);
    const corruptPrefix = prefix + '-corrupt-';
    const files = fs.readdirSync(backupDir)
      .filter(f => f.startsWith(prefix + '-') && !f.startsWith(corruptPrefix) && f.endsWith('.json'))
      .sort();
    while (files.length > MAX_BACKUPS) {
      const old = files.shift();
      try { fs.unlinkSync(path.join(backupDir, old)); } catch (_) {}
    }
  } catch (_) {}
}

function loadOrCreateKeys(p = makePaths()) {
  ensureDirs(p);
  let keyData = null;
  let needSaveKeys = false;
  if (fs.existsSync(p.keyFile)) {
    try {
      const parsed = JSON.parse(fs.readFileSync(p.keyFile, 'utf8'));
      if (
        parsed &&
        typeof parsed.token === 'string' && /^[0-9a-f]{64}$/i.test(parsed.token) &&
        typeof parsed.encKey === 'string' && /^[0-9a-f]{64}$/i.test(parsed.encKey)
      ) {
        const hasMonTk = typeof parsed.monitorToken === 'string' && /^[0-9a-f]{64}$/i.test(parsed.monitorToken);
        if (!hasMonTk) needSaveKeys = true;
        keyData = {
          token: parsed.token.toLowerCase(),
          encKey: parsed.encKey.toLowerCase(),
          monitorToken: hasMonTk ? parsed.monitorToken.toLowerCase() : crypto.randomBytes(32).toString('hex'),
          port: Number(parsed.port) || PORT,
          createdAt: parsed.createdAt || new Date().toISOString()
        };
      } else {
        throw new Error('SYNC_KEY_INVALID_SCHEMA');
      }
    } catch (err) {
      const corruptCopy = p.keyFile + '.corrupt.' + Date.now();
      try { fs.copyFileSync(p.keyFile, corruptCopy); } catch (_) {}
      throw new Error('拒絕自動覆寫既有 sync-key.json（避免既有加密密碼檔永久失效），請檢查 ' + p.keyFile + '（已備份至 ' + corruptCopy + '）：' + (err?.message || err));
    }
  }
  if (!keyData) {
    keyData = {
      token: crypto.randomBytes(32).toString('hex'),
      encKey: crypto.randomBytes(32).toString('hex'),
      monitorToken: crypto.randomBytes(32).toString('hex'),
      port: PORT,
      createdAt: new Date().toISOString()
    };
    needSaveKeys = true;
  }
  if (needSaveKeys) {
    atomicWriteFile(p.keyFile, JSON.stringify(keyData, null, 2));
  }
  const url = 'http://' + HOST + ':' + (keyData.port || PORT);
  const cfgJs =
    '// Auto-generated by Edison Local Sync Server (sandbox-private; never attached to page window)\n' +
    'var __EDISON_LOCAL_SYNC_CFG = ' + JSON.stringify({
      url,
      token: keyData.token,
      enabled: true,
      syncSecrets: true
    }) + ';\n';
  let needWriteCfg = true;
  try {
    if (fs.existsSync(p.configJsFile) && fs.readFileSync(p.configJsFile, 'utf8') === cfgJs) {
      needWriteCfg = false;
    }
  } catch (_) {}
  if (needWriteCfg) atomicWriteFile(p.configJsFile, cfgJs);
  return { ...keyData, url };
}

function encryptJson(obj, encKeyHex) {
  const key = Buffer.from(encKeyHex, 'hex');
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const plain = Buffer.from(JSON.stringify(obj), 'utf8');
  const ct = Buffer.concat([cipher.update(plain), cipher.final()]);
  const tag = cipher.getAuthTag();
  return {
    v: 1,
    alg: 'aes-256-gcm',
    iv: iv.toString('hex'),
    tag: tag.toString('hex'),
    ct: ct.toString('base64')
  };
}

function decryptJson(envelope, encKeyHex) {
  if (!envelope || envelope.v !== 1 || envelope.alg !== 'aes-256-gcm') return null;
  const key = Buffer.from(encKeyHex, 'hex');
  const iv = Buffer.from(String(envelope.iv || ''), 'hex');
  const tag = Buffer.from(String(envelope.tag || ''), 'hex');
  const ct = Buffer.from(String(envelope.ct || ''), 'base64');
  const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
  decipher.setAuthTag(tag);
  const plain = Buffer.concat([decipher.update(ct), decipher.final()]).toString('utf8');
  return JSON.parse(plain);
}

function emptyProfilesStore() {
  return {
    version: 1,
    rev: 0,
    updatedAt: 0,
    activeName: DEFAULT_PROFILE_NAME,
    autoSwitch: true,
    autoSwitchAt: 0,
    charBindings: {},
    charBindingTimes: {},
    profiles: {},
    deletedProfiles: {},
    sharedHuntBookmarks: { updatedAt: 0, items: [] }
  };
}

function emptySecretsStore() {
  return {
    version: 1,
    rev: 0,
    updatedAt: 0,
    profileSecrets: {},
    accountSecrets: {},
    fallbackSecret: { p: '', updatedAt: 0 },
    deletedSecrets: {}
  };
}

function quarantineCorruptFile(srcFile, prefix, backupDir = BACKUP_DIR) {
  if (!fs.existsSync(srcFile)) return '';
  try {
    fs.mkdirSync(backupDir, { recursive: true });
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    const dst = path.join(backupDir, prefix + '-corrupt-' + stamp + '.json');
    fs.copyFileSync(srcFile, dst);
    return dst;
  } catch (_) {
    return '';
  }
}

function isUnsafeObjKey(k) {
  return !k || k === '__proto__' || k === 'constructor' || k === 'prototype' || k === 'toString' || k === 'valueOf';
}

function loadProfilesFromDisk(profilesFile = PROFILES_FILE, backupDir = BACKUP_DIR) {
  if (!fs.existsSync(profilesFile)) return emptyProfilesStore();
  try {
    const parsed = JSON.parse(fs.readFileSync(profilesFile, 'utf8'));
    if (!parsed || typeof parsed !== 'object') throw new Error('NON_OBJECT_PROFILES');
    return {
      version: 1,
      rev: Number(parsed.rev) || 0,
      updatedAt: Number(parsed.updatedAt) || 0,
      activeName: typeof parsed.activeName === 'string' && parsed.activeName ? parsed.activeName : DEFAULT_PROFILE_NAME,
      autoSwitch: parsed.autoSwitch !== false,
      autoSwitchAt: Number(parsed.autoSwitchAt) || 0,
      charBindings: parsed.charBindings && typeof parsed.charBindings === 'object' ? { ...parsed.charBindings } : {},
      charBindingTimes: parsed.charBindingTimes && typeof parsed.charBindingTimes === 'object' ? { ...parsed.charBindingTimes } : {},
      profiles: parsed.profiles && typeof parsed.profiles === 'object' ? { ...parsed.profiles } : {},
      deletedProfiles: parsed.deletedProfiles && typeof parsed.deletedProfiles === 'object' ? { ...parsed.deletedProfiles } : {},
      sharedHuntBookmarks: parsed.sharedHuntBookmarks && typeof parsed.sharedHuntBookmarks === 'object'
        ? { updatedAt: Number(parsed.sharedHuntBookmarks.updatedAt) || 0, items: Array.isArray(parsed.sharedHuntBookmarks.items) ? parsed.sharedHuntBookmarks.items : [] }
        : { updatedAt: 0, items: [] }
    };
  } catch (err) {
    const qPath = quarantineCorruptFile(profilesFile, 'profiles', backupDir);
    console.error('[EdisonSync] Failed to read profiles.json:', err.message, qPath ? ('(quarantined -> ' + qPath + ')') : '');
    const empty = emptyProfilesStore();
    Object.defineProperty(empty, '_corruptOnDisk', { value: true, enumerable: false, configurable: true, writable: true });
    return empty;
  }
}

function loadSecretsFromDisk(encKeyHex, secretsFile = SECRETS_FILE, backupDir = BACKUP_DIR) {
  if (!fs.existsSync(secretsFile)) return emptySecretsStore();
  try {
    const env = JSON.parse(fs.readFileSync(secretsFile, 'utf8'));
    const parsed = decryptJson(env, encKeyHex);
    if (!parsed || typeof parsed !== 'object') throw new Error('NON_OBJECT_SECRETS');
    return {
      version: 1,
      rev: Number(parsed.rev) || 0,
      updatedAt: Number(parsed.updatedAt) || 0,
      profileSecrets: parsed.profileSecrets && typeof parsed.profileSecrets === 'object' ? { ...parsed.profileSecrets } : {},
      accountSecrets: parsed.accountSecrets && typeof parsed.accountSecrets === 'object' ? { ...parsed.accountSecrets } : {},
      fallbackSecret: parsed.fallbackSecret && typeof parsed.fallbackSecret === 'object'
        ? { p: String(parsed.fallbackSecret.p || ''), updatedAt: Number(parsed.fallbackSecret.updatedAt) || 0 }
        : { p: '', updatedAt: 0 },
      deletedSecrets: parsed.deletedSecrets && typeof parsed.deletedSecrets === 'object' ? { ...parsed.deletedSecrets } : {}
    };
  } catch (err) {
    const qPath = quarantineCorruptFile(secretsFile, 'secrets', backupDir);
    console.error('[EdisonSync] Failed to decrypt secrets.enc.json:', err.message, qPath ? ('(quarantined -> ' + qPath + ')') : '');
    const empty = emptySecretsStore();
    Object.defineProperty(empty, '_corruptOnDisk', { value: true, enumerable: false, configurable: true, writable: true });
    return empty;
  }
}

function pruneTombstones(map, refTime) {
  const out = Object.create(null);
  if (!map || typeof map !== 'object') return out;
  const cutoff = (Number(refTime) || Date.now()) - TOMBSTONE_TTL_MS;
  for (const [k, ts] of Object.entries(map)) {
    if (isUnsafeObjKey(k)) continue;
    const n = Number(ts) || 0;
    if (n > 0 && n >= cutoff) out[k] = n;
  }
  return out;
}

function computeEpochRef(now, ...maps) {
  let maxTs = 0;
  for (const m of maps) {
    if (!m || typeof m !== 'object') continue;
    for (const v of Object.values(m)) {
      const n = typeof v === 'number' ? v : Number(v?.updatedAt) || 0;
      if (n > maxTs) maxTs = n;
    }
  }
  return maxTs > 0 ? Math.min(now, maxTs) : now;
}

function mergeProfilesState(disk, incoming, now) {
  if (!incoming || typeof incoming !== 'object') return { state: disk, changed: false };
  const epochRef = computeEpochRef(now, disk.profiles, incoming.profiles, disk.deletedProfiles, incoming.deletedProfiles);
  const next = {
    version: 1,
    rev: disk.rev || 0,
    updatedAt: disk.updatedAt || 0,
    activeName: disk.activeName || DEFAULT_PROFILE_NAME,
    autoSwitch: disk.autoSwitch !== false,
    autoSwitchAt: Number(disk.autoSwitchAt) || 0,
    charBindings: Object.assign(Object.create(null), disk.charBindings || {}),
    charBindingTimes: Object.assign(Object.create(null), disk.charBindingTimes || {}),
    profiles: Object.assign(Object.create(null), disk.profiles || {}),
    deletedProfiles: pruneTombstones(disk.deletedProfiles, epochRef),
    sharedHuntBookmarks: {
      updatedAt: Number(disk.sharedHuntBookmarks?.updatedAt) || 0,
      items: Array.isArray(disk.sharedHuntBookmarks?.items) ? disk.sharedHuntBookmarks.items.slice() : []
    }
  };
  for (const k of Object.keys(next.charBindings)) if (isUnsafeObjKey(k)) delete next.charBindings[k];
  for (const k of Object.keys(next.charBindingTimes)) if (isUnsafeObjKey(k)) delete next.charBindingTimes[k];
  for (const k of Object.keys(next.profiles)) if (isUnsafeObjKey(k)) delete next.profiles[k];

  // Merge tombstones first (keep newest deletion time per profile)
  const incDel = pruneTombstones(incoming.deletedProfiles, epochRef);
  for (const [name, delAt] of Object.entries(incDel)) {
    if (isUnsafeObjKey(name) || name === DEFAULT_PROFILE_NAME) continue;
    if (delAt > (next.deletedProfiles[name] || 0)) {
      next.deletedProfiles[name] = delAt;
    }
  }

  // Detect shared profiles dynamically (default, named 共用/隊長/隊員, or bound to >=2 characters)
  const sharedProfSet = new Set([DEFAULT_PROFILE_NAME]);
  const bindCounts = Object.create(null);
  const countBindings = (map) => {
    if (!map || typeof map !== 'object') return;
    for (const [ch, prof] of Object.entries(map)) {
      if (isUnsafeObjKey(ch) || isUnsafeObjKey(prof) || !prof) continue;
      if (!bindCounts[prof]) bindCounts[prof] = new Set();
      bindCounts[prof].add(ch);
    }
  };
  countBindings(next.charBindings);
  countBindings(incoming.charBindings);
  for (const [prof, chSet] of Object.entries(bindCounts)) {
    if (chSet.size >= 2) sharedProfSet.add(prof);
  }
  const isSharedProfileName = (nm) => sharedProfSet.has(nm) || /共用|隊長|隊員/.test(String(nm || ''));

  // Merge profiles by updatedAt vs tombstone
  const incProfiles = incoming.profiles && typeof incoming.profiles === 'object' ? incoming.profiles : {};
  for (const [rawKey, entry] of Object.entries(incProfiles)) {
    if (!entry || typeof entry !== 'object') continue;
    const name = String(entry.name || rawKey || '').trim().slice(0, 48);
    if (isUnsafeObjKey(name)) continue;
    const incUpd = Number(entry.updatedAt) || 0;
    const delAt = Number(next.deletedProfiles[name]) || 0;
    if (name !== DEFAULT_PROFILE_NAME && delAt > incUpd) continue;
    const cur = next.profiles[name];
    const curUpd = Number(cur?.updatedAt) || 0;
    if (!cur || incUpd > curUpd) {
      const isSharedProf = isSharedProfileName(name);
      const cleanSettings = entry.settings && typeof entry.settings === 'object' ? { ...entry.settings } : {};
      if (isSharedProf) {
        if (cleanSettings.loginAccount) cleanSettings.loginAccount = '';
        if (cleanSettings.loginCharName) cleanSettings.loginCharName = '';
      }
      next.profiles[name] = {
        name,
        charName: isSharedProf ? '' : String(entry.charName || '').trim().slice(0, 48),
        account: isSharedProf ? '' : String(entry.account || '').trim().slice(0, 80),
        updatedAt: incUpd || now,
        settings: cleanSettings
      };
      if (delAt && incUpd >= delAt) delete next.deletedProfiles[name];
    }
  }

  // Enforce tombstones against existing disk profiles
  for (const [name, delAt] of Object.entries(next.deletedProfiles)) {
    if (name === DEFAULT_PROFILE_NAME) continue;
    const cur = next.profiles[name];
    if (cur && (Number(cur.updatedAt) || 0) < delAt) {
      delete next.profiles[name];
    }
  }

  // Cap profile count to PROFILE_LIMIT (evict oldest non-default)
  const pKeys = Object.keys(next.profiles);
  if (pKeys.length > PROFILE_LIMIT) {
    const evict = pKeys
      .filter(k => k !== DEFAULT_PROFILE_NAME && k !== next.activeName)
      .sort((a, b) => (Number(next.profiles[a]?.updatedAt) || 0) - (Number(next.profiles[b]?.updatedAt) || 0));
    for (const ek of evict) {
      if (Object.keys(next.profiles).length <= PROFILE_LIMIT) break;
      delete next.profiles[ek];
    }
  }

  // Merge charBindings (drop bindings pointing to deleted/missing profiles)
  const incBindings = incoming.charBindings && typeof incoming.charBindings === 'object' ? incoming.charBindings : {};
  const incBindTimes = incoming.charBindingTimes && typeof incoming.charBindingTimes === 'object' ? incoming.charBindingTimes : {};
  for (const [ch, prof] of Object.entries(incBindings)) {
    if (isUnsafeObjKey(ch) || isUnsafeObjKey(prof) || !next.profiles[prof]) continue;
    const incT = Number(incBindTimes[ch]) || Number(next.profiles[prof]?.updatedAt) || now;
    const curT = Number(next.charBindingTimes[ch]) || 0;
    if (!next.charBindings[ch] || incT >= curT) {
      next.charBindings[ch] = prof;
      next.charBindingTimes[ch] = incT;
    }
  }
  for (const [ch, prof] of Object.entries(next.charBindings)) {
    if (!next.profiles[prof]) {
      delete next.charBindings[ch];
      delete next.charBindingTimes[ch];
    }
  }

  // Merge autoSwitch
  const incAsAt = Number(incoming.autoSwitchAt) || 0;
  if (typeof incoming.autoSwitch === 'boolean' && (incAsAt > next.autoSwitchAt || next.autoSwitchAt === 0)) {
    next.autoSwitch = incoming.autoSwitch;
    next.autoSwitchAt = incAsAt || now;
  }

  // Active name fallback
  if (incoming.activeName && next.profiles[incoming.activeName] && !next.profiles[next.activeName]) {
    next.activeName = incoming.activeName;
  }
  if (!next.profiles[next.activeName]) {
    next.activeName = next.profiles[DEFAULT_PROFILE_NAME]
      ? DEFAULT_PROFILE_NAME
      : (Object.keys(next.profiles)[0] || DEFAULT_PROFILE_NAME);
  }

  // Merge sharedHuntBookmarks
  const incBm = incoming.sharedHuntBookmarks;
  if (incBm && Array.isArray(incBm.items)) {
    const incBmAt = Number(incBm.updatedAt) || 0;
    const curBmAt = Number(next.sharedHuntBookmarks.updatedAt) || 0;
    if (incBmAt > curBmAt || (curBmAt === 0 && incBm.items.length > 0 && next.sharedHuntBookmarks.items.length === 0)) {
      next.sharedHuntBookmarks = {
        updatedAt: incBmAt || now,
        items: incBm.items.slice(0, 40)
      };
    }
  }

  const prevCanon = JSON.stringify({ ...disk, rev: 0, updatedAt: 0 });
  const nextCanon = JSON.stringify({ ...next, rev: 0, updatedAt: 0 });
  const changed = prevCanon !== nextCanon;
  if (changed) {
    next.updatedAt = now;
  }
  return { state: next, changed };
}

function mergeSecretsState(disk, incoming, now) {
  if (!incoming || typeof incoming !== 'object') return { state: disk, changed: false };
  const secEpochRef = computeEpochRef(now, disk.profileSecrets, incoming.profileSecrets, disk.accountSecrets, incoming.accountSecrets, disk.deletedSecrets, incoming.deletedSecrets);
  const next = {
    version: 1,
    rev: disk.rev || 0,
    updatedAt: disk.updatedAt || 0,
    profileSecrets: Object.assign(Object.create(null), disk.profileSecrets || {}),
    accountSecrets: Object.assign(Object.create(null), disk.accountSecrets || {}),
    fallbackSecret: {
      p: String(disk.fallbackSecret?.p || ''),
      updatedAt: Number(disk.fallbackSecret?.updatedAt) || 0
    },
    deletedSecrets: pruneTombstones(disk.deletedSecrets, secEpochRef)
  };
  for (const k of Object.keys(next.profileSecrets)) if (isUnsafeObjKey(k)) delete next.profileSecrets[k];
  for (const k of Object.keys(next.accountSecrets)) if (isUnsafeObjKey(k)) delete next.accountSecrets[k];

  const incDel = pruneTombstones(incoming.deletedSecrets, secEpochRef);
  for (const [k, delAt] of Object.entries(incDel)) {
    if (isUnsafeObjKey(k)) continue;
    if (delAt > (next.deletedSecrets[k] || 0)) next.deletedSecrets[k] = delAt;
  }

  // Merge profileSecrets
  const incProf = incoming.profileSecrets && typeof incoming.profileSecrets === 'object' ? incoming.profileSecrets : {};
  for (const [pk, rec] of Object.entries(incProf)) {
    if (isUnsafeObjKey(pk) || !rec || typeof rec !== 'object' || typeof rec.p !== 'string' || !rec.p) continue;
    const incAt = Number(rec.updatedAt) || 0;
    const delAt = Number(next.deletedSecrets['prof:' + pk]) || 0;
    if (delAt > incAt) continue;
    const cur = next.profileSecrets[pk];
    const curAt = Number(cur?.updatedAt) || 0;
    if (!cur || incAt > curAt) {
      next.profileSecrets[pk] = {
        a: String(rec.a || '').trim().toLowerCase().slice(0, 80),
        p: rec.p,
        updatedAt: incAt || now
      };
      if (delAt && incAt >= delAt) delete next.deletedSecrets['prof:' + pk];
    }
  }

  // Merge accountSecrets
  const incAcct = incoming.accountSecrets && typeof incoming.accountSecrets === 'object' ? incoming.accountSecrets : {};
  for (const [ak, rec] of Object.entries(incAcct)) {
    if (isUnsafeObjKey(ak) || !rec || typeof rec !== 'object' || typeof rec.p !== 'string' || !rec.p) continue;
    const incAt = Number(rec.updatedAt) || 0;
    const delAt = Number(next.deletedSecrets['acct:' + ak]) || 0;
    if (delAt > incAt) continue;
    const cur = next.accountSecrets[ak];
    const curAt = Number(cur?.updatedAt) || 0;
    if (!cur || incAt > curAt) {
      next.accountSecrets[ak] = { p: rec.p, updatedAt: incAt || now };
      if (delAt && incAt >= delAt) delete next.deletedSecrets['acct:' + ak];
    }
  }

  // Merge fallbackSecret
  const incFb = incoming.fallbackSecret;
  if (incFb && typeof incFb === 'object') {
    const incAt = Number(incFb.updatedAt) || 0;
    const delAt = Number(next.deletedSecrets['fallback']) || 0;
    if (delAt > incAt) {
      if ((next.fallbackSecret.updatedAt || 0) < delAt) next.fallbackSecret = { p: '', updatedAt: delAt };
    } else if (typeof incFb.p === 'string' && incFb.p && incAt > (next.fallbackSecret.updatedAt || 0)) {
      next.fallbackSecret = { p: incFb.p, updatedAt: incAt };
      if (delAt && incAt >= delAt) delete next.deletedSecrets['fallback'];
    }
  }

  // Enforce secret tombstones against existing entries
  for (const [tk, delAt] of Object.entries(next.deletedSecrets)) {
    if (tk.startsWith('prof:')) {
      const pk = tk.slice(5);
      if (next.profileSecrets[pk] && (Number(next.profileSecrets[pk].updatedAt) || 0) < delAt) {
        delete next.profileSecrets[pk];
      }
    } else if (tk.startsWith('acct:')) {
      const ak = tk.slice(5);
      if (next.accountSecrets[ak] && (Number(next.accountSecrets[ak].updatedAt) || 0) < delAt) {
        delete next.accountSecrets[ak];
      }
    } else if (tk === 'fallback') {
      if ((Number(next.fallbackSecret.updatedAt) || 0) < delAt) {
        next.fallbackSecret = { p: '', updatedAt: delAt };
      }
    }
  }

  const prevCanon = JSON.stringify({ ...disk, rev: 0, updatedAt: 0 });
  const nextCanon = JSON.stringify({ ...next, rev: 0, updatedAt: 0 });
  const changed = prevCanon !== nextCanon;
  if (changed) {
    next.updatedAt = now;
  }
  return { state: next, changed };
}

function tokenEquals(provided, expected) {
  if (typeof provided !== 'string' || typeof expected !== 'string') return false;
  const a = Buffer.from(provided, 'utf8');
  const b = Buffer.from(expected, 'utf8');
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

const WS_GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';
function wsEncodeFrame(opcode, payloadBuf) {
  const buf = Buffer.isBuffer(payloadBuf) ? payloadBuf : Buffer.from(String(payloadBuf || ''), 'utf8');
  const len = buf.length;
  let hdr;
  if (len < 126) {
    hdr = Buffer.allocUnsafe(2);
    hdr[0] = 0x80 | (opcode & 0x0f);
    hdr[1] = len;
  } else if (len < 65536) {
    hdr = Buffer.allocUnsafe(4);
    hdr[0] = 0x80 | (opcode & 0x0f);
    hdr[1] = 126;
    hdr.writeUInt16BE(len, 2);
  } else {
    hdr = Buffer.allocUnsafe(10);
    hdr[0] = 0x80 | (opcode & 0x0f);
    hdr[1] = 127;
    hdr.writeUInt32BE(Math.floor(len / 0x100000000), 2);
    hdr.writeUInt32BE(len >>> 0, 6);
  }
  return Buffer.concat([hdr, buf]);
}

function wsSendRawFrame(socket, frame, opts = null) {
  if (!socket || socket.destroyed || !socket.writable) return false;
  const queued = socket.writableLength || 0;
  if (queued > 4194304) {
    try { socket.destroy(); } catch (_) {}
    return false;
  }
  if (opts && opts.droppable && queued > 262144) {
    return 'backpressure';
  }
  try {
    socket.write(frame);
    return true;
  } catch (_) {
    try { socket.destroy(); } catch (_) {}
    return false;
  }
}

function wsSendText(socket, objOrStr, opts = null) {
  if (!socket || socket.destroyed || !socket.writable) return false;
  const str = typeof objOrStr === 'string' ? objOrStr : JSON.stringify(objOrStr);
  return wsSendRawFrame(socket, wsEncodeFrame(0x1, Buffer.from(str, 'utf8')), opts);
}

function sendJson(res, status, payload, req = null) {
  if (!res || res.writableEnded || res.destroyed) return;
  try {
    const raw = Buffer.from(JSON.stringify(payload), 'utf8');
    const wantGz = !!(req && raw.length >= 8192 && String(req.headers?.['accept-encoding'] || '').toLowerCase().includes('gzip'));
    if (wantGz) {
      try {
        const gz = zlib.gzipSync(raw, { level: 1 });
        if (!res.headersSent) {
          res.writeHead(status, {
            'Content-Type': 'application/json; charset=utf-8',
            'Content-Encoding': 'gzip',
            'Vary': 'Accept-Encoding',
            'Cache-Control': 'no-store',
            'X-Content-Type-Options': 'nosniff',
            'Content-Length': gz.length
          });
        }
        res.end(gz);
        return;
      } catch (_) {}
    }
    if (!res.headersSent) {
      res.writeHead(status, {
        'Content-Type': 'application/json; charset=utf-8',
        'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff',
        'Content-Length': raw.length
      });
    }
    res.end(raw);
  } catch (_) {}
}

function sendText(res, status, contentType, body, extraHeaders = null) {
  if (!res || res.writableEnded || res.destroyed) return;
  try {
    const buf = Buffer.isBuffer(body) ? body : Buffer.from(String(body || ''), 'utf8');
    if (!res.headersSent) {
      res.writeHead(status, {
        'Content-Type': contentType,
        'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff',
        'Content-Length': buf.length,
        ...(extraHeaders || {})
      });
    }
    res.end(buf);
  } catch (_) {}
}

function readScriptSnapshot(filePath, cacheRef, forceCheck = false) {
  if (!filePath) return null;
  const now = Date.now();
  if (!forceCheck && cacheRef.entry && cacheRef.entry.filePath === filePath && (now - (cacheRef.checkedAt || 0)) < 1500) {
    return cacheRef.entry;
  }
  cacheRef.checkedAt = now;
  try {
    const st = fs.statSync(filePath);
    if (cacheRef.entry && cacheRef.entry.filePath === filePath && cacheRef.entry.mtimeMs === st.mtimeMs && cacheRef.entry.size === st.size) {
      return cacheRef.entry;
    }
    const buf = fs.readFileSync(filePath);
    const headText = buf.subarray(0, 8192).toString('utf8');
    if (st.size > 50000 && !/EDISON_VERSION\s*=/.test(headText) && cacheRef.entry) {
      return cacheRef.entry;
    }
    const sha1 = crypto.createHash('sha1').update(buf).digest('hex');
    const version = (/EDISON_VERSION\s*=\s*['"]([^'"]+)['"]/.exec(headText)?.[1]) || (/@version\s+(\S+)/.exec(headText)?.[1]) || 'unknown';
    const coreAbi = (/EDISON_CORE_ABI\s*=\s*['"]([^'"]+)['"]/.exec(headText)?.[1]) || '';
    let gzBuf = null;
    try { gzBuf = zlib.gzipSync(buf, { level: 6 }); } catch (_) {}
    cacheRef.entry = { filePath, buf, gzBuf, etag: '"' + sha1 + '"', version, coreAbi, sha1, size: st.size, byteLen: buf.length, mtimeMs: st.mtimeMs };
    return cacheRef.entry;
  } catch (err) {
    if (cacheRef && cacheRef.entry) return cacheRef.entry;
    return null;
  }
}

function readJsonBody(req, maxBytes = MAX_BODY_BYTES) {
  return new Promise((resolve, reject) => {
    const limit = Math.max(1024, Number(maxBytes) || MAX_BODY_BYTES);
    const cl = Number(req.headers['content-length']);
    if (Number.isFinite(cl) && cl > limit) {
      try { req.resume(); } catch (_) {}
      return reject(new Error('PAYLOAD_TOO_LARGE'));
    }
    const chunks = [];
    let total = 0;
    let settled = false;
    let tooLarge = false;
    const done = (err, val) => {
      if (settled) return;
      settled = true;
      clearTimeout(bodyTimer);
      if (err) reject(err);
      else resolve(val);
    };
    const bodyTimer = setTimeout(() => {
      done(new Error('BODY_TIMEOUT'));
      try { req.destroy(); } catch (_) {}
    }, 25000);
    req.on('data', chunk => {
      if (tooLarge || settled) return;
      total += chunk.length;
      if (total > limit) {
        tooLarge = true;
        chunks.length = 0;
        done(new Error('PAYLOAD_TOO_LARGE'));
        try { req.resume(); } catch (_) {}
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (settled || tooLarge) return;
      if (!chunks.length) return done(null, {});
      try {
        done(null, JSON.parse(Buffer.concat(chunks, total).toString('utf8')));
      } catch (_) {
        done(new Error('INVALID_JSON'));
      }
    });
    req.on('aborted', () => done(new Error('REQUEST_ABORTED')));
    req.on('close', () => { if (!req.complete) done(new Error('REQUEST_ABORTED')); });
    req.on('error', err => done(err));
  });
}

function startServer(opts = {}) {
  const paths = makePaths(opts.dataDir);
  const keys = loadOrCreateKeys(paths);
  const listenPort = opts.port !== undefined ? opts.port : (keys.port || PORT);
  const latestScriptFile = opts.latestScriptFile || DEFAULT_LATEST_SCRIPT;
  const loaderScriptFile = opts.loaderScriptFile || DEFAULT_LOADER_SCRIPT;
  const latestCache = { entry: null, checkedAt: 0 };
  const loaderCache = { entry: null, checkedAt: 0 };
  const monitorHtmlCache = { mtimeMs: 0, token: '', buf: null, gzBuf: null, checkedAt: 0 };
  const squadChannels = new Map();
  const SQUAD_EVENT_TTL_MS = 20000;
  const SQUAD_CMD_TTL_MS = 60000;
  const SQUAD_CMD_REPLAY_MS = 8000;
  const SQUAD_PEER_TTL_MS = 10000;
  const SQUAD_MAX_EVENTS = 160;
  const SQUAD_MAX_CMD_EVENTS = 128;
  const SQUAD_HB_KEEPALIVE_WAKE_MS = 1800;
  const SQUAD_MEMBER_POS_WAKE_MS = 1200;
  const SQUAD_MEMBER_FOLLOW_POS_WAKE_MS = 320;
  const SQUAD_PEER_GRACE_MS = 2500;
  const SQUAD_WS_IDLE_REAP_MS = 45000;
  const SQUAD_INTEL_COALESCE_MS = 600;
  const SQUAD_URGENT_INTEL_REASONS = new Set(['abs-break', 'absBarrier', 'stun-end', 'stun', 'mummy', 'sleep', 'decay', 'pollute', 'trueTarget', 'low-hp', 'cancel', 'erase']);
  const SQUAD_VALID_TYPES = new Set(['hb', 'cmd', 'sos', 'intel', 'bye']);
  const SQUAD_DESTRUCTIVE_CMDS = new Set(['town-stone', 'leader-item-tp', 'leader-warp']);
  const SQUAD_SOS_REPLAY_MS = 3500;
  const SERVER_BOOT_ID = crypto.randomBytes(6).toString('hex');
  const squadDelayWaiters = new Set();
  const monitorTabs = new Map();
  const monitorHeavyRevs = new Map();
  const monitorClosedTabs = new Map();
  const monitorReportOrder = new Map(); // Keep the sequence after bye so a late POST cannot reopen a tab.
  let monitorHeavyEpoch = 0;
  const monitorLedgers = new Map();
  const monitorWsClients = new Set();
  const monitorTabWsClients = new Map();
  const monitorCmdQueues = new Map();
  const monitorCmdTraces = [];
  const monitorCmdTraceById = new Map();
  const monitorHuntCatalogBySrv = new Map();
  let monitorHuntCatalogRev = 1;
  const ANT_CAVE_HUNT_ENTRIES = Object.freeze([
    { id: 92050, map: 50, name: '巨蟻洞穴·最左', shortName: '最左', portalX: 32788, portalY: 33149 },
    { id: 92043, map: 43, name: '巨蟻洞穴·左下', shortName: '左下', portalX: 32755, portalY: 33208 },
    { id: 92047, map: 47, name: '巨蟻洞穴·中上', shortName: '中上', portalX: 32839, portalY: 33172 },
    { id: 92045, map: 45, name: '巨蟻洞穴·中下', shortName: '中下', portalX: 32789, portalY: 33255 },
    { id: 92044, map: 44, name: '巨蟻洞穴·右上', shortName: '右上', portalX: 32914, portalY: 33220 },
    { id: 92046, map: 46, name: '巨蟻洞穴·最右', shortName: '最右', portalX: 32848, portalY: 33294 }
  ]);
  const OUM_DUNGEON_HUNT_ENTRIES = Object.freeze([
    { id: 93310, map: 310, name: '歐姆地監', shortName: '歐姆地監', kind: '跨圖地監', cost: 3300, portalX: 32706, portalY: 32637, routeHint: '大洞穴(137)→隱遁地區→歐姆村→傳點' }
  ]);
  const CAVERN400_NORTH_HUNT_ENTRIES = Object.freeze([
    { id: 93400, map: 400, name: '大洞穴·北區（拉門進入）', shortName: '大洞穴北區', kind: '跨圖地監', cost: 6600, portalX: 32655, portalY: 32853, routeHint: '拉斯塔巴德正門(264)→大洞穴北區(33005,32763)' }
  ]);
  const LAS_PRISON_HUNT_ENTRIES = Object.freeze([
    { id: 93496, map: 496, name: '拉斯塔巴德·地下監獄', shortName: '地下監獄', kind: '拉斯塔巴德地監', cost: 6600, portalX: 32770, portalY: 32849, routeHint: '正門(264)→集會場→…→地下競技場→地下監獄' },
    { id: 93491, map: 491, name: '拉斯塔巴德·地下通道', shortName: '地下通道', kind: '拉斯塔巴德地監', cost: 6600, portalX: 32770, portalY: 32849, routeHint: '正門(264)→集會場→地下通道' },
    { id: 93495, map: 495, name: '拉斯塔巴德·地下競技場', shortName: '地下競技場', kind: '拉斯塔巴德地監', cost: 6600, portalX: 32770, portalY: 32849, routeHint: '正門(264)→集會場→地下通道→地下競技場' },
    { id: 93493, map: 493, name: '拉斯塔巴德·地下控制室', shortName: '地下控制室', kind: '拉斯塔巴德地監', cost: 6600, portalX: 32770, portalY: 32849, routeHint: '正門(264)→集會場→…→地下競技場→地下控制室' },
    { id: 93494, map: 494, name: '拉斯塔巴德·地下處刑場', shortName: '地下處刑場', kind: '拉斯塔巴德地監', cost: 6600, portalX: 32770, portalY: 32849, routeHint: '正門(264)→集會場→…→地下控制室→地下處刑場' },
    { id: 93490, map: 490, name: '拉斯塔巴德·地下訓練場', shortName: '地下訓練場', kind: '拉斯塔巴德地監', cost: 6600, portalX: 32770, portalY: 32849, routeHint: '正門(264)→集會場→…→地下控制室→地下訓練場' },
    { id: 93492, map: 492, name: '拉斯塔巴德·暗殺軍王之室', shortName: '暗殺軍王之室', kind: '拉斯塔巴德地監', cost: 6600, portalX: 32770, portalY: 32849, routeHint: '正門(264)→集會場→…→地下訓練場→暗殺軍王之室' },
    { id: 93451, map: 451, name: '拉斯塔巴德·1F 集會場', shortName: '1F 集會場', kind: '拉斯塔巴德地監', cost: 6600, portalX: 32770, portalY: 32849, routeHint: '正門(264)→集會場' },
    { id: 93452, map: 452, name: '拉斯塔巴德·1F 突擊隊訓練場', shortName: '1F 突擊隊訓練場', kind: '拉斯塔巴德地監', cost: 6600, portalX: 32770, portalY: 32849, routeHint: '正門(264)→集會場→突擊隊訓練場' },
    { id: 93453, map: 453, name: '拉斯塔巴德·1F 魔獸君王之室', shortName: '1F 魔獸君王之室', kind: '拉斯塔巴德地監', cost: 4400, portalX: 32723, portalY: 32852, routeHint: '魔獸訓練場(266)→魔獸調教場→魔獸君王之室' },
    { id: 93454, map: 454, name: '拉斯塔巴德·1F 魔獸調教場', shortName: '1F 魔獸調教場', kind: '拉斯塔巴德地監', cost: 4400, portalX: 32723, portalY: 32852, routeHint: '魔獸訓練場(266)→魔獸調教場' },
    { id: 93456, map: 456, name: '拉斯塔巴德·1F 魔獸召喚室', shortName: '1F 魔獸召喚室', kind: '拉斯塔巴德地監', cost: 4400, portalX: 32723, portalY: 32852, routeHint: '魔獸訓練場(266)→魔獸調教場→魔獸君王之室→魔獸召喚室' },
    { id: 93457, map: 457, name: '拉斯塔巴德·1F 黑暗結界', shortName: '1F 黑暗結界', kind: '拉斯塔巴德地監', cost: 4400, portalX: 32809, portalY: 32872, routeHint: '魔獸訓練場(266)→1F黑暗結界' },
    { id: 93460, map: 460, name: '拉斯塔巴德·2F 黑魔法修練場', shortName: '2F 黑魔法修練場', kind: '拉斯塔巴德地監', cost: 4900, portalX: 32658, portalY: 32862, routeHint: '黑魔法研究室(267)→黑魔法修練場' },
    { id: 93462, map: 462, name: '拉斯塔巴德·2F 法令軍王之室', shortName: '2F 法令軍王之室', kind: '拉斯塔巴德地監', cost: 4900, portalX: 32695, portalY: 32797, routeHint: '黑魔法研究室(267)→法令軍王之室' },
    { id: 93463, map: 463, name: '拉斯塔巴德·2F 法令軍王的書房', shortName: '2F 法令軍王的書房', kind: '拉斯塔巴德地監', cost: 4900, portalX: 32695, portalY: 32797, routeHint: '黑魔法研究室(267)→法令軍王之室→法令軍王的書房' },
    { id: 93464, map: 464, name: '拉斯塔巴德·2F 暗黑精靈召喚室', shortName: '2F 暗黑精靈召喚室', kind: '拉斯塔巴德地監', cost: 4400, portalX: 32809, portalY: 32872, routeHint: '魔獸訓練場(266)→1F黑暗結界→暗黑精靈召喚室' },
    { id: 93465, map: 465, name: '拉斯塔巴德·2F 暗黑精靈棲息地', shortName: '2F 暗黑精靈棲息地', kind: '拉斯塔巴德地監', cost: 4400, portalX: 32809, portalY: 32872, routeHint: '魔獸訓練場(266)→1F黑暗結界→暗黑精靈召喚室→暗黑精靈棲息地' },
    { id: 93466, map: 466, name: '拉斯塔巴德·2F 暗黑精靈研究室', shortName: '2F 暗黑精靈研究室', kind: '拉斯塔巴德地監', cost: 4400, portalX: 32809, portalY: 32872, routeHint: '魔獸訓練場(266)→1F黑暗結界→…→暗黑精靈棲息地→暗黑精靈研究室' },
    { id: 93467, map: 467, name: '拉斯塔巴德·2F 黑暗結界(法令側)', shortName: '2F 黑暗結界(法令側)', kind: '拉斯塔巴德地監', cost: 5900, portalX: 32740, portalY: 32880, routeHint: '格蘭肯神殿(269)→3F黑暗結界→2F黑暗結界(法令側)' },
    { id: 93468, map: 468, name: '拉斯塔巴德·2F 黑暗結界(冥法側)', shortName: '2F 黑暗結界(冥法側)', kind: '拉斯塔巴德地監', cost: 5400, portalX: 32782, portalY: 32868, routeHint: '冥法軍訓練場(268)→惡靈祭壇→2F黑暗結界(冥法側)' },
    { id: 93470, map: 470, name: '拉斯塔巴德·3F 惡靈祭壇', shortName: '3F 惡靈祭壇', kind: '拉斯塔巴德地監', cost: 5400, portalX: 32782, portalY: 32868, routeHint: '冥法軍訓練場(268)→惡靈祭壇' },
    { id: 93478, map: 478, name: '拉斯塔巴德·3F 控制室走廊', shortName: '3F 控制室走廊', kind: '拉斯塔巴德地監', cost: 5400, portalX: 32832, portalY: 32792, routeHint: '冥法軍訓練場(268)→控制室走廊' },
    { id: 93474, map: 474, name: '拉斯塔巴德·3F 歐姆實驗室', shortName: '3F 歐姆實驗室', kind: '拉斯塔巴德地監', cost: 5400, portalX: 32832, portalY: 32792, routeHint: '冥法軍訓練場(268)→控制室走廊→歐姆實驗室' },
    { id: 93476, map: 476, name: '拉斯塔巴德·3F 中央控制室', shortName: '3F 中央控制室', kind: '拉斯塔巴德地監', cost: 5400, portalX: 32832, portalY: 32792, routeHint: '冥法軍訓練場(268)→控制室走廊→中央控制室' },
    { id: 93475, map: 475, name: '拉斯塔巴德·3F 冥法軍王之室', shortName: '3F 冥法軍王之室', kind: '拉斯塔巴德地監', cost: 5400, portalX: 32832, portalY: 32792, routeHint: '冥法軍訓練場(268)→控制室走廊→中央控制室→冥法軍王之室' },
    { id: 93536, map: 536, name: '拉斯塔巴德·3F 黑暗結界', shortName: '3F 黑暗結界', kind: '拉斯塔巴德地監', cost: 5900, portalX: 32740, portalY: 32880, routeHint: '格蘭肯神殿(269)→3F黑暗結界' },
    { id: 93472, map: 472, name: '拉斯塔巴德·3F 傭兵訓練場', shortName: '3F 傭兵訓練場', kind: '拉斯塔巴德地監', cost: 5900, portalX: 32740, portalY: 32880, routeHint: '格蘭肯神殿(269)→3F黑暗結界→2F黑暗結界(法令側)→傭兵訓練場' },
    { id: 93477, map: 477, name: '拉斯塔巴德·3F 惡靈之主傭兵室', shortName: '3F 惡靈之主傭兵室', kind: '拉斯塔巴德地監', cost: 5900, portalX: 32740, portalY: 32880, routeHint: '格蘭肯神殿(269)→3F黑暗結界→…→傭兵訓練場→惡靈之主傭兵室' },
    { id: 93471, map: 471, name: '拉斯塔巴德·3F 惡靈之主祭壇', shortName: '3F 惡靈之主祭壇', kind: '拉斯塔巴德地監', cost: 5900, portalX: 32740, portalY: 32880, routeHint: '格蘭肯神殿(269)→3F黑暗結界→…→惡靈之主傭兵室→惡靈之主祭壇' },
    { id: 93531, map: 531, name: '拉斯塔巴德·4F 長老巴塔斯/安迪斯', shortName: '4F 長老巴塔斯/安迪斯', kind: '拉斯塔巴德地監', cost: 5900, portalX: 32877, portalY: 32817, routeHint: '格蘭肯神殿(269)→長老巴塔斯/安迪斯' },
    { id: 93532, map: 532, name: '拉斯塔巴德·4F 庭園廣場・長老泰瑪斯', shortName: '4F 庭園廣場・長老泰瑪斯', kind: '拉斯塔巴德地監', cost: 5900, portalX: 32877, portalY: 32817, routeHint: '格蘭肯神殿(269)→長老巴塔斯/安迪斯→庭園廣場' },
    { id: 93533, map: 533, name: '拉斯塔巴德·4F 長老拉曼斯/巴陸德', shortName: '4F 長老拉曼斯/巴陸德', kind: '拉斯塔巴德地監', cost: 6400, portalX: 32732, portalY: 32876, routeHint: '長老會議廳(270)→長老拉曼斯/巴陸德' }
  ]);
  const monitorFindMissions = new Map();
  const monitorFindSightings = [];
  const serverBootAt = Date.now();
  const stabilityState = {
    uncaughtCount: 0,
    unhandledRejectionCount: 0,
    requestErrorCount: 0,
    recentUncaughtTs: [],
    lastErrorAt: 0,
    lastErrorMsg: '',
    elLagMs: 0,
    elLagMaxMs: 0,
    lastTickAt: serverBootAt
  };
  const errorLogFile = path.join(paths.dataDir, 'server-error.log');
  const eventLog = createMonitorLog(paths.dataDir);
  // Log only a successful bind. An extra invocation must not claim a boot
  // or create a second set of SSH forwards for an already occupied port.
  let listeningLogged = false, stopLogged = false;
  const lifecycle = (code, reason) => {
    if (code === 'startup') listeningLogged = true;
    else if (!listeningLogged || stopLogged) return;
    else stopLogged = true;
    const id = 'PID ' + process.pid + ' · PPID ' + process.ppid + ' · boot ' + SERVER_BOOT_ID;
    eventLog.add('info', 'system', code, (code === 'startup' ? '監控服務已啟動 ' : '監控服務已停止 ') + id, null,
      { reason, elapsedMs: Math.max(0, Date.now() - serverBootAt) });
    eventLog.flush();
  };
  const recordServerError = (kind, err) => {
    eventLog.add('error', 'system', kind, '監控服務發生例外', null, { reason: err?.code || err?.name || 'Error' });
    const nowE = Date.now();
    const msg = String(err?.stack || err?.message || err || 'unknown').slice(0, 500);
    stabilityState.lastErrorAt = nowE;
    stabilityState.lastErrorMsg = (kind + ': ' + String(err?.message || err || 'unknown')).slice(0, 140);
    try {
      if (fs.existsSync(errorLogFile) && fs.statSync(errorLogFile).size > 1048576) {
        const bak = errorLogFile + '.1';
        try { if (fs.existsSync(bak)) fs.unlinkSync(bak); } catch (_) {}
        try { fs.renameSync(errorLogFile, bak); } catch (_) {}
      }
      fs.appendFileSync(errorLogFile, `[${new Date(nowE).toISOString()}] [${kind}] ${msg}\n`);
    } catch (_) {}
  };
  // Clean orphaned .tmp files left by sudden power loss / crash
  try {
    if (fs.existsSync(paths.dataDir)) {
      const cutoff = serverBootAt - 300000;
      for (const f of fs.readdirSync(paths.dataDir)) {
        if (!f.endsWith('.tmp')) continue;
        const full = path.join(paths.dataDir, f);
        try { if (fs.statSync(full).mtimeMs < cutoff) fs.unlinkSync(full); } catch (_) {}
      }
    }
  } catch (_) {}
  let monitorCmdSeq = 0;
  const MONITOR_WINDOW_MS = 600000; // 10 minutes
  const MONITOR_STALE_MS = 30000;
  const MONITOR_EXPIRE_MS = 180000; // keep frozen/stale tabs visible 3m for 60s auto-rescue; closed tabs vanish instantly via telemetry-bye
  const MONITOR_CMD_TTL_MS = 120000;
  const MONITOR_VALID_ACTIONS = new Set(['reload', 'hot-update', 'game-auto', 'edison-auto', 'town-recall', 'manual-takeover', 'ping-title', 'pin-tab-identity', 'squad-leader-cmd', 'squad-duty', 'squad-heal', 'squad-ping', 'squad-fix-leader-name', 'squad-stop-all', 'squad-human-profile', 'path-hunt-start', 'path-hunt-stop', 'path-hunt-skip-rest', 'path-hunt-reset-hits', 'group-hunt', 'group-hunt-sync', 'group-hunt-stop', 'group-find', 'group-find-stop', 'group-find-converge', 'follow-char', 'follow-char-sync', 'follow-char-stop', 'follow-anchor', 'native-auto-settings', 'auto-party-join', 'auto-party-leader', 'auto-party-stop', 'ai-exec', 'ai-exec-stop', 'reset-auto-loot', 'rotate-device-fp', 'bag-auto-sell', 'pet-settings', 'revive-char', 'auto-revive-cfg', 'sync-pk-blacklist', 'login-control']);
  const MONITOR_HUMAN_PROFILES = {
    fast: { id: 'fast', label: '⚡ 緊急快速', mult: 0.60, lo: 220, hi: 560, emergLo: 110, emergHi: 270, pauseProb: 0.10, capMs: 18000, sameIpGapMs: 360 },
    natural: { id: 'natural', label: '🧑 標準擬人', mult: 1.00, lo: 450, hi: 1200, emergLo: 180, emergHi: 460, pauseProb: 0.22, capMs: 42000, sameIpGapMs: 850 },
    relaxed: { id: 'relaxed', label: '🌿 舒緩擬人', mult: 1.45, lo: 680, hi: 1750, emergLo: 240, emergHi: 580, pauseProb: 0.28, capMs: 60000, sameIpGapMs: 1250 },
    stealth: { id: 'stealth', label: '🥷 深度防偵測', mult: 1.90, lo: 950, hi: 2400, emergLo: 300, emergHi: 740, pauseProb: 0.34, capMs: 85000, sameIpGapMs: 1800 },
    off: { id: 'off', label: '🔓 關閉錯峰', mult: 0, lo: 0, hi: 0, emergLo: 0, emergHi: 0, pauseProb: 0, capMs: 0, sameIpGapMs: 0 }
  };
  const defaultMonitorHumanPolicy = () => ({
    autoSyncClients: false,
    strictSameIp: true,
    antiStackCoords: true,
    antiStackRadius: 2,
    humanizeAutoLoops: true,
    circadianDrift: true,
    humanAutoBreakOn: true,
    humanThresholdDriftOn: true,
    humanPostKillJitterOn: true,
    humanCombatOn: false,
    humanFormationOn: false
  });
  const sanitizeMonitorHumanPolicy = (raw, prev = null) => {
    const base = { ...defaultMonitorHumanPolicy(), ...(prev && typeof prev === 'object' ? prev : {}) };
    if (!raw || typeof raw !== 'object') return base;
    return {
      autoSyncClients: raw.autoSyncClients !== undefined ? !!raw.autoSyncClients : base.autoSyncClients,
      strictSameIp: raw.strictSameIp !== undefined ? !!raw.strictSameIp : base.strictSameIp,
      antiStackCoords: raw.antiStackCoords !== undefined ? !!raw.antiStackCoords : base.antiStackCoords,
      antiStackRadius: raw.antiStackRadius != null ? Math.max(0, Math.min(4, Math.round(Number(raw.antiStackRadius) || 0))) : base.antiStackRadius,
      humanizeAutoLoops: raw.humanizeAutoLoops !== undefined ? !!raw.humanizeAutoLoops : base.humanizeAutoLoops,
      circadianDrift: raw.circadianDrift !== undefined ? !!raw.circadianDrift : base.circadianDrift,
      humanAutoBreakOn: raw.humanAutoBreakOn !== undefined ? !!raw.humanAutoBreakOn : base.humanAutoBreakOn,
      humanThresholdDriftOn: raw.humanThresholdDriftOn !== undefined ? !!raw.humanThresholdDriftOn : base.humanThresholdDriftOn,
      humanPostKillJitterOn: raw.humanPostKillJitterOn !== undefined ? !!raw.humanPostKillJitterOn : base.humanPostKillJitterOn,
      humanCombatOn: raw.humanCombatOn !== undefined ? !!raw.humanCombatOn : base.humanCombatOn,
      humanFormationOn: raw.humanFormationOn !== undefined ? !!raw.humanFormationOn : base.humanFormationOn
    };
  };
  const monitorHumanProfileFile = path.join(paths.dataDir, 'monitor-human-profile.json');
  const loadMonitorHumanProfile = () => {
    try {
      if (!fs.existsSync(monitorHumanProfileFile)) return { profile: 'natural', policy: defaultMonitorHumanPolicy(), updatedAt: 0 };
      const raw = JSON.parse(fs.readFileSync(monitorHumanProfileFile, 'utf8'));
      const p = String(raw?.profile || 'natural').trim();
      return {
        profile: MONITOR_HUMAN_PROFILES[p] ? p : 'natural',
        policy: sanitizeMonitorHumanPolicy(raw?.policy),
        updatedAt: Number(raw?.updatedAt) || 0
      };
    } catch (_) { return { profile: 'natural', policy: defaultMonitorHumanPolicy(), updatedAt: 0 }; }
  };
  let monitorHumanProfileState = loadMonitorHumanProfile();
  const saveMonitorHumanProfile = () => {
    try {
      ensureDirs(paths);
      atomicWriteFile(monitorHumanProfileFile, JSON.stringify({
        version: 2,
        profile: monitorHumanProfileState.profile,
        policy: sanitizeMonitorHumanPolicy(monitorHumanProfileState.policy),
        updatedAt: monitorHumanProfileState.updatedAt || Date.now()
      }, null, 2) + '\n');
      return true;
    } catch (_) { return false; }
  };
  const monitorHumanAudit = {
    startedAt: Date.now(),
    totalDispatches: 0,
    ipCollisionsAvoided: 0,
    tabCooldownPads: 0,
    antiStackApplied: 0,
    autoSyncedTabs: 0,
    autoLoopHumanized: 0,
    lastAutoSyncAt: 0,
    recentDispatches: []
  };
  const monitorHumanAutoSyncCooldown = new Map(); // tabId -> lastAutoSyncAt
  let monitorHumanLastLeadTabId = '';
  let monitorHumanAutoSyncBusy = false;
  let lastHumanAutoSyncSweepAt = 0;
  const maskPublicIpForAudit = (ip) => {
    const s = String(ip || '').trim();
    if (!s) return '';
    const v4 = s.split('.');
    if (v4.length === 4) return `${v4[0]}.${v4[1]}.*.${v4[3]}`;
    return s.length > 10 ? (s.slice(0, 6) + '…' + s.slice(-4)) : s;
  };
  const buildHumanClientSyncPayload = (profileId = monitorHumanProfileState.profile, pol = monitorHumanProfileState.policy) => {
    const p = MONITOR_HUMAN_PROFILES[profileId] ? profileId : 'natural';
    const on = p !== 'off';
    const policy = sanitizeMonitorHumanPolicy(pol);
    return {
      profile: p,
      humanAutoBreakOn: on && policy.humanAutoBreakOn,
      humanThresholdDriftOn: on && policy.humanThresholdDriftOn,
      humanPostKillJitterOn: on && policy.humanPostKillJitterOn,
      squadHumanCombatOn: on && policy.humanCombatOn,
      squadHumanFormationOn: on && policy.humanFormationOn,
      squadHumanInertiaOn: on,
      squadHumanRealismOn: on
    };
  };
  const recordHumanDispatchAudit = (entry) => {
    if (!entry) return;
    monitorHumanAudit.totalDispatches++;
    if (entry.ipGuards > 0) monitorHumanAudit.ipCollisionsAvoided += entry.ipGuards;
    if (entry.tabPads > 0) monitorHumanAudit.tabCooldownPads += entry.tabPads;
    if (entry.antiStack > 0) monitorHumanAudit.antiStackApplied += entry.antiStack;
    monitorHumanAudit.recentDispatches.unshift({
      at: entry.at || Date.now(),
      action: String(entry.action || '').slice(0, 28),
      profile: String(entry.profile || '').slice(0, 16),
      count: Math.max(0, Math.round(Number(entry.count) || 0)),
      spanMs: Math.max(0, Math.round(Number(entry.spanMs) || 0)),
      ipGuards: Math.max(0, Math.round(Number(entry.ipGuards) || 0)),
      tabPads: Math.max(0, Math.round(Number(entry.tabPads) || 0)),
      antiStack: Math.max(0, Math.round(Number(entry.antiStack) || 0))
    });
    if (monitorHumanAudit.recentDispatches.length > 12) monitorHumanAudit.recentDispatches.length = 12;
  };
  const monitorAutoPartyFile = path.join(paths.dataDir, 'monitor-auto-party.json');
  const monitorAutoReviveFile = path.join(paths.dataDir, 'monitor-auto-revive.json');
  const monitorAccountsEncFile = path.join(paths.dataDir, 'monitor-accounts.enc.json');
  const MONITOR_LOGIN_EVENTS_MAX = 120;
  const monitorLoginEvents = [];
  const monitorLoginWaveTimers = new Set();
  const monitorUrlAutoPushed = new Map();
  const monitorIdentityHinted = new Map();
  let monitorShortcutsCache = { loadedAt: 0, accounts: [] };
  const readLocalChromeShortcuts = (now = Date.now()) => {
    if ((now - monitorShortcutsCache.loadedAt) < 15000) return monitorShortcutsCache.accounts;
    monitorShortcutsCache.loadedAt = now;
    const cands = [
      path.join(paths.dataDir, 'chrome-shortcuts.json'),
      path.join(__dirname, 'data', 'chrome-shortcuts.json')
    ];
    for (const fp of cands) {
      try {
        if (!fs.existsSync(fp)) continue;
        const j = JSON.parse(fs.readFileSync(fp, 'utf8'));
        if (Array.isArray(j?.accounts) && j.accounts.length) {
          monitorShortcutsCache.accounts = j.accounts;
          return j.accounts;
        }
      } catch (_) {}
    }
    return monitorShortcutsCache.accounts;
  };
  const resolveKnownAccountForLocalTab = (charName, srv, browserId, now = Date.now()) => {
    const chClean = String(charName || '').replace(/^\[☁[^\]]+\]\s*/, '').trim();
    if (!chClean) return null;
    const chLow = chClean.toLowerCase();
    const srvLow = String(srv || '').trim().toLowerCase();
    const bTag = (String(browserId || '').match(/^b-([a-f0-9]+)-/i) || [, ''])[1].toLowerCase();
    const scList = readLocalChromeShortcuts(now);
    const scMatches = scList.filter(x => String(x?.charName || '').trim().toLowerCase() === chLow && (!srvLow || !x.server || String(x.server).toLowerCase() === srvLow));
    if (scMatches.length) {
      const exactTag = bTag ? scMatches.find(x => String(x.expectedInstallTag || '').toLowerCase() === bTag) : null;
      const hit = exactTag || scMatches[0];
      if (hit?.account) return { account: String(hit.account).trim(), charName: chClean, slot: Math.max(1, Math.min(5, Math.round(Number(hit.slot) || 1))) };
    }
    const vaultMatches = (monitorAccountsStore?.items || []).filter(x => String(x?.charName || '').trim().toLowerCase() === chLow && (!srvLow || !x.server || String(x.server).toLowerCase() === srvLow));
    if (vaultMatches.length) {
      const localPref = vaultMatches.find(x => !x.hostTag || x.hostTag === '本機') || vaultMatches[0];
      if (localPref?.account) return { account: String(localPref.account).trim(), charName: chClean, slot: Math.max(1, Math.min(5, Math.round(Number(localPref.slot) || 1))) };
    }
    const profRec = profilesState?.profiles?.[chClean];
    if (profRec && !/共用|隊長|隊員/.test(chClean) && chClean !== DEFAULT_PROFILE_NAME) {
      const pa = String(profRec.account || profRec.settings?.loginAccount || '').trim();
      if (pa) return { account: pa, charName: chClean, slot: Math.max(1, Math.min(5, Math.round(Number(profRec.settings?.loginSlot) || 1))) };
    }
    return null;
  };
  const pushMonitorLoginEvent = (ev) => {
    if (!ev || typeof ev !== 'object') return;
    monitorLoginEvents.unshift({
      id: 'le_' + Date.now() + '_' + Math.random().toString(36).slice(2, 6),
      at: Number(ev.at) || Date.now(),
      sev: ['info', 'ok', 'warn', 'danger'].includes(ev.sev) ? ev.sev : 'info',
      kind: String(ev.kind || 'flow').slice(0, 24),
      account: String(ev.account || '').slice(0, 80),
      charName: String(ev.charName || '').slice(0, 48),
      hostLabel: String(ev.hostLabel || '').slice(0, 32),
      stage: String(ev.stage || '').slice(0, 24),
      msg: String(ev.msg || '').slice(0, 180)
    });
    if (monitorLoginEvents.length > MONITOR_LOGIN_EVENTS_MAX) monitorLoginEvents.length = MONITOR_LOGIN_EVENTS_MAX;
  };
  const defaultMonitorAccountsConfig = () => ({
    staggerMs: 1800,
    parallelByIp: true,
    defaultPostLoginAuto: 'none',
    defaultStopOnKick: true,
    defaultWatchdogOn: true,
    defaultRemember: true
  });
  const sanitizeMonitorAccountsConfig = (raw) => {
    const def = defaultMonitorAccountsConfig();
    if (!raw || typeof raw !== 'object') return def;
    return {
      staggerMs: Math.max(0, Math.min(15000, Math.round(Number(raw.staggerMs ?? def.staggerMs)))),
      parallelByIp: raw.parallelByIp !== false,
      defaultPostLoginAuto: ['none', 'game', 'edison', 'path'].includes(raw.defaultPostLoginAuto) ? raw.defaultPostLoginAuto : def.defaultPostLoginAuto,
      defaultStopOnKick: raw.defaultStopOnKick !== false,
      defaultWatchdogOn: raw.defaultWatchdogOn !== false,
      defaultRemember: raw.defaultRemember !== false
    };
  };
  const sanitizeMonitorAccount = (raw, prev = null, now = Date.now()) => {
    if (!raw || typeof raw !== 'object') return null;
    const account = String(raw.account ?? prev?.account ?? '').trim().slice(0, 80);
    if (!account) return null;
    const idRaw = String(raw.id || prev?.id || ('acct_' + now.toString(36) + '_' + Math.random().toString(36).slice(2, 7))).trim();
    const id = idRaw.replace(/[^a-zA-Z0-9_:-]/g, '').slice(0, 48) || ('acct_' + now.toString(36));
    const clearPwd = raw.clearPassword === true;
    const incomingPwd = typeof raw.password === 'string' ? raw.password : '';
    const password = clearPwd ? '' : (incomingPwd ? incomingPwd.slice(0, 128) : String(prev?.password || ''));
    const srvRaw = String(raw.server ?? prev?.server ?? 's2').trim().toLowerCase().replace(/[^a-z0-9_-]/g, '').slice(0, 16);
    return {
      id,
      account,
      password,
      server: srvRaw || 's2',
      charName: String(raw.charName ?? prev?.charName ?? '').trim().slice(0, 48),
      slot: Math.max(1, Math.min(5, Math.round(Number(raw.slot ?? prev?.slot ?? 1)))),
      autoMatchChar: raw.autoMatchChar !== undefined ? !!raw.autoMatchChar : (prev ? prev.autoMatchChar !== false : true),
      hostTag: String(raw.hostTag ?? prev?.hostTag ?? '').trim().slice(0, 32),
      groupTag: String(raw.groupTag ?? prev?.groupTag ?? '').trim().slice(0, 32),
      chromeProfile: String(raw.chromeProfile ?? prev?.chromeProfile ?? '').trim().slice(0, 48),
      boundTabId: String(raw.boundTabId ?? prev?.boundTabId ?? '').trim().slice(0, 96),
      autoLoginOn: raw.autoLoginOn !== undefined ? !!raw.autoLoginOn : (prev ? prev.autoLoginOn !== false : true),
      stopOnKick: raw.stopOnKick !== undefined ? !!raw.stopOnKick : (prev ? prev.stopOnKick !== false : true),
      watchdogOn: raw.watchdogOn !== undefined ? !!raw.watchdogOn : (prev ? prev.watchdogOn !== false : true),
      postLoginAuto: ['none', 'game', 'edison', 'path'].includes(raw.postLoginAuto) ? raw.postLoginAuto : (prev?.postLoginAuto || 'none'),
      rememberOnClient: raw.rememberOnClient !== undefined ? !!raw.rememberOnClient : (prev ? prev.rememberOnClient !== false : true),
      enabled: raw.enabled !== undefined ? !!raw.enabled : (prev ? prev.enabled !== false : true),
      note: String(raw.note ?? prev?.note ?? '').trim().slice(0, 120),
      lastDispatchAt: Number(raw.lastDispatchAt ?? prev?.lastDispatchAt ?? 0) || 0,
      lastDispatchSub: String(raw.lastDispatchSub ?? prev?.lastDispatchSub ?? '').slice(0, 24),
      lastDispatchDetail: String(raw.lastDispatchDetail ?? prev?.lastDispatchDetail ?? '').slice(0, 140),
      updatedAt: Number(raw.updatedAt) || now
    };
  };
  let monitorAccountsStoreCorrupt = false;
  const loadMonitorAccountsStore = () => {
    try {
      if (!fs.existsSync(monitorAccountsEncFile)) {
        return { version: 1, config: defaultMonitorAccountsConfig(), items: [], updatedAt: 0 };
      }
      const env = JSON.parse(fs.readFileSync(monitorAccountsEncFile, 'utf8'));
      const dec = decryptJson(env, keys.encKey);
      if (!dec || typeof dec !== 'object') {
        throw new Error('DECRYPT_FAILED');
      }
      const items = [];
      const seenIds = new Set();
      for (const it of (Array.isArray(dec.items) ? dec.items : [])) {
        const clean = sanitizeMonitorAccount(it, null, Number(it?.updatedAt) || Date.now());
        if (!clean || seenIds.has(clean.id)) continue;
        seenIds.add(clean.id);
        items.push(clean);
        if (items.length >= 200) break;
      }
      return {
        version: 1,
        config: sanitizeMonitorAccountsConfig(dec.config),
        items,
        updatedAt: Number(dec.updatedAt) || 0
      };
    } catch (err) {
      monitorAccountsStoreCorrupt = true;
      const bak = monitorAccountsEncFile + '.corrupt.' + Date.now();
      try { if (fs.existsSync(monitorAccountsEncFile)) fs.copyFileSync(monitorAccountsEncFile, bak); } catch (_) {}
      console.error('[EdisonAccounts] ⚠ monitor-accounts.enc.json 讀取/解密失敗，已備份至 ' + bak + ' 並鎖定寫入以防覆蓋資料：', err?.message || err);
      return { version: 1, config: defaultMonitorAccountsConfig(), items: [], updatedAt: 0 };
    }
  };
  let monitorAccountsStore = loadMonitorAccountsStore();
  const saveMonitorAccountsStore = () => {
    if (monitorAccountsStoreCorrupt) {
      console.error('[EdisonAccounts] ⚠ 帳號加密庫處於損毀保護狀態，已拒絕寫入覆蓋，請先修復或移走損毀檔');
      return false;
    }
    try {
      ensureDirs(paths);
      monitorAccountsStore.updatedAt = Date.now();
      const env = encryptJson({
        version: 1,
        config: monitorAccountsStore.config,
        items: monitorAccountsStore.items.slice(0, 200),
        updatedAt: monitorAccountsStore.updatedAt
      }, keys.encKey);
      atomicWriteFile(monitorAccountsEncFile, JSON.stringify(env, null, 2) + '\n');
      return true;
    } catch (_) { return false; }
  };
  const resolveServerSecretForAccount = (acctRec) => {
    if (!acctRec) return { password: '', source: 'none' };
    if (acctRec.password) return { password: acctRec.password, source: 'vault' };
    const acctKey = String(acctRec.account || '').trim().toLowerCase();
    if (acctKey && !isUnsafeObjKey(acctKey) && secretsState?.accountSecrets?.[acctKey]) {
      const rawSec = secretsState.accountSecrets[acctKey];
      const pw = typeof rawSec === 'string' ? rawSec : (rawSec && typeof rawSec.p === 'string' ? rawSec.p : '');
      if (pw) return { password: pw, source: 'sync-secrets' };
    }
    const charNm = String(acctRec.charName || '').trim();
    if (charNm && !isUnsafeObjKey(charNm) && secretsState?.profileSecrets?.[charNm]?.p) {
      return { password: String(secretsState.profileSecrets[charNm].p), source: 'sync-secrets' };
    }
    return { password: '', source: 'none' };
  };
  const matchTabForMonitorAccount = (acct, tabs, usedTabs) => {
    const cleanCharName = (nm) => String(nm || '').replace(/^\[☁[^\]]+\]\s*/, '').replace(/^🔑\s*/, '').trim();
    if (acct.boundTabId) {
      const byBound = tabs.find(t => String(t.tabId || '') === acct.boundTabId);
      if (byBound) return { tab: byBound, by: 'bound' };
    }
    const wantAcct = String(acct.account || '').trim().toLowerCase();
    const wantSrv = String(acct.server || '').trim().toLowerCase();
    const wantChar = cleanCharName(acct.charName).toLowerCase();
    const wantHost = String(acct.hostTag || '').trim();
    const knownHosts = new Set(['本機']);
    try {
      for (const ns of remoteNodeStates.values()) {
        const lbl = String(ns?.label || ns?.cfg?.label || '').trim();
        if (lbl) knownHosts.add(lbl);
      }
    } catch (_) {}
    for (const t of tabs) {
      const h = String(t?.remoteNodeLabel || '本機').trim();
      if (h) knownHosts.add(h);
    }
    const strictHost = !!(wantHost && knownHosts.has(wantHost));
    let best = null;
    let bestScore = -1;
    let bestBy = 'none';
    for (const t of tabs) {
      if (usedTabs.has(t.tabId)) continue;
      if (wantSrv && String(t.server || '').toLowerCase() !== wantSrv) continue;
      const tabHost = String(t.remoteNodeLabel || '本機').trim();
      if (strictHost && tabHost !== wantHost) continue;
      const liveChar = cleanCharName(t.charName).toLowerCase();
      const liveAcct = String(t.loginAccount || '').trim().toLowerCase();
      const charMatch = !!(wantChar && liveChar && liveChar === wantChar);
      const acctContradicted = !!(t.inWorld && wantChar && liveChar && liveChar !== wantChar);
      const acctMatch = !!(wantAcct && liveAcct && liveAcct === wantAcct && !acctContradicted);
      if (!charMatch && !acctMatch) continue;
      let score = 0;
      if (charMatch) score += 50;
      if (acctMatch) score += 40;
      if (wantHost && tabHost === wantHost) score += 20;
      if (!t.stale) score += 40;
      else score -= 35;
      if (t.inWorld && !t.stale) score += 15;
      const by = (charMatch && acctMatch) ? 'account+char' : (acctMatch ? 'account' : 'char');
      if (!best || score > bestScore || (score === bestScore && (Number(t.updatedAt) || 0) > (Number(best.updatedAt) || 0))) {
        best = t;
        bestScore = score;
        bestBy = by;
      }
    }
    return { tab: best, by: bestBy };
  };
  const computeMonitorAccountsSummary = (characters = []) => {
    const tabs = (Array.isArray(characters) ? characters : []).filter(c => c && !c.basicOnly);
    const summary = {
      total: monitorAccountsStore.items.length,
      enabled: 0,
      inWorld: 0,
      loggingIn: 0,
      queued: 0,
      blocked: 0,
      kicked: 0,
      loginScreen: 0,
      offline: 0,
      autoOnLive: 0,
      unmatchedTabCount: 0
    };
    if (!monitorAccountsStore.items.length) {
      summary.unmatchedTabCount = tabs.length;
      return summary;
    }
    const usedTabs = new Set();
    for (const acct of monitorAccountsStore.items) {
      if (acct.enabled) summary.enabled++;
      const { tab } = matchTabForMonitorAccount(acct, tabs, usedTabs);
      if (tab) usedTabs.add(tab.tabId);
      const liveStage = tab ? String(tab.loginStage || (tab.inWorld ? 'in-world' : (tab.reconnecting ? 'reconnecting' : 'login-screen'))) : 'offline';
      const isOnline = !!(tab && tab.online);
      const isInWorld = !!(tab && tab.inWorld && !tab.stale);
      if (isInWorld && liveStage === 'in-world') summary.inWorld++;
      else if (liveStage === 'queued') summary.queued++;
      else if (liveStage === 'kicked') summary.kicked++;
      else if (liveStage === 'blocked') summary.blocked++;
      else if (liveStage === 'logging-in' || liveStage === 'char-select' || liveStage === 'reconnecting') summary.loggingIn++;
      else if (tab && isOnline) summary.loginScreen++;
      else summary.offline++;
      if (tab && tab.loginAutoOn) summary.autoOnLive++;
    }
    const nowSum = Date.now();
    let unmatchedAlive = 0;
    for (const t of tabs) {
      if (usedTabs.has(t.tabId)) continue;
      if (t.stale && (nowSum - (Number(t.updatedAt) || 0)) > 45000) continue;
      unmatchedAlive++;
    }
    summary.unmatchedTabCount = unmatchedAlive;
    return summary;
  };
  const resolveShortcutLaunchInfo = (acct, now = Date.now()) => {
    const wantAcct = String(acct?.account || '').trim().toLowerCase();
    const wantHost = String(acct?.hostTag || '').trim();
    if (!wantAcct) return { canLaunch: false, launchHostId: '' };
    const localSc = readLocalChromeShortcuts(now);
    const inLocal = localSc.some(x => String(x?.account || '').trim().toLowerCase() === wantAcct);
    if (inLocal && (!wantHost || wantHost === '本機' || wantHost.toLowerCase() === 'local')) {
      return { canLaunch: true, launchHostId: 'local' };
    }
    for (const ns of remoteNodeStates.values()) {
      const nLbl = String(ns.cfg.label || '');
      const hostMatch = wantHost && (wantHost === nLbl || wantHost === ns.cfg.id || wantHost === ns.cfg.shortLabel);
      const rSc = Array.isArray(ns.serverStats?.shortcutAccounts) ? ns.serverStats.shortcutAccounts : [];
      const inRemote = rSc.some(a => String(a || '').trim().toLowerCase() === wantAcct);
      if (inRemote && (hostMatch || !wantHost)) {
        return { canLaunch: isRemoteNodeReachable(ns, now), launchHostId: ns.cfg.id };
      }
      if (hostMatch && isRemoteNodeReachable(ns, now)) {
        return { canLaunch: true, launchHostId: ns.cfg.id };
      }
    }
    if (inLocal) return { canLaunch: true, launchHostId: 'local' };
    return { canLaunch: false, launchHostId: '' };
  };
  const buildMonitorAccountsView = (characters = [], now = Date.now()) => {
    const cleanCharName = (nm) => String(nm || '').replace(/^\[☁[^\]]+\]\s*/, '').replace(/^🔑\s*/, '').trim();
    const tabs = (Array.isArray(characters) ? characters : []).filter(c => c && !c.basicOnly);
    const usedTabs = new Set();
    const findTabForAccount = (acct) => matchTabForMonitorAccount(acct, tabs, usedTabs);
    const rows = [];
    const groupSet = new Set();
    const hostSet = new Set(['本機']);
    for (const ns of remoteNodeStates.values()) if (ns.cfg?.label) hostSet.add(ns.cfg.label);
    const summary = {
      total: monitorAccountsStore.items.length,
      enabled: 0,
      inWorld: 0,
      loggingIn: 0,
      queued: 0,
      blocked: 0,
      kicked: 0,
      loginScreen: 0,
      offline: 0,
      autoOnLive: 0,
      unmatchedTabCount: 0
    };
    for (const acct of monitorAccountsStore.items) {
      if (acct.enabled) summary.enabled++;
      if (acct.groupTag) groupSet.add(acct.groupTag);
      if (acct.hostTag) hostSet.add(acct.hostTag);
      const { tab, by } = findTabForAccount(acct);
      if (tab) usedTabs.add(tab.tabId);
      const sec = resolveServerSecretForAccount(acct);
      const hasPassword = !!(sec.password || tab?.loginHasPassword);
      const passwordSource = sec.password ? sec.source : (tab?.loginHasPassword ? 'tab-local' : 'none');
      const liveStage = tab ? String(tab.loginStage || (tab.inWorld ? 'in-world' : (tab.reconnecting ? 'reconnecting' : 'login-screen'))) : 'offline';
      const isOnline = !!(tab && tab.online);
      const isInWorld = !!(tab && tab.inWorld && !tab.stale);
      if (isInWorld && liveStage === 'in-world') summary.inWorld++;
      else if (liveStage === 'queued') summary.queued++;
      else if (liveStage === 'kicked') summary.kicked++;
      else if (liveStage === 'blocked') summary.blocked++;
      else if (liveStage === 'logging-in' || liveStage === 'char-select' || liveStage === 'reconnecting') summary.loggingIn++;
      else if (tab && isOnline) summary.loginScreen++;
      else summary.offline++;
      if (tab && tab.loginAutoOn) summary.autoOnLive++;
      const launchInfo = resolveShortcutLaunchInfo(acct, now);
      rows.push({
        id: acct.id,
        account: acct.account,
        hasPassword,
        passwordSource,
        server: acct.server,
        charName: acct.charName,
        slot: acct.slot,
        autoMatchChar: acct.autoMatchChar,
        hostTag: acct.hostTag,
        groupTag: acct.groupTag,
        chromeProfile: acct.chromeProfile,
        boundTabId: acct.boundTabId,
        autoLoginOn: acct.autoLoginOn,
        stopOnKick: acct.stopOnKick,
        watchdogOn: acct.watchdogOn,
        postLoginAuto: acct.postLoginAuto,
        rememberOnClient: acct.rememberOnClient,
        enabled: acct.enabled,
        note: acct.note,
        lastDispatchAt: acct.lastDispatchAt,
        lastDispatchSub: acct.lastDispatchSub,
        lastDispatchDetail: acct.lastDispatchDetail,
        updatedAt: acct.updatedAt,
        matchedTabId: tab ? String(tab.tabId || '') : '',
        matchedBy: by,
        online: isOnline,
        inWorld: isInWorld,
        liveCharName: tab ? cleanCharName(tab.charName) : '',
        hostLabel: tab ? (tab.remoteNodeLabel || '本機') : (acct.hostTag || '—'),
        exitIp: tab ? String(tab.publicIp || '') : '',
        canLaunch: launchInfo.canLaunch,
        launchHostId: launchInfo.launchHostId,
        loginStage: liveStage,
        loginStatus: tab ? String(tab.loginStatus || '') : (launchInfo.canLaunch ? '離線未開（可一鍵啟動專屬 Chrome 並秒登）' : '未偵測到開啟的瀏覽器分頁'),
        loginBlocked: !!(tab && tab.loginBlocked),
        loginKicked: !!(tab && tab.loginKicked),
        loginManualPause: !!(tab && tab.loginManualPause),
        loginAutoOnLive: !!(tab && tab.loginAutoOn),
        loginAttempts: tab ? (Number(tab.loginAttempts) || 0) : 0,
        loginRecoveries: tab ? (Number(tab.loginRecoveries) || 0) : 0,
        loginQueuePos: tab && Number.isFinite(Number(tab.loginQueuePos)) ? Number(tab.loginQueuePos) : -1,
        loginRetryInSec: tab ? (Number(tab.loginRetryInSec) || 0) : 0,
        loginChars: tab && Array.isArray(tab.loginChars) ? tab.loginChars : [],
        hpPct: tab ? tab.hpPct : null,
        mapName: tab ? String(tab.mapName || '') : '',
        autoMode: tab ? String(tab.autoMode || 'off') : 'off',
        controlCapable: !!(tab && tab.controlCapable && !tab.stale)
      });
    }
    const unmatchedTabs = [];
    for (const t of tabs) {
      if (usedTabs.has(t.tabId)) continue;
      if (t.stale && (now - (Number(t.updatedAt) || 0)) > 45000) continue;
      unmatchedTabs.push({
        tabId: String(t.tabId || ''),
        charKey: String(t.charKey || ''),
        server: String(t.server || 's2'),
        charName: cleanCharName(t.charName),
        loginAccount: String(t.loginAccount || ''),
        loginSlot: Number(t.loginSlot) || 1,
        loginStage: String(t.loginStage || (t.inWorld ? 'in-world' : 'login-screen')),
        loginStatus: String(t.loginStatus || ''),
        loginAutoOn: !!t.loginAutoOn,
        loginHasPassword: !!t.loginHasPassword,
        inWorld: !!t.inWorld,
        online: !!t.online,
        hostLabel: t.remoteNodeLabel || '本機',
        controlCapable: !!(t.controlCapable && !t.stale)
      });
    }
    summary.unmatchedTabCount = unmatchedTabs.length;
    const allTabs = tabs.filter(t => !(t.stale && (now - (Number(t.updatedAt) || 0)) > 45000)).map(t => ({
      tabId: String(t.tabId || ''),
      server: String(t.server || 's2'),
      charName: cleanCharName(t.charName),
      loginAccount: String(t.loginAccount || ''),
      hostLabel: t.remoteNodeLabel || '本機',
      inWorld: !!t.inWorld,
      online: !!t.online,
      loginStage: String(t.loginStage || (t.inWorld ? 'in-world' : 'login-screen')),
      label: '[' + (t.remoteNodeLabel || '本機') + ' · ' + String(t.server || 's2').toUpperCase() + '] ' + (cleanCharName(t.charName) || t.loginAccount || ('#' + String(t.tabId || '').slice(0, 6))) + (t.inWorld ? ' (線上)' : ' (' + String(t.loginStage || '登入頁') + ')')
    }));
    return {
      config: { ...monitorAccountsStore.config },
      summary,
      groups: [...groupSet].sort((a, b) => zhCollator.compare(a, b)),
      hosts: [...hostSet].sort((a, b) => (a === '本機' ? -1 : (b === '本機' ? 1 : zhCollator.compare(a, b)))),
      accounts: rows,
      unmatchedTabs,
      allTabs,
      events: monitorLoginEvents.slice(0, 60),
      updatedAt: monitorAccountsStore.updatedAt || now
    };
  };
  const loadMonitorAutoRevive = () => {
    try {
      if (!fs.existsSync(monitorAutoReviveFile)) return { enabled: true, delaySec: 3, resumeMoveAll: true, maxRetries: 3, updatedAt: 0 };
      const raw = JSON.parse(fs.readFileSync(monitorAutoReviveFile, 'utf8'));
      return {
        enabled: raw?.enabled !== false,
        delaySec: Math.max(1, Math.min(15, Math.round(Number(raw?.delaySec ?? 3)))),
        resumeMoveAll: raw?.resumeMoveAll !== false,
        maxRetries: Math.max(1, Math.min(8, Math.round(Number(raw?.maxRetries ?? 3)))),
        updatedAt: Number(raw?.updatedAt) || 0
      };
    } catch (_) { return { enabled: true, delaySec: 3, resumeMoveAll: true, maxRetries: 3, updatedAt: 0 }; }
  };
  let monitorAutoReviveState = loadMonitorAutoRevive();
  const saveMonitorAutoRevive = () => {
    try {
      ensureDirs(paths);
      atomicWriteFile(monitorAutoReviveFile, JSON.stringify({ version: 1, ...monitorAutoReviveState }, null, 2) + '\n');
      return true;
    } catch (_) { return false; }
  };
  const monitorAiConfigFile = path.join(paths.dataDir, 'monitor-ai-config.json');
  const monitorAiRunsFile = path.join(paths.dataDir, 'monitor-ai-runs.json');
  const monitorAiPlaybooksFile = path.join(paths.dataDir, 'monitor-ai-playbooks.json');
  const monitorAiSchedulesFile = path.join(paths.dataDir, 'monitor-ai-schedules.json');
  const monitorAiAutopilotFile = path.join(paths.dataDir, 'monitor-ai-autopilot.json');
  const monitorAiMemoryFile = path.join(paths.dataDir, 'monitor-ai-memory.json');
  const monitorCustomLocationsFile = path.join(paths.dataDir, 'monitor-custom-locations.json');
  const sanitizeCustomLocation = (raw, now = Date.now()) => {
    if (!raw || typeof raw !== 'object') return null;
    const name = String(raw.name || '').trim().slice(0, 40);
    const mapId = raw.mapId != null && raw.mapId !== '' && Number.isFinite(Number(raw.mapId))
      ? Math.round(Number(raw.mapId))
      : (raw.map != null && Number.isFinite(Number(raw.map)) ? Math.round(Number(raw.map)) : null);
    const toiFloor = Math.max(0, Math.min(100, Math.round(Number(raw.toiFloor) || 0)));
    const effMap = mapId != null ? mapId : (toiFloor > 0 ? (100 + toiFloor) : null);
    if (!name || effMap == null || !Number.isInteger(effMap) || effMap < 0) return null;
    const x = raw.x != null && raw.x !== '' && Number.isFinite(Number(raw.x)) && Number(raw.x) > 0 ? Math.round(Number(raw.x)) : null;
    const y = raw.y != null && raw.y !== '' && Number.isFinite(Number(raw.y)) && Number(raw.y) > 0 ? Math.round(Number(raw.y)) : null;
    const teleportId = Math.max(0, Math.round(Number(raw.teleportId) || 0));
    const defaultAutoMode = ['none', 'game', 'edison'].includes(raw.defaultAutoMode) ? raw.defaultAutoMode : 'none';
    const mapName = String(raw.mapName || '').trim().slice(0, 48);
    const category = String(raw.category || '練功').trim().slice(0, 16) || '練功';
    const note = String(raw.note || '').trim().slice(0, 80);
    const pinned = raw.pinned === true;
    const useCount = Math.max(0, Math.round(Number(raw.useCount) || 0));
    const lastUsedAt = Math.max(0, Math.round(Number(raw.lastUsedAt) || 0));
    const id = String(raw.id || ('loc_' + effMap + '_' + (x || 0) + '_' + (y || 0) + '_' + Math.random().toString(36).slice(2, 6))).trim().slice(0, 48);
    return { id, name, mapId: effMap, mapName, x, y, teleportId, toiFloor, defaultAutoMode, category, note, pinned, useCount, lastUsedAt, updatedAt: Number(raw.updatedAt) || now };
  };
  const sortCustomLocations = (arr) => arr.sort((a, b) =>
    (b.pinned ? 1 : 0) - (a.pinned ? 1 : 0) ||
    (b.lastUsedAt || b.updatedAt || 0) - (a.lastUsedAt || a.updatedAt || 0) ||
    (b.useCount || 0) - (a.useCount || 0)
  );
  const loadMonitorCustomLocationsData = () => {
    try {
      if (!fs.existsSync(monitorCustomLocationsFile)) return { items: [], recent: [] };
      const raw = JSON.parse(fs.readFileSync(monitorCustomLocationsFile, 'utf8'));
      const arr = Array.isArray(raw?.items) ? raw.items : (Array.isArray(raw) ? raw : []);
      const recArr = Array.isArray(raw?.recent) ? raw.recent : [];
      const items = sortCustomLocations(arr.map(x => sanitizeCustomLocation(x)).filter(Boolean)).slice(0, 60);
      const recent = recArr.map(x => sanitizeCustomLocation(x)).filter(Boolean).slice(0, 12);
      return { items, recent };
    } catch (_) {
      return { items: [], recent: [] };
    }
  };
  const __loadedLocs = loadMonitorCustomLocationsData();
  let monitorCustomLocations = __loadedLocs.items;
  let monitorRecentLocations = __loadedLocs.recent;
  const saveMonitorCustomLocations = () => {
    try {
      ensureDirs(paths);
      sortCustomLocations(monitorCustomLocations);
      atomicWriteFile(monitorCustomLocationsFile, JSON.stringify({ version: 2, updatedAt: Date.now(), items: monitorCustomLocations.slice(0, 60), recent: monitorRecentLocations.slice(0, 12) }, null, 2) + '\n');
      return true;
    } catch (_) { return false; }
  };
  const resolveKnownMapName = (mapId) => {
    if (mapId == null || !Number.isInteger(Number(mapId))) return '';
    const mid = Math.round(Number(mapId));
    try {
      for (const tab of monitorTabs.values()) {
        if (tab && Number(tab.mapId) === mid && tab.mapName && !/^地?圖\s*\d+$/.test(String(tab.mapName).trim())) {
          return String(tab.mapName).trim().slice(0, 48);
        }
      }
      for (const cat of monitorHuntCatalogBySrv.values()) {
        if (!Array.isArray(cat)) continue;
        const hit = cat.find(t => t && Number(t.map) === mid && t.name);
        if (hit) return String(hit.name).trim().slice(0, 48);
      }
    } catch (_) {}
    if (mid >= 101 && mid <= 200) return '傲慢之塔 ' + (mid - 100) + '樓';
    return '';
  };

  const recordMoveAllLocationMemory = (info, now = Date.now()) => {
    if (!info || info.mapId == null || !Number.isInteger(Number(info.mapId))) return;
    const mapId = Math.round(Number(info.mapId));
    const x = info.x != null && Number.isFinite(Number(info.x)) && Number(info.x) > 0 ? Math.round(Number(info.x)) : null;
    const y = info.y != null && Number.isFinite(Number(info.y)) && Number(info.y) > 0 ? Math.round(Number(info.y)) : null;
    const tpId = Math.max(0, Math.round(Number(info.teleportId) || 0));
    const toiFloor = Math.max(0, Math.min(100, Math.round(Number(info.toiFloor) || 0)));
    const autoMode = ['none', 'game', 'edison'].includes(info.autoMode) ? info.autoMode : 'none';
    const knownMapName = String(info.mapName || '').trim() || resolveKnownMapName(mapId);
    const rawName = String(info.spotName || info.destLabel || ('地圖 ' + mapId)).replace(/^[^\u4e00-\u9fffA-Za-z0-9]+/, '').trim();
    const isGenericMapName = !rawName || /^地?圖\s*\d+(?:\s*\(\d+,\d+\))?$/.test(rawName);
    const name = ((isGenericMapName && knownMapName) ? knownMapName : (rawName || ('地圖 ' + mapId))).slice(0, 40);
    let touched = false;
    // Match & bump existing saved custom location if same spot
    const hitSaved = monitorCustomLocations.find(l => l.mapId === mapId && (l.x || null) === x && (l.y || null) === y && (l.teleportId || 0) === tpId);
    if (hitSaved) {
      hitSaved.useCount = (hitSaved.useCount || 0) + 1;
      hitSaved.lastUsedAt = now;
      if (!hitSaved.mapName && knownMapName) hitSaved.mapName = knownMapName.slice(0, 48);
      touched = true;
    }
    // Always maintain recent destination memory (dedup by mapId+x+y+teleportId)
    const recKey = `${mapId}:${x || 0}:${y || 0}:${tpId}`;
    const existingIdx = monitorRecentLocations.findIndex(r => `${r.mapId}:${r.x || 0}:${r.y || 0}:${r.teleportId || 0}` === recKey);
    const prevRec = existingIdx >= 0 ? monitorRecentLocations.splice(existingIdx, 1)[0] : null;
    const prevIsGeneric = !prevRec?.name || /^地?圖\s*\d+$/.test(String(prevRec.name).trim());
    const recItem = sanitizeCustomLocation({
      id: prevRec?.id || ('rec_' + mapId + '_' + (x || 0) + '_' + (y || 0)),
      name: (!prevIsGeneric && prevRec?.name) ? prevRec.name : name,
      mapId,
      mapName: String(knownMapName || prevRec?.mapName || '').slice(0, 48),
      x, y, teleportId: tpId, toiFloor,
      defaultAutoMode: autoMode,
      category: '最近',
      useCount: (prevRec?.useCount || 0) + 1,
      lastUsedAt: now,
      updatedAt: now
    }, now);
    if (recItem) {
      monitorRecentLocations.unshift(recItem);
      if (monitorRecentLocations.length > 12) monitorRecentLocations = monitorRecentLocations.slice(0, 12);
      touched = true;
    }
    if (touched) saveMonitorCustomLocations();
  };

  // =========================================================================
  // Console-Level Hit-Return Engine (被打飛自動回到掛機點 + 超過 N 次停止掛機)
  // =========================================================================
  const monitorHitReturnFile = path.join(paths.dataDir, 'monitor-hit-return.json');
  const loadMonitorHitReturnCfg = () => {
    try {
      if (!fs.existsSync(monitorHitReturnFile)) return { enabled: false, maxHits: 3, delaySec: 8, windowMin: 60, countDeath: true, updatedAt: 0 };
      const raw = JSON.parse(fs.readFileSync(monitorHitReturnFile, 'utf8'));
      return {
        enabled: raw?.enabled === true,
        maxHits: Math.max(1, Math.min(20, Math.round(Number(raw?.maxHits ?? 3)))),
        delaySec: Math.max(2, Math.min(180, Math.round(Number(raw?.delaySec ?? 8)))),
        windowMin: Math.max(0, Math.min(720, Math.round(Number(raw?.windowMin ?? 60)))),
        countDeath: raw?.countDeath !== false,
        updatedAt: Number(raw?.updatedAt) || 0
      };
    } catch (_) { return { enabled: false, maxHits: 3, delaySec: 8, windowMin: 60, countDeath: true, updatedAt: 0 }; }
  };
  let monitorHitReturnCfg = loadMonitorHitReturnCfg();
  const saveMonitorHitReturnCfg = () => {
    try {
      ensureDirs(paths);
      atomicWriteFile(monitorHitReturnFile, JSON.stringify({ version: 1, ...monitorHitReturnCfg }, null, 2) + '\n');
      return true;
    } catch (_) { return false; }
  };
  const monitorHitReturnTrack = new Map(); // charKey -> { spot, hitTimes, stage, lastHitAt, lastHitReason, returnAt, totalReturns, lastKnockoutId, manualSuppressUntil, prevPos, stableHuntSince, lastDispatchAt, returningSince, wasDeadAtSpot }
  const monitorDeadWatch = new Map(); // charKey -> { deadSince, lastReviveAt, tries, wasInMoveAll, revivedAt, resumedAt }
  const getHitReturnRec = (ck) => {
    let r = monitorHitReturnTrack.get(ck);
    if (!r) {
      r = {
        spot: null, hitTimes: [], stage: 'idle', lastHitAt: 0, lastHitReason: '',
        returnAt: 0, totalReturns: 0, lastKnockoutId: 0, manualSuppressUntil: 0,
        prevPos: null, stableHuntSince: 0, lastDispatchAt: 0, returningSince: 0, wasDeadAtSpot: false
      };
      monitorHitReturnTrack.set(ck, r);
    }
    return r;
  };
  const pruneHitReturnHits = (rec, now = Date.now()) => {
    const winMin = Number(monitorHitReturnCfg.windowMin) || 0;
    if (winMin > 0) {
      const cut = now - winMin * 60000;
      rec.hitTimes = (rec.hitTimes || []).filter(t => t >= cut);
    }
    return rec.hitTimes.length;
  };
  const anchorHitReturnSpot = (charKey, spot, now = Date.now()) => {
    if (!charKey || !spot || spot.mapId == null) return;
    const rec = getHitReturnRec(charKey);
    rec.spot = {
      mapId: Math.round(Number(spot.mapId)),
      x: spot.x != null && Number.isFinite(Number(spot.x)) && Number(spot.x) > 0 ? Math.round(Number(spot.x)) : null,
      y: spot.y != null && Number.isFinite(Number(spot.y)) && Number(spot.y) > 0 ? Math.round(Number(spot.y)) : null,
      teleportId: Math.max(0, Math.round(Number(spot.teleportId) || 0)),
      toiFloor: Math.max(0, Math.min(100, Math.round(Number(spot.toiFloor) || 0))),
      spotName: String(spot.spotName || spot.mapName || ('地圖 ' + spot.mapId)).slice(0, 48),
      autoMode: ['game', 'edison'].includes(spot.autoMode) ? spot.autoMode : 'game',
      anchoredAt: now
    };
    if (rec.stage === 'idle') rec.stage = 'watching';
  };
  const suppressHitReturnForTargets = (charsOrKeys, durationMs = 25000, now = Date.now()) => {
    if (!Array.isArray(charsOrKeys)) return;
    for (const item of charsOrKeys) {
      const ck = typeof item === 'string' ? item : String(item?.charKey || item?.tabId || '').trim();
      if (!ck) continue;
      const rec = getHitReturnRec(ck);
      rec.manualSuppressUntil = Math.max(rec.manualSuppressUntil || 0, now + durationMs);
    }
  };
  const buildHitReturnView = (chars, now = Date.now()) => {
    const cfg = monitorHitReturnCfg;
    let watchingCount = 0, returningCount = 0, stoppedCount = 0, totalReturns = 0;
    const stoppedNames = [];
    const activeEntries = [];
    for (const c of (chars || [])) {
      const ck = String(c?.charKey || c?.tabId || '').trim();
      if (!ck) continue;
      const rec = monitorHitReturnTrack.get(ck);
      if (!rec) continue;
      const cnt = pruneHitReturnHits(rec, now);
      totalReturns += rec.totalReturns || 0;
      if (rec.stage === 'stopped-limit') {
        stoppedCount++;
        stoppedNames.push(stripRemoteCharTag(c.charName || ck));
      } else if (rec.stage === 'waiting-return' || rec.stage === 'returning') {
        returningCount++;
      } else if (rec.spot) {
        watchingCount++;
      }
      if (rec.spot || cnt > 0 || rec.stage === 'stopped-limit') {
        activeEntries.push({
          charKey: ck,
          tabId: c.tabId || '',
          charName: stripRemoteCharTag(c.charName || ck),
          stage: rec.stage,
          hitCount: cnt,
          maxHits: cfg.maxHits,
          totalReturns: rec.totalReturns || 0,
          spotLabel: rec.spot ? (rec.spot.spotName + (rec.spot.x && rec.spot.y ? ` (${rec.spot.x},${rec.spot.y})` : '')) : '',
          lastHitReason: rec.lastHitReason || '',
          lastHitAt: rec.lastHitAt || 0
        });
      }
    }
    return {
      ...cfg,
      watchingCount,
      returningCount,
      stoppedCount,
      totalReturns,
      stoppedNames: stoppedNames.slice(0, 8),
      entries: activeEntries.slice(0, 40)
    };
  };

  // =========================================================================
  // Per-Character Hunting Spot System (各角色自動練功系統管理 v2)
  // 傳統自動練功管理引擎：角色啟動/進圖自動前往、死亡復活返場、城鎮回血整備返場、
  // 偏離自動回點、停掛速補AUTO、備用點自動切換、分時段排程與連續受阻保護
  // =========================================================================
  const monitorCharSpotsFile = path.join(paths.dataDir, 'monitor-char-spots.json');
  const defaultCharSpotsConfig = () => ({
    guardEnabled: true,
    guardTargets: null,
    autoStartOnBoot: true,
    bootDelaySec: 4,
    townReturnDelaySec: 6,
    defaultDriftRadius: 28,
    defaultMaxReturns: 3,
    returnWindowMin: 60,
    defaultRetryDelaySec: 8,
    maxConsecutiveFails: 5,
    autoEnsureAutoOn: true,
    skipPk: true,
    autoRevive: true,
    respectHumanStagger: true,
    updatedAt: 0
  });
  const sanitizeCharSpotConfig = (raw, prev = null) => {
    const base = { ...defaultCharSpotsConfig(), ...(prev && typeof prev === 'object' ? prev : {}) };
    if (!raw || typeof raw !== 'object') return base;
    return {
      guardEnabled: raw.guardEnabled !== undefined ? !!raw.guardEnabled : base.guardEnabled,
      guardTargets: Array.isArray(raw.guardTargets)
        ? [...new Set(raw.guardTargets.map(k => String(k).trim().slice(0, 128)).filter(Boolean))].slice(0, 500)
        : raw.guardTargets === null ? null : base.guardTargets,
      autoStartOnBoot: raw.autoStartOnBoot !== undefined ? !!raw.autoStartOnBoot : base.autoStartOnBoot,
      bootDelaySec: raw.bootDelaySec != null ? Math.max(2, Math.min(60, Math.round(Number(raw.bootDelaySec) || 4))) : base.bootDelaySec,
      townReturnDelaySec: raw.townReturnDelaySec != null ? Math.max(2, Math.min(120, Math.round(Number(raw.townReturnDelaySec) || 6))) : base.townReturnDelaySec,
      defaultDriftRadius: raw.defaultDriftRadius != null ? Math.max(6, Math.min(150, Math.round(Number(raw.defaultDriftRadius) || 28))) : base.defaultDriftRadius,
      defaultMaxReturns: raw.defaultMaxReturns != null ? Math.max(0, Math.min(50, Math.round(Number(raw.defaultMaxReturns)))) : base.defaultMaxReturns,
      returnWindowMin: raw.returnWindowMin != null ? Math.max(0, Math.min(720, Math.round(Number(raw.returnWindowMin)))) : base.returnWindowMin,
      defaultRetryDelaySec: raw.defaultRetryDelaySec != null ? Math.max(2, Math.min(120, Math.round(Number(raw.defaultRetryDelaySec) || 8))) : base.defaultRetryDelaySec,
      maxConsecutiveFails: raw.maxConsecutiveFails != null ? Math.max(2, Math.min(20, Math.round(Number(raw.maxConsecutiveFails) || 5))) : base.maxConsecutiveFails,
      autoEnsureAutoOn: raw.autoEnsureAutoOn !== undefined ? !!raw.autoEnsureAutoOn : base.autoEnsureAutoOn,
      skipPk: raw.skipPk !== undefined ? !!raw.skipPk : base.skipPk,
      autoRevive: raw.autoRevive !== undefined ? !!raw.autoRevive : base.autoRevive,
      respectHumanStagger: raw.respectHumanStagger !== undefined ? !!raw.respectHumanStagger : base.respectHumanStagger,
      updatedAt: Number(raw.updatedAt) || Date.now()
    };
  };
  const sanitizeCharSpotDest = (raw) => {
    if (!raw || typeof raw !== 'object') return null;
    const rawMap = raw.mapId != null && raw.mapId !== '' && Number.isFinite(Number(raw.mapId))
      ? Math.round(Number(raw.mapId))
      : (raw.map != null && raw.map !== '' && Number.isFinite(Number(raw.map)) ? Math.round(Number(raw.map)) : null);
    const toiFloor = Math.max(0, Math.min(100, Math.round(Number(raw.toiFloor) || 0)));
    const mapId = rawMap != null ? rawMap : (toiFloor > 0 ? (100 + toiFloor) : null);
    const teleportId = Math.max(0, Math.round(Number(raw.teleportId) || 0));
    if ((mapId == null && teleportId <= 0) || (mapId != null && mapId < 0) || !Number.isSafeInteger(teleportId)) return null;
    const x = raw.x != null && raw.x !== '' && Number.isFinite(Number(raw.x)) && Number(raw.x) > 0 ? Math.round(Number(raw.x)) : null;
    const y = raw.y != null && raw.y !== '' && Number.isFinite(Number(raw.y)) && Number(raw.y) > 0 ? Math.round(Number(raw.y)) : null;
    if ((x == null) !== (y == null)) return null;
    const mapName = String(raw.mapName || '').trim().slice(0, 48) || (mapId != null ? resolveKnownMapName(mapId) : '');
    const rawSpotName = String(raw.spotName || raw.name || '').trim().slice(0, 48);
    const spotName = rawSpotName || mapName || (toiFloor > 0 ? ('傲慢之塔 ' + toiFloor + '樓') : (mapId != null ? ('地圖 ' + mapId) : ('傳送 #' + teleportId)));
    const autoMode = ['game', 'edison', 'path', 'none'].includes(String(raw.autoMode || '')) ? String(raw.autoMode) : 'game';
    const patrolRadius = Math.max(0, Math.min(60, Math.round(Number(raw.patrolRadius ?? 16))));
    const arriveRadius = Math.max(1, Math.min(20, Math.round(Number(raw.arriveRadius ?? 2)))) || 2;
    const tightPack = raw.tightPack === true;
    const nativeAutoPreset = String(raw.nativeAutoPreset || '').trim().slice(0, 48);
    return {
      spotName,
      mapId: mapId != null ? mapId : null,
      mapName,
      x,
      y,
      teleportId,
      toiFloor,
      autoMode,
      patrolRadius,
      arriveRadius,
      tightPack,
      nativeAutoPreset
    };
  };
  const sanitizeCharSpotProfile = (charKey, raw, prev = null, now = Date.now()) => {
    const ck = String(charKey || raw?.charKey || prev?.charKey || '').trim().slice(0, 128);
    if (!ck || isUnsafeObjKey(ck)) return null;
    // Old profiles only persisted enabled. Keep an explicit stop across edits
    // and service restarts until the user requests start.
    const runState = ['running', 'paused', 'stopped'].includes(raw?.runState)
      ? raw.runState : raw?.enabled === false ? (prev?.runState === 'stopped' ? 'stopped' : 'paused')
        : raw?.enabled === true ? 'running' : prev?.runState || 'running';
    const primary = raw?.primary !== undefined ? sanitizeCharSpotDest(raw.primary) : (prev?.primary ? sanitizeCharSpotDest(prev.primary) : null);
    const rawBk = raw?.backup !== undefined ? raw.backup : prev?.backup;
    const bkDest = rawBk ? sanitizeCharSpotDest(rawBk) : null;
    const backup = bkDest ? { enabled: rawBk?.enabled !== false, ...bkDest } : null;
    const rawFavs = Array.isArray(raw?.favorites) ? raw.favorites : (Array.isArray(prev?.favorites) ? prev.favorites : []);
    const favorites = [];
    const seenFav = new Set();
    for (const f of rawFavs) {
      const fd = sanitizeCharSpotDest(f);
      if (!fd) continue;
      const fk = `${fd.mapId ?? ''}:${fd.x ?? 0}:${fd.y ?? 0}:${fd.teleportId}:${fd.spotName}`;
      if (seenFav.has(fk)) continue;
      seenFav.add(fk);
      favorites.push({ id: String(f?.id || ('fav_' + Math.random().toString(36).slice(2, 7))).slice(0, 32), ...fd });
      if (favorites.length >= 6) break;
    }
    const cleanHours = String(raw?.activeHours ?? prev?.activeHours ?? '00:00-24:00').trim().slice(0, 20);
    const onLimRaw = String(raw?.onLimitAction ?? prev?.onLimitAction ?? 'rest').trim();
    const onLimitAction = ['rest', 'fallback', 'keep'].includes(onLimRaw) ? onLimRaw : 'rest';
    return {
      charKey: ck,
      charName: String(raw?.charName || prev?.charName || '').replace(/^\[☁[^\]]+\]\s*/, '').trim().slice(0, 48),
      server: String(raw?.server || prev?.server || 's2').trim().slice(0, 16),
      runState,
      enabled: runState === 'running',
      priority: Math.max(1, Math.min(9, Math.round(Number(raw?.priority ?? prev?.priority ?? 5)))),
      groupTag: String(raw?.groupTag ?? prev?.groupTag ?? '').trim().slice(0, 24),
      note: String(raw?.note ?? prev?.note ?? '').trim().slice(0, 100),
      primary,
      backup,
      favorites,
      driftRadius: (raw?.driftRadius !== undefined)
        ? (raw.driftRadius === null || raw.driftRadius === '' ? null : Math.max(6, Math.min(150, Math.round(Number(raw.driftRadius)))))
        : (prev?.driftRadius ?? null),
      maxReturns: (raw?.maxReturns !== undefined)
        ? (raw.maxReturns === null || raw.maxReturns === '' ? null : Math.max(0, Math.min(50, Math.round(Number(raw.maxReturns)))))
        : (prev?.maxReturns ?? null),
      retryDelaySec: (raw?.retryDelaySec !== undefined)
        ? (raw.retryDelaySec === null || raw.retryDelaySec === '' ? null : Math.max(2, Math.min(120, Math.round(Number(raw.retryDelaySec)))))
        : (prev?.retryDelaySec ?? null),
      onLimitAction,
      autoEnsureAutoOn: (raw?.autoEnsureAutoOn !== undefined)
        ? (raw.autoEnsureAutoOn === null ? null : !!raw.autoEnsureAutoOn)
        : (prev?.autoEnsureAutoOn ?? null),
      minHpToReturnPct: Math.max(0, Math.min(95, Math.round(Number(raw?.minHpToReturnPct ?? prev?.minHpToReturnPct ?? 60)))),
      minGoldToDepart: Math.max(0, Math.min(100000000, Math.round(Number(raw?.minGoldToDepart ?? prev?.minGoldToDepart ?? 0)))),
      scheduleEnabled: raw?.scheduleEnabled !== undefined ? !!raw.scheduleEnabled : !!(prev?.scheduleEnabled),
      activeHours: /^\d{1,2}:\d{2}\s*-\s*\d{1,2}:\d{2}$/.test(cleanHours) ? cleanHours.replace(/\s+/g, '') : '00:00-24:00',
      updatedAt: Number(raw?.updatedAt) || now
    };
  };
  const sanitizeCharSpotPlan = (raw, now = Date.now()) => {
    if (!raw || typeof raw !== 'object') return null;
    const name = String(raw.name || '').trim().slice(0, 48);
    if (!name) return null;
    const spotsOut = {};
    const srcSpots = (raw.spots && typeof raw.spots === 'object') ? raw.spots : {};
    let cnt = 0;
    for (const [k, v] of Object.entries(srcSpots)) {
      const sp = sanitizeCharSpotProfile(k, v, null, now);
      if (sp && sp.primary) { spotsOut[sp.charKey] = sp; cnt++; }
      if (cnt >= 200) break;
    }
    return {
      id: String(raw.id || ('csp_' + now.toString(36) + '_' + Math.random().toString(36).slice(2, 6))).slice(0, 48),
      name,
      note: String(raw.note || '').trim().slice(0, 100),
      spotCount: cnt,
      spots: spotsOut,
      updatedAt: Number(raw.updatedAt) || now
    };
  };
  const loadMonitorCharSpots = () => {
    try {
      if (!fs.existsSync(monitorCharSpotsFile)) return { config: defaultCharSpotsConfig(), spots: {}, plans: [] };
      const raw = JSON.parse(fs.readFileSync(monitorCharSpotsFile, 'utf8'));
      const cfg = sanitizeCharSpotConfig(raw?.config);
      const spots = {};
      if (raw?.spots && typeof raw.spots === 'object') {
        let n = 0;
        for (const [k, v] of Object.entries(raw.spots)) {
          const sp = sanitizeCharSpotProfile(k, v);
          if (sp) { spots[sp.charKey] = sp; n++; }
          if (n >= 200) break;
        }
      }
      const plans = Array.isArray(raw?.plans) ? raw.plans.map(p => sanitizeCharSpotPlan(p)).filter(Boolean).slice(0, 20) : [];
      return { config: cfg, spots, plans };
    } catch (_) {
      return { config: defaultCharSpotsConfig(), spots: {}, plans: [] };
    }
  };
  let monitorCharSpotsState = loadMonitorCharSpots();
  // Starting a subset with the global switch off must not arm previously
  // configured characters outside that selection. A manual off/on resets scope.
  const guardApplies = ck => {
    const cfg = monitorCharSpotsState.config;
    return cfg.guardEnabled && (!cfg.guardTargets || cfg.guardTargets.includes(ck));
  };
  const armSpotTargets = (keys, now) => {
    const cfg = monitorCharSpotsState.config;
    if (!cfg.guardEnabled) cfg.guardTargets = [];
    if (cfg.guardTargets) cfg.guardTargets = [...new Set([...cfg.guardTargets, ...keys])];
    cfg.guardEnabled = true;
    cfg.updatedAt = now;
  };
  const saveMonitorCharSpots = () => {
    try {
      ensureDirs(paths);
      atomicWriteFile(monitorCharSpotsFile, JSON.stringify({
        version: 2,
        updatedAt: Date.now(),
        config: monitorCharSpotsState.config,
        spots: monitorCharSpotsState.spots,
        plans: monitorCharSpotsState.plans
      }, null, 2) + '\n');
      return true;
    } catch (err) {
      eventLog.add('error', 'system', 'spot-save', '練功設定儲存失敗', null, { reason: err.code });
      return false;
    }
  };
  const monitorCharSpotTrack = new Map(); // charKey -> runtime track
  const resolveCharSpotProfile = (ck) => {
    const key = String(ck || '').trim();
    if (!key) return null;
    if (monitorCharSpotsState.spots[key]) return monitorCharSpotsState.spots[key];
    const stripped = key.replace(/^remote:[^:]+:/, '');
    if (stripped && stripped !== key) {
      if (monitorCharSpotsState.spots[stripped]) return monitorCharSpotsState.spots[stripped];
      for (const [k, v] of Object.entries(monitorCharSpotsState.spots)) {
        if (k.endsWith(':' + stripped)) return v;
      }
    }
    return null;
  };
  const getCharSpotTrack = (ck) => {
    let r = monitorCharSpotTrack.get(ck);
    if (!r) {
      r = {
        activeSlot: 'primary',
        stage: 'idle',
        recoveryAttempts: 0,
        recovering: false,
        diagnosis: '',
        cmdId: '',
        dueAt: 0,
        watch: null,
        autoAttempts: 0,
        generation: 0,
        returnTimes: [],
        totalReturns: 0,
        totalDispatches: 0,
        failoverCount: 0,
        consecutiveFails: 0,
        lastDispatchAt: 0,
        lastReturnAt: 0,
        lastDriftAt: 0,
        lastDriftReason: '',
        lastKnockoutId: 0,
        lastReviveAt: 0,
        countedDeathAt: 0,
        returnAt: 0,
        returningSince: 0,
        arrivedAt: 0,
        restedAt: 0,
        restReason: '',
        autoEnsureAt: 0,
        everAtSpot: false,
        everSeenInWorld: false,
        bootDetectedAt: 0,
        lastInWorldAt: 0,
        lastTabId: '',
        lastSessionStartedAt: 0,
        townRecoverSince: 0,
        prevPos: null
      };
      monitorCharSpotTrack.set(ck, r);
    }
    return r;
  };
  const pruneCharSpotReturns = (trk, now = Date.now()) => {
    const winMin = Number(monitorCharSpotsState.config.returnWindowMin) || 0;
    if (!Array.isArray(trk.returnTimes)) trk.returnTimes = [];
    if (winMin > 0) {
      const cutoff = now - winMin * 60000;
      trk.returnTimes = trk.returnTimes.filter(ts => ts >= cutoff);
    }
    return trk.returnTimes.length;
  };
  const isWithinActiveHours = (hoursStr, now = Date.now()) => {
    const m = /^(\d{1,2}):(\d{2})-(\d{1,2}):(\d{2})$/.exec(String(hoursStr || '').trim());
    if (!m) return true;
    const sMin = Number(m[1]) * 60 + Number(m[2]);
    const eMin = Number(m[3]) * 60 + Number(m[4]);
    if (sMin === eMin || (sMin === 0 && eMin >= 1440)) return true;
    const d = new Date(now);
    const cur = d.getHours() * 60 + d.getMinutes();
    if (sMin < eMin) return cur >= sMin && cur < eMin;
    return cur >= sMin || cur < eMin; // overnight window e.g. 22:00-06:00
  };
  const getActiveCharSpotDest = (prof, trk) => {
    if (!prof) return null;
    if (trk?.activeSlot === 'backup' && prof.backup && prof.backup.enabled && (prof.backup.mapId != null || prof.backup.teleportId > 0)) {
      return prof.backup;
    }
    return prof.primary || null;
  };
  const formatCharSpotLabel = (dest) => {
    if (!dest) return '';
    const nm = dest.spotName || dest.mapName || (dest.mapId != null ? ('地圖 ' + dest.mapId) : '未命名');
    const xy = (dest.x != null && dest.y != null) ? ` (${dest.x},${dest.y})` : '';
    return nm.includes('(') ? nm : (nm + xy);
  };
  const spotEvent = (level, code, message, c, trk, dest, details = {}) => {
    const distance = dest ? spotRuntime.position(c, dest, trk, 0).distance : null;
    eventLog.add(level, 'spot', code, message, c, {
      mapId: c.mapId, x: c.x, y: c.y, targetMap: dest?.mapId, targetX: dest?.x, targetY: dest?.y,
      radius: dest?.arriveRadius, distance, slot: trk.activeSlot, stage: trk.stage,
      cmdId: trk.cmdId, mode: dest?.autoMode, attempt: trk.consecutiveFails, ...details
    });
  };
  const resetSpotTrip = (trk, now) => {
    Object.assign(trk, {
      generation: trk.generation + 1, stage: 'idle', watch: null, idleProbe: null, cmdId: '', rejected: '', manualTrip: null,
      dueAt: 0, returningSince: 0, returnAt: 0, arrivedAt: 0, autoEnsureAt: 0, autoAttempts: 0,
      lastDispatchAt: 0, townRecoverSince: 0, landingMap: null, everAtSpot: false, bootDetectedAt: now,
      restedAt: 0, restReason: '', diagnosis: '', recovering: false, consecutiveFails: 0, recoveryAttempts: 0,
      consecutiveDeaths: 0, deathTimes: [], lastDeathAt: 0, deathBackoffSec: 0, onBackupRoute: false, avoidLasMaps: [],
      lastDriftReason: '', lastDriftAt: 0, returnTimes: [], autoConfirmed: false, lastTravelStage: ''
    });
  };
  const setSpotRunState = (ck, original, trk, state, now) => {
    const prof = original.charKey === ck ? original : { ...original, charKey: ck };
    monitorCharSpotsState.spots[ck] = prof;
    const resume = prof.runState === 'paused' && state === 'running';
    prof.runState = state;
    prof.enabled = state === 'running';
    prof.updatedAt = now;
    if (state === 'paused' || resume) {
      Object.assign(trk, { generation: trk.generation + 1, watch: null, idleProbe: null, recovering: false,
        stage: 'idle', cmdId: '', diagnosis: '', restReason: '', returnAt: 0, autoAttempts: 0, lastDispatchAt: 0 });
    } else resetSpotTrip(trk, now);
    if (state === 'stopped') {
      trk.activeSlot = 'primary';
      trk.totalReturns = trk.failoverCount = trk.totalDispatches = 0;
    }
    return { prof, resume };
  };
  const stopSpotTasks = async (characters) => {
    for (const c of characters) {
      const q = monitorCmdQueues.get(c.tabId);
      if (q) monitorCmdQueues.set(c.tabId, q.filter(cmd => !cmd.payload?.spotRun));
      const ck = String(c.charKey || c.tabId || '').trim();
      if (monitorMoveAll?.members) {
        const mRec = monitorMoveAll.members.get(ck) || [...monitorMoveAll.members.values()].find(m => m && (m.tabId === c.tabId || (ck && m.charKey === ck)));
        if (mRec) { mRec.stoppedManually = true; mRec.ackDetail = '⏹ 已由練功點停止／熔斷中止'; }
      }
      const dw = ck ? monitorDeadWatch.get(ck) : null;
      if (dw) dw.wasInMoveAll = false;
    }
    const targets = characters.filter(c => c.tabId && c.online && !c.stale && c.controlCapable && !c.basicOnly);
    const send = (action, list, more = {}) => dispatchMonitorControl({
      action, targets: list.map(c => c.tabId), payload: { spotStop: true, ...more },
      skipPk: false, humanStagger: false, staggerMs: 0
    });
    let dispatchedCount = 0;
    if (targets.length) {
      const commands = [send('group-hunt-stop', targets)];
      // Existing clients only cancel the route on group-hunt-stop.
      for (const [action, list] of [['path-hunt-stop', targets.filter(c => spotRuntime.active(c.pathHuntStage))],
        ['game-auto', targets.filter(c => c.gameAutoOn)], ['edison-auto', targets.filter(c => c.edisonAutoOn)]]) {
        if (list.length) commands.push(send(action, list, { on: false }));
      }
      const results = await Promise.allSettled(commands);
      dispatchedCount = results[0].value?.dispatchedCount || 0;
      if (results.some(r => r.status === 'rejected' || !r.value?.ok)) {
        eventLog.add('warn', 'control', 'stop-partial', '部分停止指令未送達，請確認角色連線');
      }
    }
    const unconfirmedCount = characters.length - dispatchedCount;
    if (unconfirmedCount) {
      for (const c of characters.filter(c => !targets.includes(c))) {
        eventLog.add('warn', 'control', 'stop-unconfirmed', '分頁離線或暫不可控，無法確認即時停止', c);
      }
    }
    return { dispatchedCount, unconfirmedCount };
  };
  const resolveNativeAutoPatchByName = (presetName) => {
    const nm = String(presetName || '').trim();
    if (!nm) return null;
    const hit = (groupAutoPresets || []).find(p => p && String(p.name || '').trim() === nm);
    return (hit && hit.settings && typeof hit.settings === 'object') ? hit.settings : null;
  };
  const buildCharSpotLiveForChar = (c, now = Date.now()) => {
    const ck = String(c?.charKey || c?.tabId || '').trim();
    const prof = ck ? resolveCharSpotProfile(ck) : null;
    const cfg = monitorCharSpotsState.config;
    if (!prof || !prof.primary) {
      return {
        assigned: false,
        enabled: false,
        stage: 'unassigned',
        runState: 'stopped',
        stageLabel: '📍 未設練功點',
        activeSlot: 'primary',
        spotName: '',
        spotLabel: '',
        mapId: null,
        x: null,
        y: null,
        autoMode: 'game',
        backupEnabled: false,
        backupLabel: '',
        dist: null,
        sameMap: false,
        returnCount: 0,
        maxReturns: cfg.defaultMaxReturns,
        onLimitAction: 'rest',
        nativeAutoPreset: '',
        groupTag: '',
        note: ''
      };
    }
    const trk = getCharSpotTrack(ck);
    const dest = getActiveCharSpotDest(prof, trk) || prof.primary;
    const retCnt = pruneCharSpotReturns(trk, now);
    const maxRet = prof.maxReturns != null ? prof.maxReturns : cfg.defaultMaxReturns;
    const driftRad = prof.driftRadius != null ? prof.driftRadius : cfg.defaultDriftRadius;
    const { sameMap, distance: dist, reached, radius } = spotRuntime.position(c, dest, trk, driftRad);
    const isMoving = !!spotRuntime.active(c.groupHuntStage);
    const isAutoOn = spotRuntime.autoOn(c, dest.autoMode);
    const isDead = !!(c?.dead || (c?.inWorld && c?.hp != null && c?.maxHp > 0 && c.hp <= 0));
    const isSafe = c?.zoneKind === 'safe';
    const schedOk = !prof.scheduleEnabled || isWithinActiveHours(prof.activeHours, now);

    let stage = 'idle';
    let stageLabel = '📍 待出發';
    if (prof.runState === 'stopped') {
      stage = 'stopped';
      stageLabel = '⏹ 已停止練功';
    } else if (!prof.enabled) {
      stage = 'paused';
      stageLabel = '⏸ 已暫停練功';
    } else if (!guardApplies(ck)) {
      stage = 'guard-off';
      stageLabel = cfg.guardEnabled ? '待啟動 · 未列入本次範圍' : '守衛總開關已關閉';
    } else if (!c || !c.online || c.stale || !c.inWorld) {
      stage = 'offline';
      stageLabel = '🔌 離線/未進圖';
    } else if (cfg.skipPk && c.pkEnabled) {
      stage = 'pk-paused';
      stageLabel = '⚔ PK暫停';
    } else if (isDead) {
      stage = trk.stage === 'reviving' ? 'reviving' : 'dead';
      stageLabel = trk.stage === 'reviving' ? '💫 自動復活中' : '💀 死亡待復活';
    } else if (trk.stage === 'schedule-rest' || (cfg.guardEnabled && !schedOk)) {
      stage = 'schedule-rest';
      stageLabel = '⏰ 排程休息中';
    } else if (trk.stage === 'blocked') {
      stage = 'blocked';
      stageLabel = `⛔ 出發受阻 (${trk.consecutiveFails || 0}次)`;
    } else if (trk.stage === 'resting') {
      stage = 'resting';
      stageLabel = `💤 達上限休息 (${retCnt}/${maxRet})`;
    } else if (spotRuntime.otherTrip(trk, c, now)) {
      stage = 'waiting-task';
      stageLabel = '等待其他移動任務完成';
    } else if (!c.controlCapable || c.basicOnly || spotRuntime.busy(c) || spotRuntime.held(c) || monitorSustainedMode.mode !== 'off') {
      stage = 'waiting-task';
      stageLabel = !c.controlCapable || c.basicOnly ? '等待可控制的分頁'
        : c.manualTakeover ? ('🖐 玩家手動接管中（已禮讓' + (c.manualTakeoverReason ? (' · ' + c.manualTakeoverReason) : '') + '）')
        : spotRuntime.held(c) ? '等待解除受控或休息'
        : '等待其他任務完成';
    } else if (trk.stage === 'town-recover') {
      const minHp = prof.minHpToReturnPct ?? 60;
      stage = 'town-recover';
      stageLabel = `🏥 城鎮回血 (${c?.hpPct ?? '?'}%/${minHp}%)`;
    } else if (!isMoving && !reached && prof.minGoldToDepart > 0 && c.gold != null && c.gold < prof.minGoldToDepart) {
      stage = 'waiting-gold';
      stageLabel = '金幣不足 · 需 ' + prof.minGoldToDepart;
    } else if (trk.recovering) {
      stage = 'recovering';
      stageLabel = '重新尋路 · ' + Math.max(0, Math.ceil((trk.returnAt - now) / 1000)) + ' 秒後重試';
    } else if (trk.stage === 'boot-wait') {
      const remSec = Math.max(0, Math.ceil(((trk.returnAt || now) - now) / 1000));
      stage = 'boot-wait';
      stageLabel = remSec > 0 ? `🚀 ${remSec}s後自動出發` : '🚀 準備自動出發';
    } else if (trk.stage === 'waiting-return') {
      const remSec = Math.max(0, Math.ceil(((trk.returnAt || now) - now) / 1000));
      stage = 'waiting-return';
      stageLabel = `⏳ ${remSec}s後返場 (${retCnt}/${maxRet || '∞'})`;
    } else if (isMoving || trk.stage === 'returning' || trk.stage === 'boot-deploying') {
      stage = trk.stage === 'returning' ? 'returning' : (trk.stage === 'boot-deploying' ? 'boot-deploying' : 'moving');
      stageLabel = trk.stage === 'returning'
        ? `🔄 返場中 (${retCnt}/${maxRet || '∞'})`
        : (trk.stage === 'boot-deploying' ? '🚀 啟動前往中' : '🧭 前往練功點');
      if (trk.dueAt > now) stageLabel = '等待出發 · ' + Math.ceil((trk.dueAt - now) / 1000) + ' 秒';
      else if (isMoving && trk.watch?.detouring) stageLabel = '繞路中 · 持續前進';
      else if (isMoving) {
        const phase = String(c.groupHuntStage);
        stageLabel = phase.includes('warp') ? '傳送中' : phase.includes('walk') ? '步行尋路中'
          : phase.includes('settle') ? '確認落點中' : phase.includes('climb') ? '跨樓層移動中' : stageLabel;
      }
    } else if (reached) {
      if (isAutoOn) {
        stage = trk.activeSlot === 'backup' ? 'fallback-active' : 'hunting';
        stageLabel = (trk.activeSlot === 'backup' ? '🔀 備點掛機' : '✅ 守點掛機') + (dist != null ? ` (${dist}格)` : '');
      } else {
        stage = 'at-spot';
        stageLabel = (dest.autoMode === 'none' ? '📍 已到位 · 僅移動' : isSafe ? '📍 已到位 · 安全區' : '📍 已到位待開AUTO') + (dist != null ? ` (${dist}格)` : '');
      }
    } else {
      stage = 'drifted';
      stageLabel = sameMap && dist != null
        ? `⚠ 距目標 ${dist}格 (限${radius})`
        : (isSafe ? (cfg.guardEnabled && cfg.autoStartOnBoot ? '🚀 城鎮待自動出發' : '🏠 在安全區未在點') : '⚠ 位於其他地圖');
    }

    return {
      assigned: true,
      enabled: prof.enabled,
      runState: prof.runState,
      diagnosis: trk.diagnosis || trk.restReason || (isMoving && prof.enabled && guardApplies(ck) ? c.groupHuntStatus : '') || '',
      recoveryAttempts: trk.recoveryAttempts,
      distance: dist,
      nextRetryInMs: Math.max(0, trk.returnAt - now),
      priority: prof.priority,
      groupTag: prof.groupTag || '',
      note: prof.note || '',
      stage,
      stageLabel,
      activeSlot: trk.activeSlot || 'primary',
      spotName: dest.spotName,
      spotLabel: formatCharSpotLabel(dest),
      mapId: dest.mapId,
      mapName: dest.mapName,
      x: dest.x,
      y: dest.y,
      teleportId: dest.teleportId || 0,
      toiFloor: dest.toiFloor || 0,
      autoMode: dest.autoMode || 'game',
      patrolRadius: dest.patrolRadius ?? 16,
      nativeAutoPreset: dest.nativeAutoPreset || '',
      primaryLabel: formatCharSpotLabel(prof.primary),
      backupEnabled: !!(prof.backup && prof.backup.enabled),
      backupLabel: prof.backup ? formatCharSpotLabel(prof.backup) : '',
      dist,
      sameMap,
      driftRadius: driftRad,
      returnCount: retCnt,
      maxReturns: maxRet,
      totalReturns: trk.totalReturns || 0,
      failoverCount: trk.failoverCount || 0,
      onLimitAction: prof.onLimitAction || 'rest',
      lastDriftReason: trk.lastDriftReason || '',
      restReason: trk.restReason || '',
      scheduleEnabled: !!prof.scheduleEnabled,
      activeHours: prof.activeHours || '00:00-24:00',
      scheduleOk: schedOk
    };
  };
  const buildCharSpotsView = (characters, now = Date.now()) => {
    const chars = Array.isArray(characters) ? characters : [];
    const cfg = monitorCharSpotsState.config;
    let assignedCount = 0, enabledCount = 0, huntingCount = 0, movingCount = 0, driftedCount = 0, restingCount = 0, fallbackCount = 0, unassignedCount = 0;
    let pausedCount = 0, stoppedCount = 0, recoveringCount = 0, blockedCount = 0;
    const groupTags = new Set();
    for (const c of chars) {
      const info = c.charSpot || buildCharSpotLiveForChar(c, now);
      if (!info.assigned) { unassignedCount++; continue; }
      assignedCount++;
      if (info.enabled && info.stage !== 'guard-off') enabledCount++;
      if (info.stage === 'paused') pausedCount++;
      if (info.stage === 'stopped') stoppedCount++;
      if (info.stage === 'recovering') recoveringCount++;
      if (info.stage === 'blocked') blockedCount++;
      if (info.groupTag) groupTags.add(info.groupTag);
      if (info.stage === 'hunting' || info.stage === 'fallback-active') huntingCount++;
      else if (info.stage === 'moving' || info.stage === 'returning' || info.stage === 'waiting-return' || info.stage === 'boot-wait' || info.stage === 'boot-deploying' || info.stage === 'town-recover' || info.stage === 'reviving') movingCount++;
      else if (info.stage === 'drifted' || (info.stage === 'at-spot' && info.autoMode !== 'none') || info.stage === 'blocked') driftedCount++;
      else if (info.stage === 'resting' || info.stage === 'schedule-rest') restingCount++;
      if (info.activeSlot === 'backup') fallbackCount++;
    }
    return {
      config: { ...cfg },
      summary: {
        totalOnline: chars.length,
        pausedCount, stoppedCount, recoveringCount, blockedCount,
        assignedCount,
        enabledCount,
        huntingCount,
        movingCount,
        driftedCount,
        restingCount,
        fallbackCount,
        unassignedCount,
        totalSavedProfiles: Object.keys(monitorCharSpotsState.spots || {}).length,
        planCount: (monitorCharSpotsState.plans || []).length,
        groupTags: [...groupTags].sort((a, b) => a.localeCompare(b, 'zh-Hant'))
      },
      spots: monitorCharSpotsState.spots,
      plans: (monitorCharSpotsState.plans || []).map(p => ({
        id: p.id,
        name: p.name,
        note: p.note || '',
        spotCount: p.spotCount || Object.keys(p.spots || {}).length,
        updatedAt: p.updatedAt || 0
      }))
    };
  };
  const forwardCharSpotsToRemotes = (urlSubPath, payloadObj, nodeId) => {
    const nowCs = Date.now();
    for (const ns of remoteNodeStates.values()) {
      if (nodeId !== undefined && ns.cfg.id !== nodeId) continue;
      if (!isRemoteNodeReachable(ns, nowCs)) continue;
      const base = String(ns.cfg.url || ns.cfg.httpBase || ('http://127.0.0.1:' + ns.cfg.localPort)).replace(/\/+$/, '');
      if (!base) continue;
      // Keep changes for each node in order, including legacy single-profile writes.
      const payload = JSON.parse(JSON.stringify(payloadObj));
      const post = async (route, body) => {
        const res = await fetch(base + route, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'X-Edison-Token': ns.cfg.token || keys.token },
          body: JSON.stringify({ ...body, _fromHub: true }),
          signal: AbortSignal.timeout(8000)
        });
        if (!res.ok) {
          await res.body?.cancel().catch(() => {});
          return {ok:false, status:res.status};
        }
        const reply = await res.json();
        return {ok:reply?.ok === true, status:res.status};
      };
      const node = String(ns.cfg.id || '').slice(0,50);
      const op = urlSubPath.split('/').pop();
      ns.spotForward = (ns.spotForward || Promise.resolve()).then(async () => {
        const result = await deliverSpotSettings(post, urlSubPath, payload);
        if (!result.ok) {
          const unsupported = [404,405].includes(result.status);
          eventLog.add('warn', 'settings', 'replication-failed',
            unsupported ? '遠端不支援練功設定同步，請核對節點服務版本' : '遠端未確認練功設定同步',
            null, { node, op, statusCode: result.status, legacy: !!result.legacy, completed: result.completed || 0 });
        } else if (result.legacy) {
          eventLog.add('info', 'settings', 'replication-legacy', '已使用相容模式同步練功設定',
            null, { node, op, completed: result.completed });
        }
      }).catch(err => eventLog.add('warn', 'settings', 'replication-failed', '練功設定同步中斷',
        null, { node, op, reason: err.name }));
    }
  };
  // Hub-local changes must never replace the guard configuration or the
  // unrelated profiles on other hosts. Explicit plan/config sync remains global.
  const forwardSpotChanges = (profiles, removed = []) => {
    const groups = spotRuntime.remoteChanges(profiles, removed);
    for (const [nodeId, { spots, removals }] of groups) {
      if (Object.keys(spots).length) forwardCharSpotsToRemotes('/api/monitor/char-spots/import', { spots, merge: true }, nodeId);
      for (const charKey of removals) forwardCharSpotsToRemotes('/api/monitor/char-spots/set', { charKey, remove: true }, nodeId);
    }
  };
  const spotPayload = (dest, attempt = 0, extra = null) => {
    const nativeAutoPatch = resolveNativeAutoPatchByName(dest.nativeAutoPreset);
    const avoidLasMaps = Array.isArray(extra?.avoidLasMaps) && extra.avoidLasMaps.length ? extra.avoidLasMaps : null;
    const onBackupRoute = !!extra?.onBackupRoute;
    return {
      spotRun: true, routeAttempt: Math.min(8, attempt), noAntiStack: true,
      mapId: dest.mapId, x: dest.x, y: dest.y, teleportId: dest.teleportId || 0,
      toiFloor: dest.toiFloor || ((dest.mapId >= 101 && dest.mapId <= 200) ? dest.mapId - 100 : 0),
      spotName: dest.spotName, autoMode: dest.autoMode === 'path' ? 'none' : dest.autoMode,
      patrolRadius: dest.patrolRadius, arriveRadius: dest.arriveRadius, tightPack: !!dest.tightPack,
      autoRevive: false,
      reviveDelaySec: monitorAutoReviveState.delaySec, reviveMaxRetries: monitorAutoReviveState.maxRetries,
      ...(avoidLasMaps ? { avoidLasMaps } : {}),
      ...(onBackupRoute ? { onBackupRoute: true } : {}),
      ...(nativeAutoPatch ? { nativeAutoPatch } : {})
    };
  };
  const dispatchCharSpotsBatch = async (opts = {}) => {
    const readyItems = [];
    try {
      return await dispatchSpotGroups(opts, readyItems);
    } finally {
      for (const { trk, generation } of readyItems) {
        if (trk.batchPending === generation) delete trk.batchPending;
      }
    }
  };
  const dispatchSpotGroups = async (opts, readyItems) => {
    const now = Date.now();
    const snap = buildMonitorSnapshot(now);
    const allChars = snap.characters || [];
    const cfg = monitorCharSpotsState.config;
    const scope = String(opts.scope || (Array.isArray(opts.targets) && opts.targets.length ? 'targets' : 'enabled')).trim();
    if ((scope === 'targets' || (opts.targets != null && opts.targets !== 'all')) && !Array.isArray(opts.targets)) {
      return { ok: false, error: 'INVALID_TARGETS', dispatchedCount: 0 };
    }
    const slotOverride = ['primary', 'backup'].includes(String(opts.slot || '')) ? String(opts.slot) : '';
    const onlyIfNotAtSpot = opts.onlyIfNotAtSpot === true || scope === 'not-at-spot';
    const skipPk = opts.skipPk !== undefined ? !!opts.skipPk : cfg.skipPk;
    const reqStagger = opts.staggerMs != null ? Math.max(0, Math.min(5000, Math.round(Number(opts.staggerMs) || 0))) : 0;
    const groupTagFilter = String(opts.groupTag || '').trim();

    let pool = allChars;
    if (Array.isArray(opts.targets)) {
      const want = new Set(opts.targets.map(x => String(x || '').trim()).filter(Boolean));
      pool = allChars.filter(c => c && (want.has(String(c.tabId || '')) || want.has(String(c.charKey || ''))));
    } else if (groupTagFilter) {
      pool = allChars.filter(c => {
        const ck = String(c?.charKey || c?.tabId || '').trim();
        return monitorCharSpotsState.spots[ck]?.groupTag === groupTagFilter;
      });
    }

    let skippedUnassigned = 0, skippedDisabled = 0, skippedOffline = 0, skippedPk = 0, skippedAtSpot = 0, skippedGold = 0, deferred = 0;
    for (const c of pool) {
      if (!c) continue;
      const ck = String(c.charKey || c.tabId || '').trim();
      const prof = resolveCharSpotProfile(ck);
      if (!prof || !prof.primary) { skippedUnassigned++; continue; }
      if (!prof.enabled) { skippedDisabled++; continue; }
      if (!c.online || c.stale || !c.inWorld || c.basicOnly || !c.controlCapable) { skippedOffline++; continue; }
      if (skipPk && c.pkEnabled) { skippedPk++; continue; }
      if (prof.minGoldToDepart > 0 && c.gold != null && Number(c.gold) < prof.minGoldToDepart) { skippedGold++; continue; }

      const trk = getCharSpotTrack(ck);
      if (c.dead || (c.maxHp > 0 && c.hp != null && c.hp <= 0) || spotRuntime.busy(c) || spotRuntime.held(c) ||
          (prof.scheduleEnabled && !isWithinActiveHours(prof.activeHours, now)) ||
          (c.zoneKind === 'safe' && c.hpPct != null && c.hpPct < prof.minHpToReturnPct) ||
          monitorSustainedMode.mode !== 'off') {
        deferred++;
        spotEvent('info', 'deferred', '等待排程、回復或其他任務完成', c, trk, prof.primary);
        continue;
      }
      if (slotOverride === 'backup' && prof.backup && prof.backup.enabled) trk.activeSlot = 'backup';
      else if (slotOverride === 'primary') trk.activeSlot = 'primary';
      const dest = getActiveCharSpotDest(prof, trk) || prof.primary;
      const driftRad = prof.driftRadius != null ? prof.driftRadius : cfg.defaultDriftRadius;
      if (onlyIfNotAtSpot && spotRuntime.position(c, dest, trk, driftRad).reached &&
          (dest.autoMode === 'none' || spotRuntime.autoOn(c, dest.autoMode))) {
        skippedAtSpot++;
        continue;
      }
      trk.batchPending = ++trk.generation;
      readyItems.push({ c, ck, prof, trk, dest, generation: trk.generation });
    }

    if (!readyItems.length) {
      return {
        ok: true,
        dispatchedCount: 0,
        deferred,
        skippedUnassigned,
        skippedDisabled,
        skippedOffline,
        skippedPk,
        skippedAtSpot,
        skippedGold,
        spanMs: 0,
        details: []
      };
    }

    // Sort by priority (1 highest -> 9 lowest) with random tie-break within same priority
    readyItems.sort((a, b) => (a.prof.priority - b.prof.priority) || (Math.random() - 0.5));

    // Coordinates were spread once at assignment. Keep each requested radius and target intact.
    const coordGroups = new Map();
    for (const it of readyItems) {
      const d = it.dest;
      const gk = (d.x != null && d.y != null)
        ? JSON.stringify([d.mapId, d.x, d.y, d.teleportId, d.toiFloor, d.autoMode, d.patrolRadius, d.arriveRadius, d.tightPack, d.nativeAutoPreset, d.spotName])
        : ('solo:' + it.ck);
      let arr = coordGroups.get(gk);
      if (!arr) { arr = []; coordGroups.set(gk, arr); }
      arr.push(it);
    }

    // Generate a single unified exit-IP-aware stagger timeline across ALL ready characters!
    const profCfg = resolveHumanProfileCfg(null);
    const hPol = sanitizeMonitorHumanPolicy(monitorHumanProfileState.policy);
    const useStagger = cfg.respectHumanStagger !== false && profCfg.id !== 'off';
    const baseTimeline = useStagger
      ? generateStaggerTimeline(readyItems.length, 'group-hunt', reqStagger, profCfg, true)
      : Array(readyItems.length).fill(0);
    const ipLastMs = new Map();
    const sameIpGap = (useStagger && hPol.strictSameIp) ? (profCfg.sameIpGapMs || 0) : 0;
    const assignedDelays = new Map();
    for (let i = 0; i < readyItems.length; i++) {
      const it = readyItems[i];
      let dMs = baseTimeline[i] || 0;
      const ipKey = String(it.c.rawPublicIp || it.c.publicIp || '').trim().toLowerCase();
      if (sameIpGap > 0 && ipKey) {
        const prevIp = ipLastMs.get(ipKey);
        if (prevIp !== undefined && dMs < prevIp + sameIpGap) {
          dMs = Math.min(90000, prevIp + sameIpGap + Math.round(150 + Math.random() * 280));
        }
        ipLastMs.set(ipKey, dMs);
      }
      assignedDelays.set(it.c.tabId, dMs);
    }

    let dispatchedCount = 0;
    let minD = Infinity, maxD = 0;
    const details = [];
    const current = it => it.prof.enabled && resolveCharSpotProfile(it.ck) === it.prof && it.trk.generation === it.generation;
    for (const candidates of coordGroups.values()) {
      const grp = candidates.filter(current);
      if (!grp.length) continue;
      const first = grp[0];
      const d = first.dest;
      const tabIds = grp.map(x => x.c.tabId);
      const slots = tabIds.map(tid => assignedDelays.get(tid) || 0);
      const sentAt = Date.now();
      const r = await dispatchMonitorControl({
        action: 'group-hunt', targets: tabIds, payload: spotPayload(d), skipPk,
        staggerMs: 0, humanStagger: useStagger, _staggerSlots: slots
      });
      const dispMap = new Map((r?.dispatched || []).map(x => [x.tabId, x]));
      for (const it of grp) {
        if (!current(it)) continue;
        const hit = dispMap.get(it.c.tabId);
        if (!hit) {
          spotEvent('warn', 'dispatch-missed', '未派發移動指令', it.c, it.trk, it.dest, { reason: r?.error });
          continue;
        }
        dispatchedCount++;
        const dm = Math.max(0, Number(hit.delayMs) || 0);
        if (dm < minD) minD = dm;
        if (dm > maxD) maxD = dm;
        it.trk.consecutiveFails = 0;
        spotRuntime.beginTrip(it.trk, hit, sentAt);
        spotEvent('info', 'depart', '出發前往「' + it.dest.spotName + '」', it.c, it.trk, it.dest, { delayMs: dm, via: hit.via });
        it.trk.restedAt = 0;
        it.trk.restReason = '';
        it.trk.returnAt = 0;
        it.trk.totalDispatches = (it.trk.totalDispatches || 0) + 1;
        details.push({
          charKey: it.ck,
          charName: stripRemoteCharTag(it.c.charName),
          spotLabel: formatCharSpotLabel(it.dest),
          slot: it.trk.activeSlot || 'primary',
          autoMode: it.dest.autoMode,
          delayMs: dm
        });
      }
    }
    scheduleMonitorBroadcast(true);
    return {
      ok: true,
      dispatchedCount,
      deferred,
      skippedUnassigned,
      skippedDisabled,
      skippedOffline,
      skippedPk,
      skippedAtSpot,
      skippedGold,
      minDelayMs: Number.isFinite(minD) ? minD : 0,
      maxDelayMs: maxD,
      spanMs: Number.isFinite(minD) ? Math.max(0, maxD - minD) : 0,
      details
    };
  };

  // =========================================================================
  // Console-Level Sustained Mode Engine (模式持續：全體前往 / 群體掛機原地 / 全體跟隨)
  // 偵測角色偏離座標（飛走、回城等）時自動回座標點，超過 N 次（預設 3 次）即該角色自動休息
  // =========================================================================
  const monitorSustainedModeFile = path.join(paths.dataDir, 'monitor-sustained-mode.json');
  const SUSTAINED_MODE_LABELS = {
    off: '關閉',
    'move-all': '📍 全體前往(座標點)',
    'group-hunt': '⚔ 群體掛機(原地)',
    'follow-char': '🧲 全體跟隨'
  };
  const defaultSustainedModeCfg = () => ({
    mode: 'off',
    maxReturns: 3,
    driftRadius: 28,
    retryDelaySec: 5,
    autoMode: 'game',
    skipPk: true,
    moveAll: { mapId: null, x: null, y: null, teleportId: 0, toiFloor: 0, spotName: '', autoMode: 'game' },
    follow: { targetTabId: '', targetCharKey: '', targetCharName: '', followMode: 'assist', followDist: 2, crossMap: true },
    targetCharKeys: [],
    startedAt: 0,
    updatedAt: 0
  });
  const loadMonitorSustainedMode = () => {
    try {
      if (!fs.existsSync(monitorSustainedModeFile)) return defaultSustainedModeCfg();
      const raw = JSON.parse(fs.readFileSync(monitorSustainedModeFile, 'utf8'));
      const d = defaultSustainedModeCfg();
      const m = ['off', 'move-all', 'group-hunt', 'follow-char'].includes(String(raw?.mode || '')) ? String(raw.mode) : 'off';
      return {
        mode: m,
        maxReturns: Math.max(1, Math.min(20, Math.round(Number(raw?.maxReturns ?? 3)))),
        driftRadius: Math.max(8, Math.min(120, Math.round(Number(raw?.driftRadius ?? 28)))),
        retryDelaySec: Math.max(2, Math.min(120, Math.round(Number(raw?.retryDelaySec ?? 5)))),
        autoMode: ['game', 'edison', 'none'].includes(String(raw?.autoMode || '')) ? String(raw.autoMode) : 'game',
        skipPk: raw?.skipPk !== false,
        moveAll: {
          mapId: raw?.moveAll?.mapId != null && Number.isFinite(Number(raw.moveAll.mapId)) ? Math.round(Number(raw.moveAll.mapId)) : null,
          x: raw?.moveAll?.x != null && Number.isFinite(Number(raw.moveAll.x)) && Number(raw.moveAll.x) > 0 ? Math.round(Number(raw.moveAll.x)) : null,
          y: raw?.moveAll?.y != null && Number.isFinite(Number(raw.moveAll.y)) && Number(raw.moveAll.y) > 0 ? Math.round(Number(raw.moveAll.y)) : null,
          teleportId: Math.max(0, Math.round(Number(raw?.moveAll?.teleportId) || 0)),
          toiFloor: Math.max(0, Math.min(100, Math.round(Number(raw?.moveAll?.toiFloor) || 0))),
          spotName: String(raw?.moveAll?.spotName || '').slice(0, 64),
          autoMode: ['game', 'edison', 'none'].includes(String(raw?.moveAll?.autoMode || '')) ? String(raw.moveAll.autoMode) : 'game'
        },
        follow: {
          targetTabId: String(raw?.follow?.targetTabId || ''),
          targetCharKey: String(raw?.follow?.targetCharKey || ''),
          targetCharName: String(raw?.follow?.targetCharName || '').slice(0, 48),
          followMode: ['strict', 'assist', 'edison'].includes(String(raw?.follow?.followMode || '')) ? String(raw.follow.followMode) : 'assist',
          followDist: Math.max(1, Math.min(12, Math.round(Number(raw?.follow?.followDist ?? 2)))),
          crossMap: raw?.follow?.crossMap !== false
        },
        targetCharKeys: Array.isArray(raw?.targetCharKeys) ? raw.targetCharKeys.map(x => String(x || '').trim()).filter(Boolean).slice(0, 120) : [],
        startedAt: Number(raw?.startedAt) || 0,
        updatedAt: Number(raw?.updatedAt) || 0
      };
    } catch (_) { return defaultSustainedModeCfg(); }
  };
  let monitorSustainedMode = loadMonitorSustainedMode();
  const saveMonitorSustainedMode = () => {
    try {
      ensureDirs(paths);
      atomicWriteFile(monitorSustainedModeFile, JSON.stringify({ version: 1, ...monitorSustainedMode }, null, 2) + '\n');
      return true;
    } catch (_) { return false; }
  };
  const monitorSustainedTrack = new Map(); // charKey -> { charKey, tabId, charName, anchor, stage, returnCount, everAtAnchor, lastKnockoutId, lastDriftAt, lastDriftReason, returnAt, lastDispatchAt, returningSince, restedAt, restReason, autoEnsureAt, prevPos }
  const getSustainedRec = (ck, c = null) => {
    let r = monitorSustainedTrack.get(ck);
    if (!r) {
      r = {
        charKey: ck,
        tabId: c?.tabId || '',
        charName: stripRemoteCharTag(c?.charName || ck),
        anchor: null,
        stage: 'watching',
        returnCount: 0,
        everAtAnchor: false,
        lastKnockoutId: 0,
        lastDriftAt: 0,
        lastDriftReason: '',
        returnAt: 0,
        lastDispatchAt: 0,
        returningSince: 0,
        restedAt: 0,
        restReason: '',
        autoEnsureAt: 0,
        prevPos: null
      };
      monitorSustainedTrack.set(ck, r);
    } else if (c) {
      if (c.tabId) r.tabId = c.tabId;
      if (c.charName) r.charName = stripRemoteCharTag(c.charName);
    }
    return r;
  };
  const formatSustainedAnchorLabel = (anchor) => {
    if (!anchor || anchor.mapId == null) return '';
    const nm = anchor.spotName || ('圖' + anchor.mapId);
    return (anchor.x && anchor.y) ? `${nm} (${anchor.x},${anchor.y})` : `${nm} [圖${anchor.mapId}]`;
  };
  const buildSustainedModeView = (chars, now = Date.now()) => {
    const cfg = monitorSustainedMode;
    const active = cfg.mode !== 'off';
    let watchingCount = 0, returningCount = 0, restingCount = 0, totalReturns = 0;
    const restingNames = [];
    const members = [];
    const list = Array.isArray(chars) ? chars : [];
    const scopeSet = cfg.targetCharKeys.length > 0 ? new Set(cfg.targetCharKeys) : null;
    if (active) {
      for (const c of list) {
        if (!c || !c.online || c.stale) continue;
        const ck = String(c.charKey || c.tabId || '').trim();
        if (!ck) continue;
        if (scopeSet && !scopeSet.has(ck) && !scopeSet.has(String(c.tabId || ''))) continue;
        if (cfg.mode === 'follow-char' && (c.tabId === cfg.follow.targetTabId || (cfg.follow.targetCharKey && ck === cfg.follow.targetCharKey))) continue;
        const rec = monitorSustainedTrack.get(ck);
        if (!rec) continue;
        totalReturns += rec.returnCount || 0;
        if (rec.stage === 'resting') {
          restingCount++;
          restingNames.push(stripRemoteCharTag(c.charName || ck));
        } else if (rec.stage === 'waiting-return' || rec.stage === 'returning') {
          returningCount++;
        } else {
          watchingCount++;
        }
        members.push({
          charKey: ck,
          tabId: c.tabId || rec.tabId || '',
          charName: stripRemoteCharTag(c.charName || rec.charName || ck),
          stage: rec.stage || 'watching',
          returnCount: rec.returnCount || 0,
          maxReturns: cfg.maxReturns,
          anchorLabel: cfg.mode === 'follow-char'
            ? ('跟隨 ' + (cfg.follow.targetCharName || '目標'))
            : formatSustainedAnchorLabel(rec.anchor),
          lastDriftReason: rec.lastDriftReason || '',
          restReason: rec.restReason || '',
          lastDriftAt: rec.lastDriftAt || 0
        });
      }
      const stOrd = { resting: 0, 'waiting-return': 1, returning: 2, watching: 3 };
      members.sort((a, b) => (stOrd[a.stage] ?? 9) - (stOrd[b.stage] ?? 9) || (b.returnCount - a.returnCount) || zhCollator.compare(a.charName, b.charName));
    }
    const modeLabel = SUSTAINED_MODE_LABELS[cfg.mode] || '關閉';
    let targetSummary = '';
    if (cfg.mode === 'move-all') targetSummary = formatSustainedAnchorLabel(cfg.moveAll);
    else if (cfg.mode === 'group-hunt') targetSummary = `鎖定各角色原地 (${watchingCount + returningCount + restingCount}隻)`;
    else if (cfg.mode === 'follow-char') targetSummary = `跟隨「${cfg.follow.targetCharName || '目標'}」`;
    const statusText = !active
      ? '⏸ 模式持續：關閉'
      : `${modeLabel}${targetSummary ? ' · ' + targetSummary : ''} · 監控 ${watchingCount} · 回點 ${returningCount} · 休息 ${restingCount} (上限${cfg.maxReturns}次)`;
    return {
      active,
      mode: cfg.mode,
      modeLabel,
      maxReturns: cfg.maxReturns,
      driftRadius: cfg.driftRadius,
      retryDelaySec: cfg.retryDelaySec,
      autoMode: cfg.autoMode,
      skipPk: !!cfg.skipPk,
      targetSummary,
      moveAll: { ...cfg.moveAll },
      follow: { ...cfg.follow },
      watchingCount,
      returningCount,
      restingCount,
      totalReturns,
      totalTracked: watchingCount + returningCount + restingCount,
      restingNames: restingNames.slice(0, 10),
      statusText,
      members: members.slice(0, 60),
      startedAt: cfg.startedAt || 0,
      updatedAt: cfg.updatedAt || now
    };
  };
  const loadMonitorAiConfig = () => {
    try {
      if (!fs.existsSync(monitorAiConfigFile)) return aiEngine.normalizeAiConfig({});
      return aiEngine.normalizeAiConfig(JSON.parse(fs.readFileSync(monitorAiConfigFile, 'utf8')));
    } catch (_) {
      return aiEngine.normalizeAiConfig({});
    }
  };
  let monitorAiConfig = loadMonitorAiConfig();
  const saveMonitorAiConfig = () => {
    try {
      ensureDirs(paths);
      atomicWriteFile(monitorAiConfigFile, JSON.stringify({ ...monitorAiConfig, updatedAt: monitorAiConfig.updatedAt || Date.now() }, null, 2) + '\n');
      return true;
    } catch (_) { return false; }
  };
  const normalizeAiStepResults = (rawList, fallbackSteps = null) => {
    if (Array.isArray(rawList) && rawList.length) {
      return rawList.slice(0, 15).map((r, i) => ({
        idx: Number.isInteger(Number(r?.idx)) ? Number(r.idx) : i,
        ...(r?.planIdx != null && Number.isInteger(Number(r.planIdx)) ? { planIdx: Number(r.planIdx) } : {}),
        op: String(r?.op || '').slice(0, 28),
        label: String(r?.label || r?.op || ('步驟 ' + (i + 1))).slice(0, 64),
        status: ['done', 'failed', 'aborted', 'skipped', 'running', 'pending'].includes(String(r?.status || '')) ? String(r.status) : 'pending',
        reason: String(r?.reason || '').slice(0, 120),
        at: Math.max(0, Number(r?.at) || 0)
      }));
    }
    if (Array.isArray(fallbackSteps) && fallbackSteps.length) {
      return fallbackSteps.slice(0, 15).map((st, i) => ({
        idx: i,
        ...(st?._planIdx != null && Number.isInteger(Number(st._planIdx)) ? { planIdx: Number(st._planIdx) } : { planIdx: i }),
        op: String(st?.op || '').slice(0, 28),
        label: String(st?._label || aiEngine.describeStep(st)).slice(0, 64),
        status: 'pending',
        reason: '',
        at: 0
      }));
    }
    return [];
  };
  const mergeAiPreservedSteps = (prevCs, incomingSteps) => {
    const inc = Array.isArray(incomingSteps) ? incomingSteps : [];
    const pres = Array.isArray(prevCs?._preservedSteps) ? prevCs._preservedSteps : [];
    if (!pres.length) return inc;
    const byKey = new Map();
    for (const r of pres) {
      if (!r) continue;
      const k = Number.isInteger(Number(r.planIdx)) ? ('p:' + Number(r.planIdx)) : ('i:' + Number(r.idx));
      byKey.set(k, { ...r });
    }
    for (const r of inc) {
      if (!r) continue;
      const k = Number.isInteger(Number(r.planIdx)) ? ('p:' + Number(r.planIdx)) : ('r:' + Number(r.idx));
      byKey.set(k, { ...r });
    }
    return [...byKey.values()].sort((a, b) => {
      const pa = Number.isInteger(Number(a.planIdx)) ? Number(a.planIdx) : Number(a.idx || 0);
      const pb = Number.isInteger(Number(b.planIdx)) ? Number(b.planIdx) : Number(b.idx || 0);
      return pa - pb;
    });
  };
  const computeAiCharProgress = (cs) => {
    if (!cs || typeof cs !== 'object') return { progressPct: 0, unfinishedSteps: 0, unfinishedReason: '' };
    const st = String(cs.status || 'dispatched');
    const total = Math.max(0, Number(cs.stepTotal) || (Array.isArray(cs.stepResults) ? cs.stepResults.length : 0));
    const done = Math.max(0, Number(cs.doneSteps) || (Array.isArray(cs.stepResults) ? cs.stepResults.filter(r => r && (r.status === 'done' || r.status === 'skipped')).length : 0));
    const failed = Math.max(0, Number(cs.failedSteps) || (Array.isArray(cs.stepResults) ? cs.stepResults.filter(r => r && r.status === 'failed').length : 0));
    let pct = 0;
    if (st === 'ok') pct = 100;
    else if (total > 0) {
      if (st === 'running') {
        const curDone = Math.max(done, Math.min(total, Number(cs.stepIdx) || 0));
        pct = Math.min(95, Math.round(((curDone + 0.45) / total) * 100));
      } else if (st === 'dispatched') {
        pct = 5;
      } else {
        pct = Math.min(99, Math.round((done / total) * 100));
      }
    } else if (st === 'dispatched') pct = 5;
    const unfinishedSteps = st === 'ok' ? 0 : Math.max(0, total > 0 ? (total - done) : (st === 'skipped' || st === 'failed' || st === 'aborted' ? 1 : 0));
    let unfinishedReason = String(cs.unfinishedReason || '').trim();
    if (st === 'ok') unfinishedReason = '';
    else if (!unfinishedReason && ['failed', 'partial', 'aborted', 'skipped'].includes(st)) {
      const fails = (Array.isArray(cs.stepResults) ? cs.stepResults : []).filter(r => r && (r.status === 'failed' || r.status === 'aborted'));
      if (fails.length) {
        unfinishedReason = fails.slice(0, 3).map(r => '第' + (r.idx + 1) + '步「' + (r.label || r.op) + '」：' + (r.reason || (r.status === 'aborted' ? '已中止' : '失敗'))).join('；').slice(0, 180);
      } else {
        unfinishedReason = String(cs.detail || (st === 'aborted' ? '任務已中止' : (st === 'skipped' ? '未符合條件略過' : '執行失敗'))).slice(0, 180);
      }
    }
    return { progressPct: Math.max(0, Math.min(100, pct)), unfinishedSteps, unfinishedReason, doneSteps: done, failedSteps: failed, stepTotal: total };
  };
  let aiRunsSaveTimer = null;
  const saveMonitorAiRunsNow = () => {
    try {
      ensureDirs(paths);
      const cleanRuns = aiRuns.slice(0, 20).map(r => {
        if (!r || typeof r !== 'object') return null;
        const { _compiledByTab, _autoRetryPending, ...rest } = r;
        return rest;
      }).filter(Boolean);
      atomicWriteFile(monitorAiRunsFile, JSON.stringify({ version: 1, updatedAt: Date.now(), runs: cleanRuns }, null, 2) + '\n');
      return true;
    } catch (_) { return false; }
  };
  const scheduleSaveAiRuns = () => {
    if (aiRunsSaveTimer) return;
    aiRunsSaveTimer = setTimeout(() => {
      aiRunsSaveTimer = null;
      saveMonitorAiRunsNow();
    }, 450);
    if (typeof aiRunsSaveTimer.unref === 'function') aiRunsSaveTimer.unref();
  };
  const loadMonitorAiRuns = () => {
    try {
      if (!fs.existsSync(monitorAiRunsFile)) return [];
      const raw = JSON.parse(fs.readFileSync(monitorAiRunsFile, 'utf8'));
      const arr = Array.isArray(raw?.runs) ? raw.runs : (Array.isArray(raw) ? raw : []);
      const nowBoot = Date.now();
      return arr.slice(0, 20).map(r => {
        if (!r || typeof r !== 'object' || !r.runId) return null;
        if (r.charStates && typeof r.charStates === 'object') {
          for (const cs of Object.values(r.charStates)) {
            if (cs && (cs.status === 'running' || cs.status === 'dispatched')) {
              cs.status = 'aborted';
              cs.unfinishedReason = cs.unfinishedReason || '⚠ 本機同步服務重啟中斷（可一鍵重試）';
              cs.detail = cs.unfinishedReason;
              cs.finishedAt = cs.finishedAt || nowBoot;
              if (Array.isArray(cs.stepResults)) {
                for (const sr of cs.stepResults) {
                  if (sr && (sr.status === 'running' || sr.status === 'pending')) {
                    sr.status = 'aborted';
                    sr.reason = '服務重啟中斷';
                  }
                }
              }
            }
          }
        }
        return r;
      }).filter(Boolean);
    } catch (_) { return []; }
  };
  const aiRuns = loadMonitorAiRuns();
  let aiBusy = false;
  let aiRunSeq = 0;
  let activeAiAbortCtrl = null;
  let aiCancelGen = 0;
  const aiFollowupTimers = new Set();
  const clearAiFollowupTimers = () => {
    for (const tm of aiFollowupTimers) clearTimeout(tm);
    aiFollowupTimers.clear();
  };
  const computeAiRunStats = (run) => {
    const map = (run && run.charStates && typeof run.charStates === 'object') ? run.charStates : {};
    const list = Object.values(map).filter(Boolean);
    let ok = 0, partial = 0, failed = 0, aborted = 0, running = 0, dispatched = 0, skipped = 0, totalSpentGold = 0, pctSum = 0;
    const failGroupMap = new Map();
    for (const cs of list) {
      if (cs.status === 'ok') ok++;
      else if (cs.status === 'partial') partial++;
      else if (cs.status === 'failed') failed++;
      else if (cs.status === 'aborted') aborted++;
      else if (cs.status === 'running') running++;
      else if (cs.status === 'dispatched') dispatched++;
      else if (cs.status === 'skipped') skipped++;
      totalSpentGold += Math.max(0, Math.round(Number(cs.spentGold) || 0));
      const prog = computeAiCharProgress(cs);
      pctSum += prog.progressPct;
      if (['failed', 'partial', 'aborted', 'skipped'].includes(cs.status)) {
        const rawR = String(prog.unfinishedReason || cs.detail || '未完成').replace(/^⚠\s*/, '').trim();
        const keyR = rawR.slice(0, 56) || '未完成';
        let g = failGroupMap.get(keyR);
        if (!g) { g = { reason: keyR, count: 0, tabIds: [], chars: [] }; failGroupMap.set(keyR, g); }
        g.count++;
        if (cs.tabId && !g.tabIds.includes(cs.tabId)) g.tabIds.push(cs.tabId);
        if (g.chars.length < 8) g.chars.push(cs.charName || cs.tabId);
      }
    }
    const total = list.length || Number(run?.targetCount) || 0;
    const completed = ok;
    const incomplete = partial + failed + aborted + skipped;
    const retryableCount = failed + partial + aborted + skipped;
    const overallPct = total > 0 ? Math.max(0, Math.min(100, Math.round(pctSum / total))) : (run?.executed ? 100 : 0);
    const topFailureReasons = [...failGroupMap.values()].sort((a, b) => b.count - a.count).slice(0, 6);
    return {
      total,
      ok,
      completed,
      incomplete,
      partial,
      failed,
      aborted,
      running,
      dispatched,
      skipped,
      retryableCount,
      overallPct,
      totalSpentGold,
      topFailureReasons
    };
  };
  const computeAiStepStats = (run, enrichedCharStates) => {
    const planSteps = Array.isArray(run?.plan?.steps) ? run.plan.steps : [];
    const labels = Array.isArray(run?.plan?.stepLabels) ? run.plan.stepLabels : [];
    return planSteps.map((st, idx) => {
      const op = String(st?.op || '');
      const label = String(labels[idx] || aiEngine.describeStep(st));
      let totalChars = 0, doneCount = 0, runningCount = 0, failedCount = 0, abortedCount = 0, pendingCount = 0;
      const reasonMap = new Map();
      for (const cs of enrichedCharStates) {
        if (!cs) continue;
        const srs = Array.isArray(cs.stepResults) ? cs.stepResults : [];
        const isMappedMoveOp = (op === 'group-hunt-to-leader' || op === 'move-to-char');
        let hit = srs.find(r => r && Number.isInteger(Number(r.planIdx)) && Number(r.planIdx) === idx)
          || srs.find(r => r && (r.op === op || (isMappedMoveOp && r.op === 'group-hunt')) && Number(r.idx) === idx)
          || (srs[idx] && (srs[idx].op === op || (isMappedMoveOp && srs[idx].op === 'group-hunt')) ? srs[idx] : null)
          || srs.find(r => r && (r.op === op || (isMappedMoveOp && r.op === 'group-hunt')) && r.planIdx == null);
        if (!hit && op && (op === 'auto-party' || op === 'follow-char' || op === 'follow-char-stop' || op === 'login-recover')) {
          if (op === 'login-recover' && cs.tabId !== 'server:login-recover') continue;
          totalChars++;
          if (cs.status === 'ok') doneCount++;
          else if (cs.status === 'running' || cs.status === 'dispatched') runningCount++;
          else failedCount++;
          continue;
        }
        if (!hit) continue;
        totalChars++;
        if (hit.status === 'done' || hit.status === 'skipped') doneCount++;
        else if (hit.status === 'running') runningCount++;
        else if (hit.status === 'failed') {
          failedCount++;
          const rKey = String(hit.reason || '執行失敗').slice(0, 80);
          let rg = reasonMap.get(rKey);
          if (!rg) { rg = { reason: rKey, count: 0, chars: [] }; reasonMap.set(rKey, rg); }
          rg.count++;
          if (rg.chars.length < 6) rg.chars.push(cs.charName || cs.tabId);
        } else if (hit.status === 'aborted') {
          abortedCount++;
          const rKey = String(hit.reason || '已中止').slice(0, 80);
          let rg = reasonMap.get(rKey);
          if (!rg) { rg = { reason: rKey, count: 0, chars: [] }; reasonMap.set(rKey, rg); }
          rg.count++;
          if (rg.chars.length < 6) rg.chars.push(cs.charName || cs.tabId);
        } else {
          pendingCount++;
        }
      }
      const pct = totalChars > 0 ? Math.min(100, Math.round(((doneCount + runningCount * 0.45) / totalChars) * 100)) : 0;
      return {
        idx,
        op,
        label,
        totalChars,
        doneCount,
        runningCount,
        failedCount,
        abortedCount,
        pendingCount,
        pct,
        failReasons: [...reasonMap.values()].sort((a, b) => b.count - a.count).slice(0, 4)
      };
    });
  };
  const serializeAiRunForView = (run) => {
    if (!run || typeof run !== 'object') return null;
    const { _compiledByTab, _autoRetryPending, ...rest } = run;
    const stats = computeAiRunStats(run);
    const charStatesList = Object.values(run.charStates || {}).filter(Boolean).map(cs => {
      const prog = computeAiCharProgress(cs);
      const startedAt = Number(cs.startedAt) || Number(run.executedAt) || Number(run.at) || 0;
      const finishedAt = Number(cs.finishedAt) || (['ok', 'partial', 'failed', 'aborted', 'skipped'].includes(cs.status) ? (Number(cs.at) || 0) : 0);
      const durationMs = (startedAt > 0 && finishedAt >= startedAt) ? (finishedAt - startedAt) : 0;
      return {
        ...cs,
        doneSteps: prog.doneSteps,
        failedSteps: prog.failedSteps,
        stepTotal: prog.stepTotal,
        progressPct: prog.progressPct,
        unfinishedSteps: prog.unfinishedSteps,
        unfinishedReason: prog.unfinishedReason,
        stepResults: Array.isArray(cs.stepResults) ? cs.stepResults : [],
        durationMs
      };
    }).sort((a, b) => {
      const rank = s => s === 'running' ? 0 : (s === 'failed' ? 1 : (s === 'partial' ? 2 : (s === 'aborted' ? 3 : (s === 'dispatched' ? 4 : (s === 'skipped' ? 5 : 6)))));
      return rank(a?.status) - rank(b?.status) || zhCollator.compare(String(a?.charName || ''), String(b?.charName || ''));
    });
    const stepStats = computeAiStepStats(run, charStatesList);
    return { ...rest, stats, stepStats, charStatesList };
  };
  const syncCharTelemetryToAiRuns = (rec, now = Date.now()) => {
    if (!rec || !rec.aiExecStage || !rec.aiExecTaskId || !rec.tabId) return;
    const liveRun = aiRuns.find(r => r && r.runId === rec.aiExecTaskId);
    if (!liveRun) return;
    if (!liveRun.charStates || typeof liveRun.charStates !== 'object') liveRun.charStates = {};
    const tabId = String(rec.tabId);
    const prevCs = liveRun.charStates[tabId] || {};
    if (['ok', 'partial', 'failed', 'aborted'].includes(prevCs.status)) return;
    const rawIncomingSteps = Array.isArray(rec.aiExecStepResults) && rec.aiExecStepResults.length
      ? normalizeAiStepResults(rec.aiExecStepResults)
      : [];
    const stepResults = rawIncomingSteps.length
      ? mergeAiPreservedSteps(prevCs, rawIncomingSteps)
      : (Array.isArray(prevCs.stepResults) ? prevCs.stepResults : []);
    const presDone = Array.isArray(prevCs._preservedSteps) ? prevCs._preservedSteps.filter(r => r && (r.status === 'done' || r.status === 'skipped')).length : 0;
    const doneSteps = Math.max(presDone + (Number(rec.aiExecDoneSteps) || 0), stepResults.filter(r => r && (r.status === 'done' || r.status === 'skipped')).length);
    const failedSteps = Math.max(Number(rec.aiExecFailedSteps) || 0, stepResults.filter(r => r && r.status === 'failed').length);
    const stepTotal = Math.max(presDone + (Number(rec.aiExecStepTotal) || 0), prevCs.stepTotal || 0, stepResults.length || 0);
    liveRun.charStates[tabId] = {
      ...prevCs,
      tabId,
      charName: stripRemoteCharTag(rec.charName || prevCs.charName || tabId),
      status: 'running',
      detail: rec.aiExecStatus || rec.aiExecStage,
      stepIdx: Math.max(0, presDone + (Number(rec.aiExecStepIdx) || 0)),
      stepTotal,
      doneSteps,
      failedSteps,
      spentGold: Math.max(0, Math.round((Number(prevCs._priorSpentGold) || 0) + (Number(rec.aiExecSpentGold) || 0))),
      stepResults,
      startedAt: prevCs.startedAt || now,
      at: now
    };
  };
  const DEFAULT_AI_PLAYBOOKS = [
    {
      id: 'pb_daily_market',
      name: '💵 交易所領錢＋重上架',
      builtin: true,
      instruction: '全體領取交易所賣出金幣與退回物品，並下架未售出物品重新查價上架',
      plan: {
        summary: '交易所領取金幣／物品並重新上架',
        warnings: [],
        maxUnitPrice: 0,
        maxTotalSpend: 0,
        steps: [
          { op: 'market-claim', onlyGold: false, relist: true }
        ]
      }
    },
    {
      id: 'pb_revive_return',
      name: '✨ 死亡復活＋歸隊開內建AUTO',
      builtin: true,
      instruction: '死亡角色先復活回城，全體隊員移動至隊長身邊開啟遊戲內建AUTO',
      plan: {
        summary: '復活死亡角色並歸隊開內建AUTO',
        warnings: [],
        maxUnitPrice: 0,
        maxTotalSpend: 0,
        steps: [
          { op: 'revive' },
          { op: 'group-hunt-to-leader', autoMode: 'game', excludeLeader: true, arriveRadius: 2 }
        ]
      }
    },
    {
      id: 'pb_resupply_trip',
      name: '🧪 回城補水瞬卷＋賣物存倉＋歸隊',
      builtin: true,
      instruction: '全部回主城補滿強力治癒藥水200瓶、瞬間移動卷軸50張，回城賣物存倉後回隊長身邊開內建AUTO',
      plan: {
        summary: '回城補水瞬卷→賣物存倉→歸隊掛機',
        warnings: [],
        maxUnitPrice: 0,
        maxTotalSpend: 0,
        steps: [
          { op: 'town-recall' },
          { op: 'shop-buy', itemName: '強力治癒藥水', qty: 200, mode: 'topup', maxUnitPrice: 0, goTownIfNeeded: true },
          { op: 'shop-buy', itemName: '瞬間移動卷軸', qty: 50, mode: 'topup', maxUnitPrice: 0, goTownIfNeeded: true },
          { op: 'shop-sell', mode: 'trip', itemName: '', goTownIfNeeded: true },
          { op: 'group-hunt-to-leader', autoMode: 'game', excludeLeader: true, arriveRadius: 2 }
        ]
      }
    },
    {
      id: 'pb_learn_skills',
      name: '🎓 回主城讀書學全技能',
      builtin: true,
      instruction: '全體回主城安全區，讀背包法書並學習所有可學技能',
      plan: {
        summary: '全體回主城讀書並學習全部技能',
        warnings: [],
        maxUnitPrice: 0,
        maxTotalSpend: 0,
        steps: [
          { op: 'town-recall' },
          { op: 'learn-magic', mode: 'all', skillName: '', useBagBooks: true }
        ]
      }
    },
    {
      id: 'pb_safe_park',
      name: '🛑 全體安全回城停機',
      builtin: true,
      instruction: '全體停止掛機並回主城安全區停機',
      plan: {
        summary: '全體停機並回主城安全區',
        warnings: [],
        maxUnitPrice: 0,
        maxTotalSpend: 0,
        steps: [
          { op: 'stop-all' },
          { op: 'town-recall' }
        ]
      }
    },
    {
      id: 'pb_oum_dungeon',
      name: '🏰 全體前往歐姆地監開內建AUTO',
      builtin: true,
      instruction: '全體自動跨圖跑傳點前往歐姆地監（圖310）並開啟遊戲內建AUTO',
      plan: {
        summary: '全體跨圖前往歐姆地監（大洞穴→隱遁地區→歐姆村→傳點）並開內建AUTO',
        warnings: [],
        maxUnitPrice: 0,
        maxTotalSpend: 0,
        steps: [
          { op: 'group-hunt', mapId: 310, teleportId: 93310, x: null, y: null, toiFloor: 0, spotName: '歐姆地監', autoMode: 'game', patrolRadius: 0 }
        ]
      }
    },
    {
      id: 'pb_smart_topup',
      name: '🧪 智慧按需補給（僅缺水/缺瞬回城）',
      builtin: true,
      instruction: '僅針對強紅低於60瓶或瞬卷低於20張的角色回主城補滿至200強紅＋50瞬卷，補完歸隊開內建AUTO（已達標角色免打擾）',
      plan: {
        summary: '條件分流：僅缺水/缺瞬角色回城補滿並歸隊掛機',
        warnings: [],
        maxUnitPrice: 0,
        maxTotalSpend: 0,
        steps: [
          { op: 'town-recall', onlyIf: ['lowPot:60', 'lowTp:20'] },
          { op: 'shop-buy', itemName: '強力治癒藥水', qty: 200, mode: 'topup', maxUnitPrice: 0, goTownIfNeeded: true, onlyIf: ['lowPot:60', 'lowTp:20'] },
          { op: 'shop-buy', itemName: '瞬間移動卷軸', qty: 50, mode: 'topup', maxUnitPrice: 0, goTownIfNeeded: true, onlyIf: ['lowPot:60', 'lowTp:20'] },
          { op: 'group-hunt-to-leader', autoMode: 'game', excludeLeader: true, arriveRadius: 2, onlyIf: ['lowPot:60', 'lowTp:20'] }
        ]
      }
    }
  ];
  const normalizePlaybookItem = (raw) => {
    if (!raw || typeof raw !== 'object' || !raw.plan || !Array.isArray(raw.plan.steps) || !raw.plan.steps.length) return null;
    const plan = {
      ...raw.plan,
      summary: String(raw.plan.summary || raw.name || '劇本').slice(0, 180),
      warnings: Array.isArray(raw.plan.warnings) ? raw.plan.warnings.slice(0, 8) : [],
      stepLabels: raw.plan.steps.map(aiEngine.describeStep)
    };
    return {
      id: String(raw.id || ('pb_' + Date.now() + '_' + Math.random().toString(36).slice(2, 6))).slice(0, 48),
      name: String(raw.name || plan.summary || '未命名劇本').trim().slice(0, 48),
      instruction: String(raw.instruction || plan.summary || '').trim().slice(0, 400),
      builtin: !!raw.builtin,
      plan,
      createdAt: Number(raw.createdAt) || Date.now(),
      lastRunAt: Number(raw.lastRunAt) || 0,
      runCount: Math.max(0, Math.round(Number(raw.runCount) || 0))
    };
  };
  const loadMonitorAiPlaybooks = () => {
    try {
      if (!fs.existsSync(monitorAiPlaybooksFile)) {
        return DEFAULT_AI_PLAYBOOKS.map(normalizePlaybookItem).filter(Boolean);
      }
      const raw = JSON.parse(fs.readFileSync(monitorAiPlaybooksFile, 'utf8'));
      const arr = Array.isArray(raw?.items) ? raw.items : (Array.isArray(raw) ? raw : []);
      const clean = arr.map(normalizePlaybookItem).filter(Boolean).slice(0, 40);
      if (!clean.length) return DEFAULT_AI_PLAYBOOKS.map(normalizePlaybookItem).filter(Boolean);
      // Auto-merge newly introduced builtin playbooks without overwriting user customizations
      const existingIds = new Set(clean.map(p => p.id));
      for (const defPb of DEFAULT_AI_PLAYBOOKS) {
        if (!existingIds.has(defPb.id) && clean.length < 40) {
          const np = normalizePlaybookItem(defPb);
          if (np) clean.push(np);
        }
      }
      return clean;
    } catch (_) {
      return DEFAULT_AI_PLAYBOOKS.map(normalizePlaybookItem).filter(Boolean);
    }
  };
  let aiPlaybooks = loadMonitorAiPlaybooks();
  const saveMonitorAiPlaybooks = () => {
    try {
      ensureDirs(paths);
      atomicWriteFile(monitorAiPlaybooksFile, JSON.stringify({ version: 1, updatedAt: Date.now(), items: aiPlaybooks.slice(0, 40) }, null, 2) + '\n');
      return true;
    } catch (_) { return false; }
  };
  const normalizeScheduleItem = (raw) => {
    if (!raw || typeof raw !== 'object' || !raw.playbookId) return null;
    const intervalMin = Math.max(5, Math.min(1440, Math.round(Number(raw.intervalMin) || 60)));
    const now = Date.now();
    return {
      id: String(raw.id || ('sch_' + now + '_' + Math.random().toString(36).slice(2, 6))).slice(0, 48),
      name: String(raw.name || '定時劇本').trim().slice(0, 56),
      playbookId: String(raw.playbookId || '').trim().slice(0, 48),
      intervalMin,
      enabled: raw.enabled !== false,
      skipPk: raw.skipPk !== false,
      onlyWhenIdle: raw.onlyWhenIdle !== false,
      nextRunAt: Number(raw.nextRunAt) > 0 ? Number(raw.nextRunAt) : (now + intervalMin * 60000),
      lastRunAt: Number(raw.lastRunAt) || 0,
      runCount: Math.max(0, Math.round(Number(raw.runCount) || 0)),
      lastResult: String(raw.lastResult || '').slice(0, 100)
    };
  };
  const loadMonitorAiSchedules = () => {
    try {
      if (!fs.existsSync(monitorAiSchedulesFile)) return [];
      const raw = JSON.parse(fs.readFileSync(monitorAiSchedulesFile, 'utf8'));
      const arr = Array.isArray(raw?.items) ? raw.items : (Array.isArray(raw) ? raw : []);
      return arr.map(normalizeScheduleItem).filter(Boolean).slice(0, 20);
    } catch (_) { return []; }
  };
  let aiSchedules = loadMonitorAiSchedules();
  const saveMonitorAiSchedules = () => {
    try {
      ensureDirs(paths);
      const clean = aiSchedules.slice(0, 20).map(s => { const { _running, ...rest } = s; return rest; });
      atomicWriteFile(monitorAiSchedulesFile, JSON.stringify({ version: 1, updatedAt: Date.now(), items: clean }, null, 2) + '\n');
      return true;
    } catch (_) { return false; }
  };
  const DEFAULT_AI_AUTOPILOT_RULES = Object.freeze({
    dead: true,
    idleWild: true,
    lowSupply: true,
    fullBag: true,
    lowArrow: true,
    lowGem: true,
    bagBooks: false,
    lowGold: false,
    petHungry: true,
    zeroEfficiency: false,
    offlineLogin: false,
    outdatedHotUpdate: false
  });
  const normalizeAiAutopilot = (raw) => {
    const r = raw && typeof raw === 'object' ? raw : {};
    const rr = r.rules && typeof r.rules === 'object' ? r.rules : {};
    const rules = {};
    for (const [k, defV] of Object.entries(DEFAULT_AI_AUTOPILOT_RULES)) {
      rules[k] = rr[k] !== undefined ? !!rr[k] : defV;
    }
    const recentActions = Array.isArray(r.recentActions) ? r.recentActions.filter(x => x && typeof x === 'object').slice(0, 40) : [];
    const st = r.stats && typeof r.stats === 'object' ? r.stats : {};
    return {
      version: 1,
      enabled: !!r.enabled,
      dryRun: !!r.dryRun,
      cooldownMin: Math.max(2, Math.min(120, Math.round(Number(r.cooldownMin) || 8))),
      maxActionsPerHour: Math.max(2, Math.min(60, Math.round(Number(r.maxActionsPerHour) || 18))),
      skipPk: r.skipPk !== false,
      rules,
      recentActions,
      stats: {
        totalTriggers: Math.max(0, Math.round(Number(st.totalTriggers) || 0)),
        lastScanAt: Number(st.lastScanAt) || 0,
        lastActionAt: Number(st.lastActionAt) || 0
      },
      updatedAt: Number(r.updatedAt) || 0
    };
  };
  const loadMonitorAiAutopilot = () => {
    try {
      if (!fs.existsSync(monitorAiAutopilotFile)) return normalizeAiAutopilot({});
      return normalizeAiAutopilot(JSON.parse(fs.readFileSync(monitorAiAutopilotFile, 'utf8')));
    } catch (_) { return normalizeAiAutopilot({}); }
  };
  let aiAutopilot = loadMonitorAiAutopilot();
  const saveMonitorAiAutopilot = () => {
    try {
      ensureDirs(paths);
      atomicWriteFile(monitorAiAutopilotFile, JSON.stringify({ ...aiAutopilot, recentActions: (aiAutopilot.recentActions || []).slice(0, 40), updatedAt: aiAutopilot.updatedAt || Date.now() }, null, 2) + '\n');
      return true;
    } catch (_) { return false; }
  };
  const aiAutopilotCooldowns = new Map();
  const aiAutopilotHourlyTs = [];
  let aiAutopilotRunning = false;
  let evaluateAiAutopilot = null;
  let orchestrateMonitorLoginLaunch = null;
  let autoHealRetryAiRun = null;

  const normalizeMemoryRule = (raw) => {
    if (!raw || typeof raw !== 'object') return null;
    const text = String(raw.text || '').replace(/[\r\n]+/g, ' ').trim().slice(0, 140);
    if (!text) return null;
    return {
      id: String(raw.id || ('mem_' + Date.now() + '_' + Math.random().toString(36).slice(2, 6))).slice(0, 48),
      text,
      enabled: raw.enabled !== false,
      createdAt: Number(raw.createdAt) || Date.now()
    };
  };
  const loadMonitorAiMemory = () => {
    try {
      if (!fs.existsSync(monitorAiMemoryFile)) return [];
      const raw = JSON.parse(fs.readFileSync(monitorAiMemoryFile, 'utf8'));
      const arr = Array.isArray(raw?.items) ? raw.items : (Array.isArray(raw) ? raw : []);
      return arr.map(normalizeMemoryRule).filter(Boolean).slice(0, 20);
    } catch (_) { return []; }
  };
  let aiMemoryRules = loadMonitorAiMemory();
  const saveMonitorAiMemory = () => {
    try {
      ensureDirs(paths);
      atomicWriteFile(monitorAiMemoryFile, JSON.stringify({ version: 1, updatedAt: Date.now(), items: aiMemoryRules.slice(0, 20) }, null, 2) + '\n');
      return true;
    } catch (_) { return false; }
  };
  const buildAiFleetAdvisor = (snap = null) => {
    const curSnap = snap || buildMonitorSnapshot(Date.now());
    const allChars = Array.isArray(curSnap?.characters) ? curSnap.characters : [];
    const visSet = monitorAccountFilter.enabled ? new Set((monitorAccountFilter.keys || []).map(x => String(x || '').trim()).filter(Boolean)) : null;
    const chars = (visSet ? allChars.filter(c => visSet.has(String(c?.charKey || c?.tabId || '').trim())) : allChars)
      .filter(c => c && c.online && c.inWorld && !c.stale && c.controlCapable && !c.basicOnly);
    const items = [];
    const cleanNm = c => stripRemoteCharTag(c?.charName || c?.tabId || '');
    const deadList = chars.filter(c => c.dead);
    if (deadList.length) {
      items.push({
        id: 'adv_dead',
        severity: 'danger',
        icon: '💀',
        title: `${deadList.length} 隻角色死亡`,
        actionLabel: '✨ 一鍵復活歸隊',
        detail: deadList.slice(0, 5).map(cleanNm).join('、') + (deadList.length > 5 ? '…' : ''),
        count: deadList.length,
        tabIds: deadList.map(c => c.tabId),
        plan: {
          summary: `復活 ${deadList.length} 隻死亡角色並歸隊掛機`,
          steps: [
            { op: 'revive' },
            { op: 'group-hunt-to-leader', autoMode: 'game', excludeLeader: true, arriveRadius: 2 }
          ]
        }
      });
    }
    const lowSup = chars.filter(c => !c.dead && !c.pkEnabled && c.aiBrief && ((Number(c.aiBrief.pot) || 0) < 25 || (Number(c.aiBrief.tp) || 0) < 15));
    if (lowSup.length) {
      items.push({
        id: 'adv_low_supply',
        severity: 'warn',
        icon: '🧪',
        title: `${lowSup.length} 隻藥水/瞬卷不足`,
        actionLabel: '🧪 一鍵回城補給',
        detail: lowSup.slice(0, 5).map(c => `${cleanNm(c)}(藥${c.aiBrief?.pot ?? 0}/瞬${c.aiBrief?.tp ?? 0})`).join('、'),
        count: lowSup.length,
        tabIds: lowSup.map(c => c.tabId),
        plan: {
          summary: `為 ${lowSup.length} 隻補給不足角色補滿強紅200＋瞬卷50並歸隊`,
          steps: [
            { op: 'town-recall' },
            { op: 'shop-buy', itemName: '強力治癒藥水', qty: 200, mode: 'topup', maxUnitPrice: 0, goTownIfNeeded: true },
            { op: 'shop-buy', itemName: '瞬間移動卷軸', qty: 50, mode: 'topup', maxUnitPrice: 0, goTownIfNeeded: true },
            { op: 'group-hunt-to-leader', autoMode: 'game', excludeLeader: true, arriveRadius: 2 }
          ]
        }
      });
    }
    const heavyList = chars.filter(c => !c.dead && !c.pkEnabled && ((Number.isFinite(Number(c.weightPct)) && Number(c.weightPct) >= 78) || (Number.isFinite(Number(c.bagPct)) && Number(c.bagPct) >= 88)));
    if (heavyList.length) {
      items.push({
        id: 'adv_full_bag',
        severity: 'warn',
        icon: '🎒',
        title: `${heavyList.length} 隻高負重/滿包`,
        actionLabel: '💰 一鍵回城賣存',
        detail: heavyList.slice(0, 5).map(c => `${cleanNm(c)}(重${Math.round(Number(c.weightPct) || 0)}%/格${Math.round(Number(c.bagPct) || 0)}%)`).join('、'),
        count: heavyList.length,
        tabIds: heavyList.map(c => c.tabId),
        plan: {
          summary: `安排 ${heavyList.length} 隻高負重角色回城賣物存倉並歸隊`,
          steps: [
            { op: 'shop-sell', mode: 'trip', itemName: '', goTownIfNeeded: true },
            { op: 'group-hunt-to-leader', autoMode: 'game', excludeLeader: true, arriveRadius: 2 }
          ]
        }
      });
    }
    const bookList = chars.filter(c => !c.dead && !c.pkEnabled && Array.isArray(c.aiBrief?.books) && c.aiBrief.books.length > 0);
    if (bookList.length) {
      items.push({
        id: 'adv_bag_books',
        severity: 'info',
        icon: '📚',
        title: `${bookList.length} 隻背包有法書`,
        actionLabel: '🎓 一鍵讀書學技',
        detail: bookList.slice(0, 5).map(c => `${cleanNm(c)}(${c.aiBrief.books.slice(0, 2).join(',')})`).join('、'),
        count: bookList.length,
        tabIds: bookList.map(c => c.tabId),
        plan: {
          summary: `為 ${bookList.length} 隻持有法書角色學習技能`,
          steps: [
            { op: 'learn-magic', mode: 'all', skillName: '', useBagBooks: true }
          ]
        }
      });
    }
    const idleTown = chars.filter(c => !c.dead && !c.pkEnabled && Number(c.mapId) === 4 && (!c.autoMode || c.autoMode === 'off') && !c.aiExecStage && !c.tripStage && c.squadRole !== 'leader');
    if (idleTown.length) {
      items.push({
        id: 'adv_idle_town',
        severity: 'info',
        icon: '💤',
        title: `${idleTown.length} 隻主城閒置中`,
        actionLabel: '👑 一鍵歸隊掛機',
        detail: idleTown.slice(0, 5).map(cleanNm).join('、') + (idleTown.length > 5 ? '…' : ''),
        count: idleTown.length,
        tabIds: idleTown.map(c => c.tabId),
        plan: {
          summary: `將 ${idleTown.length} 隻主城閒置角色歸隊並開啟遊戲內建AUTO`,
          steps: [
            { op: 'group-hunt-to-leader', autoMode: 'game', excludeLeader: true, arriveRadius: 2 }
          ]
        }
      });
    }
    const idleWild = chars.filter(c => !c.dead && !c.pkEnabled && Number.isInteger(Number(c.mapId)) && Number(c.mapId) !== 4 && (!c.autoMode || c.autoMode === 'off') && !c.aiExecStage && !c.tripStage && !c.groupHuntStage && !c.followCharStage && !c.groupFindStage);
    if (idleWild.length) {
      items.push({
        id: 'adv_idle_wild',
        severity: 'danger',
        icon: '🚨',
        title: `${idleWild.length} 隻野外停掛發呆`,
        actionLabel: '🤖 立即補開內建AUTO',
        detail: idleWild.slice(0, 5).map(c => `${cleanNm(c)}(圖${c.mapId})`).join('、') + (idleWild.length > 5 ? '…' : ''),
        count: idleWild.length,
        tabIds: idleWild.map(c => c.tabId),
        plan: {
          summary: `立即為 ${idleWild.length} 隻野外停掛角色補開遊戲內建AUTO`,
          steps: [
            { op: 'game-auto', on: true }
          ]
        }
      });
    }
    const lowArrowElves = chars.filter(c => !c.dead && !c.pkEnabled && /妖精/.test(String(c.className || '')) && !/黑/.test(String(c.className || '')) && c.aiBrief && Number(c.aiBrief.arrow) < 200);
    if (lowArrowElves.length) {
      items.push({
        id: 'adv_low_arrow',
        severity: 'warn',
        icon: '🏹',
        title: `${lowArrowElves.length} 隻妖精銀箭不足`,
        actionLabel: '🏹 補滿 2,000 銀箭歸隊',
        detail: lowArrowElves.slice(0, 5).map(c => `${cleanNm(c)}(箭${c.aiBrief?.arrow ?? 0})`).join('、'),
        count: lowArrowElves.length,
        tabIds: lowArrowElves.map(c => c.tabId),
        plan: {
          summary: `為 ${lowArrowElves.length} 隻妖精回城補滿銀箭 2,000 支並歸隊`,
          steps: [
            { op: 'town-recall' },
            { op: 'shop-buy', itemName: '銀箭', qty: 1000, mode: 'topup', maxUnitPrice: 0, goTownIfNeeded: true },
            { op: 'shop-buy', itemName: '銀箭', qty: 1000, mode: 'buy', maxUnitPrice: 0, goTownIfNeeded: true },
            { op: 'group-hunt-to-leader', autoMode: 'game', excludeLeader: true, arriveRadius: 2 }
          ]
        }
      });
    }
    const lowGemMages = chars.filter(c => !c.dead && !c.pkEnabled && /法師/.test(String(c.className || '')) && c.aiBrief && Number(c.aiBrief.gem) < 10);
    if (lowGemMages.length) {
      items.push({
        id: 'adv_low_gem',
        severity: 'warn',
        icon: '💎',
        title: `${lowGemMages.length} 隻法師魔寶不足`,
        actionLabel: '💎 補滿 50 魔寶歸隊',
        detail: lowGemMages.slice(0, 5).map(c => `${cleanNm(c)}(寶${c.aiBrief?.gem ?? 0})`).join('、'),
        count: lowGemMages.length,
        tabIds: lowGemMages.map(c => c.tabId),
        plan: {
          summary: `為 ${lowGemMages.length} 隻法師補滿 50 顆魔法寶石並歸隊`,
          steps: [
            { op: 'town-recall' },
            { op: 'shop-buy', itemName: '魔法寶石', qty: 50, mode: 'topup', maxUnitPrice: 0, goTownIfNeeded: true },
            { op: 'group-hunt-to-leader', autoMode: 'game', excludeLeader: true, arriveRadius: 2 }
          ]
        }
      });
    }
    const lowGoldChars = chars.filter(c => !c.dead && !c.pkEnabled && Number.isFinite(Number(c.gold)) && Number(c.gold) < 5000);
    if (lowGoldChars.length) {
      items.push({
        id: 'adv_low_gold',
        severity: 'info',
        icon: '💵',
        title: `${lowGoldChars.length} 隻持有金幣 <5,000`,
        actionLabel: '💵 領取交易所金幣',
        detail: lowGoldChars.slice(0, 5).map(c => `${cleanNm(c)}(${Math.round(Number(c.gold) || 0)}金)`).join('、'),
        count: lowGoldChars.length,
        tabIds: lowGoldChars.map(c => c.tabId),
        plan: {
          summary: `為 ${lowGoldChars.length} 隻低金幣角色領取交易所賣出金幣`,
          steps: [
            { op: 'market-claim', onlyGold: true, relist: false }
          ]
        }
      });
    }
    // 10. Hungry active pets (<65% food)
    const petRows = Array.isArray(curSnap?.petCatalog?.rows) ? curSnap.petCatalog.rows : [];
    const hungryTabMap = new Map();
    for (const pr of petRows) {
      if (pr && pr.state === 1 && pr.food != null && Number(pr.food) < 65 && pr.tabId) {
        if (!hungryTabMap.has(pr.tabId)) hungryTabMap.set(pr.tabId, pr);
      }
    }
    const hungryChars = chars.filter(c => !c.dead && !c.pkEnabled && hungryTabMap.has(c.tabId));
    if (hungryChars.length) {
      items.push({
        id: 'adv_pet_hungry',
        severity: 'warn',
        icon: '🍖',
        title: `${hungryChars.length} 隻召喚中寵物飢餓`,
        actionLabel: '🍖 一鍵餵食寵物',
        detail: hungryChars.slice(0, 5).map(c => `${cleanNm(c)}(飽${Math.round(Number(hungryTabMap.get(c.tabId)?.food) || 0)}%)`).join('、'),
        count: hungryChars.length,
        tabIds: hungryChars.map(c => c.tabId),
        plan: {
          summary: `為 ${hungryChars.length} 隻召喚中飢餓寵物進行餵食`,
          steps: [
            { op: 'pet-action', action: 'feed', feedBelow: 80 }
          ]
        }
      });
    }
    // 11. Zero-efficiency wild AUTO (running >8m in wild with 0 kills, 0 gold, 0 exp)
    const zeroEffList = chars.filter(c => !c.dead && !c.pkEnabled && c.autoMode && c.autoMode !== 'off' && Number.isInteger(Number(c.mapId)) && Number(c.mapId) !== 4 && !c.aiExecStage && !c.tripStage && Number(c.kills10m || 0) === 0 && Number(c.gold10m || 0) === 0 && Number(c.exp10m || 0) === 0 && Number(c.sessionMs || 0) >= 480000);
    if (zeroEffList.length) {
      items.push({
        id: 'adv_zero_efficiency',
        severity: 'warn',
        icon: '📉',
        title: `${zeroEffList.length} 隻掛機零產出/疑卡點`,
        actionLabel: '👑 歸隊重整掛機',
        detail: zeroEffList.slice(0, 5).map(c => `${cleanNm(c)}(圖${c.mapId})`).join('、'),
        count: zeroEffList.length,
        tabIds: zeroEffList.map(c => c.tabId),
        plan: {
          summary: `重新導引 ${zeroEffList.length} 隻零產出角色歸隊並重啟內建AUTO`,
          steps: [
            { op: 'group-hunt-to-leader', autoMode: 'game', excludeLeader: true, arriveRadius: 2 }
          ]
        }
      });
    }
    // 12. Offline / kicked managed login accounts
    try {
      const ls = curSnap?.loginSummary;
      const offlineManagedCnt = ls ? Math.max(0, (Number(ls.enabled ?? ls.total) || 0) - (Number(ls.inWorld) || 0)) : 0;
      if (offlineManagedCnt > 0) {
        const kickedCnt = (Number(ls?.kicked) || 0) + (Number(ls?.error) || 0);
        items.push({
          id: 'adv_offline_login',
          severity: kickedCnt > 0 ? 'danger' : 'warn',
          icon: '🔐',
          title: `${offlineManagedCnt} 組納管帳號離線` + (kickedCnt > 0 ? `（含異常${kickedCnt}）` : ''),
          actionLabel: '⚡ 四機並行開頁補登',
          detail: `在線進場 ${ls.inWorld || 0}/${ls.enabled ?? ls.total} 帳，點擊自動於四主機開啟專屬 Chrome 設定檔並秒登`,
          count: offlineManagedCnt,
          tabIds: ['server:login-recover'],
          plan: {
            summary: `四主機並行開啟並補登 ${offlineManagedCnt} 組離線／未進場帳號`,
            steps: [
              { op: 'login-recover', mode: 'launch-all', turbo: true, force: false }
            ]
          }
        });
      }
    } catch (_) {}
    // 13. Outdated userscript tabs -> 0-disconnect hot-update
    try {
      const latestVer = String(curSnap?.serverStats?.serverVersion || '').trim();
      if (latestVer && latestVer !== 'unknown') {
        const outdated = chars.filter(c => c.ver && compareEdisonSemver(latestVer, c.ver) > 0);
        if (outdated.length) {
          items.push({
            id: 'adv_outdated_script',
            severity: 'info',
            icon: '⚡',
            title: `${outdated.length} 個分頁腳本可熱更新`,
            actionLabel: `⚡ 熱更至 v${latestVer}`,
            detail: outdated.slice(0, 5).map(c => `${cleanNm(c)}(v${c.ver})`).join('、'),
            count: outdated.length,
            tabIds: outdated.map(c => c.tabId),
            plan: {
              summary: `免重整熱更新 ${outdated.length} 個舊版分頁至 v${latestVer}`,
              steps: [
                { op: 'hot-update', force: false, allowFallbackReload: false }
              ]
            }
          });
        }
      }
    } catch (_) {}
    return items;
  };
  let runAiScheduledPlaybook = null;
  const maskApiKeyForView = (k) => {
    const s = String(k || '').trim();
    if (!s) return '';
    return '•••' + (s.length > 4 ? s.slice(-4) : '••••');
  };
  const maskAiConfigForView = (cfg) => {
    if (!cfg || typeof cfg !== 'object') return cfg;
    const cx = cfg.codex && typeof cfg.codex === 'object' ? cfg.codex : {};
    const cl = cfg.claude && typeof cfg.claude === 'object' ? cfg.claude : {};
    return {
      ...cfg,
      codex: { ...cx, hasApiKey: !!String(cx.httpApiKey || '').trim(), httpApiKey: maskApiKeyForView(cx.httpApiKey) },
      claude: { ...cl, hasApiKey: !!String(cl.httpApiKey || '').trim(), httpApiKey: maskApiKeyForView(cl.httpApiKey) }
    };
  };
  const mergeIncomingAiProviderPatch = (existingProv, incomingProv) => {
    const base = existingProv && typeof existingProv === 'object' ? existingProv : {};
    const inc = incomingProv && typeof incomingProv === 'object' ? incomingProv : {};
    const merged = { ...base, ...inc };
    const incKey = inc.httpApiKey;
    if (incKey === undefined || (typeof incKey === 'string' && incKey.trim().startsWith('•••'))) {
      merged.httpApiKey = base.httpApiKey || '';
    } else if (typeof incKey === 'string' && !incKey.trim() && inc.clearApiKey !== true && base.httpApiKey) {
      merged.httpApiKey = base.httpApiKey;
    }
    return merged;
  };
  const computeAiConsoleMetrics = () => {
    let totalRuns = 0, executedRuns = 0, fastPathRuns = 0, autoRetryRuns = 0;
    let totalCharTasks = 0, okCharTasks = 0, totalSpentGold = 0;
    for (const r of aiRuns) {
      if (!r) continue;
      totalRuns++;
      if (r.via === 'local-fast-path' || r.via === 'local-compound-fast-path' || r.via === 'playbook' || r.via === 'fleet-advisor' || r.via === 'autopilot') fastPathRuns++;
      if (Number(r.autoRetryCount) > 0) autoRetryRuns++;
      if (r.executed) {
        executedRuns++;
        const st = computeAiRunStats(r);
        totalCharTasks += st.ok + st.incomplete;
        okCharTasks += st.ok;
        totalSpentGold += st.totalSpentGold;
      }
    }
    return {
      totalRuns,
      executedRuns,
      fastPathRuns,
      fastPathPct: totalRuns > 0 ? Math.round((fastPathRuns / totalRuns) * 100) : 0,
      totalCharTasks,
      okCharTasks,
      successRatePct: totalCharTasks > 0 ? Math.round((okCharTasks / totalCharTasks) * 100) : 100,
      totalSpentGold,
      autoRetryRuns,
      autopilotTriggers: Math.max(0, Number(aiAutopilot?.stats?.totalTriggers) || 0)
    };
  };
  let aiQuickCache = { at: 0, advisorCount: 0, healthScore: 100, healthGrade: 'S' };
  const buildAiStateView = () => {
    const now = Date.now();
    const snap = buildMonitorSnapshot(now);
    const advisor = buildAiFleetAdvisor(snap);
    const quick = aiEngine.analyzeFleetQuery('', snap, { advisor });
    aiQuickCache = { at: now, advisorCount: advisor.length, healthScore: quick.healthScore, healthGrade: quick.grade };
    while (aiAutopilotHourlyTs.length && (now - aiAutopilotHourlyTs[0]) > 3600000) aiAutopilotHourlyTs.shift();
    return {
      busy: aiBusy,
      config: maskAiConfigForView(monitorAiConfig),
      shims: aiEngine.detectShims(monitorAiConfig),
      runs: aiRuns.slice(0, 15).map(serializeAiRunForView).filter(Boolean),
      playbooks: aiPlaybooks.slice(0, 40),
      schedules: aiSchedules.slice(0, 20).map(s => { const { _running, ...rest } = s; return rest; }),
      advisor,
      autopilot: {
        ...aiAutopilot,
        hourlyUsed: aiAutopilotHourlyTs.length,
        recentActions: (aiAutopilot.recentActions || []).slice(0, 25)
      },
      memory: aiMemoryRules.slice(0, 20),
      metrics: computeAiConsoleMetrics(),
      quickAnalysis: {
        at: quick.at,
        healthScore: quick.healthScore,
        grade: quick.grade,
        headline: quick.headline,
        answer: quick.answer
      }
    };
  };
  const loadMonitorAutoParty = () => {
    try {
      if (!fs.existsSync(monitorAutoPartyFile)) return { enabled: false, leaderCharKey: 'auto', preferRecruit: true, autoCloseRecruit: true, resumeAutoAfterJoin: true, updatedAt: 0 };
      const raw = JSON.parse(fs.readFileSync(monitorAutoPartyFile, 'utf8'));
      return {
        enabled: !!raw?.enabled,
        leaderCharKey: String(raw?.leaderCharKey || 'auto').trim().slice(0, 128) || 'auto',
        preferRecruit: raw?.preferRecruit !== false,
        autoCloseRecruit: raw?.autoCloseRecruit !== false,
        resumeAutoAfterJoin: raw?.resumeAutoAfterJoin !== false,
        updatedAt: Number(raw?.updatedAt) || 0
      };
    } catch (_) {
      return { enabled: false, leaderCharKey: 'auto', preferRecruit: true, autoCloseRecruit: true, resumeAutoAfterJoin: true, updatedAt: 0 };
    }
  };
  let monitorAutoParty = loadMonitorAutoParty();
  const saveMonitorAutoParty = () => {
    try {
      ensureDirs(paths);
      atomicWriteFile(monitorAutoPartyFile, JSON.stringify({
        version: 1,
        enabled: !!monitorAutoParty.enabled,
        leaderCharKey: monitorAutoParty.leaderCharKey || 'auto',
        preferRecruit: monitorAutoParty.preferRecruit !== false,
        autoCloseRecruit: monitorAutoParty.autoCloseRecruit !== false,
        resumeAutoAfterJoin: monitorAutoParty.resumeAutoAfterJoin !== false,
        updatedAt: monitorAutoParty.updatedAt || Date.now()
      }, null, 2) + '\n');
      return true;
    } catch (_) { return false; }
  };
  const autoPartyMemberLastAt = new Map();
  const autoPartyLeaderInviteAt = new Map();
  const autoPartyLeaderRecruitAt = new Map();
  const autoPartyRecruitOpenedByUs = new Map();
  let autoPartyLastRunAt = 0;
  let autoPartyRunning = false;
  let autoPartyRunSeq = 0;
  let autoPartyLastNote = '';
  const stripRemoteCharTag = (name) => String(name || '').replace(/^\[☁[^\]]+\]\s*/, '').trim();
  const monitorTabPersonas = new Map();
  const monitorTabBusyUntil = new Map();
  const monitorIpBusyUntil = new Map();
  const hashStr01 = (str) => {
    const s = String(str || '');
    let h = 2166136261;
    for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); }
    return ((h >>> 0) % 10000) / 10000;
  };
  const getMonitorTabPersona = (tabId, now, charKey = '') => {
    const k = String(charKey || tabId || '');
    if (!k) return 1;
    let rec = monitorTabPersonas.get(k);
    if (!rec) {
      const base = 0.85 + hashStr01(k + '|pbase') * 0.35; // persistent per-account baseline 0.85..1.20
      rec = { base, mult: Math.round(base * 100) / 100, nextAt: now + 90000 + Math.floor(Math.random() * 90000) };
      monitorTabPersonas.set(k, rec);
    } else if (now >= rec.nextAt) {
      const drift = rec.base * (0.92 + Math.random() * 0.18);
      const mult = Math.max(0.80, Math.min(1.36, rec.mult * 0.45 + drift * 0.55));
      rec = { base: rec.base, mult: Math.round(mult * 100) / 100, nextAt: now + 90000 + Math.floor(Math.random() * 90000) };
      monitorTabPersonas.set(k, rec);
    }
    if (monitorTabPersonas.size > 240) {
      const firstKey = monitorTabPersonas.keys().next().value;
      if (firstKey) monitorTabPersonas.delete(firstKey);
    }
    return rec.mult;
  };
  const sampleHumanStep = (lo, hi, pauseProb) => {
    const u1 = Math.max(1e-6, Math.random());
    const u2 = Math.random();
    const z = Math.sqrt(-2 * Math.log(u1)) * Math.cos(2 * Math.PI * u2);
    const logN = Math.max(0, Math.min(1, (Math.exp(z * 0.42) - 0.52) / 1.45));
    const skew = 0.58 * logN + 0.42 * Math.pow(Math.random(), 1.38);
    const span = Math.max(60, hi - lo);
    let step = Math.round(lo + skew * span);
    if (Math.random() < pauseProb) step += Math.round(span * (0.38 + Math.random() * 0.46));
    if (pauseProb >= 0.18 && Math.random() < 0.06) step += Math.round(280 + Math.random() * 480);
    return Math.max(lo, step);
  };
  const STAGGER_EXEMPT_ACTS = new Set(['ping-title', 'pin-tab-identity']);
  const isHumanizedAction = (act) => MONITOR_VALID_ACTIONS.has(act) && !STAGGER_EXEMPT_ACTS.has(act);
  const STAGGER_GAME_ACTS = new Set([...MONITOR_VALID_ACTIONS].filter(a => !STAGGER_EXEMPT_ACTS.has(a)));

  const normalizePublicIp = (raw) => {
    const s = String(raw || '').trim().replace(/^["'\s]+|["'\s]+$/g, '');
    if (!s || s.length > 48) return '';
    if (/^(?:\d{1,3}\.){3}\d{1,3}$/.test(s)) {
      const parts = s.split('.').map(Number);
      if (parts.every(n => n >= 0 && n <= 255) && parts[0] !== 0 && parts[0] !== 127) return parts.join('.');
      return '';
    }
    if (/^[0-9a-fA-F:]{3,45}$/.test(s) && s.includes(':') && s !== '::1') return s.toLowerCase();
    return '';
  };
  const detectLocalLanIp = () => {
    try {
      const nets = os.networkInterfaces() || {};
      for (const list of Object.values(nets)) {
        if (!Array.isArray(list)) continue;
        for (const ni of list) {
          if (!ni || ni.internal) continue;
          const fam = ni.family === 4 || ni.family === 'IPv4';
          if (fam && ni.address && !ni.address.startsWith('169.254.')) return String(ni.address);
        }
      }
    } catch (_) {}
    return '';
  };
  const localNodeIpState = {
    publicIp: '',
    lanIp: detectLocalLanIp(),
    updatedAt: 0,
    inFlight: false
  };
  const probeHttpTextOnce = (urlStr, timeoutMs = 3500) => new Promise((resolve) => {
    let settled = false;
    const done = (val) => { if (!settled) { settled = true; resolve(val); } };
    try {
      const req = https.get(urlStr, { timeout: timeoutMs, headers: { 'User-Agent': 'EdisonLocalSync/1.0', 'Accept': 'text/plain,application/json' } }, (res) => {
        if (!res || res.statusCode < 200 || res.statusCode >= 300) {
          res?.resume?.();
          return done('');
        }
        let body = '';
        res.setEncoding('utf8');
        res.on('data', (chunk) => { if (body.length < 512) body += chunk; });
        res.on('end', () => done(body.trim()));
        res.on('error', () => done(''));
      });
      req.on('timeout', () => { try { req.destroy(); } catch (_) {} done(''); });
      req.on('error', () => done(''));
    } catch (_) {
      done('');
    }
  });
  let onLocalIpResolvedBroadcast = null;
  const refreshLocalNodePublicIp = async () => {
    if (localNodeIpState.inFlight || opts.disableExternalIpProbe) return localNodeIpState.publicIp;
    localNodeIpState.inFlight = true;
    localNodeIpState.lanIp = detectLocalLanIp() || localNodeIpState.lanIp;
    try {
      const endpoints = ['https://api.ipify.org', 'https://checkip.amazonaws.com', 'https://ipv4.icanhazip.com'];
      for (const ep of endpoints) {
        const txt = await probeHttpTextOnce(ep, 3500);
        const clean = normalizePublicIp(txt);
        if (clean) {
          const changed = clean !== localNodeIpState.publicIp;
          localNodeIpState.publicIp = clean;
          localNodeIpState.updatedAt = Date.now();
          if (changed && typeof onLocalIpResolvedBroadcast === 'function') {
            try { onLocalIpResolvedBroadcast(); } catch (_) {}
          }
          break;
        }
      }
    } catch (_) {}
    localNodeIpState.inFlight = false;
    return localNodeIpState.publicIp;
  };
  const localIpBootTimer = setTimeout(() => { refreshLocalNodePublicIp(); }, 180);
  if (typeof localIpBootTimer.unref === 'function') localIpBootTimer.unref();
  const localIpRefreshTimer = setInterval(() => { refreshLocalNodePublicIp(); }, 600000);
  if (typeof localIpRefreshTimer.unref === 'function') localIpRefreshTimer.unref();
  const EMERG_STAGGER_ACTS = new Set(['town-recall', 'squad-stop-all', 'group-find-converge']);
  const UI_LIGHT_STAGGER_ACTS = new Set(['game-auto', 'edison-auto', 'squad-duty', 'squad-ping']);
  const MENU_CONFIG_STAGGER_ACTS = new Set(['native-auto-settings', 'pet-settings', 'bag-auto-sell', 'squad-human-profile', 'auto-revive-cfg', 'reset-auto-loot', 'squad-fix-leader-name', 'sync-pk-blacklist']);
  const MOVE_HEAVY_STAGGER_ACTS = new Set(['group-hunt', 'group-find', 'follow-char', 'revive-char', 'auto-party-join', 'ai-exec', 'path-hunt-start']);
  const getHumanCircadianMult = (now = Date.now()) => {
    const pol = sanitizeMonitorHumanPolicy(monitorHumanProfileState.policy);
    if (!pol.circadianDrift) return 1.0;
    const d = new Date(now);
    const hr = d.getHours() + d.getMinutes() / 60;
    // Slightly calmer late night (01:00-06:00: ~1.08x), slightly brisker afternoon/evening (~0.94x)
    const wave = Math.cos(((hr - 3.5) / 24) * Math.PI * 2);
    return Math.round((1.0 + wave * 0.07) * 1000) / 1000;
  };
  const getHumanActionCurveMult = (action) => {
    if (EMERG_STAGGER_ACTS.has(action)) return 1.0;
    if (action === 'reload' || action === 'login-control') return 1.48;
    if (MOVE_HEAVY_STAGGER_ACTS.has(action)) return 1.32;
    if (MENU_CONFIG_STAGGER_ACTS.has(action)) return 1.25;
    if (UI_LIGHT_STAGGER_ACTS.has(action)) return 1.05;
    return 1.12;
  };
  const computeAntiStackOffset = (slotIdx, totalCount, radius, seed = 0) => {
    const rad = Math.max(0, Math.min(4, Math.round(Number(radius) || 0)));
    if (rad <= 0 || totalCount <= 1) return { dx: 0, dy: 0 };
    // Organic concentric ring coordinates (avoiding exact (0,0) pileup for idx > 0)
    const ring = [];
    for (let r = 1; r <= rad; r++) {
      for (let dx = -r; dx <= r; dx++) {
        for (let dy = -r; dy <= r; dy++) {
          if (Math.max(Math.abs(dx), Math.abs(dy)) !== r) continue;
          ring.push({ dx, dy, ang: Math.atan2(dy, dx), r });
        }
      }
    }
    if (!ring.length) return { dx: 0, dy: 0 };
    // First character stays near anchor (0..1 tile subtle offset); remaining spread around rotated ring
    if (slotIdx === 0) return { dx: 0, dy: 0 };
    const rot = Math.abs(Math.round(seed)) % ring.length;
    const stride = ring.length >= 8 ? 3 : 1;
    const pick = ring[(rot + (slotIdx - 1) * stride) % ring.length];
    return { dx: pick.dx, dy: pick.dy };
  };
  const sampleHumanLoginLaneDelay = (laneIdx, baseStaggerMs, persona = 1.0, profileCfg = null) => {
    const prof = profileCfg || resolveHumanProfileCfg(null);
    const pol = sanitizeMonitorHumanPolicy(monitorHumanProfileState.policy);
    if (laneIdx <= 0) {
      return (!pol.humanizeAutoLoops || prof.id === 'off')
        ? Math.round(Math.random() * 60)
        : Math.round((120 + Math.random() * 240) * Math.max(0.65, Math.min(1.6, prof.mult || 1)));
    }
    if (!pol.humanizeAutoLoops || prof.id === 'off') {
      return laneIdx * Math.max(0, baseStaggerMs) + Math.round(Math.random() * 140);
    }
    const circ = getHumanCircadianMult();
    const effBase = Math.max(480, Math.round((baseStaggerMs > 0 ? baseStaggerMs : 1650) * Math.max(0.65, Math.min(1.85, prof.mult || 1)) * circ));
    const lo = Math.max(360, Math.round(effBase * 0.75));
    const hi = Math.max(lo + 260, Math.round(effBase * 1.45));
    let cum = Math.round((120 + Math.random() * 220) * Math.max(0.65, prof.mult || 1));
    for (let i = 1; i <= laneIdx; i++) {
      cum += sampleHumanStep(lo, hi, Math.min(0.36, (prof.pauseProb || 0.22) * 0.95));
      if (i % 3 === 0) cum += Math.round((450 + Math.random() * 720) * Math.max(0.75, prof.mult || 1));
    }
    return Math.round(cum * Math.max(0.84, Math.min(1.26, persona || 1)));
  };
  const resolveHumanProfileCfg = (reqBody) => {
    const reqP = String(reqBody?._humanProfile || reqBody?.humanProfile || '').trim();
    const id = MONITOR_HUMAN_PROFILES[reqP] ? reqP : (MONITOR_HUMAN_PROFILES[monitorHumanProfileState.profile] ? monitorHumanProfileState.profile : 'natural');
    return MONITOR_HUMAN_PROFILES[id];
  };
  const generateStaggerTimeline = (count, action, staggerMs, profileCfg, humanStaggerOn) => {
    if (count <= 0) return [];
    if (!humanStaggerOn || profileCfg.id === 'off') {
      if ((action === 'reload' || action === 'hot-update') && staggerMs > 0 && count > 1) {
        return Array.from({ length: count }, (_, i) => Math.min(26000, i * staggerMs));
      }
      return Array(count).fill(0);
    }
    const isEmerg = EMERG_STAGGER_ACTS.has(action);
    const isReload = action === 'reload';
    const isHotUpdate = action === 'hot-update';
    const circ = isEmerg ? 1.0 : getHumanCircadianMult();
    const actMult = getHumanActionCurveMult(action);
    const slots = [];
    let cum = 0;
    if (isHotUpdate) {
      const base = staggerMs > 0 ? Math.min(1600, staggerMs) : Math.round(320 * Math.max(0.7, profileCfg.mult || 1));
      const lo = Math.max(120, Math.round(base * 0.65));
      const hi = Math.max(lo + 110, Math.round(base * 1.45));
      for (let i = 0; i < count; i++) {
        if (i === 0) cum = 80 + Math.round(Math.random() * 130);
        else cum += sampleHumanStep(lo, hi, Math.min(0.18, profileCfg.pauseProb * 0.6));
        slots.push(Math.min(24000, cum));
      }
      return slots;
    }
    if (isReload) {
      const base = staggerMs > 0 ? Math.max(staggerMs, Math.round(620 * profileCfg.mult)) : Math.round(880 * profileCfg.mult * circ);
      const lo = Math.max(260, Math.round(base * 0.78));
      const hi = Math.max(lo + 220, Math.round(base * 1.46));
      const reloadCap = Math.min(90000, Math.max(45000, profileCfg.capMs || 45000, Math.round(count * hi * 1.05)));
      for (let i = 0; i < count; i++) {
        if (i === 0) cum = Math.round((180 + Math.random() * 260) * Math.max(0.65, Math.min(1.6, profileCfg.mult)));
        else cum += sampleHumanStep(lo, hi, profileCfg.pauseProb * 0.85);
        slots.push(Math.min(reloadCap, cum));
      }
      return slots;
    }
    const baseLo = isEmerg
      ? profileCfg.emergLo
      : Math.round((staggerMs > 0 ? Math.max(profileCfg.lo, Math.round(staggerMs * 0.72 * profileCfg.mult)) : profileCfg.lo) * actMult * circ);
    const baseHi = isEmerg
      ? profileCfg.emergHi
      : Math.max(baseLo + 180, Math.round((staggerMs > 0 ? Math.max(profileCfg.hi, Math.round(staggerMs * 1.42 * profileCfg.mult)) : profileCfg.hi) * actMult * circ));
    // Scale cap dynamically with fleet size so large 18+ cohorts never pile up on a hard wall
    const dynCap = Math.min(92000, Math.max(profileCfg.capMs, Math.round(count * baseHi * 1.12)));
    const capMs = isEmerg ? Math.min(10000, Math.max(4500, Math.round(profileCfg.capMs * 0.25))) : dynCap;
    const pProb = isEmerg ? Math.min(0.14, profileCfg.pauseProb * 0.5) : profileCfg.pauseProb;
    let nextWaveAt = 2 + Math.floor(Math.random() * 3); // organic 2-4 char attention waves
    for (let i = 0; i < count; i++) {
      if (i === 0) {
        cum = isEmerg
          ? Math.round(75 + Math.random() * 110)
          : Math.round((160 + Math.random() * 260) * Math.max(0.65, Math.min(1.65, profileCfg.mult * actMult * circ)));
      } else {
        cum += sampleHumanStep(baseLo, baseHi, pProb);
        if (!isEmerg && i === nextWaveAt) {
          cum += Math.round((420 + Math.random() * 680) * Math.max(0.75, profileCfg.mult * circ));
          nextWaveAt = i + 2 + Math.floor(Math.random() * 3);
        }
      }
      slots.push(Math.min(capMs, cum));
    }
    return slots;
  };
  const allocateCrossHostStaggerSlots = (hostCounts, action, staggerMs, profileCfg, humanStaggerOn) => {
    // Support both legacy [{key, n}] and IP-aware [{key, n, ips:[ip1, ip2, ...]}]
    const items = [];
    for (const item of hostCounts) {
      if (Array.isArray(item.ips) && item.ips.length > 0) {
        for (const rawIp of item.ips) items.push({ key: item.key, ip: String(rawIp || '').trim().toLowerCase() || ('host:' + item.key) });
      } else {
        const n = Math.max(0, Math.round(Number(item.n) || 0));
        for (let i = 0; i < n; i++) items.push({ key: item.key, ip: 'host:' + item.key });
      }
    }
    const out = new Map();
    if (items.length <= 1) return out;
    const timeline = generateStaggerTimeline(items.length, action, staggerMs, profileCfg, humanStaggerOn);
    for (let i = items.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      const tmp = items[i]; items[i] = items[j]; items[j] = tmp;
    }
    const pol = sanitizeMonitorHumanPolicy(monitorHumanProfileState.policy);
    const isEmerg = EMERG_STAGGER_ACTS.has(action);
    const sameIpGap = (humanStaggerOn && pol.strictSameIp && profileCfg.sameIpGapMs > 0)
      ? (isEmerg ? Math.round(profileCfg.sameIpGapMs * 0.55) : profileCfg.sameIpGapMs)
      : 0;
    const ipLastMs = new Map();
    const hardCap = isEmerg ? 11000 : Math.min(94000, Math.max(48000, Math.round(items.length * Math.max(profileCfg.hi || 1200, sameIpGap || 850) * 1.2)));
    for (let i = 0; i < items.length; i++) {
      const it = items[i];
      let slotMs = timeline[i] || 0;
      if (sameIpGap > 0 && it.ip) {
        const prev = ipLastMs.get(it.ip);
        if (prev !== undefined && slotMs < prev + sameIpGap) {
          slotMs = Math.min(hardCap, prev + sameIpGap + Math.round(140 + Math.random() * 280));
        }
        ipLastMs.set(it.ip, slotMs);
      }
      if (!out.has(it.key)) out.set(it.key, []);
      out.get(it.key).push(slotMs);
    }
    for (const arr of out.values()) arr.sort((a, b) => a - b);
    return out;
  };
  const groupAutoPresetsFile = path.join(paths.dataDir, 'group-auto-presets.json');
  const loadGroupAutoStore = () => {
    try {
      if (!fs.existsSync(groupAutoPresetsFile)) return { presets: [], activeConfig: null };
      const raw = JSON.parse(fs.readFileSync(groupAutoPresetsFile, 'utf8'));
      const arr = Array.isArray(raw?.presets) ? raw.presets : (Array.isArray(raw) ? raw : []);
      const presets = arr.filter(p => p && typeof p.name === 'string' && p.name.trim() && p.settings && typeof p.settings === 'object').slice(0, 30);
      const activeConfig = (raw && !Array.isArray(raw) && raw.activeConfig && typeof raw.activeConfig === 'object' && !Array.isArray(raw.activeConfig)) ? raw.activeConfig : null;
      return { presets, activeConfig };
    } catch (_) { return { presets: [], activeConfig: null }; }
  };
  const _groupAutoInit = loadGroupAutoStore();
  let groupAutoPresets = _groupAutoInit.presets;
  let groupAutoActive = _groupAutoInit.activeConfig;
  const saveGroupAutoPresets = () => {
    try {
      ensureDirs(paths);
      atomicWriteFile(groupAutoPresetsFile, JSON.stringify({ version: 2, updatedAt: Date.now(), presets: groupAutoPresets, activeConfig: groupAutoActive }, null, 2) + '\n');
      return true;
    } catch (_) { return false; }
  };
  const monitorVisibleAccountsFile = path.join(paths.dataDir, 'monitor-visible-accounts.json');
  const sanitizeKnownAccount = (k) => {
    if (!k || typeof k !== 'object') return null;
    const charKey = String(k.charKey || '').trim().slice(0, 128);
    if (!charKey) return null;
    return {
      charKey,
      charName: String(k.charName || '').trim().slice(0, 64) || charKey,
      server: String(k.server || 's2').trim().slice(0, 16),
      remoteNodeId: String(k.remoteNodeId || '').trim().slice(0, 48),
      remoteNodeLabel: String(k.remoteNodeLabel || '').trim().slice(0, 48),
      className: String(k.className || '').trim().slice(0, 20),
      level: Math.max(0, Math.round(Number(k.level) || 0)),
      lastSeenAt: Number.isFinite(Number(k.lastSeenAt)) ? Math.round(Number(k.lastSeenAt)) : 0
    };
  };
  const loadMonitorAccountFilter = () => {
    try {
      if (!fs.existsSync(monitorVisibleAccountsFile)) return { enabled: false, keys: [], known: [], updatedAt: 0 };
      const raw = JSON.parse(fs.readFileSync(monitorVisibleAccountsFile, 'utf8'));
      const enabled = !!raw?.enabled;
      const keys = Array.isArray(raw?.keys) ? [...new Set(raw.keys.map(x => String(x || '').trim().slice(0, 128)).filter(Boolean))].slice(0, 200) : [];
      const known = Array.isArray(raw?.known) ? raw.known.map(sanitizeKnownAccount).filter(Boolean).slice(0, 150) : [];
      const updatedAt = Number.isFinite(Number(raw?.updatedAt)) ? Math.round(Number(raw.updatedAt)) : 0;
      return { enabled, keys, known, updatedAt };
    } catch (_) { return { enabled: false, keys: [], known: [], updatedAt: 0 }; }
  };
  let monitorAccountFilter = loadMonitorAccountFilter();
  const saveMonitorAccountFilter = () => {
    try {
      ensureDirs(paths);
      atomicWriteFile(monitorVisibleAccountsFile, JSON.stringify({
        version: 1,
        enabled: !!monitorAccountFilter.enabled,
        keys: monitorAccountFilter.keys,
        known: monitorAccountFilter.known,
        updatedAt: monitorAccountFilter.updatedAt || Date.now()
      }, null, 2) + '\n');
      return true;
    } catch (_) { return false; }
  };
  const buildMonitorAccountFilterView = (liveChars = []) => {
    const byKey = new Map();
    for (const k of (monitorAccountFilter.known || [])) {
      const clean = sanitizeKnownAccount(k);
      if (clean) byKey.set(clean.charKey, clean);
    }
    const nowT = Date.now();
    for (const c of (Array.isArray(liveChars) ? liveChars : [])) {
      const ck = String(c?.charKey || c?.tabId || '').trim().slice(0, 128);
      if (!ck) continue;
      byKey.set(ck, {
        charKey: ck,
        charName: String(c.charName || '').trim().slice(0, 64) || ck,
        server: String(c.server || 's2').trim().slice(0, 16),
        remoteNodeId: String(c.remoteNodeId || '').trim().slice(0, 48),
        remoteNodeLabel: String(c.remoteNodeLabel || '').trim().slice(0, 48),
        className: String(c.className || '').trim().slice(0, 20),
        level: Math.max(0, Math.round(Number(c.level) || 0)),
        lastSeenAt: Number.isFinite(Number(c.updatedAt)) ? Math.round(Number(c.updatedAt)) : nowT
      });
    }
    const knownList = [...byKey.values()].sort((a, b) =>
      String(a.remoteNodeLabel || '').localeCompare(String(b.remoteNodeLabel || ''), 'zh-Hant') ||
      String(a.server || '').localeCompare(String(b.server || '')) ||
      String(a.charName || '').localeCompare(String(b.charName || ''), 'zh-Hant')
    ).slice(0, 150);
    return {
      enabled: !!monitorAccountFilter.enabled,
      keys: [...(monitorAccountFilter.keys || [])],
      known: knownList,
      updatedAt: monitorAccountFilter.updatedAt || 0
    };
  };
  let monitorPushTimer = null;
  let monitorPushDueAt = 0;

  const pushTraceToMonitorAndLeader = (trace) => {
    if (!trace) return;
    const payload = JSON.stringify({ type: 'cmd-trace', trace });
    if (monitorWsClients.size) {
      for (const mc of [...monitorWsClients]) {
        if (!wsSendText(mc.socket, payload)) monitorWsClients.delete(mc);
      }
    }
    if (trace.leaderTabId) {
      const lwc = findSquadWsByTabId(trace.leaderTabId);
      if (lwc && lwc.socket && !lwc.socket.destroyed && lwc.socket.writable) {
        wsSendText(lwc.socket, payload);
      }
    }
  };

  const recordSquadCmdIssued = (chan, storedMsg, seq, via, delivered, now) => {
    if (!storedMsg || storedMsg.type !== 'cmd' || storedMsg.cmd === 'heal-claim') return;
    const cmdId = String(storedMsg.cmdId || ('sc_' + seq + '_' + now)).slice(0, 64);
    storedMsg.cmdId = cmdId;
    const buildExpected = () => {
      const arr = [];
      for (const [pid, prec] of chan.peers) {
        if (pid === storedMsg.tabId) continue;
        const pm = prec?.msg;
        if (!pm) continue;
        if (storedMsg.cmd !== 'focus' && pm.role !== 'member') continue;
        arr.push({ tabId: pid, charName: String(pm.name || pm.rawName || pid.slice(0, 8)), bid: String(pm._bid || '') });
      }
      return arr;
    };
    const buildDetail = () => String(storedMsg.warpName || storedMsg.tpKind || storedMsg.targetName || (storedMsg.cmd === 'leader-portal' && Number.isFinite(Number(storedMsg.portalX)) && Number.isFinite(Number(storedMsg.portalY)) ? (`圖${storedMsg.fromMap ?? '?'} (${Math.round(Number(storedMsg.portalX))},${Math.round(Number(storedMsg.portalY))})` + (storedMsg.targetMap != null && storedMsg.targetMap !== storedMsg.fromMap ? `→圖${storedMsg.targetMap}` : '')) : ''));
    const existingTrace = monitorCmdTraceById.get(cmdId);
    if (existingTrace) {
      if (existingTrace.via === 'bc' && !existingTrace.leaderTabId) {
        existingTrace.seq = seq;
        existingTrace.srv = chan.srv || existingTrace.srv || 's2';
        existingTrace.leaderName = String(storedMsg.leaderName || existingTrace.leaderName || '');
        existingTrace.leaderTabId = String(storedMsg.tabId || '');
        existingTrace.leaderBid = String(storedMsg._bid || '');
        existingTrace.via = via;
        existingTrace.wsClients = chan.wsClients.size;
        existingTrace.detail = buildDetail() || existingTrace.detail;
        if (!existingTrace.expectedMembers.length) existingTrace.expectedMembers = buildExpected();
      }
      existingTrace.delivered = (existingTrace.delivered || 0) + delivered;
      existingTrace.staggerSent = Math.max(existingTrace.staggerSent || 0, Number(storedMsg._staggerSeq) || 0);
      pushTraceToMonitorAndLeader(existingTrace);
      return;
    }
    const expected = buildExpected();
    const trace = {
      cmdId,
      seq,
      ts: now,
      srv: chan.srv || 's2',
      ch: chan.ch,
      cmd: String(storedMsg.cmd || ''),
      leaderName: String(storedMsg.leaderName || ''),
      leaderTabId: String(storedMsg.tabId || ''),
      leaderBid: String(storedMsg._bid || ''),
      via,
      wsClients: chan.wsClients.size,
      delivered,
      detail: buildDetail(),
      expectedMembers: expected,
      responses: []
    };
    monitorCmdTraces.push(trace);
    monitorCmdTraceById.set(cmdId, trace);
    while (monitorCmdTraces.length > 80) {
      const old = monitorCmdTraces.shift();
      if (old) monitorCmdTraceById.delete(old.cmdId);
    }
    pushTraceToMonitorAndLeader(trace);
  };

  const ingestSquadCmdTrace = (raw) => {
    if (!raw || typeof raw !== 'object') return { ok: false, error: 'INVALID_TRACE' };
    const now = Date.now();
    const cmdId = String(raw.cmdId || '').trim().slice(0, 64);
    const cmd = String(raw.cmd || '').trim().slice(0, 32);
    const tabId = String(raw.tabId || '').trim().slice(0, 64);
    if (!cmd || !tabId) return { ok: false, error: 'MISSING_FIELDS' };
    const rawSrv = normSquadSrv(raw.server || '') || 's2';

    let trace = cmdId ? monitorCmdTraceById.get(cmdId) : null;
    if (!trace) {
      // Match recent trace with same cmd + ch + srv within last 6s (for same-browser BC commands that arrived before WS)
      const chNum = Math.max(1, Math.min(9, Math.round(Number(raw.ch) || 1)));
      for (let i = monitorCmdTraces.length - 1; i >= 0; i--) {
        const t = monitorCmdTraces[i];
        if ((now - t.ts) > 6000) break;
        if (t.cmd === cmd && t.ch === chNum && (t.srv || 's2') === rawSrv) { trace = t; break; }
      }
    }
    if (!trace) {
      const syntheticId = cmdId || ('bc_' + (++monitorCmdSeq) + '_' + now);
      trace = {
        cmdId: syntheticId,
        seq: 0,
        ts: now,
        srv: rawSrv,
        ch: Math.max(1, Math.min(9, Math.round(Number(raw.ch) || 1))),
        cmd,
        leaderName: String(raw.leaderName || ''),
        leaderTabId: String(raw.leaderTabId || '').slice(0, 64),
        leaderBid: '',
        via: 'bc',
        wsClients: 0,
        delivered: 0,
        detail: '',
        expectedMembers: [],
        responses: []
      };
      monitorCmdTraces.push(trace);
      monitorCmdTraceById.set(syntheticId, trace);
      while (monitorCmdTraces.length > 80) {
        const old = monitorCmdTraces.shift();
        if (old) monitorCmdTraceById.delete(old.cmdId);
      }
    } else if (!trace.leaderTabId && raw.leaderTabId) {
      trace.leaderTabId = String(raw.leaderTabId).slice(0, 64);
    }

    const resp = {
      tabId,
      charName: String(raw.charName || tabId.slice(0, 8)).slice(0, 48),
      role: String(raw.role || '').slice(0, 16),
      status: String(raw.status || 'ok').slice(0, 16), // 'ok' | 'rejected' | 'warn'
      reason: String(raw.reason || '').slice(0, 48),
      detail: String(raw.detail || '').slice(0, 140),
      lagMs: Number.isFinite(Number(raw.lagMs)) ? Math.max(0, Math.min(60000, Math.round(Number(raw.lagMs)))) : Math.max(0, now - trace.ts),
      at: now
    };
    const idx = trace.responses.findIndex(r => r.tabId === tabId);
    if (idx >= 0) trace.responses[idx] = resp;
    else trace.responses.push(resp);

    pushTraceToMonitorAndLeader(trace);
    return { ok: true, cmdId: trace.cmdId };
  };

  const enqueueMonitorCmd = (tabId, cmd) => {
    if (!tabId) return;
    let q = monitorCmdQueues.get(tabId);
    if (!q) { q = []; monitorCmdQueues.set(tabId, q); }
    q.push(cmd);
    if (q.length > 16) q.splice(0, q.length - 16);
  };

  const drainMonitorCmds = (tabId, now = Date.now()) => {
    const q = monitorCmdQueues.get(tabId);
    if (!q || !q.length) return [];
    monitorCmdQueues.delete(tabId);
    return q.filter(c => c && (now - (c.issuedAt || now)) <= MONITOR_CMD_TTL_MS);
  };

  const findSquadWsByTabId = (tabId) => {
    if (!tabId) return null;
    const mwc = monitorTabWsClients.get(tabId);
    if (mwc && mwc.socket && !mwc.socket.destroyed && mwc.socket.writable) return mwc;
    for (const ch of squadChannels.values()) {
      for (const wc of ch.wsClients) {
        if (wc.tabId === tabId && wc.socket && !wc.socket.destroyed && wc.socket.writable) return wc;
      }
    }
    return null;
  };

  const broadcastMonitorControlAck = (ack, fromBridge = false) => {
    if (!ack || typeof ack !== 'object') return;
    const msg = {
      type: 'control-ack',
      cmdId: String(ack.cmdId || '').slice(0, 64),
      action: String(ack.action || '').slice(0, 24),
      tabId: String(ack.tabId || '').slice(0, 96),
      charName: String(ack.charName || '').slice(0, 48),
      ok: !!ack.ok,
      detail: String(ack.detail || '').slice(0, 140),
      taskId: String(ack.taskId || '').slice(0, 48),
      doneSteps: Math.max(0, Math.round(Number(ack.doneSteps) || 0)),
      failedSteps: Math.max(0, Math.round(Number(ack.failedSteps) || 0)),
      stepsTotal: Math.max(0, Math.round(Number(ack.stepsTotal) || 0)),
      spentGold: Math.max(0, Math.round(Number(ack.spentGold) || 0)),
      partial: !!ack.partial,
      aborted: !!ack.aborted,
      unfinishedReason: String(ack.unfinishedReason || '').slice(0, 180),
      stepResults: Array.isArray(ack.stepResults) ? normalizeAiStepResults(ack.stepResults) : undefined,
      at: Date.now()
    };
    if (MONITOR_VALID_ACTIONS.has(msg.action) && msg.action !== 'login-control') {
      const actor = monitorTabs.get(msg.tabId) || buildMonitorSnapshot._lastMergedChars?.chars?.find(c => c.tabId === msg.tabId) || { charName: msg.charName };
      const trk = monitorCharSpotTrack.get(actor.charKey);
      const routeAck = msg.action === 'group-hunt' && !!msg.cmdId && trk?.cmdId === msg.cmdId;
      if (routeAck && !msg.ok) trk.rejected = msg.detail || '客戶端拒絕移動指令';
      const level = msg.ok && !msg.partial ? 'debug' : msg.partial || msg.aborted ? 'warn' : 'error';
      eventLog.add(level, 'control', 'ack', msg.action + (msg.ok ? ' 已回覆' : ' 執行失敗'), actor, {
        cmdId: msg.cmdId, action: msg.action, reason: routeAck || !msg.ok ? msg.detail : undefined
      });
    }
    broadcastMonitorWsText(msg, fromBridge);
    if (msg.action === 'ai-exec' || msg.action === 'ai-exec-stop') {
      const targetRun = msg.taskId
        ? aiRuns.find(r => r && r.runId === msg.taskId)
        : aiRuns.find(r => r && r.executed && ['dispatched', 'running'].includes(r.charStates?.[msg.tabId]?.status));
      if (targetRun) {
        if (!Array.isArray(targetRun.acks)) targetRun.acks = [];
        const prevIdx = targetRun.acks.findIndex(a => a && a.tabId === msg.tabId);
        const recAck = {
          tabId: msg.tabId,
          charName: msg.charName || msg.tabId,
          action: msg.action,
          ok: msg.ok,
          partial: msg.partial,
          aborted: msg.aborted,
          doneSteps: msg.doneSteps,
          failedSteps: msg.failedSteps,
          stepsTotal: msg.stepsTotal,
          spentGold: msg.spentGold,
          unfinishedReason: msg.unfinishedReason,
          stepResults: msg.stepResults,
          detail: msg.detail,
          at: msg.at
        };
        if (prevIdx >= 0) targetRun.acks[prevIdx] = recAck;
        else targetRun.acks.unshift(recAck);
        if (targetRun.acks.length > 40) targetRun.acks.length = 40;
        if ((msg.action === 'ai-exec' || (msg.action === 'ai-exec-stop' && msg.aborted)) && msg.tabId) {
          if (!targetRun.charStates || typeof targetRun.charStates !== 'object') targetRun.charStates = {};
          const prevCs = targetRun.charStates[msg.tabId] || {};
          const mergedSteps = Array.isArray(msg.stepResults) && msg.stepResults.length
            ? mergeAiPreservedSteps(prevCs, msg.stepResults)
            : (Array.isArray(prevCs.stepResults) ? prevCs.stepResults : []);
          const presDone = Array.isArray(prevCs._preservedSteps) ? prevCs._preservedSteps.filter(r => r && (r.status === 'done' || r.status === 'skipped')).length : 0;
          const totalDone = Math.max(presDone + msg.doneSteps, mergedSteps.filter(r => r && (r.status === 'done' || r.status === 'skipped')).length);
          const totalFailed = Math.max(msg.failedSteps, mergedSteps.filter(r => r && r.status === 'failed').length);
          const totalSteps = Math.max(presDone + msg.stepsTotal, prevCs.stepTotal || 0, mergedSteps.length || 0);
          const nextStatus = msg.aborted ? 'aborted' : (msg.ok ? 'ok' : ((msg.partial || totalDone > 0) ? 'partial' : 'failed'));
          targetRun.charStates[msg.tabId] = {
            ...prevCs,
            tabId: msg.tabId,
            charName: stripRemoteCharTag(msg.charName || prevCs.charName || msg.tabId),
            status: nextStatus,
            detail: msg.detail,
            unfinishedReason: nextStatus === 'ok' ? '' : (msg.unfinishedReason || msg.detail || ''),
            stepIdx: totalSteps,
            stepTotal: totalSteps,
            doneSteps: totalDone,
            failedSteps: totalFailed,
            spentGold: Math.max(0, Math.round((Number(prevCs._priorSpentGold) || 0) + msg.spentGold)),
            stepResults: mergedSteps,
            startedAt: prevCs.startedAt || targetRun.executedAt || targetRun.at || msg.at,
            finishedAt: msg.at,
            at: msg.at
          };
          scheduleSaveAiRuns();
        }
      }
    }
    if ((msg.action === 'group-hunt' || msg.action === 'group-hunt-stop') && monitorMoveAll.active && monitorMoveAll.members.size > 0) {
      let hitM = null;
      if (msg.cmdId) {
        for (const m of monitorMoveAll.members.values()) {
          if (m && m.cmdId && m.cmdId === msg.cmdId) { hitM = m; break; }
        }
      }
      if (!hitM && msg.tabId) {
        for (const m of monitorMoveAll.members.values()) {
          if (m && m.tabId === msg.tabId) { hitM = m; break; }
        }
      }
      if (hitM) {
        if (msg.action === 'group-hunt-stop') {
          if (!hitM.everArrivedAt) {
            hitM.ackOk = false;
            hitM.ackDetail = msg.detail || '⏹ 已手動停止移動';
            hitM.ackAt = msg.at;
            hitM.stoppedManually = true;
          }
        } else {
          hitM.ackOk = !!msg.ok;
          hitM.ackDetail = msg.detail || '';
          hitM.ackAt = msg.at;
          hitM.stoppedManually = false;
          if (msg.ok && shouldMarkMoveAllArrivedFromAck(monitorMoveAll.autoMode, msg.detail)) {
            hitM.everArrivedAt = hitM.everArrivedAt || msg.at;
          }
        }
        monitorMoveAll.updatedAt = msg.at;
      }
    }
    if (msg.action === 'game-auto' || msg.action === 'edison-auto' || msg.action === 'town-recall' || msg.action === 'group-hunt' || msg.action === 'group-hunt-stop' || msg.action === 'group-find' || msg.action === 'group-find-stop' || msg.action === 'group-find-converge' || msg.action === 'native-auto-settings' || msg.action === 'squad-human-profile' || msg.action === 'auto-party-join' || msg.action === 'auto-party-leader' || msg.action === 'auto-party-stop' || msg.action === 'ai-exec' || msg.action === 'ai-exec-stop') {
      scheduleMonitorBroadcast(true, fromBridge);
    }
  };

  const dispatchMonitorControlLocal = (reqBody, localTargetsOverride = null) => {
    const now = Date.now();
    const action = String(reqBody?.action || '').trim();
    if (!MONITOR_VALID_ACTIONS.has(action)) return { ok: false, error: 'INVALID_ACTION' };
    const snap = buildMonitorSnapshot(now, { localOnly: true });
    const chars = snap.characters || [];
    const latestVer = snap.serverVersion || '';
    const staggerMs = Math.max(0, Math.min(5000, Math.round(Number(reqBody?.staggerMs) || 0)));
    const payload = (reqBody?.payload && typeof reqBody.payload === 'object') ? reqBody.payload : {};

    let targets;
    const rawTargets = localTargetsOverride !== null ? localTargetsOverride : reqBody?.targets;
    const isBulk = rawTargets === 'all' || rawTargets === 'outdated' || rawTargets === 'stale';
    if (rawTargets === 'all') {
      targets = chars;
    } else if (rawTargets === 'outdated') {
      targets = chars.filter(c => c.basicOnly || !c.controlCapable || (latestVer && c.ver !== latestVer));
    } else if (rawTargets === 'stale') {
      targets = chars.filter(c => c.stale);
    } else if (Array.isArray(rawTargets)) {
      const wanted = new Set(rawTargets.map(x => String(x || '').trim()).filter(Boolean));
      targets = chars.filter(c => wanted.has(c.tabId) || wanted.has(c.charKey));
    } else {
      return { ok: false, error: 'INVALID_TARGETS' };
    }

    const dispatched = [];
    const skippedPk = [];
    const needsOsFallback = [];
    const profileCfg = resolveHumanProfileCfg(reqBody);
    const humanStaggerOn = reqBody?.humanStagger !== false && profileCfg.id !== 'off';
    const preSlots = Array.isArray(reqBody?._staggerSlots) ? reqBody._staggerSlots.map(x => Math.max(0, Math.round(Number(x) || 0))) : null;

    // Partition eligible Tier-1 targets first so we can shuffle multi-target dispatches naturally
    const eligibleTargets = [];
    const skipPkExplicit = reqBody?.skipPk === true;
    const effectiveSkipPk = skipPkExplicit || (isBulk && reqBody?.skipPk !== false);
    const protectPk = (effectiveSkipPk && ['reload', 'hot-update', 'group-hunt'].includes(action))
      || (skipPkExplicit && action === 'squad-human-profile');
    for (const c of targets) {
      if (protectPk && c.pkEnabled) {
        skippedPk.push({ tabId: c.tabId, charKey: c.charKey, charName: c.charName, server: c.server });
        continue;
      }
      const allowStaleDeadRevive = action === 'revive-char' && !c.basicOnly && !!c.controlCapable && (c.dead || (c.hp != null && c.maxHp > 0 && c.hp <= 0));
      const canTier1 = (!c.basicOnly && !!c.controlCapable && !c.stale) || allowStaleDeadRevive;
      if (!canTier1) {
        needsOsFallback.push({
          tabId: c.tabId,
          charKey: c.charKey,
          charName: c.charName,
          server: c.server,
          tabTitle: c.tabTitle || '',
          reason: c.stale ? 'stale' : (c.basicOnly ? 'legacy-squad' : 'pre-164')
        });
        continue;
      }
      if (action === 'hot-update' && !c.hotUpdateCap && payload?.allowFallbackReload !== true) {
        needsOsFallback.push({
          tabId: c.tabId,
          charKey: c.charKey,
          charName: c.charName,
          server: c.server,
          tabTitle: c.tabTitle || '',
          reason: 'no-hot-cap'
        });
        continue;
      }
      eligibleTargets.push(c);
    }
    const isAiTownOrStop = action === 'ai-exec' && Array.isArray(payload?.steps) && payload.steps.some(s => s && ['town-recall', 'stop-all', 'npc-learn-skill', 'elf-attr', 'group-hunt'].includes(s.op));
    const isExplicitMoveOrTakeover = ['town-recall', 'group-hunt-stop', 'manual-takeover', 'follow-char', 'group-find', 'path-hunt-start', 'auto-party-join', 'group-hunt'].includes(action) && payload?.autoCoordinator !== true && payload?.spotRun !== true;
    if (eligibleTargets.length > 0 && (isExplicitMoveOrTakeover || isAiTownOrStop || (action === 'game-auto' && payload?.on === false) || (action === 'edison-auto' && payload?.on === false))) {
      suppressHitReturnForTargets(eligibleTargets, isAiTownOrStop ? 90000 : 25000, now);
    }

    const useHumanGameStagger = humanStaggerOn && eligibleTargets.length > 0 && isHumanizedAction(action);
    const useReloadStagger = (action === 'reload' || action === 'hot-update') && (humanStaggerOn || staggerMs > 0 || (preSlots && preSlots.length > 0)) && eligibleTargets.length > 0;
    if (useHumanGameStagger || (useReloadStagger && humanStaggerOn)) {
      for (let i = eligibleTargets.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        const tmp = eligibleTargets[i];
        eligibleTargets[i] = eligibleTargets[j];
        eligibleTargets[j] = tmp;
      }
      // First-actor anti-correlation: avoid repeating the same leading character on consecutive commands
      if (eligibleTargets.length >= 2 && monitorHumanLastLeadTabId && eligibleTargets[0].tabId === monitorHumanLastLeadTabId) {
        const swapIdx = 1 + Math.floor(Math.random() * (eligibleTargets.length - 1));
        const tmp = eligibleTargets[0];
        eligibleTargets[0] = eligibleTargets[swapIdx];
        eligibleTargets[swapIdx] = tmp;
      }
      if (eligibleTargets.length >= 1) monitorHumanLastLeadTabId = eligibleTargets[0].tabId;
    }

    const humanPolicy = sanitizeMonitorHumanPolicy(monitorHumanProfileState.policy);
    const localTimeline = (useHumanGameStagger || useReloadStagger)
      ? generateStaggerTimeline(eligibleTargets.length, action, staggerMs, profileCfg, humanStaggerOn)
      : Array(eligibleTargets.length).fill(0);
    const isEmerg = EMERG_STAGGER_ACTS.has(action);
    const isGroupFind = action === 'group-find';
    const sectorOffset = isGroupFind ? Math.max(0, Math.round(Number(reqBody?._sectorOffset) || 0)) : 0;
    const sectorTotal = isGroupFind ? Math.max(eligibleTargets.length, Math.round(Number(reqBody?._sectorTotal) || eligibleTargets.length)) : 1;
    const antiStackOffset = Math.max(0, Math.round(Number(reqBody?._antiStackOffset) || 0));
    const antiStackTotal = Math.max(eligibleTargets.length, Math.round(Number(reqBody?._antiStackTotal) || eligibleTargets.length));
    const antiStackSeed = Number.isFinite(Number(reqBody?._antiStackSeed)) ? Math.round(Number(reqBody._antiStackSeed)) : (now % 997);
    const canAntiStackGroupHunt = action === 'group-hunt'
      && humanStaggerOn
      && humanPolicy.antiStackCoords
      && (humanPolicy.antiStackRadius || 0) > 0
      && antiStackTotal >= 2
      && payload?.tightPack !== true
      && payload?.noAntiStack !== true
      && Number.isFinite(Number(payload?.x)) && Number(payload.x) > 0
      && Number.isFinite(Number(payload?.y)) && Number(payload.y) > 0;
    let localSectorIdx = 0;
    let localAntiStackIdx = 0;
    let slotIdx = 0;
    let lastAssignedMs = 0;
    let ipGuardsCount = 0;
    let tabPadsCount = 0;
    let antiStackCount = 0;
    const dynLocalCap = Math.min(92000, Math.max(profileCfg.capMs || 42000, Math.round(eligibleTargets.length * Math.max(profileCfg.hi || 1200, staggerMs || 1100) * 1.12)));
    const capMs = (action === 'login-control' || (!humanStaggerOn && preSlots && preSlots.length > 0))
      ? 60000
      : (isEmerg ? Math.min(10000, Math.max(4500, Math.round((profileCfg.capMs || 36000) * 0.28))) : Math.max(18000, dynLocalCap));
    const ipHardCeiling = isEmerg ? Math.max(capMs, 11500) : Math.max(capMs, Math.min(95000, capMs + 18000));
    const minSepFloor = isEmerg ? (profileCfg.emergLo || 180) : (staggerMs > 0 ? Math.max(profileCfg.lo || 380, Math.round(staggerMs * 0.72 * profileCfg.mult)) : (profileCfg.lo || 450));
    const sameIpGap = humanPolicy.strictSameIp
      ? (isEmerg ? Math.round((profileCfg.sameIpGapMs || 0) * 0.55) : (profileCfg.sameIpGapMs || 0))
      : 0;
    for (const c of eligibleTargets) {
      let delayMs = 0;
      if (preSlots && slotIdx < preSlots.length) {
        const persona = getMonitorTabPersona(c.tabId, now, c.charKey);
        const microJitter = humanStaggerOn ? Math.round((Math.random() - 0.5) * 90 * persona) : 0;
        delayMs = Math.max(0, Math.min(capMs, preSlots[slotIdx] + microJitter));
      } else if (preSlots && preSlots.length > 0) {
        const extraStep = sampleHumanStep(Math.max(220, profileCfg.lo || 450), Math.max(520, profileCfg.hi || 1200), profileCfg.pauseProb || 0.22);
        delayMs = Math.min(capMs, Math.max(lastAssignedMs, preSlots[preSlots.length - 1]) + extraStep);
      } else if (useHumanGameStagger || useReloadStagger) {
        const baseSlot = localTimeline[slotIdx] || 0;
        const persona = humanStaggerOn ? getMonitorTabPersona(c.tabId, now, c.charKey) : 1;
        const microJitter = (humanStaggerOn && slotIdx > 0) ? Math.round((persona - 1) * 140) : 0;
        delayMs = Math.max(slotIdx > 0 ? (lastAssignedMs + minSepFloor) : 0, Math.min(capMs, baseSlot + microJitter));
        delayMs = Math.min(capMs, delayMs);
      }
      // Inter-command cooldown awareness: never slam the same tab with two rapid console commands back-to-back
      if (humanStaggerOn && isHumanizedAction(action) && !isEmerg) {
        const prevBusy = monitorTabBusyUntil.get(c.tabId) || 0;
        if (prevBusy > now + delayMs - 420) {
          const pad = Math.round((420 + Math.random() * 560) * Math.max(0.7, profileCfg.mult || 1));
          delayMs = Math.min(ipHardCeiling, Math.max(delayMs, (prevBusy - now) + pad));
          tabPadsCount++;
        }
      }
      // Same-Exit-IP anti-collision guard: monotonically separate accounts sharing the same public IP (no backward wrap collisions)
      const ipKey = String(c.rawPublicIp || c.publicIp || '').trim().toLowerCase();
      if (humanStaggerOn && isHumanizedAction(action) && sameIpGap > 0 && ipKey) {
        const prevIpAt = monitorIpBusyUntil.get(ipKey) || 0;
        const targetAt = now + delayMs;
        if (prevIpAt > 0 && targetAt < prevIpAt + sameIpGap) {
          const bump = sameIpGap + Math.round(140 + Math.random() * 320);
          const wanted = Math.max(delayMs, (prevIpAt - now) + bump);
          delayMs = Math.min(ipHardCeiling, wanted);
          ipGuardsCount++;
        }
        monitorIpBusyUntil.set(ipKey, Math.max(prevIpAt, now + delayMs));
        if (monitorIpBusyUntil.size > 120) {
          for (const [ik, exp] of monitorIpBusyUntil) if (exp < now - 120000) monitorIpBusyUntil.delete(ik);
        }
      }
      if (isHumanizedAction(action)) {
        monitorTabBusyUntil.set(c.tabId, now + delayMs);
        if (monitorTabBusyUntil.size > 300) {
          for (const [tk, exp] of monitorTabBusyUntil) {
            if (exp < now - 120000) monitorTabBusyUntil.delete(tk);
          }
        }
      }
      lastAssignedMs = delayMs;
      slotIdx++;
      const assignedSector = isGroupFind ? (sectorOffset + (localSectorIdx++)) : 0;
      const fallbackToReload = (action === 'hot-update' && !c.hotUpdateCap && payload?.allowFallbackReload === true);
      const effAction = fallbackToReload ? 'reload' : action;
      let cmdPayload = isGroupFind
        ? { ...payload, sectorIndex: assignedSector, sectorTotal }
        : (fallbackToReload ? {} : payload);
      const isTightPackGroupHunt = action === 'group-hunt'
        && !fallbackToReload
        && payload?.tightPack === true
        && antiStackTotal >= 2
        && Number.isFinite(Number(payload?.x)) && Number(payload.x) > 0
        && Number.isFinite(Number(payload?.y)) && Number(payload.y) > 0;
      if (isTightPackGroupHunt) {
        cmdPayload = {
          ...cmdPayload,
          packSlot: antiStackOffset + (localAntiStackIdx++),
          packTotal: antiStackTotal,
          packSeed: antiStackSeed
        };
      } else if (canAntiStackGroupHunt && !fallbackToReload) {
        const scatter = computeAntiStackOffset(antiStackOffset + (localAntiStackIdx++), antiStackTotal, humanPolicy.antiStackRadius, antiStackSeed);
        if (scatter.dx !== 0 || scatter.dy !== 0) {
          cmdPayload = {
            ...cmdPayload,
            x: Math.max(1, Math.round(Number(payload.x)) + scatter.dx),
            y: Math.max(1, Math.round(Number(payload.y)) + scatter.dy),
            _humanScatter: scatter
          };
          antiStackCount++;
        }
      }
      const cmd = {
        type: 'monitor-cmd',
        id: 'mc_' + (++monitorCmdSeq) + '_' + now,
        action: effAction,
        delayMs,
        payload: cmdPayload,
        issuedAt: now
      };
      if (cmdPayload.spotStop || effAction === 'group-hunt') {
        const queue = monitorCmdQueues.get(c.tabId);
        if (queue) monitorCmdQueues.set(c.tabId, queue.filter(old =>
          !old.payload?.spotRun || (!cmdPayload.spotStop && !cmdPayload.spotRun && old.action === 'revive-char')));
        if (effAction === 'group-hunt' && !cmdPayload.spotRun) {
          // Keep the retry timer from racing a staggered manual command before
          // the first game report. Bind this short reservation to the tab.
          const trk = monitorCharSpotTrack.get(c.charKey);
          if (trk) trk.manualTrip = { tabId: c.tabId, cmdId: cmd.id, until: now + delayMs + 6000 };
        }
      }
      const candidate = findSquadWsByTabId(c.tabId);
      const wc = candidate?.monitorCharKey === c.charKey ? candidate : null;
      const dispRec = { tabId: c.tabId, charKey: c.charKey, charName: c.charName, via: wc ? 'ws' : 'http-queue', delayMs, cmdId: cmd.id };
      if (fallbackToReload) dispRec.fallbackFromHotUpdate = true;
      if (isGroupFind) { dispRec.sectorIndex = assignedSector; dispRec.sectorTotal = sectorTotal; }
      if (wc && wsSendText(wc.socket, cmd)) {
        dispatched.push(dispRec);
      } else {
        dispRec.via = 'http-queue';
        enqueueMonitorCmd(c.tabId, cmd);
        dispatched.push(dispRec);
      }
    }

    const delays = dispatched.map(d => Number(d.delayMs) || 0).sort((a, b) => a - b);
    const minDelayMs = delays.length ? delays[0] : 0;
    const maxDelayMs = delays.length ? delays[delays.length - 1] : 0;
    const spanMs = delays.length > 1 ? Math.max(0, maxDelayMs - minDelayMs) : maxDelayMs;
    if (humanStaggerOn && dispatched.length > 0 && isHumanizedAction(action)) {
      recordHumanDispatchAudit({
        at: now,
        action,
        profile: profileCfg.id,
        count: dispatched.length,
        spanMs,
        ipGuards: ipGuardsCount,
        tabPads: tabPadsCount,
        antiStack: antiStackCount
      });
    }
    return {
      ok: true,
      action,
      humanProfile: profileCfg.id,
      staggerSpanMs: spanMs,
      minDelayMs,
      maxDelayMs,
      ipGuardsCount,
      tabPadsCount,
      antiStackCount,
      totalMatched: targets.length,
      dispatchedCount: dispatched.length,
      skippedPkCount: skippedPk.length,
      fallbackCount: needsOsFallback.length,
      dispatched,
      skippedPk,
      needsOsFallback
    };
  };

  // A health probe, an open socket or a pong is not a character snapshot.
  const REMOTE_FRESH_MS = 12000;
  const REMOTE_HOLD_MS = 95000;
  const remoteTransport = (ns, now) => {
    if (!ns?.lastRxAt || now - ns.lastRxAt > REMOTE_FRESH_MS) return '';
    if (ns.snapshotSource === 'http') return 'http';
    return ns.connected && ns.lastWsSnapAt ? 'ws' : '';
  };
  const isRemoteNodeReachable = (ns, now = Date.now()) => !!remoteTransport(ns, now);
  const remoteCharacterView = (ns, now) => {
    const elapsed = ns.lastNonEmptyAt ? Math.max(0, now - ns.lastNonEmptyAt) : Infinity;
    if (!ns.characters.length || elapsed > REMOTE_HOLD_MS) return [];
    const live = !ns.emptySnapStreak && isRemoteNodeReachable(ns, now);
    return ns.characters.map(c => {
      // Use elapsed time on this hub, independent of the remote wall clock.
      const ageMs = Math.max(0, Number(c.ageMs) || 0) + elapsed;
      const row = { ...c, ageMs, updatedAt: now - ageMs };
      if (!live || ageMs > MONITOR_STALE_MS) {
        row.stale = true;
        row.online = false;
        if (!live) {
          row.controlCapable = false;
          row.reconnecting = true;
          row.stateSummary = ns.emptySnapStreak ? '等待角色重新回報' : '🔌 節點重連中…';
        }
      }
      return row;
    });
  };

  const isTransientNetError = (err) => {
    const msg = String(err?.message || '') + ' ' + String(err?.cause?.code || err?.code || '');
    return /ECONNRESET|EPIPE|ETIMEDOUT|UND_ERR_SOCKET|fetch failed|other side closed/i.test(msg);
  };

  const forwardMonitorControlToNode = async (nodeState, reqBody, remoteTargets) => {
    // Earlier nodes ignore skipPk for this action. Freeze the known tab
    // selection here as well. New nodes still recheck PK at dispatch time.
    const skipped = [];
    if (reqBody.action === 'squad-human-profile' && reqBody.skipPk === true) {
      const prefix = 'remote:' + nodeState.cfg.id + ':';
      const tag = '[☁' + nodeState.cfg.shortLabel + '] ';
      const wanted = Array.isArray(remoteTargets) ? new Set(remoteTargets) : null;
      const selected = [];
      for (const c of nodeState.characters || []) {
        if (!c.tabId?.startsWith(prefix)) continue;
        const tabId = c.tabId.slice(prefix.length);
        const charKey = c.charKey?.startsWith(prefix) ? c.charKey.slice(prefix.length) : tabId;
        if (!tabId || (wanted && !wanted.has(tabId) && !wanted.has(charKey))) continue;
        if (remoteTargets === 'stale' && !c.stale) continue;
        if (remoteTargets === 'outdated' && !c.basicOnly && c.controlCapable && (!nodeState.serverVersion || c.ver === nodeState.serverVersion)) continue;
        if (c.pkEnabled) {
          const charName = c.charName?.startsWith(tag) ? c.charName.slice(tag.length) : c.charName;
          skipped.push({ tabId, charKey, charName, server: c.server });
        } else selected.push(tabId);
      }
      if (!selected.length) {
        return { ok: true, dispatchedCount: 0, dispatched: [], totalMatched: skipped.length,
          skippedPkCount: skipped.length, skippedPk: skipped };
      }
      remoteTargets = selected;
    }
    const token = nodeState.cfg.token || keys.token;
    const baseUrl = String(nodeState.cfg.url || ('http://127.0.0.1:' + nodeState.cfg.localPort)).replace(/\/+$/, '');
    const payloadStr = JSON.stringify({ ...reqBody, targets: remoteTargets, _localOnly: true });
    // A delayed POST may already have run. Keep the entire RPC within one
    // budget, retrying only confirmed pre-connect failures.
    const deadline = Date.now() + 6000;
    for (let attempt = 0; attempt < 3; attempt++) {
      const remaining = deadline - Date.now();
      if (remaining <= 0) return { ok: false, error: 'REMOTE_CONNECT_FAILED' };
      const ctrl = new AbortController();
      const tmo = setTimeout(() => ctrl.abort(), remaining);
      const t0 = Date.now();
      try {
        const resp = await fetch(baseUrl + '/api/monitor/control', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'X-Edison-Token': token },
          body: payloadStr,
          signal: ctrl.signal
        });
        const j = await resp.json();
        const rtt = Math.max(1, Date.now() - t0);
        if (resp.ok) {
          if (rtt < 10000) {
            nodeState.rttMs = rtt;
            nodeState.rttAvgMs = nodeState.rttAvgMs > 0 ? Math.round(nodeState.rttAvgMs * 0.75 + rtt * 0.25) : rtt;
          }
        }
        if (!resp.ok || !j?.ok) return { ok: false, error: j?.error || ('HTTP_' + resp.status) };
        if (skipped.length) {
          j.totalMatched = (Number(j.totalMatched) || 0) + skipped.length;
          j.skippedPkCount = (Number(j.skippedPkCount) || 0) + skipped.length;
          j.skippedPk = [...(j.skippedPk || []), ...skipped];
        }
        return j;
      } catch (err) {
        const notSent = controlConnectFailed(err);
        if (attempt < 2 && notSent && deadline - Date.now() > 500) {
          await new Promise(r => setTimeout(r, attempt === 0 ? 150 : 350));
          continue;
        }
        const errCode = notSent ? 'REMOTE_CONNECT_FAILED' : 'REMOTE_RESULT_UNKNOWN';
        nodeState.lastError = ('控制轉發失敗: ' + errCode).slice(0, 140);
        return { ok: false, error: errCode };
      } finally {
        clearTimeout(tmo);
      }
    }
    return { ok: false, error: 'REMOTE_FETCH_ERR' };
  };

  const dispatchMonitorControl = async (reqBody) => {
    const action = String(reqBody?.action || '').trim();
    if (!MONITOR_VALID_ACTIONS.has(action)) return { ok: false, error: 'INVALID_ACTION' };
    const rawTargets = reqBody?.targets;
    const invalid = monitorScopeError(rawTargets, { required: true, filters: true });
    if (invalid) return invalid;
    const isBulk = rawTargets === 'all' || rawTargets === 'outdated' || rawTargets === 'stale';

    let effBody = reqBody;
    let missionId = '';
    if (action === 'group-find') {
      const srcPl = (reqBody?.payload && typeof reqBody.payload === 'object') ? reqBody.payload : {};
      missionId = String(srcPl.missionId || '').trim().slice(0, 64) || ('gf_' + Date.now() + '_' + (++monitorCmdSeq));
      effBody = { ...reqBody, payload: { ...srcPl, missionId } };
    }

    const finalizeDispatch = (resObj) => {
      if (!resObj || typeof resObj !== 'object') return resObj;
      if (action === 'group-find' && resObj.ok && missionId) {
        const nowM = Date.now();
        for (const [k, m] of monitorFindMissions) {
          if (!m || (nowM - (m.createdAt || 0)) > 900000) monitorFindMissions.delete(k);
        }
        const targetsSet = new Set();
        for (const d of (resObj.dispatched || [])) {
          if (d?.tabId) targetsSet.add(String(d.tabId));
        }
        if (targetsSet.size > 0) {
          monitorFindMissions.set(missionId, {
            missionId,
            targetQuery: String(effBody?.payload?.targetQuery || '').trim().slice(0, 64),
            targets: targetsSet,
            createdAt: nowM,
            lastConvergeAt: 0,
            lastSpotted: null
          });
          while (monitorFindMissions.size > 30) {
            const firstKey = monitorFindMissions.keys().next().value;
            if (firstKey) monitorFindMissions.delete(firstKey); else break;
          }
        }
        resObj.missionId = missionId;
      } else if (action === 'group-find-stop' && resObj.ok) {
        const stoppedIds = new Set((resObj.dispatched || []).map(d => String(d?.tabId || '')).filter(Boolean));
        if (stoppedIds.size) {
          for (const [k, m] of monitorFindMissions) {
            for (const tid of stoppedIds) m.targets.delete(tid);
            if (!m.targets.size) monitorFindMissions.delete(k);
          }
        }
      }
      return resObj;
    };

    // Bridge snapshots contain only that host's characters. Limit forwarded
    // controls to the same scope, even when two hosts monitor each other.
    if (reqBody._localOnly === true) return finalizeDispatch(dispatchMonitorControlLocal(effBody, rawTargets));

    let localRes;
    let hasLocalTargets = isBulk;
    const remoteCalls = [];
    const remoteErrors = [];
    const profileCfg = resolveHumanProfileCfg(reqBody);
    const humanStaggerOn = reqBody?.humanStagger !== false && profileCfg.id !== 'off';
    const reqStaggerMs = Math.max(0, Math.min(5000, Math.round(Number(reqBody?.staggerMs) || 0)));
    const needGlobalStagger = !Array.isArray(reqBody?._staggerSlots) && humanStaggerOn && isHumanizedAction(action);

    if (isBulk) {
      let localBody = effBody;
      const remoteSectors = new Map();
      const remoteAntiStack = new Map();
      const localChars = (buildMonitorSnapshot(Date.now(), { localOnly: true }).characters || []);
      const localEligible = localChars.filter(c => !c.basicOnly && !!c.controlCapable && !c.stale);
      const localEst = localEligible.length;
      const nodeEsts = [];
      const nowCtrl = Date.now();
      for (const ns of remoteNodeStates.values()) {
        if (!isRemoteNodeReachable(ns, nowCtrl)) continue;
        const el = remoteCharacterView(ns, nowCtrl).filter(c => !c.basicOnly && !!c.controlCapable && !c.stale);
        nodeEsts.push({ ns, cnt: el.length, ips: el.map(c => String(c.rawPublicIp || c.publicIp || '').trim().toLowerCase() || ('host:' + ns.cfg.id)) });
      }
      const totalEst = localEst + nodeEsts.reduce((acc, x) => acc + x.cnt, 0);
      if (action === 'group-find' && !(Number(reqBody?._sectorTotal) > 0)) {
        const totalSectors = Math.max(1, totalEst);
        localBody = { ...localBody, _sectorOffset: 0, _sectorTotal: totalSectors };
        let off = localEst;
        for (const item of nodeEsts) {
          remoteSectors.set(item.ns.cfg.id, { _sectorOffset: off, _sectorTotal: totalSectors });
          off += item.cnt;
        }
      }
      if (action === 'group-hunt' && totalEst >= 2 && !(Number(reqBody?._antiStackTotal) > 0)) {
        const asSeed = nowCtrl % 997;
        localBody = { ...localBody, _antiStackOffset: 0, _antiStackTotal: totalEst, _antiStackSeed: asSeed };
        let off = localEst;
        for (const item of nodeEsts) {
          remoteAntiStack.set(item.ns.cfg.id, { _antiStackOffset: off, _antiStackTotal: totalEst, _antiStackSeed: asSeed });
          off += item.cnt;
        }
      }
      // Cross-host exit-IP-aware interleaved stagger slots when targets exist across multiple hosts
      const activeHostCounts = [];
      if (localEst > 0) activeHostCounts.push({ key: 'local', n: localEst, ips: localEligible.map(c => String(c.rawPublicIp || c.publicIp || '').trim().toLowerCase() || 'host:local') });
      for (const item of nodeEsts) if (item.cnt > 0) activeHostCounts.push({ key: item.ns.cfg.id, n: item.cnt, ips: item.ips });
      const crossSlots = (needGlobalStagger && activeHostCounts.length > 1)
        ? allocateCrossHostStaggerSlots(activeHostCounts, action, reqStaggerMs, profileCfg, humanStaggerOn)
        : new Map();
      if (crossSlots.has('local')) {
        localBody = { ...localBody, _staggerSlots: crossSlots.get('local'), _humanProfile: profileCfg.id };
      }
      localRes = dispatchMonitorControlLocal(localBody, rawTargets);
      for (const ns of remoteNodeStates.values()) {
        if (isRemoteNodeReachable(ns, nowCtrl)) {
          const sec = remoteSectors.get(ns.cfg.id);
          const asObj = remoteAntiStack.get(ns.cfg.id);
          const slots = crossSlots.get(ns.cfg.id);
          const rBody = { ...effBody, _humanProfile: profileCfg.id, ...(sec || {}), ...(asObj || {}), ...(slots ? { _staggerSlots: slots } : {}) };
          remoteCalls.push({ ns, promise: forwardMonitorControlToNode(ns, rBody, rawTargets) });
        } else remoteErrors.push({ nodeId: ns.cfg.id, label: ns.cfg.label, error: 'REMOTE_OFFLINE' });
      }
    } else if (Array.isArray(rawTargets)) {
      const localList = [];
      const byNode = new Map();
      for (const rawT of rawTargets) {
        const s = String(rawT || '').trim();
        if (!s) continue;
        const m = /^remote:([^:]+):(.+)$/.exec(s);
        if (m) {
          const nid = m[1], orig = m[2];
          if (!byNode.has(nid)) byNode.set(nid, []);
          byNode.get(nid).push(orig);
        } else {
          localList.push(s);
        }
      }
      hasLocalTargets = localList.length > 0;
      let localBody = effBody;
      const remoteSectors = new Map();
      const remoteAntiStack = new Map();
      const localSet = new Set(localList);
      const localChars = (buildMonitorSnapshot(Date.now(), { localOnly: true }).characters || []);
      const localEligible = localList.length
        ? localChars.filter(c => (localSet.has(c.tabId) || localSet.has(c.charKey)) && !c.basicOnly && !!c.controlCapable && !c.stale)
        : [];
      const localEst = localEligible.length;
      const nodeEsts = [];
      const nowCtrlSel = Date.now();
      for (const [nid, tList] of byNode) {
        const ns = remoteNodeStates.get(nid);
        if (!isRemoteNodeReachable(ns, nowCtrlSel)) continue;
        const pfx = 'remote:' + nid + ':';
        const want = new Set(tList.map(x => pfx + x));
        const el = remoteCharacterView(ns, nowCtrlSel).filter(c => (want.has(c.tabId) || want.has(c.charKey)) && !c.basicOnly && !!c.controlCapable && !c.stale);
        const cnt = el.length || tList.length;
        const ips = el.length
          ? el.map(c => String(c.rawPublicIp || c.publicIp || '').trim().toLowerCase() || ('host:' + nid))
          : Array(cnt).fill('host:' + nid);
        nodeEsts.push({ nid, cnt, ips });
      }
      const totalEst = localEst + nodeEsts.reduce((acc, x) => acc + x.cnt, 0);
      if (action === 'group-find' && !(Number(reqBody?._sectorTotal) > 0)) {
        const totalSectors = Math.max(1, totalEst);
        localBody = { ...localBody, _sectorOffset: 0, _sectorTotal: totalSectors };
        let off = localEst;
        for (const item of nodeEsts) {
          remoteSectors.set(item.nid, { _sectorOffset: off, _sectorTotal: totalSectors });
          off += item.cnt;
        }
      }
      if (action === 'group-hunt' && totalEst >= 2 && !(Number(reqBody?._antiStackTotal) > 0)) {
        const asSeed = nowCtrlSel % 997;
        localBody = { ...localBody, _antiStackOffset: 0, _antiStackTotal: totalEst, _antiStackSeed: asSeed };
        let off = localEst;
        for (const item of nodeEsts) {
          remoteAntiStack.set(item.nid, { _antiStackOffset: off, _antiStackTotal: totalEst, _antiStackSeed: asSeed });
          off += item.cnt;
        }
      }
      const activeHostCounts = [];
      if (localEst > 0) activeHostCounts.push({ key: 'local', n: localEst, ips: localEligible.map(c => String(c.rawPublicIp || c.publicIp || '').trim().toLowerCase() || 'host:local') });
      for (const item of nodeEsts) if (item.cnt > 0) activeHostCounts.push({ key: item.nid, n: item.cnt, ips: item.ips });
      const crossSlots = (needGlobalStagger && activeHostCounts.length > 1)
        ? allocateCrossHostStaggerSlots(activeHostCounts, action, reqStaggerMs, profileCfg, humanStaggerOn)
        : new Map();
      if (crossSlots.has('local')) {
        localBody = { ...localBody, _staggerSlots: crossSlots.get('local'), _humanProfile: profileCfg.id };
      }
      localRes = localList.length
        ? dispatchMonitorControlLocal(localBody, localList)
        : { ok: true, action, humanProfile: profileCfg.id, staggerSpanMs: 0, minDelayMs: 0, maxDelayMs: 0, totalMatched: 0, dispatchedCount: 0, skippedPkCount: 0, fallbackCount: 0, dispatched: [], skippedPk: [], needsOsFallback: [] };
      for (const [nid, tList] of byNode) {
        const ns = remoteNodeStates.get(nid);
        if (isRemoteNodeReachable(ns, nowCtrlSel)) {
          const sec = remoteSectors.get(nid);
          const asObj = remoteAntiStack.get(nid);
          const slots = crossSlots.get(nid);
          const rBody = { ...effBody, _humanProfile: profileCfg.id, ...(sec || {}), ...(asObj || {}), ...(slots ? { _staggerSlots: slots } : {}) };
          remoteCalls.push({ ns, promise: forwardMonitorControlToNode(ns, rBody, tList) });
        } else {
          remoteErrors.push({ nodeId: nid, label: ns?.cfg?.label || nid, error: ns ? 'REMOTE_OFFLINE' : 'REMOTE_UNKNOWN' });
        }
      }
    } else {
      return { ok: false, error: 'INVALID_TARGETS' };
    }

    if (!remoteCalls.length) {
      if (!hasLocalTargets && remoteErrors.length) {
        return { ...localRes, ok: false, error: remoteErrors[0].error || 'REMOTE_OFFLINE', remoteErrors };
      }
      return finalizeDispatch(remoteErrors.length ? { ...localRes, remoteErrors } : localRes);
    }
    const results = await Promise.all(remoteCalls.map(x => x.promise));
    const merged = {
      ok: true,
      action,
      humanProfile: profileCfg.id,
      staggerSpanMs: 0,
      minDelayMs: 0,
      maxDelayMs: 0,
      totalMatched: localRes.totalMatched || 0,
      dispatchedCount: localRes.dispatchedCount || 0,
      skippedPkCount: localRes.skippedPkCount || 0,
      fallbackCount: localRes.fallbackCount || 0,
      dispatched: [...(localRes.dispatched || [])],
      skippedPk: [...(localRes.skippedPk || [])],
      needsOsFallback: [...(localRes.needsOsFallback || [])]
    };
    let remoteOkCount = 0;
    for (let i = 0; i < results.length; i++) {
      const rr = results[i];
      const ns = remoteCalls[i].ns;
      if (!rr || !rr.ok) {
        remoteErrors.push({ nodeId: ns.cfg.id, label: ns.cfg.label, error: rr?.error || 'REMOTE_FAILED' });
        continue;
      }
      remoteOkCount++;
      const pfx = 'remote:' + ns.cfg.id + ':';
      const tag = '[☁' + ns.cfg.shortLabel + '] ';
      merged.totalMatched += rr.totalMatched || 0;
      merged.dispatchedCount += rr.dispatchedCount || 0;
      merged.skippedPkCount += rr.skippedPkCount || 0;
      merged.fallbackCount += rr.fallbackCount || 0;
      for (const d of (rr.dispatched || [])) merged.dispatched.push({ ...d, tabId: pfx + d.tabId, charKey: pfx + d.charKey, charName: tag + (d.charName || '') });
      for (const s of (rr.skippedPk || [])) merged.skippedPk.push({ ...s, tabId: pfx + s.tabId, charKey: pfx + s.charKey, charName: tag + (s.charName || '') });
      for (const f of (rr.needsOsFallback || [])) merged.needsOsFallback.push({ ...f, tabId: pfx + f.tabId, charKey: pfx + f.charKey, charName: tag + (f.charName || '') });
    }
    const allDelays = merged.dispatched.map(d => Number(d.delayMs) || 0).sort((a, b) => a - b);
    if (allDelays.length) {
      merged.minDelayMs = allDelays[0];
      merged.maxDelayMs = allDelays[allDelays.length - 1];
      merged.staggerSpanMs = allDelays.length > 1 ? Math.max(0, merged.maxDelayMs - merged.minDelayMs) : merged.maxDelayMs;
    }
    if (remoteErrors.length) merged.remoteErrors = remoteErrors;
    if (!hasLocalTargets && remoteOkCount === 0 && remoteErrors.length) {
      merged.ok = false;
      merged.error = remoteErrors[0].error || 'REMOTE_FAILED';
    }
    return finalizeDispatch(merged);
  };

  const TREASURE_ALERTS_FILE = path.join(paths.dataDir, 'treasure-alerts.json');
  const TREASURE_DEFAULT_KEYWORDS = [
    // 指定核心特殊技能書
    '雙重破壞', '流星雨', '聖結界', '三重矢',
    // 法師頂級魔法書
    '究極光裂術', '絕對屏障', '靈魂昇華', '沉睡之霧', '藥水霜化', '魔法封印', '召喚術',
    // 騎士頂級技術書
    '反擊屏障', '衝擊之暈', '尖刺盔甲', '堅固防護',
    // 妖精頂級精靈水晶
    '大地屏障', '烈炎之魂', '暴風神射', '污濁之水', '魔法消除', '屬性之火', '精準射擊', '生命呼喚', '風之枷鎖', '封印禁地',
    // 黑暗妖精頂級水晶
    '破壞盔甲', '裝甲破壞', '暗影閃避', '暗影閃現',
    // 王族頂級技能書
    '精準目標', '勇猛意志', '閃亮盔甲', '呼喚盟友',
    // 三大控制戒・隱斗・頂級 BOSS 裝備與飾品
    '召喚控制戒指', '變形控制戒指', '傳送控制戒指', '隱身斗篷',
    '傑尼斯戒指', '傑尼斯女王', '幻象眼魔的心眼', '吸血鬼斗篷', '木乃伊王的王冠',
    '騎士范德之劍', '范德之劍', '巫妖斗篷', '巨蟻女皇的金翅膀', '巨蟻女皇的銀翅膀',
    '黑長者涼鞋', '黑長者長袍', '克特之劍', '死亡騎士的烈焰之劍', '反王盔甲', '反王盾牌',
    '巴風特魔杖', '巴列斯魔杖', '冰之女王魔杖', '惡魔盔甲', '惡魔斧頭',
    '力量手套', '力量項鍊', '敏捷項鍊', '智力項鍊', '滅魔戒指',
    '歐吉皮帶', '泰坦皮帶', '光明身體腰帶', '光明靈魂腰帶', '光明精神腰帶', '馬那斗篷', '瑪那斗篷',
    // 四軍王套裝
    '冥法軍王斗篷', '冥法軍王頭盔', '暗殺軍王手套', '魔獸軍王長靴', '法令軍王長袍',
    // 遺忘之島古老系列 & 底比斯神兵
    '古老的皮盔甲', '古老的鱗甲', '古老的金屬盔甲', '古老的長袍', '古老的劍', '古老的巨劍', '古老的弩槍', '底比斯歐西里斯',
    // 傲慢之塔傳送符・四龍材料・特殊寶物
    '封印的傲慢之塔', '支配傳送符', '地龍鱗', '水龍鱗', '火龍鱗', '風龍鱗',
    '安塔瑞斯', '法利昂', '林德拜爾', '巴拉卡斯', '回憶蠟燭'
  ];
  let monitorTreasureState = {
    keywords: [...TREASURE_DEFAULT_KEYWORDS],
    keywordsCustom: false,
    items: [],
    updatedAt: 0
  };
  const treasureSeenLootByChar = new Map();
  let saveTreasureTimer = null;

  const loadMonitorTreasureState = () => {
    try {
      if (!fs.existsSync(TREASURE_ALERTS_FILE)) return;
      const raw = JSON.parse(fs.readFileSync(TREASURE_ALERTS_FILE, 'utf8'));
      if (raw && typeof raw === 'object') {
        if (raw.keywordsCustom === true && Array.isArray(raw.keywords) && raw.keywords.length) {
          const cleanKw = [...new Set(raw.keywords.map(k => String(k || '').trim().slice(0, 32)).filter(Boolean))].slice(0, 150);
          if (cleanKw.length) {
            monitorTreasureState.keywords = cleanKw;
            monitorTreasureState.keywordsCustom = true;
          }
        }
        if (Array.isArray(raw.items)) {
          monitorTreasureState.items = raw.items.filter(x => x && typeof x === 'object' && x.itemName).slice(0, 40);
        }
        monitorTreasureState.updatedAt = Number(raw.updatedAt) || Date.now();
      }
    } catch (_) {}
  };
  loadMonitorTreasureState();

  const saveMonitorTreasureState = () => {
    if (saveTreasureTimer) return;
    saveTreasureTimer = setTimeout(() => {
      saveTreasureTimer = null;
      try {
        atomicWriteJson(TREASURE_ALERTS_FILE, monitorTreasureState);
      } catch (_) {}
    }, 300);
    if (typeof saveTreasureTimer.unref === 'function') saveTreasureTimer.unref();
  };

  const matchTreasureKeyword = (itemName, bless = 1) => {
    const clean = String(itemName || '').normalize('NFKC').trim().toLowerCase();
    if (!clean) return '';
    for (const kw of (monitorTreasureState.keywords || TREASURE_DEFAULT_KEYWORDS)) {
      const k = String(kw || '').normalize('NFKC').trim().toLowerCase();
      if (k && clean.includes(k)) return String(kw).trim();
    }
    if (/傲慢之塔.*傳送符/.test(clean)) return '傲慢之塔傳送符';
    const b = Number.isFinite(Number(bless)) ? (Number(bless) & 3) : 1;
    if ((b === 0 || clean.includes('祝福')) && /對武器施法|對盔甲施法|對飾品施法|武器強化|盔甲強化|飾品強化/.test(clean)) {
      return '祝武/祝防';
    }
    return '';
  };

  const buildTreasureAlertsView = () => {
    const items = Array.isArray(monitorTreasureState.items) ? monitorTreasureState.items : [];
    const unackedCount = items.filter(x => x && !x.acked).length;
    return {
      keywords: (monitorTreasureState.keywords || TREASURE_DEFAULT_KEYWORDS).slice(),
      unackedCount,
      totalCount: items.length,
      items: items.slice(0, 30),
      updatedAt: monitorTreasureState.updatedAt || 0
    };
  };

  // Persistent Player Attacker Blacklist (auto-recorded when attacked by hostile players)
  const monitorAttackerBlacklistFile = path.join(paths.dataDir, 'monitor-attacker-blacklist.json');
  const normAttackerKey = (srv, name) => String(srv || 's2').trim().toLowerCase() + ':' + String(name || '').normalize('NFKC').replace(/\s+/g, ' ').trim().toLowerCase();
  const sanitizeAttackerEntry = (raw, now = Date.now()) => {
    if (!raw || typeof raw !== 'object') return null;
    const name = String(raw.name || raw.attackerName || '').replace(/\s+/g, ' ').trim().slice(0, 48);
    if (!name || name === '敵對玩家') return null;
    const server = normSquadSrv(raw.server || '') || 's2';
    const clan = String(raw.clan || raw.attackerClan || '').replace(/\s+/g, ' ').trim().slice(0, 48);
    const id = String(raw.id || ('atk_' + server + '_' + Math.random().toString(36).slice(2, 8))).trim().slice(0, 64);
    const hitCount = Math.max(0, Math.round(Number(raw.hitCount) || 0));
    const totalDamage = Math.max(0, Math.round(Number(raw.totalDamage) || 0));
    const lastDamage = raw.lastDamage != null && Number.isFinite(Number(raw.lastDamage)) ? Math.max(0, Math.round(Number(raw.lastDamage))) : null;
    const lastSource = String(raw.lastSource || 'attack').trim().slice(0, 24);
    const isPet = !!raw.isPet;
    const lastVictim = String(raw.lastVictim || '').trim().slice(0, 48);
    const victims = Array.isArray(raw.victims)
      ? [...new Set(raw.victims.map(v => String(v || '').trim().slice(0, 48)).filter(Boolean))].slice(0, 24)
      : (lastVictim ? [lastVictim] : []);
    const lastMapId = raw.lastMapId != null && raw.lastMapId !== '' && Number.isFinite(Number(raw.lastMapId)) ? Math.round(Number(raw.lastMapId)) : null;
    const lastMapName = resolveKnownMapName(lastMapId, String(raw.lastMapName || '').trim()).slice(0, 48);
    const lastX = raw.lastX != null && Number.isFinite(Number(raw.lastX)) && Number(raw.lastX) > 0 ? Math.round(Number(raw.lastX)) : null;
    const lastY = raw.lastY != null && Number.isFinite(Number(raw.lastY)) && Number(raw.lastY) > 0 ? Math.round(Number(raw.lastY)) : null;
    const note = String(raw.note || '').trim().slice(0, 120);
    const manual = !!raw.manual;
    const firstAt = Math.max(0, Math.round(Number(raw.firstAt) || Number(raw.lastAt) || now));
    const lastAt = Math.max(firstAt, Math.round(Number(raw.lastAt) || now));
    return {
      id, name, clan, server, hitCount, totalDamage, lastDamage, lastSource, isPet,
      lastVictim, victims, lastMapId, lastMapName, lastX, lastY, note, manual, firstAt, lastAt
    };
  };
  const loadMonitorAttackerBlacklist = () => {
    try {
      if (!fs.existsSync(monitorAttackerBlacklistFile)) return { items: [], totalHits: 0, updatedAt: 0 };
      const raw = JSON.parse(fs.readFileSync(monitorAttackerBlacklistFile, 'utf8'));
      const seen = new Set();
      const items = [];
      for (const it of (Array.isArray(raw?.items) ? raw.items : [])) {
        const s = sanitizeAttackerEntry(it);
        if (!s) continue;
        const k = normAttackerKey(s.server, s.name);
        if (seen.has(k)) continue;
        seen.add(k);
        items.push(s);
        if (items.length >= 300) break;
      }
      items.sort((a, b) => (b.lastAt || 0) - (a.lastAt || 0));
      const totalHits = items.reduce((acc, x) => acc + (x.hitCount || 0), 0);
      return { items, totalHits, updatedAt: Number(raw?.updatedAt) || 0 };
    } catch (_) { return { items: [], totalHits: 0, updatedAt: 0 }; }
  };
  let monitorAttackerBlacklist = loadMonitorAttackerBlacklist();
  const saveMonitorAttackerBlacklist = () => {
    try {
      ensureDirs(paths);
      atomicWriteFile(monitorAttackerBlacklistFile, JSON.stringify({
        version: 1,
        updatedAt: monitorAttackerBlacklist.updatedAt || Date.now(),
        items: monitorAttackerBlacklist.items
      }, null, 2) + '\n');
      return true;
    } catch (_) { return false; }
  };
  const buildAttackerBlacklistView = () => {
    const items = Array.isArray(monitorAttackerBlacklist.items) ? monitorAttackerBlacklist.items : [];
    const totalHits = items.reduce((acc, x) => acc + (x.hitCount || 0), 0);
    return {
      totalCount: items.length,
      totalHits,
      updatedAt: monitorAttackerBlacklist.updatedAt || 0,
      items: items.slice(0, 300)
    };
  };
  const handleMonitorAttackerHit = (raw, remoteNode = null) => {
    if (!raw || typeof raw !== 'object') return { ok: false, error: 'INVALID_ATTACKER' };
    const now = Date.now();
    const attackerName = String(raw.attackerName || raw.name || '').replace(/\s+/g, ' ').trim().slice(0, 48);
    if (!attackerName || attackerName === '敵對玩家') return { ok: false, error: 'MISSING_ATTACKER_NAME' };
    const server = normSquadSrv(raw.server || '') || 's2';
    const clan = String(raw.attackerClan || raw.clan || '').replace(/\s+/g, ' ').trim().slice(0, 48);
    const victimName = String(raw.victimName || raw.lastVictim || '').trim().slice(0, 48);
    const mapId = raw.mapId != null && raw.mapId !== '' && Number.isFinite(Number(raw.mapId)) ? Math.round(Number(raw.mapId)) : null;
    const mapName = resolveKnownMapName(mapId, String(raw.mapName || '').trim()).slice(0, 48);
    const x = raw.x != null && Number.isFinite(Number(raw.x)) && Number(raw.x) > 0 ? Math.round(Number(raw.x)) : null;
    const y = raw.y != null && Number.isFinite(Number(raw.y)) && Number(raw.y) > 0 ? Math.round(Number(raw.y)) : null;
    const damage = raw.damage != null && Number.isFinite(Number(raw.damage)) ? Math.max(0, Math.round(Number(raw.damage))) : null;
    const source = String(raw.source || 'attack').trim().slice(0, 24);
    const isPet = !!raw.isPet;
    const hitAt = Number.isFinite(Number(raw.at)) && Number(raw.at) > 0 ? Math.round(Number(raw.at)) : now;

    const key = normAttackerKey(server, attackerName);
    let entry = monitorAttackerBlacklist.items.find(x => x && normAttackerKey(x.server, x.name) === key) || null;
    if (entry) {
      if (hitAt - (entry.lastAt || 0) >= 1500 || (victimName && victimName !== entry.lastVictim)) {
        entry.hitCount = (entry.hitCount || 0) + 1;
      }
      if (clan) entry.clan = clan;
      if (damage != null) {
        entry.lastDamage = damage;
        entry.totalDamage = (entry.totalDamage || 0) + damage;
      }
      entry.lastSource = source || entry.lastSource || 'attack';
      entry.isPet = isPet;
      if (victimName) {
        entry.lastVictim = victimName;
        if (!Array.isArray(entry.victims)) entry.victims = [];
        if (!entry.victims.includes(victimName)) {
          entry.victims.unshift(victimName);
          if (entry.victims.length > 24) entry.victims.length = 24;
        }
      }
      if (mapId != null) entry.lastMapId = mapId;
      if (mapName) entry.lastMapName = mapName;
      if (x != null && y != null) { entry.lastX = x; entry.lastY = y; }
      entry.lastAt = Math.max(entry.lastAt || 0, hitAt);
    } else {
      entry = sanitizeAttackerEntry({
        id: 'atk_' + server + '_' + hitAt.toString(36) + '_' + Math.random().toString(36).slice(2, 6),
        name: attackerName,
        clan,
        server,
        hitCount: 1,
        totalDamage: damage || 0,
        lastDamage: damage,
        lastSource: source,
        isPet,
        lastVictim: victimName,
        victims: victimName ? [victimName] : [],
        lastMapId: mapId,
        lastMapName: mapName,
        lastX: x,
        lastY: y,
        note: '',
        manual: false,
        firstAt: hitAt,
        lastAt: hitAt
      }, now);
      if (entry) monitorAttackerBlacklist.items.unshift(entry);
    }
    monitorAttackerBlacklist.items.sort((a, b) => (b.lastAt || 0) - (a.lastAt || 0));
    if (monitorAttackerBlacklist.items.length > 300) monitorAttackerBlacklist.items.length = 300;
    monitorAttackerBlacklist.updatedAt = now;
    saveMonitorAttackerBlacklist();

    if (entry) broadcastMonitorWsText({ type: 'attacker-hit', entry }, !!remoteNode);
    scheduleMonitorBroadcast(true, !!remoteNode);
    return { ok: true, entry, attackerBlacklist: buildAttackerBlacklistView() };
  };

  const handleMonitorTreasureDrop = (raw, remoteNode = null, opts = null) => {
    if (!raw || typeof raw !== 'object') return { ok: false, error: 'INVALID_TREASURE' };
    const now = Date.now();
    const itemName = String(raw.itemName || raw.name || '').trim().slice(0, 64);
    if (!itemName) return { ok: false, error: 'MISSING_ITEM_NAME' };
    const blessVal = Number.isFinite(Number(raw.bless)) ? (Number(raw.bless) & 3) : 1;
    const matchedKeyword = matchTreasureKeyword(itemName, blessVal) || (opts?.forceTest ? '測試寶物' : '');
    if (!matchedKeyword) return { ok: false, ignored: true, reason: 'NOT_MATCHED' };

    const rawTabId = String(raw.tabId || '').trim().slice(0, 96);
    const fullTabId = remoteNode && rawTabId && !rawTabId.startsWith('remote:')
      ? ('remote:' + remoteNode.cfg.id + ':' + rawTabId)
      : rawTabId;
    const rawCharKey = String(raw.charKey || '').trim().slice(0, 96);
    const fullCharKey = remoteNode && rawCharKey && !rawCharKey.startsWith('remote:')
      ? ('remote:' + remoteNode.cfg.id + ':' + rawCharKey)
      : (rawCharKey || fullTabId);
    const rawCharName = String(raw.charName || '').trim().slice(0, 64);
    const cleanCharName = stripRemoteCharTag(rawCharName) || fullTabId.slice(0, 12) || '未知角色';
    const hostLabel = remoteNode
      ? String(remoteNode.cfg.label || remoteNode.cfg.shortLabel || remoteNode.cfg.id)
      : String(raw.hostLabel || '本機').slice(0, 32);
    const displayCharName = remoteNode && rawCharName && !rawCharName.startsWith('[☁')
      ? ('[☁' + remoteNode.cfg.shortLabel + '] ' + cleanCharName)
      : (rawCharName || cleanCharName);

    const dropAt = Number.isFinite(Number(raw.at)) && Number(raw.at) > 0 ? Math.round(Number(raw.at)) : now;
    const isDup = monitorTreasureState.items.some(prev =>
      prev &&
      prev.itemName === itemName &&
      (prev.charKey === fullCharKey || prev.tabId === fullTabId || stripRemoteCharTag(prev.charName) === cleanCharName) &&
      Math.abs(dropAt - (prev.at || 0)) < 5000
    );
    if (isDup && !opts?.forceTest) {
      return { ok: true, duplicate: true, treasureAlerts: buildTreasureAlertsView() };
    }

    const mapId = (raw.mapId != null && Number.isFinite(Number(raw.mapId))) ? Math.round(Number(raw.mapId)) : null;
    const drop = {
      id: 'tr_' + now + '_' + (++monitorCmdSeq),
      itemName,
      matchedKeyword,
      count: Math.max(1, Math.round(Number(raw.count) || 1)),
      bless: Number.isFinite(Number(raw.bless)) ? (Number(raw.bless) & 3) : 1,
      en: Number.isFinite(Number(raw.en)) ? Math.round(Number(raw.en)) : 0,
      cat: String(raw.cat || '').trim().slice(0, 16),
      tabId: fullTabId,
      charKey: fullCharKey,
      charName: displayCharName,
      hostLabel,
      server: normSquadSrv(raw.server || '') || 's2',
      mapId,
      mapName: String(raw.mapName || (mapId != null ? ('圖' + mapId) : '')).trim().slice(0, 40),
      x: (raw.x != null && Number.isFinite(Number(raw.x))) ? Math.round(Number(raw.x)) : null,
      y: (raw.y != null && Number.isFinite(Number(raw.y))) ? Math.round(Number(raw.y)) : null,
      at: dropAt,
      acked: false
    };

    monitorTreasureState.items.unshift(drop);
    if (monitorTreasureState.items.length > 40) monitorTreasureState.items.length = 40;
    monitorTreasureState.updatedAt = now;
    saveMonitorTreasureState();

    broadcastMonitorWsText({ type: 'treasure-drop', drop }, !!remoteNode);
    scheduleMonitorBroadcast(true, !!remoteNode);
    return { ok: true, drop, treasureAlerts: buildTreasureAlertsView() };
  };

  const scanTreasureDropsFromChars = (characters, now = Date.now()) => {
    if (!Array.isArray(characters) || !characters.length) return;
    for (const c of characters) {
      if (!c) continue;
      const ck = String(c.charKey || c.tabId || '').trim();
      if (!ck) continue;
      const items = Array.isArray(c.autoLootItems) ? c.autoLootItems : [];
      let seen = treasureSeenLootByChar.get(ck);
      if (!seen) {
        seen = new Map();
        for (const it of items) {
          if (!it || !it.name) continue;
          const sig = String(it.name) + ':' + (Number(it.bless) & 3) + ':' + (Number(it.en) || 0);
          seen.set(sig, { count: Math.max(1, Number(it.count) || 1), at: Number(it.at) || 0 });
        }
        treasureSeenLootByChar.set(ck, seen);
        continue;
      }
      for (const it of items) {
        if (!it || !it.name) continue;
        const sig = String(it.name) + ':' + (Number(it.bless) & 3) + ':' + (Number(it.en) || 0);
        const cnt = Math.max(1, Math.round(Number(it.count) || 1));
        const itAt = Number(it.at) || 0;
        const prev = seen.get(sig);
        const deltaCnt = prev ? (cnt - prev.count) : cnt;
        const isFreshNew = !prev
          ? (itAt > 0 && (now - itAt) <= 90000)
          : (deltaCnt > 0 || (itAt > (prev.at + 2000) && (now - itAt) <= 90000));
        seen.set(sig, { count: cnt, at: itAt });
        if (isFreshNew && matchTreasureKeyword(it.name, it.bless)) {
          handleMonitorTreasureDrop({
            tabId: c.tabId,
            charKey: c.charKey || c.tabId,
            charName: c.charName,
            hostLabel: c.remoteNodeLabel || '本機',
            server: c.server || 's2',
            mapId: c.mapId,
            mapName: c.mapName || '',
            x: c.x,
            y: c.y,
            itemName: it.name,
            count: Math.max(1, deltaCnt > 0 ? deltaCnt : 1),
            bless: it.bless,
            en: it.en,
            cat: it.cat,
            at: itAt || now
          }, null);
        }
      }
    }
  };

  const handleMonitorFindSpotted = (raw, remoteNode = null) => {
    if (!raw || typeof raw !== 'object') return { ok: false, error: 'INVALID_SIGHTING' };
    const now = Date.now();
    const missionId = String(raw.missionId || '').trim().slice(0, 64);
    const rawFinderTabId = String(raw.finderTabId || raw.tabId || '').trim().slice(0, 96);
    const fullFinderTabId = remoteNode && rawFinderTabId && !rawFinderTabId.startsWith('remote:')
      ? ('remote:' + remoteNode.cfg.id + ':' + rawFinderTabId)
      : rawFinderTabId;
    const rawFinderName = String(raw.finderName || raw.charName || '').trim().slice(0, 64);
    const finderName = remoteNode && rawFinderName && !rawFinderName.startsWith('[☁')
      ? ('[☁' + remoteNode.cfg.shortLabel + '] ' + rawFinderName)
      : (rawFinderName || fullFinderTabId.slice(0, 12) || '未知隊員');
    const mapId = (raw.mapId != null && Number.isFinite(Number(raw.mapId))) ? Math.round(Number(raw.mapId)) : null;
    const x = (raw.x != null && Number.isFinite(Number(raw.x))) ? Math.round(Number(raw.x)) : null;
    const y = (raw.y != null && Number.isFinite(Number(raw.y))) ? Math.round(Number(raw.y)) : null;
    const targetId = Math.max(0, Math.round(Number(raw.targetId) || 0));
    const targetName = String(raw.targetName || raw.rawName || raw.targetQuery || '').trim().slice(0, 64);
    if (!targetId && !targetName) return { ok: false, error: 'MISSING_TARGET' };

    const sighting = {
      type: 'find-spotted',
      missionId,
      finderTabId: fullFinderTabId,
      finderName,
      server: normSquadSrv(raw.server || '') || 's2',
      targetQuery: String(raw.targetQuery || '').trim().slice(0, 64),
      targetId,
      targetName,
      rawName: String(raw.rawName || '').trim().slice(0, 64),
      clan: String(raw.clan || '').trim().slice(0, 48),
      hpPct: (raw.hpPct != null && Number.isFinite(Number(raw.hpPct))) ? Math.max(0, Math.min(100, Math.round(Number(raw.hpPct)))) : null,
      dist: (raw.dist != null && Number.isFinite(Number(raw.dist))) ? Math.max(0, Math.round(Number(raw.dist))) : null,
      sectorLabel: String(raw.sectorLabel || '').trim().slice(0, 32),
      mapId,
      x,
      y,
      dead: !!raw.dead,
      safe: !!raw.safe,
      onFound: String(raw.onFound || 'notify-approach').slice(0, 24),
      at: Number.isFinite(Number(raw.at)) && Number(raw.at) > 0 ? Math.round(Number(raw.at)) : now
    };

    const prevTop = monitorFindSightings[0];
    const isDup = prevTop &&
      prevTop.missionId === sighting.missionId &&
      prevTop.finderTabId === sighting.finderTabId &&
      prevTop.targetId === sighting.targetId &&
      prevTop.mapId === sighting.mapId &&
      Math.max(Math.abs((prevTop.x ?? 0) - (sighting.x ?? 0)), Math.abs((prevTop.y ?? 0) - (sighting.y ?? 0))) < 2 &&
      Math.abs(now - (prevTop.at || 0)) < 1200;

    if (!isDup) {
      monitorFindSightings.unshift(sighting);
      if (monitorFindSightings.length > 20) monitorFindSightings.length = 20;
      broadcastMonitorWsText(sighting, !!remoteNode);
    }

    let convergedCount = 0;
    if (missionId && mapId !== null && x !== null && y !== null) {
      const m = monitorFindMissions.get(missionId);
      if (m) {
        const prevSpot = m.lastSpotted;
        const movedDist = (prevSpot && prevSpot.mapId === mapId && prevSpot.x != null && prevSpot.y != null)
          ? Math.max(Math.abs(x - prevSpot.x), Math.abs(y - prevSpot.y))
          : 999;
        const mapChanged = !prevSpot || prevSpot.mapId !== mapId;
        const gapMs = now - (m.lastConvergeAt || 0);
        const shouldConverge = !m.lastConvergeAt || mapChanged || (movedDist >= 6 && gapMs >= 1600) || gapMs >= 3500;
        if (shouldConverge) {
          const others = [...m.targets].filter(tid => tid && tid !== fullFinderTabId);
          if (others.length) {
            m.lastConvergeAt = now;
            m.lastSpotted = sighting;
            convergedCount = others.length;
            Promise.resolve(dispatchMonitorControl({
              action: 'group-find-converge',
              targets: others,
              skipPk: false,
              staggerMs: 0,
              humanStagger: true,
              payload: {
                missionId,
                mapId,
                x,
                y,
                targetId,
                targetName,
                finderName
              }
            })).catch(() => {});
          }
        }
      }
    }
    if (!isDup) scheduleMonitorBroadcast(true, !!remoteNode);
    return { ok: true, dedup: !!isDup, sighting, convergedCount };
  };

  const pruneMonitorLedger = (led, now) => {
    const cut = now - MONITOR_WINDOW_MS;
    const cap = (arr) => {
      let drop = 0;
      while (drop < arr.length && arr[drop].t < cut) drop++;
      if (arr.length - drop > 900) drop = arr.length - 900;
      if (drop > 0) arr.splice(0, drop);
    };
    cap(led.goldLootLog);
    cap(led.goldNetLog);
    cap(led.expLog);
    cap(led.killLog);
  };

  const getMonitorLedger = (key) => {
    let led = monitorLedgers.get(key);
    if (!led) {
      led = {
        sessionStartedAt: 0,
        lastGoldLootSession: 0,
        lastExpGainSession: 0,
        lastKillsSession: 0,
        lastGold: null,
        goldLootLog: [],
        goldNetLog: [],
        expLog: [],
        killLog: [],
        updatedAt: 0
      };
      monitorLedgers.set(key, led);
    }
    return led;
  };

  const MOVE_ALL_TTL_MS = 1800000;
  let monitorMoveAll = {
    active: false,
    missionId: '',
    kind: '',
    destLabel: '',
    spotName: '',
    mapId: null,
    x: null,
    y: null,
    teleportId: 0,
    toiFloor: 0,
    targetTabId: '',
    targetCharKey: '',
    targetCharId: 0,
    targetCharName: '',
    targetServer: '',
    autoMode: 'none',
    inPlaceAuto: false,
    modeLabel: '僅移動集結',
    patrolRadius: 0,
    arriveRadius: 2,
    staggerMs: 1100,
    skipPk: true,
    autoRetry: true,
    autoRetryMax: 2,
    nativeAutoPatch: null,
    excludedUncheckedCount: 0,
    lastPushedMap: null,
    lastPushedX: null,
    lastPushedY: null,
    lastSyncAt: 0,
    startedAt: 0,
    updatedAt: 0,
    members: new Map()
  };

  const classifyMoveAllFailure = (rawReason, c, tpMeta) => {
    const txt = String(rawReason || '').trim();
    if (/金幣不足/.test(txt)) return { code: 'no-gold', category: '💰 金幣不足', reason: txt };
    if (/等級不足/.test(txt)) return { code: 'low-level', category: '📊 等級不足', reason: txt };
    if (/傳送符|卷軸|憑證|前置條件/.test(txt)) return { code: 'missing-item', category: '🎒 缺傳送符／憑證', reason: txt };
    if (/死亡/.test(txt)) return { code: 'dead', category: '💀 角色死亡', reason: txt };
    if (/PK/i.test(txt)) return { code: 'pk', category: '⚔ PK中斷', reason: txt };
    if (/異常狀態|麻痺|衝暈|冰凍|沉睡|束縛/.test(txt)) return { code: 'cc', category: '⚡ 異常狀態受控', reason: txt };
    if (/受阻|卡點|無法到達/.test(txt)) return { code: 'stuck', category: '🧱 尋路受阻卡點', reason: txt };
    if (/找不到.*傳送點/.test(txt)) return { code: 'no-warp', category: '🗺 無可用傳送點', reason: txt };
    if (/離開.*地圖|地圖變動|離開傲慢|離開沙漠/.test(txt)) return { code: 'wrong-map', category: '↩ 途中偏離地圖', reason: txt };
    if (/連線恢復逾時|尚未進入遊戲|斷線/.test(txt)) return { code: 'offline', category: '🔌 斷線／未進遊戲', reason: txt };
    if (/逾時/.test(txt)) {
      if (tpMeta && c) {
        if (tpMeta.lv > 0 && Number(c.level) > 0 && Number(c.level) < tpMeta.lv) {
          return { code: 'low-level', category: '📊 等級不足', reason: '等級不足無法傳送「' + tpMeta.name + '」（需 Lv.' + tpMeta.lv + '，目前 Lv.' + c.level + '）' };
        }
        if (tpMeta.cost > 0 && c.gold != null && Number(c.gold) < tpMeta.cost) {
          return { code: 'no-gold', category: '💰 金幣不足', reason: '金幣不足無法傳送「' + tpMeta.name + '」（需 ' + Number(tpMeta.cost).toLocaleString() + ' 金，目前 ' + Number(c.gold).toLocaleString() + ' 金）' };
        }
      }
      return { code: 'timeout', category: '⏱ 傳送／導航逾時', reason: txt };
    }
    if (/停止|中止|取消/.test(txt)) return { code: 'cancelled', category: '⏹ 移動已中止', reason: txt };
    return { code: 'failed', category: '⚠ 未能抵達', reason: txt || '前往目標失敗' };
  };

  const formatCharLocBrief = (c) => {
    if (!c) return '離線';
    if (!c.inWorld) return c.reconnecting ? '重連中' : '未進遊戲';
    const mLbl = c.mapName ? (c.mapName + '(圖' + c.mapId + ')') : (c.mapId != null ? ('圖' + c.mapId) : '未知地圖');
    const xy = (c.x != null && c.y != null) ? (' ' + c.x + ',' + c.y) : '';
    return mLbl + xy;
  };

  const buildMoveAllView = (allChars, now = Date.now()) => {
    if (!monitorMoveAll.active || !monitorMoveAll.members.size || (now - (monitorMoveAll.startedAt || 0)) > MOVE_ALL_TTL_MS) {
      if (monitorMoveAll.active && (now - (monitorMoveAll.startedAt || 0)) > MOVE_ALL_TTL_MS) {
        monitorMoveAll.active = false;
        monitorMoveAll.members.clear();
      }
      return {
        active: false,
        missionId: '',
        destLabel: '',
        autoMode: 'none',
        modeLabel: '',
        mapId: null,
        x: null,
        y: null,
        startedAt: 0,
        elapsedSec: 0,
        totalCount: 0,
        moverCount: 0,
        arrivedCount: 0,
        movingCount: 0,
        queuedCount: 0,
        unarrivedCount: 0,
        selfCount: 0,
        excludedUncheckedCount: 0,
        retryableCount: 0,
        autoRetryingCount: 0,
        allArrived: false,
        statusText: '',
        reasonSummary: '',
        members: []
      };
    }

    const list = Array.isArray(allChars) ? allChars : [];
    const anchor = monitorMoveAll.kind === 'char'
      ? (list.find(c => c && (c.tabId === monitorMoveAll.targetTabId || (monitorMoveAll.targetCharKey && c.charKey === monitorMoveAll.targetCharKey))) || null)
      : null;
    const effMapId = (anchor && anchor.online && anchor.inWorld && anchor.mapId != null) ? Math.round(Number(anchor.mapId)) : monitorMoveAll.mapId;
    const effX = (anchor && anchor.online && anchor.inWorld && anchor.x != null && Number(anchor.x) > 0) ? Math.round(Number(anchor.x)) : monitorMoveAll.x;
    const effY = (anchor && anchor.online && anchor.inWorld && anchor.y != null && Number(anchor.y) > 0) ? Math.round(Number(anchor.y)) : monitorMoveAll.y;
    const hasXY = Number.isFinite(effX) && Number.isFinite(effY) && effX > 0 && effY > 0;
    const baseArriveRad = Math.max(1, Number(monitorMoveAll.arriveRadius) || 2);

    let tpMeta = null;
    if (monitorMoveAll.teleportId > 0) {
      for (const cat of monitorHuntCatalogBySrv.values()) {
        if (!Array.isArray(cat)) continue;
        const hit = cat.find(t => t && Number(t.id) === monitorMoveAll.teleportId);
        if (hit) { tpMeta = hit; break; }
      }
    }

    let arrivedCount = 0;
    let movingCount = 0;
    let queuedCount = 0;
    let unarrivedCount = 0;
    let selfCount = 0;
    let retryableCount = 0;
    let autoRetryingCount = 0;
    const reasonBuckets = new Map();
    const memberRows = [];

    const bumpBucket = (cat) => {
      if (!cat) return;
      reasonBuckets.set(cat, (reasonBuckets.get(cat) || 0) + 1);
    };

    for (const m of monitorMoveAll.members.values()) {
      const c = list.find(x => x && (x.tabId === m.tabId || (m.charKey && x.charKey === m.charKey))) || null;
      const charName = stripRemoteCharTag(c?.charName || m.charName || m.tabId);
      const server = String(c?.server || m.server || 's2');
      const curLoc = formatCharLocBrief(c);
      const isPerMemberLeader = monitorMoveAll.kind === 'multi-leader' && (m.targetMapId != null || m.targetTabId || m.targetCharKey);
      let mEffMapId = effMapId;
      let mEffX = effX;
      let mEffY = effY;
      if (isPerMemberLeader) {
        if (m.everArrivedAt > 0 && m.arrivedMapId != null) {
          mEffMapId = m.arrivedMapId;
          mEffX = m.arrivedX ?? m.targetX ?? null;
          mEffY = m.arrivedY ?? m.targetY ?? null;
        } else {
          const mAnchor = list.find(x => x && ((m.targetTabId && x.tabId === m.targetTabId) || (m.targetCharKey && x.charKey === m.targetCharKey))) || null;
          mEffMapId = (mAnchor && mAnchor.online && mAnchor.inWorld && mAnchor.mapId != null)
            ? Math.round(Number(mAnchor.mapId))
            : (m.targetMapId != null ? Math.round(Number(m.targetMapId)) : effMapId);
          mEffX = (mAnchor && mAnchor.online && mAnchor.inWorld && mAnchor.x != null && Number(mAnchor.x) > 0)
            ? Math.round(Number(mAnchor.x))
            : (m.targetX != null && Number(m.targetX) > 0 ? Math.round(Number(m.targetX)) : null);
          mEffY = (mAnchor && mAnchor.online && mAnchor.inWorld && mAnchor.y != null && Number(mAnchor.y) > 0)
            ? Math.round(Number(mAnchor.y))
            : (m.targetY != null && Number(m.targetY) > 0 ? Math.round(Number(m.targetY)) : null);
        }
      } else if (monitorMoveAll.kind === 'char' && m.everArrivedAt > 0 && m.arrivedMapId != null) {
        mEffMapId = m.arrivedMapId;
        mEffX = m.arrivedX ?? effX;
        mEffY = m.arrivedY ?? effY;
      }
      const mHasXY = Number.isFinite(mEffX) && Number.isFinite(mEffY) && mEffX > 0 && mEffY > 0;
      let sameMap = !!(c && c.inWorld && c.mapId != null && mEffMapId != null && Number(c.mapId) === Number(mEffMapId));
      if (!sameMap && m.everArrivedAt > 0 && m.arrivedMapId != null && c && c.inWorld && c.mapId != null && Number(c.mapId) === Number(m.arrivedMapId)) {
        sameMap = true;
      }
      let dist = (sameMap && mHasXY && c.x != null && c.y != null)
        ? Math.max(Math.abs(Number(c.x) - mEffX), Math.abs(Number(c.y) - mEffY))
        : null;

      if (c && c.inWorld && c.mapId != null) {
        const posSig = c.mapId + ':' + (c.x ?? '') + ',' + (c.y ?? '');
        if (posSig !== m.lastPosSig || c.walking) {
          m.lastPosSig = posSig;
          m.lastMovedAt = now;
        }
      }

      if (m.initialState === 'self') {
        selfCount++;
        memberRows.push({
          tabId: c?.tabId || m.tabId,
          charKey: c?.charKey || m.charKey,
          charName,
          server,
          status: 'self',
          category: '📍 目標本人',
          reason: '目標角色本人（原地待命 · ' + curLoc + '）',
          curLoc,
          mapId: c?.mapId ?? null,
          x: c?.x ?? null,
          y: c?.y ?? null,
          dist: 0,
          retryable: false
        });
        continue;
      }

      if (m.initialCode === 'diff-server') {
        unarrivedCount++;
        bumpBucket('🌐 跨服略過');
        memberRows.push({
          tabId: c?.tabId || m.tabId,
          charKey: c?.charKey || m.charKey,
          charName,
          server,
          status: 'skipped',
          category: '🌐 跨服略過',
          reason: m.initialReason,
          curLoc,
          mapId: c?.mapId ?? null,
          x: c?.x ?? null,
          y: c?.y ?? null,
          dist,
          retryable: false
        });
        continue;
      }

      const clientCmdMatched = !!(m.cmdId && c && c.groupHuntCmdId === m.cmdId);
      const clientArrived = clientCmdMatched && c.groupHuntOutcome === 'arrived';
      const isOumDest = Number(mEffMapId) === 310 || Number(monitorMoveAll.teleportId) === 93310;
      const isCav450Dest = Number(monitorMoveAll.teleportId) === 93400;
      const inOumSafeNow = !!(c && Number(c.mapId) === 310 && Number(c.y) <= 32790 && Number(c.x) >= 32770 && Number(c.x) <= 32832);
      const cav450ReadyNow = !!(c && Number(c.mapId) === 400 && Number(c.x) >= 32840);
      const specialGeoOk = (!isOumDest || !inOumSafeNow) && (!isCav450Dest || cav450ReadyNow);
      const dispatchedDue = m.initialState !== 'dispatched' || now >= ((m.dispatchedAt || now) + (m.delayMs || 0)) || m.ackOk != null || clientCmdMatched;
      const autoModeReq = monitorMoveAll.autoMode || 'none';
      const autoReadyNow = autoModeReq === 'none'
        ? true
        : (autoModeReq === 'game' ? !!c?.gameAutoOn : !!c?.edisonAutoOn);
      const waitSinceDue = now - ((m.dispatchedAt || now) + (m.delayMs || 0));
      const geoPosOk = sameMap && specialGeoOk && dispatchedDue && (!c.groupHuntStage) && (!mHasXY || (dist != null && dist <= baseArriveRad + 2));
      const geoArrivedNow = geoPosOk && autoReadyNow;
      if (!m.everArrivedAt && m.initialState === 'dispatched' && (geoArrivedNow || (clientArrived && autoReadyNow))) {
        m.everArrivedAt = now;
        if (c && c.inWorld && c.mapId != null) {
          m.arrivedMapId = Math.round(Number(c.mapId));
          if (c.x != null && Number(c.x) > 0) m.arrivedX = Math.round(Number(c.x));
          if (c.y != null && Number(c.y) > 0) m.arrivedY = Math.round(Number(c.y));
          if (!sameMap) {
            sameMap = true;
            dist = (mHasXY && m.arrivedMapId === mEffMapId && c.x != null && c.y != null)
              ? Math.max(Math.abs(Number(c.x) - mEffX), Math.abs(Number(c.y) - mEffY))
              : null;
          }
        }
      }

      if (!m.everArrivedAt && m.initialState === 'dispatched' && geoPosOk && !autoReadyNow && autoModeReq !== 'none' && c && c.online && !c.stale && c.inWorld && !c.dead && !c.pkEnabled) {
        movingCount++;
        memberRows.push({
          tabId: c.tabId,
          charKey: c.charKey || m.charKey,
          charName,
          server,
          status: 'moving',
          category: '⏳ 已就位待開AUTO',
          reason: '已到達目標位置（' + curLoc + (dist != null ? (' · 距中心 ' + dist + ' 格') : '') + '），正在確認補開 ' + (autoModeReq === 'game' ? '遊戲內建 AUTO' : '修改器 AUTO') + '…',
          curLoc,
          mapId: c.mapId,
          x: c.x,
          y: c.y,
          dist,
          retryable: false
        });
        continue;
      }

      const holdTol = Math.max(baseArriveRad + 5, monitorMoveAll.autoMode !== 'none' ? Math.max(18, (monitorMoveAll.patrolRadius || 16) + 8) : (baseArriveRad + 6));
      const stillAtDest = !!(m.everArrivedAt > 0 && c && c.online && !c.stale && c.inWorld && !c.dead && sameMap && specialGeoOk && (!mHasXY || dist == null || dist <= holdTol || c.gameAutoOn || c.edisonAutoOn));

      if (stillAtDest) {
        arrivedCount++;
        const autoTag = c.gameAutoOn ? ' · 🤖內建AUTO中' : (c.edisonAutoOn ? ' · ⚙修改器AUTO中' : '');
        memberRows.push({
          tabId: c.tabId,
          charKey: c.charKey || m.charKey,
          charName,
          server,
          status: 'arrived',
          category: '✅ 已抵達',
          reason: '已就位（' + curLoc + (dist != null ? (' · 距中心 ' + dist + ' 格') : '') + autoTag + '）',
          curLoc,
          mapId: c.mapId,
          x: c.x,
          y: c.y,
          dist,
          retryable: false
        });
        continue;
      }

      // If previously arrived, explain why they are no longer at the destination!
      if (m.everArrivedAt > 0) {
        if (c && c.tripStage) {
          movingCount++;
          memberRows.push({
            tabId: c.tabId,
            charKey: c.charKey || m.charKey,
            charName,
            server,
            status: 'moving',
            category: '🏠 回城補給中',
            reason: '曾抵達目標，目前執行自動回城賣存補給中（' + c.tripStage + ' · ' + curLoc + '）',
            curLoc,
            mapId: c.mapId,
            x: c.x,
            y: c.y,
            dist,
            retryable: false
          });
          continue;
        }
        unarrivedCount++;
        retryableCount++;
        let dCat = '↩ 抵達後離開';
        const expectMapNote = (!sameMap && mEffMapId != null) ? ('（目標 圖' + mEffMapId + '）') : '';
        let dRsn = '曾抵達目標，後已離開至 ' + curLoc + (dist != null ? ('（距目標 ' + dist + ' 格）') : expectMapNote);
        if (!c || !c.online || c.stale) { dCat = '🔌 抵達後斷線'; dRsn = '曾抵達目標，目前分頁離線或心跳逾時'; }
        else if (c.dead) { dCat = '💀 抵達後陣亡'; dRsn = '曾抵達目標，後角色陣亡（目前在 ' + curLoc + '）'; }
        else if (c.pkEnabled) { dCat = '⚔ 抵達後PK'; dRsn = '曾抵達目標，目前 PK 交戰中' + (c.pkTargetName ? ('（' + c.pkTargetName + '）') : ''); }
        else if (c.autoStopReason && c.autoStopReason !== '尚無') { dRsn += ' · ' + c.autoStopReason; }
        bumpBucket(dCat);
        memberRows.push({
          tabId: c?.tabId || m.tabId,
          charKey: c?.charKey || m.charKey,
          charName,
          server,
          status: 'failed',
          category: dCat,
          reason: dRsn,
          curLoc,
          mapId: c?.mapId ?? null,
          x: c?.x ?? null,
          y: c?.y ?? null,
          dist,
          retryable: true
        });
        continue;
      }

      // Pre-dispatch skips/failures
      if (m.initialState !== 'dispatched') {
        // Wait: if they happened to walk/warp there manually anyway, check geoArrivedNow!
        if (geoArrivedNow && c && !c.dead && c.online && !c.stale) {
          m.everArrivedAt = now;
          if (c.inWorld && c.mapId != null) {
            m.arrivedMapId = Math.round(Number(c.mapId));
            if (c.x != null && Number(c.x) > 0) m.arrivedX = Math.round(Number(c.x));
            if (c.y != null && Number(c.y) > 0) m.arrivedY = Math.round(Number(c.y));
          }
          arrivedCount++;
          memberRows.push({
            tabId: c.tabId,
            charKey: c.charKey || m.charKey,
            charName,
            server,
            status: 'arrived',
            category: '✅ 已在目標',
            reason: '角色已位於目標範圍（' + curLoc + '）',
            curLoc,
            mapId: c.mapId,
            x: c.x,
            y: c.y,
            dist,
            retryable: false
          });
          continue;
        }
        unarrivedCount++;
        retryableCount++;
        let pCat = m.initialCategory || '⚠ 未派發';
        let pRsn = m.initialReason || '派發時條件不符';
        if (m.initialCode === 'pk-skipped' && c && !c.pkEnabled && !c.dead && c.inWorld && c.online) {
          pRsn = '派發時 PK 中被略過（目前已脫離 PK，可點「🔄 補派未到」立即出發）';
        } else if (m.initialCode === 'dead' && c && !c.dead && c.inWorld && c.online) {
          pRsn = '派發時角色死亡被略過（目前已復活在 ' + curLoc + '，可點「🔄 補派未到」出發）';
        } else if ((m.initialCode === 'not-in-world' || m.initialCode === 'offline') && c && c.online && !c.stale && c.inWorld && !c.dead) {
          pRsn = '派發時離線／未進圖（目前已上線在 ' + curLoc + '，可點「🔄 補派未到」出發）';
        }
        bumpBucket(pCat);
        memberRows.push({
          tabId: c?.tabId || m.tabId,
          charKey: c?.charKey || m.charKey,
          charName,
          server,
          status: m.initialState === 'skipped' ? 'skipped' : 'failed',
          code: m.initialCode || '',
          category: pCat,
          reason: pRsn,
          curLoc,
          mapId: c?.mapId ?? null,
          x: c?.x ?? null,
          y: c?.y ?? null,
          dist,
          retryable: true
        });
        continue;
      }

      // Dispatched member: check stagger queue first
      const dueAt = (m.dispatchedAt || now) + (m.delayMs || 0);
      if (now < dueAt && !(c && c.groupHuntStage) && m.ackOk == null) {
        queuedCount++;
        const leftSec = Math.max(0.1, (dueAt - now) / 1000).toFixed(1);
        memberRows.push({
          tabId: c?.tabId || m.tabId,
          charKey: c?.charKey || m.charKey,
          charName,
          server,
          status: 'queued',
          category: '⏳ 錯峰待發',
          reason: '擬人錯峰排隊等待出發（約 ' + leftSec + 's 後執行 · 目前在 ' + curLoc + '）',
          curLoc,
          mapId: c?.mapId ?? null,
          x: c?.x ?? null,
          y: c?.y ?? null,
          dist,
          retryable: false
        });
        continue;
      }

      // Explicit client failure ack or client failed telemetry (do not let stale ackOk=false mask a live re-dispatched stage)
      const liveReDispatchedStage = !!(c && c.groupHuntStage && (!m.cmdId || !c.groupHuntCmdId || c.groupHuntCmdId !== m.cmdId));
      const clientFailed = clientCmdMatched && (c.groupHuntOutcome === 'failed' || c.groupHuntOutcome === 'cancelled');
      if (!liveReDispatchedStage && (m.ackOk === false || clientFailed)) {
        unarrivedCount++;
        retryableCount++;
        const rawErr = (clientCmdMatched && (c.groupHuntReason || c.groupHuntStatus)) || m.ackDetail || (m.stoppedManually ? '已手動停止移動' : '前往目標失敗');
        const cls = classifyMoveAllFailure(rawErr, c, tpMeta);
        let extraHint = '';
        if (cls.code === 'no-gold' && c?.gold != null) extraHint = '（現有 ' + Number(c.gold).toLocaleString() + ' 金）';
        else if (c && c.inWorld) extraHint = ' [目前在 ' + curLoc + (dist != null ? (' · 距 ' + dist + ' 格') : '') + ']';
        if ((m.autoRetryCount || 0) > 0) extraHint += ' · 🔄自動補派 ' + m.autoRetryCount + '/' + (monitorMoveAll.autoRetryMax || 2);
        bumpBucket(cls.category);
        memberRows.push({
          tabId: c?.tabId || m.tabId,
          charKey: c?.charKey || m.charKey,
          charName,
          server,
          status: 'failed',
          code: cls.code || '',
          category: cls.category,
          reason: cls.reason + extraHint,
          curLoc,
          mapId: c?.mapId ?? null,
          x: c?.x ?? null,
          y: c?.y ?? null,
          dist,
          retryable: true
        });
        continue;
      }

      // Live fatal state changes
      if (!c || !c.online || c.stale) {
        unarrivedCount++;
        retryableCount++;
        const ageSec = c ? Math.round((c.ageMs || 0) / 1000) : 0;
        const cat = '🔌 分頁無回應';
        bumpBucket(cat);
        memberRows.push({
          tabId: c?.tabId || m.tabId,
          charKey: c?.charKey || m.charKey,
          charName,
          server,
          status: 'failed',
          code: 'offline',
          category: cat,
          reason: c ? ('分頁心跳逾時 ' + ageSec + 's（可能瀏覽器背景凍結或分頁已關閉）') : '角色分頁已離線關閉',
          curLoc,
          mapId: c?.mapId ?? null,
          x: c?.x ?? null,
          y: c?.y ?? null,
          dist,
          retryable: true
        });
        continue;
      }
      if (c.reconnecting || !c.inWorld) {
        unarrivedCount++;
        retryableCount++;
        const cat = '🔄 斷線／未進圖';
        bumpBucket(cat);
        memberRows.push({
          tabId: c.tabId,
          charKey: c.charKey || m.charKey,
          charName,
          server,
          status: 'failed',
          code: c.reconnecting ? 'reconnecting' : 'not-in-world',
          category: cat,
          reason: c.reconnecting ? '角色斷線重連中，移動暫停／中止' : '角色退回選角或登入畫面（未在遊戲世界內）',
          curLoc,
          mapId: c.mapId,
          x: c.x,
          y: c.y,
          dist,
          retryable: true
        });
        continue;
      }
      if (c.dead && c.groupHuntStage !== 'reviving') {
        unarrivedCount++;
        retryableCount++;
        const cat = '💀 角色死亡';
        bumpBucket(cat);
        memberRows.push({
          tabId: c.tabId,
          charKey: c.charKey || m.charKey,
          charName,
          server,
          status: 'failed',
          code: 'dead',
          category: cat,
          reason: monitorAutoReviveState.enabled
            ? ('前往途中角色死亡（位於 ' + curLoc + '，可點「💫 一鍵復活」或「🔄 補派未到」自動復活續跑）')
            : ('前往途中角色死亡（位於 ' + curLoc + '，請先復活後再補派）'),
          curLoc,
          mapId: c.mapId,
          x: c.x,
          y: c.y,
          dist,
          retryable: true
        });
        continue;
      }

      // Actively moving in groupHuntStage
      if (c.groupHuntStage) {
        movingCount++;
        const stMap = {
          reviving: '💫 自動復活中',
          warp: '🌀 傳送中',
          walk: '🚶 步行前往',
          settle: '📍 就位確認',
          'toi-warp': '🌀 傳傲慢起點',
          'toi-climb': '🧗 傲慢爬樓',
          'toi-settle': '📍 傲慢離階',
          'ant-warp': '🌀 傳沙漠入口',
          'ant-walk': '🐜 沙漠進洞',
          'ant-settle': '📍 蟻洞離門',
          'oum-warp': '🌀 傳歐姆起點',
          'oum-walk': '🏰 歐姆跨圖',
          'oum-settle': '📍 歐姆離門',
          'cav450-warp': '🌀 傳拉門正門',
          'cav450-walk': '🏔 拉門進洞',
          'cav450-settle': '📍 大洞穴離門',
          'las-warp': '🌀 傳拉洞起點',
          'las-walk': '🏰 拉斯塔巴德跨圖',
          'las-settle': '📍 拉斯塔巴德離門',
          'portal-walk': '🚪 跨圖傳點',
          'portal-settle': '📍 過門離點'
        };
        let mCat = stMap[c.groupHuntStage] || ('🧭 ' + c.groupHuntStage);
        const mv = classifyMoveAllMovingState(c, m, { dueAt, now, curLoc, dist, defaultCat: mCat });
        mCat = mv.category;
        let detail = mv.detail;
        if (mv.resetMovedAt) m.lastMovedAt = now;
        if (mv.stalled) retryableCount++;
        if (c.weightWarn === 'over' || (c.weightPct != null && c.weightPct >= 82)) {
          detail += ' · ⚠負重 ' + Math.round(Number(c.weightPct) || 82) + '%';
        }
        if ((m.autoRetryCount || 0) > 0) {
          autoRetryingCount++;
          detail += ' · 🔄自動補派 #' + m.autoRetryCount;
        }
        memberRows.push({
          tabId: c.tabId,
          charKey: c.charKey || m.charKey,
          charName,
          server,
          status: 'moving',
          category: mCat,
          reason: detail,
          curLoc,
          mapId: c.mapId,
          x: c.x,
          y: c.y,
          dist,
          retryable: mv.stalled
        });
        continue;
      }

      // Not arrived, not in groupHuntStage, past dueAt
      const waitAfterDueMs = now - dueAt;
      const ackGraceMs = String(c.tabId || '').startsWith('remote:') ? 9000 : 6500;
      if (waitAfterDueMs < ackGraceMs) {
        movingCount++;
        memberRows.push({
          tabId: c.tabId,
          charKey: c.charKey || m.charKey,
          charName,
          server,
          status: 'moving',
          category: (m.autoRetryCount || 0) > 0 ? ('🔄 自動補派 #' + m.autoRetryCount) : '📡 指令派發中',
          reason: (m.ackDetail || '已送出前往指令，等待角色啟動導航') + '（目前在 ' + curLoc + '）',
          curLoc,
          mapId: c.mapId,
          x: c.x,
          y: c.y,
          dist,
          retryable: false
        });
        continue;
      }

      // Stopped / interrupted / silently blocked after > 4.5s
      unarrivedCount++;
      retryableCount++;
      let bCat = '⚠ 移動未完成';
      let bRsn = '';
      if (c.pkEnabled) {
        bCat = '⚔ PK戰鬥中斷';
        bRsn = '前往途中進入 PK 戰鬥' + (c.pkTargetName ? ('（目標：' + c.pkTargetName + '）') : '') + ' · 目前在 ' + curLoc;
      } else if (c.tripStage) {
        bCat = '🏠 回城補給占用';
        bRsn = '角色正在執行自動回城賣物／存倉（' + c.tripStage + ' · ' + curLoc + '）';
      } else if (c.deathReturnStage) {
        bCat = '🏃 死亡回掛占用';
        bRsn = '角色正在執行死亡自動回掛（' + c.deathReturnStage + ' · ' + curLoc + '）';
      } else if (c.pathHuntStage && c.pathHuntStage !== 'armed') {
        bCat = '🗺 路徑掛機占用';
        bRsn = '角色正在執行路徑掛機（' + c.pathHuntStage + ' · ' + curLoc + '）';
      } else if (m.ackOk === null) {
        bCat = '📡 分頁未回執';
        bRsn = '分頁超過 ' + Math.round(waitAfterDueMs / 1000) + 's 未回執指令（可能背景分頁被瀏覽器節流或需 F5 升級 · 目前在 ' + curLoc + '）';
      } else if (tpMeta && tpMeta.lv > 0 && Number(c.level) > 0 && Number(c.level) < tpMeta.lv) {
        bCat = '📊 等級不足';
        bRsn = '等級不足無法傳送「' + tpMeta.name + '」（需 Lv.' + tpMeta.lv + '，目前 Lv.' + c.level + '）';
      } else if (tpMeta && tpMeta.cost > 0 && c.gold != null && Number(c.gold) < tpMeta.cost) {
        bCat = '💰 金幣不足';
        bRsn = '金幣不足無法傳送「' + tpMeta.name + '」（需 ' + Number(tpMeta.cost).toLocaleString() + ' 金，目前 ' + Number(c.gold).toLocaleString() + ' 金）';
      } else {
        bRsn = '導航已停止但尚未抵達目標（目前在 ' + curLoc + (dist != null ? ('，距目標 ' + dist + ' 格') : '') + (m.ackDetail ? (' · 最後回執：' + m.ackDetail) : '') + '）';
      }
      bumpBucket(bCat);
      memberRows.push({
        tabId: c.tabId,
        charKey: c.charKey || m.charKey,
        charName,
        server,
        status: 'failed',
        category: bCat,
        reason: bRsn,
        curLoc,
        mapId: c.mapId,
        x: c.x,
        y: c.y,
        dist,
        retryable: true
      });
    }

    const statusOrder = { failed: 0, skipped: 1, moving: 2, queued: 3, arrived: 4, self: 5 };
    memberRows.sort((a, b) => (statusOrder[a.status] ?? 9) - (statusOrder[b.status] ?? 9) || zhCollator.compare(a.charName, b.charName));

    const totalCount = memberRows.length;
    const moverCount = Math.max(0, totalCount - selfCount);
    const allArrived = moverCount > 0 && arrivedCount === moverCount;
    const elapsedSec = Math.max(0, Math.round((now - (monitorMoveAll.startedAt || now)) / 1000));
    const bucketParts = [];
    for (const [cat, cnt] of reasonBuckets.entries()) {
      bucketParts.push(cat + '×' + cnt);
    }
    const reasonSummary = bucketParts.join(' · ');
    const exclNote = monitorMoveAll.excludedUncheckedCount > 0 ? (' · 未勾選排除 ' + monitorMoveAll.excludedUncheckedCount + ' 隻') : '';

    let statusText = '';
    if (allArrived) {
      statusText = '🎉 全員已到齊 ' + arrivedCount + '/' + moverCount + ' 隻 → ' + monitorMoveAll.destLabel + '（' + monitorMoveAll.modeLabel + '）' + exclNote;
    } else if (movingCount > 0 || queuedCount > 0) {
      statusText = '🧭 集結中 → ' + monitorMoveAll.destLabel + '：✅已到 ' + arrivedCount + '/' + moverCount
        + (movingCount > 0 ? (' · 🏃移動中 ' + movingCount) : '')
        + (queuedCount > 0 ? (' · ⏳待發 ' + queuedCount) : '')
        + (unarrivedCount > 0 ? (' · ❌未到/受阻 ' + unarrivedCount + (reasonSummary ? (' (' + reasonSummary + ')') : '')) : '')
        + exclNote;
    } else {
      statusText = (unarrivedCount > 0 ? '⚠ ' : '📍 ') + monitorMoveAll.destLabel + '：✅已到 ' + arrivedCount + '/' + moverCount
        + (unarrivedCount > 0 ? (' · ❌未到 ' + unarrivedCount + ' 隻' + (reasonSummary ? ('（' + reasonSummary + '）') : '')) : '')
        + exclNote;
    }

    return {
      active: true,
      missionId: monitorMoveAll.missionId,
      kind: monitorMoveAll.kind,
      destLabel: monitorMoveAll.destLabel,
      autoMode: monitorMoveAll.autoMode,
      inPlaceAuto: !!monitorMoveAll.inPlaceAuto,
      modeLabel: monitorMoveAll.modeLabel,
      mapId: effMapId,
      x: effX,
      y: effY,
      startedAt: monitorMoveAll.startedAt,
      updatedAt: monitorMoveAll.updatedAt,
      elapsedSec,
      totalCount,
      moverCount,
      arrivedCount,
      movingCount,
      queuedCount,
      unarrivedCount,
      selfCount,
      excludedUncheckedCount: monitorMoveAll.excludedUncheckedCount || 0,
      retryableCount,
      autoRetryingCount,
      allArrived,
      statusText,
      reasonSummary,
      members: memberRows
    };
  };

  const syncMoveAllCharTarget = (now = Date.now()) => {
    if (!monitorMoveAll.active || (monitorMoveAll.kind !== 'char' && monitorMoveAll.kind !== 'multi-leader') || !monitorMoveAll.members.size) return;
    if ((now - (monitorMoveAll.lastSyncAt || 0)) < 750) return;
    const snap = buildMonitorSnapshot(now);
    const allChars = snap.characters || [];
    if (monitorMoveAll.kind === 'multi-leader') {
      const byLeaderSync = new Map();
      for (const m of monitorMoveAll.members.values()) {
        if (!m || m.initialState !== 'dispatched' || m.everArrivedAt > 0 || m.ackOk === false) continue;
        if (!m.targetTabId && !m.targetCharKey) continue;
        const c = allChars.find(x => x && (x.tabId === m.tabId || (m.charKey && x.charKey === m.charKey)));
        if (!c || !c.online || c.stale || !(c.groupHuntStage || now < (m.dispatchedAt + (m.delayMs || 0) + 1500))) continue;
        const mAnchor = allChars.find(x => x && ((m.targetTabId && x.tabId === m.targetTabId) || (m.targetCharKey && x.charKey === m.targetCharKey))) || null;
        if (!mAnchor || !mAnchor.online || !mAnchor.inWorld || mAnchor.stale || mAnchor.mapId == null) continue;
        const tMap = Math.round(Number(mAnchor.mapId));
        const tX = (mAnchor.x != null && Number(mAnchor.x) > 0) ? Math.round(Number(mAnchor.x)) : null;
        const tY = (mAnchor.y != null && Number(mAnchor.y) > 0) ? Math.round(Number(mAnchor.y)) : null;
        const mapChanged = tMap !== m.targetMapId;
        const distMoved = (tX != null && tY != null && m.targetX != null && m.targetY != null)
          ? Math.max(Math.abs(tX - m.targetX), Math.abs(tY - m.targetY))
          : 0;
        if (!mapChanged && distMoved < 2) continue;
        m.targetMapId = tMap;
        m.targetX = tX;
        m.targetY = tY;
        const lk = String(mAnchor.tabId || m.targetTabId || m.targetCharKey);
        let grp = byLeaderSync.get(lk);
        if (!grp) { grp = { anchor: mAnchor, tMap, tX, tY, tabs: [] }; byLeaderSync.set(lk, grp); }
        grp.tabs.push(c.tabId);
      }
      if (!byLeaderSync.size) return;
      monitorMoveAll.lastSyncAt = now;
      for (const grp of byLeaderSync.values()) {
        const anchorName = stripRemoteCharTag(grp.anchor.charName) || '';
        Promise.resolve(dispatchMonitorControl({
          action: 'group-hunt-sync',
          targets: grp.tabs,
          payload: {
            mapId: grp.tMap,
            x: grp.tX,
            y: grp.tY,
            spotName: '👑隊長 ' + anchorName,
            followLeaderId: Math.round(Number(grp.anchor.charId) || 0),
            followLeaderName: anchorName
          },
          skipPk: false,
          staggerMs: 0,
          humanStagger: false
        })).catch(() => {});
      }
      return;
    }
    const anchor = allChars.find(c => c && (c.tabId === monitorMoveAll.targetTabId || (monitorMoveAll.targetCharKey && c.charKey === monitorMoveAll.targetCharKey))) || null;
    if (!anchor || !anchor.online || !anchor.inWorld || anchor.stale || anchor.mapId == null) return;
    const tMap = Math.round(Number(anchor.mapId));
    const tX = (anchor.x != null && Number(anchor.x) > 0) ? Math.round(Number(anchor.x)) : null;
    const tY = (anchor.y != null && Number(anchor.y) > 0) ? Math.round(Number(anchor.y)) : null;
    const mapChanged = tMap !== monitorMoveAll.lastPushedMap;
    const distMoved = (tX != null && tY != null && monitorMoveAll.lastPushedX != null && monitorMoveAll.lastPushedY != null)
      ? Math.max(Math.abs(tX - monitorMoveAll.lastPushedX), Math.abs(tY - monitorMoveAll.lastPushedY))
      : 0;
    if (!mapChanged && distMoved < 3) return;

    const inFlightTabs = [];
    for (const m of monitorMoveAll.members.values()) {
      if (!m || m.initialState !== 'dispatched' || m.everArrivedAt > 0 || m.ackOk === false) continue;
      const c = allChars.find(x => x && (x.tabId === m.tabId || (m.charKey && x.charKey === m.charKey)));
      if (c && c.online && !c.stale && (c.groupHuntStage || now < (m.dispatchedAt + (m.delayMs || 0) + 1500))) {
        inFlightTabs.push(c.tabId);
      }
    }
    if (!inFlightTabs.length) return;
    monitorMoveAll.mapId = tMap;
    monitorMoveAll.x = tX;
    monitorMoveAll.y = tY;
    monitorMoveAll.lastPushedMap = tMap;
    monitorMoveAll.lastPushedX = tX;
    monitorMoveAll.lastPushedY = tY;
    monitorMoveAll.lastSyncAt = now;
    const anchorName = stripRemoteCharTag(anchor.charName) || monitorMoveAll.targetCharName;
    monitorMoveAll.destLabel = '👤' + anchorName + ' [圖' + tMap + (tX && tY ? (' ' + tX + ',' + tY) : '') + ']';
    Promise.resolve(dispatchMonitorControl({
      action: 'group-hunt-sync',
      targets: inFlightTabs,
      payload: {
        mapId: tMap,
        x: tX,
        y: tY,
        spotName: '📍 ' + anchorName + '身邊',
        followLeaderId: Math.round(Number(anchor.charId) || monitorMoveAll.targetCharId || 0),
        followLeaderName: anchorName
      },
      skipPk: false,
      staggerMs: 0,
      humanStagger: false
    })).catch(() => {});
  };

  let moveAllAutoRetryBusy = false;
  const MOVE_ALL_PERMANENT_CODES = new Set(['no-gold', 'low-level', 'missing-item', 'pk', 'pk-skipped', 'cancelled', 'diff-server', 'legacy-script', 'dead', 'no-warp', 'death-loop-stop']);
  const runMoveAllAutoRetryTick = async (now = Date.now()) => {
    if (moveAllAutoRetryBusy || !monitorMoveAll.active || monitorMoveAll.autoRetry === false || !monitorMoveAll.members.size) return;
    if ((now - (monitorMoveAll.startedAt || 0)) < 4500 || (now - (monitorMoveAll.startedAt || 0)) > MOVE_ALL_TTL_MS) return;
    moveAllAutoRetryBusy = true;
    try {
      const snap = buildMonitorSnapshot(now);
      const allChars = snap.characters || [];
      const view = buildMoveAllView(allChars, now);
      if (!view.active || view.allArrived) return;

      // Server-side Post-Arrival AUTO Kick Watchdog: if a char reached the spot but AUTO still isn't ON after 3.5s, directly kick AUTO ON!
      const reqAuto = monitorMoveAll.autoMode || 'none';
      if (reqAuto === 'game' || reqAuto === 'edison') {
        const needAutoTabs = [];
        for (const row of (view.members || [])) {
          if (!row || row.category !== '⏳ 已就位待開AUTO') continue;
          const mKey = String(row.charKey || row.tabId || '').trim();
          const m = monitorMoveAll.members.get(mKey) || [...monitorMoveAll.members.values()].find(x => x && (x.tabId === row.tabId || (row.charKey && x.charKey === row.charKey)));
          if (!m || m.stoppedManually) continue;
          if ((m.autoKickCount || 0) >= 4) continue;
          const waitBase = Math.max(m.lastAutoKickAt || 0, m.ackAt || 0, (m.dispatchedAt || 0) + (m.delayMs || 0));
          if ((now - waitBase) < 3500) continue;
          const c = allChars.find(x => x && (x.tabId === m.tabId || (m.charKey && x.charKey === m.charKey)));
          if (!c || !c.online || c.stale || !c.inWorld || c.dead || c.pkEnabled || c.zoneKind === 'safe' || c.manualTakeover || c.tripStage || c.deathReturnStage || c.followCharStage || c.groupFindStage || c.autoPartyStage || c.aiExecStage || c.marketRunActive || c.newbieAutoActive) continue;
          if (reqAuto === 'game' && c.gameAutoOn) continue;
          if (reqAuto === 'edison' && c.edisonAutoOn) continue;
          m.lastAutoKickAt = now;
          m.autoKickCount = (m.autoKickCount || 0) + 1;
          needAutoTabs.push(c.tabId);
        }
        if (needAutoTabs.length > 0) {
          await dispatchMonitorControl({
            action: reqAuto === 'game' ? 'game-auto' : 'edison-auto',
            targets: needAutoTabs,
            payload: reqAuto === 'edison'
              ? { on: true, closeGameAuto: true, inPlace: monitorMoveAll.inPlaceAuto !== false, autoCoordinator: true }
              : { on: true, autoCoordinator: true, ...(monitorMoveAll.inPlaceAuto ? { inPlace: true } : {}) },
            skipPk: true,
            staggerMs: 0,
            humanStagger: true
          }).catch(() => {});
          monitorMoveAll.updatedAt = now;
          scheduleMonitorBroadcast(true);
        }
      }

      if ((now - (monitorMoveAll.startedAt || 0)) < 9000 || !view.unarrivedCount) return;
      const maxAutoRetries = Math.max(0, Math.min(3, Number(monitorMoveAll.autoRetryMax) || 2));
      if (!maxAutoRetries) return;

      const retryList = [];
      for (const row of (view.members || [])) {
        if (!row || row.status !== 'failed' || !row.retryable) continue;
        if (MOVE_ALL_PERMANENT_CODES.has(String(row.code || ''))) continue;
        if (/金幣不足|等級不足|缺傳送符|PK|已中止|舊版|死亡|跨服/.test(String(row.category || '') + ' ' + String(row.reason || ''))) continue;
        const mKey = String(row.charKey || row.tabId || '').trim();
        const m = monitorMoveAll.members.get(mKey) || [...monitorMoveAll.members.values()].find(x => x && (x.tabId === row.tabId || (row.charKey && x.charKey === row.charKey)));
        if (!m || m.stoppedManually || m.everArrivedAt > 0) continue;
        if ((m.autoRetryCount || 0) >= maxAutoRetries) continue;
        const lastTry = Math.max(m.lastAutoRetryAt || 0, m.ackAt || 0, (m.dispatchedAt || 0) + (m.delayMs || 0));
        if ((now - lastTry) < 8000) continue;
        const c = allChars.find(x => x && (x.tabId === m.tabId || (m.charKey && x.charKey === m.charKey)));
        if (!c || !c.online || c.stale || !c.inWorld || c.reconnecting || c.dead) continue;
        if (c.hpPct != null && c.hpPct < 70) continue;
        const dwChk = monitorDeadWatch.get(mKey);
        if (dwChk && dwChk.blocked) {
          m.stoppedManually = true;
          m.ackDetail = '🛑 連死熔斷，停止自動補派';
          continue;
        }
        if (c.manualTakeover || c.groupHuntStage || c.tripStage || c.deathReturnStage || c.followCharStage || c.groupFindStage || c.autoPartyStage || c.aiExecStage || c.marketRunActive || c.newbieAutoActive || (c.pathHuntStage && c.pathHuntStage !== 'idle' && c.pathHuntStage !== 'armed')) continue;
        if (monitorMoveAll.skipPk !== false && c.pkEnabled) continue;
        retryList.push({ m, c });
      }
      if (!retryList.length) return;

      if (monitorMoveAll.kind === 'multi-leader') {
        const retryGroups = new Map();
        for (const item of retryList) {
          const { m } = item;
          const mAnchor = allChars.find(x => x && ((m.targetTabId && x.tabId === m.targetTabId) || (m.targetCharKey && x.charKey === m.targetCharKey))) || null;
          const gMap = (mAnchor && mAnchor.online && mAnchor.inWorld && mAnchor.mapId != null)
            ? Math.round(Number(mAnchor.mapId))
            : (m.targetMapId != null ? Math.round(Number(m.targetMapId)) : monitorMoveAll.mapId);
          const gX = (mAnchor && mAnchor.online && mAnchor.inWorld && mAnchor.x != null && Number(mAnchor.x) > 0)
            ? Math.round(Number(mAnchor.x))
            : (m.targetX != null && Number(m.targetX) > 0 ? Math.round(Number(m.targetX)) : monitorMoveAll.x);
          const gY = (mAnchor && mAnchor.online && mAnchor.inWorld && mAnchor.y != null && Number(mAnchor.y) > 0)
            ? Math.round(Number(mAnchor.y))
            : (m.targetY != null && Number(m.targetY) > 0 ? Math.round(Number(m.targetY)) : monitorMoveAll.y);
          if (gMap == null) continue;
          const gk = String(mAnchor?.tabId || m.targetTabId || m.targetCharKey || gMap);
          let grp = retryGroups.get(gk);
          if (!grp) {
            grp = {
              mapId: gMap, x: gX, y: gY,
              leaderId: Math.round(Number(mAnchor?.charId || m.targetCharId) || 0),
              leaderName: stripRemoteCharTag(mAnchor?.charName || m.targetCharName || ''),
              items: []
            };
            retryGroups.set(gk, grp);
          }
          grp.items.push(item);
        }
        let updated = false;
        for (const grp of retryGroups.values()) {
          const payload = {
            mapId: grp.mapId,
            x: grp.x,
            y: grp.y,
            teleportId: 0,
            toiFloor: (grp.mapId >= 101 && grp.mapId <= 200) ? (grp.mapId - 100) : 0,
            spotName: grp.leaderName ? ('👑隊長 ' + grp.leaderName) : (monitorMoveAll.spotName || monitorMoveAll.destLabel),
            autoMode: monitorMoveAll.autoMode || 'none',
            inPlaceAuto: !!monitorMoveAll.inPlaceAuto,
            patrolRadius: monitorMoveAll.patrolRadius || 0,
            arriveRadius: monitorMoveAll.arriveRadius || 2,
            autoRevive: !!monitorAutoReviveState.enabled,
            reviveDelaySec: monitorAutoReviveState.delaySec,
            reviveMaxRetries: monitorAutoReviveState.maxRetries,
            tightPack: true,
            ...(grp.leaderId ? { followLeaderId: grp.leaderId } : {}),
            ...(grp.leaderName ? { followLeaderName: grp.leaderName } : {}),
            ...(monitorMoveAll.nativeAutoPatch ? { nativeAutoPatch: monitorMoveAll.nativeAutoPatch } : {})
          };
          const r = await dispatchMonitorControl({
            action: 'group-hunt',
            targets: grp.items.map(x => x.c.tabId),
            payload,
            skipPk: monitorMoveAll.skipPk !== false,
            staggerMs: Math.min(850, monitorMoveAll.staggerMs || 850)
          });
          const dispByTab = new Map((r?.dispatched || []).map(d => [d.tabId, d]));
          for (const { m, c } of grp.items) {
            const d = dispByTab.get(c.tabId);
            if (!d) continue;
            m.tabId = c.tabId;
            m.cmdId = String(d.cmdId || '');
            m.delayMs = Math.max(0, Number(d.delayMs) || 0);
            m.dispatchedAt = now;
            m.initialState = 'dispatched';
            m.initialCode = 'ok';
            m.ackOk = null;
            m.autoRetryCount = (m.autoRetryCount || 0) + 1;
            m.lastAutoRetryAt = now;
            m.ackDetail = '🔄 自動補派第 ' + m.autoRetryCount + '/' + maxAutoRetries + ' 次';
            m.stoppedManually = false;
            m.targetMapId = grp.mapId;
            m.targetX = grp.x;
            m.targetY = grp.y;
            m.lastMovedAt = now;
            updated = true;
          }
        }
        if (updated) {
          monitorMoveAll.updatedAt = now;
          scheduleMonitorBroadcast(true);
        }
        return;
      }

      const anchor = monitorMoveAll.kind === 'char'
        ? (allChars.find(c => c && (c.tabId === monitorMoveAll.targetTabId || (monitorMoveAll.targetCharKey && c.charKey === monitorMoveAll.targetCharKey))) || null)
        : null;
      const effMapId = (anchor && anchor.online && anchor.inWorld && anchor.mapId != null) ? Math.round(Number(anchor.mapId)) : monitorMoveAll.mapId;
      const effX = (anchor && anchor.online && anchor.inWorld && anchor.x != null && Number(anchor.x) > 0) ? Math.round(Number(anchor.x)) : monitorMoveAll.x;
      const effY = (anchor && anchor.online && anchor.inWorld && anchor.y != null && Number(anchor.y) > 0) ? Math.round(Number(anchor.y)) : monitorMoveAll.y;
      if (effMapId == null) return;

      const payload = {
        mapId: effMapId,
        x: effX,
        y: effY,
        teleportId: monitorMoveAll.teleportId || 0,
        toiFloor: monitorMoveAll.toiFloor || ((effMapId >= 101 && effMapId <= 200) ? (effMapId - 100) : 0),
        spotName: monitorMoveAll.spotName || monitorMoveAll.destLabel,
        autoMode: monitorMoveAll.autoMode || 'none',
        inPlaceAuto: !!monitorMoveAll.inPlaceAuto,
        patrolRadius: monitorMoveAll.patrolRadius || 0,
        arriveRadius: monitorMoveAll.arriveRadius || 2,
        tightPack: true,
        autoRevive: !!monitorAutoReviveState.enabled,
        reviveDelaySec: monitorAutoReviveState.delaySec,
        reviveMaxRetries: monitorAutoReviveState.maxRetries,
        ...(monitorMoveAll.targetCharId ? { followLeaderId: monitorMoveAll.targetCharId } : {}),
        ...(monitorMoveAll.targetCharName ? { followLeaderName: monitorMoveAll.targetCharName } : {}),
        ...(monitorMoveAll.nativeAutoPatch ? { nativeAutoPatch: monitorMoveAll.nativeAutoPatch } : {})
      };
      const r = await dispatchMonitorControl({
        action: 'group-hunt',
        targets: retryList.map(x => x.c.tabId),
        payload,
        skipPk: monitorMoveAll.skipPk !== false,
        staggerMs: Math.min(850, monitorMoveAll.staggerMs || 850)
      });
      const dispByTab = new Map((r?.dispatched || []).map(d => [d.tabId, d]));
      let updated = false;
      for (const { m, c } of retryList) {
        const d = dispByTab.get(c.tabId);
        if (!d) continue;
        m.tabId = c.tabId;
        m.cmdId = String(d.cmdId || '');
        m.delayMs = Math.max(0, Number(d.delayMs) || 0);
        m.dispatchedAt = now;
        m.initialState = 'dispatched';
        m.initialCode = 'ok';
        m.ackOk = null;
        m.autoRetryCount = (m.autoRetryCount || 0) + 1;
        m.lastAutoRetryAt = now;
        m.ackDetail = '🔄 自動補派第 ' + m.autoRetryCount + '/' + maxAutoRetries + ' 次';
        m.stoppedManually = false;
        m.lastMovedAt = now;
        updated = true;
      }
      if (updated) {
        monitorMoveAll.updatedAt = now;
        scheduleMonitorBroadcast(true);
      }
    } catch (_) {}
    finally { moveAllAutoRetryBusy = false; }
  };

  let monitorFollowChar = {
    active: false,
    targetTabId: '',
    targetCharKey: '',
    targetCharId: 0,
    targetCharName: '',
    targetServer: 's2',
    mode: 'strict',
    followDist: 2,
    crossMap: true,
    skipPk: true,
    followerTabs: [],
    followerMeta: new Map(),
    lastPushedMap: null,
    lastPushedX: null,
    lastPushedY: null,
    lastPushedWalking: null,
    lastPushedTransitAt: 0,
    lastSyncAt: 0,
    lastAnchorPingAt: 0,
    startedAt: 0,
    updatedAt: 0
  };
  let followCharSyncTimer = null;

  const buildFollowCharView = (allChars, now = Date.now()) => {
    const list = Array.isArray(allChars) ? allChars : [];
    const target = monitorFollowChar.active
      ? (list.find(c => c && (c.tabId === monitorFollowChar.targetTabId || (monitorFollowChar.targetCharKey && c.charKey === monitorFollowChar.targetCharKey))) || null)
      : null;
    const modeLbl = monitorFollowChar.mode === 'assist' ? '停駐內建AUTO' : (monitorFollowChar.mode === 'edison' ? '停駐修改器AUTO' : '專心緊跟');
    const tName = target ? stripRemoteCharTag(target.charName) : monitorFollowChar.targetCharName;
    const tOnline = !!(target && target.online && target.inWorld && !target.stale);
    const tMap = (target && target.mapId != null) ? Math.round(Number(target.mapId)) : null;
    const tX = (target && target.x != null && Number(target.x) > 0) ? Math.round(Number(target.x)) : null;
    const tY = (target && target.y != null && Number(target.y) > 0) ? Math.round(Number(target.y)) : null;
    const tMapStr = (target && target.mapId != null)
      ? ((target.mapName ? target.mapName : ('圖' + target.mapId)) + (tX && tY ? (' ' + tX + ',' + tY) : ''))
      : '未知位置';

    let activeFollowerCount = 0;
    let followingCount = 0;
    let assistCount = 0;
    let chasingCount = 0;
    let crossMapCount = 0;
    let pausedCount = 0;
    let droppedCount = 0;
    const members = [];

    if (monitorFollowChar.active) {
      const seenTabs = new Set();
      const crossStages = new Set(['warp', 'portal', 'toi-warp', 'toi-climb', 'ant-warp', 'ant-walk', 'oum-warp', 'oum-walk', 'cav450-warp', 'cav450-walk', 'las-warp', 'las-walk', 'wait-map']);
      const pausedStages = new Set(['paused-dead', 'paused-pk', 'paused-cc']);
      for (const tid of (monitorFollowChar.followerTabs || [])) {
        if (!tid || seenTabs.has(tid) || (target && tid === target.tabId)) continue;
        seenTabs.add(tid);
        const meta = monitorFollowChar.followerMeta?.get?.(tid) || null;
        const c = list.find(x => x && (x.tabId === tid || (meta?.charKey && x.charKey === meta.charKey))) || null;
        const charName = stripRemoteCharTag(c?.charName || meta?.charName || tid);
        const server = String(c?.server || meta?.server || monitorFollowChar.targetServer || 's2');
        const stg = String(c?.followCharStage || '');
        const sameMap = !!(c && c.inWorld && tMap != null && c.mapId != null && Number(c.mapId) === tMap);
        const dist = (sameMap && tX && tY && c.x != null && c.y != null)
          ? Math.max(Math.abs(Number(c.x) - tX), Math.abs(Number(c.y) - tY))
          : null;
        const curLoc = formatCharLocBrief(c);
        let state = 'following';
        let label = '🧲 緊跟中';
        let dropped = false;

        if (!c || !c.online || c.stale || !c.inWorld) {
          state = 'dropped';
          label = !c || !c.online || c.stale ? '🔌 分頁無回應' : '🔄 未進地圖';
          dropped = true;
          droppedCount++;
        } else if (!stg) {
          const grace = (now - (meta?.attachedAt || monitorFollowChar.startedAt || 0)) < 4500;
          if (grace) {
            state = 'chasing';
            label = '📡 啟動跟隨中';
            chasingCount++;
          } else {
            state = 'dropped';
            label = c.dead ? '💀 死亡掉隊' : (c.pkEnabled ? '⚔ PK中掉隊' : '⚠ 已脫離跟隨');
            dropped = true;
            droppedCount++;
          }
        } else {
          activeFollowerCount++;
          if (stg === 'assist-auto') {
            state = 'assist';
            label = monitorFollowChar.mode === 'edison' ? '⚙ 停駐修改器AUTO' : '🤖 停駐內建AUTO';
            assistCount++;
          } else if (pausedStages.has(stg)) {
            state = 'paused';
            label = stg === 'paused-dead' ? '💀 死亡暫停' : (stg === 'paused-cc' ? '⚡ 控場暫停' : '⚔ PK／保命暫停');
            pausedCount++;
          } else if (crossStages.has(stg) || (tMap != null && c.mapId != null && Number(c.mapId) !== tMap)) {
            state = 'crossmap';
            label = stg === 'toi-climb' ? '🧗 傲慢爬樓追隨' : (stg === 'ant-walk' ? '🐜 沙漠進洞追隨' : (stg === 'oum-walk' ? '🏰 歐姆跨圖追隨' : (stg === 'cav450-walk' ? '🏔 拉門進洞追隨' : '✈ 跨圖追隨中')));
            crossMapCount++;
          } else if (stg === 'chase') {
            state = 'chasing';
            label = '🏃 追近中' + (dist != null ? (' (' + dist + '格)') : '');
            chasingCount++;
          } else {
            state = 'following';
            label = '🧲 緊跟中' + (dist != null ? (' (' + dist + '格)') : '');
            followingCount++;
          }
        }
        members.push({
          tabId: c?.tabId || tid,
          charKey: c?.charKey || meta?.charKey || '',
          charName,
          server,
          state,
          stage: stg,
          label,
          status: String(c?.followCharStatus || '').slice(0, 96) || curLoc,
          curLoc,
          mapId: c?.mapId ?? null,
          dist,
          dropped,
          reattachCount: Number(meta?.reattachCount) || 0
        });
      }
      const fcOrder = { dropped: 0, paused: 1, crossmap: 2, chasing: 3, assist: 4, following: 5 };
      members.sort((a, b) => (fcOrder[a.state] ?? 9) - (fcOrder[b.state] ?? 9) || zhCollator.compare(a.charName, b.charName));
    }

    const parts = [];
    if (followingCount > 0) parts.push('🧲緊跟' + followingCount);
    if (assistCount > 0) parts.push('🤖AUTO' + assistCount);
    if (chasingCount > 0) parts.push('🏃追近' + chasingCount);
    if (crossMapCount > 0) parts.push('✈跨圖' + crossMapCount);
    if (pausedCount > 0) parts.push('⏸暫停' + pausedCount);
    if (droppedCount > 0) parts.push('⚠掉隊' + droppedCount);
    const statusText = !monitorFollowChar.active
      ? '⏸ 未啟用全體跟隨'
      : ('🧲 跟隨「' + tName + '」(' + modeLbl + ' · ' + monitorFollowChar.followDist + '格' + (monitorFollowChar.crossMap ? ' · 跨圖' : ' · 同圖') + ') · ' + (tOnline ? tMapStr : '⚠目標離線') + ' · 活躍 ' + activeFollowerCount + '/' + monitorFollowChar.followerTabs.length + (parts.length ? ('（' + parts.join(' · ') + '）') : ''));
    return {
      active: !!monitorFollowChar.active,
      targetTabId: monitorFollowChar.targetTabId,
      targetCharKey: monitorFollowChar.targetCharKey,
      targetCharId: monitorFollowChar.targetCharId,
      targetCharName: tName,
      targetServer: monitorFollowChar.targetServer,
      mode: monitorFollowChar.mode,
      followDist: monitorFollowChar.followDist,
      crossMap: !!monitorFollowChar.crossMap,
      followerCount: monitorFollowChar.followerTabs.length,
      activeFollowerCount,
      followingCount,
      assistCount,
      chasingCount,
      crossMapCount,
      pausedCount,
      droppedCount,
      targetOnline: tOnline,
      targetMapId: target?.mapId ?? null,
      targetMapName: target?.mapName || '',
      targetX: target?.x ?? null,
      targetY: target?.y ?? null,
      statusText,
      members,
      updatedAt: monitorFollowChar.updatedAt || now
    };
  };

  const syncFollowCharDirector = (now = Date.now(), forcePush = false) => {
    if (!monitorFollowChar.active || !monitorFollowChar.followerTabs.length) return;
    const snap = buildMonitorSnapshot(now);
    const allChars = snap.characters || [];
    const target = allChars.find(c => c && (c.tabId === monitorFollowChar.targetTabId || (monitorFollowChar.targetCharKey && c.charKey === monitorFollowChar.targetCharKey))) || null;
    if (!target || !target.online || !target.inWorld || target.stale) return;

    if (target.tabId && target.tabId !== monitorFollowChar.targetTabId) {
      monitorFollowChar.targetTabId = target.tabId;
      monitorFollowChar.lastAnchorPingAt = 0;
    }
    if (Number(target.charId) > 0 && !monitorFollowChar.targetCharId) monitorFollowChar.targetCharId = Math.round(Number(target.charId));
    monitorFollowChar.targetCharName = stripRemoteCharTag(target.charName) || monitorFollowChar.targetCharName;

    if (now - (monitorFollowChar.lastAnchorPingAt || 0) >= 12000) {
      monitorFollowChar.lastAnchorPingAt = now;
      Promise.resolve(dispatchMonitorControl({
        action: 'follow-anchor',
        targets: [target.tabId],
        payload: { active: true },
        skipPk: false,
        staggerMs: 0,
        humanStagger: false
      })).catch(() => {});
    }

    const tMap = (target.mapId != null && Number.isFinite(Number(target.mapId))) ? Math.round(Number(target.mapId)) : null;
    const tX = (target.x != null && Number(target.x) > 0) ? Math.round(Number(target.x)) : null;
    const tY = (target.y != null && Number(target.y) > 0) ? Math.round(Number(target.y)) : null;
    const lt = (target.lastTransit && typeof target.lastTransit === 'object' && (now - (Number(target.lastTransit.at) || 0)) < 60000) ? target.lastTransit : null;
    const ltAt = lt ? (Number(lt.at) || 0) : 0;

    // Auto-migrate refreshed follower tabIds by charKey + auto-reattach dropped followers
    const reattachTabs = [];
    for (let i = 0; i < monitorFollowChar.followerTabs.length; i++) {
      const tid = monitorFollowChar.followerTabs[i];
      if (!tid || tid === target.tabId) continue;
      let meta = monitorFollowChar.followerMeta?.get?.(tid);
      const c = allChars.find(x => x && (x.tabId === tid || (meta?.charKey && x.charKey === meta.charKey))) || null;
      if (c && c.tabId && c.tabId !== tid) {
        monitorFollowChar.followerTabs[i] = c.tabId;
        if (meta) {
          monitorFollowChar.followerMeta.delete(tid);
          meta.tabId = c.tabId;
          monitorFollowChar.followerMeta.set(c.tabId, meta);
        }
      }
      if (!c || !c.online || c.stale || !c.inWorld || c.dead) continue;
      if (c.followCharStage) {
        if (meta && (meta.reattachCount || 0) > 0 && (now - (meta.attachedAt || 0)) >= 45000) {
          meta.reattachCount = 0;
        }
        continue;
      }
      if (c.manualTakeover || c.groupHuntStage || c.tripStage || c.deathReturnStage || c.groupFindStage || c.autoPartyStage || c.aiExecStage || c.marketRunActive || c.newbieAutoActive || (c.pathHuntStage && c.pathHuntStage !== 'idle' && c.pathHuntStage !== 'armed')) continue;
      if (monitorFollowChar.skipPk !== false && c.pkEnabled) continue;
      if (!meta) {
        meta = { tabId: c.tabId, charKey: c.charKey || '', charName: stripRemoteCharTag(c.charName), server: String(c.server || 's2'), attachedAt: monitorFollowChar.startedAt || now, lastReattachAt: 0, reattachCount: 0 };
        monitorFollowChar.followerMeta?.set?.(c.tabId, meta);
      }
      if ((now - (meta.attachedAt || monitorFollowChar.startedAt || 0)) < 5000) continue;
      if ((now - (meta.lastReattachAt || 0)) < 10000) continue;
      if ((meta.reattachCount || 0) >= 12) continue;
      meta.lastReattachAt = now;
      meta.reattachCount = (meta.reattachCount || 0) + 1;
      meta.attachedAt = now;
      reattachTabs.push(c.tabId);
    }
    if (reattachTabs.length > 0 && tMap != null) {
      Promise.resolve(dispatchMonitorControl({
        action: 'follow-char',
        targets: reattachTabs,
        payload: {
          targetTabId: target.tabId,
          targetCharKey: target.charKey || monitorFollowChar.targetCharKey || '',
          targetCharId: Math.round(Number(target.charId) || monitorFollowChar.targetCharId || 0),
          targetName: monitorFollowChar.targetCharName,
          mapId: tMap,
          x: tX,
          y: tY,
          walking: !!target.walking,
          dead: !!target.dead,
          lastTransit: lt,
          mode: monitorFollowChar.mode,
          followDist: monitorFollowChar.followDist,
          crossMap: !!monitorFollowChar.crossMap,
          autoCoordinator: true
        },
        skipPk: monitorFollowChar.skipPk !== false,
        staggerMs: 140
      })).catch(() => {});
    }

    const mapChanged = tMap !== monitorFollowChar.lastPushedMap;
    const transitChanged = ltAt > (monitorFollowChar.lastPushedTransitAt || 0);
    const walkingNow = !!target.walking;
    const walkingChanged = monitorFollowChar.lastPushedWalking !== null && monitorFollowChar.lastPushedWalking !== walkingNow;
    const distMoved = (tX != null && tY != null && monitorFollowChar.lastPushedX != null && monitorFollowChar.lastPushedY != null)
      ? Math.max(Math.abs(tX - monitorFollowChar.lastPushedX), Math.abs(tY - monitorFollowChar.lastPushedY))
      : (tX != null && tY != null ? 99 : 0);
    const elapsed = now - (monitorFollowChar.lastSyncAt || 0);
    const shouldPush = forcePush || mapChanged || transitChanged || walkingChanged || (distMoved >= 1 && elapsed >= 130) || elapsed >= 1500;
    if (!shouldPush) return;

    monitorFollowChar.lastPushedMap = tMap;
    monitorFollowChar.lastPushedX = tX;
    monitorFollowChar.lastPushedY = tY;
    monitorFollowChar.lastPushedWalking = walkingNow;
    if (ltAt > 0) monitorFollowChar.lastPushedTransitAt = ltAt;
    monitorFollowChar.lastSyncAt = now;
    monitorFollowChar.updatedAt = now;

    const liveFollowers = monitorFollowChar.followerTabs.filter(tid => tid && tid !== target.tabId && allChars.some(c => c && c.tabId === tid && c.online));
    if (!liveFollowers.length) return;
    const baseSyncPayload = {
      targetTabId: target.tabId,
      targetCharId: Math.round(Number(target.charId) || monitorFollowChar.targetCharId || 0),
      targetName: monitorFollowChar.targetCharName,
      mapId: tMap,
      x: tX,
      y: tY,
      walking: walkingNow,
      dead: !!target.dead,
      lastTransit: lt,
      mode: monitorFollowChar.mode,
      followDist: monitorFollowChar.followDist,
      crossMap: !!monitorFollowChar.crossMap
    };
    const hProf = resolveHumanProfileCfg(null);
    const hPol = sanitizeMonitorHumanPolicy(monitorHumanProfileState.policy);
    if ((mapChanged || transitChanged) && liveFollowers.length >= 2 && hPol.humanizeAutoLoops && hProf.id !== 'off') {
      // Stagger cross-map/portal follower transit naturally (80-680ms) so followers don't all warp in the same tick
      const shuffled = liveFollowers.slice();
      for (let i = shuffled.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        const tmp = shuffled[i]; shuffled[i] = shuffled[j]; shuffled[j] = tmp;
      }
      const mult = Math.max(0.65, Math.min(1.85, hProf.mult || 1));
      let cumMs = 0;
      const ipLast = new Map();
      const gapIp = hPol.strictSameIp ? Math.round((hProf.sameIpGapMs || 850) * 0.65) : 0;
      for (let idx = 0; idx < shuffled.length; idx++) {
        const ftid = shuffled[idx];
        const fc = allChars.find(x => x && x.tabId === ftid);
        const fip = String(fc?.rawPublicIp || fc?.publicIp || '').trim().toLowerCase();
        if (idx === 0) cumMs = Math.round((160 + Math.random() * 230) * Math.min(1.5, mult));
        else cumMs += sampleHumanStep(Math.round(240 * mult), Math.round(640 * mult), Math.min(0.24, (hProf.pauseProb || 0.22) * 0.75));
        let dMs = Math.min(7500, cumMs);
        if (gapIp > 0 && fip) {
          const prevIp = ipLast.get(fip);
          if (prevIp !== undefined && dMs < prevIp + gapIp) dMs = Math.min(9500, prevIp + gapIp + Math.round(110 + Math.random() * 220));
          ipLast.set(fip, dMs);
        }
        Promise.resolve(dispatchMonitorControl({
          action: 'follow-char-sync',
          targets: [ftid],
          payload: { ...baseSyncPayload, transitDelayMs: dMs },
          skipPk: false,
          staggerMs: 0,
          humanStagger: false
        })).catch(() => {});
      }
      monitorHumanAudit.autoLoopHumanized++;
    } else {
      Promise.resolve(dispatchMonitorControl({
        action: 'follow-char-sync',
        targets: liveFollowers,
        payload: baseSyncPayload,
        skipPk: false,
        staggerMs: 0,
        humanStagger: false
      })).catch(() => {});
    }
  };

  const ensureFollowCharTimer = () => {
    if (followCharSyncTimer) return;
    followCharSyncTimer = setInterval(() => {
      if (!monitorFollowChar.active) {
        clearInterval(followCharSyncTimer);
        followCharSyncTimer = null;
        return;
      }
      try { syncFollowCharDirector(Date.now(), false); } catch (_) {}
    }, 350);
    if (typeof followCharSyncTimer.unref === 'function') followCharSyncTimer.unref();
  };

  const stopMonitorFollowChar = async (reqOpts = {}) => {
    const invalid = monitorBodyScopeError(reqOpts);
    if (invalid) return invalid;
    const now = Date.now();
    const snap = buildMonitorSnapshot(now);
    const allChars = snap.characters || [];
    const oldTargetTabId = monitorFollowChar.targetTabId;
    const rawTargets = reqOpts?.targets;
    const isPartial = Array.isArray(rawTargets);
    let stopTabs;
    if (isPartial) {
      const wantSet = new Set(rawTargets.map(x => String(x || '').trim()).filter(Boolean));
      stopTabs = allChars.filter(c => c && (wantSet.has(c.tabId) || wantSet.has(c.charKey))).map(c => c.tabId);
      if (!stopTabs.length) return { ok: false, error: 'NO_TARGETS', msg: '找不到指定的跟隨分頁，未派送停止指令' };
      monitorFollowChar.followerTabs = monitorFollowChar.followerTabs.filter(tid => !stopTabs.includes(tid));
      if (monitorFollowChar.followerMeta) for (const tid of stopTabs) monitorFollowChar.followerMeta.delete(tid);
    } else {
      const activeSet = new Set(monitorFollowChar.followerTabs);
      for (const c of allChars) if (c && c.online && c.followCharStage) activeSet.add(c.tabId);
      stopTabs = [...activeSet];
      monitorFollowChar.followerTabs = [];
      if (monitorFollowChar.followerMeta) monitorFollowChar.followerMeta.clear();
    }

    const clearingAll = !isPartial || monitorFollowChar.followerTabs.length === 0;
    if (clearingAll) {
      monitorFollowChar.active = false;
      monitorFollowChar.targetTabId = '';
      monitorFollowChar.targetCharKey = '';
      monitorFollowChar.targetCharId = 0;
      monitorFollowChar.targetCharName = '';
      monitorFollowChar.followerTabs = [];
      monitorFollowChar.lastPushedMap = null;
      monitorFollowChar.lastPushedX = null;
      monitorFollowChar.lastPushedY = null;
      monitorFollowChar.lastPushedWalking = null;
      monitorFollowChar.lastPushedTransitAt = 0;
      monitorFollowChar.updatedAt = now;
      if (followCharSyncTimer) { clearInterval(followCharSyncTimer); followCharSyncTimer = null; }
      if (oldTargetTabId) {
        Promise.resolve(dispatchMonitorControl({
          action: 'follow-anchor',
          targets: [oldTargetTabId],
          payload: { active: false },
          skipPk: false,
          staggerMs: 0,
          humanStagger: false
        })).catch(() => {});
      }
    }

    let stoppedCount = 0, remoteErrors = [];
    if (stopTabs.length) {
      const r = await dispatchMonitorControl({
        action: 'follow-char-stop',
        targets: stopTabs,
        payload: {},
        skipPk: false,
        staggerMs: 0,
        humanStagger: false
      });
      stoppedCount = Number(r?.dispatchedCount) || 0;
      remoteErrors = r?.remoteErrors || [];
    }
    scheduleMonitorBroadcast(true);
    const incomplete = stoppedCount < stopTabs.length || remoteErrors.length > 0;
    return {
      ok: !incomplete,
      ...(incomplete ? { error: 'FOLLOW_STOP_INCOMPLETE', remoteErrors } : {}),
      stoppedCount,
      followChar: buildFollowCharView(allChars, now),
      msg: incomplete ? ('主控已取消跟隨，停止指令僅確認派送 ' + stoppedCount + '/' + stopTabs.length + ' 隻，請核對分頁狀態')
        : stoppedCount > 0 ? ('⏹ 已派送停止跟隨指令至 ' + stoppedCount + ' 隻角色') : '⏹ 已關閉全體跟隨'
    };
  };

  const startMonitorFollowChar = async (reqOpts = {}) => {
    const invalid = monitorBodyScopeError(reqOpts);
    if (invalid) return invalid;
    const now = Date.now();
    const snap = buildMonitorSnapshot(now);
    const allChars = snap.characters || [];
    const visSet = monitorAccountFilter.enabled ? new Set((monitorAccountFilter.keys || []).map(x => String(x || '').trim()).filter(Boolean)) : null;
    const visible = visSet ? allChars.filter(c => visSet.has(String(c?.charKey || c?.tabId || '').trim())) : allChars;

    let targetPool;
    if (Array.isArray(reqOpts?.targets)) {
      const wanted = new Set(reqOpts.targets.map(x => String(x || '').trim()).filter(Boolean));
      targetPool = allChars.filter(c => c && (wanted.has(String(c.tabId || '')) || wanted.has(String(c.charKey || ''))));
    } else {
      targetPool = visible;
    }
    if (!targetPool.length) {
      return { ok: false, error: 'NO_TARGETS', msg: '目前範圍內沒有可操作的線上角色', followChar: buildFollowCharView(allChars, now) };
    }

    const targetCharKey = String(reqOpts?.targetCharKey || reqOpts?.targetTabId || '').trim();
    const targetCharName = String(reqOpts?.targetCharName || reqOpts?.targetName || '').trim();
    const findAnchor = () => {
      if (targetCharKey) {
        return allChars.find(c => c && (c.tabId === targetCharKey || c.charKey === targetCharKey)) || null;
      }
      if (!targetCharName) return null;
      const q = stripRemoteCharTag(targetCharName).toLowerCase();
      return allChars.find(c => c && stripRemoteCharTag(c.charName).toLowerCase() === q)
        || allChars.find(c => c && stripRemoteCharTag(c.charName).toLowerCase().includes(q))
        || null;
    };
    const anchor = findAnchor();
    if (!anchor || !anchor.online || !anchor.inWorld || anchor.stale || anchor.mapId == null || !Number.isInteger(Number(anchor.mapId))) {
      return {
        ok: false,
        error: 'TARGET_CHAR_NOT_READY',
        msg: anchor ? ('目標角色「' + stripRemoteCharTag(anchor.charName) + '」目前離線或未進入地圖') : '請選擇有效的線上目標角色',
        followChar: buildFollowCharView(allChars, now)
      };
    }

    const anchorSrv = String(anchor.server || 's2');
    const anchorName = stripRemoteCharTag(anchor.charName);
    const mode = ['strict', 'assist', 'edison'].includes(reqOpts?.mode) ? reqOpts.mode : 'strict';
    const followDist = Math.max(1, Math.min(6, Math.round(Number(reqOpts?.followDist) || 2)));
    const crossMap = reqOpts?.crossMap !== false;
    const skipPk = reqOpts?.skipPk !== false;
    const staggerMs = Math.max(0, Math.min(3000, Math.round(Number(reqOpts?.staggerMs) || 350)));

    let skippedSelfCount = 0;
    let skippedDiffSrvCount = 0;
    const followerTabs = [];
    for (const c of targetPool) {
      if (c.tabId === anchor.tabId || (c.charKey && c.charKey === anchor.charKey)) {
        skippedSelfCount++;
        continue;
      }
      if (reqOpts?.sameServerOnly !== false && String(c.server || 's2') !== anchorSrv) {
        skippedDiffSrvCount++;
        continue;
      }
      followerTabs.push(c.tabId);
    }
    if (!followerTabs.length) {
      return {
        ok: false,
        error: 'NO_FOLLOWERS',
        msg: '範圍內沒有同服的其他角色可跟隨「' + anchorName + '」',
        followChar: buildFollowCharView(allChars, now)
      };
    }

    if (monitorFollowChar.active && monitorFollowChar.targetTabId && monitorFollowChar.targetTabId !== anchor.tabId) {
      Promise.resolve(dispatchMonitorControl({
        action: 'follow-anchor',
        targets: [monitorFollowChar.targetTabId],
        payload: { active: false },
        skipPk: false,
        staggerMs: 0,
        humanStagger: false
      })).catch(() => {});
    }

    const tMap = Math.round(Number(anchor.mapId));
    const tX = (anchor.x != null && Number(anchor.x) > 0) ? Math.round(Number(anchor.x)) : null;
    const tY = (anchor.y != null && Number(anchor.y) > 0) ? Math.round(Number(anchor.y)) : null;
    const lt = (anchor.lastTransit && typeof anchor.lastTransit === 'object' && (now - (Number(anchor.lastTransit.at) || 0)) < 60000) ? anchor.lastTransit : null;

    // Activate high-responsiveness anchor telemetry on target character
    Promise.resolve(dispatchMonitorControl({
      action: 'follow-anchor',
      targets: [anchor.tabId],
      payload: { active: true },
      skipPk: false,
      staggerMs: 0,
      humanStagger: false
    })).catch(() => {});

    const r = await dispatchMonitorControl({
      action: 'follow-char',
      targets: followerTabs,
      payload: {
        targetTabId: anchor.tabId,
        targetCharKey: anchor.charKey || '',
        targetCharId: Math.round(Number(anchor.charId) || 0),
        targetName: anchorName,
        mapId: tMap,
        x: tX,
        y: tY,
        walking: !!anchor.walking,
        dead: !!anchor.dead,
        lastTransit: lt,
        mode,
        followDist,
        crossMap
      },
      skipPk,
      staggerMs
    });

    const dispatchedCount = Number(r?.dispatchedCount) || 0;
    const skippedPkCount = Number(r?.skippedPkCount) || 0;
    const fallbackCount = Number(r?.fallbackCount) || 0;
    const remoteErrors = Array.isArray(r?.remoteErrors) ? r.remoteErrors : [];

    if (dispatchedCount > 0) {
      const metaMap = new Map();
      const dispTabs = (r.dispatched || []).map(d => d.tabId).filter(Boolean);
      for (const tid of dispTabs) {
        const fc = allChars.find(x => x && x.tabId === tid);
        metaMap.set(tid, {
          tabId: tid,
          charKey: fc?.charKey || '',
          charName: stripRemoteCharTag(fc?.charName || tid),
          server: String(fc?.server || anchorSrv),
          attachedAt: now,
          lastReattachAt: 0,
          reattachCount: 0
        });
      }
      monitorFollowChar = {
        active: true,
        targetTabId: anchor.tabId,
        targetCharKey: anchor.charKey || '',
        targetCharId: Math.round(Number(anchor.charId) || 0),
        targetCharName: anchorName,
        targetServer: anchorSrv,
        mode,
        followDist,
        crossMap,
        skipPk,
        followerTabs: dispTabs,
        followerMeta: metaMap,
        lastPushedMap: tMap,
        lastPushedX: tX,
        lastPushedY: tY,
        lastPushedWalking: !!anchor.walking,
        lastPushedTransitAt: lt ? (Number(lt.at) || 0) : 0,
        lastSyncAt: now,
        lastAnchorPingAt: now,
        startedAt: now,
        updatedAt: now
      };
      ensureFollowCharTimer();
      scheduleMonitorBroadcast(true);
    }

    const modeLbl = mode === 'assist' ? '停駐內建AUTO' : (mode === 'edison' ? '停駐修改器AUTO' : '專心緊跟');
    const extraParts = [];
    if (skippedSelfCount > 0) extraParts.push('目標本人不自跟');
    if (skippedDiffSrvCount > 0) extraParts.push('跨服略過 ' + skippedDiffSrvCount + ' 隻');
    if (skippedPkCount > 0) extraParts.push('PK略過 ' + skippedPkCount + ' 隻');
    if (fallbackCount > 0) extraParts.push('舊版 ' + fallbackCount + ' 隻需升級');
    if (remoteErrors.length > 0) extraParts.push('遠端異常：' + remoteErrors.map(e => (e.label || e.nodeId) + '=' + (e.error === 'INVALID_ACTION' ? '遠端服務需更新' : e.error)).join(', '));
    const msg = dispatchedCount > 0
      ? ('🧲 全體持續跟隨「' + anchorName + '」（' + modeLbl + ' · ' + followDist + '格' + (crossMap ? ' · 跨圖' : '') + '）：已派發 ' + dispatchedCount + ' 隻' + (extraParts.length ? (' · ' + extraParts.join(' · ')) : ''))
      : ('⚠ 沒有可跟隨的目標角色' + (extraParts.length ? ('（' + extraParts.join(' · ') + '）') : ''));

    return {
      ok: dispatchedCount > 0,
      targetCharName: anchorName,
      mode,
      followDist,
      crossMap,
      dispatchedCount,
      skippedSelfCount,
      skippedDiffSrvCount,
      skippedPkCount,
      fallbackCount,
      remoteErrors,
      followChar: buildFollowCharView(allChars, now),
      msg
    };
  };

  const retryMonitorFollowChar = async (reqOpts = {}) => {
    const invalid = monitorBodyScopeError(reqOpts);
    if (invalid) return invalid;
    const now = Date.now();
    const snap = buildMonitorSnapshot(now);
    const allChars = snap.characters || [];
    if (!monitorFollowChar.active) {
      return { ok: false, error: 'NOT_ACTIVE', msg: '目前未啟用全體跟隨', followChar: buildFollowCharView(allChars, now) };
    }
    const target = allChars.find(c => c && (c.tabId === monitorFollowChar.targetTabId || (monitorFollowChar.targetCharKey && c.charKey === monitorFollowChar.targetCharKey))) || null;
    if (!target || !target.online || !target.inWorld || target.stale || target.mapId == null) {
      return { ok: false, error: 'TARGET_CHAR_NOT_READY', msg: '跟隨目標「' + monitorFollowChar.targetCharName + '」目前離線或未進入地圖', followChar: buildFollowCharView(allChars, now) };
    }
    const explicit = Array.isArray(reqOpts?.targets)
      ? new Set(reqOpts.targets.map(x => String(x || '').trim()).filter(Boolean))
      : null;
    const includeAll = reqOpts?.includeAll === true;
    const reTabs = [];
    for (const tid of (monitorFollowChar.followerTabs || [])) {
      if (!tid || tid === target.tabId) continue;
      const meta = monitorFollowChar.followerMeta?.get?.(tid);
      const c = allChars.find(x => x && (x.tabId === tid || (meta?.charKey && x.charKey === meta.charKey))) || null;
      if (!c || !c.online || c.stale || !c.inWorld) continue;
      if (explicit && !explicit.has(c.tabId) && !explicit.has(c.charKey)) continue;
      if ((reqOpts.droppedOnly === true || (!explicit && !includeAll)) &&
          c.followCharStage && !['paused-dead', 'paused-pk', 'paused-cc'].includes(c.followCharStage)) continue;
      reTabs.push(c.tabId);
      if (meta) {
        meta.tabId = c.tabId;
        meta.attachedAt = now;
        meta.lastReattachAt = now;
        meta.reattachCount = 0;
      }
    }
    if (!reTabs.length) {
      return { ok: false, error: 'NO_DROPPED_FOLLOWERS', msg: '✅ 所有在線跟隨者皆正常跟隨中，無需補齊', followChar: buildFollowCharView(allChars, now) };
    }
    const tMap = Math.round(Number(target.mapId));
    const tX = (target.x != null && Number(target.x) > 0) ? Math.round(Number(target.x)) : null;
    const tY = (target.y != null && Number(target.y) > 0) ? Math.round(Number(target.y)) : null;
    const lt = (target.lastTransit && typeof target.lastTransit === 'object' && (now - (Number(target.lastTransit.at) || 0)) < 60000) ? target.lastTransit : null;
    const r = await dispatchMonitorControl({
      action: 'follow-char',
      targets: reTabs,
      payload: {
        targetTabId: target.tabId,
        targetCharKey: target.charKey || monitorFollowChar.targetCharKey || '',
        targetCharId: Math.round(Number(target.charId) || monitorFollowChar.targetCharId || 0),
        targetName: stripRemoteCharTag(target.charName) || monitorFollowChar.targetCharName,
        mapId: tMap,
        x: tX,
        y: tY,
        walking: !!target.walking,
        dead: !!target.dead,
        lastTransit: lt,
        mode: monitorFollowChar.mode,
        followDist: monitorFollowChar.followDist,
        crossMap: !!monitorFollowChar.crossMap
      },
      skipPk: reqOpts?.includePk === true ? false : (monitorFollowChar.skipPk !== false),
      staggerMs: 220
    });
    const dCnt = Number(r?.dispatchedCount) || 0;
    scheduleMonitorBroadcast(true);
    return {
      ok: dCnt > 0,
      dispatchedCount: dCnt,
      followChar: buildFollowCharView(allChars, now),
      msg: dCnt > 0 ? ('🔄 已補齊 ' + dCnt + ' 隻掉隊角色重新跟隨「' + monitorFollowChar.targetCharName + '」') : '⚠ 沒有可重新派發的掉隊角色'
    };
  };

  const buildMonitorSnapshot = (now = Date.now(), optsSnap = null) => {
    const bridgeMode = !!(optsSnap && optsSnap.bridge);
    const deltaMode = !!(bridgeMode && optsSnap && optsSnap.delta && optsSnap.clientState);
    const clientState = (optsSnap && optsSnap.clientState) ? optsSnap.clientState : null;
    const localOnly = !!(optsSnap && optsSnap.localOnly) || bridgeMode;
    for (const [tid, rec] of monitorTabs) {
      if (!rec || (now - (rec.updatedAt || 0)) > MONITOR_EXPIRE_MS) {
        monitorTabs.delete(tid);
        monitorHeavyRevs.delete(tid);
      }
    }
    for (const [lk, led] of monitorLedgers) {
      pruneMonitorLedger(led, now);
      if ((now - (led.updatedAt || 0)) > MONITOR_WINDOW_MS * 3 && !led.goldLootLog.length && !led.expLog.length) {
        monitorLedgers.delete(lk);
      }
    }

    const byKey = new Map();
    for (const rec of monitorTabs.values()) {
      const charKey = rec.charKey || rec.tabId;
      const led = monitorLedgers.get(charKey);
      let srvGold10m = 0, srvGoldNet10m = 0, srvExp10m = 0, srvKills10m = 0;
      if (led) {
        pruneMonitorLedger(led, now);
        for (const g of led.goldLootLog) srvGold10m += g.v;
        for (const g of led.goldNetLog) srvGoldNet10m += g.v;
        for (const e of led.expLog) srvExp10m += e.v;
        for (const k of led.killLog) srvKills10m += k.v;
      }
      const ageMs = Math.max(0, now - (rec.updatedAt || now));
      const stale = ageMs > MONITOR_STALE_MS;
      const clientGold10m = Number.isFinite(Number(rec.gold10m)) ? Math.max(0, Math.round(Number(rec.gold10m))) : 0;
      const clientExp10m = Number.isFinite(Number(rec.exp10m)) ? Math.max(0, Math.round(Number(rec.exp10m))) : 0;
      const clientKills10m = Number.isFinite(Number(rec.kills10m)) ? Math.max(0, Math.round(Number(rec.kills10m))) : 0;
      const gold10m = Math.max(clientGold10m, Math.round(srvGold10m));
      const exp10m = Math.max(clientExp10m, Math.round(srvExp10m));
      const kills10m = Math.max(clientKills10m, Math.round(srvKills10m));
      const resolvedLocalIp = rec.rawPublicIp || localNodeIpState.publicIp || (localNodeIpState.lanIp ? ('內網 ' + localNodeIpState.lanIp) : '');
      const resolvedIpSrc = rec.rawPublicIp ? 'browser' : (localNodeIpState.publicIp ? 'node' : (localNodeIpState.lanIp ? 'lan' : ''));
      const entry = {
        ...rec,
        publicIp: resolvedLocalIp,
        publicIpSource: resolvedIpSrc,
        gold10m,
        goldNet10m: Math.round(srvGoldNet10m),
        goldPerHour: gold10m * 6,
        goldNetPerHour: Math.round(srvGoldNet10m) * 6,
        exp10m,
        expPerHour: exp10m * 6,
        kills10m,
        ageMs,
        stale,
        online: !stale
      };
      const prev = byKey.get(charKey);
      if (!prev || (entry.updatedAt || 0) >= (prev.updatedAt || 0)) {
        byKey.set(charKey, entry);
      }
    }

    for (const [tid, closedAt] of monitorClosedTabs) {
      if ((now - closedAt) > SQUAD_PEER_TTL_MS * 2) monitorClosedTabs.delete(tid);
    }
    // Fallback: include active squad peers not yet sending full monitor telemetry (e.g., tabs before F5)
    for (const ch of squadChannels.values()) {
      pruneSquadChannel(ch, now);
      for (const [tid, pRec] of ch.peers) {
        if (!pRec || !pRec.msg || monitorTabs.has(tid) || monitorClosedTabs.has(tid)) continue;
        const m = pRec.msg;
        const srv = ch.srv || 's2';
        const cid = Number(m.charId) || 0;
        const cname = String(m.name || m.rawName || '').trim();
        const ck = srv + ':' + (cid > 0 ? cid : (cname || tid));
        if (byKey.has(ck)) continue;
        const ageMs = Math.max(0, now - (pRec.at || now));
        byKey.set(ck, {
          tabId: tid,
          charKey: ck,
          server: srv,
          charId: cid,
          charName: cname || ('#' + tid.slice(0, 6)),
          classType: -1,
          className: '',
          level: 0,
          profileName: '',
          ver: m._ver || ch.tabVers.get(tid) || '',
          browserId: m._bid || '',
          inWorld: true,
          dead: !!m.dead,
          reconnecting: false,
          linkState: 'open',
          mapId: (m.mapId != null && Number.isFinite(Number(m.mapId))) ? Number(m.mapId) : null,
          mapName: (m.mapId != null && Number.isFinite(Number(m.mapId))) ? ('地圖 ' + Number(m.mapId)) : '',
          x: (m.x != null && Number.isFinite(Number(m.x))) ? Math.round(Number(m.x)) : null,
          y: (m.y != null && Number.isFinite(Number(m.y))) ? Math.round(Number(m.y)) : null,
          zoneKind: m.safeZone ? 'safe' : 'normal',
          polyName: '',
          hp: (m.hp != null && Number.isFinite(Number(m.hp))) ? Math.round(Number(m.hp)) : null,
          maxHp: (m.hpMax != null && Number.isFinite(Number(m.hpMax))) ? Math.round(Number(m.hpMax)) : null,
          hpPct: (m.hpPct != null && Number.isFinite(Number(m.hpPct))) ? Math.max(0, Math.min(100, Math.round(Number(m.hpPct)))) : null,
          mp: (m.mp != null && Number.isFinite(Number(m.mp))) ? Math.round(Number(m.mp)) : null,
          maxMp: (m.mpMax != null && Number.isFinite(Number(m.mpMax))) ? Math.round(Number(m.mpMax)) : null,
          mpPct: (m.mpPct != null && Number.isFinite(Number(m.mpPct))) ? Math.max(0, Math.min(100, Math.round(Number(m.mpPct)))) : null,
          weightPct: null,
          weightWarn: '',
          bagPct: null,
          foodPct: null,
          ac: null,
          mr: null,
          lawful: null,
          debuffs: m.poisoned ? ['綠毒'] : [],
          nearbyPc: 0,
          nearbyMob: 0,
          exp: null,
          expPct: null,
          expGainSession: 0,
          exp10m: 0,
          expPerHour: 0,
          killsSession: 0,
          kills10m: 0,
          deathsSession: 0,
          gold: null,
          goldLootSession: 0,
          goldNetSession: 0,
          gold10m: 0,
          goldNet10m: 0,
          goldPerHour: 0,
          goldNetPerHour: 0,
          autoStartKind: '',
          autoLootCount: 0,
          autoLootItems: [],
          squadRole: m.role || 'off',
          squadActive: m.active !== false,
          squadChannel: m.ch || ch.ch,
          squadFollowMode: '',
          squadHumanProfile: '',
          humanPersona: 0,
          humanFatigue: 1,
          humanBreaks: 0,
          humanBreaking: false,
          squadFollowAllActive: !!m.followAllActive,
          squadFollowAllPhase: m.followAllPhase || 'idle',
          squadSupportOnly: !!m.supportOnly,
          squadRelayTransport: m.relayUp ? 'ws' : '',
          squadRelayConnected: !!m.relayUp,
          squadCmdLagMs: -1,
          squadStatus: m.followAllActive ? '集合跟隨中' : (m.active !== false ? '執勤中' : '未執勤'),
          edisonAutoOn: !!m.autoOn,
          gameAutoOn: !!m.gameAutoOn,
          autoMode: m.autoOn ? 'edison' : (m.gameAutoOn ? 'game' : 'off'),
          autoHuntMode: '',
          autoMessage: m.autoTargetName ? ('打怪: ' + m.autoTargetName) : '',
          autoStopReason: '',
          pkEnabled: !!m.pkEnabled,
          pkTargetName: m.pkTargetName || '',
          pkFromSquad: !!m.pkFromSquad,
          pkPhase: '',
          pkReason: '',
          tripStage: '',
          deathReturnStage: '',
          inParty: false,
          partyIsLeader: false,
          partyLeaderId: 0,
          partyLeaderName: '',
          partyCount: 0,
          partyRecruitOpen: false,
          autoPartyStage: '',
          autoPartyStatus: '',
          stateSummary: m.dead ? '💀 角色死亡' : (m.pkEnabled ? ('⚔ PK中' + (m.pkTargetName ? (' · ' + m.pkTargetName) : '')) : (m.gameAutoOn ? '🤖 遊戲AUTO' : (m.autoOn ? '⚙ 修改器AUTO' : '🛡 待命中'))),
          tabTitle: '',
          devMode: '',
          devSpecKey: '',
          devSpec: '',
          devDetail: '',
          devFp: '',
          devScope: '',
          publicIp: localNodeIpState.publicIp || (localNodeIpState.lanIp ? ('內網 ' + localNodeIpState.lanIp) : ''),
          publicIpSource: localNodeIpState.publicIp ? 'node' : (localNodeIpState.lanIp ? 'lan' : ''),
          controlCapable: false,
          basicOnly: true,
          updatedAt: pRec.at || now,
          ageMs,
          stale: ageMs > MONITOR_STALE_MS,
          online: ageMs <= MONITOR_STALE_MS
        });
      }
    }

    const characters = [...byKey.values()].sort((a, b) => {
      const roleRank = (r) => r === 'leader' ? 0 : (r === 'member' ? 1 : (r === 'free' ? 2 : 3));
      return (a.server || '').localeCompare(b.server || '') ||
        (Number(a.squadChannel) || 99) - (Number(b.squadChannel) || 99) ||
        roleRank(a.squadRole) - roleRank(b.squadRole) ||
        zhCollator.compare(String(a.charName || ''), String(b.charName || ''));
    });

    let onlineCount = 0, inWorldCount = 0, autoEdisonCount = 0, autoGameCount = 0, pkCount = 0, deadCount = 0, alertCount = 0;
    let totalGold = 0, totalGold10m = 0, totalGoldPerHour = 0, totalGoldNet10m = 0, totalGoldNetPerHour = 0, totalGoldNetSession = 0, totalExp10m = 0, totalKills10m = 0, totalAutoLootCount = 0;
    for (const c of characters) {
      if (c.online) onlineCount++;
      if (c.inWorld) inWorldCount++;
      if (c.edisonAutoOn) autoEdisonCount++;
      if (c.gameAutoOn) autoGameCount++;
      if (c.pkEnabled) pkCount++;
      if (c.dead) deadCount++;
      if (c.dead || c.reconnecting || c.stale || (c.hpPct != null && c.hpPct < 35) || c.weightWarn === 'over' || c.weightWarn === 'no-attack') alertCount++;
      if (Number.isFinite(Number(c.gold))) totalGold += Number(c.gold);
      totalGold10m += Number(c.gold10m) || 0;
      totalGoldPerHour += Number(c.goldPerHour) || 0;
      const cNet10 = Math.round(Number(c.goldNet10m) || 0);
      const cNetHr = Number.isFinite(Number(c.goldNetPerHour)) ? Math.round(Number(c.goldNetPerHour)) : (cNet10 * 6);
      totalGoldNet10m += cNet10;
      totalGoldNetPerHour += cNetHr;
      totalGoldNetSession += Math.round(Number(c.goldNetSession) || 0);
      totalExp10m += Number(c.exp10m) || 0;
      totalKills10m += Number(c.kills10m) || 0;
      totalAutoLootCount += Math.max(0, Number(c.autoLootCount) || 0);
    }

    const snap = readScriptSnapshot(latestScriptFile, latestCache);
    // Compute per-member leader-command blocker diagnostics using active channel leader info
    const leaderBySrvCh = new Map();
    for (const c of characters) {
      if (c.squadRole === 'leader') {
        const key = (c.server || 's2') + ':' + (c.squadChannel || 1);
        if (!leaderBySrvCh.has(key)) leaderBySrvCh.set(key, c);
      }
    }
    for (const c of characters) {
      if (c.squadBlocker) continue;
      if (c.squadRole === 'off') { c.squadBlocker = '單練模式（未加入組隊）'; continue; }
      if (c.squadRole === 'leader') {
        if (c.stale) c.squadBlocker = '⚠ 隊長訊號中斷';
        else if (!c.squadActive) c.squadBlocker = '⚠ 隊長未開啟執勤（點擊集合或開啟執勤即可）';
        else c.squadBlocker = '👑 隊長正常發令中';
        continue;
      }
      const lKey = (c.server || 's2') + ':' + (c.squadChannel || 1);
      const ldr = leaderBySrvCh.get(lKey);
      const blockers = [];
      if (c.stale) blockers.push('訊號中斷');
      if (c.dead) blockers.push('角色死亡');
      if (c.reconnecting) blockers.push('斷線重連中');
      if (!c.squadActive) blockers.push('未開啟執勤(active=false)');
      if (!c.basicOnly && c.squadFollowAllActionsOn === false) blockers.push('已關閉「跟隨所有動作」');
      if (!c.basicOnly && c.squadLeaderNameCfg && ldr && ldr.charName && c.squadLeaderNameCfg.toLowerCase() !== ldr.charName.toLowerCase()) {
        blockers.push('隊長名不符(' + c.squadLeaderNameCfg + '≠' + ldr.charName + ')');
      }
      if (!c.basicOnly && c.squadOnlyCheckedOn) blockers.push('勾選「僅跟隨已勾選」');
      if (c.tripStage) blockers.push('回城補給中(' + c.tripStage + ')');
      if (c.deathReturnStage) blockers.push('死亡回掛中(' + c.deathReturnStage + ')');
      if (c.basicOnly) blockers.push('舊版 ' + (c.ver || '<7.0.165') + '（尚未升級詳細回執）');
      c.squadBlocker = blockers.length ? ('⛔ ' + blockers.join(' · ')) : '✅ 隨時可接收隊長指令';
    }

    let wsSquadTotal = monitorTabWsClients.size;
    for (const ch of squadChannels.values()) wsSquadTotal += ch.wsClients.size;

    const remoteNodesSummary = [];
    let mergedTraces = monitorCmdTraces.slice(-40);
    if (!localOnly && remoteNodeStates.size > 0) {
      for (const ns of remoteNodeStates.values()) {
        const rxAgeMs = ns.lastRxAt > 0 ? Math.max(0, now - ns.lastRxAt) : Infinity;
        const transport = remoteTransport(ns, now);
        const liveFresh = !!transport;
        const rChars = remoteCharacterView(ns, now);
        const reconnecting = !liveFresh && (rChars.length > 0 || ns.connected);
        const rNodeIp = normalizePublicIp(ns.serverStats?.nodePublicIp) || normalizePublicIp(ns.activeHost) || String(ns.serverStats?.nodePublicIp || '').slice(0, 48);
        const effRtt = ns.rttAvgMs > 0 ? ns.rttAvgMs : (ns.rttMs || 0);
        const nodeTransport = transport || (reconnecting ? 'reconnecting' : 'offline');
        const nodeQuality = !liveFresh ? 'offline' : ((transport === 'http' || effRtt > 600) ? 'degraded' : (effRtt > 200 ? 'good' : 'excellent'));
        remoteNodesSummary.push({
          id: ns.cfg.id,
          label: ns.cfg.label,
          host: ns.activeHost || '',
          publicIp: rNodeIp,
          connected: liveFresh,
          reconnecting,
          charCount: rChars.length,
          serverVersion: ns.serverVersion || '',
          lastRxAt: ns.lastRxAt || 0,
          rxAgeSec: Number.isFinite(rxAgeMs) ? Math.round(rxAgeMs / 1000) : -1,
          sshActive: !!ns.sshProc,
          wsConnected: !!ns.connected,
          rttMs: ns.rttMs || 0,
          rttAvgMs: ns.rttAvgMs || 0,
          transport: nodeTransport,
          quality: nodeQuality,
          wsReconnects: ns.wsReconnects || 0,
          sshReconnects: ns.sshReconnects || 0,
          pid: ns.serverStats?.pid || 0,
          bootId: ns.snapshotBootId,
          compact: !!ns.compact,
          lastSnapKb: ns.lastSnapBytes > 0 ? Math.round((ns.lastSnapBytes / 1024) * 10) / 10 : 0,
          connectedSinceAt: ns.connectedSinceAt || 0,
          lastError: String(ns.lastError || ns.peerSync?.lastError || '').slice(0, 140),
          profileSync: ns.peerSync ? {
            ok: ns.peerSync.lastOk,
            secrets: ns.peerSync.secrets,
            lastSyncAt: ns.peerSync.lastSyncAt,
            lastCheckAt: ns.peerSync.lastCheckAt,
            remoteRev: ns.peerSync.lastRemoteRev || 0,
            pulls: ns.peerSync.pullCount,
            pushes: ns.peerSync.pushCount,
            secretPulls: ns.peerSync.secretPulls,
            secretPushes: ns.peerSync.secretPushes,
            failStreak: ns.peerSync.failStreak || 0,
            lastScriptPushVer: ns.peerSync.lastScriptPushVer || '',
            error: ns.peerSync.lastError || ''
          } : null
        });
        if (!rChars.length && !liveFresh) continue;
        if (liveFresh) wsSquadTotal += Number(ns.serverStats?.wsSquadTotal) || 0;
        for (const rc of rChars) {
          characters.push(rc);
          if (rc.online) onlineCount++;
          if (rc.online && rc.inWorld) inWorldCount++;
          if (rc.online && rc.edisonAutoOn) autoEdisonCount++;
          if (rc.online && rc.gameAutoOn) autoGameCount++;
          if (rc.pkEnabled) pkCount++;
          if (rc.dead) deadCount++;
          if (rc.dead || rc.reconnecting || rc.stale || (rc.hpPct != null && rc.hpPct < 35) || rc.weightWarn === 'over' || rc.weightWarn === 'no-attack') alertCount++;
          if (Number.isFinite(Number(rc.gold))) totalGold += Number(rc.gold);
          totalGold10m += Number(rc.gold10m) || 0;
          totalGoldPerHour += Number(rc.goldPerHour) || 0;
          const rcNet10 = Math.round(Number(rc.goldNet10m) || 0);
          const rcNetHr = Number.isFinite(Number(rc.goldNetPerHour)) ? Math.round(Number(rc.goldNetPerHour)) : (rcNet10 * 6);
          if (!Number.isFinite(Number(rc.goldNetPerHour))) rc.goldNetPerHour = rcNetHr;
          totalGoldNet10m += rcNet10;
          totalGoldNetPerHour += rcNetHr;
          totalGoldNetSession += Math.round(Number(rc.goldNetSession) || 0);
          totalExp10m += Number(rc.exp10m) || 0;
          totalKills10m += Number(rc.kills10m) || 0;
          totalAutoLootCount += Math.max(0, Number(rc.autoLootCount) || 0);
        }
        if (Array.isArray(ns.squadTraces) && ns.squadTraces.length) {
          mergedTraces = mergedTraces.concat(ns.squadTraces);
        }
      }
      characters.sort((a, b) => {
        const roleRank = (r) => r === 'leader' ? 0 : (r === 'member' ? 1 : (r === 'free' ? 2 : 3));
        return (a.server || '').localeCompare(b.server || '') ||
          (Number(a.squadChannel) || 99) - (Number(b.squadChannel) || 99) ||
          roleRank(a.squadRole) - roleRank(b.squadRole) ||
          zhCollator.compare(String(a.charName || ''), String(b.charName || '')) ||
          String(a.charKey || a.tabId || '').localeCompare(String(b.charKey || b.tabId || ''));
      });
    }
    mergedTraces = mergedTraces
      .slice()
      .sort((a, b) => (Number(b.ts) || 0) - (Number(a.ts) || 0))
      .slice(0, 60);

    if (!localOnly) {
      buildMonitorSnapshot._lastMergedChars = { at: now, chars: characters };
      for (const c of characters) {
        eventLog.recordRoute(c);
        const ck = String(c?.charKey || c?.tabId || '').trim();
        const hr = ck ? monitorHitReturnTrack.get(ck) : null;
        if (hr) {
          const hc = pruneHitReturnHits(hr, now);
          c.hitReturnStage = hr.stage || '';
          c.hitReturnCount = hc;
          c.hitReturnMax = monitorHitReturnCfg.maxHits;
          c.hitReturnSpotLabel = hr.spot ? (hr.spot.spotName + (hr.spot.x && hr.spot.y ? ` (${hr.spot.x},${hr.spot.y})` : '')) : '';
          c.hitReturnReason = hr.lastHitReason || '';
        } else {
          c.hitReturnStage = '';
          c.hitReturnCount = 0;
          c.hitReturnMax = monitorHitReturnCfg.maxHits;
          c.hitReturnSpotLabel = '';
          c.hitReturnReason = '';
        }
        const sr = (monitorSustainedMode.mode !== 'off' && ck) ? monitorSustainedTrack.get(ck) : null;
        if (sr) {
          c.sustainedStage = sr.stage || '';
          c.sustainedReturnCount = sr.returnCount || 0;
          c.sustainedMaxReturns = monitorSustainedMode.maxReturns;
          c.sustainedReason = sr.stage === 'resting' ? (sr.restReason || sr.lastDriftReason || '') : (sr.lastDriftReason || '');
          c.sustainedAnchorLabel = monitorSustainedMode.mode === 'follow-char'
            ? ('跟隨 ' + (monitorSustainedMode.follow.targetCharName || ''))
            : formatSustainedAnchorLabel(sr.anchor);
        } else {
          c.sustainedStage = '';
          c.sustainedReturnCount = 0;
          c.sustainedMaxReturns = monitorSustainedMode.maxReturns;
          c.sustainedReason = '';
          c.sustainedAnchorLabel = '';
        }
        c.charSpot = buildCharSpotLiveForChar(c, now);
      }
    }

    const getCharHeavyRev = (c) => {
      if (!c) return null;
      const tid = String(c.tabId || '');
      if (!tid) return null;
      if (c.remoteNodeId) {
        const ns = remoteNodeStates.get(c.remoteNodeId);
        if (!ns || !ns.heavyRevByTab) return null;
        const pfx = 'remote:' + c.remoteNodeId + ':';
        const rtid = tid.startsWith(pfx) ? tid.slice(pfx.length) : tid;
        return ns.heavyRevByTab.get(rtid) || null;
      }
      return monitorHeavyRevs.get(tid) || null;
    };

    const tpCacheSig = !bridgeMode
      ? (monitorHuntCatalogRev + '|' + [...remoteNodeStates.values()].map(ns => ns.cfg.id + ':' + (isRemoteNodeReachable(ns, now) ? (ns.huntTpRev || 0) : -1)).join(','))
      : '';
    const needTeleports = bridgeMode
      ? (!clientState || clientState.huntTpRev !== monitorHuntCatalogRev)
      : (!buildMonitorSnapshot._tpCache || buildMonitorSnapshot._tpCache.sig !== tpCacheSig);
    let mergedTeleports = (!needTeleports && !bridgeMode && buildMonitorSnapshot._tpCache) ? buildMonitorSnapshot._tpCache.val : [];
    const seenTpIds = new Set();
    const pushTpItem = (t) => {
      if (!t || typeof t !== 'object') return;
      const id = Math.round(Number(t.id) || 0);
      const map = Math.round(Number(t.map));
      if (!(id > 0) || !Number.isInteger(map) || seenTpIds.has(id)) return;
      seenTpIds.add(id);
      const antDef = ANT_CAVE_HUNT_ENTRIES.find(e => e.id === id) || null;
      const oumDef = OUM_DUNGEON_HUNT_ENTRIES.find(e => e.id === id) || null;
      const cavDef = CAVERN400_NORTH_HUNT_ENTRIES.find(e => e.id === id) || null;
      const lasDef = LAS_PRISON_HUNT_ENTRIES.find(e => e.id === id) || null;
      const isAnt = !!t.antPortal || !!antDef || (id >= 92000 && id < 93000);
      const isOum = !!t.oumPortal || !!oumDef || id === 93310 || map === 310;
      const isCav450 = !!t.cav450Portal || !!cavDef || id === 93400;
      const isLas = !!t.lasPortal || !!lasDef || (id >= 93450 && id <= 93599);
      const isMultiHop = isOum || isCav450 || isLas || !!t.multiHop;
      const spDef = oumDef || cavDef || lasDef;
      mergedTeleports.push({
        id,
        map,
        x: (t.x != null && Number.isFinite(Number(t.x))) ? Math.round(Number(t.x)) : null,
        y: (t.y != null && Number.isFinite(Number(t.y))) ? Math.round(Number(t.y)) : null,
        name: String(t.name || antDef?.name || spDef?.name || ('地圖 ' + map)).slice(0, 40),
        kind: String(t.kind || (isAnt ? '巨蟻洞穴' : (isMultiHop ? '跨圖地監' : ''))).slice(0, 16),
        lv: Math.max(0, Math.round(Number(t.lv) || 0)),
        cost: Math.max(0, Math.round(Number(t.cost ?? spDef?.cost) || 0)),
        toiFloor: Math.max(0, Math.round(Number(t.toiFloor) || 0)),
        antPortal: isAnt,
        oumPortal: isOum,
        cav450Portal: isCav450,
        lasPortal: isLas,
        multiHop: isMultiHop,
        portalX: spDef ? spDef.portalX : ((t.portalX != null && Number.isFinite(Number(t.portalX))) ? Math.round(Number(t.portalX)) : (antDef ? antDef.portalX : null)),
        portalY: spDef ? spDef.portalY : ((t.portalY != null && Number.isFinite(Number(t.portalY))) ? Math.round(Number(t.portalY)) : (antDef ? antDef.portalY : null)),
        routeHint: String(spDef?.routeHint || t.routeHint || '').slice(0, 64)
      });
    };
    if (needTeleports) {
      for (const list of monitorHuntCatalogBySrv.values()) {
        if (Array.isArray(list)) for (const t of list) pushTpItem(t);
      }
      if (!localOnly && remoteNodeStates.size > 0) {
        for (const ns of remoteNodeStates.values()) {
          if (isRemoteNodeReachable(ns, now) && Array.isArray(ns.huntTeleports)) {
            for (const t of ns.huntTeleports) pushTpItem(t);
          }
        }
      }
      for (const [fMin, fMax] of [[10, 19], [21, 30], [40, 50]]) {
        for (let fl = fMin; fl <= fMax; fl++) {
          pushTpItem({ id: 91000 + fl, map: 100 + fl, x: null, y: null, name: '傲慢之塔 ' + fl + '樓', kind: '傲慢之塔', toiFloor: fl });
        }
      }
      for (const ac of ANT_CAVE_HUNT_ENTRIES) {
        pushTpItem({ id: ac.id, map: ac.map, x: null, y: null, name: ac.name, kind: '巨蟻洞穴', toiFloor: 0, antPortal: true, portalX: ac.portalX, portalY: ac.portalY });
      }
      for (const om of OUM_DUNGEON_HUNT_ENTRIES) {
        pushTpItem({ id: om.id, map: om.map, x: null, y: null, name: om.name, kind: om.kind, cost: om.cost, toiFloor: 0, oumPortal: true, multiHop: true, portalX: om.portalX, portalY: om.portalY, routeHint: om.routeHint });
      }
      for (const cv of CAVERN400_NORTH_HUNT_ENTRIES) {
        pushTpItem({ id: cv.id, map: cv.map, x: null, y: null, name: cv.name, kind: cv.kind, cost: cv.cost, toiFloor: 0, cav450Portal: true, multiHop: true, portalX: cv.portalX, portalY: cv.portalY, routeHint: cv.routeHint });
      }
      for (const ls of LAS_PRISON_HUNT_ENTRIES) {
        pushTpItem({ id: ls.id, map: ls.map, x: null, y: null, name: ls.name, kind: ls.kind, cost: ls.cost, toiFloor: 0, lasPortal: true, multiHop: true, portalX: ls.portalX, portalY: ls.portalY, routeHint: ls.routeHint });
      }
      // Keep virtual Tower of Insolence floors sorted ascending (10..19, 21..30, 40..50)
      const toiIdxs = [];
      const toiItems = [];
      for (let i = 0; i < mergedTeleports.length; i++) {
        const it = mergedTeleports[i];
        if (it && (it.toiFloor > 0 || (it.id > 91000 && it.id <= 91100))) {
          toiIdxs.push(i);
          toiItems.push(it);
        }
      }
      if (toiItems.length > 1) {
        toiItems.sort((a, b) => (a.toiFloor || (a.id - 91000)) - (b.toiFloor || (b.id - 91000)));
        for (let i = 0; i < toiIdxs.length; i++) mergedTeleports[toiIdxs[i]] = toiItems[i];
      }
      if (!bridgeMode) {
        buildMonitorSnapshot._tpRev = (buildMonitorSnapshot._tpRev || 0) + 1;
        buildMonitorSnapshot._tpCache = { sig: tpCacheSig, val: mergedTeleports, rev: buildMonitorSnapshot._tpRev };
      }
    }

    if (bridgeMode) {
      const memB = process.memoryUsage();
      let bridgeChars = characters;
      if (deltaMode) {
        const nextSent = new Map();
        bridgeChars = characters.map(c => {
          const tid = String(c.tabId || '');
          const hv = tid ? monitorHeavyRevs.get(tid) : null;
          const prevSent = (tid && clientState.sentHeavy) ? clientState.sentHeavy.get(tid) : null;
          const curBagRev = hv ? hv.bagRev : 0;
          const curAutoRev = hv ? hv.autoRev : 0;
          const curPetRev = hv ? hv.petRev : 0;
          const curLootRev = hv ? (hv.lootRev || 0) : 0;
          if (!prevSent || !hv || prevSent.epoch !== hv.epoch) {
            if (tid) nextSent.set(tid, { epoch: hv?.epoch, bagRev: curBagRev, autoRev: curAutoRev, petRev: curPetRev, lootRev: curLootRev, bagSentAt: now, petSentAt: now });
            return c;
          }
          let omit = 0;
          let bagSentAt = prevSent.bagSentAt || 0;
          let petSentAt = prevSent.petSentAt || 0;
          let effBagRev = curBagRev;
          let effPetRev = curPetRev;
          if (prevSent.bagRev === curBagRev || (now - bagSentAt) < 4000) {
            omit |= 1;
            effBagRev = prevSent.bagRev;
          } else {
            bagSentAt = now;
          }
          if (prevSent.autoRev === curAutoRev) omit |= 2;
          if (prevSent.petRev === curPetRev || (now - petSentAt) < 2000) {
            omit |= 4;
            effPetRev = prevSent.petRev;
          } else {
            petSentAt = now;
          }
          if (prevSent.lootRev === curLootRev) omit |= 8;
          if (tid) nextSent.set(tid, { epoch: hv.epoch, bagRev: effBagRev, autoRev: curAutoRev, petRev: effPetRev, lootRev: curLootRev, bagSentAt, petSentAt });
          if (omit === 0) return c;
          const slimC = { ...c, _omit: omit };
          if (omit & 1) delete slimC.bagInv;
          if (omit & 2) delete slimC.nativeAuto;
          if (omit & 4) delete slimC.petState;
          if (omit & 8) delete slimC.autoLootItems;
          return slimC;
        });
        if (optsSnap) {
          optsSnap.pendingCommit = { sentHeavy: nextSent, huntTpRev: needTeleports ? monitorHuntCatalogRev : clientState.huntTpRev };
        }
      } else if (optsSnap && clientState && needTeleports) {
        optsSnap.pendingCommit = { huntTpRev: monitorHuntCatalogRev };
      }
      const bridgeRes = {
        ok: true,
        now,
        bootId: SERVER_BOOT_ID,
        bridge: true,
        serverVersion: snap ? snap.version : 'unknown',
        serverStats: {
          wsSquadTotal,
          wsMonitorTotal: monitorWsClients.size,
          channelCount: squadChannels.size,
          profileCount: Object.keys(profilesState.profiles || {}).length,
          rev: globalRev,
          uptimeSec: Math.max(0, Math.round((now - serverBootAt) / 1000)),
          pid: process.pid,
          rssMb: Math.round((memB.rss / 1048576) * 10) / 10,
          nodePublicIp: localNodeIpState.publicIp || (localNodeIpState.lanIp ? ('內網 ' + localNodeIpState.lanIp) : ''),
          shortcutAccounts: readLocalChromeShortcuts(now).map(x => String(x?.account || '').trim()).filter(Boolean)
        },
        characters: bridgeChars,
        squadTraces: mergedTraces
      };
      if (deltaMode && clientState.compact) {
        bridgeRes.compact = 1;
        bridgeRes.characters = compactBridgeRows(bridgeChars, clientState.sentHeavy, optsSnap.pendingCommit.sentHeavy);
      }
      if (needTeleports && mergedTeleports.length) bridgeRes.huntTeleports = mergedTeleports;
      return bridgeRes;
    }
    const rawBookmarks = Array.isArray(profilesState?.sharedHuntBookmarks?.items) ? profilesState.sharedHuntBookmarks.items : [];
    const huntBookmarks = [];
    for (const b of rawBookmarks) {
      if (!b || typeof b !== 'object') continue;
      const map = Math.round(Number(b.map));
      const x = Math.round(Number(b.x));
      const y = Math.round(Number(b.y));
      if (!Number.isInteger(map) || !Number.isFinite(x) || !Number.isFinite(y)) continue;
      huntBookmarks.push({ name: String(b.name || ('地圖' + map + ' (' + x + ',' + y + ')')).slice(0, 48), map, x, y });
    }

    const DUP_WARN_THRESHOLD = 3;
    const stripTagName = (nm) => String(nm || '').replace(/^\[☁[^\]]+\]\s*/, '').trim() || '(未命名)';
    const visFilterSet = (!localOnly && monitorAccountFilter.enabled)
      ? new Set((monitorAccountFilter.keys || []).map(x => String(x || '').trim()).filter(Boolean))
      : null;
    const auditedChars = characters.filter(c => {
      if (!c) return false;
      if (visFilterSet && !visFilterSet.has(String(c.charKey || c.tabId || '').trim())) return false;
      return !!(c.online || c.inWorld);
    });
    const devGroupsMap = new Map();
    const ipGroupsMap = new Map();
    let exposedRealCount = 0;
    for (const c of auditedChars) {
      if (String(c.devMode || '').toLowerCase() === 'real') exposedRealCount++;
      const dLabel = String(c.devSpec || '').trim();
      const dKey = String(c.devSpecKey || (dLabel ? ('spec:' + dLabel.toLowerCase()) : '')).trim();
      if (dKey && dLabel) {
        let dg = devGroupsMap.get(dKey);
        if (!dg) {
          dg = { key: dKey, label: dLabel, count: 0, fpCounts: new Map(), charNames: [], tabIds: [], charKeys: [] };
          devGroupsMap.set(dKey, dg);
        }
        dg.count++;
        const fp = String(c.devFp || '').trim();
        if (fp) dg.fpCounts.set(fp, (dg.fpCounts.get(fp) || 0) + 1);
        dg.charNames.push(c.remoteNodeLabel ? ('[☁' + c.remoteNodeLabel + '] ' + stripTagName(c.charName)) : stripTagName(c.charName));
        dg.tabIds.push(String(c.tabId || ''));
        dg.charKeys.push(String(c.charKey || c.tabId || ''));
      }
      const ipVal = String(c.publicIp || '').trim();
      const ipKey = ipVal ? ipVal.toLowerCase() : '';
      const ipSrc = String(c.publicIpSource || '').trim().toLowerCase();
      const isNodeFallback = ipSrc === 'node' || ipSrc === 'remote-node' || ipSrc === 'lan';
      if (ipKey) {
        let ig = ipGroupsMap.get(ipKey);
        if (!ig) {
          ig = { key: ipKey, ip: ipVal, count: 0, nodeFallbackCount: 0, charNames: [], tabIds: [], charKeys: [] };
          ipGroupsMap.set(ipKey, ig);
        }
        ig.count++;
        if (isNodeFallback) ig.nodeFallbackCount++;
        ig.charNames.push(c.remoteNodeLabel ? ('[☁' + c.remoteNodeLabel + '] ' + stripTagName(c.charName)) : stripTagName(c.charName));
        ig.tabIds.push(String(c.tabId || ''));
        ig.charKeys.push(String(c.charKey || c.tabId || ''));
      }
    }
    let maxSameDevice = 0, maxSameIp = 0;
    const dupDevices = [];
    for (const dg of devGroupsMap.values()) {
      if (dg.count > maxSameDevice) maxSameDevice = dg.count;
      if (dg.count > DUP_WARN_THRESHOLD) {
        let sameFpMax = 0;
        for (const fv of dg.fpCounts.values()) if (fv > sameFpMax) sameFpMax = fv;
        dupDevices.push({
          key: dg.key,
          label: dg.label,
          count: dg.count,
          sameFpMax,
          uniqueFpCount: dg.fpCounts.size,
          charNames: dg.charNames,
          tabIds: dg.tabIds,
          charKeys: dg.charKeys
        });
      }
    }
    dupDevices.sort((a, b) => b.count - a.count || a.label.localeCompare(b.label, 'zh-Hant'));
    const dupIps = [];
    for (const ig of ipGroupsMap.values()) {
      if (ig.count > maxSameIp) maxSameIp = ig.count;
      if (ig.count > DUP_WARN_THRESHOLD) {
        dupIps.push({
          ip: ig.ip,
          count: ig.count,
          nodeFallbackCount: ig.nodeFallbackCount || 0,
          charNames: ig.charNames,
          tabIds: ig.tabIds,
          charKeys: ig.charKeys
        });
      }
    }
    dupIps.sort((a, b) => b.count - a.count || a.ip.localeCompare(b.ip));
    for (const c of characters) {
      const dLabel = String(c.devSpec || '').trim();
      const dKey = String(c.devSpecKey || (dLabel ? ('spec:' + dLabel.toLowerCase()) : '')).trim();
      const dg = (dKey && dLabel) ? devGroupsMap.get(dKey) : null;
      c.devDupCount = dg ? dg.count : 0;
      c.devDupWarn = c.devDupCount > DUP_WARN_THRESHOLD;
      const ipVal = String(c.publicIp || '').trim();
      const ig = ipVal ? ipGroupsMap.get(ipVal.toLowerCase()) : null;
      c.ipDupCount = ig ? ig.count : 0;
      c.ipDupWarn = c.ipDupCount > DUP_WARN_THRESHOLD;
    }
    const auditWarn = dupDevices.length > 0 || dupIps.length > 0 || exposedRealCount > 0;
    const warnParts = [];
    if (exposedRealCount > 0) {
      warnParts.push('⚠ ' + exposedRealCount + ' 個在線帳號隱私防護盾已關閉（真實硬體曝露）');
    }
    for (const d of dupDevices) {
      warnParts.push('💻 虛擬裝置「' + d.label + '」重複 ' + d.count + ' 個帳號 (' + d.charNames.slice(0, 6).join('、') + (d.charNames.length > 6 ? '…' : '') + ')');
    }
    for (const g of dupIps) {
      warnParts.push('🌐 IP「' + g.ip + '」重複 ' + g.count + ' 個帳號 (' + g.charNames.slice(0, 6).join('、') + (g.charNames.length > 6 ? '…' : '') + ')');
    }
    const deviceIpAudit = {
      warn: auditWarn,
      threshold: DUP_WARN_THRESHOLD,
      auditedCount: auditedChars.length,
      exposedRealCount,
      uniqueDeviceCount: devGroupsMap.size,
      uniqueIpCount: ipGroupsMap.size,
      maxSameDevice,
      maxSameIp,
      dupDevices,
      dupIps,
      summaryText: auditWarn
        ? ('🚨 裝置／IP 隱私稽核警告：' + warnParts.join(' ｜ '))
        : ('✅ 裝置與 IP 分流正常（裝置 ' + devGroupsMap.size + ' 組最高 ' + maxSameDevice + '/3 · IP ' + ipGroupsMap.size + ' 組最高 ' + maxSameIp + '/3）')
    };

    const bagCatSig = (visFilterSet ? ('F:' + (monitorAccountFilter.updatedAt || 0)) : 'A') + '|' +
      auditedChars.map(c => String(c.tabId || '') + ':' + (getCharHeavyRev(c)?.epoch || 0) + ':' + (getCharHeavyRev(c)?.bagRev || 0) + ':' + (c.bagInv?.items?.length || 0)).join(',');
    let bagCatalog;
    if (buildMonitorSnapshot._bagCatCache && buildMonitorSnapshot._bagCatCache.sig === bagCatSig) {
      bagCatalog = buildMonitorSnapshot._bagCatCache.val;
    } else {
    const bagItemMap = new Map();
    let bagReportedChars = 0;
    let bagSellRuleTotal = 0;
    let bagDeleteRuleTotal = 0;
    for (const c of auditedChars) {
      const bi = c && c.bagInv && typeof c.bagInv === 'object' ? c.bagInv : null;
      if (!bi || !Array.isArray(bi.items)) continue;
      bagReportedChars++;
      const cName = c.remoteNodeLabel ? ('[☁' + c.remoteNodeLabel + '] ' + stripTagName(c.charName)) : stripTagName(c.charName);
      const cKey = String(c.charKey || c.tabId || '');
      const cTid = String(c.tabId || '');
      for (const it of bi.items) {
        if (!it || typeof it !== 'object') continue;
        const tid = Math.abs(Math.round(Number(it.tid) || 0));
        if (!(tid > 0)) continue;
        const qty = Math.max(0, Math.round(Number(it.q) || 0));
        const mode = it.m === 's' ? 's' : (it.m === 'd' ? 'd' : '');
        const prot = !!it.p;
        const sup = !!it.s;
        let rec = bagItemMap.get(tid);
        if (!rec) {
          rec = {
            tid,
            name: String(it.n || ('道具 ' + tid)).slice(0, 48),
            cat: String(it.c || '道具').slice(0, 12),
            totalQty: 0,
            holderCount: 0,
            sellCount: 0,
            deleteCount: 0,
            protected: prot,
            supply: sup,
            holders: []
          };
          bagItemMap.set(tid, rec);
        } else {
          if (rec.cat === '規則' && it.c && it.c !== '規則') rec.cat = String(it.c).slice(0, 12);
          if ((!rec.name || rec.name.startsWith('道具 ')) && it.n && !String(it.n).startsWith('道具 ')) rec.name = String(it.n).slice(0, 48);
          if (!prot) rec.protected = false;
          if (sup) rec.supply = true;
        }
        rec.totalQty += qty;
        if (qty > 0) rec.holderCount++;
        if (mode === 's') rec.sellCount++;
        if (mode === 'd') rec.deleteCount++;
        if (qty > 0 || mode) {
          rec.holders.push({ charKey: cKey, tabId: cTid, charName: cName, qty, mode });
        }
      }
    }
    const bagItems = [...bagItemMap.values()].map(x => {
      x.holders.sort((a, b) => b.qty - a.qty || zhCollator.compare(a.charName, b.charName));
      if (x.sellCount > 0) bagSellRuleTotal++;
      if (x.deleteCount > 0) bagDeleteRuleTotal++;
      return x;
    }).sort((a, b) =>
      ((b.sellCount + b.deleteCount > 0 ? 1 : 0) - (a.sellCount + a.deleteCount > 0 ? 1 : 0)) ||
      (b.holderCount - a.holderCount) ||
      (b.totalQty - a.totalQty) ||
      zhCollator.compare(a.name, b.name)
    );
    bagCatalog = {
      charCount: bagReportedChars,
      totalChars: auditedChars.length,
      itemCount: bagItems.length,
      sellItemCount: bagSellRuleTotal,
      deleteItemCount: bagDeleteRuleTotal,
      items: bagItems
    };
    buildMonitorSnapshot._bagCatRev = (buildMonitorSnapshot._bagCatRev || 0) + 1;
    buildMonitorSnapshot._bagCatCache = { sig: bagCatSig, val: bagCatalog, rev: buildMonitorSnapshot._bagCatRev };
    }

    const petCatSig = (visFilterSet ? ('F:' + (monitorAccountFilter.updatedAt || 0)) : 'A') + '|' +
      auditedChars.map(c => String(c.tabId || '') + ':' + (getCharHeavyRev(c)?.epoch || 0) + ':' + (getCharHeavyRev(c)?.petRev || 0) + ':' + (c.petState?.collars?.length || 0) + ':' + (c.petState?.comps?.length || 0)).join(',');
    let petCatalog;
    if (buildMonitorSnapshot._petCatCache && buildMonitorSnapshot._petCatCache.sig === petCatSig) {
      petCatalog = buildMonitorSnapshot._petCatCache.val;
    } else {
    const petRows = [];
    let petReportedChars = 0;
    let petOwnerChars = 0;
    let petActiveCount = 0;
    let petStashedCount = 0;
    let petDeadCount = 0;
    let petHungryCount = 0;
    let petReviveOnCount = 0;
    let petSummonOnCount = 0;
    for (const c of auditedChars) {
      const ps = c && c.petState && typeof c.petState === 'object' ? c.petState : null;
      if (!ps) continue;
      petReportedChars++;
      const cHost = c.remoteNodeLabel ? String(c.remoteNodeLabel) : '本機';
      const cName = c.remoteNodeLabel ? ('[☁' + c.remoteNodeLabel + '] ' + stripTagName(c.charName)) : stripTagName(c.charName);
      const cKey = String(c.charKey || c.tabId || '');
      const cTid = String(c.tabId || '');
      const cols = Array.isArray(ps.collars) ? ps.collars : [];
      const comps = Array.isArray(ps.comps) ? ps.comps : [];
      if (cols.length > 0 || comps.length > 0) petOwnerChars++;
      const matchedCompIds = new Set();
      for (const col of cols) {
        if (!col || !(Number(col.collar) > 0)) continue;
        let mc = comps.find(x => x && Number(x.collar) === Number(col.collar)) || null;
        if (!mc && Number(col.state) === 1) {
          mc = comps.find(x => x && Number(x.kind) === 1 && !matchedCompIds.has(x.id) && x.name === col.name && x.lv === col.lv) || null;
        }
        if (mc) matchedCompIds.add(mc.id);
        const stState = Number(col.state) === 2 ? 2 : ((Number(col.state) === 1 || !!mc) ? 1 : 0);
        if (stState === 1) petActiveCount++;
        else if (stState === 2) petDeadCount++;
        else petStashedCount++;
        const foodVal = mc && mc.food != null ? Number(mc.food) : null;
        if (stState === 1 && foodVal != null && foodVal < 50) petHungryCount++;
        if (col.revive) petReviveOnCount++;
        if (col.summon) petSummonOnCount++;
        petRows.push({
          charKey: cKey,
          tabId: cTid,
          charName: cName,
          hostLabel: cHost,
          collar: Number(col.collar) || 0,
          compId: mc ? (Number(mc.id) || 0) : 0,
          kind: 1,
          name: String(col.name || mc?.name || '寵物'),
          lv: Math.max(0, Number(mc?.lv ?? col.lv) || 0),
          hp: Math.max(0, Number(mc?.hp ?? col.hp) || 0),
          mhp: Math.max(0, Number(mc?.mhp ?? col.mhp) || 0),
          food: foodVal,
          state: stState,
          st: mc ? (Number(mc.st) || 0) : 0,
          pct: Math.max(0, Math.min(99, Number(col.pct) || 0)),
          pot: Math.max(0, Math.min(2, Number(col.pot) || 0)),
          heal: Math.max(0, Number(col.heal) || 0),
          green: !!col.green,
          gmode: Math.max(0, Math.min(2, Number(col.gmode) || 0)),
          revive: !!col.revive,
          reviveMode: Math.max(0, Math.min(2, Number(col.reviveMode ?? 1))),
          summon: !!col.summon,
          petMpPct: Math.max(0, Math.min(100, Number(ps.petMpPct) || 0)),
          deathPauseOn: !!ps.deathPauseOn
        });
      }
      for (const cp of comps) {
        if (!cp || matchedCompIds.has(cp.id)) continue;
        petActiveCount++;
        const foodVal = cp.food != null ? Number(cp.food) : null;
        if (foodVal != null && foodVal < 50) petHungryCount++;
        petRows.push({
          charKey: cKey,
          tabId: cTid,
          charName: cName,
          hostLabel: cHost,
          collar: Number(cp.collar) || 0,
          compId: Number(cp.id) || 0,
          kind: Math.max(1, Number(cp.kind) || 1),
          name: String(cp.name || '夥伴'),
          lv: Math.max(0, Number(cp.lv) || 0),
          hp: Math.max(0, Number(cp.hp) || 0),
          mhp: Math.max(0, Number(cp.mhp) || 0),
          food: foodVal,
          state: 1,
          st: Number(cp.st) || 0,
          pct: Math.max(0, Math.min(99, Number(cp.pct) || 0)),
          pot: Math.max(0, Math.min(2, Number(cp.pot) || 0)),
          heal: Math.max(0, Number(cp.heal) || 0),
          green: !!cp.green,
          gmode: Math.max(0, Math.min(2, Number(cp.gmode) || 0)),
          revive: false,
          reviveMode: 1,
          summon: false,
          petMpPct: Math.max(0, Math.min(100, Number(ps.petMpPct) || 0)),
          deathPauseOn: !!ps.deathPauseOn
        });
      }
    }
    petRows.sort((a, b) =>
      ((b.state === 1 ? 2 : (b.state === 2 ? 1 : 0)) - (a.state === 1 ? 2 : (a.state === 2 ? 1 : 0))) ||
      zhCollator.compare(a.hostLabel, b.hostLabel) ||
      zhCollator.compare(a.charName, b.charName) ||
      (b.lv - a.lv)
    );
    petCatalog = {
      charCount: petReportedChars,
      totalChars: auditedChars.length,
      ownerCount: petOwnerChars,
      totalPets: petRows.length,
      activeCount: petActiveCount,
      stashedCount: petStashedCount,
      deadCount: petDeadCount,
      hungryCount: petHungryCount,
      reviveOnCount: petReviveOnCount,
      summonOnCount: petSummonOnCount,
      pets: petRows
    };
    buildMonitorSnapshot._petCatRev = (buildMonitorSnapshot._petCatRev || 0) + 1;
    buildMonitorSnapshot._petCatCache = { sig: petCatSig, val: petCatalog, rev: buildMonitorSnapshot._petCatRev };
    }

    const mem = process.memoryUsage();
    const loaderSnap = readScriptSnapshot(loaderScriptFile, loaderCache);
    if (!buildMonitorSnapshot._bkCache || (now - buildMonitorSnapshot._bkCache.at) >= 10000) {
      let bkCount = 0, bkLatestAt = 0, bkLatestName = '';
      try {
        if (fs.existsSync(paths.backupDir)) {
          const files = fs.readdirSync(paths.backupDir).filter(f => f.endsWith('.json'));
          bkCount = files.length;
          for (const f of files) {
            try {
              const st = fs.statSync(path.join(paths.backupDir, f));
              if (st.mtimeMs > bkLatestAt) { bkLatestAt = Math.round(st.mtimeMs); bkLatestName = f; }
            } catch (_) {}
          }
        }
      } catch (_) {}
      buildMonitorSnapshot._bkCache = { at: now, count: bkCount, latestAt: bkLatestAt, latestName: bkLatestName };
    }
    const bkMeta = buildMonitorSnapshot._bkCache;
    const secretTot = Object.keys(secretsState.profileSecrets || {}).length + Object.keys(secretsState.accountSecrets || {}).length;

    return {
      ok: true,
      now,
      bootId: SERVER_BOOT_ID,
      serverVersion: snap ? snap.version : 'unknown',
      serverStats: {
        wsSquadTotal,
        wsMonitorTotal: monitorWsClients.size,
        channelCount: squadChannels.size,
        profileCount: Object.keys(profilesState.profiles || {}).length,
        secretCount: secretTot,
        accountVaultCount: Array.isArray(monitorAccountsStore?.items) ? monitorAccountsStore.items.length : 0,
        rev: globalRev,
        uptimeSec: Math.max(0, Math.round((now - serverBootAt) / 1000)),
        pid: process.pid,
        nodeVersion: process.version,
        platform: process.platform + ' ' + process.arch,
        cpuCount: buildMonitorSnapshot._cpuCount || (buildMonitorSnapshot._cpuCount = Math.max(1, (os.cpus() || []).length)),
        rssMb: Math.round((mem.rss / 1048576) * 10) / 10,
        heapUsedMb: Math.round((mem.heapUsed / 1048576) * 10) / 10,
        heapTotalMb: Math.round((mem.heapTotal / 1048576) * 10) / 10,
        sysFreeMemMb: Math.round(os.freemem() / 1048576),
        sysTotalMemMb: buildMonitorSnapshot._sysTotalMemMb || (buildMonitorSnapshot._sysTotalMemMb = Math.round(os.totalmem() / 1048576)),
        scriptSha1: snap?.sha1 ? snap.sha1.slice(0, 12) : '',
        scriptCoreAbi: snap?.coreAbi || '',
        scriptSizeKb: snap?.byteLen ? Math.round(snap.byteLen / 1024) : 0,
        loaderVersion: loaderSnap?.version || '',
        backupCount: bkMeta.count,
        latestBackupAt: bkMeta.latestAt,
        latestBackupName: bkMeta.latestName,
        security: {
          loopbackMetaOnly: true,
          remoteMonitorAuth: true,
          aiCliAllowlist: true,
          aiKeyMasked: true,
          vaultHealthy: !monitorAccountsStoreCorrupt
        },
        stability: {
          uncaughtCount: stabilityState.uncaughtCount,
          unhandledRejectionCount: stabilityState.unhandledRejectionCount,
          requestErrorCount: stabilityState.requestErrorCount,
          elLagMs: stabilityState.elLagMs,
          elLagMaxMs: stabilityState.elLagMaxMs,
          lastErrorAt: stabilityState.lastErrorAt,
          lastErrorMsg: stabilityState.lastErrorMsg
        },
        nodePublicIp: localNodeIpState.publicIp || (localNodeIpState.lanIp ? ('內網 ' + localNodeIpState.lanIp) : ''),
        remoteNodes: remoteNodesSummary
      },
      deviceIpAudit,
      bagCatalog,
      petCatalog,
      summary: {
        totalCount: characters.length,
        onlineCount,
        inWorldCount,
        autoEdisonCount,
        autoGameCount,
        autoTotalCount: autoEdisonCount + autoGameCount,
        pkCount,
        deadCount,
        alertCount,
        totalGold,
        totalGold10m,
        totalGoldPerHour,
        totalGoldNet10m,
        totalGoldNetPerHour,
        totalGoldNetSession,
        totalExp10m,
        totalKills10m,
        totalAutoLootCount
      },
      characters,
      squadTraces: mergedTraces,
      huntBookmarks,
      huntTeleports: mergedTeleports,
      customLocations: monitorCustomLocations,
      recentLocations: monitorRecentLocations,
      groupAutoPresets,
      groupAutoActive,
      findSightings: monitorFindSightings.slice(0, 20),
      accountFilter: buildMonitorAccountFilterView(characters),
      loginSummary: computeMonitorAccountsSummary(characters),
      autoRevive: { ...monitorAutoReviveState },
      hitReturn: localOnly ? undefined : buildHitReturnView(characters, now),
      sustainedMode: localOnly ? undefined : buildSustainedModeView(characters, now),
      charSpots: localOnly ? undefined : buildCharSpotsView(characters, now),
      humanProfile: (() => {
        const curP = MONITOR_HUMAN_PROFILES[monitorHumanProfileState.profile] || MONITOR_HUMAN_PROFILES.natural;
        const pol = sanitizeMonitorHumanPolicy(monitorHumanProfileState.policy);
        const onlineCtrl = characters.filter(c => c && c.online && !c.stale && c.controlCapable && !c.basicOnly);
        let syncedCnt = 0, mismatchedCnt = 0, offClientCnt = 0, totalBreaks = 0, breakingNow = 0;
        const mismatchedNames = [];
        const personas = [];
        const ipMap = new Map();
        for (const c of onlineCtrl) {
          const cp = String(c.squadHumanProfile || '').trim();
          const cName = stripRemoteCharTag(c.charName || c.tabId);
          const subDrift = curP.id !== 'off' && (
            (typeof c.humanAutoBreakOn === 'boolean' && c.humanAutoBreakOn !== pol.humanAutoBreakOn) ||
            (typeof c.humanThresholdDriftOn === 'boolean' && c.humanThresholdDriftOn !== pol.humanThresholdDriftOn) ||
            (typeof c.humanPostKillJitterOn === 'boolean' && c.humanPostKillJitterOn !== pol.humanPostKillJitterOn)
          );
          if (cp === curP.id && !subDrift) syncedCnt++;
          else if (cp) {
            mismatchedCnt++;
            if (cp === 'off' && curP.id !== 'off') offClientCnt++;
            if (mismatchedNames.length < 8) mismatchedNames.push(cName);
          }
          const hp = Number(c.humanPersona);
          if (Number.isFinite(hp) && hp > 0.5) personas.push(hp);
          totalBreaks += Math.max(0, Math.round(Number(c.humanBreaks) || 0));
          if (c.humanBreaking) breakingNow++;
          const ip = String(c.rawPublicIp || c.publicIp || '').trim();
          if (ip) {
            let arr = ipMap.get(ip);
            if (!arr) { arr = []; ipMap.set(ip, arr); }
            arr.push(cName);
          }
        }
        const ipGroups = [...ipMap.entries()]
          .filter(([, arr]) => arr.length >= 2)
          .sort((a, b) => b[1].length - a[1].length)
          .slice(0, 8)
          .map(([ip, arr]) => ({
            ipMasked: maskPublicIpForAudit(ip),
            count: arr.length,
            chars: arr.slice(0, 8)
          }));
        const sharedIpGroups = ipGroups.length;
        const baseScore = curP.id === 'off' ? 18 : (curP.id === 'fast' ? 68 : (curP.id === 'natural' ? 88 : (curP.id === 'relaxed' ? 94 : 98)));
        const syncPenalty = onlineCtrl.length > 0 ? Math.min(18, Math.round((mismatchedCnt / onlineCtrl.length) * 18)) : 0;
        const ipRiskPenalty = (sharedIpGroups > 0 && (!pol.strictSameIp || curP.id === 'off')) ? 12 : 0;
        const loopPenalty = (curP.id !== 'off' && !pol.humanizeAutoLoops) ? 5 : 0;
        const stackPenalty = (curP.id !== 'off' && !pol.antiStackCoords && onlineCtrl.length >= 2) ? 3 : 0;
        const divBonus = personas.length >= 2 && (Math.max(...personas) - Math.min(...personas)) >= 0.08 ? 2 : 0;
        const bonusEnhanced = (curP.id !== 'off' && pol.strictSameIp && pol.antiStackCoords && pol.humanizeAutoLoops && pol.autoSyncClients) ? 2 : 0;
        const score = Math.max(0, Math.min(100, baseScore - syncPenalty - ipRiskPenalty - loopPenalty - stackPenalty + divBonus + bonusEnhanced));
        const risks = [];
        if (curP.id === 'off') risks.push({ level: 'err', msg: '全域擬人錯峰已關閉，多帳號同時下令極易產生同步特徵' });
        if (offClientCnt > 0) risks.push({ level: 'err', msg: `有 ${offClientCnt} 隻在線角色分頁關閉了客戶端擬人模式` });
        if (mismatchedCnt > 0) risks.push({ level: 'warn', msg: `有 ${mismatchedCnt} 隻分頁擬人節奏或子開關與主控不同步（${mismatchedNames.slice(0, 4).join('、')}${mismatchedNames.length > 4 ? '…' : ''}）` });
        if (sharedIpGroups > 0 && !pol.strictSameIp) risks.push({ level: 'warn', msg: `偵測到 ${sharedIpGroups} 組共用出口 IP，但未開啟「同 IP 嚴格防撞」` });
        if (curP.id !== 'off' && !pol.humanizeAutoLoops) risks.push({ level: 'warn', msg: '背景自動引擎（復活／打飛回掛／組隊／補登）尚未啟用擬人節奏' });
        if (curP.id !== 'off' && !pol.antiStackCoords && onlineCtrl.length >= 2) risks.push({ level: 'info', msg: '群體前往防疊點座標散開未開啟，多隻角色會走往完全相同座標' });
        return {
          profile: curP.id,
          label: curP.label,
          updatedAt: monitorHumanProfileState.updatedAt || 0,
          sameIpGapMs: pol.strictSameIp ? (curP.sameIpGapMs || 0) : 0,
          circadianMult: getHumanCircadianMult(now),
          score,
          onlineCount: onlineCtrl.length,
          syncedCount: syncedCnt,
          mismatchedCount: mismatchedCnt,
          mismatchedNames,
          sharedIpGroups,
          ipGroups,
          totalBreaks,
          breakingNow,
          personaMin: personas.length ? Math.round(Math.min(...personas) * 100) / 100 : 1,
          personaMax: personas.length ? Math.round(Math.max(...personas) * 100) / 100 : 1,
          policy: pol,
          risks,
          audit: {
            startedAt: monitorHumanAudit.startedAt,
            totalDispatches: monitorHumanAudit.totalDispatches,
            ipCollisionsAvoided: monitorHumanAudit.ipCollisionsAvoided,
            tabCooldownPads: monitorHumanAudit.tabCooldownPads,
            antiStackApplied: monitorHumanAudit.antiStackApplied,
            autoSyncedTabs: monitorHumanAudit.autoSyncedTabs,
            autoLoopHumanized: monitorHumanAudit.autoLoopHumanized,
            lastAutoSyncAt: monitorHumanAudit.lastAutoSyncAt,
            recentDispatches: monitorHumanAudit.recentDispatches.slice(0, 10)
          }
        };
      })(),
      autoParty: buildAutoPartyView(characters),
      followChar: buildFollowCharView(characters, now),
      moveAll: localOnly ? undefined : buildMoveAllView(characters, now),
      treasureAlerts: (() => {
        if (!localOnly) { try { scanTreasureDropsFromChars(characters, now); } catch (_) {} }
        return localOnly ? undefined : buildTreasureAlertsView();
      })(),
      attackerBlacklist: localOnly ? undefined : buildAttackerBlacklistView(),
      aiControl: (() => {
        if (!localOnly && (now - (aiQuickCache.at || 0)) >= 4000) {
          try {
            const pseudoSnap = { characters, summary: { totalGold, totalGold10m, totalGoldPerHour, totalGoldNet10m, totalGoldNetPerHour, totalKills10m }, loginSummary: computeMonitorAccountsSummary(characters), deviceIpAudit, petCatalog, serverStats: { serverVersion: snap ? snap.version : 'unknown', remoteNodes: remoteNodesSummary } };
            const adv = buildAiFleetAdvisor(pseudoSnap);
            const q = aiEngine.analyzeFleetQuery('', pseudoSnap, { advisor: adv });
            aiQuickCache = { at: now, advisorCount: adv.length, healthScore: q.healthScore, healthGrade: q.grade };
          } catch (_) {}
        }
        return {
          busy: aiBusy,
          provider: monitorAiConfig.provider,
          autoExecute: monitorAiConfig.autoExecute,
          activeCount: characters.filter(c => c && c.aiExecStage).length,
          autopilotEnabled: !!aiAutopilot.enabled,
          autopilotDryRun: !!aiAutopilot.dryRun,
          advisorCount: aiQuickCache.advisorCount,
          healthScore: aiQuickCache.healthScore,
          healthGrade: aiQuickCache.healthGrade
        };
      })()
    };
  };

  const resolveAutoPartyContext = (allChars) => {
    const list = Array.isArray(allChars) ? allChars : [];
    const visSet = monitorAccountFilter.enabled ? new Set((monitorAccountFilter.keys || []).map(x => String(x || '').trim()).filter(Boolean)) : null;
    const visible = visSet ? list.filter(c => visSet.has(String(c?.charKey || c?.tabId || '').trim())) : list;
    const wantKey = String(monitorAutoParty.leaderCharKey || 'auto').trim();
    const isOtherPartyMember = (c) => !!(c && c.inParty && !c.partyIsLeader);
    const isLeaderReady = (c) => !!(c && c.online && c.inWorld && !c.stale && !c.dead && !c.reconnecting && !c.pkEnabled && !c.manualTakeover && c.controlCapable && !c.basicOnly && !isOtherPartyMember(c));
    const isMemberEligible = (c) => !!(c && c.online && c.inWorld && !c.stale && !c.dead && !c.reconnecting && !c.pkEnabled && !c.manualTakeover && c.controlCapable && !c.basicOnly && !c.inParty && !c.tripStage && !c.deathReturnStage && !c.groupHuntStage && !c.followCharStage && !c.groupFindStage && !c.aiExecStage && !c.marketRunActive && !c.newbieAutoActive && !(c.pathHuntStage && c.pathHuntStage !== 'idle' && c.pathHuntStage !== 'armed'));
    const partyCountOf = (c) => c ? (c.inParty ? Math.max(1, Math.min(8, Number(c.partyCount) || 1)) : 1) : 0;

    if (wantKey && wantKey !== 'auto') {
      const leader = visible.find(c => c && (c.charKey === wantKey || c.tabId === wantKey))
        || list.find(c => c && (c.charKey === wantKey || c.tabId === wantKey))
        || null;
      const leaderIsOtherPartyMember = isOtherPartyMember(leader);
      const leaderReady = isLeaderReady(leader);
      const leaderSrv = leader ? String(leader.server || 's2') : '';
      const leaderPartyCount = partyCountOf(leader);
      const sameSrvMembers = leader
        ? visible.filter(c => c && c.tabId !== leader.tabId && c.charKey !== leader.charKey && String(c.server || 's2') === leaderSrv)
        : [];
      const needJoin = sameSrvMembers.filter(isMemberEligible);
      const seeking = sameSrvMembers.filter(c => !!c.autoPartyStage);
      const inPartyCount = sameSrvMembers.filter(c => c.inParty).length + (leader && leader.inParty ? 1 : 0);
      const groups = leader ? [{
        leader,
        leaderIsOtherPartyMember,
        leaderReady,
        server: leaderSrv,
        channel: Math.max(0, Number(leader.squadChannel) || 0),
        partyCount: leaderPartyCount,
        slotsLeft: Math.max(0, 8 - leaderPartyCount),
        sameSrvMembers,
        needJoin,
        seeking
      }] : [];
      return {
        visible,
        leader,
        leaderIsOtherPartyMember,
        leaderReady,
        leaderSrv,
        leaderPartyCount,
        sameSrvMembers,
        needJoin,
        seeking,
        inPartyCount,
        groups,
        anyRecruitOpen: !!(leader && leader.partyRecruitOpen),
        isMultiMode: false
      };
    }

    // Auto-detect mode: discover leaders per server & squad channel (supports multi-server / multi-squad)
    const leaderList = [];
    const leaderIdSet = new Set();
    const leaderKeySet = new Set();
    const hasSquadLeaderOnSrvCh = new Set();
    const hasSquadLeaderOnSrv = new Set();
    const addLeader = (c) => {
      if (!c) return;
      const tid = String(c.tabId || '').trim();
      const ck = String(c.charKey || '').trim();
      if ((tid && leaderIdSet.has(tid)) || (ck && leaderKeySet.has(ck))) return;
      if (tid) leaderIdSet.add(tid);
      if (ck) leaderKeySet.add(ck);
      leaderList.push(c);
    };
    for (const c of visible) {
      if (!c || c.squadRole !== 'leader') continue;
      const srv = String(c.server || 's2');
      const ch = Math.max(0, Number(c.squadChannel) || 0);
      hasSquadLeaderOnSrv.add(srv);
      if (ch > 0) hasSquadLeaderOnSrvCh.add(srv + ':' + ch);
      addLeader(c);
    }
    for (const c of visible) {
      if (!c || !c.partyIsLeader || !isLeaderReady(c)) continue;
      if (c.squadRole === 'member') continue;
      const srv = String(c.server || 's2');
      const ch = Math.max(0, Number(c.squadChannel) || 0);
      if (ch > 0 && hasSquadLeaderOnSrvCh.has(srv + ':' + ch)) continue;
      if (ch === 0 && hasSquadLeaderOnSrv.has(srv)) continue;
      addLeader(c);
    }

    leaderList.sort((a, b) => {
      const ra = isLeaderReady(a) ? 0 : 1;
      const rb = isLeaderReady(b) ? 0 : 1;
      const sa = a.squadRole === 'leader' ? 0 : 1;
      const sb = b.squadRole === 'leader' ? 0 : 1;
      return ra - rb ||
        String(a.server || 's2').localeCompare(String(b.server || 's2')) ||
        (Number(a.squadChannel) || 99) - (Number(b.squadChannel) || 99) ||
        sa - sb ||
        String(a.charName || '').localeCompare(String(b.charName || ''), 'zh-Hant');
    });

    const groups = leaderList.map(leader => {
      const partyCount = partyCountOf(leader);
      return {
        leader,
        leaderIsOtherPartyMember: isOtherPartyMember(leader),
        leaderReady: isLeaderReady(leader),
        server: String(leader.server || 's2'),
        channel: Math.max(0, Number(leader.squadChannel) || 0),
        partyCount,
        slotsLeft: Math.max(0, 8 - partyCount),
        assignedCount: partyCount,
        sameSrvMembers: [],
        needJoin: [],
        seeking: []
      };
    });

    const isAnyLeader = (c) => {
      if (!c) return false;
      const tid = String(c.tabId || '').trim();
      const ck = String(c.charKey || '').trim();
      return (tid && leaderIdSet.has(tid)) || (ck && leaderKeySet.has(ck));
    };

    const nonLeaders = visible.filter(c => c && !isAnyLeader(c));
    for (const c of nonLeaders) {
      const srv = String(c.server || 's2');
      const ch = (c.squadRole && c.squadRole !== 'off') ? Math.max(0, Number(c.squadChannel) || 0) : 0;
      const srvGroups = groups.filter(g => g.server === srv);
      if (!srvGroups.length) continue;
      const readySrvGroups = srvGroups.filter(g => g.leaderReady);

      let targetGroup = null;
      if (isMemberEligible(c)) {
        if (ch > 0) {
          targetGroup = readySrvGroups.find(g => g.channel === ch && g.assignedCount < 8) || null;
        }
        if (!targetGroup) {
          targetGroup = readySrvGroups
            .filter(g => g.assignedCount < 8)
            .sort((a, b) => ((a.channel === ch ? 0 : 1) - (b.channel === ch ? 0 : 1)) || (a.assignedCount - b.assignedCount))[0] || null;
        }
        if (!targetGroup) {
          targetGroup = (ch > 0 ? srvGroups.find(g => g.channel === ch) : null) || readySrvGroups[0] || srvGroups[0];
        }
        targetGroup.sameSrvMembers.push(c);
        targetGroup.needJoin.push(c);
        if (targetGroup.leaderReady && targetGroup.assignedCount < 8) targetGroup.assignedCount++;
        if (c.autoPartyStage) targetGroup.seeking.push(c);
      } else {
        targetGroup = (ch > 0 ? srvGroups.find(g => g.channel === ch) : null) || readySrvGroups[0] || srvGroups[0];
        targetGroup.sameSrvMembers.push(c);
        if (c.autoPartyStage) targetGroup.seeking.push(c);
      }
    }

    const readyGroups = groups.filter(g => g.leaderReady);
    const primary = readyGroups[0] || groups[0] || null;
    const allNeedJoin = groups.flatMap(g => g.needJoin);
    const allSeeking = groups.flatMap(g => g.seeking);
    const allSameSrv = groups.flatMap(g => g.sameSrvMembers);
    const inPartyCount = visible.filter(c => c && c.inParty).length;
    return {
      visible,
      leader: primary ? primary.leader : null,
      leaderIsOtherPartyMember: !readyGroups.length && groups.length > 0 && groups.every(g => g.leaderIsOtherPartyMember),
      leaderReady: readyGroups.length > 0,
      leaderSrv: primary ? primary.server : '',
      leaderPartyCount: primary ? primary.partyCount : 0,
      sameSrvMembers: allSameSrv,
      needJoin: allNeedJoin,
      seeking: allSeeking,
      inPartyCount,
      groups,
      anyRecruitOpen: groups.some(g => g.leader && g.leader.partyRecruitOpen),
      isMultiMode: groups.length > 1
    };
  };

  const buildAutoPartyView = (allChars) => {
    const ctx = resolveAutoPartyContext(allChars);
    const lName = ctx.leader ? stripRemoteCharTag(ctx.leader.charName) : '';
    const readyGroups = ctx.groups.filter(g => g.leaderReady);
    const recruitTag = ctx.anyRecruitOpen ? ' · 📡招募中' : '';
    let otherPartyCount = 0;
    for (const g of readyGroups) {
      const ldr = g.leader;
      const ldrId = Number(ldr?.charId) || 0;
      const ldrNm = stripRemoteCharTag(ldr?.charName || '');
      for (const c of (g.sameSrvMembers || [])) {
        if (!c || !c.online || !c.inWorld || c.stale || !c.inParty) continue;
        const cLdrId = Number(c.partyLeaderId) || 0;
        const cLdrNm = stripRemoteCharTag(c.partyLeaderName || '');
        const inWrong = !ldr.inParty ||
          (ldrId > 0 && cLdrId > 0 && cLdrId !== ldrId) ||
          (ldrNm && cLdrNm && cLdrNm !== ldrNm);
        if (inWrong) otherPartyCount++;
      }
    }
    const otherPtTag = otherPartyCount > 0 ? (' · ⚠' + otherPartyCount + '隻在別隊') : '';
    let statusText = '';
    if (!ctx.leader) {
      statusText = monitorAutoParty.enabled ? '⚠ 等待選擇／偵測組隊隊長' : '未選擇隊長';
    } else if (ctx.leaderIsOtherPartyMember) {
      statusText = '⚠ 「' + lName + '」在他人隊伍中（非遊戲隊長），無法發起招募／邀請';
    } else if (!ctx.leaderReady) {
      statusText = '⚠ 隊長「' + lName + '」目前離線／未就緒';
    } else if (readyGroups.length > 1) {
      const brief = readyGroups.slice(0, 3).map(g => '👑' + stripRemoteCharTag(g.leader.charName) + '(' + g.partyCount + '/8)').join(' · ') + (readyGroups.length > 3 ? (' +' + (readyGroups.length - 3)) : '');
      const allFull = readyGroups.every(g => g.partyCount >= 8);
      if (allFull) {
        statusText = '👑 ' + readyGroups.length + ' 隊皆已滿員 · ' + brief;
      } else if (!monitorAutoParty.enabled) {
        statusText = '⏸ 未啟用 · ' + brief + (ctx.needJoin.length > 0 ? (' · ' + ctx.needJoin.length + '隻未組') : ' · 全員已組') + otherPtTag;
      } else if (ctx.seeking.length > 0) {
        statusText = '🤝 尋隊中 ' + ctx.seeking.length + ' 隻 → ' + brief + recruitTag + otherPtTag;
      } else if (ctx.needJoin.length > 0) {
        statusText = '🔍 偵測 ' + ctx.needJoin.length + ' 隻未組 → ' + brief + recruitTag + otherPtTag;
      } else {
        statusText = '✅ ' + readyGroups.length + ' 隊全員已組 · ' + brief + recruitTag + otherPtTag;
      }
    } else if (ctx.leaderPartyCount >= 8) {
      statusText = '👑 隊長「' + lName + '」隊伍已滿 (8/8)' + recruitTag + otherPtTag;
    } else if (!monitorAutoParty.enabled) {
      statusText = '⏸ 未啟用 · 隊長「' + lName + '」(' + ctx.leaderPartyCount + '/8)' + (ctx.needJoin.length > 0 ? (' · ' + ctx.needJoin.length + '隻未組隊') : ' · 全員已組') + recruitTag + otherPtTag;
    } else if (ctx.seeking.length > 0) {
      statusText = '🤝 尋隊中 ' + ctx.seeking.length + ' 隻 → 👑 ' + lName + ' (' + ctx.leaderPartyCount + '/8)' + recruitTag + otherPtTag;
    } else if (ctx.needJoin.length > 0) {
      statusText = '🔍 偵測 ' + ctx.needJoin.length + ' 隻未組隊 → 👑 ' + lName + ' (' + ctx.leaderPartyCount + '/8)' + recruitTag + otherPtTag;
    } else {
      statusText = '✅ 全員已組隊 · 👑 ' + lName + ' (' + ctx.leaderPartyCount + '/8)' + recruitTag + otherPtTag;
    }
    return {
      enabled: !!monitorAutoParty.enabled,
      leaderCharKey: monitorAutoParty.leaderCharKey || 'auto',
      resolvedLeaderKey: ctx.leader ? String(ctx.leader.charKey || ctx.leader.tabId || '') : '',
      resolvedLeaderName: lName,
      resolvedLeaderDisplay: ctx.leader ? String(ctx.leader.charName || lName) : '',
      resolvedLeaderServer: ctx.leaderSrv,
      leaderCount: readyGroups.length,
      leaderReady: ctx.leaderReady,
      leaderPartyCount: ctx.leaderPartyCount,
      leaderRecruitOpen: !!ctx.anyRecruitOpen,
      preferRecruit: monitorAutoParty.preferRecruit !== false,
      autoCloseRecruit: monitorAutoParty.autoCloseRecruit !== false,
      resumeAutoAfterJoin: monitorAutoParty.resumeAutoAfterJoin !== false,
      needJoinCount: ctx.needJoin.length,
      seekingCount: ctx.seeking.length,
      otherPartyCount,
      groups: ctx.groups.map(g => ({
        leaderKey: String(g.leader.charKey || g.leader.tabId || ''),
        leaderName: stripRemoteCharTag(g.leader.charName),
        server: g.server,
        channel: g.channel,
        ready: g.leaderReady,
        partyCount: g.partyCount,
        recruitOpen: !!(g.leader && g.leader.partyRecruitOpen),
        needJoinCount: g.needJoin.length,
        seekingCount: g.seeking.length
      })),
      statusText,
      lastNote: autoPartyLastNote,
      updatedAt: monitorAutoParty.updatedAt || 0
    };
  };

  const maybeCloseTrackedRecruit = async (g, now) => {
    if (monitorAutoParty.autoCloseRecruit === false) return false;
    const leader = g?.leader;
    if (!leader || !autoPartyRecruitOpenedByUs.has(leader.tabId)) return false;
    const openedAt = autoPartyRecruitOpenedByUs.get(leader.tabId) || 0;
    if (!leader.partyRecruitOpen) {
      if ((now - openedAt) >= 8000) autoPartyRecruitOpenedByUs.delete(leader.tabId);
      return false;
    }
    const isFull = g.slotsLeft <= 0;
    const allDone = g.needJoin.length === 0 && g.seeking.length === 0 && (now - openedAt) >= 4500;
    const oneShotExpired = !monitorAutoParty.enabled && g.seeking.length === 0 && (now - openedAt) >= 25000;
    if (!isFull && !allDone && !oneShotExpired) return false;
    try {
      const cr = await dispatchMonitorControl({
        action: 'auto-party-leader',
        targets: [leader.tabId],
        payload: { action: 'disable-recruit' },
        skipPk: true,
        humanStagger: false
      });
      if (cr?.ok && cr.dispatchedCount > 0) {
        autoPartyRecruitOpenedByUs.delete(leader.tabId);
        return true;
      }
    } catch (_) {}
    return false;
  };

  const sweepAutoPartyRecruitClose = async () => {
    if (autoPartyRunning || monitorAutoParty.autoCloseRecruit === false || autoPartyRecruitOpenedByUs.size === 0) return;
    autoPartyRunning = true;
    const mySeq = ++autoPartyRunSeq;
    const now = Date.now();
    try {
      const snap = buildMonitorSnapshot(now);
      const chars = snap.characters || [];
      const ctx = resolveAutoPartyContext(chars);
      let closed = 0;
      const handledTabs = new Set();
      for (const g of ctx.groups) {
        if (!g?.leader) continue;
        handledTabs.add(g.leader.tabId);
        if (await maybeCloseTrackedRecruit(g, now)) closed++;
      }
      for (const [tid, openedAt] of [...autoPartyRecruitOpenedByUs]) {
        if (handledTabs.has(tid)) continue;
        const c = chars.find(x => x && x.tabId === tid);
        if (!c || !c.online || !c.controlCapable || c.basicOnly) {
          if ((now - openedAt) >= 15000) autoPartyRecruitOpenedByUs.delete(tid);
          continue;
        }
        if (!c.partyRecruitOpen) {
          if ((now - openedAt) >= 8000) autoPartyRecruitOpenedByUs.delete(tid);
          continue;
        }
        if ((now - openedAt) >= 25000) {
          try {
            const cr = await dispatchMonitorControl({
              action: 'auto-party-leader',
              targets: [tid],
              payload: { action: 'disable-recruit' },
              skipPk: true,
              humanStagger: false
            });
            if (cr?.ok && cr.dispatchedCount > 0) {
              autoPartyRecruitOpenedByUs.delete(tid);
              closed++;
            }
          } catch (_) {}
        }
      }
      if (closed > 0) {
        autoPartyLastNote = '🔒 已自動關閉 ' + closed + ' 位隊長的自由招募（滿隊／全員已組）';
        scheduleMonitorBroadcast(true);
      }
    } finally {
      if (mySeq === autoPartyRunSeq) autoPartyRunning = false;
    }
  };

  const runAutoPartyCoordinator = async (opts = {}) => {
    const forceNow = !!opts?.forceNow;
    const memberKeys = Array.isArray(opts?.memberKeys) && opts.memberKeys.length ? new Set(opts.memberKeys.map(x => String(x || '').trim()).filter(Boolean)) : null;
    if (autoPartyRunning) {
      if (!forceNow) return { ok: true, busy: true };
      for (let w = 0; w < 15 && autoPartyRunning; w++) await new Promise(r => setTimeout(r, 100));
      if (autoPartyRunning) return { ok: true, busy: true, msg: '自動組隊協調器忙碌中，請稍候再試' };
    }
    autoPartyRunning = true;
    const mySeq = ++autoPartyRunSeq;
    const now = Date.now();
    autoPartyLastRunAt = now;
    try {
      const snap = buildMonitorSnapshot(now);
      const allChars = snap.characters || [];
      const ctx = resolveAutoPartyContext(allChars);
      if (!ctx.groups.length || !ctx.leader) {
        autoPartyLastNote = '尚未指定或偵測到可用隊長';
        return { ok: false, error: 'NO_LEADER', msg: autoPartyLastNote, autoParty: buildAutoPartyView(allChars) };
      }
      if (ctx.leaderIsOtherPartyMember) {
        autoPartyLastNote = '「' + stripRemoteCharTag(ctx.leader.charName) + '」目前在他人隊伍中（非遊戲隊長），無法發起招募／邀請';
        return { ok: false, error: 'LEADER_NOT_PARTY_LEADER', msg: autoPartyLastNote, autoParty: buildAutoPartyView(allChars) };
      }
      const readyGroups = ctx.groups.filter(g => g.leaderReady);
      if (!readyGroups.length) {
        autoPartyLastNote = '隊長「' + stripRemoteCharTag(ctx.leader.charName) + '」目前離線、死亡、PK中或未就緒';
        return { ok: false, error: 'LEADER_NOT_READY', msg: autoPartyLastNote, autoParty: buildAutoPartyView(allChars) };
      }

      const preferRecruit = monitorAutoParty.preferRecruit !== false;
      const resumeAutoAfterJoin = monitorAutoParty.resumeAutoAfterJoin !== false;
      let totalEnabledRecruit = 0;
      let totalClosedRecruit = 0;
      let totalDispatchedInvite = 0;
      let totalDispatchedJoin = 0;
      let totalCandidates = 0;
      let totalSelected = 0;
      const groupNotes = [];

      for (const g of readyGroups) {
        const leader = g.leader;
        const rawLeaderName = stripRemoteCharTag(leader.charName);
        const leaderCharId = Math.round(Number(leader.charId) || 0);
        const slotsLeft = g.slotsLeft;

        // Auto-close recruit we opened once the squad is full or everyone joined
        if (await maybeCloseTrackedRecruit(g, now)) {
          totalClosedRecruit++;
          groupNotes.push('👑 ' + rawLeaderName + '：🔒自動關招募' + (slotsLeft <= 0 ? '(8/8)' : '(全員入隊)'));
        }
        if (slotsLeft <= 0) continue;

        let candidates = g.needJoin;
        if (memberKeys) {
          candidates = candidates.filter(c => memberKeys.has(String(c.tabId || '')) || memberKeys.has(String(c.charKey || '')));
        }
        totalCandidates += candidates.length;
        if (!candidates.length) continue;

        const selected = candidates.slice(0, slotsLeft);
        totalSelected += selected.length;

        // When preferRecruit is enabled (and leaderCharId > 0), prefer 1-packet recruitJoin for ALL ungrouped members
        // (even within 6 tiles!) to avoid telemetry-lag distance drift & solo invite races. Only use near-invite when
        // preferRecruit is OFF, or when a member has already fallen back into wait-invite right beside the leader.
        const useRecruitFirst = !!(preferRecruit && leaderCharId > 0);
        let hasRecruitCandidate = false;
        const memberMeta = selected.map(c => {
          const sameMap = (c.mapId != null && leader.mapId != null && Number(c.mapId) === Number(leader.mapId));
          const dist = (sameMap && c.x != null && c.y != null && leader.x != null && leader.y != null)
            ? Math.max(Math.abs(Number(c.x) - Number(leader.x)), Math.abs(Number(c.y) - Number(leader.y)))
            : Infinity;
          const waitingBesideLeader = c.autoPartyStage === 'wait-invite' && sameMap && dist <= 6 && Number(c.charId) > 0;
          const directNearInvite = !useRecruitFirst && sameMap && dist <= 4 && Number(c.charId) > 0;
          const isAdjacent = waitingBesideLeader || directNearInvite;
          if (!isAdjacent && useRecruitFirst) hasRecruitCandidate = true;
          return { c, sameMap, dist, isAdjacent };
        });

        let enabledRecruit = false;
        const lastRecruitAt = autoPartyLeaderRecruitAt.get(leader.tabId) || 0;
        const needOpenRecruit = useRecruitFirst && hasRecruitCandidate && (
          (!leader.partyRecruitOpen && (forceNow || (now - lastRecruitAt) >= 8000)) ||
          (leader.partyRecruitOpen && (now - lastRecruitAt) >= 18000)
        );
        if (needOpenRecruit) {
          autoPartyLeaderRecruitAt.set(leader.tabId, now);
          try {
            const rr = await dispatchMonitorControl({
              action: 'auto-party-leader',
              targets: [leader.tabId],
              payload: { action: 'enable-recruit' },
              skipPk: true,
              humanStagger: false
            });
            if (rr?.ok && rr.dispatchedCount > 0) {
              enabledRecruit = true;
              totalEnabledRecruit++;
              autoPartyRecruitOpenedByUs.set(leader.tabId, now);
            }
          } catch (_) {}
        }

        const joinTargets = [];
        const adjacentMembers = [];
        for (const m of memberMeta) {
          const { c, sameMap, dist, isAdjacent } = m;
          if (isAdjacent) {
            const lastInv = autoPartyLeaderInviteAt.get(c.tabId) || 0;
            if (forceNow || (now - lastInv) >= 6000) {
              adjacentMembers.push(c);
            }
            continue;
          }
          const lastMem = autoPartyMemberLastAt.get(c.tabId) || 0;
          // If member is stuck waiting for invite after leader moved/teleported away, push updated coords promptly
          const waitInviteStale = c.autoPartyStage === 'wait-invite' && (!sameMap || dist > 6);
          if (waitInviteStale) {
            if (!forceNow && (now - lastMem) < 2500) continue;
          } else {
            const activelyMoving = !!c.autoPartyStage && ['warp', 'toi-warp', 'toi-climb', 'walk', 'recruit-ask', 'recruit-wait'].includes(c.autoPartyStage);
            if (!forceNow && activelyMoving && (now - lastMem) < 12000) continue;
            if (!forceNow && (now - lastMem) < 10000) continue;
          }
          joinTargets.push(c.tabId);
          autoPartyMemberLastAt.set(c.tabId, now);
        }

        let dispatchedInvite = 0;
        const apProf = resolveHumanProfileCfg(null);
        const apPol = sanitizeMonitorHumanPolicy(monitorHumanProfileState.policy);
        const apHumanOn = apPol.humanizeAutoLoops && apProf.id !== 'off';
        if (adjacentMembers.length) {
          if (apHumanOn && adjacentMembers.length >= 2) {
            for (let i = adjacentMembers.length - 1; i > 0; i--) {
              const j = Math.floor(Math.random() * (i + 1));
              const tmp = adjacentMembers[i]; adjacentMembers[i] = adjacentMembers[j]; adjacentMembers[j] = tmp;
            }
          }
          const armIds = adjacentMembers.map(c => c.tabId);
          try {
            await dispatchMonitorControl({
              action: 'auto-party-join',
              targets: armIds,
              payload: { armOnly: true, leaderCharId, leaderName: rawLeaderName },
              skipPk: true,
              humanStagger: apHumanOn
            });
          } catch (_) {}
          const soloGapBase = leader.inParty ? 1450 : 2800;
          const multAp = apHumanOn ? Math.max(0.7, Math.min(1.85, apProf.mult || 1)) : 1;
          let cumInvMs = apHumanOn ? Math.round(sampleHumanStep(850, 1750, 0.18) * multAp) : 650;
          for (let idx = 0; idx < adjacentMembers.length; idx++) {
            const c = adjacentMembers[idx];
            if (idx > 0) {
              cumInvMs += apHumanOn
                ? sampleHumanStep(Math.round(soloGapBase * 0.85 * multAp), Math.round(soloGapBase * 1.45 * multAp), Math.min(0.26, apProf.pauseProb || 0.16))
                : Math.round(soloGapBase + Math.random() * 350);
            }
            const inviteDelayMs = Math.round(cumInvMs);
            // Record scheduled execution time so cooldown (6s) is enforced AFTER the staggered invite actually fires
            autoPartyLeaderInviteAt.set(c.tabId, now + inviteDelayMs);
            try {
              const ir = await dispatchMonitorControl({
                action: 'auto-party-leader',
                targets: [leader.tabId],
                payload: { action: 'invite', targetCharId: Number(c.charId), targetName: stripRemoteCharTag(c.charName), inviteDelayMs },
                skipPk: true,
                humanStagger: false
              });
              if (ir?.ok && ir.dispatchedCount > 0) dispatchedInvite++;
            } catch (_) {}
          }
          if (apHumanOn && dispatchedInvite > 0) monitorHumanAudit.autoLoopHumanized++;
          totalDispatchedInvite += dispatchedInvite;
        }

        let dispatchedJoin = 0;
        if (joinTargets.length) {
          const justEnabledRecruit = !!(enabledRecruit && !leader.partyRecruitOpen);
          const recruitWaitMs = justEnabledRecruit
            ? (apHumanOn ? Math.round(sampleHumanStep(1650, 3100, 0.18) * Math.max(0.75, Math.min(1.6, apProf.mult || 1))) : 1350)
            : 0;
          const jr = await dispatchMonitorControl({
            action: 'auto-party-join',
            targets: joinTargets,
            payload: {
              leaderCharKey: leader.charKey,
              leaderTabId: leader.tabId,
              leaderCharId,
              leaderName: rawLeaderName,
              leaderMapId: leader.mapId,
              leaderX: leader.x,
              leaderY: leader.y,
              leaderRecruitOpen: !!(leader.partyRecruitOpen || enabledRecruit),
              justEnabledRecruit,
              recruitWaitMs,
              preferRecruit,
              resumeAutoAfterJoin
            },
            skipPk: true,
            humanStagger: true
          });
          if (jr?.ok) dispatchedJoin = Number(jr.dispatchedCount) || 0;
          if (apHumanOn && dispatchedJoin > 0) monitorHumanAudit.autoLoopHumanized++;
          totalDispatchedJoin += dispatchedJoin;
        }

        const gParts = [];
        if (enabledRecruit) gParts.push('開招募');
        if (dispatchedInvite > 0) gParts.push('近邀 ' + dispatchedInvite + ' 隻');
        if (dispatchedJoin > 0) gParts.push('尋隊 ' + dispatchedJoin + ' 隻');
        if (gParts.length) groupNotes.push('👑 ' + rawLeaderName + '：' + gParts.join(' · '));
      }

      // Periodically prune stale cooldown & recruit tracking entries so disconnected tabIds never linger
      if ((autoPartyMemberLastAt.size > 0 || autoPartyLeaderInviteAt.size > 0 || autoPartyLeaderRecruitAt.size > 0 || autoPartyRecruitOpenedByUs.size > 0) &&
          (autoPartyMemberLastAt.size > 200 || autoPartyLeaderInviteAt.size > 200 || autoPartyLeaderRecruitAt.size > 64 || (now - (runAutoPartyCoordinator._lastPruneAt || 0)) >= 60000)) {
        runAutoPartyCoordinator._lastPruneAt = now;
        const liveTabSet = new Set(allChars.map(c => c && c.tabId).filter(Boolean));
        for (const [k, ts] of autoPartyMemberLastAt) if (now - ts > 120000) autoPartyMemberLastAt.delete(k);
        for (const [k, ts] of autoPartyLeaderInviteAt) if (now - ts > 120000) autoPartyLeaderInviteAt.delete(k);
        for (const [k, ts] of autoPartyLeaderRecruitAt) if (now - ts > 120000) autoPartyLeaderRecruitAt.delete(k);
        for (const [k, ts] of autoPartyRecruitOpenedByUs) if (!liveTabSet.has(k) && (now - ts) > 30000) autoPartyRecruitOpenedByUs.delete(k);
      }

      const primaryName = stripRemoteCharTag(ctx.leader.charName);
      const allFull = readyGroups.every(g => g.slotsLeft <= 0);
      if (groupNotes.length) {
        autoPartyLastNote = groupNotes.join(' ｜ ');
        scheduleMonitorBroadcast(true);
      } else if (allFull) {
        autoPartyLastNote = readyGroups.length > 1 ? (readyGroups.length + ' 隊皆已滿員 (8/8)') : ('隊長「' + primaryName + '」隊伍已滿 (8/8)');
      } else if (totalCandidates === 0) {
        autoPartyLastNote = '同服目標帳號皆已在隊伍中（或暫時不可尋隊）';
      } else {
        autoPartyLastNote = '等待冷卻／成員尋隊中 (' + totalSelected + ' 隻)';
      }

      return {
        ok: true,
        full: allFull && totalCandidates === 0,
        leaderName: primaryName,
        leaderCount: readyGroups.length,
        enabledRecruit: totalEnabledRecruit > 0,
        closedRecruit: totalClosedRecruit,
        dispatchedInvite: totalDispatchedInvite,
        dispatchedJoin: totalDispatchedJoin,
        needJoinCount: totalCandidates,
        msg: autoPartyLastNote,
        autoParty: buildAutoPartyView(allChars)
      };
    } finally {
      if (mySeq === autoPartyRunSeq) autoPartyRunning = false;
    }
  };

  // Like slim snapshots, upstream bridges carry this host's events only.
  const broadcastMonitorWsText = (objOrStr, uiOnly = false) => {
    if (!monitorWsClients.size) return;
    const str = typeof objOrStr === 'string' ? objOrStr : JSON.stringify(objOrStr);
    const frame = wsEncodeFrame(0x1, Buffer.from(str, 'utf8'));
    for (const mc of [...monitorWsClients]) {
      if (uiOnly && mc.isBridge) continue;
      if (wsSendRawFrame(mc.socket, frame) === false) {
        monitorWsClients.delete(mc);
      }
    }
  };

  // One timer serves both UI and bridge clients. A client inside its rate
  // limit remains pending until it receives the last change in the burst.
  const nextMonitorPushAt = mc => (mc.lastSentAt || 0) + (mc.isBridge
    ? (mc.pending === 2 ? 160 : 480)
    : (mc.pending === 2 ? 140 : 360));
  const armMonitorPush = due => {
    if (!Number.isFinite(due) || (monitorPushTimer && monitorPushDueAt <= due)) return;
    if (monitorPushTimer) clearTimeout(monitorPushTimer);
    monitorPushDueAt = due;
    monitorPushTimer = setTimeout(() => {
      monitorPushTimer = null;
      broadcastMonitorSnapshotNow();
    }, Math.max(0, due - Date.now()));
  };
  const snapshotBlocked = socket => socket.writableNeedDrain || socket.writableLength > 262144;
  const clearSnapshotWait = mc => {
    if (!mc.snapshotWait) return;
    const { resume, timer } = mc.snapshotWait;
    mc.snapshotWait = null;
    clearTimeout(timer);
    mc.socket.removeListener('drain', resume);
  };
  // Hold one dirty flag, never a serialized frame or an uncommitted delta.
  // Control messages still use their normal non-droppable path.
  const deferSnapshot = mc => {
    const socket = mc.socket;
    mc.pending = Math.max(1, mc.pending || 0);
    if (mc.snapshotWait) return;
    const resume = () => {
      clearSnapshotWait(mc);
      if (monitorWsClients.has(mc) && !socket.destroyed && socket.writable && mc.pending) {
        armMonitorPush(nextMonitorPushAt(mc));
      }
    };
    const timer = setTimeout(() => {
      if (!monitorWsClients.has(mc) || !snapshotBlocked(socket)) return resume();
      clearSnapshotWait(mc);
      monitorWsClients.delete(mc);
      socket.destroy();
    }, 10000);
    timer.unref?.();
    mc.snapshotWait = { resume, timer };
    socket.once('drain', resume);
  };
  const sendSnapshotToClient = (mc, frame, now, pendingCommit = null) => {
    const r = wsSendRawFrame(mc.socket, frame, { droppable: true });
    if (r === true) {
      mc.lastSentAt = now;
      mc.pending = 0;
      if (pendingCommit) {
        if (pendingCommit.sentHeavy) mc.sentHeavy = pendingCommit.sentHeavy;
        if (pendingCommit.huntTpRev !== undefined) mc.huntTpRev = pendingCommit.huntTpRev;
        if (pendingCommit.bagCatRev !== undefined) mc.bagCatRev = pendingCommit.bagCatRev;
        if (pendingCommit.petCatRev !== undefined) mc.petCatRev = pendingCommit.petCatRev;
      }
      return true;
    }
    if (r === 'backpressure') {
      deferSnapshot(mc);
      return false;
    }
    monitorWsClients.delete(mc);
    return false;
  };

  const projectUiDeltaSnapshot = (fullSnap, mc) => {
    const curBagCatRev = buildMonitorSnapshot._bagCatRev || 0;
    const curPetCatRev = buildMonitorSnapshot._petCatRev || 0;
    const curHuntTpRev = buildMonitorSnapshot._tpRev || 0;
    const isInitial = (mc.bagCatRev ?? -1) < 0;
    const nextSent = new Map();
    const resolveHv = (c) => {
      const tid = String(c?.tabId || '');
      if (!tid) return null;
      if (c.remoteNodeId) {
        const ns = remoteNodeStates.get(c.remoteNodeId);
        const pfx = 'remote:' + c.remoteNodeId + ':';
        const rtid = tid.startsWith(pfx) ? tid.slice(pfx.length) : tid;
        return ns?.heavyRevByTab?.get(rtid) || null;
      }
      return monitorHeavyRevs.get(tid) || null;
    };
    const deltaChars = (fullSnap.characters || []).map(c => {
      const tid = String(c?.tabId || '');
      const hv = resolveHv(c);
      const curBag = hv ? (hv.bagRev || 0) : (c?.bagInv?.items?.length || 0);
      const curAuto = hv ? (hv.autoRev || 0) : (c?.nativeAuto ? 1 : 0);
      const curPet = hv ? (hv.petRev || 0) : (c?.petState ? 1 : 0);
      const curLoot = hv ? (hv.lootRev || 0) : (c?.autoLootCount || 0);
      const prev = (!isInitial && tid && mc.sentHeavy) ? mc.sentHeavy.get(tid) : null;
      if (tid) nextSent.set(tid, { epoch: hv?.epoch, bagRev: curBag, autoRev: curAuto, petRev: curPet, lootRev: curLoot });
      if (!prev || prev.epoch !== hv?.epoch) return c;
      let omit = 0;
      if (prev.bagRev === curBag) omit |= 1;
      if (prev.autoRev === curAuto) omit |= 2;
      if (prev.petRev === curPet) omit |= 4;
      if (prev.lootRev === curLoot) omit |= 8;
      if (omit === 0) return c;
      const slimC = { ...c, _omit: omit };
      if (omit & 1) delete slimC.bagInv;
      if (omit & 2) delete slimC.nativeAuto;
      if (omit & 4) delete slimC.petState;
      if (omit & 8) delete slimC.autoLootItems;
      return slimC;
    });
    const out = { ...fullSnap, delta: !isInitial, characters: deltaChars };
    if (!isInitial && mc.bagCatRev === curBagCatRev) delete out.bagCatalog;
    if (!isInitial && mc.petCatRev === curPetCatRev) delete out.petCatalog;
    if (!isInitial && mc.huntTpRev === curHuntTpRev) delete out.huntTeleports;
    return {
      snap: out,
      pendingCommit: {
        sentHeavy: nextSent,
        bagCatRev: curBagCatRev,
        petCatRev: curPetCatRev,
        huntTpRev: curHuntTpRev
      }
    };
  };

  const broadcastMonitorSnapshotNow = (opts = null) => {
    if (!monitorWsClients.size) return;
    const now = Date.now();
    const keepaliveOnly = !!(opts && opts.keepaliveOnly);
    let nextDue = Infinity;

    const uiFullClients = [];
    const uiDeltaClients = [];
    const bridgeClients = [];
    for (const mc of [...monitorWsClients]) {
      if (!mc.socket || mc.socket.destroyed || !mc.socket.writable || mc.socket.writableLength > 4194304) {
        clearSnapshotWait(mc);
        monitorWsClients.delete(mc);
        if (mc.socket?.writableLength > 4194304) mc.socket.destroy();
        continue;
      }
      if (keepaliveOnly) {
        if (now - (mc.lastSentAt || 0) < 1900) continue;
      } else {
        if (!mc.pending) continue;
        const due = nextMonitorPushAt(mc);
        if (now < due) {
          nextDue = Math.min(nextDue, due);
          continue;
        }
      }
      if (snapshotBlocked(mc.socket)) {
        deferSnapshot(mc);
        continue;
      }
      clearSnapshotWait(mc);
      if (mc.isBridge) {
        bridgeClients.push(mc);
      } else {
        if (mc.useDelta) uiDeltaClients.push(mc);
        else uiFullClients.push(mc);
      }
    }

    armMonitorPush(nextDue);
    if (uiFullClients.length > 0 || uiDeltaClients.length > 0) {
      const fullSnap = buildMonitorSnapshot(now);
      if (uiFullClients.length > 0) {
        const frame = wsEncodeFrame(0x1, Buffer.from(JSON.stringify({ type: 'snapshot', ...fullSnap }), 'utf8'));
        for (const mc of uiFullClients) sendSnapshotToClient(mc, frame, now);
      }
      for (const mc of uiDeltaClients) {
        const proj = projectUiDeltaSnapshot(fullSnap, mc);
        const frame = wsEncodeFrame(0x1, Buffer.from(JSON.stringify({ type: 'snapshot', ...proj.snap }), 'utf8'));
        sendSnapshotToClient(mc, frame, now, proj.pendingCommit);
      }
    }

    if (bridgeClients.length > 0) {
      for (const mc of bridgeClients) {
        const bOpts = { localOnly: true, bridge: true, delta: !!mc.useDelta, clientState: mc, pendingCommit: null };
        const snapObj = buildMonitorSnapshot(now, bOpts);
        const frame = wsEncodeFrame(0x1, Buffer.from(JSON.stringify({ type: 'snapshot', ...snapObj }), 'utf8'));
        sendSnapshotToClient(mc, frame, now, bOpts.pendingCommit);
      }
    }
  };

  const scheduleMonitorBroadcast = (immediate = false, uiOnly = false) => {
    let due = Infinity;
    for (const mc of monitorWsClients) {
      if (uiOnly && mc.isBridge) continue;
      mc.pending = Math.max(mc.pending || 0, immediate ? 2 : 1);
      if (mc.snapshotWait) continue;
      due = Math.min(due, nextMonitorPushAt(mc));
    }
    armMonitorPush(due);
  };

  const getSharedCoordChars = (now = Date.now()) => {
    const cached = buildMonitorSnapshot._lastMergedChars;
    if (cached && Array.isArray(cached.chars) && (now - (cached.at || 0)) <= 2600) {
      return cached.chars;
    }
    return buildMonitorSnapshot(now).characters || [];
  };

  let serverAutoReviveRunning = false;
  const runServerAutoReviveTick = async (now = Date.now()) => {
    if (serverAutoReviveRunning || !monitorAutoReviveState.enabled) return;
    serverAutoReviveRunning = true;
    try {
      const chars = getSharedCoordChars(now);
      if (monitorDeadWatch.size === 0 && !chars.some(c => c && c.inWorld && (c.dead || (c.hp != null && c.maxHp > 0 && c.hp <= 0)))) {
        return;
      }
      const seenKeys = new Set();
      const baseDelayMs = Math.max(2000, ((Number(monitorAutoReviveState.delaySec) || 3) + 2) * 1000);
      const maxTries = Math.max(3, (Number(monitorAutoReviveState.maxRetries) || 3) + 2);
      const revProf = resolveHumanProfileCfg(null);
      const revPol = sanitizeMonitorHumanPolicy(monitorHumanProfileState.policy);
      const revHumanOn = revPol.humanizeAutoLoops && revProf.id !== 'off';
      for (const c of chars) {
        if (!c || !c.tabId || c.basicOnly || !c.controlCapable) continue;
        const ck = String(c.charKey || c.tabId);
        seenKeys.add(ck);
        const isDead = !!(c.dead || (c.inWorld && c.hp != null && c.maxHp > 0 && c.hp <= 0));
        let dw = monitorDeadWatch.get(ck);
        if (isDead && c.inWorld) {
          const persona = revHumanOn ? getMonitorTabPersona(c.tabId, now, c.charKey) : 1;
          const makeRevWait = () => revHumanOn
            ? Math.round(baseDelayMs + sampleHumanStep(650, Math.round(2600 * Math.max(0.75, revProf.mult || 1)), 0.22) * persona)
            : baseDelayMs;
          const makeResWait = () => revHumanOn
            ? Math.round((2400 + sampleHumanStep(850, Math.round(3100 * Math.max(0.75, revProf.mult || 1)), 0.20)) * persona)
            : 1600;
          if (!dw) {
            const inMa = !!(monitorMoveAll.active && monitorMoveAll.members.has(ck));
            dw = { deadSince: now, lastReviveAt: 0, tries: 0, wasInMoveAll: inMa, revivedAt: 0, resumedAt: 0, deathTimes: [now], onBackupRoute: false, avoidLasMaps: [], blocked: false, reviveWaitMs: makeRevWait(), resumeWaitMs: makeResWait() };
            monitorDeadWatch.set(ck, dw);
          } else if (dw.revivedAt > 0) {
            const recentDeaths = (Array.isArray(dw.deathTimes) ? dw.deathTimes : []).filter(ts => (now - ts) < 600000);
            recentDeaths.push(now);
            dw.deathTimes = recentDeaths;
            dw.deadSince = now; dw.lastReviveAt = 0; dw.tries = 0; dw.revivedAt = 0; dw.resumedAt = 0;
            dw.reviveWaitMs = makeRevWait(); dw.resumeWaitMs = makeResWait();
            const maActive = !!(monitorMoveAll.active && monitorMoveAll.members.has(ck));
            const maTargetMap = monitorMoveAll?.mapId != null ? Math.round(Number(monitorMoveAll.mapId)) : null;
            const curDeadMap = c.mapId != null ? Math.round(Number(c.mapId)) : null;
            let stopNow = false;
            let stopMsg = '';
            if (dw.onBackupRoute) {
              stopNow = true;
              stopMsg = '🛑 備用路線陣亡 1 次，已自動熔斷停止送死';
            } else if (recentDeaths.length >= 2) {
              const canLasBackup = maTargetMap != null && curDeadMap != null && curDeadMap !== maTargetMap &&
                spotRuntime.LAS_BACKUP_ROUTE_MAPS.has(maTargetMap) && spotRuntime.LAS_BACKUP_ROUTE_MAPS.has(curDeadMap);
              if (canLasBackup) {
                dw.onBackupRoute = true;
                dw.avoidLasMaps = [...new Set([...(dw.avoidLasMaps || []), curDeadMap])];
                dw.deathTimes = [];
                const mRec = monitorMoveAll.members?.get(ck);
                if (mRec) { mRec.ackDetail = `🔄 主路線陣亡 2 次（圖${curDeadMap}），改走備用路線`; monitorMoveAll.updatedAt = now; scheduleMonitorBroadcast(true); }
                eventLog.add('warn', 'control', 'backup-route', `主路線陣亡 2 次（圖${curDeadMap}），改走備用路線（備用再死 1 次即停止）`, c);
              } else {
                stopNow = true;
                stopMsg = '🛑 主路線連續陣亡 2 次且無備用路線，已自動熔斷停止送死';
              }
            }
            dw.blocked = stopNow;
            dw.wasInMoveAll = !stopNow && maActive;
            if (stopNow) {
              const mRec = monitorMoveAll.members?.get(ck);
              if (mRec && !mRec.stoppedManually) {
                mRec.stoppedManually = true;
                mRec.ackDetail = stopMsg;
                monitorMoveAll.updatedAt = now;
                scheduleMonitorBroadcast(true);
              }
              eventLog.add('warn', 'control', 'death-loop-stop', stopMsg + '（僅執行安全復活回城）', c);
            }
          }
          const effWait = Number(dw.reviveWaitMs) || baseDelayMs;
          const retryCooldown = revHumanOn ? Math.round(5800 + Math.random() * 1400) : 6000;
          if ((now - dw.deadSince) >= effWait && dw.tries < maxTries && (now - (dw.lastReviveAt || 0)) >= retryCooldown) {
            dw.lastReviveAt = now;
            dw.tries++;
            try {
              await dispatchMonitorControl({
                action: 'revive-char',
                targets: [c.tabId],
                payload: { resumeMoveAll: !dw.blocked && !!monitorAutoReviveState.resumeMoveAll, source: 'server-watchdog' },
                skipPk: false,
                staggerMs: 0,
                humanStagger: revHumanOn
              });
              if (revHumanOn) monitorHumanAudit.autoLoopHumanized++;
            } catch (_) {}
          }
        } else if (dw && !isDead && c.inWorld && c.online) {
          if (!dw.revivedAt) dw.revivedAt = now;
          const recentDeaths = (Array.isArray(dw.deathTimes) ? dw.deathTimes : []).filter(ts => (now - ts) < 600000);
          dw.deathTimes = recentDeaths;
          const spotOwnsChar = !!(monitorCharSpotsState.config.enabled && resolveCharSpotProfile(ck)?.enabled && !['blocked', 'resting', 'schedule-rest'].includes(getCharSpotTrack(ck).stage));
          const hpReady = c.hpPct == null || c.hpPct >= 75;
          const effResumeWait = Number(dw.resumeWaitMs) || 1600;
          if (dw.wasInMoveAll && !dw.resumedAt && !dw.blocked && !spotOwnsChar && hpReady &&
              monitorAutoReviveState.resumeMoveAll && monitorMoveAll.active && monitorMoveAll.members.has(ck) &&
              !monitorMoveAll.members.get(ck)?.stoppedManually && (now - dw.revivedAt) >= effResumeWait) {
            dw.resumedAt = now;
            try {
              const ma = monitorMoveAll;
              const rRev = await dispatchMonitorControl({
                action: 'group-hunt',
                targets: [c.tabId],
                payload: {
                  mapId: ma.mapId, x: ma.x, y: ma.y, teleportId: ma.teleportId || 0, toiFloor: ma.toiFloor || 0,
                  spotName: ma.spotName || ma.destLabel, autoMode: ma.autoMode || 'none',
                  patrolRadius: ma.patrolRadius || 0, arriveRadius: ma.arriveRadius || 2,
                  autoRevive: true, reviveDelaySec: monitorAutoReviveState.delaySec, reviveMaxRetries: monitorAutoReviveState.maxRetries,
                  ...(Array.isArray(dw.avoidLasMaps) && dw.avoidLasMaps.length ? { avoidLasMaps: dw.avoidLasMaps } : {}),
                  ...(dw.onBackupRoute ? { onBackupRoute: true } : {}),
                  ...(ma.targetCharId ? { followLeaderId: ma.targetCharId } : {}),
                  ...(ma.targetCharName ? { followLeaderName: ma.targetCharName } : {}),
                  ...(ma.nativeAutoPatch ? { nativeAutoPatch: ma.nativeAutoPatch } : {})
                },
                skipPk: ma.skipPk !== false,
                staggerMs: 0
              });
              if (revHumanOn) monitorHumanAudit.autoLoopHumanized++;
              const dHit = (rRev?.dispatched || [])[0];
              const mRec = ma.members.get(ck);
              if (dHit && mRec) {
                mRec.tabId = c.tabId;
                mRec.cmdId = String(dHit.cmdId || '');
                mRec.delayMs = Math.max(0, Number(dHit.delayMs) || 0);
                mRec.dispatchedAt = now;
                mRec.initialState = 'dispatched';
                mRec.initialCode = 'ok';
                mRec.ackOk = null;
                mRec.ackDetail = '💫 自動復活後接續前往';
                mRec.stoppedManually = false;
                mRec.everArrivedAt = 0;
                mRec.arrivedMapId = null;
                mRec.arrivedX = null;
                mRec.arrivedY = null;
                mRec.lastMovedAt = now;
                ma.updatedAt = now;
                scheduleMonitorBroadcast(true);
              }
            } catch (_) {}
          }
          if ((now - dw.revivedAt) > 15000 && !dw.onBackupRoute && !dw.blocked && (!dw.deathTimes || dw.deathTimes.length === 0)) monitorDeadWatch.delete(ck);
        }
      }
      for (const [k, v] of monitorDeadWatch) {
        if (!seenKeys.has(k) && (now - (v.deadSince || 0)) > 600000) monitorDeadWatch.delete(k);
      }
    } catch (_) {}
    finally { serverAutoReviveRunning = false; }
  };

  const sendSustainedCharToRest = async (c, rec, reason, now = Date.now()) => {
    rec.stage = 'resting';
    rec.restedAt = now;
    rec.restReason = reason;
    rec.returnAt = 0;
    rec.returningSince = 0;
    const isSafe = c.zoneKind === 'safe';
    const isDead = !!(c.dead || (c.hp != null && c.maxHp > 0 && c.hp <= 0));
    // Exclude resting character from follow-char director so it is never re-pulled!
    if (monitorFollowChar.active && Array.isArray(monitorFollowChar.followerTabs)) {
      const ck = String(c.charKey || rec.charKey || '');
      monitorFollowChar.followerTabs = monitorFollowChar.followerTabs.filter(tid => {
        if (tid === c.tabId) return false;
        const meta = monitorFollowChar.followerMeta?.get?.(tid);
        if (ck && meta?.charKey === ck) {
          monitorFollowChar.followerMeta.delete(tid);
          return false;
        }
        return true;
      });
      monitorFollowChar.followerMeta?.delete?.(c.tabId);
    }
    try {
      const restProf = resolveHumanProfileCfg(null);
      const restHuman = sanitizeMonitorHumanPolicy(monitorHumanProfileState.policy).humanizeAutoLoops && restProf.id !== 'off';
      const stepWait = async () => {
        if (restHuman) await new Promise(r => setTimeout(r, Math.round((280 + Math.random() * 440) * Math.max(0.7, restProf.mult || 1))));
      };
      await dispatchMonitorControl({ action: 'game-auto', targets: [c.tabId], payload: { on: false }, skipPk: false, staggerMs: 0, humanStagger: false });
      await stepWait();
      await dispatchMonitorControl({ action: 'edison-auto', targets: [c.tabId], payload: { on: false }, skipPk: false, staggerMs: 0, humanStagger: false });
      await stepWait();
      await dispatchMonitorControl({ action: 'group-hunt-stop', targets: [c.tabId], payload: {}, skipPk: false, staggerMs: 0, humanStagger: false });
      await dispatchMonitorControl({ action: 'follow-char-stop', targets: [c.tabId], payload: {}, skipPk: false, staggerMs: 0, humanStagger: false });
      if (!isSafe && !isDead) {
        await stepWait();
        await dispatchMonitorControl({ action: 'town-recall', targets: [c.tabId], payload: {}, skipPk: false, staggerMs: 0, humanStagger: restHuman });
      }
      if (restHuman) monitorHumanAudit.autoLoopHumanized++;
    } catch (_) {}
  };

  let sustainedModeRunning = false;
  const runSustainedModeCoordinator = async (now = Date.now()) => {
    if (sustainedModeRunning || monitorSustainedMode.mode === 'off') return;
    sustainedModeRunning = true;
    try {
      const cfg = monitorSustainedMode;
      const chars = getSharedCoordChars(now);
      const scopeSet = cfg.targetCharKeys.length > 0 ? new Set(cfg.targetCharKeys) : null;
      const maxReturns = Math.max(1, Math.min(20, Number(cfg.maxReturns) || 3));
      const driftRadius = Math.max(8, Math.min(120, Number(cfg.driftRadius) || 28));
      const retryDelayMs = Math.max(2, Math.min(120, Number(cfg.retryDelaySec) || 5)) * 1000;
      let dirty = false;

      if (cfg.mode === 'follow-char') {
        const target = chars.find(x => x && (x.tabId === cfg.follow.targetTabId || (cfg.follow.targetCharKey && x.charKey === cfg.follow.targetCharKey))) || null;
        if (!target || !target.online || !target.inWorld || target.stale || target.mapId == null) return;
        const tMap = Math.round(Number(target.mapId));
        const tX = target.x != null ? Math.round(Number(target.x)) : null;
        const tY = target.y != null ? Math.round(Number(target.y)) : null;
        const tSafe = target.zoneKind === 'safe';
        const tJustTransited = !!(target.lastTransit && (now - (Number(target.lastTransit.at) || 0)) < 20000);
        if (target.tabId && target.tabId !== cfg.follow.targetTabId) cfg.follow.targetTabId = target.tabId;
        if (target.charName) cfg.follow.targetCharName = stripRemoteCharTag(target.charName);

        for (const c of chars) {
          if (!c || !c.tabId || !c.online || !c.inWorld || c.stale || c.basicOnly || !c.controlCapable) continue;
          const ck = String(c.charKey || c.tabId);
          if (c.tabId === target.tabId || (target.charKey && ck === target.charKey)) continue;
          if (scopeSet && !scopeSet.has(ck) && !scopeSet.has(c.tabId)) continue;
          const rec = getSustainedRec(ck, c);
          const curMap = c.mapId != null ? Math.round(Number(c.mapId)) : null;
          const curX = c.x != null ? Math.round(Number(c.x)) : null;
          const curY = c.y != null ? Math.round(Number(c.y)) : null;
          const isSafe = c.zoneKind === 'safe';
          const isDead = !!(c.dead || (c.hp != null && c.maxHp > 0 && c.hp <= 0));
          const sameMap = curMap != null && curMap === tMap;
          const dist = (sameMap && tX != null && tY != null && curX != null && curY != null)
            ? Math.max(Math.abs(curX - tX), Math.abs(curY - tY))
            : null;
          const prevPos = rec.prevPos;
          rec.prevPos = (curMap != null && curX != null && curY != null) ? { mapId: curMap, x: curX, y: curY, safe: isSafe, dead: isDead, at: now } : prevPos;

          if (rec.stage === 'resting') {
            if (c.followCharStage) {
              dispatchMonitorControl({ action: 'follow-char-stop', targets: [c.tabId], payload: {}, skipPk: false, staggerMs: 0, humanStagger: false }).catch(() => {});
            }
            continue;
          }

          if (sameMap && !isDead && (dist == null || dist <= Math.max(20, driftRadius))) {
            rec.everAtAnchor = true;
            if (rec.stage === 'returning') {
              rec.stage = 'watching';
              rec.returningSince = 0;
              dirty = true;
            }
          }

          if (rec.stage === 'returning') {
            if (rec.returningSince > 0 && (now - rec.returningSince) > 150000 && !c.followCharStage && !c.groupHuntStage) {
              rec.stage = 'watching';
              rec.returningSince = 0;
              dirty = true;
            }
            continue;
          }

          if (rec.stage === 'waiting-return') {
            if (isDead || c.manualTakeover || (cfg.skipPk !== false && c.pkEnabled) || c.tripStage || c.aiExecStage || c.groupFindStage || c.autoPartyStage || c.marketRunActive || c.newbieAutoActive) continue;
            if (now < (rec.returnAt || 0)) continue;
            if (isSafe && !tSafe && c.hpPct != null && c.hpPct < 55 && (now - (rec.returnAt || now)) < 20000) continue;
            if ((now - (rec.lastDispatchAt || 0)) < 6000) continue;
            rec.lastDispatchAt = now;
            rec.stage = 'returning';
            rec.returningSince = now;
            dirty = true;
            if (monitorFollowChar.active && !monitorFollowChar.followerTabs.includes(c.tabId)) {
              monitorFollowChar.followerTabs.push(c.tabId);
              monitorFollowChar.followerMeta?.set?.(c.tabId, { tabId: c.tabId, charKey: ck, charName: stripRemoteCharTag(c.charName), server: String(c.server || 's2'), attachedAt: now, lastReattachAt: now, reattachCount: 0 });
            }
            try {
              await dispatchMonitorControl({
                action: 'follow-char',
                targets: [c.tabId],
                payload: {
                  targetTabId: target.tabId,
                  targetCharKey: target.charKey || '',
                  targetCharId: Math.round(Number(target.charId) || 0),
                  targetCharName: stripRemoteCharTag(target.charName || cfg.follow.targetCharName),
                  targetMapId: tMap,
                  targetX: tX,
                  targetY: tY,
                  mode: cfg.follow.followMode || 'assist',
                  followDist: cfg.follow.followDist || 2,
                  crossMap: cfg.follow.crossMap !== false,
                  skipPk: cfg.skipPk !== false,
                  autoCoordinator: true
                },
                skipPk: cfg.skipPk !== false,
                staggerMs: 0
              });
            } catch (_) {}
            continue;
          }

          // Deviation detection for follow-char
          if (cfg.skipPk !== false && c.pkEnabled) continue;
          if (c.manualTakeover || c.tripStage || c.aiExecStage || c.groupFindStage || c.autoPartyStage || c.marketRunActive || c.newbieAutoActive) continue;
          if (!rec.everAtAnchor && (now - (cfg.startedAt || 0)) < 30000) continue;
          if (tJustTransited) continue;

          let driftReason = '';
          const ke = c.knockoutEvent;
          if (ke && ke.id > (rec.lastKnockoutId || 0) && (now - (ke.at || 0)) <= 25000) {
            rec.lastKnockoutId = ke.id;
            driftReason = ke.reason || '被打飛離開跟隨目標';
          } else if (isDead && (!prevPos || !prevPos.dead)) {
            driftReason = '跟隨途中陣亡';
          } else if (isSafe && !tSafe) {
            driftReason = '飛回安全區（' + (c.mapName || ('圖' + curMap)) + '）';
          } else if (!sameMap && !c.followCharStage && !c.groupHuntStage) {
            driftReason = '偏離目標地圖（圖' + curMap + '≠圖' + tMap + '）';
          } else if (sameMap && dist != null && dist > Math.max(32, driftRadius + 8) && !c.followCharStage && !c.groupHuntStage) {
            driftReason = '偏離跟隨目標 ' + dist + ' 格';
          }

          if (!driftReason) continue;
          if ((now - (rec.lastDriftAt || 0)) < 16000) continue;
          rec.lastDriftAt = now;
          rec.lastDriftReason = driftReason;
          dirty = true;

          if ((rec.returnCount || 0) >= maxReturns) {
            await sendSustainedCharToRest(c, rec, `偏離超過 ${maxReturns} 次（${driftReason}），自動休息`, now);
          } else {
            rec.returnCount = (rec.returnCount || 0) + 1;
            rec.stage = 'waiting-return';
            rec.returnAt = now + retryDelayMs;
          }
        }
        if (dirty) scheduleMonitorBroadcast(true);
        return;
      }

      // move-all or group-hunt mode
      for (const c of chars) {
        if (!c || !c.tabId || !c.online || !c.inWorld || c.stale || c.basicOnly || !c.controlCapable) continue;
        const ck = String(c.charKey || c.tabId);
        if (scopeSet && !scopeSet.has(ck) && !scopeSet.has(c.tabId)) continue;
        const rec = getSustainedRec(ck, c);
        const curMap = c.mapId != null ? Math.round(Number(c.mapId)) : null;
        const curX = c.x != null ? Math.round(Number(c.x)) : null;
        const curY = c.y != null ? Math.round(Number(c.y)) : null;
        const isSafe = c.zoneKind === 'safe';
        const isDead = !!(c.dead || (c.hp != null && c.maxHp > 0 && c.hp <= 0));
        const isAutoOn = !!(c.gameAutoOn || c.edisonAutoOn);
        const isMovingGh = !!(c.groupHuntStage && c.groupHuntStage !== 'idle');
        const isBusyTask = !!(c.manualTakeover || c.tripStage || c.deathReturnStage || c.followCharStage || c.groupFindStage || c.autoPartyStage || c.aiExecStage || c.marketRunActive || c.newbieAutoActive || (c.pathHuntStage && c.pathHuntStage !== 'idle' && c.pathHuntStage !== 'armed'));
        const prevPos = rec.prevPos;
        rec.prevPos = (curMap != null && curX != null && curY != null) ? { mapId: curMap, x: curX, y: curY, safe: isSafe, auto: isAutoOn, dead: isDead, at: now } : prevPos;

        if (rec.stage === 'resting') continue;

        // Ensure anchor exists
        if (cfg.mode === 'move-all') {
          if (cfg.moveAll && cfg.moveAll.mapId != null) {
            rec.anchor = { ...cfg.moveAll };
          }
        } else if (cfg.mode === 'group-hunt') {
          if (!rec.anchor && curMap != null && !isDead) {
            rec.anchor = {
              mapId: curMap, x: curX, y: curY, teleportId: 0,
              toiFloor: (curMap >= 101 && curMap <= 200) ? (curMap - 100) : 0,
              spotName: c.mapName || ('地圖 ' + curMap),
              autoMode: cfg.autoMode === 'none' ? (c.edisonAutoOn ? 'edison' : 'game') : (cfg.autoMode || 'game')
            };
            rec.everAtAnchor = true;
            dirty = true;
          }
        }
        const anchor = rec.anchor;
        if (!anchor || anchor.mapId == null) continue;

        const sameMap = curMap != null && curMap === anchor.mapId;
        const dist = (sameMap && anchor.x != null && anchor.y != null && curX != null && curY != null)
          ? Math.max(Math.abs(curX - anchor.x), Math.abs(curY - anchor.y))
          : 0;
        const nearRad = Math.max(14, Math.round(driftRadius * 0.65));
        const nearAnchor = sameMap && (!anchor.x || !anchor.y || dist <= nearRad);

        // 1. Arrival & AUTO keepalive
        if (nearAnchor && !isDead) {
          if (!rec.everAtAnchor) { rec.everAtAnchor = true; dirty = true; }
          if (rec.stage === 'returning' && !isMovingGh) {
            rec.stage = 'watching';
            rec.returningSince = 0;
            dirty = true;
          }
          if (rec.stage === 'watching' && !isMovingGh && !isBusyTask && !c.pkEnabled && !isSafe) {
            const wantAuto = anchor.autoMode || cfg.autoMode || 'game';
            if (wantAuto === 'game' && !c.gameAutoOn && (now - (rec.autoEnsureAt || 0)) >= 15000) {
              rec.autoEnsureAt = now;
              dispatchMonitorControl({ action: 'game-auto', targets: [c.tabId], payload: { on: true, autoCoordinator: true }, skipPk: true, staggerMs: 0 }).catch(() => {});
            } else if (wantAuto === 'edison' && !c.edisonAutoOn && (now - (rec.autoEnsureAt || 0)) >= 15000) {
              rec.autoEnsureAt = now;
              dispatchMonitorControl({ action: 'edison-auto', targets: [c.tabId], payload: { on: true, autoCoordinator: true }, skipPk: true, staggerMs: 0 }).catch(() => {});
            }
          }
        }

        // 2. Returning timeout guard
        if (rec.stage === 'returning') {
          if (rec.returningSince > 0 && (now - rec.returningSince) > 150000 && !isMovingGh) {
            rec.stage = 'watching';
            rec.returningSince = 0;
            dirty = true;
          }
          continue;
        }

        // 3. Execute waiting-return once delay elapsed + alive + healthy HP
        if (rec.stage === 'waiting-return') {
          if (isDead || isBusyTask || c.pkEnabled) continue;
          if (now < (rec.returnAt || 0)) continue;
          if (isSafe && c.hpPct != null && c.hpPct < 55 && (now - (rec.returnAt || now)) < 20000) continue;
          if ((now - (rec.lastDispatchAt || 0)) < 6000) continue;
          rec.lastDispatchAt = now;
          rec.stage = 'returning';
          rec.returningSince = now;
          dirty = true;
          try {
            await dispatchMonitorControl({
              action: 'group-hunt',
              targets: [c.tabId],
              payload: {
                mapId: anchor.mapId,
                x: anchor.x,
                y: anchor.y,
                teleportId: anchor.teleportId || 0,
                toiFloor: anchor.toiFloor || ((anchor.mapId >= 101 && anchor.mapId <= 200) ? (anchor.mapId - 100) : 0),
                autoCoordinator: true,
                spotName: anchor.spotName || ('地圖 ' + anchor.mapId),
                autoMode: anchor.autoMode || cfg.autoMode || 'game',
                patrolRadius: 12,
                arriveRadius: 2,
                tightPack: cfg.mode === 'move-all',
                autoRevive: !!monitorAutoReviveState.enabled,
                reviveDelaySec: monitorAutoReviveState.delaySec,
                reviveMaxRetries: monitorAutoReviveState.maxRetries,
                autoCoordinator: true
              },
              skipPk: cfg.skipPk !== false,
              staggerMs: 0
            });
          } catch (_) {}
          continue;
        }

        // 4. Deviation detection (飛走、回城、跨圖偏離、同圖座標偏離超過半徑)
        if (isMovingGh || isBusyTask || (cfg.skipPk !== false && c.pkEnabled)) continue;
        if (!rec.everAtAnchor && (now - (cfg.startedAt || 0)) < 28000) continue;

        let driftReason = '';
        const ke = c.knockoutEvent;
        if (ke && ke.id > (rec.lastKnockoutId || 0) && (now - (ke.at || 0)) <= 25000) {
          rec.lastKnockoutId = ke.id;
          driftReason = ke.reason || '被打飛偏離';
        } else if (isDead && (!prevPos || !prevPos.dead)) {
          driftReason = '陣亡偏離座標';
        } else if (!sameMap && curMap != null) {
          driftReason = isSafe
            ? ('回城／安全區（' + (c.mapName || ('圖' + curMap)) + '）')
            : ('地圖偏離（圖' + anchor.mapId + '→圖' + curMap + '）');
        } else if (sameMap && anchor.x != null && anchor.y != null && dist > driftRadius) {
          driftReason = `座標偏離 ${dist} 格（上限 ${driftRadius}）`;
        }

        if (!driftReason) continue;
        if ((now - (rec.lastDriftAt || 0)) < 15000) continue;

        rec.lastDriftAt = now;
        rec.lastDriftReason = driftReason;
        dirty = true;

        // 執行三次回座標點，超過三次該角色就休息
        if ((rec.returnCount || 0) >= maxReturns) {
          await sendSustainedCharToRest(c, rec, `偏離超過 ${maxReturns} 次（${driftReason}），自動休息`, now);
        } else {
          rec.returnCount = (rec.returnCount || 0) + 1;
          rec.stage = 'waiting-return';
          const smProf = resolveHumanProfileCfg(null);
          const smHuman = sanitizeMonitorHumanPolicy(monitorHumanProfileState.policy).humanizeAutoLoops && smProf.id !== 'off';
          const smPersona = smHuman ? getMonitorTabPersona(c.tabId, now, c.charKey) : 1;
          const jitteredDelay = smHuman
            ? Math.round(retryDelayMs * (0.85 + Math.random() * 0.35) * smPersona)
            : retryDelayMs;
          rec.returnAt = now + Math.max(1500, jitteredDelay);
          if (smHuman) monitorHumanAudit.autoLoopHumanized++;
        }
      }
      if (dirty) scheduleMonitorBroadcast(true);
    } catch (_) {}
    finally { sustainedModeRunning = false; }
  };

  let charSpotGuardRunning = false;
  const charSpotLastDeployByIp = new Map();
  const runCharSpotCoordinator = async (now = Date.now()) => {
    if (charSpotGuardRunning || monitorSustainedMode.mode !== 'off' || !monitorCharSpotsState.config.guardEnabled) return;
    charSpotGuardRunning = true;
    try {
      const cfg = monitorCharSpotsState.config;
      const chars = getSharedCoordChars(now);
      let dirty = false;
      const hProf = resolveHumanProfileCfg(null);
      const hPol = sanitizeMonitorHumanPolicy(monitorHumanProfileState.policy);
      const humanLoopOn = hPol.humanizeAutoLoops && hProf.id !== 'off';
      const sameIpGap = (cfg.respectHumanStagger !== false && hPol.strictSameIp && hProf.id !== 'off') ? Math.max(1200, Math.round((hProf.sameIpGapMs || 850) * 1.45)) : 0;
      const bootDelaySec = Math.max(2, Math.min(60, Number(cfg.bootDelaySec) || 4));
      const townReturnSec = Math.max(3, Math.min(120, Number(cfg.townReturnDelaySec) || 6));
      const maxFails = Math.max(2, Math.min(20, Number(cfg.maxConsecutiveFails) || 5));

      // Yield to an active explicit MoveAll mission while it is still converging (< 2 min)
      const moveAllActive = !!(monitorMoveAll.active && !monitorMoveAll.allArrived && (now - (monitorMoveAll.startedAt || 0)) < 120000);

      // Sort by per-character priority (1 highest -> 9 lowest) so high-priority chars deploy first
      const orderedChars = [...chars].sort((a, b) => {
        const pa = resolveCharSpotProfile(String(a?.charKey || a?.tabId || ''))?.priority ?? 5;
        const pb = resolveCharSpotProfile(String(b?.charKey || b?.tabId || ''))?.priority ?? 5;
        return pa - pb;
      });

      const inspectCharacter = async c => {
        const ck = String(c.charKey || c.tabId).trim();
        const prof = resolveCharSpotProfile(ck);
        if (!prof || !prof.enabled || !prof.primary || !guardApplies(ck)) return;

        const trk = getCharSpotTrack(ck);
        if (trk.batchPending === trk.generation) return;
        const dest = getActiveCharSpotDest(prof, trk) || prof.primary;
        const driftRad = prof.driftRadius != null ? prof.driftRadius : cfg.defaultDriftRadius;
        const maxRet = prof.maxReturns != null ? prof.maxReturns : cfg.defaultMaxReturns;
        const retrySec = prof.retryDelaySec != null ? prof.retryDelaySec : cfg.defaultRetryDelaySec;
        const ensureAuto = prof.autoEnsureAutoOn != null ? prof.autoEnsureAutoOn : cfg.autoEnsureAutoOn;
        const curMap = c.mapId != null ? Math.round(Number(c.mapId)) : null;
        const isSafe = c.zoneKind === 'safe';
        const isDead = !!(c.dead || (c.hp != null && c.maxHp > 0 && c.hp <= 0));
        const isMovingGh = !!spotRuntime.active(c.groupHuntStage);
        const pos = spotRuntime.position(c, dest, trk, driftRad);
        const { sameMap, distance: dist } = pos;
        const generation = trk.generation;
        const current = () => trk.generation === generation && prof.enabled &&
          resolveCharSpotProfile(ck) === prof && guardApplies(ck);
        const log = (level, code, msg, details) => spotEvent(level, code, msg, c, trk, dest, details);
        const recover = async failure => {
          if (!current()) return;
          const elapsedMs = Math.max(0, now - (trk.dueAt || now));
          const outcome = spotRuntime.recovery(trk, prof, failure, maxFails, now);
          log(outcome === 'blocked' ? 'error' : 'warn', failure.code, trk.diagnosis, {
            limit: maxFails, delayMs: Math.max(0, trk.returnAt - now), elapsedMs,
            clientCode: c.groupHuntCode, reason: outcome
          });
          if (outcome === 'fallback') log('warn', 'fallback', '主點無法抵達，改往「' + prof.backup.spotName + '」');
          dirty = true;
          await stopSpotTasks([c]);
        };

        const sessAt = Number(c.sessionStartedAt) || 0;
        const newSession = (trk.lastTabId && trk.lastTabId !== c.tabId) ||
          (sessAt && trk.lastSessionStartedAt && sessAt !== trk.lastSessionStartedAt);
        if (!trk.everSeenInWorld || newSession || (now - trk.lastInWorldAt) >= 8000) {
          trk.bootDetectedAt = now;
          spotRuntime.suspend(trk, now);
          if (newSession && !['blocked', 'resting', 'schedule-rest'].includes(trk.stage)) {
            trk.stage = 'idle';
            trk.cmdId = '';
            trk.landingMap = null;
            trk.everAtSpot = false;
            trk.recovering = false;
          }
          log('debug', 'in-world', '角色已進圖，檢查練功狀態');
        }
        trk.everSeenInWorld = true;
        trk.lastInWorldAt = now;
        trk.lastTabId = c.tabId;
        if (sessAt > 0) trk.lastSessionStartedAt = sessAt;

        const otherMove = moveAllActive && monitorMoveAll.members && (monitorMoveAll.members.has(ck) ||
          [...monitorMoveAll.members.values()].some(m => m && (m.tabId === c.tabId || m.charKey === ck)));
        const otherTrip = spotRuntime.otherTrip(trk, c, now);
        if (!isDead && otherTrip) {
          // The pending retry must yield too. Do not count a superseded trip as
          // a failed attempt when the player's move eventually finishes.
          if (spotRuntime.travelling(trk.stage)) {
            log('info', 'yield-travel', '其他移動任務接手，完成後再檢查練功點');
            trk.stage = trk.everAtSpot ? 'waiting-return' : 'boot-wait';
            trk.cmdId = '';
            trk.rejected = '';
            trk.returnAt = now + 2000;
            dirty = true;
          }
          spotRuntime.suspend(trk, now);
          return;
        }
        // A terminal cancellation takes precedence over mere proximity. The
        // client already stopped this trip, so never send a second stop that
        // could interrupt a newer move or an AUTO selected by the player.
        const cancellation = !otherMove && !otherTrip && spotRuntime.tripCancellation(trk, c);
        if (cancellation?.code === 'cancelled' && current()) {
          const cmdId = trk.cmdId;
          const { prof: paused } = setSpotRunState(ck, prof, trk, 'paused', now);
          trk.diagnosis = cancellation.reason;
          const queue = monitorCmdQueues.get(c.tabId);
          if (queue) monitorCmdQueues.set(c.tabId, queue.filter(cmd => cmd.id !== cmdId));
          log('info', 'pause-auto-hunt', '行程已取消，暫停此角色練功', {
            cmdId, clientCode: c.groupHuntCode, reason: cancellation.reason
          });
          if (saveMonitorCharSpots()) forwardSpotChanges([paused]);
          dirty = true;
          return;
        }
        if (otherMove || spotRuntime.busy(c) || (cfg.skipPk && c.pkEnabled) || (!isDead && spotRuntime.held(c))) {
          spotRuntime.suspend(trk, now);
          return;
        }
        if (trk.stage === 'resting' || trk.stage === 'blocked') return;
        if (prof.scheduleEnabled && !isWithinActiveHours(prof.activeHours, now)) {
          if (trk.stage !== 'schedule-rest' && !c.pkEnabled) {
            trk.stage = 'schedule-rest';
            trk.restReason = '非排程時段（' + prof.activeHours + '）自動休息';
            trk.returnAt = 0;
            trk.recovering = false;
            dirty = true;
            log('info', 'schedule-rest', trk.restReason);
            await stopSpotTasks([c]);
            if (current() && !isSafe && !isDead) {
              await dispatchMonitorControl({ action: 'town-recall', targets: [c.tabId], payload: { spotRun: true }, skipPk: true, humanStagger: false });
            }
          }
          return;
        }
        if (trk.stage === 'schedule-rest') {
          trk.stage = 'boot-wait';
          trk.everAtSpot = false;
          trk.returnAt = now + 2500;
          trk.restReason = '';
          log('info', 'schedule-start', '排程開始，準備出發');
          dirty = true;
          return;
        }

        if (isDead) {
          spotRuntime.suspend(trk, now);
          if (trk.stage !== 'reviving') {
            const outcome = spotRuntime.recordDeath(trk, prof, now, { destMapId: dest.mapId, deathMapId: curMap, windowMs: 600000 });
            dirty = true;
            if (outcome.action === 'blocked') {
              log('error', 'death-loop-stop', outcome.reason, { deaths: outcome.count, onBackup: !!outcome.onBackup });
              await stopSpotTasks([c]);
              if (cfg.autoRevive && !monitorAutoReviveState.enabled && (now - trk.lastReviveAt) >= 12000) {
                trk.lastReviveAt = now;
                await dispatchMonitorControl({ action: 'revive-char', targets: [c.tabId], payload: { spotRun: false, resumeMoveAll: false }, skipPk: false, humanStagger: false });
              }
              return;
            }
            if (outcome.action === 'backup-route') {
              log('warn', 'backup-route', outcome.reason, { deaths: outcome.count, avoidLasMaps: outcome.avoidLasMaps });
              trk.deathBackoffSec = outcome.backoffSec || 12;
            } else if (outcome.action === 'fallback') {
              log('warn', 'fallback', outcome.reason + ' → 「' + prof.backup.spotName + '」', { deaths: outcome.count });
              trk.deathBackoffSec = outcome.backoffSec || 12;
            } else {
              trk.deathBackoffSec = outcome.backoffSec || 10;
            }
            trk.stage = 'reviving';
          }
          if (cfg.autoRevive && (now - trk.lastReviveAt) >= 12000) {
            trk.lastReviveAt = now;
            trk.stage = 'reviving';
            dirty = true;
            const roleTag = (trk.onBackupRoute || trk.activeSlot === 'backup') ? '備用路線待命' : `主路線第 ${(trk.deathTimes || []).length || 1}/2 次`;
            log('warn', 'reviving', `角色陣亡（${roleTag}），等待復活回血後返場`);
            // The global watchdog already issues revive when enabled.
            if (!monitorAutoReviveState.enabled) {
              await dispatchMonitorControl({ action: 'revive-char', targets: [c.tabId], payload: { spotRun: true, resumeMoveAll: false }, skipPk: false, humanStagger: false });
            }
          }
          return;
        }
        if (trk.stage === 'reviving') {
          trk.stage = trk.everAtSpot ? 'waiting-return' : 'boot-wait';
          const waitSec = Math.max(townReturnSec, Number(trk.deathBackoffSec) || 10);
          trk.returnAt = now + waitSec * 1000;
          trk.townRecoverSince = now;
          log('info', 'revived', `已復活，等待回血與冷卻 ${waitSec} 秒後返場`);
          dirty = true;
          return;
        }

        const transit = spotRuntime.travelling(trk.stage);
        if (transit && now < trk.dueAt) return;
        if (transit && cancellation?.code === 'ai-timeout') {
          await recover(cancellation);
          return;
        }
        if (transit && pos.matches && isMovingGh && trk.lastTravelStage !== c.groupHuntStage) {
          trk.lastTravelStage = c.groupHuntStage;
          log('debug', 'travel', c.groupHuntStatus || '行程階段已變更', { stage: c.groupHuntStage });
        }
        if (pos.reached && !isMovingGh && !trk.recovering) {
          if (trk.stage !== 'watching') {
            trk.everAtSpot = true;
            trk.stage = 'watching';
            trk.returningSince = trk.returnAt = trk.townRecoverSince = 0;
            trk.arrivedAt = now;
            trk.watch = null;
            trk.diagnosis = '';
            if (dest.mapId == null) trk.landingMap = curMap;
            log('info', 'arrived', '已抵達「' + dest.spotName + '」', { elapsedMs: trk.dueAt ? Math.max(0, now - trk.dueAt) : 0 });
            dirty = true;
          }
          const want = dest.autoMode;
          const on = spotRuntime.autoOn(c, want);
          const initialPath = want === 'path' && !trk.autoConfirmed && trk.cmdId;
          if (on || want === 'none' || (!ensureAuto && !initialPath) || isSafe) {
            const failure = on && spotRuntime.inspectHunt(trk, c, now);
            if (failure) { await recover(failure); return; }
            if (on && (!trk.autoConfirmed || trk.autoAttempts)) log('info', 'auto-confirmed', '已確認指定 AUTO 運作中');
            if (on) trk.autoConfirmed = true;
            trk.autoAttempts = 0;
            if (!trk.idleProbe && (want === 'none' || now - trk.arrivedAt >= 15000)) trk.consecutiveFails = 0;
            if (!trk.idleProbe && now - trk.arrivedAt >= 30000) { trk.consecutiveDeaths = 0; trk.deathBackoffSec = 0; trk.onBackupRoute = false; trk.avoidLasMaps = []; }
            if (on || want === 'none') trk.diagnosis = '';
          } else if (now - trk.arrivedAt >= 2500 && now - trk.autoEnsureAt >= 6000) {
            trk.idleProbe = null;
            if (trk.autoAttempts >= 3) {
              await recover({ code: 'auto-failed', reason: '多次啟動指定 AUTO 後未收到運作回報' });
              return;
            }
            trk.autoAttempts++;
            trk.autoEnsureAt = now;
            trk.diagnosis = '等待 ' + want + ' AUTO 回報（' + trk.autoAttempts + '/3）';
            const action = want === 'path' ? 'path-hunt-start' : want + '-auto';
            const payload = { spotRun: true, on: true, ...(want === 'edison' ? { closeGameAuto: true, inPlace: true } : {}) };
            log('info', 'auto-start', trk.diagnosis, { action });
            await dispatchMonitorControl({ action, targets: [c.tabId], payload, skipPk: true, humanStagger: false });
            dirty = true;
          }
          return;
        }

        if (transit) {
          const wasDetouring = trk.watch?.detouring;
          const failure = spotRuntime.inspectTrip(trk, c, pos, now);
          if (failure) await recover(failure);
          else if (!wasDetouring && trk.watch?.detouring) {
            log('debug', 'detour', '持續走向新位置，保留目前繞行路線');
            dirty = true;
          }
          return;
        }

        if (['boot-wait', 'waiting-return', 'town-recover'].includes(trk.stage)) {
          if (now < trk.returnAt || (isMovingGh && !trk.recovering)) return;
          const effMinHp = Math.max(Number(prof.minHpToReturnPct) || 0, Number(trk.deathBackoffSec) > 0 ? 75 : 0);
          if ((isSafe || Number(trk.deathBackoffSec) > 0) && c.hpPct != null && c.hpPct < effMinHp) {
            if (trk.stage !== 'town-recover') {
              trk.stage = 'town-recover';
              log('info', 'town-recover', `等待生命值達到返場門檻（${Math.round(c.hpPct)}% < ${effMinHp}%）`);
              dirty = true;
            }
            return;
          }
          if (prof.minGoldToDepart > 0 && c.gold != null && c.gold < prof.minGoldToDepart) {
            if (trk.diagnosis !== '出發金幣不足') {
              trk.diagnosis = '出發金幣不足';
              log('warn', 'gold', trk.diagnosis);
              dirty = true;
            }
            return;
          }
          if ((now - trk.lastDispatchAt) < 5000) return;
          const ipKey = String(c.rawPublicIp || c.publicIp || c.remoteNodeId || 'local').trim().toLowerCase();
          if (sameIpGap > 0 && ipKey) {
            const prevIpAt = charSpotLastDeployByIp.get(ipKey) || 0;
            if ((now - prevIpAt) < sameIpGap) return;
            charSpotLastDeployByIp.set(ipKey, now);
          }
          const sentAt = Date.now();
          const result = await dispatchMonitorControl({
            action: 'group-hunt', targets: [c.tabId], payload: spotPayload(dest, trk.consecutiveFails, { avoidLasMaps: trk.avoidLasMaps, onBackupRoute: trk.onBackupRoute }),
            skipPk: cfg.skipPk, staggerMs: 0, humanStagger: cfg.respectHumanStagger
          });
          if (!current()) return;
          const hit = result?.dispatched?.find(d => d.tabId === c.tabId);
          if (!hit) {
            await recover({ code: 'not-sent', reason: '無法送出練功指令，請檢查角色連線' });
            return;
          }
          spotRuntime.beginTrip(trk, hit, sentAt);
          trk.totalDispatches++;
          if (trk.everAtSpot) { trk.totalReturns++; trk.lastReturnAt = now; }
          if (humanLoopOn) monitorHumanAudit.autoLoopHumanized++;
          log('info', 'depart', '前往「' + dest.spotName + '」', { delayMs: hit.delayMs, via: hit.via });
          dirty = true;
          return;
        }

        // 5. Proactive Startup / Login Auto-Deploy (角色啟動即主動前往練功點，不扣偏離次數！)
        if (isMovingGh) return;
        if (!trk.everAtSpot && cfg.autoStartOnBoot === false) return;
        if (!trk.everAtSpot) {
          const prioOffsetMs = Math.max(0, (prof.priority - 1) * 450);
          const persona = humanLoopOn ? getMonitorTabPersona(c.tabId, now, c.charKey) : 1;
          const jitterMs = humanLoopOn ? Math.round((bootDelaySec * 1000) * (0.75 + Math.random() * 0.45) * persona) : (bootDelaySec * 1000);
          const bootBase = trk.bootDetectedAt > 0 ? trk.bootDetectedAt : now;
          trk.stage = 'boot-wait';
          trk.returnAt = Math.max(now + 1200, bootBase + jitterMs + prioOffsetMs);
          trk.lastDriftReason = isSafe ? '啟動進圖自動前往練功點' : '主動出發前往練功點';
          dirty = true;
          return;
        }

        // 6. Post-Arrival Deviation / Knockout / Town-Return Guard (已進場掛機後的偏離守衛)
        let driftReason = '';
        let isHostileKnockout = false;
        const ke = c.knockoutEvent;
        if (ke && ke.id > (trk.lastKnockoutId || 0) && (now - (ke.at || 0)) <= 25000) {
          trk.lastKnockoutId = ke.id;
          driftReason = ke.reason || '被打飛偏離專屬點';
          isHostileKnockout = true;
        } else if (!sameMap && curMap != null) {
          driftReason = isSafe
            ? ('回到安全區（' + (c.mapName || ('圖' + curMap)) + '）')
            : ('地圖偏離（目標圖' + dest.mapId + '→現圖' + curMap + '）');
        } else if (sameMap && dest.x != null && dest.y != null && dist > driftRad) {
          driftReason = `座標偏離 ${dist} 格（上限 ${driftRad}）`;
        }
        if (!driftReason) return;
        if ((now - (trk.lastDriftAt || 0)) < 12000) return;

        log('warn', 'drift', driftReason);
        trk.lastDriftAt = now;
        trk.lastDriftReason = driftReason;
        const retCnt = pruneCharSpotReturns(trk, now);
        dirty = true;

        const effDelaySec = (isSafe && !isHostileKnockout) ? townReturnSec : retrySec;
        if (maxRet > 0 && retCnt >= maxRet) {
          const limAct = prof.onLimitAction || 'rest';
          if (limAct === 'fallback' && trk.activeSlot !== 'backup' && prof.backup && prof.backup.enabled && (prof.backup.mapId != null || prof.backup.teleportId > 0)) {
            trk.activeSlot = 'backup';
            trk.landingMap = null;
            log('warn', 'fallback', '偏離達上限，改往備用點');
            trk.returnTimes = [];
            trk.everAtSpot = false;
            trk.failoverCount = (trk.failoverCount || 0) + 1;
            trk.lastDriftReason = `主點偏離達 ${maxRet} 次，自動切換備用點「${prof.backup.spotName}」`;
            trk.stage = 'boot-wait';
            const persona = humanLoopOn ? getMonitorTabPersona(c.tabId, now, c.charKey) : 1;
            trk.returnAt = now + (humanLoopOn ? Math.round(effDelaySec * 1000 * (0.85 + Math.random() * 0.35) * persona) : effDelaySec * 1000);
          } else if (limAct === 'keep') {
            trk.returnTimes.push(now);
            trk.stage = 'waiting-return';
            const persona = humanLoopOn ? getMonitorTabPersona(c.tabId, now, c.charKey) : 1;
            trk.returnAt = now + (humanLoopOn ? Math.round(effDelaySec * 1000 * (0.85 + Math.random() * 0.35) * persona) : effDelaySec * 1000);
          } else {
            trk.stage = 'resting';
            trk.restedAt = now;
            trk.restReason = `偏離達上限 ${maxRet} 次（${driftReason}），安全休息`;
            log('warn', 'resting', trk.restReason);
            await stopSpotTasks([c]);
            if (current() && !isSafe && !isDead) {
              await dispatchMonitorControl({ action: 'town-recall', targets: [c.tabId], payload: { spotRun: true }, skipPk: false, humanStagger: false });
            }
          }
        } else {
          trk.returnTimes.push(now);
          trk.stage = 'waiting-return';
          const persona = humanLoopOn ? getMonitorTabPersona(c.tabId, now, c.charKey) : 1;
          trk.returnAt = now + Math.max(1800, humanLoopOn ? Math.round(effDelaySec * 1000 * (0.85 + Math.random() * 0.35) * persona) : effDelaySec * 1000);
        }

      };
      // A slow remote host should not starve the remaining characters.
      const pending = new Set();
      const seen = new Set();
      for (const c of orderedChars) {
        const key = c?.charKey || c?.tabId;
        if (!key || !c.tabId || seen.has(key) || !c.online || c.stale || !c.inWorld || !c.controlCapable || c.basicOnly) continue;
        seen.add(key);
        const check = inspectCharacter(c).catch(err => {
          eventLog.add('error', 'spot', 'coordinator', '本次巡檢失敗，將於下次重試', c, { reason: err.code || err.message });
        }).finally(() => pending.delete(check));
        pending.add(check);
        if (pending.size >= 8) await Promise.race(pending);
      }
      await Promise.all(pending);
      if (dirty) scheduleMonitorBroadcast(true);
    } catch (err) { recordServerError('spot-coordinator', err); }
    finally { charSpotGuardRunning = false; }
  };

  let hitReturnRunning = false;
  const runHitReturnCoordinator = async (now = Date.now()) => {
    if (hitReturnRunning || monitorSustainedMode.mode !== 'off') return;
    hitReturnRunning = true;
    try {
      const chars = getSharedCoordChars(now);
      const cfg = monitorHitReturnCfg;
      let dirty = false;
      for (const c of chars) {
        if (!c || !c.tabId || !c.online || !c.inWorld || c.stale || c.basicOnly || !c.controlCapable) continue;
        const ck = String(c.charKey || c.tabId);
        // Yield to Per-Character Hunting Spot Guard when active for this character
        const csProf = resolveCharSpotProfile(ck);
        if (csProf?.primary && (!csProf.enabled || guardApplies(ck))) continue;
        const rec = getHitReturnRec(ck);
        const curMap = c.mapId != null ? Math.round(Number(c.mapId)) : null;
        const curX = c.x != null ? Math.round(Number(c.x)) : null;
        const curY = c.y != null ? Math.round(Number(c.y)) : null;
        const isSafe = c.zoneKind === 'safe';
        const isDead = !!(c.dead || (c.hp != null && c.maxHp > 0 && c.hp <= 0));
        const isAutoOn = !!(c.gameAutoOn || c.edisonAutoOn);
        const isBusyTask = !!(c.manualTakeover || c.tripStage || c.deathReturnStage || c.followCharStage || c.groupFindStage || c.autoPartyStage || c.aiExecStage || c.marketRunActive || c.newbieAutoActive || (c.pathHuntStage && c.pathHuntStage !== 'idle' && c.pathHuntStage !== 'armed'));
        const isMovingGh = !!(c.groupHuntStage && c.groupHuntStage !== 'idle');

        // 1. Track stable hunting spot auto-anchor (when hunting outside safe zone >= 10s)
        if (isAutoOn && !isSafe && !isDead && !isBusyTask && !isMovingGh && !c.pkEnabled && curMap != null && rec.stage !== 'stopped-limit' && rec.stage !== 'waiting-return') {
          if (!rec.stableHuntSince) rec.stableHuntSince = now;
          if (rec.stage === 'returning') {
            const onSpotMap = rec.spot && rec.spot.mapId === curMap;
            const nearSpot = !rec.spot?.x || !rec.spot?.y || (curX != null && curY != null && Math.max(Math.abs(curX - rec.spot.x), Math.abs(curY - rec.spot.y)) <= 24);
            if (onSpotMap && nearSpot) {
              rec.stage = 'watching';
              rec.returningSince = 0;
              rec.totalReturns = (rec.totalReturns || 0) + 1;
              dirty = true;
            }
          }
          if ((!rec.spot || (now - rec.stableHuntSince >= 10000 && rec.spot.mapId === curMap && !rec.spot.locked)) && (now - rec.stableHuntSince) >= 10000) {
            if (!rec.spot) {
              anchorHitReturnSpot(ck, {
                mapId: curMap, x: curX, y: curY, mapName: c.mapName || ('地圖 ' + curMap),
                spotName: c.mapName || ('地圖 ' + curMap),
                autoMode: c.edisonAutoOn ? 'edison' : 'game'
              }, now);
              dirty = true;
            } else {
              rec.spot.autoMode = c.edisonAutoOn ? 'edison' : 'game';
            }
          }
        } else if (!isAutoOn || isSafe) {
          rec.stableHuntSince = 0;
        }

        const prevPos = rec.prevPos;
        rec.prevPos = (curMap != null && curX != null && curY != null) ? { mapId: curMap, x: curX, y: curY, safe: isSafe, auto: isAutoOn, dead: isDead, at: now } : prevPos;

        if (!cfg.enabled || !rec.spot) continue;
        if (rec.stage === 'stopped-limit') continue;

        // 2. If currently returning, check timeout (3.5 min) or arrival
        if (rec.stage === 'returning') {
          if (rec.returningSince > 0 && (now - rec.returningSince) > 210000 && !isMovingGh) {
            rec.stage = 'watching';
            rec.returningSince = 0;
            dirty = true;
          }
          continue;
        }

        // 3. If waiting-return, execute return once delay elapsed + alive + healthy HP
        if (rec.stage === 'waiting-return') {
          if (isDead || isBusyTask || c.pkEnabled) continue; // wait for revive / busy task / manual takeover
          if (now < (rec.returnAt || 0)) continue;
          const hpLowInSafe = isSafe && c.hpPct != null && c.hpPct < 65 && (now - (rec.returnAt || now)) < 25000;
          if (hpLowInSafe) continue;
          if ((now - (rec.lastDispatchAt || 0)) < 6000) continue;
          rec.lastDispatchAt = now;
          rec.stage = 'returning';
          rec.returningSince = now;
          dirty = true;
          try {
            const sp = rec.spot;
            await dispatchMonitorControl({
              action: 'group-hunt',
              targets: [c.tabId],
              payload: {
                mapId: sp.mapId, x: sp.x, y: sp.y, teleportId: sp.teleportId || 0, toiFloor: sp.toiFloor || 0,
                spotName: sp.spotName || ('地圖 ' + sp.mapId),
                autoMode: sp.autoMode || 'game',
                patrolRadius: 16, arriveRadius: 2,
                autoRevive: !!monitorAutoReviveState.enabled,
                reviveDelaySec: monitorAutoReviveState.delaySec,
                reviveMaxRetries: monitorAutoReviveState.maxRetries,
                autoCoordinator: true
              },
              skipPk: true,
              staggerMs: 0
            });
          } catch (_) {}
          continue;
        }

        // 4. Hit detection (only when NOT suppressed by manual console action & NOT in normal trip/move)
        if (now < (rec.manualSuppressUntil || 0)) continue;
        if (isBusyTask || isMovingGh || c.pkEnabled) continue;

        let hitDetectedReason = '';
        // 4a. Explicit client knockoutEvent (PvP escape / Low-HP escape / Crowd TP)
        const ke = c.knockoutEvent;
        if (ke && ke.id > (rec.lastKnockoutId || 0) && (now - (ke.at || 0)) <= 25000) {
          rec.lastKnockoutId = ke.id;
          hitDetectedReason = ke.reason || ('被打飛 (' + (ke.kind || 'tp') + ')');
        }
        // 4b. Death at hunting spot (when countDeath enabled)
        if (!hitDetectedReason && cfg.countDeath && isDead && prevPos && !prevPos.dead && !prevPos.safe && prevPos.mapId === rec.spot.mapId) {
          hitDetectedReason = '掛機點陣亡';
        }
        // 4c. Sudden displacement from non-safe hunting spot into safe zone/town (catches WebL1 native game AUTO forced recall!)
        if (!hitDetectedReason && !isDead && prevPos && !prevPos.safe && prevPos.auto && prevPos.mapId === rec.spot.mapId) {
          if (isSafe) {
            hitDetectedReason = '被打飛回安全區（' + (c.mapName || ('地圖' + curMap)) + '）';
          } else if (curMap != null && curMap !== rec.spot.mapId && curMap === 4) {
            hitDetectedReason = '被打飛離開掛機地圖（圖' + rec.spot.mapId + '→圖' + curMap + '）';
          } else if (curMap === rec.spot.mapId && curX != null && curY != null && prevPos.x != null && prevPos.y != null) {
            const jumpDist = Math.max(Math.abs(curX - prevPos.x), Math.abs(curY - prevPos.y));
            const spotDist = (rec.spot.x && rec.spot.y) ? Math.max(Math.abs(curX - rec.spot.x), Math.abs(curY - rec.spot.y)) : 0;
            if (jumpDist >= 38 && (!rec.spot.x || spotDist >= 35)) {
              hitDetectedReason = '同圖異常瞬移 ' + jumpDist + ' 格';
            }
          }
        }

        if (!hitDetectedReason) continue;
        if ((now - (rec.lastHitAt || 0)) < 25000) continue; // dedup single knockout

        pruneHitReturnHits(rec, now);
        rec.hitTimes.push(now);
        const hitCnt = rec.hitTimes.length;
        rec.lastHitAt = now;
        rec.lastHitReason = hitDetectedReason;
        dirty = true;

        // Rule: "被打飛超過幾次後停止掛機" => hitCnt > cfg.maxHits triggers stop!
        const hrProf = resolveHumanProfileCfg(null);
        const hrHuman = sanitizeMonitorHumanPolicy(monitorHumanProfileState.policy).humanizeAutoLoops && hrProf.id !== 'off';
        if (hitCnt > cfg.maxHits) {
          rec.stage = 'stopped-limit';
          rec.returnAt = 0;
          try {
            const hrWait = async () => { if (hrHuman) await new Promise(r => setTimeout(r, Math.round((280 + Math.random() * 440) * Math.max(0.7, hrProf.mult || 1)))); };
            await dispatchMonitorControl({ action: 'game-auto', targets: [c.tabId], payload: { on: false }, skipPk: false, staggerMs: 0, humanStagger: false });
            await hrWait();
            await dispatchMonitorControl({ action: 'edison-auto', targets: [c.tabId], payload: { on: false }, skipPk: false, staggerMs: 0, humanStagger: false });
            await hrWait();
            await dispatchMonitorControl({ action: 'group-hunt-stop', targets: [c.tabId], payload: {}, skipPk: false, staggerMs: 0, humanStagger: false });
            if (!isSafe && !isDead) {
              await hrWait();
              await dispatchMonitorControl({ action: 'town-recall', targets: [c.tabId], payload: {}, skipPk: false, staggerMs: 0, humanStagger: hrHuman });
            }
            if (hrHuman) monitorHumanAudit.autoLoopHumanized++;
          } catch (_) {}
        } else {
          rec.stage = 'waiting-return';
          const baseHrMs = Math.max(2, Number(cfg.delaySec) || 8) * 1000;
          const hrPersona = hrHuman ? getMonitorTabPersona(c.tabId, now, c.charKey) : 1;
          rec.returnAt = now + (hrHuman ? Math.max(1800, Math.round(baseHrMs * (0.84 + Math.random() * 0.38) * hrPersona)) : baseHrMs);
          if (hrHuman) monitorHumanAudit.autoLoopHumanized++;
        }
      }
      if (dirty) scheduleMonitorBroadcast(true);
    } catch (_) {}
    finally { hitReturnRunning = false; }
  };

  const runHumanAutoSyncSweep = async (now = Date.now()) => {
    if (monitorHumanAutoSyncBusy) return;
    const pol = sanitizeMonitorHumanPolicy(monitorHumanProfileState.policy);
    const curP = MONITOR_HUMAN_PROFILES[monitorHumanProfileState.profile] || MONITOR_HUMAN_PROFILES.natural;
    if (!pol.autoSyncClients || curP.id === 'off') return;
    if ((now - lastHumanAutoSyncSweepAt) < 12000) return;
    lastHumanAutoSyncSweepAt = now;
    monitorHumanAutoSyncBusy = true;
    try {
      const chars = buildMonitorSnapshot(now).characters || [];
      const toSync = [];
      for (const c of chars) {
        if (!c || !c.tabId || !c.online || c.stale || c.basicOnly || !c.controlCapable || c.pkEnabled || c.dead) continue;
        const cp = String(c.squadHumanProfile || '').trim();
        if (!cp || cp === 'off') continue;
        const subDrift = (typeof c.humanAutoBreakOn === 'boolean' && c.humanAutoBreakOn !== pol.humanAutoBreakOn)
          || (typeof c.humanThresholdDriftOn === 'boolean' && c.humanThresholdDriftOn !== pol.humanThresholdDriftOn)
          || (typeof c.humanPostKillJitterOn === 'boolean' && c.humanPostKillJitterOn !== pol.humanPostKillJitterOn);
        if (cp === curP.id && !subDrift) continue;
        const lastTry = monitorHumanAutoSyncCooldown.get(c.tabId) || 0;
        if ((now - lastTry) < 90000) continue;
        monitorHumanAutoSyncCooldown.set(c.tabId, now);
        toSync.push(c.tabId);
      }
      if (monitorHumanAutoSyncCooldown.size > 300) {
        for (const [tid, ts] of monitorHumanAutoSyncCooldown) if ((now - ts) > 300000) monitorHumanAutoSyncCooldown.delete(tid);
      }
      if (toSync.length > 0) {
        const r = await dispatchMonitorControl({
          action: 'squad-human-profile',
          targets: toSync,
          payload: buildHumanClientSyncPayload(curP.id, pol),
          skipPk: true,
          staggerMs: 0,
          humanStagger: true
        });
        const cnt = Number(r?.dispatchedCount) || 0;
        if (cnt > 0) {
          monitorHumanAudit.autoSyncedTabs += cnt;
          monitorHumanAudit.lastAutoSyncAt = now;
          scheduleMonitorBroadcast(true);
        }
      }
    } catch (_) {}
    finally { monitorHumanAutoSyncBusy = false; }
  };

  let lastSquadHousekeepAt = 0;
  const monitorKeepaliveTimer = setInterval(() => {
    const now = Date.now();
    const rawLag = Math.max(0, (now - (stabilityState.lastTickAt || now)) - 2000);
    stabilityState.lastTickAt = now;
    if (rawLag < 60000) {
      stabilityState.elLagMs = Math.round(stabilityState.elLagMs * 0.65 + rawLag * 0.35);
      if (rawLag > stabilityState.elLagMaxMs) stabilityState.elLagMaxMs = Math.round(rawLag);
    }
    if (monitorWsClients.size) broadcastMonitorSnapshotNow({ keepaliveOnly: true });
    // Proactive server->tab WS wakeup: bypasses Chrome background tab IntensiveWakeUpThrottling
    if (!monitorKeepaliveTimer._lastTabWakeAt || (now - monitorKeepaliveTimer._lastTabWakeAt) >= 4000) {
      monitorKeepaliveTimer._lastTabWakeAt = now;
      const wakeFrame = wsEncodeFrame(0x1, Buffer.from('{"type":"ping-req","ts":' + now + '}', 'utf8'));
      const wakeClient = (wc) => {
        if (!wc || !wc.socket || wc.socket.destroyed || !wc.socket.writable) return;
        const idle = now - (wc.lastSeenAt || now);
        if (idle > 65000) {
          try { wc.socket.destroy(); } catch (_) {}
          return;
        }
        if (idle >= 7500 && (now - (wc.lastPingReqAt || 0)) >= 6000) {
          wc.lastPingReqAt = now;
          wsSendRawFrame(wc.socket, wakeFrame, { droppable: true });
        }
      };
      for (const wc of [...monitorTabWsClients.values()]) wakeClient(wc);
      for (const ch of squadChannels.values()) {
        for (const wc of [...ch.wsClients]) wakeClient(wc);
      }
    }
    Promise.resolve().then(() => runServerAutoReviveTick(now)).catch(() => {});
    Promise.resolve().then(() => runSustainedModeCoordinator(now)).catch(() => {});
    Promise.resolve().then(() => runCharSpotCoordinator(now)).catch(() => {});
    Promise.resolve().then(() => runHitReturnCoordinator(now)).catch(() => {});
    Promise.resolve().then(() => runHumanAutoSyncSweep(now)).catch(() => {});
    if (monitorMoveAll.active) {
      if (monitorMoveAll.kind === 'char') { try { syncMoveAllCharTarget(now); } catch (_) {} }
      Promise.resolve().then(() => runMoveAllAutoRetryTick(now)).catch(() => {});
    }
    if (monitorAutoParty.enabled && !autoPartyRunning && (now - autoPartyLastRunAt) >= 4000) {
      Promise.resolve().then(() => runAutoPartyCoordinator({ forceNow: false })).catch(() => {});
    } else if (!monitorAutoParty.enabled && monitorAutoParty.autoCloseRecruit !== false && autoPartyRecruitOpenedByUs.size > 0 && !autoPartyRunning && (now - autoPartyLastRunAt) >= 4000) {
      autoPartyLastRunAt = now;
      Promise.resolve().then(() => sweepAutoPartyRecruitClose()).catch(() => {});
    }
    if (now - lastSquadHousekeepAt >= 15000) {
      lastSquadHousekeepAt = now;
      for (const mc of [...monitorWsClients]) {
        const idleMs = now - (mc.lastSeenAt || mc.openedAt || now);
        if (!mc.socket || mc.socket.destroyed || !mc.socket.writable || idleMs > 180000) {
          monitorWsClients.delete(mc);
          try { mc.socket?.destroy(); } catch (_) {}
        } else if (idleMs > 45000) {
          try { mc.socket.write(wsEncodeFrame(0x9, Buffer.alloc(0))); } catch (_) {
            monitorWsClients.delete(mc);
          }
        }
      }
      for (const [qTid, q] of monitorCmdQueues) {
        const alive = Array.isArray(q) ? q.filter(c => c && (now - (c.issuedAt || now)) <= MONITOR_CMD_TTL_MS) : [];
        if (!alive.length) monitorCmdQueues.delete(qTid);
        else if (alive.length !== q.length) monitorCmdQueues.set(qTid, alive);
      }
      for (const [tid, rec] of monitorTabs) {
        if (!rec || (now - (rec.updatedAt || 0)) > MONITOR_EXPIRE_MS) {
          monitorTabs.delete(tid);
          monitorHeavyRevs.delete(tid);
        }
      }
      for (const tid of monitorHeavyRevs.keys()) {
        if (!monitorTabs.has(tid)) monitorHeavyRevs.delete(tid);
      }
      for (const [tid, report] of monitorReportOrder) {
        if (now - report.at > MONITOR_EXPIRE_MS) monitorReportOrder.delete(tid);
      }
      for (const [ck, closedAt] of monitorClosedTabs) {
        if ((now - (closedAt || 0)) > 120000) monitorClosedTabs.delete(ck);
      }
      for (const [lk, led] of monitorLedgers) {
        if (!led || (now - (led.updatedAt || 0)) > (MONITOR_WINDOW_MS * 3)) monitorLedgers.delete(lk);
      }
      for (const [mid, m] of monitorFindMissions) {
        if (!m || (now - (Number(m.createdAt || m.startedAt) || 0)) > 900000) monitorFindMissions.delete(mid);
      }
      for (const [tk, exp] of monitorTabBusyUntil) if (exp < now - 60000) monitorTabBusyUntil.delete(tk);
      for (const [ik, exp] of monitorIpBusyUntil) if (exp < now - 60000) monitorIpBusyUntil.delete(ik);
      for (const [hk, ts] of monitorIdentityHinted) if ((now - ts) > 180000) monitorIdentityHinted.delete(hk);
      for (const [uk, ts] of monitorUrlAutoPushed) if ((now - ts) > 180000) monitorUrlAutoPushed.delete(uk);
      for (const [rk, ts] of autoPartyRecruitOpenedByUs) if ((now - ts) > 300000) autoPartyRecruitOpenedByUs.delete(rk);
      for (const [ak, ts] of aiAutopilotCooldowns) if ((now - ts) > 7200000) aiAutopilotCooldowns.delete(ak);
      while (aiAutopilotHourlyTs.length && (now - aiAutopilotHourlyTs[0]) > 3600000) aiAutopilotHourlyTs.shift();
      // AI Task Watchdog: stagger-aware dispatched timeout, offline/interrupted running timeout, and frozen-run guard
      if (aiRuns.length > 0) {
        let aiWdDirty = false;
        const liveSnapChars = new Map();
        for (const [tid, rec] of monitorTabs) liveSnapChars.set(tid, { online: (now - (rec.updatedAt || 0)) <= MONITOR_STALE_MS, aiStage: rec.aiExecStage || '', aiTaskId: rec.aiExecTaskId || '' });
        for (const ns of remoteNodeStates.values()) {
          for (const rc of remoteCharacterView(ns, now)) {
            if (rc?.tabId) liveSnapChars.set(rc.tabId, { online: !!rc.online && !rc.stale, aiStage: rc.aiExecStage || '', aiTaskId: rc.aiExecTaskId || '' });
          }
        }
        for (const run of aiRuns.slice(0, 5)) {
          if (!run || !run.executed || !run.charStates) continue;
          for (const cs of Object.values(run.charStates)) {
            if (!cs) continue;
            const refAt = Number(cs.at) || Number(run.executedAt) || now;
            const ageMs = now - refAt;
            const live = liveSnapChars.get(cs.tabId);
            const liveRunningThis = !!(live && live.online && live.aiStage && (!live.aiTaskId || live.aiTaskId === run.runId));
            const hasLongTravel = !!(run.plan?.audit?.hasLongTravel || (Array.isArray(run.plan?.steps) && run.plan.steps.some(s => s && s.op === 'group-hunt' && (Number(s.mapId) === 310 || Number(s.mapId) === 400 || Number(s.teleportId) === 93400 || [43, 44, 45, 46, 47, 50].includes(Number(s.mapId)) || Number(s.toiFloor) > 0 || (Number(s.mapId) >= 101 && Number(s.mapId) <= 200)))));
            const runMaxStaleMs = hasLongTravel ? 960000 : 720000;
            const dispDeadline = Math.max(refAt + 45000, (Number(cs.expectedStartAt) || refAt) + 35000);
            if (cs.status === 'dispatched' && now > dispDeadline && !liveRunningThis) {
              cs.status = cs.doneSteps > 0 ? 'partial' : 'failed';
              cs.unfinishedReason = !live || !live.online
                ? '⚠ 派發逾時：角色分頁已離線或斷訊'
                : (live.aiTaskId && live.aiTaskId !== run.runId
                  ? '⚠ 任務已被新指令覆蓋未執行'
                  : '⚠ 派發逾時：分頁未回應開始執行（請確認腳本版本或按 F5）');
              cs.detail = cs.unfinishedReason;
              cs.finishedAt = now;
              if (Array.isArray(cs.stepResults)) {
                for (const sr of cs.stepResults) if (sr && (sr.status === 'pending' || sr.status === 'running')) { sr.status = 'failed'; sr.reason = '派發逾時未回應'; }
              }
              aiWdDirty = true;
            } else if (cs.status === 'running' && ((ageMs > 45000 && !liveRunningThis) || ageMs > runMaxStaleMs)) {
              cs.status = cs.doneSteps > 0 ? 'partial' : 'failed';
              cs.unfinishedReason = ageMs > runMaxStaleMs
                ? `⚠ 任務執行停滯逾時 (${Math.round(runMaxStaleMs / 60000)}m 無進展)`
                : ((!live || !live.online)
                  ? '⚠ 執行中分頁斷線或離線超時 (45s)'
                  : (live.aiTaskId && live.aiTaskId !== run.runId
                    ? '⚠ 任務已被新 AI 指令取代中斷'
                    : '⚠ 任務執行中斷未收到完成回執（分頁可能已重整）'));
              cs.detail = cs.unfinishedReason;
              cs.finishedAt = now;
              if (Array.isArray(cs.stepResults)) {
                for (const sr of cs.stepResults) if (sr && (sr.status === 'pending' || sr.status === 'running')) { sr.status = 'aborted'; sr.reason = ageMs > runMaxStaleMs ? '執行停滯逾時' : '執行中斷逾時'; }
              }
              aiWdDirty = true;
            }
          }
        }
        if (aiWdDirty) {
          scheduleSaveAiRuns();
          scheduleMonitorBroadcast(true);
        }
        // Adaptive Self-Healing Auto-Retry: once per run for transient partial/failed steps
        if (monitorAiConfig.autoHealRetry !== false && typeof autoHealRetryAiRun === 'function') {
          const PERMANENT_ERR_RE = /金幣不足|死亡|PK|手動中止|升級|找不到|未支援|略過|被新.*覆蓋|取代中斷/;
          for (const run of aiRuns.slice(0, 3)) {
            if (!run || !run.executed || !run.charStates || run.autoRetryCount >= 1 || run._autoRetryPending) continue;
            if (run.provider === 'autopilot' || run.via === 'autopilot') continue;
            const ageMs = now - (Number(run.executedAt || run.at) || 0);
            if (ageMs < 15000 || ageMs > 900000) continue;
            const states = Object.values(run.charStates).filter(Boolean);
            if (!states.length) continue;
            const inFlight = states.some(cs => cs.status === 'running' || cs.status === 'dispatched');
            if (inFlight) continue;
            const retryableTabs = states.filter(cs =>
              (cs.status === 'failed' || cs.status === 'partial') &&
              cs.tabId && !String(cs.tabId).startsWith('server:') &&
              !PERMANENT_ERR_RE.test(String(cs.unfinishedReason || cs.detail || ''))
            ).map(cs => cs.tabId);
            if (retryableTabs.length > 0) {
              run._autoRetryPending = true;
              const healRunId = run.runId;
              const healGen = aiCancelGen;
              const tm = setTimeout(() => {
                aiFollowupTimers.delete(tm);
                if (aiCancelGen !== healGen) return;
                Promise.resolve(autoHealRetryAiRun(healRunId, retryableTabs)).catch(() => {});
              }, 12000);
              if (typeof tm.unref === 'function') tm.unref();
              aiFollowupTimers.add(tm);
            }
          }
        }
      }
      // Autonomous AI Autopilot: closed-loop fleet self-healing & optimization
      if (aiAutopilot.enabled && !aiBusy && !aiAutopilotRunning && typeof evaluateAiAutopilot === 'function') {
        Promise.resolve(evaluateAiAutopilot({ manual: false })).catch(() => {});
      }
      // Autonomous AI Scheduler: trigger enabled interval playbooks when due
      if (aiSchedules.length > 0 && typeof runAiScheduledPlaybook === 'function') {
        for (const sch of aiSchedules) {
          if (!sch || !sch.enabled || sch._running) continue;
          if (now >= (Number(sch.nextRunAt) || 0)) {
            sch._running = true;
            sch.nextRunAt = now + Math.max(5, Number(sch.intervalMin) || 60) * 60000;
            Promise.resolve(runAiScheduledPlaybook(sch, now))
              .catch(() => {})
              .finally(() => { sch._running = false; });
          }
        }
      }
      for (const [mTid, mwc] of [...monitorTabWsClients]) {
        const mIdle = now - (mwc.lastSeenAt || mwc.openedAt || now);
        if (!mwc.socket || mwc.socket.destroyed || !mwc.socket.writable || mIdle > SQUAD_WS_IDLE_REAP_MS) {
          if (typeof mwc.cleanup === 'function') mwc.cleanup();
          else monitorTabWsClients.delete(mTid);
          try { mwc.socket?.destroy(); } catch (_) {}
        } else if (mIdle > 18000) {
          try { mwc.socket.write(wsEncodeFrame(0x9, Buffer.alloc(0))); } catch (_) {
            if (typeof mwc.cleanup === 'function') mwc.cleanup();
          }
        }
      }
      for (const [ck, c] of squadChannels) {
        for (const wc of [...c.wsClients]) {
          const wIdle = now - (wc.lastSeenAt || wc.openedAt || now);
          if (!wc.socket || wc.socket.destroyed || !wc.socket.writable || wIdle > SQUAD_WS_IDLE_REAP_MS) {
            c.wsClients.delete(wc);
            for (const tm of wc.delayTimers) clearTimeout(tm);
            wc.delayTimers.clear();
            try { wc.socket.destroy(); } catch (_) {}
          } else if (wIdle > 18000) {
            try { wc.socket.write(wsEncodeFrame(0x9, Buffer.alloc(0))); } catch (_) {
              if (typeof wc.cleanup === 'function') wc.cleanup();
              else c.wsClients.delete(wc);
            }
          }
        }
        pruneSquadChannel(c, now);
        if (!c.wsClients.size && !c.waiters.size && !c.peers.size && !c.peerGraceTimers.size && (now - (c.lastActivityAt || 0)) > 300000) {
          squadChannels.delete(ck);
        }
      }
    }
  }, 2000);
  if (typeof monitorKeepaliveTimer.unref === 'function') monitorKeepaliveTimer.unref();
  onLocalIpResolvedBroadcast = () => { scheduleMonitorBroadcast(true); };

  const ingestMonitorTelemetry = (raw, via = 'http') => {
    if (!raw || typeof raw !== 'object') return { ok: false, error: 'INVALID_TELEMETRY' };
    const tabId = String(raw.tabId || '').trim().slice(0, 64);
    if (!tabId) return { ok: false, error: 'MISSING_TAB_ID' };
    const now = Date.now();
    // Legacy clients omit reportSeq. Once a tab uses ordering, do not let a
    // slower legacy request, a duplicate, or a delayed bye roll it back.
    const lastReport = monitorReportOrder.get(tabId);
    const seq = raw.reportSeq;
    if (seq !== undefined && (!Number.isSafeInteger(seq) || seq <= 0)) {
      return { ok: false, error: 'INVALID_REPORT_SEQ' };
    }
    if (lastReport && now - lastReport.at <= MONITOR_EXPIRE_MS && !(seq > lastReport.seq)) {
      return { ok: true, ignored: true, commands: [] };
    }
    if (seq !== undefined) monitorReportOrder.set(tabId, { seq, at: now });
    if (raw.type === 'telemetry-bye') {
      monitorTabs.delete(tabId);
      monitorHeavyRevs.delete(tabId);
      monitorCmdQueues.delete(tabId);
      monitorClosedTabs.set(tabId, Date.now());
      scheduleMonitorBroadcast(true);
      return { ok: true, removed: true };
    }
    monitorClosedTabs.delete(tabId);
    const srv = normSquadSrv(raw.server || raw._srv || '') || 's2';
    const charId = Number(raw.charId) || 0;
    const charName = String(raw.charName || '').trim().slice(0, 48);
    const loginAccountIn = String(raw.loginAccount || '').trim().slice(0, 80);
    const charKey = srv + ':' + (charId > 0 ? charId : (charName || (loginAccountIn ? ('acct:' + loginAccountIn.toLowerCase()) : tabId)));
    const led = getMonitorLedger(charKey);
    pruneMonitorLedger(led, now);
    led.updatedAt = now;

    const sessAt = Number(raw.sessionStartedAt) || 0;
    const goldLootSess = Math.max(0, Math.round(Number(raw.goldLootSession) || 0));
    const expGainSess = Math.max(0, Math.round(Number(raw.expGainSession) || 0));
    const killsSess = Math.max(0, Math.round(Number(raw.killsSession) || 0));
    const curGold = (raw.gold != null && Number.isFinite(Number(raw.gold))) ? Math.round(Number(raw.gold)) : null;

    if (sessAt > 0 && sessAt === led.sessionStartedAt) {
      const dLoot = goldLootSess - (led.lastGoldLootSession || 0);
      if (dLoot > 0 && dLoot <= 5000000) led.goldLootLog.push({ t: now, v: dLoot });
      const dExp = expGainSess - (led.lastExpGainSession || 0);
      if (dExp > 0 && dExp <= 5e8) led.expLog.push({ t: now, v: dExp });
      const dKills = killsSess - (led.lastKillsSession || 0);
      if (dKills > 0 && dKills <= 500) led.killLog.push({ t: now, v: dKills });
    } else if (sessAt > 0) {
      // New tab session (e.g., after F5): keep existing 10m rolling history and anchor new session baseline!
      const isFreshNewSession = led.sessionStartedAt > 0 && sessAt > led.sessionStartedAt && (now - sessAt) <= MONITOR_WINDOW_MS;
      led.sessionStartedAt = sessAt;
      if (isFreshNewSession) {
        if (goldLootSess > 0 && goldLootSess <= 5000000) led.goldLootLog.push({ t: now, v: goldLootSess });
        if (expGainSess > 0 && expGainSess <= 5e8) led.expLog.push({ t: now, v: expGainSess });
        if (killsSess > 0 && killsSess <= 500) led.killLog.push({ t: now, v: killsSess });
      }
    }
    led.lastGoldLootSession = goldLootSess;
    led.lastExpGainSession = expGainSess;
    led.lastKillsSession = killsSess;
    if (raw.inWorld && curGold !== null && curGold >= 0) {
      if (led.lastGold !== null) {
        const dNet = curGold - led.lastGold;
        if (dNet !== 0 && Math.abs(dNet) < 500000000) led.goldNetLog.push({ t: now, v: dNet });
      }
      led.lastGold = curGold;
    }

    const lastTab = monitorTabs.get(tabId);
    const prev = lastTab?.charKey === charKey ? lastTab : null;
    if (lastTab && !prev) {
      monitorHeavyRevs.delete(tabId);
      monitorCmdQueues.delete(tabId);
    }
    const rec = {
      tabId,
      charKey,
      server: srv,
      charId,
      charName: charName || prev?.charName || (loginAccountIn ? ('🔑 ' + loginAccountIn) : ('#' + tabId.slice(0, 6))),
      classType: Number.isFinite(Number(raw.classType)) ? Number(raw.classType) : -1,
      className: String(raw.className || '').slice(0, 16),
      level: Math.max(0, Math.round(Number(raw.level) || 0)),
      profileName: String(raw.profileName || '').slice(0, 48),
      ver: String(raw.ver || raw._ver || '').slice(0, 32),
      hotUpdateCap: !!raw.hotUpdateCap,
      coreAbi: String(raw.coreAbi || '').slice(0, 32),
      hotUpdateCount: Math.max(0, Math.round(Number(raw.hotUpdateCount) || 0)),
      lastHotUpdateAt: Math.max(0, Math.round(Number(raw.lastHotUpdateAt) || 0)),
      browserId: String(raw.browserId || raw._bid || '').slice(0, 64),
      inWorld: !!raw.inWorld,
      dead: !!raw.dead,
      reconnecting: !!raw.reconnecting,
      linkState: String(raw.linkState || '').slice(0, 16),
      mapId: raw.mapId != null && Number.isFinite(Number(raw.mapId)) ? Number(raw.mapId) : null,
      mapName: String(raw.mapName || '').slice(0, 48),
      x: raw.x != null && Number.isFinite(Number(raw.x)) ? Math.round(Number(raw.x)) : null,
      y: raw.y != null && Number.isFinite(Number(raw.y)) ? Math.round(Number(raw.y)) : null,
      zoneKind: String(raw.zoneKind || 'normal').slice(0, 16),
      polyName: String(raw.polyName || '').slice(0, 32),
      hp: raw.hp != null && Number.isFinite(Number(raw.hp)) ? Math.round(Number(raw.hp)) : null,
      maxHp: raw.maxHp != null && Number.isFinite(Number(raw.maxHp)) ? Math.round(Number(raw.maxHp)) : null,
      hpPct: raw.hpPct != null && Number.isFinite(Number(raw.hpPct)) ? Math.max(0, Math.min(100, Math.round(Number(raw.hpPct)))) : null,
      mp: raw.mp != null && Number.isFinite(Number(raw.mp)) ? Math.round(Number(raw.mp)) : null,
      maxMp: raw.maxMp != null && Number.isFinite(Number(raw.maxMp)) ? Math.round(Number(raw.maxMp)) : null,
      mpPct: raw.mpPct != null && Number.isFinite(Number(raw.mpPct)) ? Math.max(0, Math.min(100, Math.round(Number(raw.mpPct)))) : null,
      weightPct: raw.weightPct != null && Number.isFinite(Number(raw.weightPct)) ? Math.round(Number(raw.weightPct) * 10) / 10 : null,
      weightWarn: String(raw.weightWarn || '').slice(0, 16),
      bagPct: raw.bagPct != null && Number.isFinite(Number(raw.bagPct)) ? Math.round(Number(raw.bagPct)) : null,
      foodPct: raw.foodPct != null && Number.isFinite(Number(raw.foodPct)) ? Math.round(Number(raw.foodPct)) : null,
      ac: raw.ac != null && Number.isFinite(Number(raw.ac)) ? Math.round(Number(raw.ac)) : null,
      mr: raw.mr != null && Number.isFinite(Number(raw.mr)) ? Math.round(Number(raw.mr)) : null,
      lawful: raw.lawful != null && Number.isFinite(Number(raw.lawful)) ? Math.round(Number(raw.lawful)) : null,
      debuffs: Array.isArray(raw.debuffs) ? raw.debuffs.slice(0, 8).map(x => String(x).slice(0, 12)) : [],
      nearbyPc: Math.max(0, Math.round(Number(raw.nearbyPc) || 0)),
      nearbyMob: Math.max(0, Math.round(Number(raw.nearbyMob) || 0)),
      exp: raw.exp != null && Number.isFinite(Number(raw.exp)) ? Math.round(Number(raw.exp)) : null,
      expPct: raw.expPct != null && Number.isFinite(Number(raw.expPct)) ? Math.round(Number(raw.expPct) * 1000) / 1000 : null,
      expGainSession: expGainSess,
      exp10m: Math.max(0, Math.round(Number(raw.exp10m) || 0)),
      killsSession: killsSess,
      kills10m: Math.max(0, Math.round(Number(raw.kills10m) || 0)),
      deathsSession: Math.max(0, Math.round(Number(raw.deathsSession) || 0)),
      gold: curGold,
      goldLootSession: goldLootSess,
      goldNetSession: Math.round(Number(raw.goldNetSession) || 0),
      gold10m: Math.max(0, Math.round(Number(raw.gold10m) || 0)),
      goldSinceAuto: (raw.goldSinceAuto != null && Number.isFinite(Number(raw.goldSinceAuto))) ? Math.round(Number(raw.goldSinceAuto)) : null,
      autoStartAt: Math.max(0, Math.round(Number(raw.autoStartAt) || 0)),
      autoStartKind: String(raw.autoStartKind || prev?.autoStartKind || '').slice(0, 12),
      autoLootCount: Math.max(0, Math.round(Number(raw.autoLootCount) || 0)),
      autoLootItems: (() => {
        if (Array.isArray(raw.autoLootItems)) {
          const clean = [];
          for (const it of raw.autoLootItems.slice(0, 80)) {
            if (!it || typeof it !== 'object') continue;
            const name = String(it.name || '').trim().slice(0, 64);
            if (!name) continue;
            clean.push({
              name,
              count: Math.max(1, Math.round(Number(it.count) || 1)),
              bless: Number.isFinite(Number(it.bless)) ? (Number(it.bless) & 3) : 1,
              en: Number.isFinite(Number(it.en)) ? Math.max(-10, Math.min(30, Math.round(Number(it.en)))) : 0,
              cat: String(it.cat || '').trim().slice(0, 16),
              at: Number.isFinite(Number(it.at)) && Number(it.at) > 0 ? Math.round(Number(it.at)) : now
            });
          }
          return clean;
        }
        if (Math.max(0, Math.round(Number(raw.autoLootCount) || 0)) === 0) return [];
        return Array.isArray(prev?.autoLootItems) ? prev.autoLootItems : [];
      })(),
      squadRole: String(raw.squadRole || 'off').slice(0, 16),
      squadActive: !!raw.squadActive,
      squadChannel: Math.max(1, Math.min(9, Math.round(Number(raw.squadChannel) || 1))),
      squadFollowMode: String(raw.squadFollowMode || '').slice(0, 20),
      squadHumanProfile: String(raw.squadHumanProfile || prev?.squadHumanProfile || '').slice(0, 16),
      humanPersona: Number.isFinite(Number(raw.humanPersona)) && Number(raw.humanPersona) > 0 ? Math.round(Number(raw.humanPersona) * 100) / 100 : (Number(prev?.humanPersona) || 0),
      humanFatigue: Number.isFinite(Number(raw.humanFatigue)) && Number(raw.humanFatigue) > 0 ? Math.round(Number(raw.humanFatigue) * 1000) / 1000 : (Number(prev?.humanFatigue) || 0),
      humanBreaks: Number.isFinite(Number(raw.humanBreaks)) ? Math.max(0, Math.round(Number(raw.humanBreaks))) : (Number(prev?.humanBreaks) || 0),
      humanBreaking: raw.humanBreaking === true,
      ...(typeof raw.humanAutoBreakOn === 'boolean' ? { humanAutoBreakOn: raw.humanAutoBreakOn } : (typeof prev?.humanAutoBreakOn === 'boolean' ? { humanAutoBreakOn: prev.humanAutoBreakOn } : {})),
      ...(typeof raw.humanThresholdDriftOn === 'boolean' ? { humanThresholdDriftOn: raw.humanThresholdDriftOn } : (typeof prev?.humanThresholdDriftOn === 'boolean' ? { humanThresholdDriftOn: prev.humanThresholdDriftOn } : {})),
      ...(typeof raw.humanPostKillJitterOn === 'boolean' ? { humanPostKillJitterOn: raw.humanPostKillJitterOn } : (typeof prev?.humanPostKillJitterOn === 'boolean' ? { humanPostKillJitterOn: prev.humanPostKillJitterOn } : {})),
      squadFollowAllActive: !!raw.squadFollowAllActive,
      squadFollowAllPhase: String(raw.squadFollowAllPhase || 'idle').slice(0, 20),
      squadSupportOnly: !!raw.squadSupportOnly,
      squadRelayTransport: String(raw.squadRelayTransport || '').slice(0, 16),
      squadRelayConnected: !!raw.squadRelayConnected,
      squadCmdLagMs: Number.isFinite(Number(raw.squadCmdLagMs)) ? Math.round(Number(raw.squadCmdLagMs)) : -1,
      squadStatus: String(raw.squadStatus || '').slice(0, 120),
      squadDutyOn: !!raw.squadDutyOn,
      squadLeaderNameCfg: String(raw.squadLeaderNameCfg || '').slice(0, 48),
      squadOnlyCheckedOn: !!raw.squadOnlyCheckedOn,
      squadFollowAllActionsOn: raw.squadFollowAllActionsOn !== false,
      squadFollowAutoOn: !!raw.squadFollowAutoOn,
      squadPendingState: String(raw.squadPendingState || '').slice(0, 80),
      squadCmdStatus: String(raw.squadCmdStatus || '').slice(0, 120),
      squadBlocker: String(raw.squadBlocker || '').slice(0, 160),
      edisonAutoOn: !!raw.edisonAutoOn,
      gameAutoOn: !!raw.gameAutoOn,
      autoMode: String(raw.autoMode || 'off').slice(0, 16),
      manualTakeover: raw.manualTakeover === true,
      manualTakeoverReason: raw.manualTakeover === true ? String(raw.manualTakeoverReason || '').slice(0, 48) : '',
      manualTakeoverAt: raw.manualTakeover === true ? Math.max(0, Math.round(Number(raw.manualTakeoverAt) || 0)) : 0,
      marketRunActive: raw.marketRunActive === true,
      newbieAutoActive: raw.newbieAutoActive === true,
      autoHuntMode: String(raw.autoHuntMode || '').slice(0, 16),
      autoMessage: String(raw.autoMessage || '').slice(0, 120),
      autoStopReason: String(raw.autoStopReason || '').slice(0, 80),
      pkEnabled: !!raw.pkEnabled,
      pkTargetName: String(raw.pkTargetName || '').slice(0, 48),
      pkFromSquad: !!raw.pkFromSquad,
      pkPhase: String(raw.pkPhase || '').slice(0, 24),
      pkReason: String(raw.pkReason || '').slice(0, 120),
      tripStage: String(raw.tripStage || '').slice(0, 24),
      deathReturnStage: String(raw.deathReturnStage || '').slice(0, 24),
      pathHuntStage: String(raw.pathHuntStage || '').slice(0, 24),
      knockoutEvent: (raw.knockoutEvent && typeof raw.knockoutEvent === 'object' && !Array.isArray(raw.knockoutEvent)) ? {
        id: Math.max(0, Math.round(Number(raw.knockoutEvent.id) || 0)),
        at: Math.max(0, Math.round(Number(raw.knockoutEvent.at) || 0)),
        kind: String(raw.knockoutEvent.kind || '').slice(0, 24),
        reason: String(raw.knockoutEvent.reason || '').slice(0, 96),
        fromMap: raw.knockoutEvent.fromMap != null && Number.isFinite(Number(raw.knockoutEvent.fromMap)) ? Math.round(Number(raw.knockoutEvent.fromMap)) : null,
        fromX: raw.knockoutEvent.fromX != null && Number.isFinite(Number(raw.knockoutEvent.fromX)) ? Math.round(Number(raw.knockoutEvent.fromX)) : null,
        fromY: raw.knockoutEvent.fromY != null && Number.isFinite(Number(raw.knockoutEvent.fromY)) ? Math.round(Number(raw.knockoutEvent.fromY)) : null
      } : null,
      groupHuntStage: String(raw.groupHuntStage || '').slice(0, 24),
      groupHuntTarget: String(raw.groupHuntTarget || '').slice(0, 64),
      groupHuntStatus: String(raw.groupHuntStatus || '').slice(0, 120),
      groupHuntOutcome: String(raw.groupHuntOutcome || '').slice(0, 16),
      groupHuntReason: String(raw.groupHuntReason || '').slice(0, 120),
      groupHuntCode: String(raw.groupHuntCode || '').slice(0, 24),
      groupHuntCmdId: String(raw.groupHuntCmdId || '').slice(0, 64),
      groupHuntUpdatedAt: Math.max(0, Math.round(Number(raw.groupHuntUpdatedAt) || 0)),
      followCharStage: String(raw.followCharStage || '').slice(0, 24),
      followCharTarget: String(raw.followCharTarget || '').slice(0, 48),
      followCharMode: String(raw.followCharMode || '').slice(0, 16),
      followCharStatus: String(raw.followCharStatus || '').slice(0, 96),
      walking: !!raw.walking,
      lastTransit: (raw.lastTransit && typeof raw.lastTransit === 'object' && !Array.isArray(raw.lastTransit)) ? raw.lastTransit : (prev?.lastTransit && (now - (Number(prev.lastTransit.at) || 0)) < 60000 ? prev.lastTransit : null),
      groupFindStage: String(raw.groupFindStage || '').slice(0, 24),
      groupFindTarget: String(raw.groupFindTarget || '').slice(0, 64),
      inParty: !!raw.inParty,
      partyIsLeader: !!raw.partyIsLeader,
      partyLeaderId: Math.max(0, Math.round(Number(raw.partyLeaderId) || 0)),
      partyLeaderName: String(raw.partyLeaderName || '').slice(0, 48),
      partyCount: Math.max(0, Math.min(16, Math.round(Number(raw.partyCount) || 0))),
      partyRecruitOpen: !!raw.partyRecruitOpen,
      autoPartyStage: String(raw.autoPartyStage || '').slice(0, 24),
      autoPartyStatus: String(raw.autoPartyStatus || '').slice(0, 96),
      aiExecStage: String(raw.aiExecStage || '').slice(0, 24),
      aiExecStatus: String(raw.aiExecStatus || '').slice(0, 110),
      aiExecTaskId: String(raw.aiExecTaskId || '').slice(0, 48),
      aiExecStepIdx: Math.max(0, Math.round(Number(raw.aiExecStepIdx) || 0)),
      aiExecStepTotal: Math.max(0, Math.round(Number(raw.aiExecStepTotal) || 0)),
      aiExecDoneSteps: Math.max(0, Math.round(Number(raw.aiExecDoneSteps) || 0)),
      aiExecFailedSteps: Math.max(0, Math.round(Number(raw.aiExecFailedSteps) || 0)),
      aiExecSpentGold: Math.max(0, Math.round(Number(raw.aiExecSpentGold) || 0)),
      aiExecStepResults: Array.isArray(raw.aiExecStepResults) ? normalizeAiStepResults(raw.aiExecStepResults) : (raw.aiExecStage ? (prev?.aiExecStepResults || null) : null),
      aiBrief: (raw.aiBrief && typeof raw.aiBrief === 'object' && !Array.isArray(raw.aiBrief)) ? raw.aiBrief : (prev?.aiBrief || null),
      nativeAuto: (raw.nativeAuto && typeof raw.nativeAuto === 'object' && !Array.isArray(raw.nativeAuto)) ? raw.nativeAuto : (prev?.nativeAuto || null),
      bagInv: (() => {
        const bi = raw.bagInv;
        if (!bi || typeof bi !== 'object' || Array.isArray(bi) || !Array.isArray(bi.items)) return prev?.bagInv || null;
        const clean = [];
        for (const it of bi.items.slice(0, 260)) {
          if (!it || typeof it !== 'object') continue;
          const tid = Math.abs(Math.round(Number(it.tid) || 0));
          if (!(tid > 0)) continue;
          clean.push({
            tid,
            n: String(it.n || ('道具 ' + tid)).slice(0, 48),
            c: String(it.c || '道具').slice(0, 12),
            q: Math.max(0, Math.round(Number(it.q) || 0)),
            m: it.m === 's' ? 's' : (it.m === 'd' ? 'd' : ''),
            p: it.p ? 1 : 0,
            s: it.s ? 1 : 0
          });
        }
        return {
          maxSell: Math.max(1, Math.min(500, Math.round(Number(bi.maxSell) || 100))),
          flagsOn: !!bi.flagsOn,
          sellCount: Math.max(0, Math.round(Number(bi.sellCount) || 0)),
          items: clean
        };
      })(),
      petState: (() => {
        const ps = raw.petState;
        if (!ps || typeof ps !== 'object' || Array.isArray(ps)) return prev?.petState || null;
        const cleanCols = Array.isArray(ps.collars) ? ps.collars.slice(0, 24).filter(p => p && Number(p.collar) > 0).map(p => ({
          collar: Math.round(Number(p.collar) || 0),
          name: String(p.name || '寵物').slice(0, 32),
          lv: Math.max(0, Math.round(Number(p.lv) || 0)),
          hp: Math.max(0, Math.round(Number(p.hp) || 0)),
          mhp: Math.max(0, Math.round(Number(p.mhp) || 0)),
          state: Math.max(0, Math.min(2, Math.round(Number(p.state) || 0))),
          pct: Math.max(0, Math.min(99, Math.round(Number(p.pct) || 0))),
          pot: Math.max(0, Math.min(2, Math.round(Number(p.pot) || 0))),
          green: !!p.green,
          gmode: Math.max(0, Math.min(2, Math.round(Number(p.gmode) || 0))),
          heal: Math.max(0, Math.round(Number(p.heal) || 0)),
          revive: !!p.revive,
          reviveMode: Math.max(0, Math.min(2, Math.round(Number(p.reviveMode ?? 1)))),
          summon: !!p.summon
        })) : [];
        const cleanComps = Array.isArray(ps.comps) ? ps.comps.slice(0, 12).filter(cp => cp && Number(cp.id) > 0).map(cp => ({
          id: Math.round(Number(cp.id) || 0),
          kind: Math.max(1, Math.min(9, Math.round(Number(cp.kind) || 1))),
          name: String(cp.name || '夥伴').slice(0, 32),
          lv: Math.max(0, Math.round(Number(cp.lv) || 0)),
          hp: Math.max(0, Math.round(Number(cp.hp) || 0)),
          mhp: Math.max(0, Math.round(Number(cp.mhp) || 0)),
          food: cp.food != null ? Math.max(0, Math.min(100, Math.round(Number(cp.food)))) : null,
          st: Math.max(0, Math.min(9, Math.round(Number(cp.st) || 0))),
          pct: Math.max(0, Math.min(99, Math.round(Number(cp.pct) || 0))),
          pot: Math.max(0, Math.min(2, Math.round(Number(cp.pot) || 0))),
          green: !!cp.green,
          gmode: Math.max(0, Math.min(2, Math.round(Number(cp.gmode) || 0))),
          heal: Math.max(0, Math.round(Number(cp.heal) || 0)),
          collar: Math.max(0, Math.round(Number(cp.collar) || 0))
        })) : [];
        return {
          ext: !!ps.ext,
          collarsReady: !!ps.collarsReady,
          petMpPct: Math.max(0, Math.min(100, Math.round(Number(ps.petMpPct) || 0))),
          deathPauseOn: !!ps.deathPauseOn,
          canHaste: !!ps.canHaste,
          hasRevive: !!ps.hasRevive,
          hasFullRevive: !!ps.hasFullRevive,
          collars: cleanCols,
          comps: cleanComps
        };
      })(),
      stateSummary: String(raw.stateSummary || '').slice(0, 80),
      tabTitle: String(raw.tabTitle || '').slice(0, 96),
      devMode: String(raw.devMode || prev?.devMode || '').slice(0, 16),
      devSpecKey: String(raw.devSpecKey || prev?.devSpecKey || '').slice(0, 64),
      devSpec: String(raw.devSpec || prev?.devSpec || '').slice(0, 72),
      devDetail: String(raw.devDetail || prev?.devDetail || '').slice(0, 160),
      devFp: String(raw.devFp || prev?.devFp || '').slice(0, 24),
      devScope: String(raw.devScope || prev?.devScope || '').slice(0, 64),
      rawPublicIp: normalizePublicIp(raw.publicIp) || prev?.rawPublicIp || '',
      loginAccount: loginAccountIn || prev?.loginAccount || '',
      loginAutoOn: raw.loginAutoOn !== undefined ? !!raw.loginAutoOn : !!prev?.loginAutoOn,
      loginCharName: String(raw.loginCharName || prev?.loginCharName || '').trim().slice(0, 48),
      loginSlot: Math.max(1, Math.min(5, Math.round(Number(raw.loginSlot ?? prev?.loginSlot ?? 1)))),
      loginAutoMatchChar: raw.loginAutoMatchChar !== undefined ? !!raw.loginAutoMatchChar : (prev?.loginAutoMatchChar !== false),
      loginStopOnKick: raw.loginStopOnKick !== undefined ? !!raw.loginStopOnKick : (prev?.loginStopOnKick !== false),
      loginWatchdogOn: raw.loginWatchdogOn !== undefined ? !!raw.loginWatchdogOn : (prev?.loginWatchdogOn !== false),
      loginPostAuto: ['none', 'game', 'edison', 'path'].includes(raw.loginPostAuto) ? raw.loginPostAuto : (prev?.loginPostAuto || 'none'),
      loginHasPassword: raw.loginHasPassword !== undefined ? !!raw.loginHasPassword : !!prev?.loginHasPassword,
      // Never inherit a previous tab's permission to reload. The page
      // verifies the account and the available local storage on each report.
      loginEnterCap: raw.loginEnterCap === true,
      loginReloadReady: raw.loginReloadReady === true,
      loginSessionReady: raw.loginSessionReady === true,
      loginScreen: String(raw.loginScreen || '').slice(0, 24),
      loginStage: String(raw.loginStage || (raw.inWorld ? 'in-world' : '')).slice(0, 20),
      loginStatus: String(raw.loginStatus || '').slice(0, 140),
      loginBlocked: !!raw.loginBlocked,
      loginKicked: !!raw.loginKicked,
      loginManualPause: !!raw.loginManualPause,
      loginAttempts: Math.max(0, Math.round(Number(raw.loginAttempts) || 0)),
      loginRecoveries: Math.max(0, Math.round(Number(raw.loginRecoveries) || 0)),
      loginQueuePos: Number.isFinite(Number(raw.loginQueuePos)) ? Math.round(Number(raw.loginQueuePos)) : -1,
      loginRetryInSec: Math.max(0, Math.round(Number(raw.loginRetryInSec) || 0)),
      loginChars: Array.isArray(raw.loginChars) ? raw.loginChars.slice(0, 6).map(x => ({ slot: Number(x?.slot) || 0, name: String(x?.name || '').slice(0, 32) })) : (prev?.loginChars || []),
      controlCapable: !!raw.controlCapable,
      followAnchor: !!raw.followAnchor,
      basicOnly: false,
      updatedAt: now
    };
    if (lastTab && rec.loginStage && lastTab.loginStage && rec.loginStage !== lastTab.loginStage) {
      const sevMap = { 'in-world': 'ok', kicked: 'danger', blocked: 'danger', reconnecting: 'warn', queued: 'info', 'char-select': 'info', 'logging-in': 'info', maint: 'warn', paused: 'warn', 'login-screen': 'warn' };
      const stgLbl = { 'in-world': '已進場', kicked: '被頂號停登', blocked: '登入遭拒硬停', reconnecting: '斷線重連中', queued: '排隊中', 'char-select': '選角中', 'logging-in': '登入驗證中', maint: '維修等待', paused: '已暫停', 'login-screen': '回到登入畫面' };
      pushMonitorLoginEvent({
        at: now,
        sev: sevMap[rec.loginStage] || 'info',
        kind: 'stage',
        account: rec.loginAccount,
        charName: rec.charName,
        hostLabel: '本機',
        stage: rec.loginStage,
        msg: (stgLbl[rec.loginStage] || rec.loginStage) + (rec.loginStatus ? (' · ' + rec.loginStatus) : '')
      });
    }
    // Auto-resolve verified account for in-world tabs missing loginAccount (e.g. token-relog or shared profile)
    if (rec.inWorld && rec.charName && !rec.loginAccount) {
      const hinted = resolveKnownAccountForLocalTab(rec.charName, srv, rec.browserId, now);
      if (hinted && hinted.account) {
        rec.loginAccount = hinted.account;
        if (!rec.loginCharName) rec.loginCharName = hinted.charName;
        if (rec.controlCapable) {
          const hintKey = `${tabId}|${hinted.account.toLowerCase()}|${rec.charName}`;
          const lastHint = monitorIdentityHinted.get(hintKey) || 0;
          if ((now - lastHint) >= 60000) {
            monitorIdentityHinted.set(hintKey, now);
            if (monitorIdentityHinted.size > 300) {
              for (const [k, t] of monitorIdentityHinted) if ((now - t) > 180000) monitorIdentityHinted.delete(k);
            }
            enqueueMonitorCmd(tabId, {
              type: 'monitor-cmd',
              id: 'mc_' + (++monitorCmdSeq) + '_' + now,
              action: 'pin-tab-identity',
              delayMs: 0,
              payload: { account: hinted.account, charName: hinted.charName, slot: hinted.slot },
              issuedAt: now
            });
          }
        }
      }
    }
    // Auto-handshake for per-account Desktop Chrome shortcuts (#ed_acct=...&ed_auto=1)
    if (raw.loginUrlAuto && (!rec.loginHasPassword || !rec.loginAutoOn) && !rec.inWorld && rec.loginAccount && rec.controlCapable && (rec.loginStage === 'login-screen' || rec.loginStage === 'idle' || rec.loginStage === 'char-select' || rec.loginStage === 'maint')) {
      const lastPush = monitorUrlAutoPushed.get(tabId) || 0;
      if ((now - lastPush) >= 30000) {
        const acctLow = rec.loginAccount.toLowerCase();
        const matches = monitorAccountsStore.items.filter(x => x.account.toLowerCase() === acctLow);
        const acctObj = matches.find(x => x.server && x.server.toLowerCase() === srv)
          || matches.find(x => !x.server)
          || (matches.length ? null : { account: rec.loginAccount, charName: rec.loginCharName || '', slot: rec.loginSlot || 1, autoMatchChar: true, stopOnKick: true, watchdogOn: true, postLoginAuto: monitorAccountsStore.config.defaultPostLoginAuto, rememberOnClient: true, autoLoginOn: true });
        const target = recoveryTarget(rec, acctObj, true);
        const sec = target && resolveServerSecretForAccount(acctObj);
        if (sec?.password) {
          monitorUrlAutoPushed.set(tabId, now);
          if (monitorUrlAutoPushed.size > 200) {
            for (const [k, t] of monitorUrlAutoPushed) if ((now - t) > 120000) monitorUrlAutoPushed.delete(k);
          }
          const isMaintStage = rec.loginStage === 'maint';
          enqueueMonitorCmd(tabId, {
            type: 'monitor-cmd',
            id: 'mc_' + (++monitorCmdSeq) + '_' + now,
            action: 'login-control',
            delayMs: 0,
            payload: {
              sub: 'apply-login',
              ...target,
              password: sec.password,
              slot: rec.loginSlot || acctObj.slot || 1,
              autoMatchChar: acctObj.autoMatchChar !== false,
              stopOnKick: acctObj.stopOnKick !== false,
              watchdogOn: acctObj.watchdogOn !== false,
              postLoginAuto: acctObj.postLoginAuto || 'none',
              remember: acctObj.rememberOnClient !== false,
              loginAutoOn: true,
              triggerNow: !isMaintStage,
              forceSwitch: false
            },
            issuedAt: now
          });
          pushMonitorLoginEvent({ at: now, sev: 'info', kind: 'shortcut-auto', account: acctObj.account, charName: rec.loginCharName || acctObj.charName, hostLabel: '本機', stage: 'apply-login', msg: isMaintStage ? '⚡ 捷徑秒握手 → 已自動帶入帳密至登入畫面（維修中待命）' : '⚡ 捷徑秒握手 → 零延遲自動派發加密憑證登入' });
        }
      }
    }
    if (Array.isArray(raw.huntTeleports) && raw.huntTeleports.length) {
      const cleanCat = [];
      const seenC = new Set();
      for (const t of raw.huntTeleports.slice(0, 280)) {
        if (!t || typeof t !== 'object') continue;
        const id = Math.round(Number(t.id) || 0);
        const map = Math.round(Number(t.map));
        if (!(id > 0) || !Number.isInteger(map) || seenC.has(id)) continue;
        seenC.add(id);
        const antDef = ANT_CAVE_HUNT_ENTRIES.find(e => e.id === id) || null;
        const oumDef = OUM_DUNGEON_HUNT_ENTRIES.find(e => e.id === id) || null;
        const cavDef = CAVERN400_NORTH_HUNT_ENTRIES.find(e => e.id === id) || null;
        const isAnt = !!t.antPortal || !!antDef || (id >= 92000 && id < 93000);
        const isOum = !!t.oumPortal || !!oumDef || id === 93310 || map === 310;
        const isCav450 = !!t.cav450Portal || !!cavDef || id === 93400;
        const isMultiHop = isOum || isCav450 || !!t.multiHop;
        const spDef = oumDef || cavDef;
        cleanCat.push({
          id,
          map,
          x: (t.x != null && Number.isFinite(Number(t.x))) ? Math.round(Number(t.x)) : null,
          y: (t.y != null && Number.isFinite(Number(t.y))) ? Math.round(Number(t.y)) : null,
          name: String(t.name || antDef?.name || spDef?.name || ('地圖 ' + map)).slice(0, 40),
          kind: String(t.kind || (isAnt ? '巨蟻洞穴' : (isMultiHop ? '跨圖地監' : ''))).slice(0, 16),
          lv: Math.max(0, Math.round(Number(t.lv) || 0)),
          cost: Math.max(0, Math.round(Number(t.cost ?? spDef?.cost) || 0)),
          toiFloor: Math.max(0, Math.round(Number(t.toiFloor) || 0)),
          antPortal: isAnt,
          oumPortal: isOum,
          cav450Portal: isCav450,
          multiHop: isMultiHop,
          portalX: spDef ? spDef.portalX : ((t.portalX != null && Number.isFinite(Number(t.portalX))) ? Math.round(Number(t.portalX)) : (antDef ? antDef.portalX : null)),
          portalY: spDef ? spDef.portalY : ((t.portalY != null && Number.isFinite(Number(t.portalY))) ? Math.round(Number(t.portalY)) : (antDef ? antDef.portalY : null)),
          routeHint: String(spDef?.routeHint || t.routeHint || '').slice(0, 64)
        });
      }
      if (cleanCat.length) {
        const oldCat = monitorHuntCatalogBySrv.get(srv);
        const changedCat = !oldCat || oldCat.length !== cleanCat.length || (oldCat[0]?.id !== cleanCat[0]?.id) || (oldCat[oldCat.length - 1]?.id !== cleanCat[cleanCat.length - 1]?.id);
        monitorHuntCatalogBySrv.set(srv, cleanCat);
        if (changedCat) monitorHuntCatalogRev++;
      }
    }
    // Track per-tab heavy field revisions (zero stringify overhead when absent in raw telemetry)
    const lootArrCur = Array.isArray(rec.autoLootItems) ? rec.autoLootItems : [];
    const lootSigCur = String(rec.autoLootCount || 0) + ':' + lootArrCur.length + ':' + (lootArrCur[0]?.at || 0) + ':' + (lootArrCur[0]?.count || 0);
    let hv = monitorHeavyRevs.get(tabId);
    if (!hv) {
      hv = {
        epoch: ++monitorHeavyEpoch,
        bagRev: 1, autoRev: 1, petRev: 1, lootRev: 1,
        bagStr: rec.bagInv ? JSON.stringify(rec.bagInv) : '',
        autoStr: rec.nativeAuto ? JSON.stringify(rec.nativeAuto) : '',
        petStr: rec.petState ? JSON.stringify(rec.petState) : '',
        lootSig: lootSigCur
      };
      monitorHeavyRevs.set(tabId, hv);
    } else {
      if (raw.bagInv !== undefined) {
        const bs = rec.bagInv ? JSON.stringify(rec.bagInv) : '';
        if (bs !== hv.bagStr) { hv.bagStr = bs; hv.bagRev++; }
      }
      if (raw.nativeAuto !== undefined) {
        const as = rec.nativeAuto ? JSON.stringify(rec.nativeAuto) : '';
        if (as !== hv.autoStr) { hv.autoStr = as; hv.autoRev++; }
      }
      if (raw.petState !== undefined) {
        const ps = rec.petState ? JSON.stringify(rec.petState) : '';
        if (ps !== hv.petStr) { hv.petStr = ps; hv.petRev++; }
      }
      if (lootSigCur !== hv.lootSig) { hv.lootSig = lootSigCur; hv.lootRev = (hv.lootRev || 0) + 1; }
    }
    const anchorMovedUrgent = !!(prev && (rec.followAnchor || prev.followAnchor) && (prev.x !== rec.x || prev.y !== rec.y || prev.walking !== rec.walking || Number(prev.lastTransit?.at || 0) !== Number(rec.lastTransit?.at || 0)));
    const urgentChange = anchorMovedUrgent || !prev || prev.inWorld !== rec.inWorld || prev.loginStage !== rec.loginStage || prev.reconnecting !== rec.reconnecting || prev.dead !== rec.dead || prev.pkEnabled !== rec.pkEnabled || prev.autoMode !== rec.autoMode || prev.squadActive !== rec.squadActive || prev.mapId !== rec.mapId || prev.pathHuntStage !== rec.pathHuntStage || prev.groupHuntStage !== rec.groupHuntStage || prev.groupHuntOutcome !== rec.groupHuntOutcome || prev.groupHuntReason !== rec.groupHuntReason || prev.followCharStage !== rec.followCharStage || prev.groupFindStage !== rec.groupFindStage || prev.inParty !== rec.inParty || prev.partyCount !== rec.partyCount || prev.partyRecruitOpen !== rec.partyRecruitOpen || prev.autoPartyStage !== rec.autoPartyStage || prev.aiExecStage !== rec.aiExecStage || prev.aiExecStepIdx !== rec.aiExecStepIdx || prev.aiExecDoneSteps !== rec.aiExecDoneSteps || prev.aiExecFailedSteps !== rec.aiExecFailedSteps || prev.autoLootCount !== rec.autoLootCount || prev.devSpecKey !== rec.devSpecKey || prev.devFp !== rec.devFp || prev.rawPublicIp !== rec.rawPublicIp;
    if (rec.aiExecStage && rec.aiExecTaskId) {
      syncCharTelemetryToAiRuns(rec, now);
    }
    monitorTabs.set(tabId, rec);
    if (monitorFollowChar.active && (tabId === monitorFollowChar.targetTabId || (monitorFollowChar.targetCharKey && charKey === monitorFollowChar.targetCharKey))) {
      try { syncFollowCharDirector(now, false); } catch (_) {}
    }
    if (monitorMoveAll.active && monitorMoveAll.kind === 'char' && (tabId === monitorMoveAll.targetTabId || (monitorMoveAll.targetCharKey && charKey === monitorMoveAll.targetCharKey))) {
      try { syncMoveAllCharTarget(now); } catch (_) {}
    }
    scheduleMonitorBroadcast(urgentChange);
    const commands = via === 'http' ? drainMonitorCmds(tabId, now) : [];
    return { ok: true, bootId: SERVER_BOOT_ID, charKey, count: monitorTabs.size, commands, wsCap: 1 };
  };

  const squadPortalSig = (lp) => lp ? [lp.fm ?? '', lp.tm ?? '', lp.x ?? '', lp.y ?? '', lp.dx ?? '', lp.dy ?? '', lp.at ?? ''].join(':') : '';

  const squadHbSig = (m) => [
    String(m.role || ''),
    m.active === false ? 0 : 1,
    m.mapId == null ? '' : Number(m.mapId),
    m.x == null ? '' : Math.round(Number(m.x)),
    m.y == null ? '' : Math.round(Number(m.y)),
    m.walking ? 1 : 0,
    m.hdx == null ? '' : Math.round(Number(m.hdx)),
    m.hdy == null ? '' : Math.round(Number(m.hdy)),
    m.dead ? 1 : 0,
    m.autoOn ? 1 : 0,
    m.gameAutoOn ? 1 : 0,
    m.followAllActive ? 1 : 0,
    String(m.followAllPhase || ''),
    String(m.stage || ''),
    m.supportOnly ? 1 : 0,
    m.pkEnabled ? 1 : 0,
    Number(m.pkTargetId) || 0,
    m.pkTargetIsTrueBoss ? 1 : 0,
    m.pkTargetIsMob ? 1 : 0,
    m.pkTargetX == null ? '' : Math.round(Number(m.pkTargetX)),
    m.pkTargetY == null ? '' : Math.round(Number(m.pkTargetY)),
    m.pkTargetIntel ? (String(m.pkTargetIntel.hpPct ?? '') + ':' + (Array.isArray(m.pkTargetIntel.tags) ? m.pkTargetIntel.tags.join(',') : '')) : '',
    (m.role === 'leader' ? (Number(m.autoTargetId) || 0) : 0),
    squadPortalSig(m.lastPortal),
    Array.isArray(m.portalTrail) ? m.portalTrail.length : 0,
    m.hpPct == null ? -1 : Math.round(Number(m.hpPct)),
    m.mpPct == null ? -1 : Math.round(Number(m.mpPct)),
    m.hasteSt == null ? '' : Number(m.hasteSt),
    m.poisoned ? 1 : 0,
    m.safeZone ? 1 : 0,
    String(m.leaderNameCfg || '')
  ].join('|');

  // Core non-position state signature for Members: walking (x,y) alone should NOT tear down other browsers' sockets 50x/sec
  const squadHbCoreSig = (m) => [
    String(m.role || ''),
    m.active === false ? 0 : 1,
    m.mapId == null ? '' : Number(m.mapId),
    m.dead ? 1 : 0,
    m.autoOn ? 1 : 0,
    m.gameAutoOn ? 1 : 0,
    m.followAllActive ? 1 : 0,
    String(m.followAllPhase || ''),
    String(m.stage || ''),
    m.supportOnly ? 1 : 0,
    m.pkEnabled ? 1 : 0,
    Number(m.pkTargetId) || 0,
    m.pkTargetIsTrueBoss ? 1 : 0,
    m.pkTargetIsMob ? 1 : 0,
    m.pkTargetX == null ? '' : Math.round(Number(m.pkTargetX)),
    m.pkTargetY == null ? '' : Math.round(Number(m.pkTargetY)),
    (m.role === 'leader' ? (Number(m.autoTargetId) || 0) : 0),
    squadPortalSig(m.lastPortal),
    (m.hpPct != null && Number(m.hpPct) < 95) ? Math.floor(Number(m.hpPct) / 5) : 19,
    (m.mpPct != null && Number(m.mpPct) < 95) ? Math.floor(Number(m.mpPct) / 10) : 9,
    m.hasteSt == null ? '' : Number(m.hasteSt),
    m.poisoned ? 1 : 0,
    m.safeZone ? 1 : 0,
    String(m.leaderNameCfg || '')
  ].join('|');

  const normSquadSrv = (rawSrv) => {
    let s = String(rawSrv || '').trim().toLowerCase().replace(/[^a-z0-9._-]/g, '').slice(0, 48);
    const m = /^(s\d+)\.webl1\.com$/.exec(s);
    if (m) s = m[1];
    return (!s || s === 's2') ? '' : s;
  };
  const squadRecentHttp = [];
  const logSquadHttp = (rec) => {
    squadRecentHttp.push({ ts: Date.now(), ...rec });
    if (squadRecentHttp.length > 120) squadRecentHttp.splice(0, squadRecentHttp.length - 120);
  };
  const getSquadChannel = (rawCh, rawSrv = '') => {
    const ch = Math.max(1, Math.min(9, Math.round(Number(rawCh) || 1)));
    const srv = normSquadSrv(rawSrv);
    const key = srv ? (srv + ':' + ch) : String(ch);
    let c = squadChannels.get(key);
    if (!c) {
      c = { key, ch, srv, seq: 1, events: [], cmdEvents: [], peers: new Map(), peerGraceTimers: new Map(), waiters: new Set(), wsClients: new Set(), intelAt: new Map(), tabVers: new Map(), lastActivityAt: Date.now() };
      squadChannels.set(key, c);
    } else {
      c.lastActivityAt = Date.now();
    }
    return c;
  };
  const isSelfOrSameBrowserFor = (m, tabId, bid) => {
    if (!m) return true;
    if (tabId && m.tabId === tabId) return true;
    if (bid && m._bid && m._bid === bid) return true;
    return false;
  };
  const isMsgEligibleFor = (chan, m, tabId, bid) => {
    if (isSelfOrSameBrowserFor(m, tabId, bid)) return false;
    if (m.type === 'cmd' && m.targetTabId) {
      if (tabId && m.targetTabId === tabId) return true;
      // If target tab has a direct WS on this channel, don't fan out to unrelated tabs; otherwise allow bridge peers of target's browser
      for (const wc of chan.wsClients) {
        if (wc.tabId === m.targetTabId) return false;
      }
      const targetRec = chan.peers.get(m.targetTabId);
      if (targetRec?.msg?._bid && bid && targetRec.msg._bid !== bid) return false;
    }
    if (m.type === 'cmd' && m._staggerFallback && tabId && Array.isArray(m._coveredTabIds) && m._coveredTabIds.includes(tabId)) {
      return false;
    }
    return true;
  };
  const cancelPeerGraceTimer = (chan, tabId) => {
    if (!chan || !tabId) return;
    const tm = chan.peerGraceTimers.get(tabId);
    if (tm) { clearTimeout(tm); chan.peerGraceTimers.delete(tabId); }
  };
  const emitSyntheticBye = (chan, tabId) => {
    if (!chan || !tabId) return;
    const prev = chan.peers.get(tabId);
    if (!prev) return;
    const senderBid = String(prev.msg?._bid || '');
    chan.peers.delete(tabId);
    chan.tabVers.delete(tabId);
    const now = Date.now();
    const seq = ++chan.seq;
    const byeMsg = { type: 'bye', ch: chan.ch, tabId, _bid: senderBid, _srv: chan.srv || 's2', ts: now, _synthetic: true };
    const ev = { seq, ts: now, msg: byeMsg };
    chan.cmdEvents.push(ev);
    if (chan.cmdEvents.length > SQUAD_MAX_CMD_EVENTS) {
      const dropped = chan.cmdEvents.shift();
      if (dropped && dropped.seq > (chan.evictedCmdSeq || 0)) chan.evictedCmdSeq = dropped.seq;
    }
    if (chan.wsClients.size) {
      const wsPayload = JSON.stringify({ type: 'events', ch: chan.ch, seq: chan.seq, bootId: SERVER_BOOT_ID, serverNow: now, events: [ev] });
      const wsFrame = wsEncodeFrame(0x1, Buffer.from(wsPayload, 'utf8'));
      for (const wc of [...chan.wsClients]) {
        if (isSelfOrSameBrowserFor(byeMsg, wc.tabId, wc.bid)) continue;
        if (!wsSendRawFrame(wc.socket, wsFrame)) {
          if (typeof wc.cleanup === 'function') wc.cleanup();
          else chan.wsClients.delete(wc);
        }
      }
    }
    for (const w of [...chan.waiters]) {
      if (isSelfOrSameBrowserFor(byeMsg, w.tabId, w.bid)) continue;
      chan.waiters.delete(w);
      if (w.timer) clearTimeout(w.timer);
      if (!w.res.writableEnded) {
        try { sendJson(w.res, 200, { ok: true, ch: chan.ch, seq: chan.seq, bootId: SERVER_BOOT_ID, serverNow: now, events: [ev] }); } catch (_) {}
      }
    }
  };
  const schedulePeerDisconnectGrace = (chan, tabId) => {
    if (!chan || !tabId || !chan.peers.has(tabId)) return;
    for (const wc of chan.wsClients) if (wc.tabId === tabId) return;
    for (const w of chan.waiters) if (w.tabId === tabId) return;
    cancelPeerGraceTimer(chan, tabId);
    const tm = setTimeout(() => {
      chan.peerGraceTimers.delete(tabId);
      for (const wc of chan.wsClients) if (wc.tabId === tabId) return;
      for (const w of chan.waiters) if (w.tabId === tabId) return;
      emitSyntheticBye(chan, tabId);
    }, SQUAD_PEER_GRACE_MS);
    if (typeof tm.unref === 'function') tm.unref();
    chan.peerGraceTimers.set(tabId, tm);
  };
  const evictTabFromOtherChannels = (tabId, keepChanKey) => {
    if (!tabId) return;
    for (const [ck, c] of squadChannels) {
      if (ck === keepChanKey) continue;
      cancelPeerGraceTimer(c, tabId);
      for (const oldWc of [...c.wsClients]) {
        if (oldWc.tabId === tabId) {
          c.wsClients.delete(oldWc);
          for (const tm of oldWc.delayTimers) clearTimeout(tm);
          oldWc.delayTimers.clear();
          try { oldWc.socket.destroy(); } catch (_) {}
        }
      }
      for (const oldW of [...c.waiters]) {
        if (oldW.tabId === tabId) {
          c.waiters.delete(oldW);
          if (oldW.timer) { clearTimeout(oldW.timer); oldW.timer = null; }
          try { if (!oldW.res.writableEnded) sendJson(oldW.res, 200, { ok: true, ch: c.ch, seq: oldW.sinceSeq, bootId: SERVER_BOOT_ID, serverNow: Date.now(), events: [] }); } catch (_) {}
        }
      }
      if (c.peers.has(tabId)) emitSyntheticBye(c, tabId);
    }
  };
  const canDeltaReplay = (chan, since, clientBootId) => {
    if (!clientBootId || clientBootId !== SERVER_BOOT_ID) return false;
    if (!(since > 0 && since <= chan.seq)) return false;
    const evictedMax = Math.max(Number(chan.evictedEvSeq) || 0, Number(chan.evictedCmdSeq) || 0);
    return since >= evictedMax;
  };
  const collectPendingFor = (chan, sinceSeq, tabId, bid) => {
    const pendingCmd = chan.cmdEvents.filter(e => e.seq > sinceSeq && isMsgEligibleFor(chan, e.msg, tabId, bid));
    const pendingHb = chan.events.filter(e => e.seq > sinceSeq && isMsgEligibleFor(chan, e.msg, tabId, bid));
    // Priority: deliver urgent cmd/sos events (in seq order) BEFORE routine hb/intel events
    return pendingCmd.length && pendingHb.length
      ? pendingCmd.concat(pendingHb)
      : (pendingCmd.length ? pendingCmd : pendingHb);
  };
  const pruneSquadChannel = (c, now) => {
    const evCut = now - SQUAD_EVENT_TTL_MS;
    while (c.events.length && (c.events[0].ts < evCut || c.events.length > SQUAD_MAX_EVENTS)) {
      const dropped = c.events.shift();
      if (dropped && dropped.seq > (c.evictedEvSeq || 0)) c.evictedEvSeq = dropped.seq;
    }
    const cmdCut = now - SQUAD_CMD_TTL_MS;
    while (c.cmdEvents.length && (c.cmdEvents[0].ts < cmdCut || c.cmdEvents.length > SQUAD_MAX_CMD_EVENTS)) {
      const dropped = c.cmdEvents.shift();
      if (dropped && dropped.seq > (c.evictedCmdSeq || 0)) c.evictedCmdSeq = dropped.seq;
    }
    const pCut = now - SQUAD_PEER_TTL_MS;
    for (const [tid, rec] of c.peers) {
      if (!rec || rec.at < pCut) c.peers.delete(tid);
    }
    if (c.intelAt && c.intelAt.size > 64) {
      for (const [ik, it] of c.intelAt) {
        if (now - it > 10000) c.intelAt.delete(ik);
      }
    }
    if (c.tabVers && c.tabVers.size > 32) {
      const keep = new Set();
      for (const tid of c.peers.keys()) keep.add(tid);
      for (const w of c.waiters) if (w.tabId) keep.add(w.tabId);
      for (const wc of c.wsClients) if (wc.tabId) keep.add(wc.tabId);
      for (const ce of c.cmdEvents) if (ce.msg?.tabId) keep.add(ce.msg.tabId);
      for (const tid of [...c.tabVers.keys()]) {
        if (!keep.has(tid)) c.tabVers.delete(tid);
      }
      while (c.tabVers.size > 256) {
        const fk = c.tabVers.keys().next().value;
        if (fk === undefined) break;
        c.tabVers.delete(fk);
      }
    }
  };
  const buildSquadSnapshot = (chan, tabId, bid, freshJoin, now) => {
    const snapEvents = [];
    for (const [pid, rec] of chan.peers) {
      if (tabId && pid === tabId) continue;
      if (bid && rec.msg?._bid && rec.msg._bid === bid) continue;
      snapEvents.push({ seq: chan.seq, ts: rec.at, ageMs: Math.max(0, now - rec.at), msg: rec.msg });
    }
    const cmdReplayCut = now - SQUAD_CMD_REPLAY_MS;
    const sosReplayCut = now - SQUAD_SOS_REPLAY_MS;
    let latestNonDestructiveCmdTs = 0;
    for (const ce of chan.cmdEvents) {
      if (ce.ts >= cmdReplayCut && ce.msg?.type === 'cmd' && ce.msg.cmd !== 'heal-claim' && !SQUAD_DESTRUCTIVE_CMDS.has(ce.msg.cmd) && isMsgEligibleFor(chan, ce.msg, tabId, bid)) {
        if (ce.ts > latestNonDestructiveCmdTs) latestNonDestructiveCmdTs = ce.ts;
      }
    }
    for (const ce of chan.cmdEvents) {
      if (!ce.msg || !isMsgEligibleFor(chan, ce.msg, tabId, bid)) continue;
      if (ce.msg.type === 'sos') {
        if (ce.ts >= sosReplayCut) snapEvents.push(ce);
        continue;
      }
      if (ce.ts < cmdReplayCut || ce.msg.type !== 'cmd' || ce.msg.cmd === 'heal-claim') continue;
      if (SQUAD_DESTRUCTIVE_CMDS.has(ce.msg.cmd)) {
        if (freshJoin || ce.ts < latestNonDestructiveCmdTs) continue;
      }
      snapEvents.push(ce);
    }
    return snapEvents;
  };

  const ingestSquadMsg = (msg, via = 'http') => {
    if (!msg || typeof msg !== 'object' || Array.isArray(msg)) {
      return { error: 'INVALID_SQUAD_MSG', status: 400 };
    }
    const mType = String(msg.type || '');
    const tabId = String(msg.tabId || '').trim().slice(0, 64);
    const senderBid = String(msg._bid || '').trim().slice(0, 64);
    if (!SQUAD_VALID_TYPES.has(mType) || !tabId) {
      return { error: 'INVALID_SQUAD_FIELDS', status: 400 };
    }
    const now = Date.now();
    const chan = getSquadChannel(msg.ch, msg._srv || '');
    pruneSquadChannel(chan, now);
    cancelPeerGraceTimer(chan, tabId);
    const storedMsg = { ...msg, ch: chan.ch, tabId };
    if (senderBid) storedMsg._bid = senderBid;
    const senderVer = String(msg._ver || '').trim().slice(0, 32);
    if (senderVer) chan.tabVers.set(tabId, senderVer);

    let shouldBroadcast = true;
    let wakeWaiters = true;
    const isCmdLane = mType === 'cmd' || mType === 'sos' || mType === 'bye';
    if (mType === 'hb') {
      const sig = squadHbSig(storedMsg);
      const coreSig = squadHbCoreSig(storedMsg);
      const prev = chan.peers.get(tabId);
      const isLeaderHb = storedMsg.role === 'leader';
      const isCombatHb = isLeaderHb || !!storedMsg.pkEnabled;
      const isFollowFast = !!(storedMsg.followAllActive || storedMsg.followAllPhase === 'following' || storedMsg.followAllPhase === 'portal');
      const posWakeMs = isFollowFast ? SQUAD_MEMBER_FOLLOW_POS_WAKE_MS : SQUAD_MEMBER_POS_WAKE_MS;
      const exactUnchanged = !!(prev && prev.sig === sig && (now - (prev.wokeAt || 0)) < SQUAD_HB_KEEPALIVE_WAKE_MS);
      const memberPosOnly = !!(!isCombatHb && prev && prev.coreSig === coreSig && (now - (prev.wokeAt || 0)) < posWakeMs);
      const suppress = exactUnchanged || memberPosOnly;
      chan.peers.set(tabId, { at: now, sig, coreSig, wokeAt: suppress ? (prev.wokeAt || now) : now, msg: storedMsg });
      if (suppress) shouldBroadcast = false;
    } else if (mType === 'intel') {
      const iTid = Number(storedMsg.intel?.id) || 0;
      const iReason = String(storedMsg.reason || '');
      const urgentIntel = SQUAD_URGENT_INTEL_REASONS.has(iReason);
      const iKey = iTid + ':' + (urgentIntel ? iReason : 'hp');
      const prevAt = chan.intelAt.get(iKey) || 0;
      if (now - prevAt < (urgentIntel ? 220 : SQUAD_INTEL_COALESCE_MS)) {
        shouldBroadcast = false;
      } else {
        chan.intelAt.set(iKey, now);
        wakeWaiters = urgentIntel;
      }
    } else if (mType === 'bye') {
      chan.peers.delete(tabId);
      chan.tabVers.delete(tabId);
    }

    if (!shouldBroadcast) {
      return { ok: true, ch: chan.ch, seq: chan.seq, bootId: SERVER_BOOT_ID, serverNow: now, delivered: 0, coalesced: true, peers: chan.peers.size };
    }

    const seq = ++chan.seq;
    if (mType === 'cmd' && storedMsg.cmd !== 'heal-claim' && !storedMsg.cmdId) {
      storedMsg.cmdId = 'sc_' + seq + '_' + now;
    }
    const ev = { seq, ts: now, msg: storedMsg };
    if (isCmdLane) {
      chan.cmdEvents.push(ev);
      if (chan.cmdEvents.length > SQUAD_MAX_CMD_EVENTS) {
        const dropped = chan.cmdEvents.shift();
        if (dropped && dropped.seq > (chan.evictedCmdSeq || 0)) chan.evictedCmdSeq = dropped.seq;
      }
    } else {
      chan.events.push(ev);
      if (chan.events.length > SQUAD_MAX_EVENTS) {
        const dropped = chan.events.shift();
        if (dropped && dropped.seq > (chan.evictedEvSeq || 0)) chan.evictedEvSeq = dropped.seq;
      }
    }

    let delivered = 0;
    if (wakeWaiters) {
      // 1) Instant 0ms WebSocket push to eligible connected remote-browser WS clients
      if (chan.wsClients.size) {
        const wsPayload = JSON.stringify({ type: 'events', ch: chan.ch, seq: chan.seq, bootId: SERVER_BOOT_ID, serverNow: now, events: [ev] });
        const wsFrame = wsEncodeFrame(0x1, Buffer.from(wsPayload, 'utf8'));
        for (const wc of [...chan.wsClients]) {
          if (!isMsgEligibleFor(chan, storedMsg, wc.tabId, wc.bid)) continue;
          if (wsSendRawFrame(wc.socket, wsFrame)) {
            delivered++;
          } else {
            if (typeof wc.cleanup === 'function') wc.cleanup();
            else chan.wsClients.delete(wc);
          }
        }
      }
      // 2) Instant 0ms wake to eligible open HTTP long-poll waiters
      for (const w of [...chan.waiters]) {
        if (!isMsgEligibleFor(chan, storedMsg, w.tabId, w.bid)) continue;
        chan.waiters.delete(w);
        if (w.timer) clearTimeout(w.timer);
        if (!w.res.writableEnded) {
          delivered++;
          const batch = (chan.seq > w.sinceSeq + 1) ? collectPendingFor(chan, w.sinceSeq, w.tabId, w.bid) : [ev];
          try { w.res.socket?.setNoDelay?.(true); } catch (_) {}
          try { sendJson(w.res, 200, { ok: true, ch: chan.ch, seq: chan.seq, bootId: SERVER_BOOT_ID, serverNow: now, events: batch.length ? batch : [ev] }); } catch (_) {}
        }
      }
    }
    logSquadHttp({ op: via === 'ws' ? 'ws-post' : 'post', ch: chan.key, tabId, bid: senderBid, type: mType, cmd: storedMsg.cmd || '', name: storedMsg.leaderName || storedMsg.name || '', seq, bcast: shouldBroadcast, wake: wakeWaiters, delivered, ws: chan.wsClients.size, waiters: chan.waiters.size });
    if (mType === 'cmd') recordSquadCmdIssued(chan, storedMsg, seq, via, delivered, now);
    return { ok: true, ch: chan.ch, seq, bootId: SERVER_BOOT_ID, serverNow: now, delivered, peers: chan.peers.size };
  };

  // =========================================================================
  // Multi-Node Remote Bridge (SSH encrypted tunnel + upstream Monitor WS)
  // =========================================================================
  const remoteNodeStates = new Map();
  let remoteBridgeStopped = false;
  let peerSyncInterval = null;
  let peerSyncKickTimer = null;

  const loadRemoteNodeConfigs = () => {
    const cfgFile = path.join(paths.dataDir, 'remote-nodes.json');
    if (!fs.existsSync(cfgFile)) return [];
    try {
      const raw = JSON.parse(fs.readFileSync(cfgFile, 'utf8'));
      const list = Array.isArray(raw?.nodes) ? raw.nodes : [];
      return list
        .filter(n => n && n.enabled !== false && n.id)
        .map(n => ({
          id: String(n.id).trim().replace(/[^a-zA-Z0-9_-]/g, ''),
          label: String(n.label || n.id).trim(),
          shortLabel: String(n.shortLabel || n.id).trim().slice(0, 12),
          localPort: Math.max(1024, Math.min(65535, Number(n.localPort) || 38946)),
          url: String(n.url || ('http://127.0.0.1:' + (Number(n.localPort) || 38946))).replace(/\/+$/, ''),
          token: String(n.token || '').trim(),
          profileSync: n.profileSync === true,
          profileSyncSecrets: n.profileSync === true && n.profileSyncSecrets === true,
          ssh: n.ssh && typeof n.ssh === 'object' ? n.ssh : null
        }))
        .filter(n => n.id);
    } catch (_) {
      return [];
    }
  };

  const tagRemoteChar = (ns, c) => {
    const pfx = 'remote:' + ns.cfg.id + ':';
    const tag = '[☁' + ns.cfg.shortLabel + '] ';
    const baseName = String(c.charName || '(未進場)');
    const fallbackNodeIp = normalizePublicIp(ns.serverStats?.nodePublicIp) || normalizePublicIp(ns.activeHost) || String(ns.serverStats?.nodePublicIp || '').slice(0, 48);
    const charIp = String(c.publicIp || '').trim() || fallbackNodeIp;
    return {
      ...c,
      tabId: pfx + String(c.tabId || ''),
      charKey: pfx + String(c.charKey || c.tabId || ''),
      charName: baseName.startsWith('[☁') ? baseName : (tag + baseName),
      publicIp: charIp,
      publicIpSource: c.publicIp ? (c.publicIpSource || 'remote-tab') : (fallbackNodeIp ? 'remote-node' : ''),
      squadRelayTransport: String(c.squadRelayTransport || 'ws'),
      remoteNodeId: ns.cfg.id,
      remoteNodeLabel: ns.cfg.label
    };
  };

  const tagRemoteTrace = (ns, t) => {
    if (!t || typeof t !== 'object') return t;
    const pfx = 'remote:' + ns.cfg.id + ':';
    const tag = '[☁' + ns.cfg.shortLabel + '] ';
    return {
      ...t,
      cmdId: pfx + String(t.cmdId || ''),
      leaderName: String(t.leaderName || '').startsWith('[☁') ? t.leaderName : (tag + String(t.leaderName || '隊長')),
      responses: Array.isArray(t.responses)
        ? t.responses.map(r => ({ ...r, charName: String(r.charName || '').startsWith('[☁') ? r.charName : (tag + String(r.charName || '')) }))
        : []
    };
  };

  const persistRemoteNodeHost = (nodeId, newHost) => {
    const cfgFile = path.join(paths.dataDir, 'remote-nodes.json');
    try {
      if (!fs.existsSync(cfgFile)) return;
      const raw = JSON.parse(fs.readFileSync(cfgFile, 'utf8'));
      if (!raw || !Array.isArray(raw.nodes)) return;
      let changed = false;
      for (const n of raw.nodes) {
        if (n && String(n.id || '') === String(nodeId) && n.ssh && typeof n.ssh === 'object') {
          if (String(n.ssh.host || '') !== newHost) {
            n.ssh.host = newHost;
            changed = true;
          }
        }
      }
      if (changed) atomicWriteFile(cfgFile, JSON.stringify(raw, null, 2) + '\n');
    } catch (_) {}
  };

  const resolveGcloudRunningIp = (sshCfg, cb) => {
    const inst = String(sshCfg?.gcloudInstance || '').trim().replace(/[^a-zA-Z0-9_-]/g, '');
    if (!inst) { cb(''); return; }
    const proj = String(sshCfg?.gcloudProject || '').trim().replace(/[^a-zA-Z0-9_.:-]/g, '');
    const zone = String(sshCfg?.gcloudZone || '').trim().replace(/[^a-zA-Z0-9_-]/g, '');
    const args = [
      'compute', 'instances', 'list',
      '--filter=name=' + inst + ' AND status=RUNNING',
      '--format=value(networkInterfaces[0].accessConfigs[0].natIP)'
    ];
    if (proj) args.push('--project=' + proj);
    if (zone) args.push('--zones=' + zone);
    let done = false;
    const finish = (ip) => {
      if (done) return;
      done = true;
      cb(ip);
    };
    try {
      const p = process.platform === 'win32'
        ? childProcess.spawn(process.env.ComSpec || 'cmd.exe', ['/d', '/c', 'gcloud.cmd', ...args], { stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true, shell: false })
        : childProcess.spawn('gcloud', args, { stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true, shell: false });
      let out = '';
      const tm = setTimeout(() => { try { p.kill(); } catch (_) {} finish(''); }, 12000);
      p.stdout.on('data', d => { out += String(d || ''); });
      p.on('error', () => { clearTimeout(tm); finish(''); });
      p.on('exit', () => {
        clearTimeout(tm);
        const ips = out.split(/\r?\n/).map(s => s.trim()).filter(s => /^\d{1,3}(?:\.\d{1,3}){3}$/.test(s));
        finish(ips[0] || '');
      });
    } catch (_) {
      finish('');
    }
  };

  const probeLocalTcpPort = (port, timeoutMs = 600) => new Promise((resolve) => {
    let settled = false;
    const done = (ok) => {
      if (settled) return;
      settled = true;
      try { s.destroy(); } catch (_) {}
      resolve(ok);
    };
    const s = net.connect({ host: '127.0.0.1', port });
    const tm = setTimeout(() => done(false), timeoutMs);
    s.once('connect', () => { clearTimeout(tm); done(true); });
    s.once('error', () => { clearTimeout(tm); done(false); });
  });

  const startRemoteNodeBridge = (cfg) => {
    const ns = {
      cfg,
      activeHost: String(cfg.ssh?.host || '').trim(),
      connected: false,
      connectedSinceAt: 0,
      lastRxAt: 0, // last accepted snapshot, regardless of transport
      lastWsSnapAt: 0,
      snapshotSource: '',
      snapshotBootId: '',
      previousBootId: '',
      snapshotTime: 0,
      lastNonEmptyAt: 0,
      emptySnapStreak: 0,
      rttMs: 0,
      rttAvgMs: 0,
      lastPingSentAt: 0,
      refreshPending: false,
      lastSnapBytes: 0,
      wsReconnects: 0,
      sshReconnects: 0,
      hasOpenedOnce: false,
      hasSshStartedOnce: false,
      lastError: '',
      serverVersion: '',
      serverStats: null,
      characters: [],
      prevHeavyByTab: new Map(),
      heavyRevByTab: new Map(),
      huntTpRev: 0,
      lastLoginStageByTab: new Map(),
      squadTraces: [],
      sshProc: null,
      sshStartedAt: 0,
      sshTimer: null,
      sshFailStreak: 0,
      sshSetupTimer: null,
      sshReady: false,
      sshHasSnapshot: false,
      lastIpResolveAt: 0,
      resolvingIp: false,
      ws: null,
      wsTimer: null,
      wsConnectTimer: null,
      wsInitPingTimer: null,
      wsPingTimer: null,
      portProbeTimer: null,
      wsFailStreak: 0,
      httpFallbackTimer: null,
      httpFallback: null,
      lastPollAt: 0,
      generation: 0,
      peerSync: cfg.profileSync ? { active: null, kickTimer: null, pendingKick: false, secrets: !!cfg.profileSyncSecrets, lastRemoteRev: -1, lastLocalRev: -1, lastSyncAt: 0, lastCheckAt: 0, lastOk: null, lastError: '', pullCount: 0, pushCount: 0, secretPulls: 0, secretPushes: 0, failStreak: 0 } : null
    };
    remoteNodeStates.set(cfg.id, ns);

    const recordRtt = (ms) => {
      if (!Number.isFinite(ms) || ms <= 0 || ms > 15000) return;
      const clean = Math.max(1, Math.round(ms));
      ns.rttMs = clean;
      ns.rttAvgMs = ns.rttAvgMs > 0 ? Math.round(ns.rttAvgMs * 0.7 + clean * 0.3) : clean;
    };

    const REMOTE_EMPTY_GRACE_MS = 18000;
    const applyRemoteSnapshotData = (msg, fromHttp = false, rawBytes = 0) => {
      if (!msg || msg.ok === false || !Array.isArray(msg.characters)) return false;
      const boot = String(msg.bootId || '');
      const stamp = Number(msg.now) || 0;
      const newBoot = !!boot && boot !== ns.snapshotBootId;
      const source = fromHttp ? 'http' : 'ws';
      if (newBoot && boot === ns.previousBootId) return false;
      if (!newBoot && stamp && stamp < ns.snapshotTime && (boot || ns.snapshotSource !== source)) return false;
      // A delta without its matching tab/character baseline must not inherit
      // another character's inventory. Request one full snapshot instead.
      const seen = new Set();
      const compact = !fromHttp && msg.compact === 1;
      const decoded = [];
      for (const c of msg.characters) {
        const tid = String(c?.tabId || '');
        if (!tid || tid.startsWith('remote:') || c.remoteNodeId || seen.has(tid)) return false;
        seen.add(tid);
        const prev = newBoot ? null : ns.prevHeavyByTab.get(tid);
        const row = compact ? expandBridgeRow(c, prev) : c;
        if (!row || (row._omit && prev?.charKey !== String(row.charKey || tid))) {
          if (!fromHttp && !ns.refreshPending) {
            ns.refreshPending = true;
            try { ns.ws.send('{"type":"refresh"}'); } catch (_) {}
          }
          return false;
        }
        decoded.push(row);
      }
      // Duplicate frames can carry a requested full baseline, but they
      // must not renew a stalled source or its characters.
      const repeated = !newBoot && stamp > 0 && stamp === ns.snapshotTime;
      const now = repeated ? ns.lastRxAt : Date.now();
      if (repeated && Date.now() - now > REMOTE_FRESH_MS) return false;
      if (newBoot) {
        ns.previousBootId = ns.snapshotBootId;
        ns.prevHeavyByTab.clear();
        ns.heavyRevByTab.clear();
        ns.lastLoginStageByTab.clear();
      }
      ns.snapshotBootId = boot;
      ns.snapshotTime = stamp;
      ns.snapshotSource = source;
      ns.lastRxAt = now;
      ns.lastError = '';
      if (rawBytes > 0) ns.lastSnapBytes = rawBytes;
      if (!fromHttp) {
        ns.refreshPending = false;
        ns.lastWsSnapAt = now;
        ns.wsFailStreak = 0;
        if (ns.sshProc) {
          ns.sshReady = ns.sshHasSnapshot = true;
          ns.sshFailStreak = 0;
        }
        // Even a response already parsing must not overwrite this WS frame.
        cancelFallback();
      }
      ns.serverVersion = String(msg.serverVersion || ns.serverVersion || '');
      if (msg.serverStats) ns.serverStats = msg.serverStats;
      const incoming = [];
      ns.compact = compact;
      for (const rawC of decoded) {
        const rev = rawC._rev;
        if (compact) { delete rawC._base; delete rawC._rev; delete rawC._drop; }
        const rtid = String(rawC.tabId);
        const key = String(rawC.charKey || rtid);
        const omit = Number(rawC._omit) || 0;
        let mergedC = rawC;
        if (omit > 0 || rawC._omit !== undefined) {
          mergedC = { ...rawC };
          delete mergedC._omit;
          const prevH = rtid ? ns.prevHeavyByTab.get(rtid) : null;
          if ((omit & 1) && prevH && prevH.bagInv !== undefined) mergedC.bagInv = prevH.bagInv;
          if ((omit & 2) && prevH && prevH.nativeAuto !== undefined) mergedC.nativeAuto = prevH.nativeAuto;
          if ((omit & 4) && prevH && prevH.petState !== undefined) mergedC.petState = prevH.petState;
          if ((omit & 8) && prevH && prevH.autoLootItems !== undefined) mergedC.autoLootItems = prevH.autoLootItems;
        }
        const prevKey = ns.prevHeavyByTab.get(rtid)?.charKey;
        const light = compact ? { ...mergedC } : null;
        if (light) for (const field of bridgeHeavyKeys) delete light[field];
        ns.prevHeavyByTab.set(rtid, {
          light, rev: compact ? rev : 0,
          charKey: key,
          bagInv: mergedC.bagInv ?? null,
          nativeAuto: mergedC.nativeAuto ?? null,
          petState: mergedC.petState ?? null,
          autoLootItems: mergedC.autoLootItems ?? null
        });
        let hrev = ns.heavyRevByTab.get(rtid);
        if (!hrev || key !== prevKey) {
          hrev = { epoch: ++monitorHeavyEpoch, bagRev: 1, autoRev: 1, petRev: 1, lootRev: 1 };
          ns.heavyRevByTab.set(rtid, hrev);
        } else {
          if ((omit & 1) === 0 && rawC.bagInv !== undefined) hrev.bagRev++;
          if ((omit & 2) === 0 && rawC.nativeAuto !== undefined) hrev.autoRev++;
          if ((omit & 4) === 0 && rawC.petState !== undefined) hrev.petRev++;
          if ((omit & 8) === 0 && rawC.autoLootItems !== undefined) hrev.lootRev++;
        }
        const row = tagRemoteChar(ns, mergedC);
        if (!Number.isFinite(row.ageMs)) row.ageMs = row.updatedAt && stamp ? Math.max(0, stamp - row.updatedAt) : 0;
        incoming.push(row);
      }
      if (incoming.length && ns.prevHeavyByTab.size > seen.size) {
        for (const k of ns.prevHeavyByTab.keys()) if (!seen.has(k)) { ns.prevHeavyByTab.delete(k); ns.heavyRevByTab.delete(k); }
      }
      const prevCharCnt = ns.characters.length;
      const prevFlags = new Map(ns.characters.map(c => [c.tabId, c]));
      if (incoming.length > 0) {
        ns.characters = incoming;
        ns.lastNonEmptyAt = now;
        ns.emptySnapStreak = 0;
        const liveRemTids = new Set();
        const sevMapR = { 'in-world': 'ok', kicked: 'danger', blocked: 'danger', reconnecting: 'warn', queued: 'info', 'char-select': 'info', 'logging-in': 'info', maint: 'warn', paused: 'warn', 'login-screen': 'warn' };
        const stgLblR = { 'in-world': '已進場', kicked: '被頂號停登', blocked: '登入遭拒硬停', reconnecting: '斷線重連中', queued: '排隊中', 'char-select': '選角中', 'logging-in': '登入驗證中', maint: '維修等待', paused: '已暫停', 'login-screen': '回到登入畫面' };
        for (const rc of incoming) {
          if (!rc) continue;
          if (rc.aiExecStage && rc.aiExecTaskId) syncCharTelemetryToAiRuns(rc, now);
          if (rc.tabId && rc.loginStage) {
            liveRemTids.add(rc.tabId);
            const prevStg = ns.lastLoginStageByTab.get(rc.tabId);
            if (prevStg && prevStg !== rc.loginStage) {
              pushMonitorLoginEvent({
                at: now,
                sev: sevMapR[rc.loginStage] || 'info',
                kind: 'stage',
                account: rc.loginAccount || '',
                charName: String(rc.charName || '').replace(/^\[☁[^\]]+\]\s*/, ''),
                hostLabel: ns.cfg.label || ns.cfg.id,
                stage: rc.loginStage,
                msg: (stgLblR[rc.loginStage] || rc.loginStage) + (rc.loginStatus ? (' · ' + rc.loginStatus) : '')
              });
            }
            ns.lastLoginStageByTab.set(rc.tabId, rc.loginStage);
          }
        }
        if (ns.lastLoginStageByTab.size > liveRemTids.size + 20) {
          for (const tid of ns.lastLoginStageByTab.keys()) {
            if (!liveRemTids.has(tid)) ns.lastLoginStageByTab.delete(tid);
          }
        }
      } else if (ns.characters.length > 0) {
        ns.emptySnapStreak++;
        const remoteUptime = Number(msg.serverStats?.uptimeSec);
        const remoteJustBooted = Number.isFinite(remoteUptime) && remoteUptime >= 0 && remoteUptime < 25;
        const withinHold = (now - (ns.lastNonEmptyAt || 0)) <= REMOTE_EMPTY_GRACE_MS;
        if (!withinHold || (!remoteJustBooted && ns.emptySnapStreak >= 4)) {
          ns.characters = [];
          ns.prevHeavyByTab.clear();
          ns.heavyRevByTab.clear();
          ns.emptySnapStreak = 0;
        }
      }
      if (Array.isArray(msg.squadTraces)) {
        ns.squadTraces = msg.squadTraces.slice(0, 30).map(t => tagRemoteTrace(ns, t));
      }
      if (Array.isArray(msg.huntTeleports) && msg.huntTeleports.length) {
        ns.huntTeleports = msg.huntTeleports.slice(0, 280);
        ns.huntTpRev = (ns.huntTpRev || 0) + 1;
      }
      if (incoming.length > 0) {
        if (monitorFollowChar.active && incoming.some(rc => rc && (rc.tabId === monitorFollowChar.targetTabId || (monitorFollowChar.targetCharKey && rc.charKey === monitorFollowChar.targetCharKey)))) {
          try { syncFollowCharDirector(now, false); } catch (_) {}
        }
        if (monitorMoveAll.active && monitorMoveAll.kind === 'char' && incoming.some(rc => rc && (rc.tabId === monitorMoveAll.targetTabId || (monitorMoveAll.targetCharKey && rc.charKey === monitorMoveAll.targetCharKey)))) {
          try { syncMoveAllCharTarget(now); } catch (_) {}
        }
      }
      const urgentRemote = ns.characters.length !== prevCharCnt || ns.emptySnapStreak === 1 || fromHttp || incoming.some(rc => {
        const p = prevFlags.get(rc.tabId);
        return !p || p.dead !== rc.dead || p.pkEnabled !== rc.pkEnabled || p.loginStage !== rc.loginStage ||
          p.reconnecting !== rc.reconnecting || p.inWorld !== rc.inWorld;
      });
      buildMonitorSnapshot._lastMergedChars = null;
      scheduleMonitorBroadcast(urgentRemote, true);
      return true;
    };

    const cancelFallback = () => {
      const pending = ns.httpFallback;
      ns.httpFallback = null;
      if (pending) pending.abort();
    };
    const pollRemoteHttpSnapshot = async () => {
      if (remoteBridgeStopped || ns.httpFallback) return;
      if (cfg.ssh && cfg.ssh.enabled !== false && !ns.sshReady) return;
      const t0 = Date.now();
      if (ns.connected && ns.lastWsSnapAt && t0 - ns.lastWsSnapAt < 7500) return;
      // Socket errors can fire faster than the regular polling interval.
      if (ns.lastPollAt && t0 - ns.lastPollAt < 2000) return;
      ns.lastPollAt = t0;
      const ac = ns.httpFallback = new AbortController();
      const tmo = setTimeout(() => ac.abort(), 6500);
      try {
        const r = await fetch(cfg.url + '/api/monitor/snapshot?slim=1', {
          headers: { 'X-Edison-Token': cfg.token || keys.token },
          signal: ac.signal
        });
        if (!r.ok) {
          await r.body?.cancel();
          throw new Error('HTTP_' + r.status);
        }
        const txt = await r.text();
        if (remoteBridgeStopped || ns.httpFallback !== ac || ac.signal.aborted) return;
        const j = JSON.parse(txt);
        if (!j?.ok || !Array.isArray(j.characters)) throw new Error('INVALID_SNAPSHOT');
        if (applyRemoteSnapshotData(j, true, Buffer.byteLength(txt))) recordRtt(Date.now() - t0);
      } catch (err) {
        if (!remoteBridgeStopped && ns.httpFallback === ac) {
          ns.lastError = ('HTTP 備援失敗: ' + String(err?.name === 'AbortError' ? '逾時' : (err?.message || err))).slice(0, 120);
        }
      } finally {
        clearTimeout(tmo);
        if (ns.httpFallback === ac) ns.httpFallback = null;
      }
    };
    ns.httpFallbackTimer = setInterval(() => { pollRemoteHttpSnapshot(); }, 3000);
    if (typeof ns.httpFallbackTimer.unref === 'function') ns.httpFallbackTimer.unref();

    const waitLocalPortThenConnectWs = (attempt = 0) => {
      if (remoteBridgeStopped) return;
      if (ns.portProbeTimer) { clearTimeout(ns.portProbeTimer); ns.portProbeTimer = null; }
      const generation = ns.generation;
      const owner = ns.sshProc;
      if (!owner || ns.sshReady) return;
      const stale = () => remoteBridgeStopped || generation !== ns.generation || owner !== ns.sshProc || owner.killed || ns.sshReady || ns.ws;
      probeLocalTcpPort(cfg.localPort, 450).then(ready => {
        if (stale()) return;
        if (ready) {
          ns.sshReady = true;
          clearSshSetupTimer();
          connectWs();
          if (ns.peerSync?.pendingKick) runPeerProfileSync(ns, 'kick');
          return;
        }
        // Keep the first second responsive, then ease off on an unbound tunnel.
        const wait = [250, 250, 250, 250, 500, 1000][attempt] || 2000;
        ns.portProbeTimer = setTimeout(() => {
          if (stale()) return;
          ns.portProbeTimer = null;
          waitLocalPortThenConnectWs(attempt + 1);
        }, wait);
      });
    };

    const clearSshSetupTimer = () => {
      if (ns.sshSetupTimer) clearTimeout(ns.sshSetupTimer);
      ns.sshSetupTimer = null;
    };
    const launchSsh = () => {
      if (remoteBridgeStopped || !cfg.ssh || cfg.ssh.enabled === false) return;
      clearSshSetupTimer();
      resetSocket();
      cancelFallback();
      pausePeerSync(ns);
      if (ns.sshTimer) { clearTimeout(ns.sshTimer); ns.sshTimer = null; }
      if (ns.sshProc) {
        const oldProc = ns.sshProc;
        ns.sshProc = null;
        try { oldProc.kill(); } catch (_) {}
      }
      const targetHost = String(ns.activeHost || cfg.ssh.host || '').trim();
      if (!targetHost) return;
      if (ns.hasSshStartedOnce) ns.sshReconnects++;
      ns.hasSshStartedOnce = true;
      ns.sshReady = ns.sshHasSnapshot = false;
      ns.wsFailStreak = 0;
      const remotePort = Math.max(1024, Math.min(65535, Number(cfg.ssh.remotePort) || 38945));
      const args = [
        '-N',
        '-L', '127.0.0.1:' + cfg.localPort + ':127.0.0.1:' + remotePort,
        '-o', 'BatchMode=yes',
        '-o', 'ConnectTimeout=7',
        '-o', 'ConnectionAttempts=2',
        '-o', 'ControlMaster=no',
        '-o', 'ControlPath=none',
        '-o', 'Compression=yes',
        '-o', 'TCPKeepAlive=yes',
        '-o', 'IPQoS=throughput',
        '-o', 'ServerAliveInterval=4',
        '-o', 'ServerAliveCountMax=2',
        '-o', 'ExitOnForwardFailure=yes',
        '-o', 'StrictHostKeyChecking=accept-new'
      ];
      if (cfg.ssh.keyPath) args.push('-i', String(cfg.ssh.keyPath));
      if (cfg.ssh.port) args.push('-p', String(cfg.ssh.port));
      args.push('--', String(cfg.ssh.user || 'User') + '@' + targetHost);
      try {
        const proc = childProcess.spawn('ssh', args, { stdio: ['ignore', 'ignore', 'pipe'], windowsHide: true });
        ns.sshProc = proc;
        let stderrTail = '';
        if (proc.stderr) {
          proc.stderr.on('error', err => { if (ns.sshProc === proc) stderrTail = err.code || 'SSH_STDERR'; });
          proc.stderr.on('data', (chunk) => {
            stderrTail = (stderrTail + String(chunk || '')).slice(-240);
          });
        }
        ns.sshStartedAt = Date.now();
        // The handshake deadline is independent of the probe and WS loops.
        ns.sshSetupTimer = setTimeout(() => {
          if (remoteBridgeStopped || ns.sshProc !== proc || ns.sshReady) return;
          ns.lastError = 'SSH 建立通道逾時';
          try { proc.kill(); } catch (_) {}
        }, 25000);
        const onSshExit = (code) => {
          if (ns.sshProc !== proc) return;
          clearSshSetupTimer();
          ns.sshProc = null;
          if (remoteBridgeStopped) return;
          const wasHealthy = ns.sshHasSnapshot;
          ns.sshReady = ns.sshHasSnapshot = false;
          // Invalidate all in-flight callbacks for this child before its
          // successor is scheduled. A late probe must not cancel backoff.
          resetSocket();
          cancelFallback();
          pausePeerSync(ns);
          ns.lastPollAt = 0;
          if (wasHealthy) scheduleMonitorBroadcast(true, true);
          const cleanErr = stderrTail.replace(/\s+/g, ' ').trim();
          if (cleanErr) ns.lastError = ('SSH 斷開: ' + cleanErr).slice(0, 140);
          else if (code && code !== 0) ns.lastError = 'SSH 通道異常結束 (code ' + code + ')';
          if (wasHealthy) ns.sshFailStreak = 0;
          else ns.sshFailStreak = Math.min(6, ns.sshFailStreak + 1);
          const canAutoResolve = !!(cfg.ssh?.gcloudInstance && ns.sshFailStreak >= 1 && !ns.resolvingIp && (Date.now() - ns.lastIpResolveAt) >= 20000);
          if (canAutoResolve) {
            ns.resolvingIp = true;
            ns.lastIpResolveAt = Date.now();
            const previousHost = ns.activeHost;
            const generation = ns.generation;
            resolveGcloudRunningIp(cfg.ssh, (nextIp) => {
              ns.resolvingIp = false;
              if (remoteBridgeStopped || generation !== ns.generation || previousHost !== ns.activeHost || isRemoteNodeReachable(ns)) return;
              if (nextIp && nextIp !== ns.activeHost) {
                console.log('[EdisonBridge] Auto-resolved ' + cfg.id + ' IP: ' + (ns.activeHost || '(none)') + ' -> ' + nextIp);
                ns.activeHost = nextIp;
                ns.sshFailStreak = 0;
                persistRemoteNodeHost(cfg.id, nextIp);
                launchSsh();
                waitLocalPortThenConnectWs();
              }
            });
          }
          scheduleSsh();
        };
        proc.once('exit', onSshExit);
        proc.once('error', (err) => {
          if (ns.sshProc !== proc || remoteBridgeStopped) return;
          ns.lastError = ('SSH 啟動失敗: ' + String(err?.message || err)).slice(0, 140);
          // Failed spawn emits error but may never emit exit.
          if (!proc.pid) onSshExit(null);
        });
      } catch (err) {
        ns.lastError = ('SSH 啟動例外: ' + String(err?.message || err)).slice(0, 140);
        ns.sshFailStreak = Math.min(6, ns.sshFailStreak + 1);
        scheduleSsh();
      }
    };

    const scheduleSsh = () => {
      if (remoteBridgeStopped || ns.sshTimer || ns.sshProc) return;
      const wait = (ns.sshFailStreak === 0 ? 450 : Math.min(15000, 1800 + ns.sshFailStreak * 2000)) + Math.round(Math.random() * 400);
      ns.sshTimer = setTimeout(() => {
        ns.sshTimer = null;
        launchSsh();
        waitLocalPortThenConnectWs();
      }, wait);
    };

    const clearWsTimers = () => {
      if (ns.wsConnectTimer) { clearTimeout(ns.wsConnectTimer); ns.wsConnectTimer = null; }
      if (ns.wsInitPingTimer) { clearTimeout(ns.wsInitPingTimer); ns.wsInitPingTimer = null; }
      if (ns.wsPingTimer) { clearInterval(ns.wsPingTimer); ns.wsPingTimer = null; }
    };

    // Detach first. A failed handshake may never emit close. Late callbacks
    // from a discarded connection cannot tear down its replacement.
    const resetSocket = () => {
      ns.generation++;
      if (ns.wsTimer) { clearTimeout(ns.wsTimer); ns.wsTimer = null; }
      if (ns.portProbeTimer) { clearTimeout(ns.portProbeTimer); ns.portProbeTimer = null; }
      clearWsTimers();
      const prev = ns.ws;
      ns.ws = null;
      ns.connected = false;
      ns.connectedSinceAt = 0;
      ns.lastWsSnapAt = 0;
      ns.lastPingSentAt = 0;
      ns.refreshPending = false;
      if (prev) {
        prev.onopen = prev.onmessage = prev.onerror = prev.onclose = null;
        try { prev.close(); } catch (_) {}
      }
    };
    const connectWs = () => {
      if (remoteBridgeStopped || typeof WebSocket !== 'function') return;
      resetSocket();
      const token = cfg.token || keys.token;
      const wsBase = cfg.url.replace(/^http(s?):\/\//i, 'ws$1://');
      const wsUrl = wsBase + '/api/monitor/ws?tk=' + encodeURIComponent(token) + '&role=bridge&delta=1&compact=1';
      let sock;
      try { sock = new WebSocket(wsUrl); } catch (_) { pollRemoteHttpSnapshot(); scheduleWs(); return; }
      ns.ws = sock;
      const disconnect = reason => {
        if (ns.ws !== sock || remoteBridgeStopped) return;
        const wasConnected = ns.connected;
        resetSocket();
        if (reason) ns.lastError = reason;
        buildMonitorSnapshot._lastMergedChars = null;
        if (wasConnected) scheduleMonitorBroadcast(true, true);
        pollRemoteHttpSnapshot();
        scheduleWs();
      };
      ns.wsConnectTimer = setTimeout(() => disconnect('WS 握手逾時 (7s)'), 7000);
      sock.onopen = () => {
        if (ns.ws !== sock) { try { sock.close(); } catch (_) {} return; }
        if (ns.wsConnectTimer) { clearTimeout(ns.wsConnectTimer); ns.wsConnectTimer = null; }
        if (ns.hasOpenedOnce) ns.wsReconnects++;
        ns.hasOpenedOnce = true;
        ns.connected = true;
        ns.connectedSinceAt = Date.now();
        const sendPingNow = () => {
          if (ns.ws !== sock || sock.readyState !== 1) return;
          const tNow = Date.now();
          const snapGap = tNow - (ns.lastWsSnapAt || ns.connectedSinceAt);
          if (snapGap >= 15000) return disconnect('WS 角色快照逾時');
          if (snapGap >= 7500) pollRemoteHttpSnapshot();
          // Measure from the first unanswered ping, even if HTTP works.
          if (ns.lastPingSentAt) {
            if (tNow - ns.lastPingSentAt >= 9000) disconnect('WS Pong 逾時');
            return;
          }
          ns.lastPingSentAt = tNow;
          try { sock.send('{"type":"ping"}'); } catch (_) { disconnect('WS 心跳傳送失敗'); }
        };
        ns.wsInitPingTimer = setTimeout(() => { ns.wsInitPingTimer = null; sendPingNow(); }, 900);
        if (ns.wsPingTimer) clearInterval(ns.wsPingTimer);
        ns.wsPingTimer = setInterval(sendPingNow, 3000);
        scheduleMonitorBroadcast(true, true);
      };
      sock.onmessage = (ev) => {
        if (ns.ws !== sock) return;
        const rawStr = String(ev.data || '');
        let msg;
        try { msg = JSON.parse(rawStr || '{}'); } catch (_) { return; }
        const tRx = Date.now();
        if (!msg || typeof msg !== 'object') return;
        if (msg.type === 'pong') {
          if (ns.lastPingSentAt > 0) recordRtt(tRx - ns.lastPingSentAt);
          ns.lastPingSentAt = 0;
          return;
        }
        if (msg.type === 'snapshot') {
          applyRemoteSnapshotData(msg, false, Buffer.byteLength(rawStr, 'utf8'));
        } else if (msg.type === 'control-ack' || (msg.type === 'cmd-ack' && msg.ack)) {
          const srcAck = msg.ack || msg;
          const tag = '[☁' + cfg.shortLabel + '] ';
          const rawTid = String(srcAck.tabId || '');
          const prefTid = (rawTid && !rawTid.startsWith('remote:')) ? ('remote:' + cfg.id + ':' + rawTid) : rawTid;
          const rawName = String(srcAck.charName || '');
          const taggedAck = { ...srcAck, tabId: prefTid, charName: rawName.startsWith('[☁') ? rawName : (tag + rawName) };
          broadcastMonitorControlAck(taggedAck, true);
        } else if (msg.type === 'cmd-trace' && msg.trace) {
          const taggedTr = tagRemoteTrace(ns, msg.trace);
          const ix = ns.squadTraces.findIndex(x => x.cmdId === taggedTr.cmdId);
          if (ix >= 0) ns.squadTraces[ix] = taggedTr; else ns.squadTraces.unshift(taggedTr);
          if (ns.squadTraces.length > 30) ns.squadTraces.length = 30;
          broadcastMonitorWsText({ type: 'cmd-trace', trace: taggedTr }, true);
        } else if (msg.type === 'find-spotted') {
          handleMonitorFindSpotted(msg, ns);
        } else if (msg.type === 'treasure-drop') {
          handleMonitorTreasureDrop(msg.drop || msg, ns);
        } else if (msg.type === 'attacker-hit') {
          handleMonitorAttackerHit(msg.entry || msg, ns);
        }
      };
      sock.onerror = () => disconnect('WS 連線失敗');
      sock.onclose = () => disconnect('WS 已斷線');
    };

    const scheduleWs = () => {
      if (remoteBridgeStopped || ns.wsTimer || ns.ws) return;
      if (cfg.ssh && cfg.ssh.enabled !== false && !ns.sshReady) return;
      const generation = ns.generation;
      ns.wsFailStreak = Math.min(8, ns.wsFailStreak + 1);
      if (ns.wsFailStreak >= 2 && cfg.ssh && cfg.ssh.enabled !== false && ns.sshProc && (Date.now() - (ns.sshStartedAt || 0)) > 12000) {
        const owner = ns.sshProc;
        probeLocalTcpPort(cfg.localPort, 500).then(async (portOpen) => {
          if (remoteBridgeStopped || generation !== ns.generation || owner !== ns.sshProc) return;
          let tunnelDead = !portOpen;
          if (!tunnelDead && ns.wsFailStreak >= 3) {
            try {
              const pr = await ns.probeHealth(1500);
              if (!pr || !pr.ok) tunnelDead = true;
            } catch (_) { tunnelDead = true; }
          }
          if (remoteBridgeStopped || generation !== ns.generation || owner !== ns.sshProc) return;
          // A working HTTP path proves the tunnel is still usable.
          if (tunnelDead && !isRemoteNodeReachable(ns)) {
            ns.wsFailStreak = 0;
            ns.lastError = '偵測到 SSH 轉發失效，立即自動重建通道';
            launchSsh();
            waitLocalPortThenConnectWs();
          } else {
            const wait = Math.min(8000, 800 * ns.wsFailStreak) + Math.round(Math.random() * 350);
            ns.wsTimer = setTimeout(() => { ns.wsTimer = null; connectWs(); }, wait);
          }
        });
        return;
      }
      const delays = [300, 750, 1400, 2400, 3800, 5500];
      const base = delays[Math.min(delays.length - 1, Math.max(0, ns.wsFailStreak - 1))];
      const jitter = Math.round(Math.random() * 250);
      ns.wsTimer = setTimeout(() => { ns.wsTimer = null; connectWs(); }, base + jitter);
    };

    ns.forceReconnect = (restartSsh = false) => {
      if (remoteBridgeStopped) return;
      ns.wsFailStreak = 0;
      ns.lastError = '';
      cancelFallback();
      ns.lastPollAt = 0;
      if (restartSsh && cfg.ssh && cfg.ssh.enabled !== false) {
        ns.sshFailStreak = 0;
        launchSsh();
        waitLocalPortThenConnectWs();
      } else if (!cfg.ssh || cfg.ssh.enabled === false || ns.sshReady) {
        connectWs();
      }
      scheduleMonitorBroadcast(true, true);
    };

    ns.probeHealth = async (timeoutMs = 5000) => {
      const t0 = Date.now();
      const ac = typeof AbortController === 'function' ? new AbortController() : null;
      const tm = ac ? setTimeout(() => { try { ac.abort(); } catch (_) {} }, timeoutMs) : 0;
      try {
        const token = cfg.token || keys.token;
        const r = await fetch(cfg.url + '/api/health', {
          headers: { 'X-Edison-Token': token },
          ...(ac ? { signal: ac.signal } : {})
        });
        await r?.arrayBuffer(); // Drain the small response so the connection can be reused.
        const rtt = Math.max(1, Date.now() - t0);
        if (r && r.ok) {
          recordRtt(rtt);
          return { id: cfg.id, label: cfg.label, ok: true, rttMs: rtt, wsConnected: !!ns.connected, sshActive: !!ns.sshProc, transport: remoteTransport(ns, Date.now()) || 'http' };
        }
        return { id: cfg.id, label: cfg.label, ok: false, rttMs: rtt, error: 'HTTP_' + (r?.status || 0), wsConnected: !!ns.connected, sshActive: !!ns.sshProc };
      } catch (err) {
        return { id: cfg.id, label: cfg.label, ok: false, rttMs: Math.max(1, Date.now() - t0), error: String(err?.name === 'AbortError' ? 'TIMEOUT' : (err?.message || err)).slice(0, 80), wsConnected: !!ns.connected, sshActive: !!ns.sshProc };
      } finally {
        if (tm) clearTimeout(tm);
      }
    };

    if (cfg.ssh && cfg.ssh.enabled !== false) {
      launchSsh();
      waitLocalPortThenConnectWs();
    } else {
      connectWs();
    }
  };

  let peerSyncStartupTimer = null;
  const stopAllRemoteBridges = () => {
    remoteBridgeStopped = true;
    if (peerSyncStartupTimer) { clearTimeout(peerSyncStartupTimer); peerSyncStartupTimer = null; }
    if (peerSyncInterval) { clearInterval(peerSyncInterval); peerSyncInterval = null; }
    if (peerSyncKickTimer) { clearTimeout(peerSyncKickTimer); peerSyncKickTimer = null; }
    for (const ns of remoteNodeStates.values()) {
      ns.generation++;
      pausePeerSync(ns);
      if (ns.sshSetupTimer) { clearTimeout(ns.sshSetupTimer); ns.sshSetupTimer = null; }
      ns.httpFallback?.abort();
      ns.httpFallback = null;
      if (ns.sshTimer) { clearTimeout(ns.sshTimer); ns.sshTimer = null; }
      if (ns.wsTimer) { clearTimeout(ns.wsTimer); ns.wsTimer = null; }
      if (ns.wsConnectTimer) { clearTimeout(ns.wsConnectTimer); ns.wsConnectTimer = null; }
      if (ns.wsInitPingTimer) { clearTimeout(ns.wsInitPingTimer); ns.wsInitPingTimer = null; }
      if (ns.wsPingTimer) { clearInterval(ns.wsPingTimer); ns.wsPingTimer = null; }
      if (ns.portProbeTimer) { clearTimeout(ns.portProbeTimer); ns.portProbeTimer = null; }
      if (ns.httpFallbackTimer) { clearInterval(ns.httpFallbackTimer); ns.httpFallbackTimer = null; }
      if (ns.ws) { try { ns.ws.close(); } catch (_) {} ns.ws = null; }
      if (ns.sshProc) { try { ns.sshProc.kill(); } catch (_) {} ns.sshProc = null; }
    }
  };

  const configuredRemoteNodes = loadRemoteNodeConfigs();
  const startConfiguredBridges = () => {
    for (const rnCfg of configuredRemoteNodes) {
      if (remoteNodeStates.has(rnCfg.id)) {
        if (!opts.quiet) console.warn('[EdisonBridge] 忽略重複的節點 ID：' + rnCfg.id);
        continue;
      }
      startRemoteNodeBridge(rnCfg);
    }
  };

  const closeAllSquadWaiters = () => {
    stopAllRemoteBridges();
    clearAiFollowupTimers();
    for (const tm of monitorLoginWaveTimers) clearTimeout(tm);
    monitorLoginWaveTimers.clear();
    try { clearInterval(localIpRefreshTimer); } catch (_) {}
    if (activeAiAbortCtrl) { try { activeAiAbortCtrl.abort(); } catch (_) {} activeAiAbortCtrl = null; }
    if (monitorPushTimer) { clearTimeout(monitorPushTimer); monitorPushTimer = null; }
    if (followCharSyncTimer) { clearInterval(followCharSyncTimer); followCharSyncTimer = null; }
    clearInterval(monitorKeepaliveTimer);
    for (const mc of [...monitorWsClients]) {
      clearSnapshotWait(mc);
      monitorWsClients.delete(mc);
      try { mc.socket.destroy(); } catch (_) {}
    }
    for (const [mTid, mwc] of [...monitorTabWsClients]) {
      monitorTabWsClients.delete(mTid);
      for (const tm of mwc.delayTimers) clearTimeout(tm);
      mwc.delayTimers.clear();
      try { mwc.socket.destroy(); } catch (_) {}
    }
    for (const d of [...squadDelayWaiters]) {
      squadDelayWaiters.delete(d);
      if (d.timer) clearTimeout(d.timer);
      try { if (!d.res.writableEnded) sendJson(d.res, 200, { ok: true, ms: 0 }); } catch (_) {}
    }
    for (const c of squadChannels.values()) {
      for (const tm of c.peerGraceTimers.values()) clearTimeout(tm);
      c.peerGraceTimers.clear();
      for (const wc of [...c.wsClients]) {
        c.wsClients.delete(wc);
        for (const tm of wc.delayTimers) clearTimeout(tm);
        wc.delayTimers.clear();
        try { wc.socket.destroy(); } catch (_) {}
      }
      for (const w of [...c.waiters]) {
        c.waiters.delete(w);
        if (w.timer) clearTimeout(w.timer);
        try {
          if (!w.res.writableEnded) sendJson(w.res, 200, { ok: true, ch: c.ch, seq: w.sinceSeq, events: [] });
        } catch (_) {}
      }
    }
  };
  let profilesState = loadProfilesFromDisk(paths.profilesFile, paths.backupDir);
  let secretsState = loadSecretsFromDisk(keys.encKey, paths.secretsFile, paths.backupDir);
  let profilesDiskCorrupt = !!profilesState._corruptOnDisk;
  let secretsDiskCorrupt = !!secretsState._corruptOnDisk;
  let globalRev = Math.max(Number(profilesState.rev) || 0, Number(secretsState.rev) || 0);

  let onProfilesPersisted = null;
  const persistAll = (pChanged, sChanged, opts = null) => {
    if (!pChanged && !sChanged) return;
    let wroteP = false, wroteS = false;
    if (pChanged) {
      const nonDefCnt = Object.keys(profilesState.profiles || {}).filter(k => k !== DEFAULT_PROFILE_NAME).length;
      if (profilesDiskCorrupt && nonDefCnt === 0) {
        console.error('[EdisonSync] Refusing to overwrite quarantined corrupt profiles.json with empty state.');
      } else {
        globalRev++;
        profilesState.rev = globalRev;
        profilesDiskCorrupt = false;
        rotateBackups(paths.profilesFile, 'profiles', paths.backupDir);
        atomicWriteFile(paths.profilesFile, JSON.stringify(profilesState, null, 2));
        wroteP = true;
      }
    }
    if (sChanged) {
      const hasSec = Object.keys(secretsState.profileSecrets || {}).length > 0 || Object.keys(secretsState.accountSecrets || {}).length > 0 || !!(secretsState.fallbackSecret && secretsState.fallbackSecret.p);
      if (secretsDiskCorrupt && !hasSec) {
        console.error('[EdisonSync] Refusing to overwrite quarantined corrupt secrets.enc.json with empty state.');
      } else {
        if (!wroteP) globalRev++;
        secretsState.rev = globalRev;
        secretsDiskCorrupt = false;
        rotateBackups(paths.secretsFile, 'secrets', paths.backupDir);
        const env = encryptJson(secretsState, keys.encKey);
        atomicWriteFile(paths.secretsFile, JSON.stringify({ ...env, rev: globalRev, updatedAt: secretsState.updatedAt }, null, 2));
        wroteS = true;
      }
    }
    if ((wroteP || wroteS) && typeof onProfilesPersisted === 'function') {
      try { onProfilesPersisted(opts && opts.fromPeer ? String(opts.fromPeer) : ''); } catch (_) {}
    }
  };

  // =========================================================================
  // Host-to-Host Profile Sync (hub pulls/pushes profiles.json over SSH tunnel)
  // =========================================================================
  // A new SSH child may reuse the same port. Retire requests and queued work
  // for the old child, then recheck current revisions once the new bind succeeds.
  function pausePeerSync(ns) {
    const ps = ns.peerSync;
    if (!ps) return;
    if (ps.kickTimer) clearTimeout(ps.kickTimer);
    ps.kickTimer = null;
    if (ps.active) {
      const previous = ps.active;
      ps.active = null;
      ps.pendingKick = true;
      previous.abort();
    }
  }

  const peerSyncFetchJson = async (signal, url, opts = {}) => {
    const method = opts.method || 'GET';
    const maxAttempts = method === 'GET' ? 2 : 1;
    for (let attempt = 0; attempt < maxAttempts; attempt++) {
      signal.throwIfAborted();
      try {
        const r = await fetch(url, {
          method,
          headers: opts.headers || {},
          body: opts.body,
          signal: AbortSignal.any([signal, AbortSignal.timeout(opts.timeoutMs || 12000)])
        });
        const txt = await r.text();
        signal.throwIfAborted();
        let j = null;
        try { j = JSON.parse(txt); } catch (_) {}
        if (!r.ok || !j || j.ok === false) throw new Error((j && j.error) || ('HTTP_' + r.status));
        return j;
      } catch (err) {
        if (!signal.aborted && attempt === 0 && maxAttempts > 1 && isTransientNetError(err)) {
          await new Promise(r => setTimeout(r, 300));
          continue;
        }
        throw err;
      }
    }
  };

  const parseEdisonSemver = (verStr) => {
    const m = /^(\d+)\.(\d+)\.(\d+)/.exec(String(verStr || '').trim());
    if (!m) return null;
    return [Number(m[1]) || 0, Number(m[2]) || 0, Number(m[3]) || 0];
  };
  const compareEdisonSemver = (a, b) => {
    const pa = parseEdisonSemver(a), pb = parseEdisonSemver(b);
    if (!pa || !pb) return 0;
    for (let i = 0; i < 3; i++) {
      if (pa[i] !== pb[i]) return pa[i] > pb[i] ? 1 : -1;
    }
    return 0;
  };

  const runPeerProfileSync = async (ns, reason = 'poll') => {
    const ps = ns.peerSync;
    if (!ps || remoteBridgeStopped) return;
    if (ns.cfg.ssh && ns.cfg.ssh.enabled !== false && (!ns.sshProc || !ns.sshReady)) {
      ps.pendingKick = true;
      ps.lastOk = null;
      return;
    }
    if (reason === 'poll' && !ns.connected && !ns.sshProc) return;
    if (ps.active) {
      if (reason === 'kick') ps.pendingKick = true;
      return;
    }
    if (ps.kickTimer) {
      if (reason !== 'kick') return;
      clearTimeout(ps.kickTimer);
      ps.kickTimer = null;
    }
    const controller = new AbortController();
    ps.active = controller;
    const { signal } = controller;
    ps.pendingKick = false;
    const hdr = { 'X-Edison-Token': ns.cfg.token || keys.token };
    try {
      // Auto-push latest userscript (+ loader shell) over SSH tunnel if remote node is on an older script version or newer sha
      const localSnap = readScriptSnapshot(latestScriptFile, latestCache);
      const localLoaderSnap = readScriptSnapshot(loaderScriptFile, loaderCache);
      const pushKey = localSnap ? (localSnap.version + ':' + localSnap.sha1 + ':' + (localLoaderSnap?.sha1 || '')) : '';
      if (localSnap && localSnap.version && ns.connected && ns.serverVersion && compareEdisonSemver(localSnap.version, ns.serverVersion) >= 0 && ps.lastScriptPushVer !== pushKey) {
        const shouldPush = compareEdisonSemver(localSnap.version, ns.serverVersion) > 0 || (compareEdisonSemver(localSnap.version, ns.serverVersion) === 0 && ps.lastScriptPushVer !== pushKey);
        if (shouldPush) {
        try {
          const spRes = await peerSyncFetchJson(signal, ns.cfg.url + '/api/peer/script-sync', {
            method: 'POST',
            headers: { ...hdr, 'Content-Type': 'application/json' },
            body: JSON.stringify({
              version: localSnap.version,
              sha1: localSnap.sha1,
              content: localSnap.buf.toString('utf8'),
              ...(localLoaderSnap ? {
                loaderVersion: localLoaderSnap.version,
                loaderSha1: localLoaderSnap.sha1,
                loaderContent: localLoaderSnap.buf.toString('utf8')
              } : {})
            }),
            timeoutMs: 25000
          });
          if (spRes && spRes.ok) {
            ps.lastScriptPushVer = pushKey;
            ns.serverVersion = String(spRes.version || localSnap.version);
            if (spRes.updated || spRes.loaderUpdated) {
              console.log('[EdisonPeerSync] ' + ns.cfg.id + ' 已透過 SSH 通道自動升級遠端腳本 -> v' + ns.serverVersion + (spRes.loaderUpdated ? ('（含載入殼 v' + (spRes.loaderVersion || localLoaderSnap?.version || '') + '）') : ''));
            }
            scheduleMonitorBroadcast(true);
          }
        } catch (spErr) {
          if (signal.aborted) return;
          if (String(spErr?.message || '').includes('HTTP_404')) ps.lastScriptPushVer = pushKey;
        }
        }
      }
      const revRes = await peerSyncFetchJson(signal, ns.cfg.url + '/api/rev', { headers: hdr, timeoutMs: 6000 });
      const rRev = Number(revRes.rev) || 0;
      if (reason === 'poll' && rRev === ps.lastRemoteRev && globalRev === ps.lastLocalRev) {
        ps.lastOk = true;
        ps.lastError = '';
        ps.failStreak = 0;
        return;
      }
      const full = await peerSyncFetchJson(signal, ns.cfg.url + '/api/sync', { headers: hdr, timeoutMs: 20000 });
      const remoteP = full.profilesData;
      if (!remoteP || typeof remoteP !== 'object' || !remoteP.profiles || typeof remoteP.profiles !== 'object') {
        throw new Error('BAD_REMOTE_PROFILES');
      }
      const now = Date.now();
      const pulled = mergeProfilesState(profilesState, remoteP, now);
      const remoteS = (ps.secrets && full.secretsData && typeof full.secretsData === 'object') ? full.secretsData : null;
      const pulledS = remoteS ? mergeSecretsState(secretsState, remoteS, now) : { state: secretsState, changed: false };
      if (pulled.changed) {
        profilesState = pulled.state;
        ps.pullCount++;
      }
      if (pulledS.changed) {
        secretsState = pulledS.state;
        ps.secretPulls++;
      }
      if (pulled.changed || pulledS.changed) persistAll(pulled.changed, pulledS.changed, { fromPeer: ns.cfg.id });
      let afterRev = Number(full.rev) || rRev;
      const snapLocalRev = globalRev;
      const needPush = mergeProfilesState(remoteP, profilesState, now).changed;
      const needPushS = !!(remoteS && mergeSecretsState(remoteS, secretsState, now).changed);
      if (needPush || needPushS) {
        const pushed = await peerSyncFetchJson(signal, ns.cfg.url + '/api/sync', {
          method: 'POST',
          headers: { ...hdr, 'Content-Type': 'application/json' },
          body: JSON.stringify(needPushS ? { profilesData: profilesState, secretsData: secretsState, syncSecrets: true } : { profilesData: profilesState, syncSecrets: false }),
          timeoutMs: 20000
        });
        afterRev = Number(pushed.rev) || afterRev;
        if (needPush) ps.pushCount++;
        if (needPushS) ps.secretPushes++;
        // Fold back any concurrent newer remote changes returned in the POST response
        const nowPost = Date.now();
        const postP = (pushed.profilesData && typeof pushed.profilesData === 'object') ? mergeProfilesState(profilesState, pushed.profilesData, nowPost) : { state: profilesState, changed: false };
        const postS = (ps.secrets && pushed.secretsData && typeof pushed.secretsData === 'object') ? mergeSecretsState(secretsState, pushed.secretsData, nowPost) : { state: secretsState, changed: false };
        if (postP.changed) profilesState = postP.state;
        if (postS.changed) secretsState = postS.state;
        if (postP.changed || postS.changed) persistAll(postP.changed, postS.changed, { fromPeer: ns.cfg.id });
      }
      ps.lastRemoteRev = afterRev;
      ps.lastLocalRev = snapLocalRev;
      ps.lastSyncAt = now;
      ps.lastOk = true;
      ps.lastError = '';
      ps.failStreak = 0;
      if (pulled.changed || needPush || pulledS.changed || needPushS) {
        const parts = [];
        if (pulled.changed) parts.push('拉取遠端設定檔');
        if (needPush) parts.push('推送本機設定檔');
        if (pulledS.changed) parts.push('拉取遠端密碼');
        if (needPushS) parts.push('推送本機密碼');
        console.log('[EdisonPeerSync] ' + ns.cfg.id + ' 設定檔雙向同步完成（' + parts.join('＋') + '）· 本機 rev #' + globalRev + ' / 遠端 rev #' + afterRev);
      }
    } catch (err) {
      if (signal.aborted) return;
      ps.lastOk = false;
      ps.failStreak = Math.min(20, ps.failStreak + 1);
      const msg = String(err?.message || err).slice(0, 120);
      if (msg !== ps.lastError && ps.failStreak <= 3) console.warn('[EdisonPeerSync] ' + ns.cfg.id + ' 同步失敗：' + msg);
      ps.lastError = msg;
    } finally {
      if (ps.active === controller) {
        ps.lastCheckAt = Date.now();
        ps.active = null;
        if (ps.pendingKick && !remoteBridgeStopped) {
          const timer = setTimeout(() => {
            if (ps.kickTimer !== timer) return;
            ps.kickTimer = null;
            runPeerProfileSync(ns, 'kick');
          }, 400);
          ps.kickTimer = timer;
        }
      }
    }
  };

  const peerSyncNodes = () => [...remoteNodeStates.values()].filter(ns => ns.peerSync);
  let peerSyncKickFrom = null;
  onProfilesPersisted = (fromPeer) => {
    if (remoteBridgeStopped || !peerSyncNodes().length) return;
    const fp = fromPeer || '';
    if (peerSyncKickTimer) {
      clearTimeout(peerSyncKickTimer);
      if (peerSyncKickFrom !== fp) peerSyncKickFrom = '';
    } else {
      peerSyncKickFrom = fp;
    }
    peerSyncKickTimer = setTimeout(() => {
      const skipPeer = peerSyncKickFrom;
      peerSyncKickTimer = null;
      peerSyncKickFrom = null;
      for (const ns of peerSyncNodes()) {
        if (skipPeer && ns.cfg.id === skipPeer) continue;
        runPeerProfileSync(ns, 'kick');
      }
    }, 1500);
  };
  const startPeerSync = () => {
    if (!peerSyncNodes().length) return;
    peerSyncStartupTimer = setTimeout(() => { peerSyncStartupTimer = null; for (const ns of peerSyncNodes()) runPeerProfileSync(ns, 'startup'); }, 4000);
    if (typeof peerSyncStartupTimer.unref === 'function') peerSyncStartupTimer.unref();
    peerSyncInterval = setInterval(() => {
      for (const ns of peerSyncNodes()) {
        const ps = ns.peerSync;
        const backoffMs = ps.failStreak > 0 ? Math.min(120000, ps.failStreak * 15000) : 0;
        if (backoffMs && (Date.now() - ps.lastCheckAt) < backoffMs) continue;
        runPeerProfileSync(ns, 'poll');
      }
    }, 12000);
    if (typeof peerSyncInterval.unref === 'function') peerSyncInterval.unref();
  };

  const liveFpTabs = new Map();
  const LIVE_FP_TTL_MS = 35000;
  function parseFpQueryFromUrl(rawUrl) {
    if (!rawUrl || rawUrl.indexOf('fpt=') < 0) return null;
    try {
      const sp = new URL(rawUrl, 'http://127.0.0.1').searchParams;
      const tabId = String(sp.get('fpt') || '').trim().toLowerCase();
      if (!/^[0-9a-f]{16}$/.test(tabId)) return null;
      return {
        tabId,
        mode: sp.get('fpm') === 'tab' ? 'tab' : 'chrome',
        browserTag: String(sp.get('fpb') || '').trim().toLowerCase(),
        grp: Number(sp.get('fpg')) || 0,
        fpTag: String(sp.get('fpf') || '').trim().toLowerCase(),
        gpu: String(sp.get('fpv') || '').trim().toLowerCase(),
        hwMode: String(sp.get('fph') || '').trim().toLowerCase(),
        siblings: String(sp.get('fps') || '').split(',').filter(Boolean)
      };
    } catch (_) {
      return null;
    }
  }
  function recordAndAuditClientFp(fpInput, now = Date.now()) {
    for (const [tid, rec] of liveFpTabs) {
      if (!rec || (now - rec.updatedAt) > LIVE_FP_TTL_MS) liveFpTabs.delete(tid);
    }
    let reqTid = '';
    if (fpInput && typeof fpInput === 'object') {
      const tid = String(fpInput.tabId || '').trim().toLowerCase();
      if (/^[0-9a-f]{16}$/.test(tid)) {
        reqTid = tid;
        const mode = fpInput.mode === 'tab' ? 'tab' : 'chrome';
        const browserTag = String(fpInput.browserTag || '').replace(/[^0-9a-f]/gi, '').slice(0, 12).toLowerCase();
        const grp = Math.max(0, Math.min(120, Math.floor(Number(fpInput.grp) || 0)));
        const fpTag = String(fpInput.fpTag || '').replace(/[^0-9a-f]/gi, '').slice(0, 24).toLowerCase();
        const gpu = String(fpInput.gpu || '').replace(/[^0-9a-z_-]/gi, '').slice(0, 24).toLowerCase();
        const hwMode = ['virtual', 'omit', 'minimal'].includes(String(fpInput.hwMode || '').toLowerCase()) ? String(fpInput.hwMode).toLowerCase() : 'virtual';
        const rawSibs = Array.isArray(fpInput.siblings) ? fpInput.siblings : String(fpInput.siblings || '').split(',');
        const siblings = new Set([tid]);
        for (const s of rawSibs) {
          const cleanS = String(s || '').trim().toLowerCase();
          if (/^[0-9a-f]{16}$/.test(cleanS)) siblings.add(cleanS);
          if (siblings.size >= 36) break;
        }
        const prev = liveFpTabs.get(tid);
        if (!prev && liveFpTabs.size >= 120) {
          let oldestK = '', oldestT = Infinity;
          for (const [k, r] of liveFpTabs) {
            if (r.updatedAt < oldestT) { oldestT = r.updatedAt; oldestK = k; }
          }
          if (oldestK) liveFpTabs.delete(oldestK);
        }
        liveFpTabs.set(tid, {
          tabId: tid,
          mode,
          browserTag,
          grp,
          fpTag,
          gpu,
          hwMode,
          siblings,
          firstSeenAt: prev ? prev.firstSeenAt : now,
          updatedAt: now
        });
      }
    }
    if (liveFpTabs.size === 0) return undefined;
    const entries = [...liveFpTabs.values()];
    const visited = new Set();
    const comps = [];
    const tidToComp = new Map();
    for (const start of entries) {
      if (visited.has(start.tabId)) continue;
      const queue = [start];
      visited.add(start.tabId);
      const compTabs = [];
      let minFirst = start.firstSeenAt;
      let minTid = start.tabId;
      while (queue.length) {
        const cur = queue.shift();
        compTabs.push(cur);
        if (cur.firstSeenAt < minFirst) minFirst = cur.firstSeenAt;
        if (cur.tabId < minTid) minTid = cur.tabId;
        for (const cand of entries) {
          if (visited.has(cand.tabId)) continue;
          if (cur.siblings.has(cand.tabId) || cand.siblings.has(cur.tabId)) {
            visited.add(cand.tabId);
            queue.push(cand);
          }
        }
      }
      const comp = { tabs: compTabs, minFirstSeenAt: minFirst, minTabId: minTid };
      comps.push(comp);
      for (const t of compTabs) tidToComp.set(t.tabId, comp);
    }
    const fpCounts = new Map();
    const gpuSet = new Set();
    for (const e of entries) {
      if (e.gpu) gpuSet.add(e.gpu);
      if (!e.fpTag) continue;
      fpCounts.set(e.fpTag, (fpCounts.get(e.fpTag) || 0) + 1);
    }
    let maxTabsOnSameFp = 0;
    let over3FpCount = 0;
    for (const cnt of fpCounts.values()) {
      if (cnt > maxTabsOnSameFp) maxTabsOnSameFp = cnt;
      if (cnt > 3) over3FpCount++;
    }
    let healBrowserTag = '';
    let collisionType = '';
    const reqEntry = reqTid ? liveFpTabs.get(reqTid) : null;
    if (reqEntry && reqEntry.mode === 'chrome' && reqEntry.browserTag) {
      const myComp = tidToComp.get(reqTid);
      if (myComp) {
        for (const otherComp of comps) {
          if (otherComp === myComp) continue;
          const collidingOther = otherComp.tabs.find((t) =>
            (t.mode === 'chrome' && t.browserTag && t.browserTag === reqEntry.browserTag)
            || (reqEntry.fpTag && t.fpTag && t.fpTag === reqEntry.fpTag)
          );
          if (!collidingOther) continue;
          const bothSettled = reqEntry.updatedAt >= (otherComp.minFirstSeenAt + 2500) &&
            collidingOther.updatedAt >= (myComp.minFirstSeenAt + 2500);
          if (!bothSettled) continue;
          const myIsNewer = (myComp.minFirstSeenAt > otherComp.minFirstSeenAt) ||
            (myComp.minFirstSeenAt === otherComp.minFirstSeenAt && myComp.minTabId > otherComp.minTabId);
          if (myIsNewer) {
            healBrowserTag = reqEntry.browserTag;
            collisionType = (collidingOther.browserTag === reqEntry.browserTag) ? 'clone-browser' : 'dup-fp';
            break;
          }
        }
      }
    }
    const out = {
      browserCount: comps.length,
      totalTabs: entries.length,
      uniqueFpCount: Math.max(1, fpCounts.size),
      uniqueGpuCount: Math.max(gpuSet.size, 0),
      maxTabsOnSameFp: Math.max(1, maxTabsOnSameFp),
      over3FpCount
    };
    if (healBrowserTag) out.healBrowserTag = healBrowserTag;
    if (collisionType) out.collisionType = collisionType;
    return out;
  }

  const isLoopbackRemote = (req) => {
    const ra = String(req?.socket?.remoteAddress || '').trim().toLowerCase();
    return ra === '127.0.0.1' || ra === '::1' || ra === '::ffff:127.0.0.1';
  };
  const isLoopbackHostHeader = (hostHdr) => {
    const h = String(hostHdr || '').trim().toLowerCase();
    return /^(127\.0\.0\.1|localhost|\[::1\])(:\d+)?$/.test(h);
  };
  const isAllowedHostHeader = (hostHdr) => {
    const h = String(hostHdr || '').trim().toLowerCase();
    if (!h) return false;
    return /^(127\.0\.0\.1|localhost|\[::1\])(:\d+)?$/.test(h)
      || /^[a-z0-9-]+(?:\.[a-z0-9-]+)*\.ts\.net(:\d+)?$/.test(h)
      || /^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.\d{1,3}\.\d{1,3}(:\d+)?$/.test(h)
      || /^\[fd7a:115c:a1e0:[0-9a-f:]+\](:\d+)?$/.test(h);
  };
  const isAllowedMonitorOrigin = (originHdr) => {
    const o = String(originHdr || '').trim();
    if (!o) return true;
    return /^(?:chrome|moz|edge)-extension:\/\//i.test(o)
      || /^https?:\/\/(127\.0\.0\.1|localhost|\[::1\])(:\d+)?$/i.test(o)
      || /^https?:\/\/[a-z0-9-]+(?:\.[a-z0-9-]+)*\.ts\.net(:\d+)?$/i.test(o)
      || /^https?:\/\/100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.\d{1,3}\.\d{1,3}(:\d+)?$/i.test(o)
      || /^https?:\/\/\[fd7a:115c:a1e0:[0-9a-f:]+\](:\d+)?$/i.test(o);
  };
  const isAllowedGameClientOrigin = (originHdr) => {
    const o = String(originHdr || '').trim();
    return isAllowedMonitorOrigin(o) || /^https:\/\/([a-z0-9-]+\.)?webl1\.com$/i.test(o);
  };

  const executeAiPlanOnTargets = async (plan, targetChars, allChars, execOpts = {}) => {
    const skipPk = execOpts.skipPk !== false;
    const staggerMs = Math.max(0, Math.min(8000, Math.round(Number(execOpts.staggerMs ?? monitorAiConfig.staggerMs) || 1100)));
    const visSet = monitorAccountFilter.enabled ? new Set((monitorAccountFilter.keys || []).map(x => String(x || '').trim()).filter(Boolean)) : null;
    const visible = visSet ? allChars.filter(c => visSet.has(String(c?.charKey || c?.tabId || '').trim())) : allChars;
    const isLeaderCoordReady = (c) => !!(c && c.online && c.inWorld && !c.stale && c.mapId != null && Number.isInteger(Number(c.mapId)) && Number(c.mapId) >= 0);
    const wantLeaderKey = String(execOpts.leaderCharKey || monitorAutoParty.leaderCharKey || 'auto').trim();
    const explicitLeader = (wantLeaderKey && wantLeaderKey !== 'auto')
      ? (visible.find(c => c && (c.charKey === wantLeaderKey || c.tabId === wantLeaderKey)) || allChars.find(c => c && (c.charKey === wantLeaderKey || c.tabId === wantLeaderKey)) || null)
      : null;
    const readySquadLeaders = visible.filter(c => isLeaderCoordReady(c) && c.squadRole === 'leader');
    const readyPartyLeaders = visible.filter(c => isLeaderCoordReady(c) && c.partyIsLeader);
    const readyVisible = visible.filter(isLeaderCoordReady);

    const resolveLeaderForChar = (c) => {
      const srv = String(c.server || 's2');
      if (explicitLeader && isLeaderCoordReady(explicitLeader) && String(explicitLeader.server || 's2') === srv) {
        if (c.tabId === explicitLeader.tabId || (c.charKey && c.charKey === explicitLeader.charKey)) return null;
        return explicitLeader;
      }
      if (c.squadRole === 'leader') return null;
      const ch = (c.squadRole && c.squadRole !== 'off') ? Math.max(0, Number(c.squadChannel) || 0) : 0;
      let hit = ch > 0 ? readySquadLeaders.find(l => String(l.server || 's2') === srv && Number(l.squadChannel) === ch && l.tabId !== c.tabId) : null;
      if (!hit && c.inParty) {
        const pLid = Number(c.partyLeaderId) || 0;
        const pLname = stripRemoteCharTag(c.partyLeaderName || '');
        if (pLid > 0 || pLname) hit = readyVisible.find(l => String(l.server || 's2') === srv && l.tabId !== c.tabId && ((pLid > 0 && Number(l.charId) === pLid) || (pLname && stripRemoteCharTag(l.charName) === pLname))) || null;
      }
      if (!hit) hit = readySquadLeaders.find(l => String(l.server || 's2') === srv && l.tabId !== c.tabId) || null;
      if (!hit && !c.partyIsLeader) hit = readyPartyLeaders.find(l => String(l.server || 's2') === srv && l.tabId !== c.tabId) || null;
      return hit;
    };

    const classMatch = (c, onlyClass) => {
      if (!Array.isArray(onlyClass) || !onlyClass.length) return true;
      const myCls = String(c.className || '').replace(/黑暗妖精/g, '黑妖').trim();
      if (!myCls) return false;
      return onlyClass.some(w => {
        const ww = String(w || '').replace(/黑暗妖精/g, '黑妖').trim();
        return ww && (myCls === ww || myCls.includes(ww) || ww.includes(myCls));
      });
    };
    const nameMatch = (c, onlyNames) => {
      if (!Array.isArray(onlyNames) || !onlyNames.length) return true;
      const myNm = stripRemoteCharTag(c.charName || '').toLowerCase();
      return onlyNames.some(w => myNm && myNm.includes(String(w || '').trim().toLowerCase()));
    };
    const hostMatch = (c, onlyHost) => {
      if (!Array.isArray(onlyHost) || !onlyHost.length) return true;
      const tid = String(c.tabId || '');
      const rm = /^remote:([^:]+):/.exec(tid);
      const nodeId = rm ? rm[1] : 'local';
      const ns = rm ? remoteNodeStates.get(rm[1]) : null;
      const hostLbl = String(c.hostLabel || ns?.cfg?.label || (rm ? rm[1] : '本機')).toLowerCase();
      return onlyHost.some(w => {
        const ww = String(w || '').trim().toLowerCase();
        if (!ww) return false;
        if (ww === '本機' || ww === '本地' || ww === 'local') return nodeId === 'local';
        return hostLbl === ww || nodeId.toLowerCase() === ww || String(ns?.cfg?.shortLabel || '').toLowerCase() === ww;
      });
    };
    const conditionMatch = (c, onlyIf) => {
      if (!Array.isArray(onlyIf) || !onlyIf.length) return true;
      const b = c.aiBrief && typeof c.aiBrief === 'object' ? c.aiBrief : null;
      return onlyIf.some(rawTok => {
        const tok = String(rawTok || '').trim();
        if (!tok) return false;
        if (tok === 'dead') return !!c.dead;
        if (tok === 'alive') return !c.dead;
        if (tok === 'idle') return !c.dead && !c.pkEnabled && (!c.autoMode || c.autoMode === 'off') && !c.aiExecStage && !c.tripStage;
        if (tok === 'inTown') return Number(c.mapId) === 4;
        if (tok === 'notInTown') return Number(c.mapId) !== 4;
        if (tok === 'hasBooks') return !!(b && Array.isArray(b.books) && b.books.length > 0);
        const m = /^([a-zA-Z]+):(\d+)$/.exec(tok);
        if (!m) return true;
        const k = m[1], v = Number(m[2]);
        if (k === 'lowPot') return !b || Number(b.pot || 0) < v;
        if (k === 'lowTp') return !b || Number(b.tp || 0) < v;
        if (k === 'lowArrow') return !b || Number(b.arrow || 0) < v;
        if (k === 'lowGem') return !b || Number(b.gem || 0) < v;
        if (k === 'heavy') return Number.isFinite(Number(c.weightPct)) && Number(c.weightPct) >= v;
        if (k === 'bagFull') return Number.isFinite(Number(c.bagPct)) && Number(c.bagPct) >= v;
        if (k === 'lowGold') return Number.isFinite(Number(c.gold)) && Number(c.gold) < v;
        return true;
      });
    };
    const stepAppliesToChar = (c, st) => {
      if (!st) return false;
      if (!hostMatch(c, st.onlyHost)) return false;
      if (!classMatch(c, st.onlyClass)) return false;
      if (!nameMatch(c, st.onlyNames)) return false;
      if (!conditionMatch(c, st.onlyIf)) return false;
      if (st.excludeLeader && (c.squadRole === 'leader' || (explicitLeader && c.tabId === explicitLeader.tabId))) return false;
      return true;
    };

    // Cross-step destination coordination: if a leader or named target char has a planned group-hunt step
    // in this same plan, others executing group-hunt-to-leader or move-to-char converge on their PLANNED destination!
    const plannedLeaderDest = new Map();
    const plannedCharDest = new Map();
    for (const c of targetChars) {
      if (!c || !c.online || !c.inWorld || c.stale) continue;
      const isLdr = c.squadRole === 'leader' || c.partyIsLeader || (explicitLeader && c.tabId === explicitLeader.tabId);
      for (const st of (plan.steps || [])) {
        if (st && st.op === 'group-hunt' && stepAppliesToChar(c, st) && (st.mapId != null || Number(st.toiFloor) > 0)) {
          const lm = st.mapId != null ? Math.round(Number(st.mapId)) : (100 + Math.round(Number(st.toiFloor)));
          const destObj = {
            mapId: lm,
            x: (st.x != null && Number(st.x) > 0) ? Math.round(Number(st.x)) : null,
            y: (st.y != null && Number(st.y) > 0) ? Math.round(Number(st.y)) : null,
            toiFloor: Number(st.toiFloor) > 0 ? Math.round(Number(st.toiFloor)) : ((lm >= 101 && lm <= 200) ? (lm - 100) : 0),
            teleportId: Number(st.teleportId) > 0 ? Math.round(Number(st.teleportId)) : 0,
            spotName: String(st.spotName || '')
          };
          plannedCharDest.set(c.tabId, destObj);
          if (isLdr) plannedLeaderDest.set(c.tabId, destObj);
        }
      }
    }

    const planSteps = Array.isArray(plan.steps) ? plan.steps : [];
    const autoPartyIdx = planSteps.findIndex(s => s && s.op === 'auto-party');
    let triggeredAutoParty = false;
    const followStopIdx = planSteps.findIndex(s => s && s.op === 'follow-char-stop');
    const followStartIdx = planSteps.findIndex(s => s && s.op === 'follow-char');
    let triggeredFollowChar = false;
    let followCharDispatchedCount = 0;
    const loginRecoverSteps = planSteps.filter(s => s && s.op === 'login-recover');
    let triggeredLoginRecover = false;
    let loginRecoverCount = 0;
    let loginRecoverDetail = '';
    if (loginRecoverSteps.length > 0) {
      const lStep = loginRecoverSteps[0];
      const lMode = String(lStep.mode || 'launch-all');
      const lHostTag = String(lStep.hostTag || (Array.isArray(lStep.onlyHost) && lStep.onlyHost.length === 1 ? lStep.onlyHost[0] : '')).trim();
      try {
        if (Array.isArray(lStep.onlyHost) && (lStep.onlyHost.length > 1 || (lStep.onlyHost.length && !lHostTag))) {
          throw new Error('補登請一次指定一台主機');
        }
        if (lMode === 'retry-stuck' || lMode === 'open-tabs') {
          const liveCharsNow = buildMonitorSnapshot(Date.now()).characters || [];
          const viewNow = buildMonitorAccountsView(liveCharsNow, Date.now());
          const matchRows = viewNow.accounts.filter(row => {
            if (!row || !row.enabled || !row.matchedTabId) return false;
            if (lHostTag && row.hostLabel !== lHostTag && row.hostTag !== lHostTag) return false;
            return !!recoveryTarget(liveCharsNow.find(c => c.tabId === row.matchedTabId), row);
          });
          const tasks = [];
          const laneSlots = new Map();
          const lgProf = resolveHumanProfileCfg(null);
          const lgBase = Math.max(850, Number(monitorAccountsStore?.config?.staggerMs) || 1800);
          const lgNow = Date.now();
          for (const row of matchRows) {
            const acctObj = monitorAccountsStore.items.find(x => x.id === row.id);
            const tab = liveCharsNow.find(c => c.tabId === row.matchedTabId);
            const target = recoveryTarget(tab, acctObj);
            if (!target) continue;
            const sec = resolveServerSecretForAccount(acctObj);
            if (!sec.password && !tab.loginHasPassword && tab.loginStage !== 'char-select') continue;
            const laneKey = row.exitIp || row.hostLabel || '本機';
            const lIdx = laneSlots.get(laneKey) || 0;
            laneSlots.set(laneKey, lIdx + 1);
            const persona = getMonitorTabPersona(row.matchedTabId, lgNow, row.account);
            const dMs = sampleHumanLoginLaneDelay(lIdx, lgBase, persona, lgProf);
            const pl = lMode === 'retry-stuck'
              ? { sub: 'retry-now', account: acctObj.account, ...(sec.password ? { password: sec.password } : {}), charName: acctObj.charName, slot: acctObj.slot, triggerNow: true }
              : { sub: 'apply-login', account: acctObj.account, ...(sec.password ? { password: sec.password } : {}), charName: acctObj.charName, slot: acctObj.slot, autoMatchChar: acctObj.autoMatchChar, stopOnKick: acctObj.stopOnKick, watchdogOn: acctObj.watchdogOn, postLoginAuto: acctObj.postLoginAuto, remember: acctObj.rememberOnClient, loginAutoOn: true, triggerNow: true, forceSwitch: false };
            tasks.push(dispatchMonitorControl({ action: 'login-control', targets: [row.matchedTabId], payload: { ...pl, ...target }, skipPk: true, humanStagger: false, staggerMs: 0, _staggerSlots: [Math.min(25000, dMs)] }).catch(() => null));
          }
          if (tasks.length > 1 && sanitizeMonitorHumanPolicy(monitorHumanProfileState.policy).humanizeAutoLoops && lgProf.id !== 'off') {
            monitorHumanAudit.autoLoopHumanized++;
          }
          const resArr = await Promise.all(tasks);
          loginRecoverCount = resArr.filter(r => r?.ok && (Number(r.dispatchedCount) || 0) > 0).length;
          triggeredLoginRecover = true;
          loginRecoverDetail = loginRecoverCount > 0 ? (`⚡ 已對 ${loginRecoverCount} 個分頁派發${lMode === 'retry-stuck' ? '異常重試登入' : '極速秒登'}`) : '✅ 目前無需補登的已開分頁';
        } else if (typeof orchestrateMonitorLoginLaunch === 'function') {
          const lr = await orchestrateMonitorLoginLaunch({
            allOffline: true,
            autoRecovery: true,
            turbo: lStep.turbo !== false,
            force: false,
            alsoDispatchOpen: true,
            ...(lHostTag ? { hostTag: lHostTag } : {})
          });
          triggeredLoginRecover = true;
          loginRecoverCount = (Number(lr?.launchedTotal) || 0) + (Number(lr?.dispatchedOpenCount) || 0);
          loginRecoverDetail = String(lr?.msg || '🔐 已執行多主機補登');
        }
      } catch (e) {
        triggeredLoginRecover = true;
        loginRecoverDetail = '⚠ 補登執行異常：' + String(e?.message || e);
      }
    }
    if (followStopIdx >= 0 && followStopIdx === 0) {
      try {
        const sr = await stopMonitorFollowChar({ targets: targetChars.map(c => c.tabId) });
        triggeredFollowChar = true;
        followCharDispatchedCount = Math.max(followCharDispatchedCount, Number(sr?.stoppedCount) || 0);
      } catch (_) {}
    }
    const schedulePostStepsBarrier = (runIdRef, memberTabs, onReadyFn, maxWaitMs = 360000) => {
      const startGen = aiCancelGen;
      const startAt = Date.now();
      let firedForSettled = false;
      const poll = () => {
        if (aiCancelGen !== startGen) return;
        const elapsed = Date.now() - startAt;
        const liveRun = runIdRef ? aiRuns.find(r => r && r.runId === runIdRef) : null;
        if (liveRun && liveRun.charStates) {
          const tracked = memberTabs.map(tid => liveRun.charStates[tid]).filter(Boolean);
          const pending = tracked.filter(cs => cs.status === 'dispatched' || cs.status === 'running');
          const doneOk = tracked.filter(cs => cs.status === 'ok' || cs.status === 'partial');
          if (tracked.length > 0 && pending.length === 0) {
            Promise.resolve().then(() => onReadyFn(doneOk.length ? doneOk.map(x => x.tabId) : memberTabs)).catch(() => {});
            return;
          }
          if (!firedForSettled && doneOk.length > 0 && elapsed >= 6000) {
            firedForSettled = true;
            Promise.resolve().then(() => onReadyFn(doneOk.map(x => x.tabId))).catch(() => {});
          }
        }
        if (elapsed >= maxWaitMs) {
          Promise.resolve().then(() => onReadyFn(memberTabs)).catch(() => {});
          return;
        }
        const tm = setTimeout(() => {
          aiFollowupTimers.delete(tm);
          poll();
        }, 2200);
        if (typeof tm.unref === 'function') tm.unref();
        aiFollowupTimers.add(tm);
      };
      const initTm = setTimeout(() => {
        aiFollowupTimers.delete(initTm);
        poll();
      }, 3200);
      if (typeof initTm.unref === 'function') initTm.unref();
      aiFollowupTimers.add(initTm);
    };
    const effBarrierRunId = execOpts.runId || ('ai_' + Date.now());
    if (followStartIdx >= 0) {
      const fst = planSteps[followStartIdx];
      const hasPreFollowSteps = followStartIdx > 0 && planSteps.slice(0, followStartIdx).some(s => s && !['auto-party', 'follow-char-stop', 'wait'].includes(s.op));
      const runFollowNow = async (tabsOverride = null) => {
        const useTabs = Array.isArray(tabsOverride) && tabsOverride.length ? tabsOverride : targetChars.map(c => c.tabId);
        const fr = await startMonitorFollowChar({
          targets: useTabs,
          targetCharName: fst.targetName,
          mode: fst.mode || 'strict',
          followDist: fst.followDist || 2,
          crossMap: fst.crossMap !== false,
          skipPk,
          staggerMs
        });
        return fr;
      };
      if (!hasPreFollowSteps) {
        try {
          const fr = await runFollowNow();
          if (fr?.ok) {
            triggeredFollowChar = true;
            followCharDispatchedCount = Math.max(followCharDispatchedCount, Number(fr.dispatchedCount) || 0);
          }
        } catch (_) {}
      } else {
        triggeredFollowChar = true;
        schedulePostStepsBarrier(effBarrierRunId, targetChars.map(c => c.tabId), runFollowNow, 360000);
      }
    }
    if (autoPartyIdx >= 0) {
      triggeredAutoParty = true;
      const hasPrePartySteps = autoPartyIdx > 0 && planSteps.slice(0, autoPartyIdx).some(s => s && ['party-leave', 'revive', 'town-recall', 'shop-buy', 'market-buy', 'learn-magic', 'npc-learn-skill', 'elf-attr', 'shop-sell', 'group-hunt', 'group-hunt-to-leader'].includes(s.op));
      const memberKeys = targetChars.map(c => c.tabId);
      if (!hasPrePartySteps) {
        try { await runAutoPartyCoordinator({ forceNow: true, memberKeys }); } catch (_) {}
      } else {
        // Event-driven phase barrier: wait for characters to finish pre-steps before coordinating party joins
        schedulePostStepsBarrier(effBarrierRunId, memberKeys, (readyTabs) => runAutoPartyCoordinator({ forceNow: true, memberKeys: readyTabs }), 360000);
      }
    }

    const nowExec = Date.now();
    const skipPlanIdxByTab = execOpts.skipPlanIdxByTab instanceof Map ? execOpts.skipPlanIdxByTab : null;
    const priorDoneStepsByTab = execOpts.priorDoneStepsByTab instanceof Map ? execOpts.priorDoneStepsByTab : null;
    const priorSpentGoldByTab = execOpts.priorSpentGoldByTab instanceof Map ? execOpts.priorSpentGoldByTab : null;
    const buckets = new Map();
    const skippedChars = [];
    const charStates = {};
    const compiledByTab = {};
    let dispatchOrderIdx = 0;
    for (const c of targetChars) {
      const cleanNm = stripRemoteCharTag(c?.charName || c?.tabId || '');
      if (!c || !c.online || !c.inWorld || c.stale) {
        const reason = '離線或未進圖';
        skippedChars.push({ tabId: c?.tabId || '', charName: cleanNm, reason });
        if (c?.tabId) charStates[c.tabId] = { tabId: c.tabId, charName: cleanNm, status: 'skipped', detail: reason, unfinishedReason: reason, stepIdx: 0, stepTotal: 0, doneSteps: 0, failedSteps: 0, spentGold: 0, stepResults: [], startedAt: nowExec, finishedAt: nowExec, at: nowExec };
        continue;
      }
      if (skipPk && c.pkEnabled) {
        const reason = 'PK 戰鬥中略過';
        skippedChars.push({ tabId: c.tabId, charName: cleanNm, reason });
        charStates[c.tabId] = { tabId: c.tabId, charName: cleanNm, status: 'skipped', detail: reason, unfinishedReason: reason, stepIdx: 0, stepTotal: 0, doneSteps: 0, failedSteps: 0, spentGold: 0, stepResults: [], startedAt: nowExec, finishedAt: nowExec, at: nowExec };
        continue;
      }
      const skipIdxSet = skipPlanIdxByTab?.get(c.tabId) || null;
      const compiledSteps = [];
      let filteredByOnlyIfCount = 0;
      for (let pIdx = 0; pIdx < planSteps.length; pIdx++) {
        const st = planSteps[pIdx];
        if (!st || st.op === 'auto-party' || st.op === 'follow-char' || st.op === 'follow-char-stop' || st.op === 'login-recover') continue;
        const origPlanIdx = Number.isInteger(Number(st._planIdx)) ? Number(st._planIdx) : pIdx;
        if (skipIdxSet && skipIdxSet.has(origPlanIdx)) continue;
        if (!stepAppliesToChar(c, st)) {
          if (hostMatch(c, st.onlyHost) && classMatch(c, st.onlyClass) && nameMatch(c, st.onlyNames) && Array.isArray(st.onlyIf) && st.onlyIf.length && !conditionMatch(c, st.onlyIf)) {
            filteredByOnlyIfCount++;
          }
          continue;
        }
        if (st.op === 'group-hunt-to-leader') {
          const ldr = resolveLeaderForChar(c);
          if (!ldr) continue;
          const rawLdrName = stripRemoteCharTag(ldr.charName);
          const planned = plannedLeaderDest.get(ldr.tabId);
          const lMap = planned ? planned.mapId : Math.round(Number(ldr.mapId));
          const lx = planned ? planned.x : ((ldr.x != null && Number(ldr.x) > 0) ? Math.round(Number(ldr.x)) : null);
          const ly = planned ? planned.y : ((ldr.y != null && Number(ldr.y) > 0) ? Math.round(Number(ldr.y)) : null);
          const lToi = planned ? planned.toiFloor : ((lMap >= 101 && lMap <= 200) ? (lMap - 100) : 0);
          compiledSteps.push({
            op: 'group-hunt',
            _planIdx: origPlanIdx,
            mapId: lMap,
            x: lx,
            y: ly,
            toiFloor: lToi,
            ...(planned?.teleportId > 0 ? { teleportId: planned.teleportId } : {}),
            spotName: planned?.spotName ? ('👑隊長→' + planned.spotName) : ('👑隊長 ' + rawLdrName),
            autoMode: st.autoMode || 'game',
            arriveRadius: st.arriveRadius || 2,
            followLeaderId: Math.round(Number(ldr.charId) || 0),
            followLeaderName: rawLdrName
          });
        } else if (st.op === 'move-to-char') {
          const qNm = stripRemoteCharTag(st.targetName || '').toLowerCase();
          const anchor = allChars.find(x => isLeaderCoordReady(x) && stripRemoteCharTag(x.charName).toLowerCase() === qNm)
            || allChars.find(x => isLeaderCoordReady(x) && stripRemoteCharTag(x.charName).toLowerCase().includes(qNm))
            || null;
          if (!anchor) continue;
          if (st.excludeTarget !== false && (c.tabId === anchor.tabId || (c.charKey && c.charKey === anchor.charKey))) continue;
          if (String(c.server || 's2') !== String(anchor.server || 's2')) continue;
          const rawAnchorName = stripRemoteCharTag(anchor.charName);
          const planned = plannedCharDest.get(anchor.tabId);
          const lMap = planned ? planned.mapId : Math.round(Number(anchor.mapId));
          const lx = planned ? planned.x : ((anchor.x != null && Number(anchor.x) > 0) ? Math.round(Number(anchor.x)) : null);
          const ly = planned ? planned.y : ((anchor.y != null && Number(anchor.y) > 0) ? Math.round(Number(anchor.y)) : null);
          const lToi = planned ? planned.toiFloor : ((lMap >= 101 && lMap <= 200) ? (lMap - 100) : 0);
          compiledSteps.push({
            op: 'group-hunt',
            _planIdx: origPlanIdx,
            mapId: lMap,
            x: lx,
            y: ly,
            toiFloor: lToi,
            ...(planned?.teleportId > 0 ? { teleportId: planned.teleportId } : {}),
            spotName: planned?.spotName ? ('📍' + rawAnchorName + '→' + planned.spotName) : ('📍' + rawAnchorName + '身邊'),
            autoMode: st.autoMode || 'none',
            arriveRadius: st.arriveRadius || 2,
            followLeaderId: Math.round(Number(anchor.charId) || 0),
            followLeaderName: rawAnchorName
          });
        } else {
          const cleanStep = { ...st, _planIdx: origPlanIdx };
          delete cleanStep.onlyClass;
          delete cleanStep.onlyNames;
          delete cleanStep.onlyHost;
          delete cleanStep.onlyIf;
          delete cleanStep.excludeLeader;
          compiledSteps.push(cleanStep);
        }
      }
      if (!compiledSteps.length) {
        if (filteredByOnlyIfCount > 0) {
          const okMsg = '✅ 條件檢核已達標，無需回城／執行（免打擾）';
          charStates[c.tabId] = { tabId: c.tabId, charName: cleanNm, status: 'ok', detail: okMsg, unfinishedReason: '', stepIdx: 1, stepTotal: 1, doneSteps: 1, failedSteps: 0, spentGold: 0, stepResults: [{ idx: 0, op: 'condition-skip', label: '條件檢核', status: 'skipped', reason: '已達標免執行', at: nowExec }], startedAt: nowExec, finishedAt: nowExec, at: nowExec };
          continue;
        }
        if (triggeredFollowChar || triggeredAutoParty || triggeredLoginRecover) {
          if (triggeredLoginRecover && !triggeredFollowChar && !triggeredAutoParty) continue;
          const okLbl = triggeredFollowChar ? '🧲 已派發全體跟隨控制' : '🤝 已派發自動組隊';
          charStates[c.tabId] = { tabId: c.tabId, charName: cleanNm, status: 'ok', detail: okLbl, unfinishedReason: '', stepIdx: 1, stepTotal: 1, doneSteps: 1, failedSteps: 0, spentGold: 0, stepResults: [{ idx: 0, op: triggeredFollowChar ? 'follow-char' : 'auto-party', label: okLbl, status: 'done', reason: '主控台已協調派發', at: nowExec }], startedAt: nowExec, finishedAt: nowExec, at: nowExec };
          continue;
        }
        const reason = '無符合條件的步驟（職業或角色篩選未命中）';
        skippedChars.push({ tabId: c.tabId, charName: cleanNm, reason });
        charStates[c.tabId] = { tabId: c.tabId, charName: cleanNm, status: 'skipped', detail: reason, unfinishedReason: reason, stepIdx: 0, stepTotal: 0, doneSteps: 0, failedSteps: 0, spentGold: 0, stepResults: [], startedAt: nowExec, finishedAt: nowExec, at: nowExec };
        continue;
      }
      const revIdx = compiledSteps.findIndex(s => s.op === 'revive');
      if (c.dead) {
        if (revIdx < 0) {
          const reason = '角色死亡中（未含復活步驟）';
          skippedChars.push({ tabId: c.tabId, charName: cleanNm, reason });
          charStates[c.tabId] = { tabId: c.tabId, charName: cleanNm, status: 'skipped', detail: reason, unfinishedReason: reason, stepIdx: 0, stepTotal: compiledSteps.length, doneSteps: 0, failedSteps: 0, spentGold: 0, stepResults: normalizeAiStepResults([], compiledSteps).map(sr => ({ ...sr, status: 'aborted', reason })), startedAt: nowExec, finishedAt: nowExec, at: nowExec };
          compiledByTab[c.tabId] = { steps: compiledSteps };
          continue;
        }
        if (revIdx > 0) {
          const rStep = compiledSteps.splice(revIdx, 1)[0];
          compiledSteps.unshift(rStep);
        }
      }
      const labeledSteps = compiledSteps.map(s => ({ ...s, _label: String(s._label || aiEngine.describeStep(s)).slice(0, 56) }));
      const payload = {
        taskId: execOpts.runId || ('ai_' + nowExec),
        title: String(plan.summary || 'AI 指令').slice(0, 64),
        maxUnitPrice: Number(plan.maxUnitPrice) || 0,
        maxTotalSpend: Number(plan.maxTotalSpend) || 0,
        steps: labeledSteps
      };
      compiledByTab[c.tabId] = payload;
      const preservedDone = priorDoneStepsByTab?.get(c.tabId) || [];
      const priorSpent = Math.max(0, Math.round(Number(priorSpentGoldByTab?.get(c.tabId)) || 0));
      const newPendingSteps = normalizeAiStepResults([], labeledSteps);
      const initStepResults = preservedDone.length
        ? mergeAiPreservedSteps({ _preservedSteps: preservedDone }, newPendingSteps)
        : newPendingSteps;
      const initDoneCnt = preservedDone.length;
      const initTotalCnt = Math.max(initStepResults.length, initDoneCnt + labeledSteps.length);
      const expectedStartAt = nowExec + (dispatchOrderIdx++) * staggerMs;
      charStates[c.tabId] = {
        tabId: c.tabId,
        charName: cleanNm,
        status: 'dispatched',
        detail: initDoneCnt > 0
          ? ('已續跑重試（已完成 ' + initDoneCnt + ' 步，剩餘 ' + labeledSteps.length + ' 步，等待角色開始…）')
          : ('已派發（共 ' + labeledSteps.length + ' 步，等待角色開始…）'),
        unfinishedReason: '',
        stepIdx: initDoneCnt,
        stepTotal: initTotalCnt,
        doneSteps: initDoneCnt,
        failedSteps: 0,
        spentGold: priorSpent,
        dispatchedStepsCount: labeledSteps.length,
        ...(initDoneCnt > 0 ? { _preservedSteps: preservedDone } : {}),
        ...(priorSpent > 0 ? { _priorSpentGold: priorSpent } : {}),
        stepResults: initStepResults,
        expectedStartAt,
        startedAt: nowExec,
        finishedAt: 0,
        at: nowExec
      };
      const sig = JSON.stringify(payload);
      let b = buckets.get(sig);
      if (!b) { b = { payload, tabIds: [], charNames: [] }; buckets.set(sig, b); }
      b.tabIds.push(c.tabId);
      b.charNames.push(cleanNm);
    }

    const parseEdisonBuildNum = (verStr) => {
      const m = /\b7\.0\.(\d+)\b/.exec(String(verStr || ''));
      return m ? Number(m[1]) : 0;
    };
    const charByTab = new Map(targetChars.map(c => [c.tabId, c]));
    const getTabLegacyReason = (tid) => {
      const c = charByTab.get(tid);
      const cBuild = parseEdisonBuildNum(c?.ver);
      if (cBuild > 0 && cBuild < 254) return '腳本 ' + c.ver;
      const rm = /^remote:([^:]+):/.exec(String(tid || ''));
      if (rm) {
        const ns = remoteNodeStates.get(rm[1]);
        const nBuild = parseEdisonBuildNum(ns?.serverVersion);
        if (nBuild > 0 && nBuild < 254) return '遠端 ' + (ns?.cfg?.label || rm[1]) + ' ' + ns.serverVersion;
      }
      return '';
    };
    const mapStepToDirectActions = (st) => {
      if (!st || typeof st !== 'object') return null;
      switch (st.op) {
        case 'game-auto': return [{ action: 'game-auto', payload: { on: st.on !== false } }];
        case 'edison-auto': return [{ action: 'edison-auto', payload: { on: st.on !== false } }];
        case 'town-recall': return [{ action: 'town-recall', payload: {} }];
        case 'native-auto-settings': return [{ action: 'native-auto-settings', payload: st.patch || {} }];
        case 'group-hunt': return [{
          action: 'group-hunt',
          payload: {
            mapId: st.mapId,
            x: st.x ?? null,
            y: st.y ?? null,
            teleportId: Number(st.teleportId) || 0,
            toiFloor: Number(st.toiFloor) || 0,
            spotName: String(st.spotName || ''),
            autoMode: st.autoMode || 'game',
            patrolRadius: Number(st.patrolRadius) || 0,
            arriveRadius: Number(st.arriveRadius) || 2,
            ...(Number(st.followLeaderId) > 0 ? { followLeaderId: Number(st.followLeaderId), followLeaderName: String(st.followLeaderName || '') } : {})
          }
        }];
        case 'group-find': return [{
          action: 'group-find',
          payload: {
            targetQuery: String(st.targetQuery || ''),
            ...(st.mapId != null ? { mapId: st.mapId } : {}),
            ...(st.x != null ? { x: st.x } : {}),
            ...(st.y != null ? { y: st.y } : {}),
            onFound: st.onFound || 'notify-approach'
          }
        }];
        case 'path-hunt': return [{ action: st.on !== false ? 'path-hunt-start' : 'path-hunt-stop', payload: st.on !== false ? { smart: true } : {} }];
        case 'squad-duty': return [{ action: 'squad-duty', payload: { on: st.on !== false } }];
        case 'squad-cmd': return [{ action: 'squad-leader-cmd', payload: { cmd: st.cmd } }];
        case 'pet-action': return [{ action: 'pet-settings', payload: st.action === 'stash' ? { stashNow: true } : (st.action === 'collect' ? { collectNow: true } : (st.action === 'refresh' ? { refreshOnly: true } : { feedNow: true, feedBelow: st.feedBelow || 101 })) }];
        case 'hot-update': return [{ action: 'hot-update', payload: { force: st.force === true, allowFallbackReload: st.allowFallbackReload === true } }];
        case 'reload': return [{ action: 'reload', payload: {} }];
        case 'stop-all': return [
          { action: 'group-hunt-stop', payload: {} },
          { action: 'game-auto', payload: { on: false } },
          { action: 'edison-auto', payload: { on: false } }
        ];
        case 'wait': return [{ waitMs: Math.max(200, Math.min(15000, Number(st.ms) || 1200)) }];
        default: return null;
      }
    };

    const reconcileFailedTabs = (tabIds, r, fallbackErrMsg = '派發失敗') => {
      const dispSet = new Set((r?.dispatched || []).map(d => String(d?.tabId || '')).filter(Boolean));
      const fbMap = new Map((r?.needsOsFallback || []).map(f => [String(f?.tabId || ''), f]));
      const pkSet = new Set((r?.skippedPk || []).map(s => String(s?.tabId || '')).filter(Boolean));
      const nodeErrMap = new Map((r?.remoteErrors || []).map(e => [String(e?.nodeId || ''), e]));
      for (const tid of tabIds) {
        if (dispSet.has(tid) || !charStates[tid]) continue;
        const fb = fbMap.get(tid);
        if (fb) {
          const why = '腳本未就緒 (' + (fb.reason || 'old') + ')';
          charStates[tid].status = 'skipped';
          charStates[tid].detail = why;
          charStates[tid].unfinishedReason = why;
          charStates[tid].finishedAt = Date.now();
          continue;
        }
        if (pkSet.has(tid)) {
          charStates[tid].status = 'skipped';
          charStates[tid].detail = 'PK 戰鬥中略過';
          charStates[tid].unfinishedReason = 'PK 戰鬥中略過';
          charStates[tid].finishedAt = Date.now();
          continue;
        }
        const rm = /^remote:([^:]+):/.exec(String(tid || ''));
        const ne = rm ? nodeErrMap.get(rm[1]) : null;
        const failTxt = ne
          ? ('⛔ 遠端節點 ' + (ne.label || ne.nodeId) + ' 拒絕：' + (ne.error === 'INVALID_ACTION' ? '遠端未支援此動作（需更新遠端 server.js）' : ne.error))
          : ('⛔ ' + (r?.error || fallbackErrMsg));
        charStates[tid].status = 'failed';
        charStates[tid].failedSteps = Math.max(1, charStates[tid].stepTotal || 1);
        charStates[tid].detail = failTxt;
        charStates[tid].unfinishedReason = failTxt;
        charStates[tid].finishedAt = Date.now();
        if (Array.isArray(charStates[tid].stepResults)) {
          for (const sr of charStates[tid].stepResults) { sr.status = 'failed'; sr.reason = failTxt.slice(0, 80); }
        }
      }
      return dispSet;
    };

    let dispatchedCount = 0, skippedPkCount = 0, fallbackCount = 0;
    const remoteErrors = [];
    for (const b of buckets.values()) {
      const nativeTabs = [];
      const legacyTabs = [];
      const stepListB = Array.isArray(b.payload?.steps) ? b.payload.steps : [];
      const hasHotUpdateStep = stepListB.some(s => s && s.op === 'hot-update');
      for (const tid of b.tabIds) {
        const cVerNum = parseEdisonBuildNum(charByTab.get(tid)?.ver);
        if (getTabLegacyReason(tid) || (hasHotUpdateStep && cVerNum > 0 && cVerNum < 299)) legacyTabs.push(tid);
        else nativeTabs.push(tid);
      }

      if (nativeTabs.length) {
        const r = await dispatchMonitorControl({
          action: 'ai-exec',
          targets: nativeTabs,
          payload: b.payload,
          skipPk,
          staggerMs
        });
        const dispSet = new Set((r?.dispatched || []).map(d => String(d?.tabId || '')).filter(Boolean));
        const invalidNodeIds = new Set((r?.remoteErrors || []).filter(e => e?.error === 'INVALID_ACTION').map(e => String(e.nodeId || '')));
        if (r?.ok || dispSet.size > 0) {
          dispatchedCount += Number(r?.dispatchedCount) || 0;
          skippedPkCount += Number(r?.skippedPkCount) || 0;
          fallbackCount += Number(r?.fallbackCount) || 0;
        }
        const retryAsLegacy = [];
        const nonLegacyNative = [];
        for (const tid of nativeTabs) {
          if (dispSet.has(tid)) continue;
          const rm = /^remote:([^:]+):/.exec(String(tid || ''));
          if (rm && invalidNodeIds.has(rm[1])) retryAsLegacy.push(tid);
          else nonLegacyNative.push(tid);
        }
        if (retryAsLegacy.length) legacyTabs.push(...retryAsLegacy);
        reconcileFailedTabs(nonLegacyNative, r, '無法派發 AI 指令');
        const keptRemoteErrs = (r?.remoteErrors || []).filter(e => !(e?.error === 'INVALID_ACTION' && retryAsLegacy.length > 0));
        if (keptRemoteErrs.length) remoteErrors.push(...keptRemoteErrs);
      }

      if (legacyTabs.length) {
        const stepList = Array.isArray(b.payload?.steps) ? b.payload.steps : [];
        const mappedAll = stepList.map(st => ({ st, acts: mapStepToDirectActions(st) }));
        const unsupportedOps = [...new Set(mappedAll.filter(x => !x.acts).map(x => x.st?.op).filter(Boolean))];
        if (unsupportedOps.length === 0 && mappedAll.length > 0) {
          // Execute directly via backward-compatible /api/monitor/control actions (works on v7.0.247+ remote nodes!)
          const flatActs = [];
          for (const m of mappedAll) {
            for (const a of m.acts) flatActs.push(a);
          }
          const firstActIdx = flatActs.findIndex(a => !a.waitMs);
          if (firstActIdx >= 0) {
            const firstAct = flatActs[firstActIdx];
            const r = await dispatchMonitorControl({
              action: firstAct.action,
              targets: legacyTabs,
              payload: firstAct.payload,
              skipPk,
              staggerMs
            });
            const dispSet = reconcileFailedTabs(legacyTabs, r, '相容直控派發失敗');
            if (r?.ok || dispSet.size > 0) {
              dispatchedCount += Number(r?.dispatchedCount) || 0;
              skippedPkCount += Number(r?.skippedPkCount) || 0;
              fallbackCount += Number(r?.fallbackCount) || 0;
              for (const tid of dispSet) {
                if (charStates[tid]) {
                  charStates[tid].status = 'ok';
                  charStates[tid].stepIdx = stepList.length;
                  charStates[tid].doneSteps = stepList.length;
                  charStates[tid].detail = '✅ 已相容直發執行（' + stepList.length + ' 步 · 遠端舊版自動直控）';
                  charStates[tid].unfinishedReason = '';
                  charStates[tid].finishedAt = Date.now();
                  if (Array.isArray(charStates[tid].stepResults)) {
                    for (const sr of charStates[tid].stepResults) { sr.status = 'done'; sr.reason = '已相容直發'; sr.at = Date.now(); }
                  }
                }
              }
              // Schedule any remaining direct actions sequentially
              let accDelay = 0;
              const remainingTabs = [...dispSet];
              for (let idx = firstActIdx + 1; idx < flatActs.length; idx++) {
                const item = flatActs[idx];
                if (item.waitMs) { accDelay += item.waitMs; continue; }
                accDelay += (flatActs[idx - 1]?.action === 'town-recall' ? 2800 : 450);
                const fireAtDelay = accDelay;
                const tm = setTimeout(() => {
                  aiFollowupTimers.delete(tm);
                  Promise.resolve(dispatchMonitorControl({
                    action: item.action,
                    targets: remainingTabs,
                    payload: item.payload,
                    skipPk,
                    staggerMs
                  })).catch(() => {});
                }, fireAtDelay);
                if (typeof tm.unref === 'function') tm.unref();
                aiFollowupTimers.add(tm);
              }
            }
            if (Array.isArray(r?.remoteErrors) && r.remoteErrors.length) remoteErrors.push(...r.remoteErrors);
          }
        } else {
          for (const tid of legacyTabs) {
            const why = getTabLegacyReason(tid) || '舊版節點';
            if (charStates[tid]) {
              const upgMsg = '⛔ ' + why + ' 尚未支援 ' + unsupportedOps.join('、') + '（請升級遠端 server.js 與腳本至最新版）';
              charStates[tid].status = 'failed';
              charStates[tid].failedSteps = Math.max(1, unsupportedOps.length);
              charStates[tid].detail = upgMsg;
              charStates[tid].unfinishedReason = upgMsg;
              charStates[tid].finishedAt = Date.now();
              if (Array.isArray(charStates[tid].stepResults)) {
                for (const sr of charStates[tid].stepResults) { sr.status = 'failed'; sr.reason = '需升級遠端腳本'; }
              }
            }
          }
          const errNodes = new Set();
          for (const tid of legacyTabs) {
            const rm = /^remote:([^:]+):/.exec(String(tid || ''));
            if (rm && !errNodes.has(rm[1])) {
              errNodes.add(rm[1]);
              const ns = remoteNodeStates.get(rm[1]);
              remoteErrors.push({ nodeId: rm[1], label: ns?.cfg?.label || rm[1], error: 'UPGRADE_REQUIRED(' + unsupportedOps.join(',') + ')' });
            }
          }
        }
      }
    }

    if (triggeredLoginRecover) {
      const nowLr = Date.now();
      charStates['server:login-recover'] = {
        tabId: 'server:login-recover',
        charName: '🔐 四主機自動補登協調器',
        status: /^⚠/.test(loginRecoverDetail) ? 'failed' : 'ok',
        detail: loginRecoverDetail || '🔐 已完成四主機補登',
        unfinishedReason: /^⚠/.test(loginRecoverDetail) ? loginRecoverDetail : '',
        stepIdx: 1,
        stepTotal: 1,
        doneSteps: /^⚠/.test(loginRecoverDetail) ? 0 : 1,
        failedSteps: /^⚠/.test(loginRecoverDetail) ? 1 : 0,
        spentGold: 0,
        stepResults: [{ idx: 0, op: 'login-recover', label: '四主機並行開頁補登', status: /^⚠/.test(loginRecoverDetail) ? 'failed' : 'done', reason: loginRecoverDetail.slice(0, 80), at: nowLr }],
        startedAt: nowExec,
        finishedAt: nowLr,
        at: nowLr
      };
    }

    return {
      ok: dispatchedCount > 0 || triggeredAutoParty || triggeredFollowChar || triggeredLoginRecover,
      dispatchedCount: Math.max(dispatchedCount, followCharDispatchedCount, triggeredLoginRecover ? Math.max(1, loginRecoverCount) : 0),
      skippedPkCount,
      fallbackCount,
      skippedChars,
      triggeredAutoParty,
      triggeredFollowChar,
      triggeredLoginRecover,
      remoteErrors,
      charStates,
      compiledByTab
    };
  };


  const dispatchTrackedAiPlan = async ({ plan: rawPlan, instruction = '', targetTabs = null, provider = 'playbook', via = 'playbook', model = '0ms', skipPk = true, staggerMs = null, leaderCharKey = null, onlyWhenIdle = false }) => {
    const snap = buildMonitorSnapshot(Date.now());
    const allChars = snap.characters || [];
    const visSet = monitorAccountFilter.enabled ? new Set((monitorAccountFilter.keys || []).map(x => String(x || '').trim()).filter(Boolean)) : null;
    const visible = visSet ? allChars.filter(c => visSet.has(String(c?.charKey || c?.tabId || '').trim())) : allChars;
    let targetChars = Array.isArray(targetTabs) && targetTabs.length
      ? allChars.filter(c => c && (targetTabs.includes(c.tabId) || targetTabs.includes(c.charKey)))
      : visible;
    if (onlyWhenIdle) {
      targetChars = targetChars.filter(c => c && !c.aiExecStage);
    }
    const cleanPlan = aiEngine.sanitizeAiPlan(rawPlan, monitorAiConfig, snap);
    cleanPlan.stepLabels = cleanPlan.steps.map(aiEngine.describeStep);
    aiEngine.auditPlanAgainstTargets(cleanPlan, targetChars, snap);
    const runId = 'ai_' + Date.now() + '_' + (++aiRunSeq);
    const dispatch = await executeAiPlanOnTargets(cleanPlan, targetChars, allChars, {
      runId,
      skipPk,
      staggerMs: staggerMs ?? monitorAiConfig.staggerMs,
      leaderCharKey: leaderCharKey || monitorAutoParty.leaderCharKey || 'auto'
    });
    const { charStates, compiledByTab, ...dispatchView } = dispatch;
    const runRec = {
      runId,
      at: Date.now(),
      executed: true,
      executedAt: Date.now(),
      instruction: String(instruction || cleanPlan.summary || '劇本執行').slice(0, 600),
      provider,
      model,
      via,
      latencyMs: 0,
      targetCount: targetChars.length,
      targetTabs: targetChars.map(c => c.tabId),
      targetNames: targetChars.map(c => stripRemoteCharTag(c.charName)),
      retryCount: 0,
      plan: cleanPlan,
      dispatch: dispatchView,
      charStates: charStates || {},
      acks: []
    };
    aiRuns.unshift(runRec);
    if (aiRuns.length > 20) aiRuns.length = 20;
    scheduleSaveAiRuns();
    scheduleMonitorBroadcast(true);
    return { ok: dispatch.ok, dispatch: dispatchView, run: runRec };
  };

  runAiScheduledPlaybook = async (sch, now = Date.now()) => {
    const pb = aiPlaybooks.find(p => p && p.id === sch.playbookId);
    if (!pb || !pb.plan) {
      sch.lastRunAt = now;
      sch.lastResult = '⚠ 找不到對應劇本';
      saveMonitorAiSchedules();
      return { ok: false, error: 'PLAYBOOK_NOT_FOUND' };
    }
    const r = await dispatchTrackedAiPlan({
      plan: pb.plan,
      instruction: `[⏰ 排程：${sch.name}] ${pb.instruction || pb.name}`,
      provider: 'schedule',
      via: 'auto-cron',
      model: `${sch.intervalMin}m`,
      skipPk: sch.skipPk !== false,
      onlyWhenIdle: sch.onlyWhenIdle !== false
    });
    sch.lastRunAt = now;
    sch.runCount = (Number(sch.runCount) || 0) + 1;
    sch.lastResult = r.ok ? (`✅ 已派發 ${r.dispatch?.dispatchedCount || 0} 隻`) : '⚠ 無可派發目標';
    pb.lastRunAt = now;
    pb.runCount = (Number(pb.runCount) || 0) + 1;
    saveMonitorAiPlaybooks();
    saveMonitorAiSchedules();
    return r;
  };

  orchestrateMonitorLoginLaunch = async (body = {}) => {
    const nowL = Date.now();
    const turbo = body?.turbo !== false;
    const force = !!body?.force;
    const dryRun = !!body?.dryRun;
    const alsoDispatchOpen = body?.alsoDispatchOpen !== false;
    const launcherScript = path.join(__dirname, 'chrome-launcher.js');

    const runLocalChromeLauncher = (acctsList, launchAll) => new Promise((resolve) => {
      if (!fs.existsSync(launcherScript)) {
        return resolve({ ok: false, hostId: 'local', hostLabel: '本機', error: 'LAUNCHER_NOT_FOUND', launched: 0, skipped: 0, blocked: 0 });
      }
      const args = [launcherScript, '--json'];
      if (turbo) args.push('--turbo');
      if (force) args.push('--force');
      if (dryRun) args.push('--dry-run');
      if (launchAll) {
        args.push('--all');
      } else if (acctsList.length === 1) {
        args.push('--acct', acctsList[0]);
      } else if (acctsList.length > 1) {
        args.push('--accts', acctsList.join(','));
      } else {
        return resolve({ ok: true, hostId: 'local', hostLabel: '本機', launched: 0, skipped: 0, blocked: 0, items: [] });
      }
      let out = '';
      let errTxt = '';
      let settled = false;
      const finish = (obj) => { if (!settled) { settled = true; resolve(obj); } };
      try {
        const proc = childProcess.spawn(process.execPath, args, { cwd: __dirname, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true, shell: false });
        const tm = setTimeout(() => { try { proc.kill(); } catch (_) {} finish({ ok: false, hostId: 'local', hostLabel: '本機', error: 'LAUNCHER_TIMEOUT', launched: 0, skipped: 0, blocked: 0 }); }, 45000);
        proc.stdout.on('data', d => { out += String(d || ''); });
        proc.stderr.on('data', d => { errTxt += String(d || ''); });
        proc.on('error', (e) => { clearTimeout(tm); finish({ ok: false, hostId: 'local', hostLabel: '本機', error: String(e?.message || e), launched: 0, skipped: 0, blocked: 0 }); });
        proc.on('exit', () => {
          clearTimeout(tm);
          const lines = out.trim().split(/\r?\n/).map(s => s.trim()).filter(Boolean);
          for (let i = lines.length - 1; i >= 0; i--) {
            if (lines[i].startsWith('{')) {
              try { return finish(JSON.parse(lines[i])); } catch (_) {}
            }
          }
          finish({ ok: false, hostId: 'local', hostLabel: '本機', error: (errTxt || out || 'NO_OUTPUT').trim().slice(0, 140), launched: 0, skipped: 0, blocked: 0 });
        });
      } catch (e) {
        finish({ ok: false, hostId: 'local', hostLabel: '本機', error: String(e?.message || e), launched: 0, skipped: 0, blocked: 0 });
      }
    });

    if (body?._remoteLocalOnly === true) {
      const directAccts = Array.isArray(body?.accounts) ? body.accounts.map(x => String(x || '').trim()).filter(Boolean) : [];
      return await runLocalChromeLauncher(directAccts, !!body?.allOffline && !directAccts.length);
    }

    const liveChars = buildMonitorSnapshot(nowL).characters || [];
    const view = buildMonitorAccountsView(liveChars, nowL);
    const reqIds = Array.isArray(body?.accountIds) ? new Set(body.accountIds.map(String)) : (body?.accountId ? new Set([String(body.accountId)]) : null);
    const reqAcctsRaw = Array.isArray(body?.accounts) ? new Set(body.accounts.map(x => String(x || '').trim().toLowerCase()).filter(Boolean)) : null;
    const hostTagFilter = String(body?.hostTag || '').trim();
    const groupTagFilter = String(body?.groupTag || '').trim();
    const allOffline = !!body?.allOffline || (!reqIds && !reqAcctsRaw);

    const candidateRows = view.accounts.filter(row => {
      if (reqIds && reqIds.size) return reqIds.has(row.id);
      if (reqAcctsRaw && reqAcctsRaw.size) return reqAcctsRaw.has(String(row.account || '').toLowerCase());
      if (!row.enabled) return false;
      if (groupTagFilter && row.groupTag !== groupTagFilter) return false;
      if (hostTagFilter && row.hostLabel !== hostTagFilter && row.hostTag !== hostTagFilter) return false;
      return !row.inWorld || force;
    });

    const byHostLaunch = new Map();
    const openTabLoginIds = [];
    for (const row of candidateRows) {
      if (body.autoRecovery && (!row.enabled || !row.autoLoginOn || row.loginManualPause || row.loginKicked || row.loginBlocked)) continue;
      if (row.matchedTabId && !row.inWorld) {
        openTabLoginIds.push(row.id);
        if (!force) continue;
      }
      if (row.inWorld && !force) continue;
      const targetHostId = row.launchHostId || (() => {
        const ht = String(row.hostTag || '').trim();
        if (!ht || ht === '本機' || ht.toLowerCase() === 'local') return 'local';
        for (const ns of remoteNodeStates.values()) {
          if (ns.cfg.label === ht || ns.cfg.id === ht || ns.cfg.shortLabel === ht) return ns.cfg.id;
        }
        return 'local';
      })();
      if (!byHostLaunch.has(targetHostId)) byHostLaunch.set(targetHostId, new Set());
      byHostLaunch.get(targetHostId).add(row.account);
    }

    const hostJobs = [];
    for (const [hid, acctSet] of byHostLaunch) {
      const acctsArr = [...acctSet];
      if (hid === 'local') {
        hostJobs.push(runLocalChromeLauncher(acctsArr, false));
      } else {
        const ns = remoteNodeStates.get(hid);
        if (!ns || !isRemoteNodeReachable(ns, nowL)) {
          hostJobs.push(Promise.resolve({ ok: false, hostId: hid, hostLabel: ns?.cfg?.label || hid, error: 'REMOTE_OFFLINE', launched: 0, skipped: 0, blocked: 0 }));
        } else {
          hostJobs.push((async () => {
            const token = ns.cfg.token || keys.token;
            const baseUrl = String(ns.cfg.url || ('http://127.0.0.1:' + ns.cfg.localPort)).replace(/\/+$/, '');
            const ctrl = new AbortController();
            const tmo = setTimeout(() => ctrl.abort(), 35000);
            try {
              const rr = await fetch(baseUrl + '/api/monitor/login/launch?tk=' + encodeURIComponent(token), {
                method: 'POST',
                headers: { 'Content-Type': 'application/json', 'X-Edison-Token': token },
                body: JSON.stringify({ _remoteLocalOnly: true, accounts: acctsArr, turbo, force, dryRun }),
                signal: ctrl.signal
              });
              const jj = await rr.json();
              return { hostId: hid, hostLabel: ns.cfg.label, ...jj };
            } catch (e) {
              return { ok: false, hostId: hid, hostLabel: ns.cfg.label, error: e?.name === 'AbortError' ? 'REMOTE_TIMEOUT' : String(e?.message || e), launched: 0, skipped: 0, blocked: 0 };
            } finally {
              clearTimeout(tmo);
            }
          })());
        }
      }
    }

    let dispatchedOpenCount = 0;
    const openLoginJob = (!dryRun && alsoDispatchOpen && openTabLoginIds.length > 0)
      ? (async () => {
          const laneSlots = new Map();
          const effStagger = turbo ? Math.min(monitorAccountsStore.config.staggerMs, 600) : monitorAccountsStore.config.staggerMs;
          const tasks = [];
          for (const aid of openTabLoginIds) {
            const row = view.accounts.find(r => r.id === aid);
            const acctObj = monitorAccountsStore.items.find(x => x.id === aid);
            if (!row || !acctObj || !row.matchedTabId) continue;
            const tab = liveChars.find(c => c.tabId === row.matchedTabId);
            const target = body.autoRecovery ? recoveryTarget(tab, acctObj) : {};
            if (!target) continue;
            const sec = resolveServerSecretForAccount(acctObj);
            if (body.autoRecovery && !sec.password && !tab.loginHasPassword && tab.loginStage !== 'char-select') continue;
            const laneKey = row.exitIp || row.hostLabel || '本機';
            const lIdx = laneSlots.get(laneKey) || 0;
            laneSlots.set(laneKey, lIdx + 1);
            const persona = getMonitorTabPersona(row.matchedTabId, nowL, row.account);
            const dMs = sampleHumanLoginLaneDelay(lIdx, effStagger, persona);
            const pl = {
              sub: 'apply-login',
              account: acctObj.account,
              ...(sec.password ? { password: sec.password } : {}),
              charName: acctObj.charName,
              slot: acctObj.slot,
              autoMatchChar: acctObj.autoMatchChar,
              stopOnKick: acctObj.stopOnKick,
              watchdogOn: acctObj.watchdogOn,
              postLoginAuto: acctObj.postLoginAuto,
              remember: acctObj.rememberOnClient,
              loginAutoOn: true,
              triggerNow: true,
              forceSwitch: false
            };
            tasks.push(dispatchMonitorControl({ action: 'login-control', targets: [row.matchedTabId], payload: { ...pl, ...target }, skipPk: true, humanStagger: false, staggerMs: 0, _staggerSlots: [Math.min(25000, dMs)] }).catch(() => null));
          }
          const resArr = await Promise.all(tasks);
          dispatchedOpenCount = resArr.filter(r => r?.ok && (Number(r.dispatchedCount) || 0) > 0).length;
        })()
      : Promise.resolve();

    const [perHost] = await Promise.all([Promise.all(hostJobs), openLoginJob]);
    const launchedTotal = perHost.reduce((s, h) => s + (Number(h?.launched) || 0), 0);
    const skippedTotal = perHost.reduce((s, h) => s + (Number(h?.skipped) || 0), 0);
    const blockedTotal = perHost.reduce((s, h) => s + (Number(h?.blocked) || 0), 0);
    const failedHosts = perHost.filter(h => !h?.ok).map(h => `${h?.hostLabel || h?.hostId}=${h?.error || 'err'}`);
    const hostSummary = perHost.filter(h => (Number(h?.launched) || 0) > 0).map(h => `${h.hostLabel} +${h.launched}`).join(' · ');

    const msgParts = [];
    if (launchedTotal > 0) msgParts.push(`🚀 ${dryRun ? '[試跑] ' : ''}已開啟 ${launchedTotal} 個專屬 Chrome 分頁（${hostSummary}）`);
    if (dispatchedOpenCount > 0) msgParts.push(`⚡ 已對 ${dispatchedOpenCount} 個已開分頁立即派發秒登`);
    if (!launchedTotal && !dispatchedOpenCount) {
      msgParts.push(skippedTotal > 0 ? `✅ 目標 ${skippedTotal} 組皆已在線或已開啟，無需重複啟動` : (allOffline ? '✅ 全部已啟用帳號皆已在線！' : 'ℹ 沒有需要啟動的離線帳號'));
    }
    if (blockedTotal > 0) msgParts.push(`⛔ 設定檔安全攔截 ${blockedTotal} 組`);
    if (failedHosts.length) msgParts.push(`⚠ 異常：${failedHosts.join(', ')}`);
    const finalMsg = msgParts.join(' ｜ ');

    if (!dryRun && (launchedTotal > 0 || dispatchedOpenCount > 0)) {
      pushMonitorLoginEvent({ at: nowL, sev: failedHosts.length ? 'warn' : 'ok', kind: 'launch', account: '', charName: '', hostLabel: hostSummary || '四機', stage: 'launch', msg: finalMsg });
      scheduleMonitorBroadcast(true);
    }
    return {
      ok: failedHosts.length === 0 || launchedTotal > 0 || dispatchedOpenCount > 0,
      dryRun,
      turbo,
      launchedTotal,
      dispatchedOpenCount,
      skippedTotal,
      blockedTotal,
      perHost,
      msg: finalMsg
    };
  };

  autoHealRetryAiRun = async (runId, tabIds = []) => {
    const targetRun = aiRuns.find(r => r && r.runId === runId);
    if (!targetRun || !targetRun.plan || targetRun.autoRetryCount >= 1) return { ok: false };
    targetRun._autoRetryPending = false;
    targetRun.autoRetryCount = 1;
    const snap = buildMonitorSnapshot(Date.now());
    const allChars = snap.characters || [];
    const retryChars = allChars.filter(c => c && c.online && c.inWorld && !c.stale && !c.dead && !c.pkEnabled && !c.aiExecStage && tabIds.includes(c.tabId));
    if (!retryChars.length) return { ok: false };
    const skipPlanIdxByTab = new Map();
    const priorDoneStepsByTab = new Map();
    const priorSpentGoldByTab = new Map();
    const totalPlanSteps = Array.isArray(targetRun.plan?.steps) ? targetRun.plan.steps.length : 0;
    for (const rc of retryChars) {
      const prevCs = targetRun.charStates?.[rc.tabId];
      const prevSteps = Array.isArray(prevCs?.stepResults) ? prevCs.stepResults : [];
      const doneList = prevSteps.filter(r => r && (r.status === 'done' || r.status === 'skipped'));
      if (doneList.length > 0 && doneList.length < totalPlanSteps) {
        const doneIdxSet = new Set();
        const preserved = [];
        for (const r of doneList) {
          const pIdx = Number.isInteger(Number(r.planIdx)) ? Number(r.planIdx) : Number(r.idx);
          if (Number.isInteger(pIdx) && pIdx >= 0 && pIdx < totalPlanSteps) {
            doneIdxSet.add(pIdx);
            preserved.push({ ...r, planIdx: pIdx });
          }
        }
        if (doneIdxSet.size > 0 && doneIdxSet.size < totalPlanSteps) {
          skipPlanIdxByTab.set(rc.tabId, doneIdxSet);
          priorDoneStepsByTab.set(rc.tabId, preserved);
          if (Number(prevCs?.spentGold) > 0) priorSpentGoldByTab.set(rc.tabId, Math.round(Number(prevCs.spentGold)));
        }
      }
    }
    const dispatch = await executeAiPlanOnTargets(targetRun.plan, retryChars, allChars, {
      runId: targetRun.runId,
      skipPk: true,
      staggerMs: monitorAiConfig.staggerMs,
      leaderCharKey: monitorAutoParty.leaderCharKey || 'auto',
      ...(skipPlanIdxByTab.size ? { skipPlanIdxByTab, priorDoneStepsByTab, priorSpentGoldByTab } : {})
    });
    const { charStates: retryStates } = dispatch;
    targetRun.retryCount = (Number(targetRun.retryCount) || 0) + 1;
    targetRun.lastRetryAt = Date.now();
    targetRun.charStates = { ...(targetRun.charStates || {}), ...(retryStates || {}) };
    scheduleSaveAiRuns();
    scheduleMonitorBroadcast(true);
    return { ok: dispatch.ok, retriedCount: dispatch.dispatchedCount };
  };

  const AUTOPILOT_RULE_MAP = [
    ['dead', 'adv_dead', 90000],
    ['idleWild', 'adv_idle_wild', 120000],
    ['offlineLogin', 'adv_offline_login', 180000],
    ['lowSupply', 'adv_low_supply', 300000],
    ['fullBag', 'adv_full_bag', 300000],
    ['lowArrow', 'adv_low_arrow', 300000],
    ['lowGem', 'adv_low_gem', 300000],
    ['petHungry', 'adv_pet_hungry', 240000],
    ['zeroEfficiency', 'adv_zero_efficiency', 300000],
    ['bagBooks', 'adv_bag_books', 300000],
    ['lowGold', 'adv_low_gold', 300000],
    ['outdatedHotUpdate', 'adv_outdated_script', 600000]
  ];

  evaluateAiAutopilot = async ({ manual = false, dryRunOverride = null } = {}) => {
    if (aiAutopilotRunning) return { ok: false, skipped: 'BUSY', triggered: [] };
    aiAutopilotRunning = true;
    const now = Date.now();
    try {
      const effectiveDryRun = dryRunOverride !== null ? !!dryRunOverride : !!aiAutopilot.dryRun;
      aiAutopilot.stats = aiAutopilot.stats || { totalTriggers: 0, lastScanAt: 0, lastActionAt: 0 };
      aiAutopilot.stats.lastScanAt = now;
      while (aiAutopilotHourlyTs.length && (now - aiAutopilotHourlyTs[0]) > 3600000) aiAutopilotHourlyTs.shift();
      const hourlyLimit = Math.max(2, Number(aiAutopilot.maxActionsPerHour) || 18);
      const baseCooldownMs = Math.max(2, Number(aiAutopilot.cooldownMin) || 8) * 60000;
      const snap = buildMonitorSnapshot(now);
      const advList = buildAiFleetAdvisor(snap);
      const advById = new Map(advList.map(a => [a.id, a]));
      const charByTab = new Map((snap.characters || []).map(c => [c.tabId, c]));
      const triggered = [];

      for (const [ruleKey, advId, minRuleGapMs] of AUTOPILOT_RULE_MAP) {
        if (triggered.length >= (manual ? 4 : 2)) break;
        if (!aiAutopilot.rules?.[ruleKey]) continue;
        if (!effectiveDryRun && aiAutopilotHourlyTs.length >= hourlyLimit) break;
        const adv = advById.get(advId);
        if (!adv || !adv.plan) continue;
        const ruleCdKey = 'rule:' + ruleKey;
        const lastRuleAt = aiAutopilotCooldowns.get(ruleCdKey) || 0;
        if (!manual && (now - lastRuleAt) < minRuleGapMs) continue;

        const isServerLevel = Array.isArray(adv.tabIds) && adv.tabIds.length === 1 && adv.tabIds[0] === 'server:login-recover';
        let readyTabs = [];
        if (isServerLevel) {
          readyTabs = ['server:login-recover'];
        } else {
          readyTabs = (adv.tabIds || []).filter(tid => {
            const ch = charByTab.get(tid);
            if (!ch || !ch.online || !ch.inWorld || ch.stale) return false;
            if (aiAutopilot.skipPk !== false && ch.pkEnabled) return false;
            if (ch.aiExecStage || ch.tripStage) return false;
            const cKey = tid + '|' + ruleKey;
            const lastAt = aiAutopilotCooldowns.get(cKey) || 0;
            return manual || (now - lastAt) >= baseCooldownMs;
          });
        }
        if (!readyTabs.length) continue;

        const cleanNames = isServerLevel
          ? ['四主機離線帳號']
          : readyTabs.slice(0, 6).map(tid => stripRemoteCharTag(charByTab.get(tid)?.charName || tid));

        if (effectiveDryRun) {
          const rec = {
            at: now,
            ruleKey,
            icon: adv.icon || '🤖',
            title: adv.title,
            actionLabel: adv.actionLabel,
            count: isServerLevel ? (adv.count || 1) : readyTabs.length,
            chars: cleanNames,
            dryRun: true,
            ok: true,
            runId: '',
            detail: `[模擬巡檢] 命中「${adv.title}」→ 將執行「${adv.actionLabel}」`
          };
          aiAutopilot.recentActions = [rec, ...(aiAutopilot.recentActions || [])].slice(0, 40);
          triggered.push(rec);
          continue;
        }

        aiAutopilotCooldowns.set(ruleCdKey, now);
        for (const tid of readyTabs) aiAutopilotCooldowns.set(tid + '|' + ruleKey, now);
        aiAutopilotHourlyTs.push(now);

        const r = await dispatchTrackedAiPlan({
          plan: adv.plan,
          instruction: `[🤖 AI全自動托管：${adv.title}] ${adv.actionLabel}`,
          targetTabs: isServerLevel ? null : readyTabs,
          provider: 'autopilot',
          via: 'autopilot',
          model: ruleKey,
          skipPk: aiAutopilot.skipPk !== false,
          staggerMs: monitorAiConfig.staggerMs
        });
        aiAutopilot.stats.totalTriggers = (Number(aiAutopilot.stats.totalTriggers) || 0) + 1;
        aiAutopilot.stats.lastActionAt = now;
        const rec = {
          at: now,
          ruleKey,
          icon: adv.icon || '🤖',
          title: adv.title,
          actionLabel: adv.actionLabel,
          count: isServerLevel ? (adv.count || 1) : (r.dispatch?.dispatchedCount || readyTabs.length),
          chars: cleanNames,
          dryRun: false,
          ok: !!r.ok,
          runId: r.run?.runId || '',
          detail: r.ok ? `✅ 自動派發 ${r.dispatch?.dispatchedCount || 0} 目標執行「${adv.actionLabel}」` : '⚠ 派發略過或無可用目標'
        };
        aiAutopilot.recentActions = [rec, ...(aiAutopilot.recentActions || [])].slice(0, 40);
        triggered.push(rec);
      }

      if (triggered.length || manual) {
        saveMonitorAiAutopilot();
        scheduleMonitorBroadcast(true);
      }
      return { ok: true, dryRun: effectiveDryRun, triggered, scannedAt: now };
    } finally {
      aiAutopilotRunning = false;
    }
  };

  const server = http.createServer(async (req, res) => {
    req.on('error', () => {});
    res.on('error', () => {});
    try {
    const hostHdr = String(req.headers.host || '').toLowerCase();
    if (!isAllowedHostHeader(hostHdr)) {
      return sendJson(res, 403, { ok: false, error: 'FORBIDDEN_HOST' });
    }
    const urlPath = String(req.url || '/').split('?')[0];
    const originHdr = String(req.headers.origin || '').trim();
    const isExtOrigin = /^(?:chrome|moz|edge)-extension:\/\//i.test(originHdr);
    const isExtOrEmptyOrigin = !originHdr || isExtOrigin;
    if (req.method === 'OPTIONS') {
      // Allow CORS/PNA preflight strictly from local browser extensions (never arbitrary web origins)
      if (isExtOrigin && isLoopbackRemote(req) && isLoopbackHostHeader(hostHdr)) {
        res.writeHead(204, {
          'Access-Control-Allow-Origin': originHdr,
          'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
          'Access-Control-Allow-Headers': 'Content-Type, X-Edison-Loader, X-Edison-Token, If-None-Match',
          'Access-Control-Allow-Private-Network': 'true',
          'Access-Control-Max-Age': '600',
          'Vary': 'Origin'
        });
        res.end();
        return;
      }
      return sendJson(res, 403, { ok: false, error: 'FORBIDDEN_PREFLIGHT' });
    }
    const activePort = server.address()?.port || listenPort || PORT;
    const activeUrl = 'http://' + HOST + ':' + activePort;

    if (req.method === 'GET' && urlPath === '/') {
      const snap = readScriptSnapshot(latestScriptFile, latestCache);
      const lSnap = readScriptSnapshot(loaderScriptFile, loaderCache);
      const html = '<!doctype html><html lang="zh-Hant"><head><meta charset="utf-8"><title>Edison 本機同步與自動載入服務</title>' +
        '<style>body{font-family:system-ui,"Microsoft JhengHei",sans-serif;background:#0d1522;color:#e6f0ff;padding:28px;line-height:1.6}a.btn{display:inline-block;margin-top:12px;padding:12px 22px;border-radius:10px;background:#23c4a7;color:#05201b;font-weight:700;text-decoration:none}code{background:#19283e;padding:2px 6px;border-radius:4px}</style></head><body>' +
        '<h2>🟢 Edison 本機同步與自動載入服務運行中</h2>' +
        '<p>目前硬碟最新版本：<code>' + (snap ? snap.version : '未找到 Edison修改器-latest.user.js') + '</code>（rev #' + globalRev + ' · 角色 ' + Object.keys(profilesState.profiles || {}).length + ' 組）<br>' +
        '本機載入殼版本：<code>' + (lSnap ? lSnap.version : '未找到') + '</code></p>' +
        '<p>點擊下方按鈕即可由 Tampermonkey <b>一鍵安裝／更新</b>「本機自動載入殼」（完全免設定 <code>file://</code> 權限）：</p>' +
        '<a class="btn" href="/monitor" style="background:#3ee0cf;margin-right:10px">👑 開啟組隊指揮中心（Web 監控台）</a>' +
        '<a class="btn" href="/install/loader.user.js">⚡ 一鍵安裝／更新 Edison 本機自動載入殼</a>' +
        '<p style="margin-top:18px;color:#8aa4c2;font-size:13px">提示：若先前在 Tampermonkey 貼過舊版完整腳本，請直接安裝覆蓋同名「Edison修改器」，舊角色檔與密碼會自動保留並上傳到硬碟。</p>' +
        '</body></html>';
      return sendText(res, 200, 'text/html; charset=utf-8', html);
    }

    if (req.method === 'GET' && (urlPath === '/monitor' || urlPath === '/monitor/')) {
      const localReq = isLoopbackRemote(req) && isLoopbackHostHeader(hostHdr);
      if (!localReq) {
        let qTk = '';
        try { qTk = String(new URL(req.url, activeUrl).searchParams.get('tk') || ''); } catch (_) {}
        const hdrTk = String(req.headers['x-edison-token'] || '');
        const ckMatch = /(?:^|;\s*)edison_mon_tk=([0-9a-f]{64})/i.exec(String(req.headers.cookie || ''));
        const candidateTk = hdrTk || qTk || (ckMatch ? ckMatch[1] : '');
        const remoteAuthed = tokenEquals(candidateTk, keys.token) || (keys.monitorToken && tokenEquals(candidateTk, keys.monitorToken));
        if (!remoteAuthed) {
          return sendText(res, 401, 'text/html; charset=utf-8',
            '<!doctype html><html lang="zh-Hant"><head><meta charset="utf-8"><title>Edison 遠端監控驗證</title>' +
            '<style>body{font-family:system-ui,"Microsoft JhengHei",sans-serif;background:#0d1522;color:#e6f0ff;padding:40px;max-width:460px;margin:auto}input,button{width:100%;padding:10px 12px;margin-top:10px;border-radius:8px;border:1px solid #334e6f;background:#132033;color:#fff;box-sizing:border-box}button{background:#23c4a7;color:#05201b;font-weight:700;cursor:pointer;border:none}</style></head><body>' +
            '<h3>🔐 遠端存取 Web 主控台需驗證 Token</h3><p style="font-size:13px;color:#93adc9">非本機 127.0.0.1 連線需輸入 sync-key.json 中的 monitorToken（驗證後自動存入本機 Cookie）。</p>' +
            '<form onsubmit="event.preventDefault();var t=document.getElementById(\'t\').value.trim();if(t){document.cookie=\'edison_mon_tk=\'+encodeURIComponent(t)+\'; path=/; SameSite=Strict\';location.reload();}">' +
            '<input id="t" type="password" placeholder="貼上 64 位元 monitorToken" autocomplete="off"><button type="submit">解鎖進入主控台</button></form></body></html>',
            { 'Cache-Control': 'no-store' });
        }
      }
      const htmlPath = path.join(ROOT_DIR, 'monitor-web.html');
      const nowH = Date.now();
      const monTk = String(keys.monitorToken || keys.token || '');
      if (!monitorHtmlCache.buf || monitorHtmlCache.token !== monTk || (nowH - (monitorHtmlCache.checkedAt || 0)) >= 1500) {
        monitorHtmlCache.checkedAt = nowH;
        try {
          const st = fs.statSync(htmlPath);
          if (!monitorHtmlCache.buf || monitorHtmlCache.mtimeMs !== st.mtimeMs || monitorHtmlCache.token !== monTk) {
            const rawHtml = fs.readFileSync(htmlPath, 'utf8');
            const rendered = rawHtml.replace('__EDISON_MONITOR_TOKEN__', JSON.stringify(monTk));
            const buf = Buffer.from(rendered, 'utf8');
            let gzBuf = null;
            try { gzBuf = zlib.gzipSync(buf, { level: 6 }); } catch (_) {}
            monitorHtmlCache.mtimeMs = st.mtimeMs;
            monitorHtmlCache.token = monTk;
            monitorHtmlCache.buf = buf;
            monitorHtmlCache.gzBuf = gzBuf;
          }
        } catch (_) {
          if (!monitorHtmlCache.buf) return sendJson(res, 404, { ok: false, error: 'MONITOR_WEB_NOT_FOUND' });
        }
      }
      const wantsGz = monitorHtmlCache.gzBuf && /\bgzip\b/i.test(String(req.headers['accept-encoding'] || ''));
      const outBuf = wantsGz ? monitorHtmlCache.gzBuf : monitorHtmlCache.buf;
      res.writeHead(200, {
        'Content-Type': 'text/html; charset=utf-8',
        'Content-Length': outBuf.length,
        ...(wantsGz ? { 'Content-Encoding': 'gzip', 'Vary': 'Accept-Encoding' } : {}),
        'Cache-Control': 'no-store, no-cache, must-revalidate',
        'X-Content-Type-Options': 'nosniff',
        'X-Frame-Options': 'DENY',
        'Referrer-Policy': 'no-referrer'
      });
      res.end(outBuf);
      return;
    }

    if (req.method === 'GET' && urlPath === '/install/loader.user.js') {
      const lSnap = readScriptSnapshot(loaderScriptFile, loaderCache);
      if (!lSnap) return sendJson(res, 404, { ok: false, error: 'LOADER_NOT_FOUND' });
      const loaderHdrs = {
        'ETag': lSnap.etag,
        'X-Edison-Loader-Version': lSnap.version,
        'X-Edison-Sha1': lSnap.sha1,
        'Cache-Control': 'no-cache'
      };
      if (req.headers['if-none-match'] && String(req.headers['if-none-match']).trim() === lSnap.etag) {
        res.writeHead(304, loaderHdrs);
        res.end();
        return;
      }
      return sendText(res, 200, 'application/javascript; charset=utf-8', lSnap.buf, loaderHdrs);
    }

    if (req.method === 'GET' && (urlPath === '/script/meta' || urlPath === '/script/latest.js')) {
      if (!isLoopbackRemote(req) || !isLoopbackHostHeader(hostHdr)) {
        return sendJson(res, 403, { ok: false, error: 'LOOPBACK_ONLY' });
      }
      if (String(req.headers['x-edison-loader'] || '') !== '1') {
        return sendJson(res, 403, { ok: false, error: 'MISSING_LOADER_HEADER' });
      }
      if (!isExtOrEmptyOrigin) {
        return sendJson(res, 403, { ok: false, error: 'FORBIDDEN_ORIGIN' });
      }
      const extCorsHdrs = isExtOrigin ? {
        'Access-Control-Allow-Origin': originHdr,
        'Access-Control-Allow-Private-Network': 'true',
        'Vary': 'Origin'
      } : {};
      const snap = readScriptSnapshot(latestScriptFile, latestCache);
      if (!snap) return sendJson(res, 404, { ok: false, error: 'LATEST_SCRIPT_NOT_FOUND' });
      const lSnap = readScriptSnapshot(loaderScriptFile, loaderCache);
      if (urlPath === '/script/meta') {
        return sendText(res, 200, 'application/json; charset=utf-8', JSON.stringify({
          ok: true,
          version: snap.version,
          coreAbi: snap.coreAbi || '',
          sha1: snap.sha1,
          size: snap.byteLen,
          mtimeMs: snap.mtimeMs,
          loaderVersion: lSnap ? lSnap.version : '',
          loaderSha1: lSnap ? lSnap.sha1 : '',
          syncCfg: {
            url: activeUrl,
            token: keys.token,
            enabled: true,
            syncSecrets: true
          }
        }), { 'Cache-Control': 'no-store', ...extCorsHdrs });
      }
      if (req.headers['if-none-match'] && String(req.headers['if-none-match']).trim() === snap.etag) {
        res.writeHead(304, {
          'ETag': snap.etag,
          'X-Edison-Version': snap.version,
          'X-Edison-Sha1': snap.sha1,
          'Cache-Control': 'no-cache',
          ...extCorsHdrs
        });
        res.end();
        return;
      }
      const wantsGz = snap.gzBuf && /\bgzip\b/i.test(String(req.headers['accept-encoding'] || ''));
      const outBuf = wantsGz ? snap.gzBuf : snap.buf;
      return sendText(res, 200, 'application/javascript; charset=utf-8', outBuf, {
        'ETag': snap.etag,
        'X-Edison-Version': snap.version,
        'X-Edison-Sha1': snap.sha1,
        ...(wantsGz ? { 'Content-Encoding': 'gzip', 'Vary': 'Accept-Encoding, Origin' } : {}),
        ...extCorsHdrs
      });
    }

    if (req.method === 'GET' && urlPath === '/api/health') {
      const authed = tokenEquals(String(req.headers['x-edison-token'] || ''), keys.token);
      return sendJson(res, 200, {
        ok: true,
        service: 'edison-local-sync',
        version: 1,
        authed,
        pid: authed ? process.pid : undefined,
        bootId: authed ? SERVER_BOOT_ID : undefined,
        rev: authed ? globalRev : undefined
      });
    }

    const isMonitorUiPath = urlPath === '/api/monitor/snapshot' || urlPath === '/api/monitor/control' || urlPath === '/api/monitor/debug-bundle' || urlPath === '/api/monitor/system/action' || urlPath === '/api/monitor/auto-presets' || urlPath === '/api/monitor/visible-accounts' || urlPath.startsWith('/api/monitor/human-profile') || urlPath === '/api/monitor/auto-revive' || urlPath === '/api/monitor/hit-return' || urlPath.startsWith('/api/monitor/sustained-mode') || urlPath.startsWith('/api/monitor/char-spots') || urlPath === '/api/monitor/auto-party' || urlPath === '/api/monitor/group-hunt-to-leader' || urlPath.startsWith('/api/monitor/move-all') || urlPath === '/api/monitor/locations' || urlPath.startsWith('/api/monitor/follow-char') || urlPath.startsWith('/api/monitor/treasure') || urlPath.startsWith('/api/monitor/attacker-blacklist') || urlPath.startsWith('/api/monitor/ai/') || urlPath === '/api/monitor/accounts' || urlPath.startsWith('/api/monitor/login/');
    const isGameClientApiPath = urlPath === '/api/squad/poll' || urlPath === '/api/squad/post' || urlPath === '/api/squad/delay' || urlPath === '/api/monitor/report' || urlPath === '/api/monitor/ack' || urlPath === '/api/monitor/trace' || urlPath === '/api/monitor/find-spotted' || urlPath === '/api/monitor/treasure' || urlPath === '/api/monitor/attacker-blacklist' || urlPath === '/api/monitor/locations' || urlPath === '/api/rev' || urlPath === '/api/sync';
    const isQueryAuthAllowedPath = urlPath === '/api/squad/poll' || urlPath === '/api/squad/post' || urlPath === '/api/squad/delay' || urlPath === '/api/monitor/report' || urlPath === '/api/monitor/ack' || urlPath === '/api/monitor/trace' || urlPath === '/api/monitor/find-spotted' || urlPath === '/api/monitor/treasure' || urlPath === '/api/monitor/attacker-blacklist' || (req.method === 'GET' && isMonitorUiPath);
    if (originHdr) {
      const originOk = (isMonitorUiPath && isGameClientApiPath)
        ? (isExtOrEmptyOrigin || isAllowedMonitorOrigin(originHdr) || isAllowedGameClientOrigin(originHdr))
        : (isMonitorUiPath
            ? (isExtOrEmptyOrigin || isAllowedMonitorOrigin(originHdr))
            : (isGameClientApiPath ? (isExtOrEmptyOrigin || isAllowedGameClientOrigin(originHdr)) : (isExtOrEmptyOrigin || isAllowedMonitorOrigin(originHdr))));
      if (!originOk) return sendJson(res, 403, { ok: false, error: 'FORBIDDEN_ORIGIN' });
    }
    let providedToken = String(req.headers['x-edison-token'] || '');
    if (!providedToken && isQueryAuthAllowedPath) {
      try { providedToken = String(new URL(req.url, activeUrl).searchParams.get('tk') || ''); } catch (_) {}
    }
    const tokenOk = tokenEquals(providedToken, keys.token) || (isMonitorUiPath && keys.monitorToken && tokenEquals(providedToken, keys.monitorToken));
    if (!tokenOk) {
      return sendJson(res, 401, { ok: false, error: 'UNAUTHORIZED' });
    }

    if (req.method === 'GET' && urlPath === '/api/rev') {
      const fpAudit = recordAndAuditClientFp(parseFpQueryFromUrl(req.url), Date.now());
      return sendJson(res, 200, {
        ok: true,
        rev: globalRev,
        updatedAt: Math.max(profilesState.updatedAt || 0, secretsState.updatedAt || 0),
        profileCount: Object.keys(profilesState.profiles || {}).length,
        secretCount: Object.keys(secretsState.profileSecrets || {}).length + Object.keys(secretsState.accountSecrets || {}).length,
        ...(fpAudit ? { fpAudit } : {})
      });
    }

    if (req.method === 'GET' && urlPath === '/api/sync') {
      const fpAudit = recordAndAuditClientFp(parseFpQueryFromUrl(req.url), Date.now());
      return sendJson(res, 200, {
        ok: true,
        rev: globalRev,
        profilesData: profilesState,
        secretsData: secretsState,
        ...(fpAudit ? { fpAudit } : {}),
        meta: {
          dataDir: paths.dataDir,
          profileCount: Object.keys(profilesState.profiles || {}).length,
          secretCount: Object.keys(secretsState.profileSecrets || {}).length + Object.keys(secretsState.accountSecrets || {}).length
        }
      });
    }

    if (req.method === 'POST' && urlPath === '/api/peer/script-sync') {
      let body;
      try {
        body = await readJsonBody(req);
      } catch (err) {
        return sendJson(res, err.message === 'PAYLOAD_TOO_LARGE' ? 413 : 400, { ok: false, error: err.message });
      }
      const content = typeof body?.content === 'string' ? body.content : '';
      const incomingVer = String(body?.version || '').trim();
      if (content.length < 50000 || !content.includes('// ==UserScript==') || !/EDISON_VERSION\s*=/.test(content) || !parseEdisonSemver(incomingVer)) {
        return sendJson(res, 400, { ok: false, error: 'INVALID_SCRIPT_CONTENT' });
      }
      const expectedSha1 = String(body?.sha1 || '').trim().toLowerCase();
      if (expectedSha1) {
        const actualSha1 = crypto.createHash('sha1').update(content, 'utf8').digest('hex');
        if (actualSha1 !== expectedSha1) {
          return sendJson(res, 400, { ok: false, error: 'SHA1_MISMATCH' });
        }
      }
      const curSnap = readScriptSnapshot(latestScriptFile, latestCache);
      const cmp = (curSnap && curSnap.version) ? compareEdisonSemver(incomingVer, curSnap.version) : 1;
      const sameVerNewSha = cmp === 0 && !!expectedSha1 && curSnap && curSnap.sha1 !== expectedSha1;
      let scriptUpdated = false;
      let nextSnap = curSnap;
      if (cmp > 0 || sameVerNewSha) {
        try {
          atomicWriteFile(latestScriptFile, content);
          latestCache.checkedAt = 0;
          latestCache.entry = null;
          nextSnap = readScriptSnapshot(latestScriptFile, latestCache);
          scriptUpdated = true;
          console.log('[EdisonPeerSync] 已接收主控端推送更新腳本：v' + (nextSnap ? nextSnap.version : incomingVer) + (sameVerNewSha ? ('（同版修補 #' + expectedSha1.slice(0, 8) + '）') : ''));
        } catch (err) {
          return sendJson(res, 500, { ok: false, error: String(err?.message || err) });
        }
      }
      // Optional loader shell sync
      let loaderUpdated = false;
      let loaderVerOut = '';
      const loaderContent = typeof body?.loaderContent === 'string' ? body.loaderContent : '';
      const loaderVer = String(body?.loaderVersion || '').trim();
      const loaderSha1 = String(body?.loaderSha1 || '').trim().toLowerCase();
      if (loaderScriptFile && loaderContent.length >= 2000 && loaderContent.includes('// ==UserScript==') && loaderContent.includes('EDISON_LOADER') && parseEdisonSemver(loaderVer)) {
        const actualLoaderSha = crypto.createHash('sha1').update(loaderContent, 'utf8').digest('hex');
        if (!loaderSha1 || actualLoaderSha === loaderSha1) {
          const curLoader = readScriptSnapshot(loaderScriptFile, loaderCache);
          const lCmp = (curLoader && curLoader.version) ? compareEdisonSemver(loaderVer, curLoader.version) : 1;
          if (lCmp > 0 || (lCmp === 0 && curLoader && curLoader.sha1 !== actualLoaderSha)) {
            try {
              atomicWriteFile(loaderScriptFile, loaderContent);
              loaderCache.checkedAt = 0;
              loaderCache.entry = null;
              const nextLoader = readScriptSnapshot(loaderScriptFile, loaderCache);
              loaderUpdated = true;
              loaderVerOut = nextLoader ? nextLoader.version : loaderVer;
              console.log('[EdisonPeerSync] 已同步更新本機載入殼：v' + loaderVerOut);
            } catch (_) {}
          }
        }
      }
      if (scriptUpdated || loaderUpdated) scheduleMonitorBroadcast(true);
      return sendJson(res, 200, {
        ok: true,
        updated: scriptUpdated,
        version: nextSnap ? nextSnap.version : incomingVer,
        loaderUpdated,
        loaderVersion: loaderVerOut
      });
    }

    if (req.method === 'POST' && urlPath === '/api/sync') {
      let body;
      try {
        body = await readJsonBody(req);
      } catch (err) {
        return sendJson(res, err.message === 'PAYLOAD_TOO_LARGE' ? 413 : 400, { ok: false, error: err.message });
      }
      const now = Date.now();
      const fpAudit = recordAndAuditClientFp(body && body.fpReport, now);
      const wantSecrets = body.syncSecrets !== false;
      const pMerged = mergeProfilesState(profilesState, body.profilesData, now);
      const sMerged = wantSecrets
        ? mergeSecretsState(secretsState, body.secretsData, now)
        : { state: secretsState, changed: false };
      profilesState = pMerged.state;
      secretsState = sMerged.state;
      persistAll(pMerged.changed, sMerged.changed);
      return sendJson(res, 200, {
        ok: true,
        rev: globalRev,
        merged: { profilesChanged: pMerged.changed, secretsChanged: sMerged.changed },
        profilesData: profilesState,
        secretsData: wantSecrets ? secretsState : null,
        ...(fpAudit ? { fpAudit } : {}),
        meta: {
          dataDir: paths.dataDir,
          profileCount: Object.keys(profilesState.profiles || {}).length,
          secretCount: Object.keys(secretsState.profileSecrets || {}).length + Object.keys(secretsState.accountSecrets || {}).length
        }
      });
    }

    if (req.method === 'POST' && urlPath === '/api/monitor/report') {
      try { req.socket?.setNoDelay?.(true); } catch (_) {}
      let body;
      try {
        body = await readJsonBody(req, 131072);
      } catch (err) {
        return sendJson(res, err.message === 'PAYLOAD_TOO_LARGE' ? 413 : 400, { ok: false, error: err.message });
      }
      const r = ingestMonitorTelemetry(body, 'http');
      return sendJson(res, r.ok ? 200 : 400, r);
    }

    if (req.method === 'POST' && urlPath === '/api/monitor/control') {
      try { req.socket?.setNoDelay?.(true); } catch (_) {}
      let body;
      try {
        body = await readJsonBody(req, 131072);
      } catch (err) {
        return sendJson(res, err.message === 'PAYLOAD_TOO_LARGE' ? 413 : 400, { ok: false, error: err.message });
      }
      if (body?.action === 'native-auto-settings' && Array.isArray(body?.payload?.sections) && body.payload.sections.length === 0) {
        return sendJson(res, 400, { ok: false, error: 'EMPTY_SECTIONS' });
      }
      const r = await dispatchMonitorControl(body);
      if (r.ok && body?.action === 'follow-char-stop' && monitorFollowChar.active) {
        const stopSet = new Set((r.dispatched || []).map(d => d.tabId).filter(Boolean));
        if (stopSet.size > 0) {
          monitorFollowChar.followerTabs = monitorFollowChar.followerTabs.filter(tid => !stopSet.has(tid));
          if (monitorFollowChar.followerMeta) for (const tid of stopSet) monitorFollowChar.followerMeta.delete(tid);
          if (monitorFollowChar.followerTabs.length === 0) {
            monitorFollowChar.active = false;
            monitorFollowChar.targetTabId = '';
            monitorFollowChar.targetCharKey = '';
            monitorFollowChar.targetCharId = 0;
            monitorFollowChar.targetCharName = '';
          }
          monitorFollowChar.updatedAt = Date.now();
          scheduleMonitorBroadcast(true);
        }
      }
      if (r.ok && body?.action === 'native-auto-settings' && body?.payload && typeof body.payload === 'object' && !Array.isArray(body.payload)) {
        const cleanCfg = { ...body.payload };
        delete cleanCfg.startGameAuto;
        groupAutoActive = cleanCfg;
        saveGroupAutoPresets();
        scheduleMonitorBroadcast(true);
      }
      return sendJson(res, r.ok ? 200 : 400, r);
    }

    if (req.method === 'GET' && urlPath === '/api/monitor/visible-accounts') {
      const liveChars = buildMonitorSnapshot(Date.now()).characters || [];
      return sendJson(res, 200, { ok: true, accountFilter: buildMonitorAccountFilterView(liveChars) });
    }

    if (req.method === 'POST' && urlPath === '/api/monitor/visible-accounts') {
      let body;
      try {
        body = await readJsonBody(req, 65536);
      } catch (err) {
        return sendJson(res, err.message === 'PAYLOAD_TOO_LARGE' ? 413 : 400, { ok: false, error: err.message });
      }
      const liveChars = buildMonitorSnapshot(Date.now()).characters || [];
      const enabled = !!body?.enabled;
      const keys = Array.isArray(body?.keys)
        ? [...new Set(body.keys.map(x => String(x || '').trim().slice(0, 128)).filter(Boolean))].slice(0, 200)
        : [];
      const pruneOffline = body?.action === 'prune-offline';
      const baseView = buildMonitorAccountFilterView(liveChars);
      const liveKeySet = new Set(liveChars.map(c => String(c?.charKey || c?.tabId || '').trim()).filter(Boolean));
      const keepKeySet = new Set(keys);
      const knownMap = new Map();
      for (const k of baseView.known) {
        if (pruneOffline && !liveKeySet.has(k.charKey) && !keepKeySet.has(k.charKey)) continue;
        knownMap.set(k.charKey, k);
      }
      if (Array.isArray(body?.known)) {
        for (const rawK of body.known) {
          const clean = sanitizeKnownAccount(rawK);
          if (clean && !knownMap.has(clean.charKey)) knownMap.set(clean.charKey, clean);
        }
      }
      monitorAccountFilter = {
        enabled,
        keys,
        known: [...knownMap.values()].slice(0, 150),
        updatedAt: Date.now()
      };
      saveMonitorAccountFilter();
      scheduleMonitorBroadcast(true);
      return sendJson(res, 200, { ok: true, accountFilter: buildMonitorAccountFilterView(liveChars) });
    }

    if (req.method === 'GET' && urlPath === '/api/monitor/human-profile') {
      const snapH = buildMonitorSnapshot(Date.now());
      return sendJson(res, 200, { ok: true, humanProfile: snapH.humanProfile });
    }

    if (req.method === 'POST' && urlPath === '/api/monitor/human-profile') {
      let body;
      try {
        body = await readJsonBody(req, 16384);
      } catch (err) {
        return sendJson(res, err.message === 'PAYLOAD_TOO_LARGE' ? 413 : 400, { ok: false, error: err.message });
      }
      if (body?.syncClients === true && !body?._fromHub) {
        const invalid = monitorScopeError(body.targets);
        if (invalid) return sendJson(res, 400, invalid);
      }
      const nextP = body?.profile !== undefined ? String(body.profile || '').trim() : monitorHumanProfileState.profile;
      if (!MONITOR_HUMAN_PROFILES[nextP]) return sendJson(res, 400, { ok: false, error: 'INVALID_HUMAN_PROFILE' });
      const nextPol = sanitizeMonitorHumanPolicy(body?.policy || body, monitorHumanProfileState.policy);
      monitorHumanProfileState = { profile: nextP, policy: nextPol, updatedAt: Date.now() };
      saveMonitorHumanProfile();
      // Forward updated human profile + policy to all reachable remote hosts so multi-host nodes stay aligned
      if (!body?._fromHub) {
        const nowHp = Date.now();
        for (const ns of remoteNodeStates.values()) {
          if (!isRemoteNodeReachable(ns, nowHp)) continue;
          const base = String(ns.cfg.url || ns.cfg.httpBase || ('http://127.0.0.1:' + ns.cfg.localPort)).replace(/\/+$/, '');
          if (!base) continue;
          fetch(base + '/api/monitor/human-profile', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'X-Edison-Token': ns.cfg.token || keys.token },
            body: JSON.stringify({ profile: nextP, policy: nextPol, _fromHub: true }),
            signal: AbortSignal.timeout(4000)
          }).catch(() => {});
        }
      }
      let syncResult = null;
      if (body?.syncClients === true && !body?._fromHub) {
        const syncTargets = body.targets ?? 'all';
        try {
          syncResult = await dispatchMonitorControl({
            action: 'squad-human-profile',
            targets: syncTargets,
            payload: buildHumanClientSyncPayload(nextP, nextPol),
            skipPk: body?.skipPk === true,
            staggerMs: 0,
            humanStagger: nextP !== 'off'
          });
        } catch (_) {
          syncResult = { ok: false, error: 'DISPATCH_RESULT_UNKNOWN', dispatchedCount: 0 };
        }
      }
      scheduleMonitorBroadcast(true);
      const snapH = buildMonitorSnapshot(Date.now());
      return sendJson(res, 200, { ok: true, humanProfile: snapH.humanProfile, ...(syncResult ? { syncResult } : {}) });
    }

    if (req.method === 'POST' && urlPath === '/api/monitor/human-profile/reset-audit') {
      monitorHumanAudit.startedAt = Date.now();
      monitorHumanAudit.totalDispatches = 0;
      monitorHumanAudit.ipCollisionsAvoided = 0;
      monitorHumanAudit.tabCooldownPads = 0;
      monitorHumanAudit.antiStackApplied = 0;
      monitorHumanAudit.autoSyncedTabs = 0;
      monitorHumanAudit.autoLoopHumanized = 0;
      monitorHumanAudit.recentDispatches = [];
      scheduleMonitorBroadcast(true);
      return sendJson(res, 200, { ok: true });
    }

    if (req.method === 'GET' && urlPath === '/api/monitor/auto-revive') {
      return sendJson(res, 200, { ok: true, autoRevive: { ...monitorAutoReviveState } });
    }

    if (req.method === 'POST' && urlPath === '/api/monitor/auto-revive') {
      let body;
      try {
        body = await readJsonBody(req, 16384);
      } catch (err) {
        return sendJson(res, err.message === 'PAYLOAD_TOO_LARGE' ? 413 : 400, { ok: false, error: err.message });
      }
      monitorAutoReviveState = {
        enabled: body?.enabled !== undefined ? !!body.enabled : monitorAutoReviveState.enabled,
        delaySec: body?.delaySec != null ? Math.max(1, Math.min(15, Math.round(Number(body.delaySec) || 3))) : monitorAutoReviveState.delaySec,
        resumeMoveAll: body?.resumeMoveAll !== undefined ? !!body.resumeMoveAll : monitorAutoReviveState.resumeMoveAll,
        maxRetries: body?.maxRetries != null ? Math.max(1, Math.min(8, Math.round(Number(body.maxRetries) || 3))) : monitorAutoReviveState.maxRetries,
        updatedAt: Date.now()
      };
      saveMonitorAutoRevive();
      scheduleMonitorBroadcast(true);
      // Forward auto-revive config to all reachable remote hosts so all 4 hosts stay aligned
      if (!body?._fromHub) {
        const nowAr = Date.now();
        for (const ns of remoteNodeStates.values()) {
          if (!isRemoteNodeReachable(ns, nowAr)) continue;
          const base = String(ns.cfg.httpBase || '').replace(/\/+$/, '');
          if (!base) continue;
          fetch(base + '/api/monitor/auto-revive', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'X-Edison-Token': ns.cfg.token || keys.token },
            body: JSON.stringify({ ...monitorAutoReviveState, _fromHub: true }),
            signal: AbortSignal.timeout(4000)
          }).catch(() => {});
        }
      }
      try {
        await dispatchMonitorControl({
          action: 'auto-revive-cfg',
          targets: 'all',
          payload: { enabled: monitorAutoReviveState.enabled, delaySec: monitorAutoReviveState.delaySec },
          skipPk: false,
          staggerMs: 0
        });
      } catch (_) {}
      return sendJson(res, 200, { ok: true, autoRevive: { ...monitorAutoReviveState } });
    }

    if (req.method === 'GET' && urlPath === '/api/monitor/hit-return') {
      const now = Date.now();
      const chars = buildMonitorSnapshot(now).characters || [];
      return sendJson(res, 200, { ok: true, hitReturn: buildHitReturnView(chars, now) });
    }

    if (req.method === 'POST' && urlPath === '/api/monitor/hit-return') {
      let body;
      try { body = await readJsonBody(req, 32768); }
      catch (err) { return sendJson(res, err.message === 'PAYLOAD_TOO_LARGE' ? 413 : 400, { ok: false, error: err.message }); }
      const now = Date.now();
      const act = String(body?.action || 'config').trim();
      const invalid = monitorBodyScopeError(body, { legacyNull: true });
      if (invalid) return sendJson(res, 400, invalid);
      const chars = buildMonitorSnapshot(now).characters || [];
      const resolveTargetChars = () => {
        if (Array.isArray(body?.targets)) {
          const want = new Set(body.targets.map(x => String(x || '').trim()).filter(Boolean));
          return chars.filter(c => want.has(String(c.tabId || '')) || want.has(String(c.charKey || '')));
        }
        return chars;
      };
      if (act === 'anchor') {
        const list = resolveTargetChars().filter(c => c && c.online && c.inWorld && c.mapId != null);
        let cnt = 0;
        for (const c of list) {
          const ck = String(c.charKey || c.tabId || '').trim();
          if (!ck) continue;
          const sp = {
            mapId: Math.round(Number(c.mapId)),
            x: c.x != null ? Math.round(Number(c.x)) : null,
            y: c.y != null ? Math.round(Number(c.y)) : null,
            mapName: c.mapName || ('地圖 ' + c.mapId),
            spotName: c.mapName || ('地圖 ' + c.mapId),
            autoMode: c.edisonAutoOn ? 'edison' : 'game'
          };
          anchorHitReturnSpot(ck, sp, now);
          const rec = getHitReturnRec(ck);
          if (rec.spot) rec.spot.locked = true;
          if (rec.stage === 'stopped-limit') { rec.stage = 'watching'; rec.hitTimes = []; }
          cnt++;
        }
        scheduleMonitorBroadcast(true);
        return sendJson(res, 200, { ok: true, anchoredCount: cnt, hitReturn: buildHitReturnView(chars, now), msg: cnt > 0 ? ('📍 已鎖定 ' + cnt + ' 隻角色目前座標為被打飛回掛點') : '⚠ 沒有可鎖定的在線角色' });
      }
      if (act === 'reset') {
        const list = resolveTargetChars();
        const resumeStopped = body?.resumeStopped === true;
        let resetCnt = 0, resumedCnt = 0;
        for (const c of list) {
          const ck = String(c?.charKey || c?.tabId || '').trim();
          const rec = ck ? monitorHitReturnTrack.get(ck) : null;
          if (!rec) continue;
          const wasStopped = rec.stage === 'stopped-limit';
          rec.hitTimes = [];
          rec.lastHitReason = '';
          rec.lastHitAt = 0;
          if (wasStopped || rec.stage === 'waiting-return') {
            rec.stage = rec.spot ? 'watching' : 'idle';
            rec.returnAt = 0;
          }
          resetCnt++;
          if (resumeStopped && wasStopped && rec.spot && c.tabId && c.online && c.inWorld && !c.dead) {
            rec.stage = 'returning';
            rec.returningSince = now;
            rec.lastDispatchAt = now;
            resumedCnt++;
            dispatchMonitorControl({
              action: 'group-hunt',
              targets: [c.tabId],
              payload: {
                mapId: rec.spot.mapId, x: rec.spot.x, y: rec.spot.y,
                teleportId: rec.spot.teleportId || 0, toiFloor: rec.spot.toiFloor || 0,
                spotName: rec.spot.spotName || ('地圖 ' + rec.spot.mapId),
                autoMode: rec.spot.autoMode || 'game',
                patrolRadius: 16, arriveRadius: 2,
                autoRevive: !!monitorAutoReviveState.enabled
              },
              skipPk: true, staggerMs: 0
            }).catch(() => {});
          }
        }
        scheduleMonitorBroadcast(true);
        return sendJson(res, 200, { ok: true, resetCount: resetCnt, resumedCount: resumedCnt, hitReturn: buildHitReturnView(chars, now), msg: '↺ 已重置 ' + resetCnt + ' 隻被打飛次數' + (resumedCnt > 0 ? ('，並派發 ' + resumedCnt + ' 隻停掛角色返回掛機點') : '') });
      }
      // Default: update config
      monitorHitReturnCfg = {
        enabled: body?.enabled !== undefined ? !!body.enabled : monitorHitReturnCfg.enabled,
        maxHits: body?.maxHits != null ? Math.max(1, Math.min(20, Math.round(Number(body.maxHits) || 3))) : monitorHitReturnCfg.maxHits,
        delaySec: body?.delaySec != null ? Math.max(2, Math.min(180, Math.round(Number(body.delaySec) || 8))) : monitorHitReturnCfg.delaySec,
        windowMin: body?.windowMin != null ? Math.max(0, Math.min(720, Math.round(Number(body.windowMin) || 0))) : monitorHitReturnCfg.windowMin,
        countDeath: body?.countDeath !== undefined ? !!body.countDeath : monitorHitReturnCfg.countDeath,
        updatedAt: now
      };
      // When turning ON, auto-anchor currently hunting characters immediately!
      if (monitorHitReturnCfg.enabled) {
        for (const c of chars) {
          if (!c || !c.online || !c.inWorld || c.dead || c.zoneKind === 'safe' || !(c.gameAutoOn || c.edisonAutoOn) || c.mapId == null) continue;
          const ck = String(c.charKey || c.tabId || '').trim();
          if (ck && !getHitReturnRec(ck).spot) {
            anchorHitReturnSpot(ck, {
              mapId: Math.round(Number(c.mapId)), x: c.x != null ? Math.round(Number(c.x)) : null, y: c.y != null ? Math.round(Number(c.y)) : null,
              mapName: c.mapName || ('地圖 ' + c.mapId), spotName: c.mapName || ('地圖 ' + c.mapId),
              autoMode: c.edisonAutoOn ? 'edison' : 'game'
            }, now);
          }
        }
      }
      saveMonitorHitReturnCfg();
      scheduleMonitorBroadcast(true);
      return sendJson(res, 200, {
        ok: true,
        hitReturn: buildHitReturnView(chars, now),
        msg: monitorHitReturnCfg.enabled
          ? ('🛡 被打飛自動回掛已開啟（超過 ' + monitorHitReturnCfg.maxHits + ' 次停掛 · 等待 ' + monitorHitReturnCfg.delaySec + ' 秒回點）')
          : '⏸ 被打飛自動回掛已關閉'
      });
    }

    if (req.method === 'GET' && urlPath === '/api/monitor/accounts') {
      const now = Date.now();
      const liveChars = buildMonitorSnapshot(now).characters || [];
      return sendJson(res, 200, { ok: true, ...buildMonitorAccountsView(liveChars, now) });
    }

    if (req.method === 'POST' && urlPath === '/api/monitor/accounts') {
      let body;
      try {
        body = await readJsonBody(req, 131072);
      } catch (err) {
        return sendJson(res, err.message === 'PAYLOAD_TOO_LARGE' ? 413 : 400, { ok: false, error: err.message });
      }
      const now = Date.now();
      const action = String(body?.action || 'save').trim();
      const liveChars = buildMonitorSnapshot(now).characters || [];

      if (action === 'save') {
        const rawRec = body?.account && typeof body.account === 'object' ? body.account : body;
        const existIdx = rawRec?.id ? monitorAccountsStore.items.findIndex(x => x.id === String(rawRec.id)) : -1;
        const prev = existIdx >= 0 ? monitorAccountsStore.items[existIdx] : null;
        const clean = sanitizeMonitorAccount(rawRec, prev, now);
        if (!clean) return sendJson(res, 400, { ok: false, error: 'INVALID_ACCOUNT', msg: '帳號名稱不可為空' });
        if (clean.boundTabId) {
          for (const it of monitorAccountsStore.items) {
            if (it.id !== clean.id && it.boundTabId === clean.boundTabId) it.boundTabId = '';
          }
        }
        if (existIdx >= 0) monitorAccountsStore.items[existIdx] = clean;
        else monitorAccountsStore.items.push(clean);
        saveMonitorAccountsStore();
        // Mirror encrypted account password into sync secretsState using canonical { p, updatedAt } schema
        const acctLowKey = clean.account.toLowerCase();
        if (acctLowKey && !isUnsafeObjKey(acctLowKey)) {
          if (!secretsState.accountSecrets || typeof secretsState.accountSecrets !== 'object') secretsState.accountSecrets = Object.create(null);
          if (!secretsState.deletedSecrets || typeof secretsState.deletedSecrets !== 'object') secretsState.deletedSecrets = Object.create(null);
          const prevSecObj = secretsState.accountSecrets[acctLowKey];
          const prevPw = typeof prevSecObj === 'string' ? prevSecObj : (prevSecObj && typeof prevSecObj.p === 'string' ? prevSecObj.p : '');
          if (clean.password && (prevPw !== clean.password || typeof prevSecObj !== 'object')) {
            secretsState.accountSecrets[acctLowKey] = { p: clean.password, updatedAt: now };
            delete secretsState.deletedSecrets['acct:' + acctLowKey];
            secretsState.updatedAt = now;
            persistAll(false, true);
          } else if (rawRec?.clearPassword === true && secretsState.accountSecrets[acctLowKey]) {
            const otherHas = monitorAccountsStore.items.some(x => x.id !== clean.id && x.account.toLowerCase() === acctLowKey && x.password);
            if (!otherHas) {
              delete secretsState.accountSecrets[acctLowKey];
              secretsState.deletedSecrets['acct:' + acctLowKey] = now;
              secretsState.updatedAt = now;
              persistAll(false, true);
            }
          }
        }
        pushMonitorLoginEvent({
          at: now,
          sev: 'info',
          kind: prev ? 'edit' : 'add',
          account: clean.account,
          charName: clean.charName,
          hostLabel: clean.hostTag || '管理庫',
          stage: 'saved',
          msg: (prev ? '已更新帳號設定' : '已新增帳號至管理庫') + (clean.charName ? ('（' + clean.charName + ' · 欄' + clean.slot + '）') : '')
        });
        if (!body?._fromHub && clean.password) {
          const nowFwd = Date.now();
          for (const ns of remoteNodeStates.values()) {
            if (!isRemoteNodeReachable(ns, nowFwd)) continue;
            const base = String(ns.cfg.url || ns.cfg.httpBase || ('http://127.0.0.1:' + ns.cfg.localPort)).replace(/\/+$/, '');
            if (!base) continue;
            fetch(base + '/api/monitor/accounts', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json', 'X-Edison-Token': ns.cfg.token || keys.token },
              body: JSON.stringify({
                action: 'batch-credentials',
                _fromHub: true,
                createMissing: false,
                items: [{ account: clean.account, password: clean.password, server: clean.server, charName: clean.charName, slot: clean.slot }]
              }),
              signal: AbortSignal.timeout(4000)
            }).catch(() => {});
          }
        }
        scheduleMonitorBroadcast(true);
        return sendJson(res, 200, { ok: true, savedId: clean.id, ...buildMonitorAccountsView(liveChars, now) });
      }

      if (action === 'batch-credentials') {
        const uniformPassword = typeof body?.uniformPassword === 'string' ? body.uniformPassword.slice(0, 128) : '';
        const reqIds = Array.isArray(body?.ids) && body.ids.length ? new Set(body.ids.map(String)) : null;
        const missingOnly = body?.missingOnly === true;
        const createMissing = body?.createMissing !== false;
        const rawItems = Array.isArray(body?.items) ? body.items.slice(0, 200) : [];
        const touchedAccounts = [];
        let updatedCount = 0;
        let createdCount = 0;
        let secretsDirty = false;
        const mirrorSecret = (acctName, pwd) => {
          const k = String(acctName || '').trim().toLowerCase();
          if (!k || !pwd || isUnsafeObjKey(k)) return;
          if (!secretsState.accountSecrets || typeof secretsState.accountSecrets !== 'object') secretsState.accountSecrets = Object.create(null);
          if (!secretsState.deletedSecrets || typeof secretsState.deletedSecrets !== 'object') secretsState.deletedSecrets = Object.create(null);
          const prevObj = secretsState.accountSecrets[k];
          const prevPw = typeof prevObj === 'string' ? prevObj : (prevObj && typeof prevObj.p === 'string' ? prevObj.p : '');
          if (prevPw !== pwd || typeof prevObj !== 'object') {
            secretsState.accountSecrets[k] = { p: pwd, updatedAt: now };
            delete secretsState.deletedSecrets['acct:' + k];
            secretsState.updatedAt = now;
            secretsDirty = true;
          }
        };

        if (uniformPassword) {
          const curView = buildMonitorAccountsView(liveChars, now);
          const viewById = new Map((curView.accounts || []).map(a => [a.id, a]));
          for (const it of monitorAccountsStore.items) {
            if (reqIds && !reqIds.has(it.id)) continue;
            if (missingOnly) {
              const v = viewById.get(it.id);
              const sec = resolveServerSecretForAccount(it);
              if (sec.password || v?.hasPassword) continue;
            }
            it.password = uniformPassword;
            it.rememberOnClient = true;
            it.updatedAt = now;
            mirrorSecret(it.account, uniformPassword);
            touchedAccounts.push(it);
            updatedCount++;
          }
        }

        for (const raw of rawItems) {
          if (!raw || typeof raw !== 'object') continue;
          const rawId = String(raw.id || '').trim();
          const rawAcct = String(raw.account || '').trim().slice(0, 80);
          const rawPwd = typeof raw.password === 'string' ? raw.password.slice(0, 128) : '';
          const rawSrv = typeof raw.server === 'string' && raw.server.trim()
            ? raw.server.trim().toLowerCase().replace(/[^a-z0-9_-]/g, '').slice(0, 16)
            : '';
          let existIdx = rawId ? monitorAccountsStore.items.findIndex(x => x.id === rawId) : -1;
          if (existIdx < 0 && rawAcct) {
            const aLow = rawAcct.toLowerCase();
            existIdx = monitorAccountsStore.items.findIndex(x => x.account.toLowerCase() === aLow && (!rawSrv || x.server.toLowerCase() === rawSrv));
            if (existIdx < 0) existIdx = monitorAccountsStore.items.findIndex(x => x.account.toLowerCase() === aLow);
          }
          if (existIdx >= 0) {
            const prev = monitorAccountsStore.items[existIdx];
            if (rawAcct) prev.account = rawAcct;
            if (rawPwd) { prev.password = rawPwd; prev.rememberOnClient = true; mirrorSecret(prev.account, rawPwd); }
            if (rawSrv) prev.server = rawSrv;
            if (typeof raw.charName === 'string' && raw.charName.trim()) prev.charName = raw.charName.trim().slice(0, 48);
            if (raw.slot != null && Number.isFinite(Number(raw.slot))) prev.slot = Math.max(1, Math.min(5, Math.round(Number(raw.slot))));
            if (typeof raw.groupTag === 'string') prev.groupTag = raw.groupTag.trim().slice(0, 32);
            if (typeof raw.hostTag === 'string' && raw.hostTag.trim()) prev.hostTag = raw.hostTag.trim().slice(0, 32);
            if (typeof raw.chromeProfile === 'string' && raw.chromeProfile.trim()) prev.chromeProfile = raw.chromeProfile.trim().slice(0, 48);
            if (typeof raw.postLoginAuto === 'string' && ['none', 'game', 'edison', 'path'].includes(raw.postLoginAuto)) prev.postLoginAuto = raw.postLoginAuto;
            if (typeof raw.autoLoginOn === 'boolean') prev.autoLoginOn = raw.autoLoginOn;
            prev.updatedAt = now;
            touchedAccounts.push(prev);
            updatedCount++;
          } else if (createMissing && rawAcct && monitorAccountsStore.items.length < 200) {
            const clean = sanitizeMonitorAccount({
              account: rawAcct,
              password: rawPwd,
              server: rawSrv || 's3',
              charName: String(raw.charName || '').trim().slice(0, 48),
              slot: Number(raw.slot) || 1,
              groupTag: String(raw.groupTag || '').trim().slice(0, 32),
              hostTag: String(raw.hostTag || '').trim().slice(0, 32),
              chromeProfile: String(raw.chromeProfile || '').trim().slice(0, 48),
              postLoginAuto: ['none', 'game', 'edison', 'path'].includes(raw.postLoginAuto) ? raw.postLoginAuto : monitorAccountsStore.config.defaultPostLoginAuto,
              autoLoginOn: raw.autoLoginOn !== false,
              rememberOnClient: true
            }, null, now);
            if (clean) {
              monitorAccountsStore.items.push(clean);
              if (clean.password) mirrorSecret(clean.account, clean.password);
              touchedAccounts.push(clean);
              createdCount++;
            }
          }
        }

        if (updatedCount > 0 || createdCount > 0) {
          saveMonitorAccountsStore();
          if (secretsDirty) persistAll(false, true);
          pushMonitorLoginEvent({
            at: now, sev: 'ok', kind: 'batch-cred', account: '', charName: '', hostLabel: '管理庫', stage: 'saved',
            msg: `🔑 已批次更新 ${updatedCount} 筆` + (createdCount ? `、新增 ${createdCount} 筆` : '') + '加密帳密（同步寫入密鑰庫）'
          });
          if (!body?._fromHub && touchedAccounts.length > 0) {
            const fwdItems = touchedAccounts.filter(x => x.password).map(x => ({
              account: x.account, password: x.password, server: x.server, charName: x.charName, slot: x.slot
            }));
            if (fwdItems.length) {
              const nowFwd = Date.now();
              for (const ns of remoteNodeStates.values()) {
                if (!isRemoteNodeReachable(ns, nowFwd)) continue;
                const base = String(ns.cfg.url || ns.cfg.httpBase || ('http://127.0.0.1:' + ns.cfg.localPort)).replace(/\/+$/, '');
                if (!base) continue;
                fetch(base + '/api/monitor/accounts', {
                  method: 'POST',
                  headers: { 'Content-Type': 'application/json', 'X-Edison-Token': ns.cfg.token || keys.token },
                  body: JSON.stringify({ action: 'batch-credentials', _fromHub: true, createMissing: false, items: fwdItems }),
                  signal: AbortSignal.timeout(5000)
                }).catch(() => {});
              }
            }
          }
        }

        let filledTabsCount = 0;
        if (body?.alsoFillLiveTabs === true && !body?._fromHub) {
          const freshView = buildMonitorAccountsView(liveChars, now);
          const touchedIdSet = new Set(touchedAccounts.map(x => x.id));
          const triggerLogin = body?.triggerLogin === true;
          const fillTasks = [];
          for (const row of freshView.accounts) {
            if (!row.matchedTabId || row.inWorld) continue;
            if (touchedIdSet.size && !touchedIdSet.has(row.id) && body?.fillAllOpenTabs !== true) continue;
            const acctObj = monitorAccountsStore.items.find(x => x.id === row.id);
            if (!acctObj) continue;
            const sec = resolveServerSecretForAccount(acctObj);
            if (!sec.password && !acctObj.account) continue;
            const isMaint = row.loginStage === 'maint';
            fillTasks.push(dispatchMonitorControl({
              action: 'login-control',
              targets: [row.matchedTabId],
              payload: {
                sub: 'apply-login',
                account: acctObj.account,
                ...(sec.password ? { password: sec.password } : {}),
                charName: acctObj.charName,
                slot: acctObj.slot,
                autoMatchChar: acctObj.autoMatchChar,
                stopOnKick: acctObj.stopOnKick,
                watchdogOn: acctObj.watchdogOn,
                postLoginAuto: acctObj.postLoginAuto,
                remember: acctObj.rememberOnClient !== false,
                loginAutoOn: acctObj.autoLoginOn,
                triggerNow: triggerLogin && !isMaint,
                forceSwitch: false
              },
              skipPk: false,
              humanStagger: false,
              staggerMs: 0,
              _staggerSlots: [fillTasks.length * 80]
            }).catch(() => null));
          }
          if (fillTasks.length) {
            const fRes = await Promise.all(fillTasks);
            filledTabsCount = fRes.filter(r => r?.ok && (Number(r.dispatchedCount) || 0) > 0).length;
            if (filledTabsCount > 0) {
              pushMonitorLoginEvent({
                at: Date.now(), sev: 'ok', kind: 'auto-fill', account: '', charName: '', hostLabel: '跨主機', stage: 'apply-login',
                msg: `📥 已立即自動帶入帳密至 ${filledTabsCount} 個登入畫面分頁` + (triggerLogin ? '並觸發登入' : '')
              });
            }
          }
        }
        scheduleMonitorBroadcast(true);
        return sendJson(res, 200, {
          ok: true,
          updatedCount,
          createdCount,
          filledTabsCount,
          ...buildMonitorAccountsView(liveChars, Date.now())
        });
      }

      if (action === 'delete') {
        const ids = Array.isArray(body?.ids) ? body.ids.map(String) : (body?.id ? [String(body.id)] : []);
        if (!ids.length) return sendJson(res, 400, { ok: false, error: 'MISSING_ID' });
        const delSet = new Set(ids);
        const before = monitorAccountsStore.items.length;
        const removed = monitorAccountsStore.items.filter(x => delSet.has(x.id));
        monitorAccountsStore.items = monitorAccountsStore.items.filter(x => !delSet.has(x.id));
        if (monitorAccountsStore.items.length !== before) {
          saveMonitorAccountsStore();
          for (const r of removed.slice(0, 5)) {
            pushMonitorLoginEvent({ at: now, sev: 'warn', kind: 'delete', account: r.account, charName: r.charName, hostLabel: '管理庫', stage: 'deleted', msg: '已從帳號管理庫移除' });
          }
          scheduleMonitorBroadcast(true);
        }
        return sendJson(res, 200, { ok: true, deletedCount: before - monitorAccountsStore.items.length, ...buildMonitorAccountsView(liveChars, now) });
      }

      if (action === 'bind-tab') {
        const id = String(body?.id || '').trim();
        const tabId = String(body?.tabId || '').trim().slice(0, 96);
        const rec = monitorAccountsStore.items.find(x => x.id === id);
        if (!rec) return sendJson(res, 404, { ok: false, error: 'ACCOUNT_NOT_FOUND' });
        if (tabId) {
          for (const it of monitorAccountsStore.items) {
            if (it.id !== id && it.boundTabId === tabId) it.boundTabId = '';
          }
        }
        rec.boundTabId = tabId;
        rec.updatedAt = now;
        saveMonitorAccountsStore();
        pushMonitorLoginEvent({ at: now, sev: 'info', kind: 'bind', account: rec.account, charName: rec.charName, hostLabel: rec.hostTag || '管理庫', stage: tabId ? 'bound' : 'unbound', msg: tabId ? ('已綁定分頁 ' + tabId.slice(0, 18)) : '已解除分頁綁定' });
        scheduleMonitorBroadcast(true);
        return sendJson(res, 200, { ok: true, ...buildMonitorAccountsView(liveChars, now) });
      }

      if (action === 'batch-update') {
        const ids = Array.isArray(body?.ids) ? new Set(body.ids.map(String)) : null;
        const cleanServer = typeof body?.server === 'string'
          ? body.server.trim().toLowerCase().replace(/[^a-z0-9_-]/g, '').slice(0, 16)
          : '';
        let updatedCount = 0;
        for (const it of monitorAccountsStore.items) {
          if (ids && ids.size && !ids.has(it.id)) continue;
          if (typeof body?.autoLoginOn === 'boolean') it.autoLoginOn = body.autoLoginOn;
          if (typeof body?.stopOnKick === 'boolean') it.stopOnKick = body.stopOnKick;
          if (typeof body?.watchdogOn === 'boolean') it.watchdogOn = body.watchdogOn;
          if (typeof body?.enabled === 'boolean') it.enabled = body.enabled;
          if (typeof body?.autoMatchChar === 'boolean') it.autoMatchChar = body.autoMatchChar;
          if (typeof body?.postLoginAuto === 'string' && ['none', 'game', 'edison', 'path'].includes(body.postLoginAuto)) it.postLoginAuto = body.postLoginAuto;
          if (typeof body?.groupTag === 'string') it.groupTag = body.groupTag.trim().slice(0, 32);
          if (cleanServer) it.server = cleanServer;
          if (typeof body?.hostTag === 'string') it.hostTag = body.hostTag.trim().slice(0, 32);
          it.updatedAt = now;
          updatedCount++;
        }
        if (updatedCount > 0) {
          saveMonitorAccountsStore();
          scheduleMonitorBroadcast(true);
        }
        return sendJson(res, 200, { ok: true, updatedCount, ...buildMonitorAccountsView(liveChars, now) });
      }

      if (action === 'import-profiles') {
        const srvCounts = new Map();
        for (const lc of liveChars) {
          const s = String(lc?.server || '').trim().toLowerCase();
          if (s) srvCounts.set(s, (srvCounts.get(s) || 0) + 1);
        }
        let detectedSrv = 's3';
        let bestSrvCnt = 0;
        for (const [s, cnt] of srvCounts) {
          if (cnt > bestSrvCnt) { bestSrvCnt = cnt; detectedSrv = s; }
        }
        const existingKeys = new Set(monitorAccountsStore.items.map(x => (x.server + '|' + x.account.toLowerCase() + '|' + x.charName.toLowerCase())));
        let importedCount = 0;
        const profs = profilesState?.profiles || {};
        for (const [profName, entry] of Object.entries(profs)) {
          const cfg = entry?.settings || entry;
          if (!cfg || typeof cfg !== 'object') continue;
          const acct = String(cfg.loginAccount || '').trim().slice(0, 80);
          if (!acct) continue;
          const charName = String(cfg.loginCharName || (profName !== DEFAULT_PROFILE_NAME ? profName : '')).trim().slice(0, 48);
          const server = String(body?.defaultServer || detectedSrv).trim().toLowerCase().replace(/[^a-z0-9_-]/g, '').slice(0, 16) || 's3';
          const dupKey = server + '|' + acct.toLowerCase() + '|' + charName.toLowerCase();
          if (existingKeys.has(dupKey)) continue;
          const clean = sanitizeMonitorAccount({
            account: acct,
            server,
            charName,
            slot: Number(cfg.loginSlot) || 1,
            autoMatchChar: cfg.loginAutoMatchChar !== false,
            autoLoginOn: cfg.loginAutoOn === true || monitorAccountsStore.config.defaultRemember,
            stopOnKick: cfg.loginStopOnKick !== false,
            watchdogOn: cfg.loginWatchdogOn !== false,
            postLoginAuto: ['none', 'game', 'edison', 'path'].includes(cfg.loginPostAuto) ? cfg.loginPostAuto : (cfg.autoStartOnLoginOn ? 'edison' : monitorAccountsStore.config.defaultPostLoginAuto),
            rememberOnClient: monitorAccountsStore.config.defaultRemember,
            note: '匯入自設定檔：' + profName
          }, null, now);
          if (clean) {
            monitorAccountsStore.items.push(clean);
            existingKeys.add(dupKey);
            importedCount++;
            if (monitorAccountsStore.items.length >= 200) break;
          }
        }
        if (importedCount > 0) {
          saveMonitorAccountsStore();
          pushMonitorLoginEvent({ at: now, sev: 'ok', kind: 'import', account: '', charName: '', hostLabel: '設定檔', stage: 'imported', msg: '從現有角色設定檔匯入 ' + importedCount + ' 組帳號' });
          scheduleMonitorBroadcast(true);
        }
        return sendJson(res, 200, { ok: true, importedCount, ...buildMonitorAccountsView(liveChars, now) });
      }

      if (action === 'import-live') {
        const wantTabIds = Array.isArray(body?.tabIds) && body.tabIds.length ? new Set(body.tabIds.map(String)) : null;
        const curView = buildMonitorAccountsView(liveChars, now);
        const alreadyMatchedTabs = new Set((curView.accounts || []).map(a => a.matchedTabId).filter(Boolean));
        const existingByTab = new Set(monitorAccountsStore.items.map(x => x.boundTabId).filter(Boolean));
        const existingKeys = new Set(monitorAccountsStore.items.map(x => (x.server + '|' + x.account.toLowerCase() + '|' + x.charName.toLowerCase())));
        const existingAcctOnly = new Set(monitorAccountsStore.items.map(x => (x.server + '|' + x.account.toLowerCase())));
        let importedCount = 0;
        const cleanNm = (nm) => String(nm || '').replace(/^\[☁[^\]]+\]\s*/, '').replace(/^🔑\s*/, '').trim();
        for (const t of liveChars) {
          if (!t || t.basicOnly) continue;
          if (wantTabIds && !wantTabIds.has(String(t.tabId || ''))) continue;
          if (existingByTab.has(t.tabId) || (!wantTabIds && alreadyMatchedTabs.has(t.tabId))) continue;
          const acct = String(t.loginAccount || '').trim().slice(0, 80);
          const chNm = cleanNm(t.charName);
          if (!acct && !chNm) continue;
          const effAcct = acct || chNm;
          const srv = String(t.server || 's2').toLowerCase();
          const dupKey = srv + '|' + effAcct.toLowerCase() + '|' + chNm.toLowerCase();
          if (existingKeys.has(dupKey) || (!chNm && existingAcctOnly.has(srv + '|' + effAcct.toLowerCase()))) continue;
          const clean = sanitizeMonitorAccount({
            account: effAcct,
            server: srv,
            charName: chNm,
            slot: Number(t.loginSlot) || 1,
            autoMatchChar: t.loginAutoMatchChar !== false,
            hostTag: t.remoteNodeLabel || '本機',
            boundTabId: String(t.tabId || ''),
            autoLoginOn: true,
            stopOnKick: t.loginStopOnKick !== false,
            watchdogOn: t.loginWatchdogOn !== false,
            postLoginAuto: ['none', 'game', 'edison', 'path'].includes(t.loginPostAuto) ? t.loginPostAuto : monitorAccountsStore.config.defaultPostLoginAuto,
            rememberOnClient: monitorAccountsStore.config.defaultRemember,
            note: acct ? '匯入自線上分頁' : '匯入自線上角色（請補填登入帳號）'
          }, null, now);
          if (clean) {
            monitorAccountsStore.items.push(clean);
            existingByTab.add(t.tabId);
            existingKeys.add(dupKey);
            importedCount++;
            if (monitorAccountsStore.items.length >= 200) break;
          }
        }
        if (importedCount > 0) {
          saveMonitorAccountsStore();
          pushMonitorLoginEvent({ at: now, sev: 'ok', kind: 'import', account: '', charName: '', hostLabel: '線上分頁', stage: 'imported', msg: '從目前分頁匯入並綁定 ' + importedCount + ' 組帳號' });
          scheduleMonitorBroadcast(true);
        }
        return sendJson(res, 200, { ok: true, importedCount, ...buildMonitorAccountsView(liveChars, now) });
      }

      return sendJson(res, 400, { ok: false, error: 'INVALID_ACCOUNTS_ACTION' });
    }

    if (req.method === 'POST' && urlPath === '/api/monitor/login/config') {
      let body;
      try {
        body = await readJsonBody(req, 16384);
      } catch (err) {
        return sendJson(res, err.message === 'PAYLOAD_TOO_LARGE' ? 413 : 400, { ok: false, error: err.message });
      }
      monitorAccountsStore.config = sanitizeMonitorAccountsConfig({ ...monitorAccountsStore.config, ...(body || {}) });
      saveMonitorAccountsStore();
      scheduleMonitorBroadcast(true);
      return sendJson(res, 200, { ok: true, config: { ...monitorAccountsStore.config } });
    }

    if (req.method === 'POST' && urlPath === '/api/monitor/login/dispatch') {
      try { req.socket?.setNoDelay?.(true); } catch (_) {}
      let body;
      try {
        body = await readJsonBody(req, 65536);
      } catch (err) {
        return sendJson(res, err.message === 'PAYLOAD_TOO_LARGE' ? 413 : 400, { ok: false, error: err.message });
      }
      const now = Date.now();
      const sub = String(body?.sub || 'apply-login').trim();
      const validSubs = new Set(['apply-login', 'retry-now', 'toggle-auto', 'force-reconnect', 'logout-pause']);
      if (!validSubs.has(sub)) return sendJson(res, 400, { ok: false, error: 'INVALID_LOGIN_SUB' });

      const liveChars = buildMonitorSnapshot(now).characters || [];
      const view = buildMonitorAccountsView(liveChars, now);
      const staggerMs = body?.staggerMs != null
        ? Math.max(0, Math.min(15000, Math.round(Number(body.staggerMs) || 0)))
        : monitorAccountsStore.config.staggerMs;
      const parallelByIp = body?.parallelByIp !== undefined ? !!body.parallelByIp : (monitorAccountsStore.config.parallelByIp !== false);

      const reqIds = Array.isArray(body?.accountIds) ? new Set(body.accountIds.map(String)) : (body?.accountId ? new Set([String(body.accountId)]) : null);
      const filter = String(body?.filter || '').trim();
      const groupTag = String(body?.groupTag || '').trim();
      const hostTagFilter = String(body?.hostTag || '').trim();

      const selectedRows = view.accounts.filter(row => {
        if (reqIds && reqIds.size) return reqIds.has(row.id);
        if (!row.enabled) return false;
        if (groupTag && row.groupTag !== groupTag) return false;
        if (hostTagFilter && row.hostLabel !== hostTagFilter && row.hostTag !== hostTagFilter) return false;
        if (filter === 'stuck') return ['blocked', 'kicked', 'login-screen', 'paused', 'maint'].includes(row.loginStage);
        if (filter === 'not-in-world') return !row.inWorld;
        return true;
      });

      const dispatched = [];
      const skippedNoTab = [];
      const skippedInWorld = [];
      const errors = [];
      const subLabelMap = {
        'apply-login': body?.triggerNow === false ? '自動帶入帳密至登入畫面' : '套用帳密並自動登入',
        'retry-now': '立即重試登入',
        'toggle-auto': (body?.on === false ? '關閉自動重登' : (body?.on === true ? '開啟自動重登' : '切換自動重登')),
        'force-reconnect': '強制重置連線重登',
        'logout-pause': '登出並暫停自動登入'
      };
      const subLbl = subLabelMap[sub] || sub;

      const laneSlots = new Map();
      const immediateTasks = [];
      for (const row of selectedRows) {
        const acctObj = monitorAccountsStore.items.find(x => x.id === row.id);
        if (!acctObj) continue;
        if (!row.matchedTabId) {
          skippedNoTab.push({ id: row.id, account: row.account, charName: row.charName, reason: '找不到對應的瀏覽器分頁（請點「🌐開頁秒登」或「⚡一鍵全機極速補登」）' });
          continue;
        }
        if (sub === 'apply-login' && row.inWorld && !body?.forceSwitch && body?.skipInWorld !== false) {
          skippedInWorld.push({ id: row.id, account: row.account, charName: row.charName, tabId: row.matchedTabId, reason: '已在遊戲世界內（跳過重複登入）' });
          continue;
        }
        const sec = resolveServerSecretForAccount(acctObj);
        const payload = { sub };
        if (sub === 'apply-login') {
          payload.account = acctObj.account;
          if (sec.password) payload.password = sec.password;
          payload.charName = acctObj.charName;
          payload.slot = acctObj.slot;
          payload.autoMatchChar = acctObj.autoMatchChar;
          payload.stopOnKick = acctObj.stopOnKick;
          payload.watchdogOn = acctObj.watchdogOn;
          payload.postLoginAuto = acctObj.postLoginAuto;
          payload.remember = acctObj.rememberOnClient;
          payload.loginAutoOn = body?.loginAutoOn !== undefined ? !!body.loginAutoOn : acctObj.autoLoginOn;
          payload.triggerNow = body?.triggerNow !== false;
          payload.forceSwitch = !!body?.forceSwitch;
        } else if (sub === 'toggle-auto') {
          payload.on = body?.on === 'toggle' ? 'toggle' : (body?.on !== undefined ? !!body.on : !row.loginAutoOnLive);
          payload.clearBlocked = body?.clearBlocked !== false;
        } else if (sub === 'retry-now') {
          payload.enableAuto = body?.enableAuto !== false;
        } else if (sub === 'force-reconnect') {
          payload.enableAuto = body?.enableAuto !== false;
          payload.hard = body?.hard !== false;
        }

        const laneKey = parallelByIp ? (row.exitIp || row.hostLabel || '本機') : '__global__';
        const laneIdx = laneSlots.get(laneKey) || 0;
        laneSlots.set(laneKey, laneIdx + 1);
        const persona = getMonitorTabPersona(row.matchedTabId, now, row.account);
        const totalDelayMs = sampleHumanLoginLaneDelay(laneIdx, staggerMs, persona);
        if (laneIdx > 0 && sanitizeMonitorHumanPolicy(monitorHumanProfileState.policy).humanizeAutoLoops && resolveHumanProfileCfg(null).id !== 'off') {
          monitorHumanAudit.autoLoopHumanized++;
        }
        const tabId = row.matchedTabId;

        const sendOne = async (clientDelayMs) => {
          try {
            return await dispatchMonitorControl({
              action: 'login-control',
              targets: [tabId],
              payload,
              skipPk: false,
              humanStagger: false,
              staggerMs: 0,
              _staggerSlots: [Math.max(0, Math.min(28000, clientDelayMs))]
            });
          } catch (err) {
            return { ok: false, error: String(err?.message || err) };
          }
        };

        if (totalDelayMs <= 24000) {
          immediateTasks.push({ row, acctObj, tabId, totalDelayMs, promise: sendOne(totalDelayMs) });
        } else {
          // Server-side wave timer for large batches (>24s total stagger)
          const waveWaitMs = totalDelayMs - 1000;
          acctObj.lastDispatchAt = now;
          acctObj.lastDispatchSub = sub;
          acctObj.lastDispatchDetail = subLbl + '（排程波次 +' + (totalDelayMs / 1000).toFixed(1) + 's）';
          dispatched.push({ id: row.id, account: row.account, charName: row.charName, tabId, hostLabel: row.hostLabel, delayMs: totalDelayMs, queuedWave: true });
          pushMonitorLoginEvent({ at: now, sev: 'info', kind: 'dispatch', account: row.account, charName: row.charName || row.liveCharName, hostLabel: row.hostLabel, stage: sub, msg: acctObj.lastDispatchDetail });
          const tmr = setTimeout(() => {
            monitorLoginWaveTimers.delete(tmr);
            sendOne(1000).catch(() => {});
          }, waveWaitMs);
          tmr.unref?.();
          monitorLoginWaveTimers.add(tmr);
        }
      }

      if (immediateTasks.length > 0) {
        const immResults = await Promise.all(immediateTasks.map(t => t.promise));
        for (let i = 0; i < immediateTasks.length; i++) {
          const { row, acctObj, tabId, totalDelayMs } = immediateTasks[i];
          const r = immResults[i];
          if (r?.ok && (Number(r.dispatchedCount) || 0) > 0) {
            acctObj.lastDispatchAt = now;
            acctObj.lastDispatchSub = sub;
            acctObj.lastDispatchDetail = subLbl + (totalDelayMs > 0 ? ('（同IP錯峰 +' + (totalDelayMs / 1000).toFixed(1) + 's）') : '（⚡立即）');
            dispatched.push({ id: row.id, account: row.account, charName: row.charName, tabId, hostLabel: row.hostLabel, delayMs: totalDelayMs });
            pushMonitorLoginEvent({ at: now, sev: 'info', kind: 'dispatch', account: row.account, charName: row.charName || row.liveCharName, hostLabel: row.hostLabel, stage: sub, msg: acctObj.lastDispatchDetail });
          } else {
            const errMsg = String(r?.error || '分頁離線或未回應');
            errors.push({ id: row.id, account: row.account, charName: row.charName, tabId, error: errMsg });
            pushMonitorLoginEvent({ at: now, sev: 'warn', kind: 'dispatch-err', account: row.account, charName: row.charName, hostLabel: row.hostLabel, stage: sub, msg: subLbl + '失敗：' + errMsg });
          }
        }
      }

      if (dispatched.length > 0) saveMonitorAccountsStore();
      scheduleMonitorBroadcast(true);
      return sendJson(res, 200, {
        ok: true,
        sub,
        staggerMs,
        parallelByIp,
        lanes: laneSlots.size,
        dispatchedCount: dispatched.length,
        dispatched,
        skippedNoTabCount: skippedNoTab.length,
        skippedNoTab,
        skippedInWorldCount: skippedInWorld.length,
        skippedInWorld,
        errorCount: errors.length,
        errors,
        msg: '⚡ 已' + (parallelByIp && laneSlots.size > 1 ? ('跨 ' + laneSlots.size + ' 通道並行') : '') + '派發 ' + dispatched.length + ' 組帳號「' + subLbl + '」' + (skippedInWorld.length ? (' · 略過已在線 ' + skippedInWorld.length) : '') + (skippedNoTab.length ? (' · 無分頁 ' + skippedNoTab.length) : '') + (errors.length ? (' · 失敗 ' + errors.length) : '')
      });
    }

    if (req.method === 'POST' && urlPath === '/api/monitor/login/launch') {
      let body;
      try {
        body = await readJsonBody(req, 65536);
      } catch (err) {
        return sendJson(res, err.message === 'PAYLOAD_TOO_LARGE' ? 413 : 400, { ok: false, error: err.message });
      }
      const r = await orchestrateMonitorLoginLaunch(body || {});
      return sendJson(res, 200, r);
    }

    if (req.method === 'GET' && urlPath === '/api/monitor/auto-party') {
      const liveChars = buildMonitorSnapshot(Date.now()).characters || [];
      return sendJson(res, 200, { ok: true, autoParty: buildAutoPartyView(liveChars) });
    }

    if (req.method === 'POST' && urlPath === '/api/monitor/auto-party') {
      let body;
      try {
        body = await readJsonBody(req, 32768);
      } catch (err) {
        return sendJson(res, err.message === 'PAYLOAD_TOO_LARGE' ? 413 : 400, { ok: false, error: err.message });
      }
      const action = String(body?.action || 'save').trim();
      const invalid = monitorBodyScopeError(body, { legacyNull: true });
      if (invalid) return sendJson(res, 400, invalid);
      if (action === 'stop') {
        if (body?.disableAuto !== false) {
          monitorAutoParty = { ...monitorAutoParty, enabled: false, updatedAt: Date.now() };
          saveMonitorAutoParty();
        }
        const liveChars = buildMonitorSnapshot(Date.now()).characters || [];
        const seekingIds = liveChars.filter(c => c && c.autoPartyStage && c.controlCapable && !c.basicOnly).map(c => c.tabId);
        let stoppedCount = 0;
        if (seekingIds.length) {
          const sr = await dispatchMonitorControl({ action: 'auto-party-stop', targets: seekingIds, payload: {}, skipPk: false, humanStagger: false });
          if (sr?.ok) stoppedCount = Number(sr.dispatchedCount) || 0;
        }
        let closedRecruitCount = 0;
        if (autoPartyRecruitOpenedByUs.size > 0) {
          const closeIds = liveChars
            .filter(c => c && autoPartyRecruitOpenedByUs.has(c.tabId) && c.partyRecruitOpen && c.controlCapable && !c.basicOnly)
            .map(c => c.tabId);
          autoPartyRecruitOpenedByUs.clear();
          if (closeIds.length) {
            const cr = await dispatchMonitorControl({ action: 'auto-party-leader', targets: closeIds, payload: { action: 'disable-recruit' }, skipPk: true, humanStagger: false });
            if (cr?.ok) closedRecruitCount = Number(cr.dispatchedCount) || 0;
          }
        }
        const stopParts = [];
        stopParts.push(stoppedCount > 0 ? ('已停止 ' + stoppedCount + ' 隻角色自動找隊') : '已停止自動組隊監控');
        if (closedRecruitCount > 0) stopParts.push('已關閉 ' + closedRecruitCount + ' 位隊長自由招募');
        autoPartyLastNote = stopParts.join(' · ');
        scheduleMonitorBroadcast(true);
        return sendJson(res, 200, { ok: true, stoppedCount, closedRecruitCount, msg: autoPartyLastNote, autoParty: buildAutoPartyView(liveChars) });
      }
      const next = { ...monitorAutoParty };
      if (body?.enabled !== undefined && action !== 'run-now') next.enabled = !!body.enabled;
      if (body?.leaderCharKey !== undefined) next.leaderCharKey = String(body.leaderCharKey || 'auto').trim().slice(0, 128) || 'auto';
      if (body?.preferRecruit !== undefined) next.preferRecruit = !!body.preferRecruit;
      if (body?.autoCloseRecruit !== undefined) next.autoCloseRecruit = !!body.autoCloseRecruit;
      if (body?.resumeAutoAfterJoin !== undefined) next.resumeAutoAfterJoin = !!body.resumeAutoAfterJoin;
      next.updatedAt = Date.now();
      monitorAutoParty = next;
      saveMonitorAutoParty();
      scheduleMonitorBroadcast(true);
      if (action === 'run-now' || monitorAutoParty.enabled) {
        const memberKeys = Array.isArray(body?.targets) ? body.targets : null;
        const runRes = await runAutoPartyCoordinator({ forceNow: true, memberKeys });
        return sendJson(res, 200, { ok: true, run: runRes, autoParty: runRes.autoParty || buildAutoPartyView(buildMonitorSnapshot(Date.now()).characters || []) });
      }
      const liveChars = buildMonitorSnapshot(Date.now()).characters || [];
      return sendJson(res, 200, { ok: true, autoParty: buildAutoPartyView(liveChars) });
    }

    if (req.method === 'POST' && urlPath === '/api/monitor/group-hunt-to-leader') {
      try { req.socket?.setNoDelay?.(true); } catch (_) {}
      let body;
      try {
        body = await readJsonBody(req, 131072);
      } catch (err) {
        return sendJson(res, err.message === 'PAYLOAD_TOO_LARGE' ? 413 : 400, { ok: false, error: err.message });
      }
      const now = Date.now();
      const invalid = monitorBodyScopeError(body);
      if (invalid) return sendJson(res, 400, invalid);
      const autoMode = ['game', 'edison', 'none'].includes(body?.autoMode) ? body.autoMode : 'game';
      const patrolRadius = Math.max(0, Math.min(60, Math.round(Number(body?.patrolRadius) || 0)));
      const arriveRadius = Math.max(1, Math.min(12, Math.round(Number(body?.arriveRadius) || 2)));
      const staggerMs = Math.max(0, Math.min(8000, Math.round(Number(body?.staggerMs) || 1100)));
      const skipPk = body?.skipPk !== false;
      const nativeAutoPatch = (body?.nativeAutoPatch && typeof body.nativeAutoPatch === 'object' && !Array.isArray(body.nativeAutoPatch)) ? body.nativeAutoPatch : null;
      const inPlaceAuto = autoMode !== 'none' && (body?.inPlaceAuto !== undefined ? !!body.inPlaceAuto : (!nativeAutoPatch && !(patrolRadius >= 2)));
      const wantLeaderKey = String(body?.leaderCharKey || monitorAutoParty.leaderCharKey || 'auto').trim();

      const snap = buildMonitorSnapshot(now);
      const allChars = snap.characters || [];
      const visSet = monitorAccountFilter.enabled ? new Set((monitorAccountFilter.keys || []).map(x => String(x || '').trim()).filter(Boolean)) : null;
      const visible = visSet ? allChars.filter(c => visSet.has(String(c?.charKey || c?.tabId || '').trim())) : allChars;

      let targetPool;
      if (Array.isArray(body?.targets)) {
        const wanted = new Set(body.targets.map(x => String(x || '').trim()).filter(Boolean));
        targetPool = allChars.filter(c => c && (wanted.has(String(c.tabId || '')) || wanted.has(String(c.charKey || ''))));
      } else {
        targetPool = visible;
      }

      const isLeaderCoordReady = (c) => !!(c && c.online && c.inWorld && !c.stale && c.mapId != null && Number.isInteger(Number(c.mapId)) && Number(c.mapId) >= 0);

      let explicitLeader = null;
      if (wantLeaderKey && wantLeaderKey !== 'auto') {
        explicitLeader = visible.find(c => c && (c.charKey === wantLeaderKey || c.tabId === wantLeaderKey))
          || allChars.find(c => c && (c.charKey === wantLeaderKey || c.tabId === wantLeaderKey))
          || null;
        if (!isLeaderCoordReady(explicitLeader)) {
          const msg = explicitLeader
            ? ('指定的隊長「' + stripRemoteCharTag(explicitLeader.charName) + '」目前離線或尚未進入遊戲地圖')
            : '找不到指定的隊長';
          return sendJson(res, 200, { ok: false, error: 'LEADER_NOT_READY', msg });
        }
      }

      const readySquadLeaders = visible.filter(c => isLeaderCoordReady(c) && c.squadRole === 'leader');
      const readyPartyLeaders = visible.filter(c => isLeaderCoordReady(c) && c.partyIsLeader);
      const readyVisible = visible.filter(isLeaderCoordReady);

      const byLeader = new Map();
      const skippedLeaders = [];
      const skippedNoLeader = [];

      for (const c of targetPool) {
        if (!c) continue;
        const srv = String(c.server || 's2');
        let matchedLeader = null;

        if (explicitLeader && String(explicitLeader.server || 's2') === srv) {
          if (c.tabId === explicitLeader.tabId || (c.charKey && c.charKey === explicitLeader.charKey)) {
            skippedLeaders.push(c);
            continue;
          }
          matchedLeader = explicitLeader;
        } else {
          if (c.squadRole === 'leader') {
            skippedLeaders.push(c);
            continue;
          }
          const ch = (c.squadRole && c.squadRole !== 'off') ? Math.max(0, Number(c.squadChannel) || 0) : 0;
          if (ch > 0) {
            matchedLeader = readySquadLeaders.find(l => String(l.server || 's2') === srv && Number(l.squadChannel) === ch && l.tabId !== c.tabId) || null;
          }
          if (!matchedLeader && c.inParty) {
            const pLid = Number(c.partyLeaderId) || 0;
            const pLname = stripRemoteCharTag(c.partyLeaderName || '');
            if (pLid > 0 || pLname) {
              matchedLeader = readyVisible.find(l => String(l.server || 's2') === srv && l.tabId !== c.tabId && ((pLid > 0 && Number(l.charId) === pLid) || (pLname && stripRemoteCharTag(l.charName) === pLname))) || null;
            }
          }
          if (!matchedLeader) {
            matchedLeader = readySquadLeaders.find(l => String(l.server || 's2') === srv && l.tabId !== c.tabId) || null;
          }
          if (!matchedLeader) {
            if (c.partyIsLeader) {
              skippedLeaders.push(c);
              continue;
            }
            matchedLeader = readyPartyLeaders.find(l => String(l.server || 's2') === srv && l.tabId !== c.tabId) || null;
          }
        }

        if (!matchedLeader) {
          skippedNoLeader.push(c);
          continue;
        }
        let bucket = byLeader.get(matchedLeader.tabId);
        if (!bucket) {
          bucket = { leader: matchedLeader, members: [] };
          byLeader.set(matchedLeader.tabId, bucket);
        }
        bucket.members.push(c);
      }

      if (byLeader.size === 0) {
        if (skippedLeaders.length > 0 && skippedNoLeader.length === 0) {
          return sendJson(res, 200, {
            ok: false,
            error: 'NO_MEMBERS',
            skippedLeaderCount: skippedLeaders.length,
            msg: '目前作用範圍內僅有隊長本身（已略過 ' + skippedLeaders.length + ' 位隊長），沒有可派發的隊員'
          });
        }
        return sendJson(res, 200, {
          ok: false,
          error: 'NO_LEADER',
          skippedNoLeaderCount: skippedNoLeader.length,
          msg: '找不到同服在線且已進入地圖的隊長（請確認隊長已在遊戲內，或先於下方「自動組隊」指定隊長）'
        });
      }

      let totalDispatched = 0;
      let totalSkippedPk = 0;
      let totalFallback = 0;
      let maxHumanSpanMs = 0;
      const remoteErrors = [];
      const groupSummaries = [];
      const maMembers = new Map();
      const allDispatchedTabs = new Set();
      const mkOf = (c) => String(c?.charKey || c?.tabId || '').trim();

      for (const sl of skippedLeaders) {
        const mk = mkOf(sl);
        if (!mk) continue;
        maMembers.set(mk, {
          key: mk, tabId: sl.tabId, charKey: sl.charKey || '', charName: stripRemoteCharTag(sl.charName), server: String(sl.server || 's2'),
          cmdId: '', delayMs: 0, dispatchedAt: now, initialState: 'self', initialCode: 'self', initialCategory: '👑 隊長本人',
          initialReason: '隊長本人原地待命', ackOk: null, ackDetail: '', ackAt: 0, everArrivedAt: now, lastPosSig: '', lastMovedAt: now
        });
      }
      for (const nl of skippedNoLeader) {
        const mk = mkOf(nl);
        if (!mk) continue;
        maMembers.set(mk, {
          key: mk, tabId: nl.tabId, charKey: nl.charKey || '', charName: stripRemoteCharTag(nl.charName), server: String(nl.server || 's2'),
          cmdId: '', delayMs: 0, dispatchedAt: now, initialState: 'skipped', initialCode: 'diff-server', initialCategory: '⚠ 無對應隊長',
          initialReason: '同伺服器找不到在線進圖的隊長', ackOk: null, ackDetail: '', ackAt: 0, everArrivedAt: 0, lastPosSig: '', lastMovedAt: now
        });
      }

      for (const { leader, members } of byLeader.values()) {
        const rawLeaderName = stripRemoteCharTag(leader.charName);
        const lMap = Math.round(Number(leader.mapId));
        const lX = (leader.x != null && Number.isFinite(Number(leader.x)) && Number(leader.x) > 0) ? Math.round(Number(leader.x)) : null;
        const lY = (leader.y != null && Number.isFinite(Number(leader.y)) && Number(leader.y) > 0) ? Math.round(Number(leader.y)) : null;
        const payload = {
          mapId: lMap,
          x: lX,
          y: lY,
          teleportId: 0,
          toiFloor: (lMap >= 101 && lMap <= 200) ? (lMap - 100) : 0,
          spotName: '👑隊長 ' + rawLeaderName,
          autoMode,
          inPlaceAuto,
          patrolRadius,
          arriveRadius,
          followLeaderId: Math.round(Number(leader.charId) || 0),
          followLeaderName: rawLeaderName,
          autoRevive: !!monitorAutoReviveState.enabled,
          reviveDelaySec: monitorAutoReviveState.delaySec,
          reviveMaxRetries: monitorAutoReviveState.maxRetries,
          tightPack: body?.tightPack !== false
        };
        if (nativeAutoPatch) payload.nativeAutoPatch = nativeAutoPatch;

        const r = await dispatchMonitorControl({
          action: 'group-hunt',
          targets: members.map(m => m.tabId),
          payload,
          skipPk,
          staggerMs
        });
        const dCnt = Number(r?.dispatchedCount) || 0;
        totalDispatched += dCnt;
        totalSkippedPk += Number(r?.skippedPkCount) || 0;
        totalFallback += Number(r?.fallbackCount) || 0;
        const spanMs = Number(r?.staggerSpanMs ?? r?.humanSpanMs) || 0;
        if (spanMs > maxHumanSpanMs) maxHumanSpanMs = spanMs;
        if (Array.isArray(r?.remoteErrors) && r.remoteErrors.length) remoteErrors.push(...r.remoteErrors);

        const dispByTab = new Map((r?.dispatched || []).map(d => [d.tabId, d]));
        const pkByTab = new Map((r?.skippedPk || []).map(s => [s.tabId, s]));
        const fbByTab = new Map((r?.needsOsFallback || []).map(f => [f.tabId, f]));
        for (const m of members) {
          const mk = mkOf(m);
          if (!mk) continue;
          const dHit = dispByTab.get(m.tabId);
          if (dHit) {
            allDispatchedTabs.add(m.tabId);
            maMembers.set(mk, {
              key: mk, tabId: m.tabId, charKey: m.charKey || '', charName: stripRemoteCharTag(m.charName), server: String(m.server || 's2'),
              cmdId: String(dHit.cmdId || ''), delayMs: Math.max(0, Number(dHit.delayMs) || 0), dispatchedAt: now,
              initialState: 'dispatched', initialCode: 'ok', initialCategory: '', initialReason: '',
              ackOk: null, ackDetail: '', ackAt: 0, everArrivedAt: 0, arrivedMapId: null, arrivedX: null, arrivedY: null,
              targetMapId: lMap, targetX: lX, targetY: lY,
              targetTabId: leader.tabId, targetCharKey: leader.charKey || '', targetCharId: Math.round(Number(leader.charId) || 0), targetCharName: rawLeaderName,
              lastPosSig: (m.mapId != null ? (m.mapId + ':' + (m.x ?? '') + ',' + (m.y ?? '')) : ''), lastMovedAt: now
            });
            if (autoMode === 'game' || autoMode === 'edison') {
              anchorHitReturnSpot(mk, { mapId: lMap, x: lX, y: lY, teleportId: 0, toiFloor: payload.toiFloor, spotName: payload.spotName, autoMode }, now);
              const hrRec = getHitReturnRec(mk);
              if (hrRec.spot) hrRec.spot.locked = true;
              if (hrRec.stage === 'stopped-limit') { hrRec.stage = 'watching'; hrRec.hitTimes = []; }
            }
          } else if (pkByTab.has(m.tabId)) {
            maMembers.set(mk, {
              key: mk, tabId: m.tabId, charKey: m.charKey || '', charName: stripRemoteCharTag(m.charName), server: String(m.server || 's2'),
              cmdId: '', delayMs: 0, dispatchedAt: now, initialState: 'skipped', initialCode: 'pk-skipped', initialCategory: '⚔ PK中略過',
              initialReason: '派發時處於 PK 戰鬥中，因開啟「略PK」而略過', ackOk: null, ackDetail: '', ackAt: 0, everArrivedAt: 0, arrivedMapId: null, arrivedX: null, arrivedY: null,
              targetMapId: lMap, targetX: lX, targetY: lY,
              targetTabId: leader.tabId, targetCharKey: leader.charKey || '', targetCharId: Math.round(Number(leader.charId) || 0), targetCharName: rawLeaderName,
              lastPosSig: '', lastMovedAt: now
            });
          } else {
            const fbHit = fbByTab.get(m.tabId);
            const isStale = fbHit?.reason === 'stale';
            maMembers.set(mk, {
              key: mk, tabId: m.tabId, charKey: m.charKey || '', charName: stripRemoteCharTag(m.charName), server: String(m.server || 's2'),
              cmdId: '', delayMs: 0, dispatchedAt: now, initialState: 'failed', initialCode: isStale ? 'offline' : 'legacy-script',
              initialCategory: isStale ? '🔌 分頁無回應' : '🧩 舊版無遠控',
              initialReason: isStale ? '分頁心跳逾時無回應，請檢查分頁或 F5 重整' : '指令未能派發至此角色分頁',
              ackOk: null, ackDetail: '', ackAt: 0, everArrivedAt: 0, arrivedMapId: null, arrivedX: null, arrivedY: null,
              targetMapId: lMap, targetX: lX, targetY: lY,
              targetTabId: leader.tabId, targetCharKey: leader.charKey || '', targetCharId: Math.round(Number(leader.charId) || 0), targetCharName: rawLeaderName,
              lastPosSig: '', lastMovedAt: now
            });
          }
        }

        groupSummaries.push({
          leaderKey: String(leader.charKey || leader.tabId || ''),
          leaderName: rawLeaderName,
          server: String(leader.server || 's2'),
          channel: Math.max(0, Number(leader.squadChannel) || 0),
          mapId: lMap,
          x: lX,
          y: lY,
          memberCount: members.length,
          dispatchedCount: dCnt
        });
      }

      const modeLabel = autoMode === 'game' ? '內建AUTO' : (autoMode === 'edison' ? '修改器AUTO' : '僅移動不開掛');
      const brief = groupSummaries.slice(0, 3).map(g => '👑' + g.leaderName + '[圖' + g.mapId + (g.x != null && g.y != null ? (' ' + g.x + ',' + g.y) : '') + '](' + g.dispatchedCount + '隻)').join(' · ') + (groupSummaries.length > 3 ? (' +' + (groupSummaries.length - 3)) : '');

      if (maMembers.size > 0) {
        const singleGrp = byLeader.size === 1 ? [...byLeader.values()][0] : null;
        const singleLeader = singleGrp ? singleGrp.leader : null;
        const sMap = singleLeader ? Math.round(Number(singleLeader.mapId)) : (groupSummaries[0]?.mapId ?? null);
        const sX = singleLeader && singleLeader.x > 0 ? Math.round(Number(singleLeader.x)) : (groupSummaries[0]?.x ?? null);
        const sY = singleLeader && singleLeader.y > 0 ? Math.round(Number(singleLeader.y)) : (groupSummaries[0]?.y ?? null);
        const sName = singleLeader ? stripRemoteCharTag(singleLeader.charName) : '';
        monitorMoveAll = {
          active: true,
          missionId: 'ma_' + now + '_' + (++monitorCmdSeq),
          kind: singleLeader ? 'char' : 'multi-leader',
          destLabel: singleLeader ? ('👑' + sName + ' [圖' + sMap + (sX && sY ? (' ' + sX + ',' + sY) : '') + ']') : brief,
          spotName: singleLeader ? ('👑隊長 ' + sName) : brief,
          mapId: sMap,
          x: sX,
          y: sY,
          teleportId: 0,
          toiFloor: (sMap != null && sMap >= 101 && sMap <= 200) ? (sMap - 100) : 0,
          targetTabId: singleLeader?.tabId || '',
          targetCharKey: singleLeader?.charKey || '',
          targetCharId: singleLeader ? (Math.round(Number(singleLeader.charId)) || 0) : 0,
          targetCharName: sName,
          targetServer: singleLeader ? String(singleLeader.server || 's2') : '',
          autoMode,
          inPlaceAuto,
          modeLabel,
          patrolRadius,
          arriveRadius,
          staggerMs,
          skipPk,
          autoRetry: true,
          autoRetryMax: 2,
          nativeAutoPatch,
          excludedUncheckedCount: 0,
          lastPushedMap: sMap,
          lastPushedX: sX,
          lastPushedY: sY,
          lastSyncAt: now,
          startedAt: now,
          updatedAt: now,
          members: maMembers
        };
      }

      if (allDispatchedTabs.size > 0 && monitorFollowChar.active) {
        monitorFollowChar.followerTabs = monitorFollowChar.followerTabs.filter(tid => !allDispatchedTabs.has(tid));
        if (monitorFollowChar.followerMeta) for (const tid of allDispatchedTabs) monitorFollowChar.followerMeta.delete(tid);
        if (!monitorFollowChar.followerTabs.length) {
          const oldAnchor = monitorFollowChar.targetTabId;
          monitorFollowChar.active = false;
          monitorFollowChar.targetTabId = '';
          monitorFollowChar.targetCharKey = '';
          monitorFollowChar.targetCharName = '';
          monitorFollowChar.updatedAt = now;
          if (followCharSyncTimer) { clearInterval(followCharSyncTimer); followCharSyncTimer = null; }
          if (oldAnchor) {
            Promise.resolve(dispatchMonitorControl({ action: 'follow-anchor', targets: [oldAnchor], payload: { active: false }, skipPk: false, staggerMs: 0, humanStagger: false })).catch(() => {});
          }
        }
      }
      scheduleMonitorBroadcast(true);

      const extra = [];
      if (skippedLeaders.length > 0) extra.push('略過隊長 ' + skippedLeaders.length + ' 位');
      if (skippedNoLeader.length > 0) extra.push('無對應隊長 ' + skippedNoLeader.length + ' 隻');
      if (totalSkippedPk > 0) extra.push('跳過PK ' + totalSkippedPk + ' 隻');
      if (totalFallback > 0) extra.push('舊版未援 ' + totalFallback + ' 隻');
      if (nativeAutoPatch) extra.push('同步內建AUTO');
      const msg = totalDispatched > 0
        ? ('👑 隊員至隊長身邊（' + modeLabel + '）：已派發 ' + totalDispatched + ' 隻 → ' + brief + (extra.length ? (' · ' + extra.join(' · ')) : ''))
        : ('⚠ 未能派發隊員前往隊長身邊（' + (extra.length ? extra.join(' · ') : '無可遙控目標') + '）');

      return sendJson(res, 200, {
        ok: totalDispatched > 0,
        autoMode,
        modeLabel,
        leaderCount: groupSummaries.length,
        dispatchedCount: totalDispatched,
        skippedLeaderCount: skippedLeaders.length,
        skippedNoLeaderCount: skippedNoLeader.length,
        skippedPkCount: totalSkippedPk,
        fallbackCount: totalFallback,
        humanSpanMs: maxHumanSpanMs,
        remoteErrors,
        groups: groupSummaries,
        moveAll: buildMoveAllView(allChars, now),
        msg
      });
    }

    if (req.method === 'GET' && urlPath === '/api/monitor/locations') {
      return sendJson(res, 200, { ok: true, items: monitorCustomLocations, recent: monitorRecentLocations });
    }

    if (req.method === 'POST' && urlPath === '/api/monitor/locations') {
      let body;
      try { body = await readJsonBody(req, 65536); }
      catch (err) { return sendJson(res, err.message === 'PAYLOAD_TOO_LARGE' ? 413 : 400, { ok: false, error: err.message }); }
      const action = String(body?.action || 'save').trim();
      if (action === 'delete') {
        const id = String(body?.id || '').trim();
        const name = String(body?.name || '').trim();
        const before = monitorCustomLocations.length;
        monitorCustomLocations = monitorCustomLocations.filter(it => (id ? it.id !== id : true) && (name ? it.name !== name : true));
        if (monitorCustomLocations.length !== before) {
          saveMonitorCustomLocations();
          scheduleMonitorBroadcast(true);
        }
        return sendJson(res, 200, { ok: true, items: monitorCustomLocations, recent: monitorRecentLocations, msg: '🗑 已移除常用地點' });
      }
      if (action === 'pin') {
        const id = String(body?.id || '').trim();
        const hit = monitorCustomLocations.find(it => it.id === id);
        if (!hit) return sendJson(res, 404, { ok: false, error: 'NOT_FOUND', msg: '找不到該常用地點' });
        hit.pinned = body?.pinned !== undefined ? !!body.pinned : !hit.pinned;
        hit.updatedAt = Date.now();
        saveMonitorCustomLocations();
        scheduleMonitorBroadcast(true);
        return sendJson(res, 200, { ok: true, item: hit, items: monitorCustomLocations, recent: monitorRecentLocations, msg: hit.pinned ? ('📌 已置頂「' + hit.name + '」') : ('已取消置頂「' + hit.name + '」') });
      }
      if (action === 'clear-recent') {
        monitorRecentLocations = [];
        saveMonitorCustomLocations();
        scheduleMonitorBroadcast(true);
        return sendJson(res, 200, { ok: true, items: monitorCustomLocations, recent: monitorRecentLocations, msg: '🧹 已清空最近前往紀錄' });
      }
      const nowLoc = Date.now();
      const rawSrc = body?.item || body;
      const existIdx = monitorCustomLocations.findIndex(x => (rawSrc?.id && x.id === rawSrc.id) || (action !== 'edit' && x.name === String(rawSrc?.name || '').trim()));
      const prevLoc = existIdx >= 0 ? monitorCustomLocations[existIdx] : null;
      const item = sanitizeCustomLocation({
        ...(prevLoc || {}),
        ...rawSrc,
        id: prevLoc?.id || rawSrc?.id,
        useCount: prevLoc?.useCount || rawSrc?.useCount || 0,
        lastUsedAt: prevLoc?.lastUsedAt || rawSrc?.lastUsedAt || 0,
        updatedAt: nowLoc
      }, nowLoc);
      if (!item) return sendJson(res, 400, { ok: false, error: 'INVALID_LOCATION', msg: '請提供有效的地點名稱與地圖 ID' });
      if (existIdx >= 0) {
        monitorCustomLocations[existIdx] = item;
      } else {
        monitorCustomLocations.unshift(item);
      }
      sortCustomLocations(monitorCustomLocations);
      if (monitorCustomLocations.length > 60) monitorCustomLocations = monitorCustomLocations.slice(0, 60);
      saveMonitorCustomLocations();
      scheduleMonitorBroadcast(true);
      return sendJson(res, 200, { ok: true, item, items: monitorCustomLocations, recent: monitorRecentLocations, msg: (existIdx >= 0 ? '💾 已更新常用地點「' : '⭐ 已記憶常用練功點「') + item.name + '」' });
    }

    if (req.method === 'GET' && urlPath === '/api/monitor/move-all') {
      const now = Date.now();
      const snap = buildMonitorSnapshot(now);
      return sendJson(res, 200, { ok: true, moveAll: buildMoveAllView(snap.characters || [], now) });
    }

    if (req.method === 'POST' && urlPath === '/api/monitor/move-all/dismiss') {
      monitorMoveAll.active = false;
      monitorMoveAll.members.clear();
      monitorMoveAll.updatedAt = Date.now();
      scheduleMonitorBroadcast(true);
      return sendJson(res, 200, { ok: true, moveAll: buildMoveAllView([], Date.now()), msg: '已關閉全體前往狀態面板' });
    }

    const executeMonitorMoveAll = async (body, isRetry = false) => {
      const originalMission = monitorMoveAll;
      const now = Date.now();
      const snap = buildMonitorSnapshot(now);
      const allChars = snap.characters || [];
      const visSet = monitorAccountFilter.enabled ? new Set((monitorAccountFilter.keys || []).map(x => String(x || '').trim()).filter(Boolean)) : null;
      const visible = visSet ? allChars.filter(c => visSet.has(String(c?.charKey || c?.tabId || '').trim())) : allChars;

      let targetPool;
      let excludedUncheckedCount = 0;
      if (Array.isArray(body?.targets)) {
        const wanted = new Set(body.targets.map(x => String(x || '').trim()).filter(Boolean));
        targetPool = allChars.filter(c => c && (wanted.has(String(c.tabId || '')) || wanted.has(String(c.charKey || ''))));
        if (!isRetry) {
          excludedUncheckedCount = Math.max(0, visible.filter(c => c && !wanted.has(String(c.tabId || '')) && !wanted.has(String(c.charKey || ''))).length);
        }
      } else {
        targetPool = visible;
      }
      if (!targetPool.length) {
        return { ok: false, error: 'NO_TARGETS', msg: '目前範圍內沒有可操作的線上角色' };
      }
      if (!isRetry && monitorFollowChar.active) {
        const moveSet = new Set(targetPool.map(c => c.tabId).filter(Boolean));
        monitorFollowChar.followerTabs = monitorFollowChar.followerTabs.filter(tid => !moveSet.has(tid));
        if (monitorFollowChar.followerMeta) for (const tid of moveSet) monitorFollowChar.followerMeta.delete(tid);
        if (monitorFollowChar.followerTabs.length === 0) {
          monitorFollowChar.active = false;
          monitorFollowChar.targetTabId = '';
          monitorFollowChar.targetCharKey = '';
          monitorFollowChar.targetCharId = 0;
          monitorFollowChar.targetCharName = '';
        }
        monitorFollowChar.updatedAt = now;
      }

      const autoMode = ['none', 'game', 'edison'].includes(body?.autoMode) ? body.autoMode : 'none';
      const patrolRadius = Math.max(0, Math.min(60, Math.round(Number(body?.patrolRadius) || 0)));
      const arriveRadius = Math.max(1, Math.min(15, Math.round(Number(body?.arriveRadius) || 2)));
      const staggerMs = Math.max(0, Math.min(8000, Math.round(Number(body?.staggerMs) || 1100)));
      const skipPk = body?.skipPk !== false;
      const nativeAutoPatch = (body?.nativeAutoPatch && typeof body.nativeAutoPatch === 'object' && !Array.isArray(body.nativeAutoPatch)) ? body.nativeAutoPatch : null;
      const inPlaceAuto = autoMode !== 'none' && (body?.inPlaceAuto !== undefined ? !!body.inPlaceAuto : (!nativeAutoPatch && !(patrolRadius >= 2)));
      const modeLabel = autoMode === 'game' ? (inPlaceAuto ? '原地內建AUTO' : '內建AUTO') : (autoMode === 'edison' ? (inPlaceAuto ? '原地修改器AUTO' : '修改器AUTO') : '僅移動集結');

      const destKind = String(body?.kind || '').trim().toLowerCase();
      const targetCharKey = String(body?.targetCharKey || body?.targetTabId || '').trim();
      const targetCharName = String(body?.targetCharName || '').trim();
      const isCharDest = !!(destKind === 'char' || targetCharKey || targetCharName);

      let payload = null;
      let candidateChars = [];
      let skippedSelfCount = 0;
      let skippedDiffSrvCount = 0;
      let skippedDeadCount = 0;
      let skippedOfflineCount = 0;
      let destLabel = '';
      let resolvedAnchor = null;

      const preMembers = new Map();
      const memberKeyOf = (c) => String(c?.charKey || c?.tabId || '').trim();

      if (isCharDest) {
        const findChar = () => {
          if (targetCharKey) {
            return allChars.find(c => c && (c.tabId === targetCharKey || c.charKey === targetCharKey)) || null;
          }
          const q = stripRemoteCharTag(targetCharName).toLowerCase();
          return allChars.find(c => c && stripRemoteCharTag(c.charName).toLowerCase() === q)
            || allChars.find(c => c && stripRemoteCharTag(c.charName).toLowerCase().includes(q))
            || null;
        };
        const anchor = findChar();
        if (!anchor || !anchor.online || !anchor.inWorld || anchor.stale || anchor.mapId == null || !Number.isInteger(Number(anchor.mapId))) {
          return { ok: false, error: 'TARGET_CHAR_NOT_READY', msg: anchor ? ('目標角色「' + stripRemoteCharTag(anchor.charName) + '」目前離線或未進入地圖') : '找不到指定的目標角色' };
        }
        resolvedAnchor = anchor;
        const excludeTarget = body?.excludeTarget !== false;
        const anchorSrv = String(anchor.server || 's2');
        const anchorName = stripRemoteCharTag(anchor.charName);
        for (const c of targetPool) {
          const mk = memberKeyOf(c);
          if (excludeTarget && (c.tabId === anchor.tabId || (c.charKey && c.charKey === anchor.charKey))) {
            skippedSelfCount++;
            preMembers.set(mk, {
              key: mk, tabId: c.tabId, charKey: c.charKey || '', charName: stripRemoteCharTag(c.charName), server: String(c.server || 's2'),
              cmdId: '', delayMs: 0, dispatchedAt: now, initialState: 'self', initialCode: 'self', initialCategory: '📍 目標本人',
              initialReason: '目標角色本人（原地待命）', ackOk: null, ackDetail: '', ackAt: 0, everArrivedAt: now, lastPosSig: '', lastMovedAt: now
            });
            continue;
          }
          if (body?.sameServerOnly !== false && String(c.server || 's2') !== anchorSrv) {
            skippedDiffSrvCount++;
            preMembers.set(mk, {
              key: mk, tabId: c.tabId, charKey: c.charKey || '', charName: stripRemoteCharTag(c.charName), server: String(c.server || 's2'),
              cmdId: '', delayMs: 0, dispatchedAt: now, initialState: 'skipped', initialCode: 'diff-server', initialCategory: '🌐 跨服略過',
              initialReason: '跨伺服器略過（角色在 ' + String(c.server || 's2').toUpperCase() + '，目標「' + anchorName + '」在 ' + anchorSrv.toUpperCase() + '）',
              ackOk: null, ackDetail: '', ackAt: 0, everArrivedAt: 0, lastPosSig: '', lastMovedAt: now
            });
            continue;
          }
          candidateChars.push(c);
        }
        if (!candidateChars.length) {
          return { ok: false, error: 'NO_MOVERS', msg: '範圍內沒有同服的其他角色需要移動至「' + anchorName + '」身邊' };
        }
        const lMap = Math.round(Number(anchor.mapId));
        const lx = (anchor.x != null && Number(anchor.x) > 0) ? Math.round(Number(anchor.x)) : null;
        const ly = (anchor.y != null && Number(anchor.y) > 0) ? Math.round(Number(anchor.y)) : null;
        destLabel = '👤' + anchorName + ' [圖' + lMap + (lx && ly ? (' ' + lx + ',' + ly) : '') + ']';
        payload = {
          mapId: lMap,
          x: lx,
          y: ly,
          teleportId: 0,
          toiFloor: (lMap >= 101 && lMap <= 200) ? (lMap - 100) : 0,
          spotName: '📍 ' + anchorName + '身邊',
          autoMode,
          inPlaceAuto,
          patrolRadius,
          arriveRadius,
          tightPack: body?.tightPack !== false,
          followLeaderId: Math.round(Number(anchor.charId) || 0),
          followLeaderName: anchorName,
          ...(nativeAutoPatch ? { nativeAutoPatch } : {})
        };
      } else {
        candidateChars = [...targetPool];
        let mapId = (body?.mapId != null && body.mapId !== '' && Number.isFinite(Number(body.mapId))) ? Math.round(Number(body.mapId)) : null;
        let x = (body?.x != null && body.x !== '' && Number.isFinite(Number(body.x)) && Number(body.x) > 0) ? Math.round(Number(body.x)) : null;
        let y = (body?.y != null && body.y !== '' && Number.isFinite(Number(body.y)) && Number(body.y) > 0) ? Math.round(Number(body.y)) : null;
        let teleportId = Math.max(0, Math.round(Number(body?.teleportId) || 0));
        let toiFloor = Math.max(0, Math.min(100, Math.round(Number(body?.toiFloor) || 0)));
        let spotName = String(body?.spotName || '').trim().slice(0, 48);

        if (mapId == null && !(toiFloor > 0) && !(teleportId > 0) && spotName) {
          const normT = (s) => String(s || '').normalize('NFKC').replace(/捲/g, '卷').replace(/[\s　()（）\[\]【】]+/g, '').trim().toLowerCase();
          const qk = normT(spotName);
          const toiM = /傲慢[^\d]*(\d{1,3})/.exec(spotName);
          if (toiM) {
            toiFloor = Math.max(1, Math.min(100, Math.round(Number(toiM[1]))));
            mapId = 100 + toiFloor;
            spotName = '傲慢之塔 ' + toiFloor + '樓';
          } else if (/巨蟻|螞蟻|蟻洞/.test(spotName)) {
            const acHit = ANT_CAVE_HUNT_ENTRIES.find(e =>
              spotName.includes(e.shortName) || spotName.includes(String(e.map)) ||
              (e.map === 50 && /最左/.test(spotName)) ||
              (e.map === 43 && /左下|x最小/i.test(spotName)) ||
              (e.map === 47 && /中上/.test(spotName)) ||
              (e.map === 45 && /中下/.test(spotName)) ||
              (e.map === 44 && /右上/.test(spotName)) ||
              (e.map === 46 && /最右/.test(spotName))
            );
            if (acHit) {
              mapId = acHit.map;
              teleportId = acHit.id;
              spotName = acHit.name;
            }
          } else if (/歐姆/.test(spotName)) {
            const omHit = OUM_DUNGEON_HUNT_ENTRIES[0];
            if (omHit) {
              mapId = omHit.map;
              teleportId = omHit.id;
              spotName = omHit.name;
            }
          } else if (/大洞穴.*北|北.*大洞穴|拉門.*大洞穴|大洞穴.*拉門/.test(spotName)) {
            const cvHit = CAVERN400_NORTH_HUNT_ENTRIES[0];
            if (cvHit) {
              mapId = cvHit.map;
              teleportId = cvHit.id;
              spotName = cvHit.name;
            }
          }
          if (mapId == null && !(toiFloor > 0) && !(teleportId > 0)) {
            const cuHit = monitorCustomLocations.find(l => normT(l.name) === qk) || monitorCustomLocations.find(l => normT(l.name).includes(qk));
            const bmHit = !cuHit && ((snap.huntBookmarks || []).find(b => normT(b.name) === qk) || (snap.huntBookmarks || []).find(b => normT(b.name).includes(qk)));
            const tpHit = !cuHit && !bmHit && ((snap.huntTeleports || []).find(t => normT(t.name) === qk) || (snap.huntTeleports || []).find(t => normT(t.name).includes(qk)));
            if (cuHit) {
              mapId = cuHit.mapId;
              if (x == null && cuHit.x) x = cuHit.x;
              if (y == null && cuHit.y) y = cuHit.y;
              if (cuHit.teleportId > 0) teleportId = cuHit.teleportId;
              if (cuHit.toiFloor > 0) toiFloor = cuHit.toiFloor;
              spotName = cuHit.name;
            } else if (bmHit) {
              mapId = bmHit.map;
              if (x == null) x = bmHit.x;
              if (y == null) y = bmHit.y;
              spotName = bmHit.name;
            } else if (tpHit) {
              mapId = tpHit.map;
              if (tpHit.id > 0) teleportId = tpHit.id;
              if (x == null && tpHit.x) x = tpHit.x;
              if (y == null && tpHit.y) y = tpHit.y;
              if (tpHit.toiFloor > 0) toiFloor = tpHit.toiFloor;
              spotName = tpHit.name;
            }
          }
        }
        if (toiFloor > 0 && mapId == null) mapId = 100 + toiFloor;
        if (teleportId > 91000 && teleportId <= 91100 && mapId == null) {
          toiFloor = teleportId - 91000;
          mapId = 100 + toiFloor;
        }
        if (teleportId >= 92000 && teleportId < 93000) {
          const acDef = ANT_CAVE_HUNT_ENTRIES.find(e => e.id === teleportId);
          if (acDef) {
            if (mapId == null) mapId = acDef.map;
            if (!spotName) spotName = acDef.name;
          }
        }
        if (teleportId === 93310 || mapId === 310) {
          const omDef = OUM_DUNGEON_HUNT_ENTRIES[0];
          if (omDef) {
            if (mapId == null) mapId = omDef.map;
            if (!teleportId) teleportId = omDef.id;
            if (!spotName) spotName = omDef.name;
          }
        }
        if (teleportId === 93400) {
          const cvDef = CAVERN400_NORTH_HUNT_ENTRIES[0];
          if (cvDef) {
            if (mapId == null) mapId = cvDef.map;
            if (!spotName) spotName = cvDef.name;
          }
        }
        if (mapId == null || !Number.isInteger(mapId) || mapId < 0) {
          return { ok: false, error: 'INVALID_DESTINATION', msg: '請選擇有效地點、線上角色，或輸入正確的地圖 ID' };
        }
        destLabel = (spotName || ('圖' + mapId)) + (x && y ? (' (' + x + ',' + y + ')') : (' [圖' + mapId + ']'));
        payload = {
          mapId,
          x,
          y,
          teleportId,
          toiFloor,
          spotName: spotName || ('圖' + mapId),
          autoMode,
          inPlaceAuto,
          patrolRadius,
          arriveRadius,
          tightPack: body?.tightPack !== false,
          ...(nativeAutoPatch ? { nativeAutoPatch } : {})
        };
      }

      // Pre-classify dead / offline / not-in-world tabs so we don't waste stagger slots on them AND immediately surface exact reasons
      const moveTabs = [];
      for (const c of candidateChars) {
        const mk = memberKeyOf(c);
        if (!c.online || c.stale) {
          skippedOfflineCount++;
          preMembers.set(mk, {
            key: mk, tabId: c.tabId, charKey: c.charKey || '', charName: stripRemoteCharTag(c.charName), server: String(c.server || 's2'),
            cmdId: '', delayMs: 0, dispatchedAt: now, initialState: 'failed', initialCode: 'offline', initialCategory: '🔌 分頁無回應',
            initialReason: '分頁離線或心跳逾時 ' + Math.round((c.ageMs || 0) / 1000) + 's（請檢查瀏覽器分頁或按 F5 重整）',
            ackOk: null, ackDetail: '', ackAt: 0, everArrivedAt: 0, lastPosSig: '', lastMovedAt: now
          });
          continue;
        }
        if (!c.inWorld || c.reconnecting) {
          skippedOfflineCount++;
          preMembers.set(mk, {
            key: mk, tabId: c.tabId, charKey: c.charKey || '', charName: stripRemoteCharTag(c.charName), server: String(c.server || 's2'),
            cmdId: '', delayMs: 0, dispatchedAt: now, initialState: 'failed', initialCode: 'not-in-world', initialCategory: '🔄 未進遊戲／重連中',
            initialReason: c.reconnecting ? '派發時斷線重連中，尚未進入遊戲地圖' : '派發時角色在登入或選角畫面，尚未進入遊戲世界',
            ackOk: null, ackDetail: '', ackAt: 0, everArrivedAt: 0, lastPosSig: '', lastMovedAt: now
          });
          continue;
        }
        if (c.dead && !monitorAutoReviveState.enabled) {
          skippedDeadCount++;
          preMembers.set(mk, {
            key: mk, tabId: c.tabId, charKey: c.charKey || '', charName: stripRemoteCharTag(c.charName), server: String(c.server || 's2'),
            cmdId: '', delayMs: 0, dispatchedAt: now, initialState: 'failed', initialCode: 'dead', initialCategory: '💀 角色死亡',
            initialReason: '角色處於死亡狀態（位於 ' + formatCharLocBrief(c) + '，請先復活後再點補派）',
            ackOk: null, ackDetail: '', ackAt: 0, everArrivedAt: 0, lastPosSig: '', lastMovedAt: now
          });
          continue;
        }
        moveTabs.push(c.tabId);
      }

      payload.autoRevive = !!monitorAutoReviveState.enabled;
      payload.reviveDelaySec = monitorAutoReviveState.delaySec;
      payload.reviveMaxRetries = monitorAutoReviveState.maxRetries;

      const r = moveTabs.length
        ? await dispatchMonitorControl({
            action: 'group-hunt',
            targets: moveTabs,
            payload,
            skipPk,
            staggerMs
          })
        : { ok: true, dispatchedCount: 0, skippedPkCount: 0, fallbackCount: 0, staggerSpanMs: 0, dispatched: [], skippedPk: [], needsOsFallback: [], remoteErrors: [] };

      const dispatchedCount = Number(r?.dispatchedCount) || 0;
      const dispByTab = new Map((r?.dispatched || []).map(d => [d.tabId, d]));
      const pkByTab = new Map((r?.skippedPk || []).map(s => [s.tabId, s]));
      const fbByTab = new Map((r?.needsOsFallback || []).map(f => [f.tabId, f]));
      const remoteErrors = Array.isArray(r?.remoteErrors) ? r.remoteErrors : [];

      for (const c of candidateChars) {
        const mk = memberKeyOf(c);
        if (preMembers.has(mk)) continue;
        const dHit = dispByTab.get(c.tabId);
        if (dHit) {
          const sameStartMap = c.inWorld && c.mapId != null && Number(c.mapId) === Number(payload.mapId);
          const hasDstXY = Number.isFinite(payload.x) && Number.isFinite(payload.y) && payload.x > 0 && payload.y > 0;
          const startDist = (sameStartMap && hasDstXY && c.x != null && c.y != null)
            ? Math.max(Math.abs(Number(c.x) - payload.x), Math.abs(Number(c.y) - payload.y))
            : null;
          const inPlaceReadyNow = !inPlaceAuto || autoMode !== 'game' || !!(c.nativeAuto && c.nativeAuto.roamOn === true && Number(c.nativeAuto.roamRange) === 0 && Number(c.nativeAuto.chase) === 1 && !c.nativeAuto.noMobTpOn && !c.nativeAuto.follow);
          const alreadyAutoOk = autoMode === 'none' ? true : (autoMode === 'game' ? (!!c.gameAutoOn && inPlaceReadyNow) : !!c.edisonAutoOn);
          const alreadyHere = sameStartMap && alreadyAutoOk && (hasDstXY ? (startDist != null && startDist === 0) : (!payload.teleportId));
          preMembers.set(mk, {
            key: mk,
            tabId: c.tabId,
            charKey: c.charKey || '',
            charName: stripRemoteCharTag(c.charName),
            server: String(c.server || 's2'),
            cmdId: String(dHit.cmdId || ''),
            delayMs: Math.max(0, Number(dHit.delayMs) || 0),
            dispatchedAt: now,
            initialState: 'dispatched',
            initialCode: 'ok',
            initialCategory: '',
            initialReason: '',
            ackOk: null,
            ackDetail: '',
            ackAt: 0,
            everArrivedAt: alreadyHere ? now : 0,
            lastPosSig: (c.mapId != null ? (c.mapId + ':' + (c.x ?? '') + ',' + (c.y ?? '')) : ''),
            lastMovedAt: now
          });
          continue;
        }
        if (pkByTab.has(c.tabId)) {
          preMembers.set(mk, {
            key: mk, tabId: c.tabId, charKey: c.charKey || '', charName: stripRemoteCharTag(c.charName), server: String(c.server || 's2'),
            cmdId: '', delayMs: 0, dispatchedAt: now, initialState: 'skipped', initialCode: 'pk-skipped', initialCategory: '⚔ PK中略過',
            initialReason: '派發時處於 PK 戰鬥中' + (c.pkTargetName ? ('（目標：' + c.pkTargetName + '）') : '') + '，因開啟「跳過PK中」而略過',
            ackOk: null, ackDetail: '', ackAt: 0, everArrivedAt: 0, lastPosSig: '', lastMovedAt: now
          });
          continue;
        }
        const fbHit = fbByTab.get(c.tabId);
        if (fbHit) {
          const isStale = fbHit.reason === 'stale';
          preMembers.set(mk, {
            key: mk, tabId: c.tabId, charKey: c.charKey || '', charName: stripRemoteCharTag(c.charName), server: String(c.server || 's2'),
            cmdId: '', delayMs: 0, dispatchedAt: now, initialState: 'failed',
            initialCode: isStale ? 'offline' : 'legacy-script',
            initialCategory: isStale ? '🔌 分頁無回應' : '🧩 舊版無遠控',
            initialReason: isStale ? '分頁心跳逾時無回應，請檢查分頁或 F5 重整' : ('腳本版本過舊（' + (c.ver || '舊版') + '）無遠端控制接口，請點「🔄 升級舊版」'),
            ackOk: null, ackDetail: '', ackAt: 0, everArrivedAt: 0, lastPosSig: '', lastMovedAt: now
          });
          continue;
        }
        const rNodeMatch = /^remote:([^:]+):/.exec(String(c.tabId || ''));
        const rErr = rNodeMatch ? remoteErrors.find(e => e.nodeId === rNodeMatch[1]) : null;
        preMembers.set(mk, {
          key: mk, tabId: c.tabId, charKey: c.charKey || '', charName: stripRemoteCharTag(c.charName), server: String(c.server || 's2'),
          cmdId: '', delayMs: 0, dispatchedAt: now, initialState: 'failed', initialCode: rErr ? 'remote-offline' : 'not-dispatched',
          initialCategory: rErr ? '☁ 遠端節點異常' : '⚠ 未成功派發',
          initialReason: rErr ? ('遠端節點「' + (rErr.label || rErr.nodeId) + '」連線異常：' + rErr.error) : '指令未能派發至此角色分頁',
          ackOk: null, ackDetail: '', ackAt: 0, everArrivedAt: 0, lastPosSig: '', lastMovedAt: now
        });
      }

      if (!isRetry || !monitorMoveAll.active) {
        monitorMoveAll = {
          active: true,
          missionId: 'ma_' + now + '_' + (++monitorCmdSeq),
          kind: isCharDest ? 'char' : (destKind || 'coords'),
          destLabel,
          spotName: payload.spotName || destLabel,
          mapId: payload.mapId,
          x: payload.x ?? null,
          y: payload.y ?? null,
          teleportId: payload.teleportId || 0,
          toiFloor: payload.toiFloor || 0,
          targetTabId: resolvedAnchor?.tabId || '',
          targetCharKey: resolvedAnchor?.charKey || targetCharKey || '',
          targetCharId: resolvedAnchor ? (Math.round(Number(resolvedAnchor.charId)) || 0) : 0,
          targetCharName: resolvedAnchor ? stripRemoteCharTag(resolvedAnchor.charName) : targetCharName,
          targetServer: resolvedAnchor ? String(resolvedAnchor.server || 's2') : '',
          autoMode,
          inPlaceAuto,
          modeLabel,
          patrolRadius,
          arriveRadius,
          staggerMs,
          skipPk,
          autoRetry: body?.autoRetry !== false,
          autoRetryMax: 2,
          nativeAutoPatch,
          excludedUncheckedCount,
          lastPushedMap: payload.mapId,
          lastPushedX: payload.x ?? null,
          lastPushedY: payload.y ?? null,
          lastSyncAt: now,
          startedAt: now,
          updatedAt: now,
          members: preMembers
        };
        if (!isCharDest && payload.mapId != null) {
          recordMoveAllLocationMemory({
            mapId: payload.mapId, x: payload.x ?? null, y: payload.y ?? null,
            teleportId: payload.teleportId || 0, toiFloor: payload.toiFloor || 0,
            spotName: payload.spotName || destLabel, mapName: body?.mapName || '',
            autoMode
          }, now);
        }
        if ((autoMode === 'game' || autoMode === 'edison') && payload.mapId != null) {
          for (const mk of preMembers.keys()) {
            anchorHitReturnSpot(mk, {
              mapId: payload.mapId, x: payload.x ?? null, y: payload.y ?? null,
              teleportId: payload.teleportId || 0, toiFloor: payload.toiFloor || 0,
              spotName: payload.spotName || destLabel, autoMode
            }, now);
            const hrRec = getHitReturnRec(mk);
            if (hrRec.spot) hrRec.spot.locked = true;
            if (hrRec.stage === 'stopped-limit') { hrRec.stage = 'watching'; hrRec.hitTimes = []; }
          }
        }
      } else {
        if (monitorMoveAll !== originalMission || !monitorMoveAll.active) {
          return { ok: false, error: 'MISSION_CHANGED', msg: '補派期間任務已變更，未覆寫新行程。請核對 LOG。' };
        }
        monitorMoveAll.destLabel = destLabel;
        monitorMoveAll.mapId = payload.mapId;
        monitorMoveAll.x = payload.x ?? null;
        monitorMoveAll.y = payload.y ?? null;
        monitorMoveAll.lastPushedMap = payload.mapId;
        monitorMoveAll.lastPushedX = payload.x ?? null;
        monitorMoveAll.lastPushedY = payload.y ?? null;
        monitorMoveAll.lastSyncAt = now;
        monitorMoveAll.updatedAt = now;
        for (const [mk, rec] of preMembers.entries()) {
          if (rec.initialState === 'self') continue;
          monitorMoveAll.members.set(mk, retainMoveBudget(monitorMoveAll.members.get(mk), rec));
        }
      }

      if (dispatchedCount > 0 && monitorFollowChar.active) {
        const movedSet = new Set((r?.dispatched || []).map(d => d.tabId).filter(Boolean));
        monitorFollowChar.followerTabs = monitorFollowChar.followerTabs.filter(tid => !movedSet.has(tid));
        if (monitorFollowChar.followerMeta) for (const tid of movedSet) monitorFollowChar.followerMeta.delete(tid);
        if (!monitorFollowChar.followerTabs.length) {
          const oldAnchor = monitorFollowChar.targetTabId;
          monitorFollowChar.active = false;
          monitorFollowChar.targetTabId = '';
          monitorFollowChar.targetCharKey = '';
          monitorFollowChar.targetCharName = '';
          monitorFollowChar.updatedAt = Date.now();
          if (followCharSyncTimer) { clearInterval(followCharSyncTimer); followCharSyncTimer = null; }
          if (oldAnchor) {
            Promise.resolve(dispatchMonitorControl({ action: 'follow-anchor', targets: [oldAnchor], payload: { active: false }, skipPk: false, staggerMs: 0, humanStagger: false })).catch(() => {});
          }
        }
      }
      scheduleMonitorBroadcast(true);

      const skippedPkCount = Number(r?.skippedPkCount) || 0;
      const fallbackCount = Number(r?.fallbackCount) || 0;
      const extraParts = [];
      if (skippedSelfCount > 0) extraParts.push('目標本人原地待命');
      if (skippedDeadCount > 0) extraParts.push('💀死亡未派 ' + skippedDeadCount + ' 隻');
      if (skippedOfflineCount > 0) extraParts.push('🔌離線/未進圖 ' + skippedOfflineCount + ' 隻');
      if (skippedDiffSrvCount > 0) extraParts.push('跨服略過 ' + skippedDiffSrvCount + ' 隻');
      if (skippedPkCount > 0) extraParts.push('⚔PK略過 ' + skippedPkCount + ' 隻');
      if (fallbackCount > 0) extraParts.push('🧩舊版 ' + fallbackCount + ' 隻需升級');
      if (remoteErrors.length > 0) extraParts.push('遠端異常：' + remoteErrors.map(e => (e.label || e.nodeId) + '=' + e.error).join(', '));

      const view = buildMoveAllView(allChars, now);
      const prefix = isRetry ? '🔄 補派未到成員前往 ' : '📍 全體前往 ';
      const msg = dispatchedCount > 0
        ? (prefix + destLabel + '（' + modeLabel + '）：已派發 ' + dispatchedCount + ' 隻' + (extraParts.length ? (' · ' + extraParts.join(' · ')) : ''))
        : ('⚠ 沒有可立即出發的角色' + (extraParts.length ? ('（' + extraParts.join(' · ') + '）') : ''));

      return {
        ok: dispatchedCount > 0,
        destLabel,
        autoMode,
        modeLabel,
        dispatchedCount,
        skippedSelfCount,
        skippedDeadCount,
        skippedOfflineCount,
        skippedDiffSrvCount,
        skippedPkCount,
        fallbackCount,
        humanSpanMs: Number(r?.staggerSpanMs) || 0,
        remoteErrors,
        moveAll: view,
        msg
      };
    };

    if (req.method === 'POST' && urlPath === '/api/monitor/move-all') {
      try { req.socket?.setNoDelay?.(true); } catch (_) {}
      let body;
      try { body = await readJsonBody(req, 131072); }
      catch (err) { return sendJson(res, err.message === 'PAYLOAD_TOO_LARGE' ? 413 : 400, { ok: false, error: err.message }); }
      const invalid = monitorBodyScopeError(body);
      if (invalid) return sendJson(res, 400, invalid);
      const out = await executeMonitorMoveAll(body, false);
      return sendJson(res, 200, out);
    }

    if (req.method === 'POST' && urlPath === '/api/monitor/move-all/retry') {
      try { req.socket?.setNoDelay?.(true); } catch (_) {}
      let body = {};
      try { body = await readJsonBody(req, 65536); }
      catch (err) { return sendJson(res, err.message === 'PAYLOAD_TOO_LARGE' ? 413 : 400, { ok: false, error: err.message }); }
      const invalid = monitorBodyScopeError(body);
      if (invalid) return sendJson(res, 400, invalid);
      if (!monitorMoveAll.active || !monitorMoveAll.members.size) {
        return sendJson(res, 200, { ok: false, error: 'NO_ACTIVE_MISSION', msg: '目前沒有進行中或可補派的全體前往任務' });
      }
      const now = Date.now();
      const snap = buildMonitorSnapshot(now);
      const view = buildMoveAllView(snap.characters || [], now);
      if (body?.missionId != null && body.missionId !== view.missionId) {
        return sendJson(res, 409, { ok:false, error:'MISSION_CHANGED', moveAll:view, msg:'行程已變更，請重新核對要補派的成員。' });
      }
      const includeStalled = body?.includeStalled !== false;
      const includeMoving = body?.includeMoving === true;
      const wantedExplicit = Array.isArray(body?.targets)
        ? new Set(body.targets.map(x => String(x || '').trim()).filter(Boolean))
        : null;
      const retryTargets = [];
      for (const m of (view.members || [])) {
        if (!moveRetryAllowed(m, body?.retryMode)) continue;
        if (body?.retryMode === 'retryable') {
          const current = (snap.characters || []).find(c => c.tabId === m.tabId);
          if (!current || (m.charKey && current.charKey !== m.charKey) || current.dead || current.pkEnabled ||
              !current.online || !current.inWorld || current.stale || current.reconnecting) continue;
        }
        if (wantedExplicit) {
          if (wantedExplicit.has(m.tabId) || wantedExplicit.has(m.charKey)) retryTargets.push(m.charKey || m.tabId);
          continue;
        }
        if (m.retryable || (includeMoving && (m.status === 'moving' || m.status === 'queued')) || (includeStalled && m.status === 'moving' && /停滯/.test(m.category || ''))) {
          retryTargets.push(m.charKey || m.tabId);
        }
      }
      if (!retryTargets.length) {
        return sendJson(res, 200, { ok: false, error: 'NO_RETRY_TARGETS', moveAll: view, msg: view.allArrived ? '🎉 所有成員均已到齊，無需補派' : '目前沒有可補派的未到成員（其餘成員正在移動途中）' });
      }
      if (monitorMoveAll.kind === 'multi-leader') {
        const allChars = snap.characters || [];
        const groups = new Map();
        const autoModeR = body?.autoMode || monitorMoveAll.autoMode || 'none';
        const staggerR = body?.staggerMs != null ? body.staggerMs : Math.min(850, monitorMoveAll.staggerMs || 850);
        const skipPkR = body?.includePk === true ? false : monitorMoveAll.skipPk;
        for (const rk of retryTargets) {
          const m = monitorMoveAll.members.get(rk) || [...monitorMoveAll.members.values()].find(x => x && (x.tabId === rk || x.charKey === rk));
          const c = allChars.find(x => x && (x.tabId === (m?.tabId || rk) || (m?.charKey && x.charKey === m.charKey) || x.charKey === rk));
          if (!m || !c || !c.online || c.stale || !c.inWorld || c.reconnecting || (c.dead && !monitorAutoReviveState.enabled)) continue;
          const mAnchor = allChars.find(x => x && ((m.targetTabId && x.tabId === m.targetTabId) || (m.targetCharKey && x.charKey === m.targetCharKey))) || null;
          const gMap = (mAnchor && mAnchor.online && mAnchor.inWorld && mAnchor.mapId != null)
            ? Math.round(Number(mAnchor.mapId))
            : (m.targetMapId != null ? Math.round(Number(m.targetMapId)) : monitorMoveAll.mapId);
          const gX = (mAnchor && mAnchor.online && mAnchor.inWorld && mAnchor.x != null && Number(mAnchor.x) > 0)
            ? Math.round(Number(mAnchor.x))
            : (m.targetX != null && Number(m.targetX) > 0 ? Math.round(Number(m.targetX)) : monitorMoveAll.x);
          const gY = (mAnchor && mAnchor.online && mAnchor.inWorld && mAnchor.y != null && Number(mAnchor.y) > 0)
            ? Math.round(Number(mAnchor.y))
            : (m.targetY != null && Number(m.targetY) > 0 ? Math.round(Number(m.targetY)) : monitorMoveAll.y);
          if (gMap == null) continue;
          const gk = String(mAnchor?.tabId || m.targetTabId || m.targetCharKey || gMap);
          let grp = groups.get(gk);
          if (!grp) {
            grp = {
              mapId: gMap, x: gX, y: gY,
              leaderId: Math.round(Number(mAnchor?.charId || m.targetCharId) || 0),
              leaderName: stripRemoteCharTag(mAnchor?.charName || m.targetCharName || ''),
              items: []
            };
            groups.set(gk, grp);
          }
          grp.items.push({ m, c });
        }
        let dispatchedCount = 0;
        for (const grp of groups.values()) {
          const pld = {
            mapId: grp.mapId, x: grp.x, y: grp.y, teleportId: 0,
            toiFloor: (grp.mapId >= 101 && grp.mapId <= 200) ? (grp.mapId - 100) : 0,
            spotName: grp.leaderName ? ('👑隊長 ' + grp.leaderName) : monitorMoveAll.spotName,
            autoMode: autoModeR, inPlaceAuto: body?.inPlaceAuto !== undefined ? !!body.inPlaceAuto : !!monitorMoveAll.inPlaceAuto, patrolRadius: monitorMoveAll.patrolRadius || 0, arriveRadius: monitorMoveAll.arriveRadius || 2,
            autoRevive: !!monitorAutoReviveState.enabled, reviveDelaySec: monitorAutoReviveState.delaySec, reviveMaxRetries: monitorAutoReviveState.maxRetries,
            tightPack: true,
            ...(grp.leaderId ? { followLeaderId: grp.leaderId } : {}),
            ...(grp.leaderName ? { followLeaderName: grp.leaderName } : {}),
            ...(monitorMoveAll.nativeAutoPatch ? { nativeAutoPatch: monitorMoveAll.nativeAutoPatch } : {})
          };
          const r = await dispatchMonitorControl({ action: 'group-hunt', targets: grp.items.map(x => x.c.tabId), payload: pld, skipPk: skipPkR, staggerMs: staggerR });
          const dispByTab = new Map((r?.dispatched || []).map(d => [d.tabId, d]));
          for (const { m, c } of grp.items) {
            const d = dispByTab.get(c.tabId);
            if (!d) continue;
            dispatchedCount++;
            m.tabId = c.tabId; m.cmdId = String(d.cmdId || ''); m.delayMs = Math.max(0, Number(d.delayMs) || 0);
            m.dispatchedAt = now; m.initialState = 'dispatched'; m.initialCode = 'ok'; m.ackOk = null;
            m.ackDetail = ''; m.stoppedManually = false; m.everArrivedAt = 0;
            m.arrivedMapId = null; m.arrivedX = null; m.arrivedY = null;
            m.targetMapId = grp.mapId; m.targetX = grp.x; m.targetY = grp.y; m.lastMovedAt = now;
          }
        }
        monitorMoveAll.updatedAt = now;
        scheduleMonitorBroadcast(true);
        const nextView = buildMoveAllView(allChars, now);
        return sendJson(res, 200, {
          ok: dispatchedCount > 0,
          dispatchedCount,
          moveAll: nextView,
          msg: dispatchedCount > 0 ? ('🔄 已補派 ' + dispatchedCount + ' 隻前往各自隊長身邊') : '⚠ 沒有可立即出發的角色'
        });
      }
      const retryBody = {
        kind: monitorMoveAll.kind,
        mapId: monitorMoveAll.mapId,
        x: monitorMoveAll.x,
        y: monitorMoveAll.y,
        teleportId: monitorMoveAll.teleportId,
        toiFloor: monitorMoveAll.toiFloor,
        spotName: monitorMoveAll.spotName,
        targetTabId: monitorMoveAll.targetTabId,
        targetCharKey: monitorMoveAll.targetCharKey,
        targetCharName: monitorMoveAll.targetCharName,
        autoMode: body?.autoMode || monitorMoveAll.autoMode,
        inPlaceAuto: body?.inPlaceAuto !== undefined ? !!body.inPlaceAuto : !!monitorMoveAll.inPlaceAuto,
        patrolRadius: monitorMoveAll.patrolRadius,
        arriveRadius: monitorMoveAll.arriveRadius,
        staggerMs: body?.staggerMs != null ? body.staggerMs : Math.min(850, monitorMoveAll.staggerMs || 850),
        skipPk: body?.includePk === true ? false : monitorMoveAll.skipPk,
        nativeAutoPatch: monitorMoveAll.nativeAutoPatch,
        targets: retryTargets
      };
      const out = await executeMonitorMoveAll(retryBody, true);
      return sendJson(res, 200, out);
    }

    if (req.method === 'GET' && urlPath === '/api/monitor/follow-char') {
      const now = Date.now();
      const snap = buildMonitorSnapshot(now);
      return sendJson(res, 200, { ok: true, followChar: buildFollowCharView(snap.characters || [], now) });
    }

    if (req.method === 'POST' && urlPath === '/api/monitor/follow-char') {
      try { req.socket?.setNoDelay?.(true); } catch (_) {}
      let body;
      try { body = await readJsonBody(req, 65536); }
      catch (err) { return sendJson(res, err.message === 'PAYLOAD_TOO_LARGE' ? 413 : 400, { ok: false, error: err.message }); }
      const r = await startMonitorFollowChar(body);
      return sendJson(res, 200, r);
    }

    if (req.method === 'POST' && urlPath === '/api/monitor/follow-char/stop') {
      try { req.socket?.setNoDelay?.(true); } catch (_) {}
      let body = {};
      try { body = await readJsonBody(req, 32768); }
      catch (err) { return sendJson(res, err.message === 'PAYLOAD_TOO_LARGE' ? 413 : 400, { ok: false, error: err.message }); }
      const r = await stopMonitorFollowChar(body);
      return sendJson(res, 200, r);
    }

    if (req.method === 'POST' && urlPath === '/api/monitor/follow-char/retry') {
      try { req.socket?.setNoDelay?.(true); } catch (_) {}
      let body = {};
      try { body = await readJsonBody(req, 32768); }
      catch (err) { return sendJson(res, err.message === 'PAYLOAD_TOO_LARGE' ? 413 : 400, { ok: false, error: err.message }); }
      const r = await retryMonitorFollowChar(body);
      return sendJson(res, 200, r);
    }

    if (req.method === 'GET' && urlPath === '/api/monitor/char-spots/logs') {
      return sendJson(res, 200, eventLog.query(new URL(req.url, activeUrl).searchParams), req);
    }

    if (req.method === 'GET' && urlPath === '/api/monitor/char-spots') {
      const now = Date.now();
      const chars = buildMonitorSnapshot(now).characters || [];
      return sendJson(res, 200, { ok: true, charSpots: buildCharSpotsView(chars, now) });
    }

    if (req.method === 'POST' && urlPath === '/api/monitor/char-spots/config') {
      let body = {};
      try { body = await readJsonBody(req, 32768); }
      catch (err) { return sendJson(res, err.message === 'PAYLOAD_TOO_LARGE' ? 413 : 400, { ok: false, error: err.message }); }
      const wasGuardOn = !!monitorCharSpotsState.config.guardEnabled;
      monitorCharSpotsState.config = sanitizeCharSpotConfig(body, monitorCharSpotsState.config);
      if (body?.guardEnabled === false) monitorCharSpotsState.config.guardTargets = null;
      eventLog.add('info', 'settings', 'guard', '已更新練功守衛設定', null, monitorCharSpotsState.config);
      const nowCfg = Date.now();
      if (!wasGuardOn && monitorCharSpotsState.config.guardEnabled) {
        // Guard just turned ON: arm all enabled idle/unstarted characters for proactive auto-deploy!
        for (const [ck, trk] of monitorCharSpotTrack.entries()) {
          if (!trk) continue;
          if (trk.stage === 'idle' || trk.stage === 'blocked' || trk.stage === 'resting') {
            trk.stage = 'idle';
            trk.consecutiveFails = 0;
            trk.restReason = '';
            trk.bootDetectedAt = nowCfg;
          }
        }
      }
      saveMonitorCharSpots();
      if (!body?._fromHub) forwardCharSpotsToRemotes('/api/monitor/char-spots/config', monitorCharSpotsState.config);
      scheduleMonitorBroadcast(true);
      const chars = buildMonitorSnapshot(nowCfg).characters || [];
      return sendJson(res, 200, { ok: true, charSpots: buildCharSpotsView(chars, nowCfg) });
    }

    if (req.method === 'POST' && urlPath === '/api/monitor/char-spots/set') {
      let body = {};
      try { body = await readJsonBody(req, 65536); }
      catch (err) { return sendJson(res, err.message === 'PAYLOAD_TOO_LARGE' ? 413 : 400, { ok: false, error: err.message }); }
      const now = Date.now();
      const ck = String(body?.charKey || '').trim().slice(0, 128);
      if (!ck) return sendJson(res, 400, { ok: false, error: 'MISSING_CHAR_KEY' });
      if (body?.remove === true || body?.clear === true) {
        delete monitorCharSpotsState.spots[ck];
        monitorCharSpotTrack.delete(ck);
        saveMonitorCharSpots();
        if (!body?._fromHub) forwardSpotChanges([], [ck]);
        scheduleMonitorBroadcast(true);
        const chars = buildMonitorSnapshot(now).characters || [];
        return sendJson(res, 200, { ok: true, removed: true, charSpots: buildCharSpotsView(chars, now) });
      }
      const prev = monitorCharSpotsState.spots[ck] || null;
      const clean = sanitizeCharSpotProfile(ck, body?.dispatchNow ? { ...body, runState: 'running' } : body, prev, now);
      if (!clean || (body.primary && !clean.primary) || (body.backup?.enabled && !clean.backup)) {
        return sendJson(res, 400, { ok: false, error: 'INVALID_SPOT_PROFILE' });
      }
      monitorCharSpotsState.spots[ck] = clean;
      if (body?.resetState !== false) {
        const trk = getCharSpotTrack(ck);
        resetSpotTrip(trk, now);
        if (body?.activeSlot === 'backup' && clean.backup?.enabled) trk.activeSlot = 'backup';
        else if (!clean.backup?.enabled || body?.activeSlot === 'primary') trk.activeSlot = 'primary';
        spotEvent('info', 'profile', '已更新練功點', clean, trk, getActiveCharSpotDest(clean, trk));
      }
      if (body?.enableGuard === true || body?.dispatchNow === true) {
        armSpotTargets([ck], now);
      }
      if (!saveMonitorCharSpots()) return sendJson(res, 500, { ok: false, error: 'SPOT_SAVE_FAILED' });
      if (!body?._fromHub) forwardSpotChanges([clean]);
      let dispatchResult = null;
      if (body?.dispatchNow === true && !body?._fromHub) {
        dispatchResult = await dispatchCharSpotsBatch({
          targets: [ck],
          scope: 'targets',
          slot: body?.activeSlot || '',
          includeDisabled: true
        });
      }
      scheduleMonitorBroadcast(true);
      const chars = buildMonitorSnapshot(Date.now()).characters || [];
      return sendJson(res, 200, { ok: true, profile: clean, ...(dispatchResult ? { dispatchResult } : {}), charSpots: buildCharSpotsView(chars) });
    }

    if (req.method === 'POST' && urlPath === '/api/monitor/char-spots/batch') {
      let body = {};
      try { body = await readJsonBody(req, 131072); }
      catch (err) { return sendJson(res, err.message === 'PAYLOAD_TOO_LARGE' ? 413 : 400, { ok: false, error: err.message }); }
      const now = Date.now();
      const op = String(body?.op || '').trim();
      const snap = buildMonitorSnapshot(now);
      const allChars = snap.characters || [];
      const resolvePool = () => {
        if (Array.isArray(body?.targets)) {
          const want = new Set(body.targets.map(x => String(x || '').trim()).filter(Boolean));
          const selected = allChars.filter(c => c && (want.has(String(c.tabId || '')) || want.has(String(c.charKey || ''))));
          if (['start-auto-hunt', 'pause-auto-hunt', 'stop-auto-hunt', 'copy-from', 'update-fields', 'clear', 'set-auto-mode', 'swap-backup', 'switch-slot'].includes(op)) {
            for (const key of want) {
              if (selected.some(c => c.charKey === key || c.tabId === key)) continue;
              const p = monitorCharSpotsState.spots[key];
              if (p && (p.primary || op === 'copy-from' || op === 'update-fields' || op === 'clear')) {
                selected.push({ charKey: key, charName: p.charName, server: p.server, online: false });
              }
            }
          }
          return selected;
        }
        if (body?.scope === 'targets' || (body?.targets != null && body.targets !== 'all')) return [];
        return allChars.filter(c => c && c.online && !c.stale);
      };
      const pool = resolvePool();
      let affected = 0;
      const stopping = [];
      const removedKeys = [];
      const updatedProfiles = [];

      if (op === 'capture-current') {
        const slot = body?.slot === 'backup' ? 'backup' : 'primary';
        for (const c of pool) {
          if (!c || !c.inWorld || c.mapId == null || !Number.isInteger(Number(c.mapId))) continue;
          const ck = String(c.charKey || c.tabId || '').trim();
          if (!ck) continue;
          const mId = Math.round(Number(c.mapId));
          const mName = String(c.mapName || '').trim() || resolveKnownMapName(mId) || ('地圖 ' + mId);
          const cx = c.x != null && Number(c.x) > 0 ? Math.round(Number(c.x)) : null;
          const cy = c.y != null && Number(c.y) > 0 ? Math.round(Number(c.y)) : null;
          const autoM = c.pathHuntStage && c.pathHuntStage !== 'idle' ? 'path' : (c.edisonAutoOn ? 'edison' : 'game');
          const prev = monitorCharSpotsState.spots[ck] || null;
          const dest = {
            spotName: mName,
            mapId: mId,
            mapName: mName,
            x: cx,
            y: cy,
            teleportId: 0,
            toiFloor: (mId >= 101 && mId <= 200) ? (mId - 100) : 0,
            autoMode: autoM,
            patrolRadius: prev?.primary?.patrolRadius ?? 16,
            arriveRadius: 2,
            tightPack: false,
            nativeAutoPreset: prev?.primary?.nativeAutoPreset || ''
          };
          const patch = slot === 'backup'
            ? { charName: stripRemoteCharTag(c.charName), server: c.server || 's2', backup: { enabled: true, ...dest } }
            : { charName: stripRemoteCharTag(c.charName), server: c.server || 's2', primary: dest };
          const clean = sanitizeCharSpotProfile(ck, patch, prev, now);
          if (clean) {
            monitorCharSpotsState.spots[ck] = clean;
            const trk = getCharSpotTrack(ck);
            if (slot === 'primary') {
              resetSpotTrip(trk, now);
              trk.activeSlot = 'primary';
              trk.stage = 'watching';
              trk.everAtSpot = true;
            }
            updatedProfiles.push(clean);
            affected++;
          }
        }
      } else if (op === 'assign-spot') {
        const baseDest = sanitizeCharSpotDest(body?.spot || body?.primary || body);
        if (!baseDest) return sendJson(res, 400, { ok: false, error: 'INVALID_SPOT' });
        const slot = body?.slot === 'backup' ? 'backup' : 'primary';
        const spreadRad = Math.max(0, Math.min(8, Math.round(Number(body?.autoSpreadRadius) || 0)));
        const seed = now % 997;
        for (let idx = 0; idx < pool.length; idx++) {
          const c = pool[idx];
          const ck = String(c.charKey || c.tabId || '').trim();
          if (!ck) continue;
          const prev = monitorCharSpotsState.spots[ck] || null;
          let dest = { ...baseDest };
          if (spreadRad > 0 && pool.length >= 2 && dest.x != null && dest.y != null) {
            const off = computeAntiStackOffset(idx, pool.length, Math.min(4, spreadRad), seed);
            dest.x = Math.max(1, dest.x + off.dx);
            dest.y = Math.max(1, dest.y + off.dy);
          }
          const patch = {
            charName: stripRemoteCharTag(c.charName),
            server: c.server || 's2',
            ...(body?.groupTag !== undefined ? { groupTag: body.groupTag } : {}),
            ...(body?.onLimitAction ? { onLimitAction: body.onLimitAction } : {}),
            ...(body?.driftRadius !== undefined ? { driftRadius: body.driftRadius } : {}),
            ...(body?.maxReturns !== undefined ? { maxReturns: body.maxReturns } : {}),
            ...(slot === 'backup' ? { backup: { enabled: true, ...dest } } : { primary: dest }),
            ...(body.dispatchAfter ? { runState: 'running' } : {})
          };
          const clean = sanitizeCharSpotProfile(ck, patch, prev, now);
          if (clean) {
            monitorCharSpotsState.spots[ck] = clean;
            const trk = getCharSpotTrack(ck);
            if (slot === 'primary' || trk.activeSlot === slot || body.dispatchAfter) {
              resetSpotTrip(trk, now);
              trk.activeSlot = slot;
            }
            updatedProfiles.push(clean);
            affected++;
          }
        }
      } else if (['enable', 'disable', 'start-auto-hunt', 'pause-auto-hunt', 'stop-auto-hunt'].includes(op)) {
        const state = (op === 'enable' || op === 'start-auto-hunt') ? 'running'
          : op === 'stop-auto-hunt' ? 'stopped' : 'paused';
        const control = { running: '啟動練功', paused: '暫停練功，保留目前練功點', stopped: '停止練功，清除本輪進度' };
        for (const c of pool) {
          const ck = String(c.charKey || c.tabId || '').trim();
          const original = resolveCharSpotProfile(ck);
          if (!original?.primary) continue;
          const trk = getCharSpotTrack(ck);
          const { prof, resume } = setSpotRunState(ck, original, trk, state, now);
          if (!prof.enabled) stopping.push(c);
          if (op === 'start-auto-hunt') trk.stage = 'boot-wait';
          spotEvent('info', op, resume ? '繼續練功' : control[state], c, trk, getActiveCharSpotDest(prof, trk));
          updatedProfiles.push(prof);
          affected++;
        }
        body.dispatchAfter = state === 'running' && (op === 'start-auto-hunt' ? body.dispatchAfter !== false : !!body.dispatchAfter);
      } else if (op === 'reset-state') {
        const keysToReset = pool.map(c => String(c.charKey || c.tabId || '').trim());
        for (const ck of keysToReset) {
          const trk = monitorCharSpotTrack.get(ck);
          if (!trk) continue;
          resetSpotTrip(trk, now);
          trk.activeSlot = 'primary';
          affected++;
        }
      } else if (op === 'swap-backup' || op === 'switch-slot') {
        const targetSlot = ['primary', 'backup'].includes(String(body?.slot || '')) ? String(body.slot) : '';
        for (const c of pool) {
          const ck = String(c.charKey || c.tabId || '').trim();
          const prof = monitorCharSpotsState.spots[ck];
          if (!prof || !prof.primary) continue;
          if (op === 'swap-backup' && prof.backup && (prof.backup.mapId != null || prof.backup.teleportId > 0)) {
            const oldP = prof.primary;
            const { enabled: bkEn, ...bkRest } = prof.backup;
            prof.primary = sanitizeCharSpotDest(bkRest);
            prof.backup = { enabled: bkEn !== false, ...oldP };
            prof.updatedAt = now;
            updatedProfiles.push(prof);
            affected++;
          } else if (op === 'switch-slot') {
            const trk = getCharSpotTrack(ck);
            const nextSlot = targetSlot || (trk.activeSlot === 'backup' ? 'primary' : 'backup');
            if (nextSlot === 'backup' && !(prof.backup && prof.backup.enabled)) continue;
            resetSpotTrip(trk, now);
            trk.activeSlot = nextSlot;
            affected++;
          }
        }
      } else if (op === 'set-auto-mode') {
        const am = ['game', 'edison', 'path', 'none'].includes(String(body?.autoMode || '')) ? String(body.autoMode) : '';
        if (!am) return sendJson(res, 400, { ok: false, error: 'INVALID_AUTO_MODE' });
        for (const c of pool) {
          const ck = String(c.charKey || c.tabId || '').trim();
          const prof = monitorCharSpotsState.spots[ck];
          if (!prof || !prof.primary) continue;
          prof.primary.autoMode = am;
          prof.updatedAt = now;
          updatedProfiles.push(prof);
          affected++;
        }
      } else if (op === 'copy-from') {
        const rawSrc = String(body?.sourceCharKey || body?.source || '').trim();
        const srcChar = allChars.find(c => c && (String(c.charKey || '') === rawSrc || String(c.tabId || '') === rawSrc));
        const srcKey = (srcChar && srcChar.charKey) ? String(srcChar.charKey) : rawSrc;
        const srcProf = srcKey ? monitorCharSpotsState.spots[srcKey] : null;
        if (!srcProf) return sendJson(res, 400, { ok: false, error: 'MISSING_SOURCE_PROFILE' });
        const copyPrimary = body?.copyPrimary !== false;
        const copyBackup = body?.copyBackup !== false;
        const copyGuard = body?.copyGuard !== false;
        const copySchedule = body?.copySchedule !== false;
        const copyGroupTag = body?.copyGroupTag !== false;
        const copyFavorites = body?.copyFavorites === true;
        const spreadRad = Math.max(0, Math.min(8, Math.round(Number(body?.autoSpreadRadius) || 0)));
        const seed = now % 997;
        const targetPool = pool.filter(c => {
          const ck = String(c.charKey || c.tabId || '').trim();
          return ck && ck !== srcKey;
        });
        for (let idx = 0; idx < targetPool.length; idx++) {
          const c = targetPool[idx];
          const ck = String(c.charKey || c.tabId || '').trim();
          const prev = monitorCharSpotsState.spots[ck] || null;
          const patch = {
            charName: stripRemoteCharTag(c.charName || prev?.charName || ''),
            server: c.server || prev?.server || srcProf.server || 's2',
            ...(body?.dispatchAfter ? { runState: 'running' } : {})
          };
          if (copyPrimary && srcProf.primary) {
            const pDest = { ...srcProf.primary };
            if (spreadRad > 0 && targetPool.length >= 1 && pDest.x != null && pDest.y != null) {
              const off = computeAntiStackOffset(idx + 1, targetPool.length + 1, Math.min(4, spreadRad), seed);
              pDest.x = Math.max(1, pDest.x + off.dx);
              pDest.y = Math.max(1, pDest.y + off.dy);
            }
            patch.primary = pDest;
          }
          if (copyBackup) {
            if (srcProf.backup) {
              const bDest = { ...srcProf.backup };
              if (spreadRad > 0 && targetPool.length >= 1 && bDest.x != null && bDest.y != null) {
                const off = computeAntiStackOffset(idx + 1, targetPool.length + 1, Math.min(4, spreadRad), seed);
                bDest.x = Math.max(1, bDest.x + off.dx);
                bDest.y = Math.max(1, bDest.y + off.dy);
              }
              patch.backup = bDest;
            } else {
              patch.backup = null;
            }
          }
          if (copyGuard) {
            patch.onLimitAction = srcProf.onLimitAction;
            patch.driftRadius = srcProf.driftRadius;
            patch.maxReturns = srcProf.maxReturns;
            patch.retryDelaySec = srcProf.retryDelaySec;
            patch.autoEnsureAutoOn = srcProf.autoEnsureAutoOn;
            patch.minHpToReturnPct = srcProf.minHpToReturnPct;
            patch.minGoldToDepart = srcProf.minGoldToDepart;
            patch.priority = srcProf.priority;
          }
          if (copySchedule) {
            patch.scheduleEnabled = srcProf.scheduleEnabled;
            patch.activeHours = srcProf.activeHours;
          }
          if (copyGroupTag) {
            patch.groupTag = srcProf.groupTag;
            patch.note = srcProf.note;
          }
          if (copyFavorites && Array.isArray(srcProf.favorites)) {
            patch.favorites = srcProf.favorites.map(f => ({ ...f }));
          }
          const clean = sanitizeCharSpotProfile(ck, patch, prev, now);
          if (clean) {
            monitorCharSpotsState.spots[ck] = clean;
            const trk = getCharSpotTrack(ck);
            if (copyPrimary || body?.dispatchAfter) {
              resetSpotTrip(trk, now);
              trk.activeSlot = 'primary';
            }
            updatedProfiles.push(clean);
            affected++;
          }
        }
      } else if (op === 'update-fields') {
        const f = (body?.fields && typeof body.fields === 'object') ? body.fields : body;
        const metaKeys = ['groupTag', 'priority', 'note', 'onLimitAction', 'driftRadius', 'maxReturns', 'retryDelaySec', 'autoEnsureAutoOn', 'minHpToReturnPct', 'minGoldToDepart', 'scheduleEnabled', 'activeHours'];
        const destKeys = ['autoMode', 'patrolRadius', 'arriveRadius', 'tightPack', 'nativeAutoPreset'];
        const hasAny = metaKeys.some(k => f[k] !== undefined) || destKeys.some(k => f[k] !== undefined);
        if (!hasAny) return sendJson(res, 400, { ok: false, error: 'NO_FIELDS_PROVIDED' });
        for (const c of pool) {
          const ck = String(c.charKey || c.tabId || '').trim();
          if (!ck) continue;
          const prev = monitorCharSpotsState.spots[ck] || null;
          const hasMeta = metaKeys.some(k => f[k] !== undefined);
          if (!prev && !hasMeta) continue;
          const patch = {
            charName: stripRemoteCharTag(c.charName || prev?.charName || ''),
            server: c.server || prev?.server || 's2'
          };
          for (const k of metaKeys) {
            if (f[k] !== undefined) patch[k] = f[k];
          }
          if (prev?.primary && destKeys.some(k => f[k] !== undefined)) {
            const nextPrimary = { ...prev.primary };
            for (const k of destKeys) {
              if (f[k] !== undefined) nextPrimary[k] = f[k];
            }
            patch.primary = nextPrimary;
          }
          const clean = sanitizeCharSpotProfile(ck, patch, prev, now);
          if (clean) {
            monitorCharSpotsState.spots[ck] = clean;
            updatedProfiles.push(clean);
            affected++;
          }
        }
      } else if (op === 'clear') {
        for (const c of pool) {
          const ck = String(c.charKey || c.tabId || '').trim();
          if (monitorCharSpotsState.spots[ck]) {
            removedKeys.push(ck);
            delete monitorCharSpotsState.spots[ck];
            monitorCharSpotTrack.delete(ck);
            affected++;
          }
        }
      } else {
        return sendJson(res, 400, { ok: false, error: 'INVALID_BATCH_OP' });
      }

      if (affected && (op === 'start-auto-hunt' || ((op === 'assign-spot' || op === 'copy-from') && body.dispatchAfter))) {
        armSpotTargets(updatedProfiles.map(p => p.charKey), now);
      }
      const saved = saveMonitorCharSpots();
      const stopResult = stopping.length ? await stopSpotTasks(stopping) : null;
      if (!saved) return sendJson(res, 500, { ok: false, error: 'SPOT_SAVE_FAILED', stopResult });
      if (affected && !op.endsWith('-auto-hunt')) eventLog.add('info', 'settings', op, '已更新角色練功設定', null, { eventCount: affected });
      if (!body?._fromHub) forwardSpotChanges(updatedProfiles, removedKeys);
      let dispatchResult = null;
      if (body?.dispatchAfter === true && !body?._fromHub && affected > 0) {
        dispatchResult = await dispatchCharSpotsBatch({
          targets: pool.map(c => String(c.charKey || c.tabId || '')),
          scope: 'targets',
          slot: body?.slot || ''
        });
      }
      scheduleMonitorBroadcast(true);
      const charsAfter = buildMonitorSnapshot(Date.now()).characters || [];
      return sendJson(res, 200, { ok: true, op, affected, stopResult, ...(dispatchResult ? { dispatchResult } : {}), charSpots: buildCharSpotsView(charsAfter) });
    }

    if (req.method === 'POST' && urlPath === '/api/monitor/char-spots/dispatch') {
      let body = {};
      try { body = await readJsonBody(req, 65536); }
      catch (err) { return sendJson(res, err.message === 'PAYLOAD_TOO_LARGE' ? 413 : 400, { ok: false, error: err.message }); }
      const r = await dispatchCharSpotsBatch(body || {});
      const chars = buildMonitorSnapshot(Date.now()).characters || [];
      return sendJson(res, 200, { ...r, charSpots: buildCharSpotsView(chars) });
    }

    if (req.method === 'POST' && urlPath === '/api/monitor/char-spots/plans') {
      let body = {};
      try { body = await readJsonBody(req, 262144); }
      catch (err) { return sendJson(res, err.message === 'PAYLOAD_TOO_LARGE' ? 413 : 400, { ok: false, error: err.message }); }
      const now = Date.now();
      const op = String(body?.op || 'save').trim();
      if (op === 'save') {
        const name = String(body?.name || '').trim().slice(0, 48);
        if (!name) return sendJson(res, 400, { ok: false, error: 'MISSING_PLAN_NAME' });
        const plan = sanitizeCharSpotPlan({
          id: body?.id,
          name,
          note: body?.note || '',
          spots: monitorCharSpotsState.spots
        }, now);
        const idx = monitorCharSpotsState.plans.findIndex(p => p.id === plan.id || p.name === plan.name);
        if (idx >= 0) monitorCharSpotsState.plans[idx] = plan;
        else monitorCharSpotsState.plans.unshift(plan);
        if (monitorCharSpotsState.plans.length > 20) monitorCharSpotsState.plans.length = 20;
        saveMonitorCharSpots();
        if (!body?._fromHub) forwardCharSpotsToRemotes('/api/monitor/char-spots/import', { plans: monitorCharSpotsState.plans, merge: true });
        scheduleMonitorBroadcast(true);
        const chars = buildMonitorSnapshot(now).characters || [];
        return sendJson(res, 200, { ok: true, plan: { id: plan.id, name: plan.name, spotCount: plan.spotCount }, charSpots: buildCharSpotsView(chars, now) });
      }
      if (op === 'apply') {
        const id = String(body?.id || '').trim();
        const name = String(body?.name || '').trim();
        const plan = monitorCharSpotsState.plans.find(p => (id && p.id === id) || (name && p.name === name));
        if (!plan) return sendJson(res, 404, { ok: false, error: 'PLAN_NOT_FOUND' });
        const nextSpots = body?.replace === true ? {} : { ...monitorCharSpotsState.spots };
        for (const [k, v] of Object.entries(plan.spots || {})) {
          const sp = sanitizeCharSpotProfile(k, v, null, now);
          if (sp) {
            nextSpots[sp.charKey] = sp;
            const trk = getCharSpotTrack(sp.charKey);
            resetSpotTrip(trk, now);
            trk.activeSlot = 'primary';
          }
        }
        monitorCharSpotsState.spots = nextSpots;
        saveMonitorCharSpots();
        if (!body?._fromHub) forwardCharSpotsToRemotes('/api/monitor/char-spots/import', { spots: monitorCharSpotsState.spots, merge: false });
        let dispatchResult = null;
        if (body?.dispatchAfter === true && !body?._fromHub) {
          dispatchResult = await dispatchCharSpotsBatch({ scope: 'enabled' });
        }
        scheduleMonitorBroadcast(true);
        const chars = buildMonitorSnapshot(Date.now()).characters || [];
        return sendJson(res, 200, { ok: true, appliedPlan: plan.name, ...(dispatchResult ? { dispatchResult } : {}), charSpots: buildCharSpotsView(chars) });
      }
      if (op === 'delete') {
        const id = String(body?.id || '').trim();
        const before = monitorCharSpotsState.plans.length;
        monitorCharSpotsState.plans = monitorCharSpotsState.plans.filter(p => p.id !== id);
        if (monitorCharSpotsState.plans.length !== before) {
          saveMonitorCharSpots();
          if (!body?._fromHub) forwardCharSpotsToRemotes('/api/monitor/char-spots/import', { plans: monitorCharSpotsState.plans, merge: false });
          scheduleMonitorBroadcast(true);
        }
        const chars = buildMonitorSnapshot(now).characters || [];
        return sendJson(res, 200, { ok: true, charSpots: buildCharSpotsView(chars, now) });
      }
      return sendJson(res, 400, { ok: false, error: 'INVALID_PLAN_OP' });
    }

    if (req.method === 'POST' && urlPath === '/api/monitor/char-spots/import') {
      let body = {};
      try { body = await readJsonBody(req, 524288); }
      catch (err) { return sendJson(res, err.message === 'PAYLOAD_TOO_LARGE' ? 413 : 400, { ok: false, error: err.message }); }
      const now = Date.now();
      const merge = body?.merge !== false;
      if (body?.config && typeof body.config === 'object') {
        monitorCharSpotsState.config = sanitizeCharSpotConfig(body.config, monitorCharSpotsState.config);
      }
      if (body?.spots && typeof body.spots === 'object') {
        const nextSpots = merge ? { ...monitorCharSpotsState.spots } : {};
        let n = Object.keys(nextSpots).length;
        for (const [k, v] of Object.entries(body.spots)) {
          const sp = sanitizeCharSpotProfile(k, v, nextSpots[k] || null, now);
          if (sp) { nextSpots[sp.charKey] = sp; n++; }
          if (n >= 200) break;
        }
        monitorCharSpotsState.spots = nextSpots;
      }
      if (Array.isArray(body?.plans)) {
        const incoming = body.plans.map(p => sanitizeCharSpotPlan(p, now)).filter(Boolean);
        if (!merge) {
          monitorCharSpotsState.plans = incoming.slice(0, 20);
        } else {
          const byId = new Map(monitorCharSpotsState.plans.map(p => [p.id, p]));
          for (const p of incoming) byId.set(p.id, p);
          monitorCharSpotsState.plans = [...byId.values()].slice(0, 20);
        }
      }
      saveMonitorCharSpots();
      if (!body?._fromHub) forwardCharSpotsToRemotes('/api/monitor/char-spots/import', { config: monitorCharSpotsState.config, spots: monitorCharSpotsState.spots, plans: monitorCharSpotsState.plans, merge: false });
      scheduleMonitorBroadcast(true);
      const chars = buildMonitorSnapshot(now).characters || [];
      return sendJson(res, 200, { ok: true, charSpots: buildCharSpotsView(chars, now) });
    }

    if (req.method === 'GET' && urlPath === '/api/monitor/sustained-mode') {
      const now = Date.now();
      const chars = buildMonitorSnapshot(now).characters || [];
      return sendJson(res, 200, { ok: true, sustainedMode: buildSustainedModeView(chars, now) });
    }

    if (req.method === 'POST' && urlPath === '/api/monitor/sustained-mode') {
      try { req.socket?.setNoDelay?.(true); } catch (_) {}
      let body = {};
      try { body = await readJsonBody(req, 65536); }
      catch (err) { return sendJson(res, err.message === 'PAYLOAD_TOO_LARGE' ? 413 : 400, { ok: false, error: err.message }); }
      const now = Date.now();
      const act = String(body?.action || (body?.mode === 'off' ? 'stop' : 'start')).trim().toLowerCase();
      const invalid = monitorBodyScopeError(body, { legacyNull: true });
      if (invalid) return sendJson(res, 400, invalid);
      const snap = buildMonitorSnapshot(now);
      const allChars = snap.characters || [];
      const resolveEligible = (rawTargets) => {
        const online = allChars.filter(c => c && c.online && c.inWorld && !c.stale && c.controlCapable && !c.basicOnly);
        if (Array.isArray(rawTargets)) {
          const want = new Set(rawTargets.map(x => String(x || '').trim()).filter(Boolean));
          return online.filter(c => want.has(String(c.tabId || '')) || want.has(String(c.charKey || '')));
        }
        return online;
      };

      if (act === 'stop' || String(body?.mode || '') === 'off') {
        const prevMode = monitorSustainedMode.mode;
        monitorSustainedMode.mode = 'off';
        monitorSustainedMode.updatedAt = now;
        monitorSustainedTrack.clear();
        if (prevMode === 'follow-char' && monitorFollowChar.active) {
          try { await stopMonitorFollowChar({}); } catch (_) {}
        }
        saveMonitorSustainedMode();
        scheduleMonitorBroadcast(true);
        return sendJson(res, 200, {
          ok: true,
          sustainedMode: buildSustainedModeView(allChars, now),
          msg: '⏸ 已關閉模式持續'
        });
      }

      if (act === 'config') {
        if (body?.maxReturns != null) monitorSustainedMode.maxReturns = Math.max(1, Math.min(20, Math.round(Number(body.maxReturns) || 3)));
        if (body?.driftRadius != null) monitorSustainedMode.driftRadius = Math.max(8, Math.min(120, Math.round(Number(body.driftRadius) || 28)));
        if (body?.retryDelaySec != null) monitorSustainedMode.retryDelaySec = Math.max(2, Math.min(120, Math.round(Number(body.retryDelaySec) || 5)));
        if (body?.autoMode && ['game', 'edison', 'none'].includes(String(body.autoMode))) monitorSustainedMode.autoMode = String(body.autoMode);
        if (body?.skipPk !== undefined) monitorSustainedMode.skipPk = !!body.skipPk;
        monitorSustainedMode.updatedAt = now;
        saveMonitorSustainedMode();
        scheduleMonitorBroadcast(true);
        return sendJson(res, 200, {
          ok: true,
          sustainedMode: buildSustainedModeView(allChars, now),
          msg: `⚙ 已更新持續參數（上限 ${monitorSustainedMode.maxReturns} 次 · 半徑 ${monitorSustainedMode.driftRadius} 格）`
        });
      }

      if (act === 'reset') {
        const explicit = Array.isArray(body?.targets)
          ? new Set(body.targets.map(x => String(x || '').trim()).filter(Boolean))
          : null;
        let resetCnt = 0, wokeCnt = 0;
        for (const c of allChars) {
          const ck = String(c?.charKey || c?.tabId || '').trim();
          if (!ck) continue;
          if (explicit && !explicit.has(ck) && !explicit.has(String(c.tabId || ''))) continue;
          const rec = monitorSustainedTrack.get(ck);
          if (!rec) continue;
          const wasResting = rec.stage === 'resting';
          rec.returnCount = 0;
          rec.lastDriftReason = '';
          rec.restReason = '';
          rec.restedAt = 0;
          rec.lastDriftAt = 0;
          resetCnt++;
          if (wasResting && c.online && c.inWorld && !c.stale) {
            rec.stage = 'waiting-return';
            rec.returnAt = now + 400;
            wokeCnt++;
          } else if (rec.stage === 'waiting-return') {
            rec.stage = 'watching';
            rec.returnAt = 0;
          }
        }
        monitorSustainedMode.updatedAt = now;
        scheduleMonitorBroadcast(true);
        return sendJson(res, 200, {
          ok: true,
          resetCount: resetCnt,
          wokeCount: wokeCnt,
          sustainedMode: buildSustainedModeView(allChars, now),
          msg: `↺ 已重置 ${resetCnt} 隻偏離次數` + (wokeCnt > 0 ? `，喚醒 ${wokeCnt} 隻休息角色返回工作` : '')
        });
      }

      // action === 'start'
      const mode = String(body?.mode || '').trim();
      if (!['move-all', 'group-hunt', 'follow-char'].includes(mode)) {
        return sendJson(res, 200, { ok: false, error: 'INVALID_MODE', msg: '⚠ 無效的持續模式' });
      }
      const eligible = resolveEligible(body.targets);
      // An empty saved targetCharKeys means the entire roster, including later
      // arrivals. Never persist that sentinel for a now-offline selection.
      if (Array.isArray(body.targets) && !eligible.length) {
        return sendJson(res, 400, { ok: false, error: 'NO_TARGETS', msg: '指定角色目前無法操作，未改變持續模式' });
      }
      if (body?.maxReturns != null) monitorSustainedMode.maxReturns = Math.max(1, Math.min(20, Math.round(Number(body.maxReturns) || 3)));
      if (body?.driftRadius != null) monitorSustainedMode.driftRadius = Math.max(8, Math.min(120, Math.round(Number(body.driftRadius) || 28)));
      if (body?.retryDelaySec != null) monitorSustainedMode.retryDelaySec = Math.max(2, Math.min(120, Math.round(Number(body.retryDelaySec) || 5)));
      if (body?.autoMode && ['game', 'edison', 'none'].includes(String(body.autoMode))) monitorSustainedMode.autoMode = String(body.autoMode);
      if (body?.skipPk !== undefined) monitorSustainedMode.skipPk = !!body.skipPk;

      monitorSustainedMode.targetCharKeys = Array.isArray(body.targets)
        ? eligible.map(c => String(c.charKey || c.tabId)).filter(Boolean)
        : [];

      // Switching away from follow-char stops active follow-char cleanly
      if (mode !== 'follow-char' && monitorFollowChar.active) {
        try { await stopMonitorFollowChar({}); } catch (_) {}
      }

      if (mode === 'move-all') {
        let mapId = body?.mapId != null && Number.isFinite(Number(body.mapId)) ? Math.round(Number(body.mapId)) : null;
        let x = body?.x != null && Number.isFinite(Number(body.x)) && Number(body.x) > 0 ? Math.round(Number(body.x)) : null;
        let y = body?.y != null && Number.isFinite(Number(body.y)) && Number(body.y) > 0 ? Math.round(Number(body.y)) : null;
        let teleportId = Math.max(0, Math.round(Number(body?.teleportId) || 0));
        let toiFloor = Math.max(0, Math.min(100, Math.round(Number(body?.toiFloor) || 0)));
        let spotName = String(body?.spotName || '').trim().slice(0, 64);
        let autoMode = ['game', 'edison', 'none'].includes(String(body?.autoMode || '')) ? String(body.autoMode) : (monitorSustainedMode.autoMode || 'game');

        if (mapId == null && monitorMoveAll.mapId != null) {
          mapId = monitorMoveAll.mapId; x = monitorMoveAll.x; y = monitorMoveAll.y;
          teleportId = monitorMoveAll.teleportId || 0; toiFloor = monitorMoveAll.toiFloor || 0;
          spotName = spotName || monitorMoveAll.spotName || monitorMoveAll.destLabel || '';
        }
        if (mapId == null && monitorSustainedMode.moveAll?.mapId != null) {
          mapId = monitorSustainedMode.moveAll.mapId; x = monitorSustainedMode.moveAll.x; y = monitorSustainedMode.moveAll.y;
          teleportId = monitorSustainedMode.moveAll.teleportId || 0; toiFloor = monitorSustainedMode.moveAll.toiFloor || 0;
          spotName = spotName || monitorSustainedMode.moveAll.spotName || '';
        }
        if (mapId == null) {
          return sendJson(res, 200, { ok: false, error: 'NO_DESTINATION', msg: '⚠ 請先在「全體前往」選擇目的地或輸入地圖與座標，再啟動持續全體前往' });
        }
        if (!spotName) spotName = '圖' + mapId;
        if (!toiFloor && mapId >= 101 && mapId <= 200) toiFloor = mapId - 100;

        monitorSustainedMode.mode = 'move-all';
        monitorSustainedMode.moveAll = { mapId, x, y, teleportId, toiFloor, spotName, autoMode };
        monitorSustainedMode.startedAt = now;
        monitorSustainedMode.updatedAt = now;
        monitorSustainedTrack.clear();

        const needMoveTabs = [];
        for (const c of eligible) {
          const ck = String(c.charKey || c.tabId);
          const rec = getSustainedRec(ck, c);
          rec.anchor = { ...monitorSustainedMode.moveAll };
          const sameMap = c.mapId != null && Math.round(Number(c.mapId)) === mapId;
          const dist = (sameMap && x && y && c.x != null && c.y != null) ? Math.max(Math.abs(Number(c.x) - x), Math.abs(Number(c.y) - y)) : 0;
          const atSpot = sameMap && (!x || !y || dist <= Math.max(12, Math.round(monitorSustainedMode.driftRadius * 0.5)));
          rec.everAtAnchor = atSpot;
          rec.stage = atSpot ? 'watching' : 'returning';
          rec.returningSince = atSpot ? 0 : now;
          if (!atSpot) needMoveTabs.push(c.tabId);
        }
        saveMonitorSustainedMode();
        if (needMoveTabs.length > 0) {
          try {
            await executeMonitorMoveAll({
              kind: teleportId > 0 ? 'teleport' : 'manual',
              mapId, x, y, teleportId, toiFloor, spotName, autoMode,
              tightPack: true,
              skipPk: monitorSustainedMode.skipPk,
              targets: needMoveTabs
            }, false);
          } catch (_) {}
        }
        scheduleMonitorBroadcast(true);
        const view = buildSustainedModeView(buildMonitorSnapshot(Date.now()).characters || allChars, Date.now());
        return sendJson(res, 200, {
          ok: true,
          sustainedMode: view,
          msg: `🔄 已啟動持續【全體前往】→ ${formatSustainedAnchorLabel(monitorSustainedMode.moveAll)}（共 ${eligible.length} 隻 · 偏離回點上限 ${monitorSustainedMode.maxReturns} 次）`
        });
      }

      if (mode === 'group-hunt') {
        monitorSustainedMode.mode = 'group-hunt';
        monitorSustainedMode.startedAt = now;
        monitorSustainedMode.updatedAt = now;
        monitorSustainedTrack.clear();

        const gameAutoTabs = [];
        const edisonAutoTabs = [];
        let anchoredCnt = 0;
        for (const c of eligible) {
          if (c.mapId == null) continue;
          const ck = String(c.charKey || c.tabId);
          const rec = getSustainedRec(ck, c);
          const curMap = Math.round(Number(c.mapId));
          const curX = c.x != null ? Math.round(Number(c.x)) : null;
          const curY = c.y != null ? Math.round(Number(c.y)) : null;
          const charAuto = monitorSustainedMode.autoMode === 'edison'
            ? 'edison'
            : (monitorSustainedMode.autoMode === 'none' ? (c.edisonAutoOn ? 'edison' : 'game') : 'game');
          rec.anchor = {
            mapId: curMap, x: curX, y: curY, teleportId: 0,
            toiFloor: (curMap >= 101 && curMap <= 200) ? (curMap - 100) : 0,
            spotName: c.mapName || ('地圖 ' + curMap),
            autoMode: charAuto
          };
          rec.everAtAnchor = true;
          rec.stage = 'watching';
          rec.returnCount = 0;
          anchoredCnt++;
          if (c.zoneKind !== 'safe' && !c.dead && !c.pkEnabled) {
            if (charAuto === 'edison' && !c.edisonAutoOn) edisonAutoTabs.push(c.tabId);
            else if (charAuto === 'game' && !c.gameAutoOn) gameAutoTabs.push(c.tabId);
          }
        }
        saveMonitorSustainedMode();
        if (gameAutoTabs.length > 0) {
          dispatchMonitorControl({ action: 'game-auto', targets: gameAutoTabs, payload: { on: true }, skipPk: monitorSustainedMode.skipPk, staggerMs: 520 }).catch(() => {});
        }
        if (edisonAutoTabs.length > 0) {
          dispatchMonitorControl({ action: 'edison-auto', targets: edisonAutoTabs, payload: { on: true }, skipPk: monitorSustainedMode.skipPk, staggerMs: 520 }).catch(() => {});
        }
        scheduleMonitorBroadcast(true);
        const view = buildSustainedModeView(allChars, now);
        return sendJson(res, 200, {
          ok: true,
          sustainedMode: view,
          msg: `🔄 已啟動持續【群體掛機(原地)】（已鎖定 ${anchoredCnt} 隻角色原地座標 · 偏離回點上限 ${monitorSustainedMode.maxReturns} 次）`
        });
      }

      if (mode === 'follow-char') {
        let tTabId = String(body?.targetTabId || '').trim();
        let tCharKey = String(body?.targetCharKey || '').trim();
        let target = allChars.find(c => c && c.online && c.inWorld && !c.stale && ((tTabId && c.tabId === tTabId) || (tCharKey && c.charKey === tCharKey))) || null;
        if (!target && monitorFollowChar.targetTabId) {
          target = allChars.find(c => c && c.online && c.inWorld && !c.stale && (c.tabId === monitorFollowChar.targetTabId || (monitorFollowChar.targetCharKey && c.charKey === monitorFollowChar.targetCharKey))) || null;
        }
        if (!target && monitorSustainedMode.follow.targetCharKey) {
          target = allChars.find(c => c && c.online && c.inWorld && !c.stale && c.charKey === monitorSustainedMode.follow.targetCharKey) || null;
        }
        if (!target) {
          target = allChars.find(c => c && c.online && c.inWorld && !c.stale && c.squadRole === 'leader')
            || allChars.find(c => c && c.online && c.inWorld && !c.stale)
            || null;
        }
        if (!target) {
          return sendJson(res, 200, { ok: false, error: 'NO_FOLLOW_TARGET', msg: '⚠ 找不到可跟隨的在線目標角色，請先在「全體跟隨」選擇跟隨目標' });
        }
        const fMode = ['strict', 'assist', 'edison'].includes(String(body?.followMode || body?.fcMode || '')) ? String(body.followMode || body.fcMode) : (monitorSustainedMode.follow.followMode || 'assist');
        const fDist = body?.followDist != null ? Math.max(1, Math.min(12, Math.round(Number(body.followDist) || 2))) : (monitorSustainedMode.follow.followDist || 2);
        const fCross = body?.crossMap !== undefined ? !!body.crossMap : (monitorSustainedMode.follow.crossMap !== false);

        monitorSustainedMode.mode = 'follow-char';
        monitorSustainedMode.follow = {
          targetTabId: target.tabId,
          targetCharKey: target.charKey || '',
          targetCharName: stripRemoteCharTag(target.charName || target.tabId),
          followMode: fMode,
          followDist: fDist,
          crossMap: fCross
        };
        monitorSustainedMode.startedAt = now;
        monitorSustainedMode.updatedAt = now;
        monitorSustainedTrack.clear();

        const followers = eligible.filter(c => c.tabId !== target.tabId && (!target.charKey || c.charKey !== target.charKey));
        const tMap = target.mapId != null ? Math.round(Number(target.mapId)) : null;
        const tX = target.x != null ? Math.round(Number(target.x)) : null;
        const tY = target.y != null ? Math.round(Number(target.y)) : null;
        for (const c of followers) {
          const ck = String(c.charKey || c.tabId);
          const rec = getSustainedRec(ck, c);
          const sameMap = tMap != null && c.mapId != null && Math.round(Number(c.mapId)) === tMap;
          const dist = (sameMap && tX && tY && c.x != null && c.y != null) ? Math.max(Math.abs(Number(c.x) - tX), Math.abs(Number(c.y) - tY)) : 999;
          rec.everAtAnchor = sameMap && dist <= Math.max(20, monitorSustainedMode.driftRadius);
          rec.stage = 'watching';
          rec.returnCount = 0;
        }
        saveMonitorSustainedMode();
        const fRes = await startMonitorFollowChar({
          targetTabId: target.tabId,
          targetCharKey: target.charKey || '',
          mode: fMode,
          followDist: fDist,
          crossMap: fCross,
          skipPk: monitorSustainedMode.skipPk,
          targets: Array.isArray(body.targets) ? body.targets : undefined
        });
        scheduleMonitorBroadcast(true);
        const view = buildSustainedModeView(buildMonitorSnapshot(Date.now()).characters || allChars, Date.now());
        return sendJson(res, 200, {
          ok: fRes?.ok !== false,
          sustainedMode: view,
          followChar: fRes?.followChar,
          msg: fRes?.ok === false
            ? (fRes.msg || '⚠ 啟動持續全體跟隨失敗')
            : `🔄 已啟動持續【全體跟隨】→「${monitorSustainedMode.follow.targetCharName}」（${followers.length} 隻 · 偏離回點上限 ${monitorSustainedMode.maxReturns} 次）`
        });
      }
    }


    if (req.method === 'GET' && urlPath === '/api/monitor/ai/status') {
      return sendJson(res, 200, { ok: true, ...buildAiStateView() });
    }

    if (req.method === 'POST' && urlPath === '/api/monitor/ai/autopilot') {
      let body;
      try { body = await readJsonBody(req, 65536); }
      catch (err) { return sendJson(res, err.message === 'PAYLOAD_TOO_LARGE' ? 413 : 400, { ok: false, error: err.message }); }
      const action = String(body?.action || 'save').trim().toLowerCase();
      if (action === 'toggle') {
        aiAutopilot.enabled = body?.enabled !== undefined ? !!body.enabled : !aiAutopilot.enabled;
        aiAutopilot.updatedAt = Date.now();
        saveMonitorAiAutopilot();
        scheduleMonitorBroadcast(true);
        return sendJson(res, 200, {
          ok: true,
          ...buildAiStateView(),
          msg: aiAutopilot.enabled
            ? (`🤖 已啟動 AI 全自動托管大腦（${aiAutopilot.dryRun ? '模擬觀察模式' : '即時自癒派發模式'} · 冷卻 ${aiAutopilot.cooldownMin} 分）`)
            : '⏸ 已暫停 AI 全自動托管大腦'
        });
      }
      if (action === 'toggle-rule') {
        const rk = String(body?.ruleKey || body?.rule || '').trim();
        if (!Object.prototype.hasOwnProperty.call(DEFAULT_AI_AUTOPILOT_RULES, rk)) {
          return sendJson(res, 400, { ok: false, error: 'UNKNOWN_RULE', msg: '未知的自動托管規則' });
        }
        aiAutopilot.rules[rk] = body?.enabled !== undefined ? !!body.enabled : !aiAutopilot.rules[rk];
        aiAutopilot.updatedAt = Date.now();
        saveMonitorAiAutopilot();
        scheduleMonitorBroadcast(true);
        return sendJson(res, 200, { ok: true, ...buildAiStateView(), msg: `🤖 托管規則 [${rk}] 已${aiAutopilot.rules[rk] ? '啟用' : '停用'}` });
      }
      if (action === 'clear-log') {
        aiAutopilot.recentActions = [];
        aiAutopilot.updatedAt = Date.now();
        saveMonitorAiAutopilot();
        scheduleMonitorBroadcast(true);
        return sendJson(res, 200, { ok: true, ...buildAiStateView(), msg: '🧹 已清除 AI 全自動托管決策日誌' });
      }
      if (action === 'scan-now') {
        const dryOv = body?.dryRun !== undefined ? !!body.dryRun : null;
        const r = await evaluateAiAutopilot({ manual: true, dryRunOverride: dryOv });
        const cnt = Array.isArray(r?.triggered) ? r.triggered.length : 0;
        const msg = cnt > 0
          ? (`🤖 巡檢完成：${r.dryRun ? '[模擬] ' : ''}觸發 ${cnt} 項自動處置（` + r.triggered.map(t => `${t.icon}${t.title}`).join('、') + '）')
          : '✅ 艦隊即時巡檢完畢：所有已啟用托管規則皆無需介入';
        return sendJson(res, 200, { ok: true, scanResult: r, ...buildAiStateView(), msg });
      }
      // save full config patch
      aiAutopilot = normalizeAiAutopilot({
        ...aiAutopilot,
        ...(body && typeof body === 'object' ? body : {}),
        rules: { ...(aiAutopilot.rules || {}), ...(body?.rules && typeof body.rules === 'object' ? body.rules : {}) },
        recentActions: aiAutopilot.recentActions,
        stats: aiAutopilot.stats,
        updatedAt: Date.now()
      });
      saveMonitorAiAutopilot();
      scheduleMonitorBroadcast(true);
      return sendJson(res, 200, { ok: true, ...buildAiStateView(), msg: '💾 已儲存 AI 全自動托管大腦設定' });
    }

    if (req.method === 'POST' && urlPath === '/api/monitor/ai/memory') {
      let body;
      try { body = await readJsonBody(req, 32768); }
      catch (err) { return sendJson(res, err.message === 'PAYLOAD_TOO_LARGE' ? 413 : 400, { ok: false, error: err.message }); }
      const action = String(body?.action || 'add').trim().toLowerCase();
      if (action === 'add') {
        const item = normalizeMemoryRule({ text: body?.text, enabled: true, createdAt: Date.now() });
        if (!item) return sendJson(res, 400, { ok: false, error: 'EMPTY_RULE', msg: '請輸入要讓 AI 長期記住的戰術規則' });
        aiMemoryRules.unshift(item);
        if (aiMemoryRules.length > 20) aiMemoryRules.length = 20;
        saveMonitorAiMemory();
        scheduleMonitorBroadcast(true);
        return sendJson(res, 200, { ok: true, item, ...buildAiStateView(), msg: '🧠 AI 已記住長期戰術規則：「' + item.text.slice(0, 36) + '」' });
      }
      if (action === 'toggle') {
        const id = String(body?.id || '').trim();
        const hit = aiMemoryRules.find(m => m && m.id === id);
        if (!hit) return sendJson(res, 404, { ok: false, error: 'NOT_FOUND', msg: '找不到此記憶規則' });
        hit.enabled = body?.enabled !== undefined ? !!body.enabled : !hit.enabled;
        saveMonitorAiMemory();
        scheduleMonitorBroadcast(true);
        return sendJson(res, 200, { ok: true, ...buildAiStateView(), msg: hit.enabled ? '✅ 已啟用記憶規則' : '⏸ 已暫停記憶規則' });
      }
      if (action === 'delete') {
        const id = String(body?.id || '').trim();
        aiMemoryRules = aiMemoryRules.filter(m => m && m.id !== id);
        saveMonitorAiMemory();
        scheduleMonitorBroadcast(true);
        return sendJson(res, 200, { ok: true, ...buildAiStateView(), msg: '🗑 已刪除記憶規則' });
      }
      return sendJson(res, 400, { ok: false, error: 'INVALID_ACTION' });
    }

    if (req.method === 'POST' && urlPath === '/api/monitor/ai/analyze') {
      let body = {};
      try { body = await readJsonBody(req, 32768); } catch (_) { body = {}; }
      const query = String(body?.query || '').trim().slice(0, 300);
      const useLlm = body?.useLlm === true;
      const snap = buildMonitorSnapshot(Date.now());
      const adv = buildAiFleetAdvisor(snap);
      const analysis = aiEngine.analyzeFleetQuery(query, snap, { advisor: adv });
      if (useLlm) {
        if (aiBusy) return sendJson(res, 429, { ok: false, error: 'AI_BUSY', msg: 'AI 正在思考上一個指令，請稍候再請求大模型戰略分析' });
        aiBusy = true;
        const aiCtrl = new AbortController();
        activeAiAbortCtrl = aiCtrl;
        scheduleMonitorBroadcast(true);
        try {
          const prov = body?.provider === 'claude' ? 'claude' : (body?.provider === 'codex' ? 'codex' : monitorAiConfig.provider);
          const llmAdvice = await aiEngine.generateLlmFleetAdvice({
            query,
            analysis,
            snapshot: snap,
            cfg: monitorAiConfig,
            provider: prov,
            memoryRules: aiMemoryRules,
            signal: aiCtrl.signal
          });
          analysis.llmAdvice = llmAdvice;
          return sendJson(res, 200, {
            ok: true,
            mode: 'analysis',
            analysis,
            ...buildAiStateView(),
            msg: `🧠 [${llmAdvice.llm.via} · ${(llmAdvice.llm.latencyMs / 1000).toFixed(1)}s] 大模型戰略顧問診斷完成`
          });
        } catch (err) {
          return sendJson(res, 200, {
            ok: true,
            mode: 'analysis',
            analysis,
            llmError: String(err?.message || err),
            ...buildAiStateView(),
            msg: '⚠ 大模型暫時無法回應，已先提供 0ms 艦隊即時診斷：' + String(err?.message || err).slice(0, 80)
          });
        } finally {
          if (activeAiAbortCtrl === aiCtrl) activeAiAbortCtrl = null;
          aiBusy = false;
          scheduleMonitorBroadcast(true);
        }
      }
      return sendJson(res, 200, {
        ok: true,
        mode: 'analysis',
        analysis,
        ...buildAiStateView(),
        msg: '📊 ' + analysis.headline
      });
    }

    if (req.method === 'POST' && urlPath === '/api/monitor/ai/playbooks') {
      let body;
      try { body = await readJsonBody(req, 131072); }
      catch (err) { return sendJson(res, err.message === 'PAYLOAD_TOO_LARGE' ? 413 : 400, { ok: false, error: err.message }); }
      const action = String(body?.action || 'save').trim().toLowerCase();
      if (action === 'save') {
        let plan = body?.plan || null;
        let instruction = String(body?.instruction || '').trim();
        if (!plan && body?.runId) {
          const srcRun = aiRuns.find(r => r && r.runId === String(body.runId));
          if (!srcRun || !srcRun.plan) return sendJson(res, 404, { ok: false, error: 'RUN_NOT_FOUND', msg: '找不到要收藏的 AI 計畫' });
          plan = srcRun.plan;
          if (!instruction) instruction = srcRun.instruction || srcRun.plan.summary || '';
        }
        if (!plan || !Array.isArray(plan.steps) || !plan.steps.length) {
          return sendJson(res, 400, { ok: false, error: 'INVALID_PLAN', msg: '無效的劇本計畫步驟' });
        }
        const name = String(body?.name || plan.summary || instruction || '自訂 AI 劇本').trim().slice(0, 48);
        const item = normalizePlaybookItem({
          id: body?.id || ('pb_' + Date.now() + '_' + Math.random().toString(36).slice(2, 6)),
          name,
          instruction,
          builtin: false,
          plan,
          createdAt: Date.now()
        });
        const existIdx = aiPlaybooks.findIndex(p => p && (p.id === item.id || p.name === item.name));
        if (existIdx >= 0) aiPlaybooks[existIdx] = { ...aiPlaybooks[existIdx], ...item, id: aiPlaybooks[existIdx].id, builtin: false };
        else aiPlaybooks.unshift(item);
        if (aiPlaybooks.length > 40) aiPlaybooks.length = 40;
        saveMonitorAiPlaybooks();
        scheduleMonitorBroadcast(true);
        return sendJson(res, 200, { ok: true, playbook: item, ...buildAiStateView(), msg: '⭐ 已收藏 AI 劇本：「' + item.name + '」' });
      }
      if (action === 'delete') {
        const id = String(body?.id || body?.playbookId || '').trim();
        const before = aiPlaybooks.length;
        aiPlaybooks = aiPlaybooks.filter(p => p && p.id !== id);
        if (aiPlaybooks.length === before) return sendJson(res, 404, { ok: false, error: 'PLAYBOOK_NOT_FOUND', msg: '找不到此劇本' });
        // Also disable schedules bound to deleted playbook
        for (const s of aiSchedules) if (s && s.playbookId === id) s.enabled = false;
        saveMonitorAiPlaybooks();
        saveMonitorAiSchedules();
        scheduleMonitorBroadcast(true);
        return sendJson(res, 200, { ok: true, ...buildAiStateView(), msg: '🗑 已刪除劇本' });
      }
      if (action === 'run') {
        const invalid = monitorScopeError(body?.targets ?? body?.tabIds ?? undefined);
        if (invalid) return sendJson(res, 400, invalid);
        const id = String(body?.id || body?.playbookId || '').trim();
        const pb = aiPlaybooks.find(p => p && p.id === id);
        if (!pb || !pb.plan) return sendJson(res, 404, { ok: false, error: 'PLAYBOOK_NOT_FOUND', msg: '找不到此劇本' });
        const rawT = body?.targets ?? body?.tabIds ?? null;
        const r = await dispatchTrackedAiPlan({
          plan: pb.plan,
          instruction: `[📚 劇本：${pb.name}] ${pb.instruction || pb.plan.summary}`,
          targetTabs: Array.isArray(rawT) ? rawT : null,
          provider: 'playbook',
          via: 'playbook',
          model: '0ms',
          skipPk: body?.skipPk !== false,
          staggerMs: body?.staggerMs ?? monitorAiConfig.staggerMs,
          leaderCharKey: body?.leaderCharKey || monitorAutoParty.leaderCharKey || 'auto'
        });
        pb.lastRunAt = Date.now();
        pb.runCount = (Number(pb.runCount) || 0) + 1;
        saveMonitorAiPlaybooks();
        return sendJson(res, 200, {
          ok: r.ok,
          dispatch: r.dispatch,
          run: serializeAiRunForView(r.run),
          ...buildAiStateView(),
          msg: r.ok ? (`📚 劇本「${pb.name}」已派發至 ${r.dispatch.dispatchedCount} 隻角色（0ms 零耗時）`) : '⚠ 沒有可派發的目標角色'
        });
      }
      if (action === 'export') {
        const bundle = {
          version: 1,
          exportedAt: Date.now(),
          playbooks: aiPlaybooks.filter(p => p && !p.builtin).slice(0, 40),
          memory: aiMemoryRules.slice(0, 20)
        };
        return sendJson(res, 200, { ok: true, bundle, msg: `📤 已匯出 ${bundle.playbooks.length} 個自訂劇本與 ${bundle.memory.length} 條長期記憶規則` });
      }
      if (action === 'import') {
        const rawB = (body?.bundle && typeof body.bundle === 'object') ? body.bundle : body;
        const inPbs = Array.isArray(rawB?.playbooks) ? rawB.playbooks : [];
        const inMem = Array.isArray(rawB?.memory) ? rawB.memory : [];
        let pbAdded = 0, memAdded = 0;
        for (const rawP of inPbs.slice(0, 30)) {
          const item = normalizePlaybookItem({ ...rawP, builtin: false, id: rawP?.id || ('pb_imp_' + Date.now() + '_' + Math.random().toString(36).slice(2, 6)) });
          if (!item) continue;
          if (!aiPlaybooks.some(x => x && (x.id === item.id || x.name === item.name))) {
            aiPlaybooks.unshift(item);
            pbAdded++;
          }
        }
        if (aiPlaybooks.length > 40) aiPlaybooks.length = 40;
        for (const rawM of inMem.slice(0, 20)) {
          const m = normalizeMemoryRule(rawM);
          if (!m) continue;
          if (!aiMemoryRules.some(x => x && x.text === m.text)) {
            aiMemoryRules.unshift(m);
            memAdded++;
          }
        }
        if (aiMemoryRules.length > 20) aiMemoryRules.length = 20;
        if (pbAdded > 0) saveMonitorAiPlaybooks();
        if (memAdded > 0) saveMonitorAiMemory();
        scheduleMonitorBroadcast(true);
        return sendJson(res, 200, { ok: true, importedPlaybooks: pbAdded, importedMemory: memAdded, ...buildAiStateView(), msg: `📥 已匯入 ${pbAdded} 個自訂劇本、${memAdded} 條戰術記憶規則` });
      }
      return sendJson(res, 400, { ok: false, error: 'INVALID_ACTION' });
    }

    if (req.method === 'POST' && urlPath === '/api/monitor/ai/schedules') {
      let body;
      try { body = await readJsonBody(req, 65536); }
      catch (err) { return sendJson(res, err.message === 'PAYLOAD_TOO_LARGE' ? 413 : 400, { ok: false, error: err.message }); }
      const action = String(body?.action || 'save').trim().toLowerCase();
      if (action === 'save') {
        const pbId = String(body?.playbookId || '').trim();
        const pb = aiPlaybooks.find(p => p && p.id === pbId);
        if (!pb) return sendJson(res, 404, { ok: false, error: 'PLAYBOOK_NOT_FOUND', msg: '請選擇有效的 AI 劇本' });
        const intervalMin = Math.max(5, Math.min(1440, Math.round(Number(body?.intervalMin) || 60)));
        const item = normalizeScheduleItem({
          id: body?.id || ('sch_' + Date.now() + '_' + Math.random().toString(36).slice(2, 6)),
          name: String(body?.name || pb.name).trim().slice(0, 56),
          playbookId: pb.id,
          intervalMin,
          enabled: body?.enabled !== false,
          skipPk: body?.skipPk !== false,
          onlyWhenIdle: body?.onlyWhenIdle !== false,
          nextRunAt: Date.now() + intervalMin * 60000
        });
        const exIdx = aiSchedules.findIndex(s => s && s.id === item.id);
        if (exIdx >= 0) aiSchedules[exIdx] = { ...aiSchedules[exIdx], ...item };
        else aiSchedules.unshift(item);
        if (aiSchedules.length > 20) aiSchedules.length = 20;
        saveMonitorAiSchedules();
        scheduleMonitorBroadcast(true);
        return sendJson(res, 200, { ok: true, schedule: item, ...buildAiStateView(), msg: `⏰ 已建立定時排程：每 ${intervalMin} 分鐘執行「${item.name}」` });
      }
      if (action === 'toggle') {
        const id = String(body?.id || '').trim();
        const sch = aiSchedules.find(s => s && s.id === id);
        if (!sch) return sendJson(res, 404, { ok: false, error: 'SCHEDULE_NOT_FOUND', msg: '找不到排程' });
        sch.enabled = body?.enabled !== undefined ? !!body.enabled : !sch.enabled;
        if (sch.enabled && (!sch.nextRunAt || sch.nextRunAt <= Date.now())) {
          sch.nextRunAt = Date.now() + Math.max(5, Number(sch.intervalMin) || 60) * 60000;
        }
        saveMonitorAiSchedules();
        scheduleMonitorBroadcast(true);
        return sendJson(res, 200, { ok: true, ...buildAiStateView(), msg: sch.enabled ? (`▶ 已啟用排程「${sch.name}」`) : (`⏸ 已暫停排程「${sch.name}」`) });
      }
      if (action === 'delete') {
        const id = String(body?.id || '').trim();
        aiSchedules = aiSchedules.filter(s => s && s.id !== id);
        saveMonitorAiSchedules();
        scheduleMonitorBroadcast(true);
        return sendJson(res, 200, { ok: true, ...buildAiStateView(), msg: '🗑 已刪除排程' });
      }
      if (action === 'run-now') {
        const id = String(body?.id || '').trim();
        const sch = aiSchedules.find(s => s && s.id === id);
        if (!sch) return sendJson(res, 404, { ok: false, error: 'SCHEDULE_NOT_FOUND', msg: '找不到排程' });
        const now = Date.now();
        sch.nextRunAt = now + Math.max(5, Number(sch.intervalMin) || 60) * 60000;
        const r = await runAiScheduledPlaybook(sch, now);
        return sendJson(res, 200, {
          ok: !!r?.ok,
          run: r?.run ? serializeAiRunForView(r.run) : null,
          ...buildAiStateView(),
          msg: r?.ok ? (`⏰ 已立即觸發排程「${sch.name}」（派發 ${r.dispatch?.dispatchedCount || 0} 隻）`) : '⚠ 排程觸發失敗或無可派發角色'
        });
      }
      return sendJson(res, 400, { ok: false, error: 'INVALID_ACTION' });
    }

    if (req.method === 'POST' && urlPath === '/api/monitor/ai/plan/update') {
      let body;
      try { body = await readJsonBody(req, 65536); }
      catch (err) { return sendJson(res, err.message === 'PAYLOAD_TOO_LARGE' ? 413 : 400, { ok: false, error: err.message }); }
      const runId = String(body?.runId || '').trim();
      const targetRun = runId ? aiRuns.find(r => r && r.runId === runId) : null;
      if (!targetRun || !targetRun.plan || !Array.isArray(targetRun.plan.steps)) {
        return sendJson(res, 404, { ok: false, error: 'RUN_NOT_FOUND', msg: '找不到可編輯的 AI 計畫' });
      }
      if (targetRun.executed) {
        return sendJson(res, 400, { ok: false, error: 'ALREADY_EXECUTED', msg: '已派發的計畫無法直接修改步驟，請先微調生成新計畫或存為劇本' });
      }
      const op = String(body?.op || '').trim().toLowerCase();
      const idx = Math.round(Number(body?.stepIdx));
      const steps = targetRun.plan.steps.slice();
      if (!Number.isInteger(idx) || idx < 0 || idx >= steps.length) {
        return sendJson(res, 400, { ok: false, error: 'INVALID_STEP_INDEX', msg: '步驟索引無效' });
      }
      if (op === 'remove') {
        if (steps.length <= 1) return sendJson(res, 400, { ok: false, error: 'LAST_STEP', msg: '計畫至少須保留 1 個步驟' });
        steps.splice(idx, 1);
      } else if (op === 'move-up') {
        if (idx > 0) { const tmp = steps[idx - 1]; steps[idx - 1] = steps[idx]; steps[idx] = tmp; }
      } else if (op === 'move-down') {
        if (idx < steps.length - 1) { const tmp = steps[idx + 1]; steps[idx + 1] = steps[idx]; steps[idx] = tmp; }
      } else if (op === 'duplicate') {
        if (steps.length >= 15) return sendJson(res, 400, { ok: false, error: 'MAX_STEPS', msg: '計畫最多 15 個步驟' });
        steps.splice(idx + 1, 0, JSON.parse(JSON.stringify(steps[idx])));
      } else if (op === 'edit-step' && body?.patch && typeof body.patch === 'object') {
        const mergedStep = { ...steps[idx], ...body.patch };
        const snapPre = buildMonitorSnapshot(Date.now());
        const cleaned = aiEngine.sanitizeAiPlan({ summary: targetRun.plan.summary || '計畫', steps: [mergedStep] }, monitorAiConfig, snapPre).steps[0];
        if (!cleaned) return sendJson(res, 400, { ok: false, error: 'INVALID_STEP_PATCH', msg: '修改後的步驟參數無效' });
        steps[idx] = cleaned;
      } else {
        return sendJson(res, 400, { ok: false, error: 'INVALID_OP', msg: '不支援的編輯動作' });
      }
      const snap = buildMonitorSnapshot(Date.now());
      targetRun.plan.steps = steps;
      targetRun.plan.stepLabels = steps.map(aiEngine.describeStep);
      targetRun.plan.warnings = [];
      const tChars = Array.isArray(targetRun.targetTabs) && targetRun.targetTabs.length
        ? (snap.characters || []).filter(c => c && targetRun.targetTabs.includes(c.tabId))
        : (snap.characters || []);
      aiEngine.auditPlanAgainstTargets(targetRun.plan, tChars, snap);
      scheduleSaveAiRuns();
      scheduleMonitorBroadcast(true);
      return sendJson(res, 200, { ok: true, run: serializeAiRunForView(targetRun), ...buildAiStateView(), msg: '✏ 已更新預覽計畫步驟' });
    }

    if (req.method === 'POST' && urlPath === '/api/monitor/ai/advisor/exec') {
      let body;
      try { body = await readJsonBody(req, 32768); }
      catch (err) { return sendJson(res, err.message === 'PAYLOAD_TOO_LARGE' ? 413 : 400, { ok: false, error: err.message }); }
      const advId = String(body?.advisorId || body?.id || '').trim();
      const snap = buildMonitorSnapshot(Date.now());
      const advList = buildAiFleetAdvisor(snap);
      const hit = advList.find(a => a && a.id === advId);
      if (!hit || !hit.plan) {
        return sendJson(res, 200, { ok: false, error: 'ADVISOR_RESOLVED', ...buildAiStateView(), msg: '✅ 此項異常已自動排除，無需處理' });
      }
      const r = await dispatchTrackedAiPlan({
        plan: hit.plan,
        instruction: `[🩺 艦隊體檢處方] ${hit.title} → ${hit.actionLabel}`,
        targetTabs: hit.tabIds,
        provider: 'advisor',
        via: 'fleet-advisor',
        model: '0ms',
        skipPk: body?.skipPk !== false,
        staggerMs: body?.staggerMs ?? monitorAiConfig.staggerMs
      });
      return sendJson(res, 200, {
        ok: r.ok,
        dispatch: r.dispatch,
        run: serializeAiRunForView(r.run),
        ...buildAiStateView(),
        msg: r.ok ? (`🩺 已為 ${r.dispatch.dispatchedCount} 隻異常角色執行「${hit.actionLabel}」`) : '⚠ 沒有可派發的異常角色'
      });
    }

    if (req.method === 'POST' && urlPath === '/api/monitor/ai/config') {
      let body;
      try { body = await readJsonBody(req, 65536); }
      catch (err) { return sendJson(res, err.message === 'PAYLOAD_TOO_LARGE' ? 413 : 400, { ok: false, error: err.message }); }
      const merged = {
        ...monitorAiConfig,
        ...(body && typeof body === 'object' ? body : {}),
        codex: mergeIncomingAiProviderPatch(monitorAiConfig.codex, body?.codex),
        claude: mergeIncomingAiProviderPatch(monitorAiConfig.claude, body?.claude),
        updatedAt: Date.now()
      };
      monitorAiConfig = aiEngine.normalizeAiConfig(merged);
      saveMonitorAiConfig();
      scheduleMonitorBroadcast(true);
      return sendJson(res, 200, { ok: true, ...buildAiStateView() });
    }

    if (req.method === 'POST' && urlPath === '/api/monitor/ai/test') {
      let body = {};
      try { body = await readJsonBody(req, 32768); } catch (_) {}
      const prov = body?.provider === 'claude' ? 'claude' : (body?.provider === 'codex' ? 'codex' : monitorAiConfig.provider);
      const testCfg = body?.config ? aiEngine.normalizeAiConfig({
        ...monitorAiConfig,
        ...body.config,
        codex: mergeIncomingAiProviderPatch(monitorAiConfig.codex, body.config.codex),
        claude: mergeIncomingAiProviderPatch(monitorAiConfig.claude, body.config.claude)
      }) : monitorAiConfig;
      try {
        const resTest = await aiEngine.testShimConnection(testCfg, prov);
        return sendJson(res, 200, resTest);
      } catch (err) {
        return sendJson(res, 200, { ok: false, provider: prov, error: String(err?.message || err) });
      }
    }

    if (req.method === 'POST' && urlPath === '/api/monitor/ai/stop') {
      let body = {};
      try { body = await readJsonBody(req, 32768); } catch (_) { body = {}; }
      const targetTabSet = Array.isArray(body?.tabIds) && body.tabIds.length
        ? new Set(body.tabIds.map(x => String(x || '').trim()).filter(Boolean))
        : null;
      if (!targetTabSet) {
        aiCancelGen++;
        if (activeAiAbortCtrl) {
          try { activeAiAbortCtrl.abort(); } catch (_) {}
          activeAiAbortCtrl = null;
        }
        clearAiFollowupTimers();
      }
      const nowStop = Date.now();
      let abortedRunChars = 0;
      for (const run of aiRuns.slice(0, 5)) {
        if (!run || !run.executed || !run.charStates) continue;
        for (const cs of Object.values(run.charStates)) {
          if (!cs || (targetTabSet && !targetTabSet.has(cs.tabId))) continue;
          if (cs.status === 'running' || cs.status === 'dispatched') {
            cs.status = 'aborted';
            cs.unfinishedReason = '⏹ 使用者手動中止任務';
            cs.detail = '⏹ 使用者手動中止任務';
            cs.finishedAt = nowStop;
            cs.at = nowStop;
            if (Array.isArray(cs.stepResults)) {
              for (const sr of cs.stepResults) {
                if (sr && (sr.status === 'pending' || sr.status === 'running')) {
                  sr.status = 'aborted';
                  sr.reason = '使用者手動中止';
                  sr.at = nowStop;
                }
              }
            }
            abortedRunChars++;
          }
        }
      }
      if (abortedRunChars > 0) scheduleSaveAiRuns();
      const liveChars = buildMonitorSnapshot(nowStop).characters || [];
      const activeIds = liveChars
        .filter(c => c && c.controlCapable && !c.basicOnly && c.online && (!targetTabSet || targetTabSet.has(c.tabId)))
        .map(c => c.tabId);
      let stoppedCount = 0;
      if (activeIds.length) {
        const sr = await dispatchMonitorControl({ action: 'ai-exec-stop', targets: activeIds, payload: {}, skipPk: false, humanStagger: false });
        if (sr?.ok) stoppedCount = Number(sr.dispatchedCount) || 0;
      }
      scheduleMonitorBroadcast(true);
      return sendJson(res, 200, { ok: true, stoppedCount, abortedRunChars, ...buildAiStateView(), msg: stoppedCount > 0 ? ('⏹ 已向 ' + stoppedCount + ' 隻角色送出停止 AI 動作') : '目前無可停止的在線角色' });
    }

    if (req.method === 'POST' && urlPath === '/api/monitor/ai/clear') {
      clearAiFollowupTimers();
      aiRuns.length = 0;
      saveMonitorAiRunsNow();
      scheduleMonitorBroadcast(true);
      return sendJson(res, 200, { ok: true, ...buildAiStateView(), msg: '🧹 已清除 AI 任務歷史紀錄' });
    }

    if (req.method === 'POST' && urlPath === '/api/monitor/ai/execute') {
      let body;
      try { body = await readJsonBody(req, 131072); }
      catch (err) { return sendJson(res, err.message === 'PAYLOAD_TOO_LARGE' ? 413 : 400, { ok: false, error: err.message }); }
      const snap = buildMonitorSnapshot(Date.now());
      const runId = String(body?.runId || '').trim();
      const existing = runId ? aiRuns.find(r => r && r.runId === runId) : null;
      let plan = existing?.plan || null;
      if (!plan && body?.plan) {
        try {
          plan = aiEngine.sanitizeAiPlan(body.plan, monitorAiConfig, snap);
          plan.stepLabels = plan.steps.map(aiEngine.describeStep);
        }
        catch (err) { return sendJson(res, 400, { ok: false, error: 'INVALID_PLAN', msg: String(err?.message || err) }); }
      }
      if (!plan) return sendJson(res, 400, { ok: false, error: 'PLAN_NOT_FOUND', msg: '找不到可執行的 AI 計畫' });
      const allChars = snap.characters || [];
      const visSet = monitorAccountFilter.enabled ? new Set((monitorAccountFilter.keys || []).map(x => String(x || '').trim()).filter(Boolean)) : null;
      const visible = visSet ? allChars.filter(c => visSet.has(String(c?.charKey || c?.tabId || '').trim())) : allChars;
      const rawT = body?.targets ?? body?.tabIds ?? existing?.targetTabs ?? 'all';
      const invalid = monitorScopeError(body?.targets ?? body?.tabIds ?? undefined);
      if (invalid) return sendJson(res, 400, invalid);
      const targetChars = Array.isArray(rawT)
        ? allChars.filter(c => c && (rawT.includes(c.tabId) || rawT.includes(c.charKey)))
        : visible;
      if (!existing && typeof aiEngine.auditPlanAgainstTargets === 'function') {
        aiEngine.auditPlanAgainstTargets(plan, targetChars, snap);
      }
      const execRunId = existing?.runId || ('ai_' + Date.now() + '_' + Math.random().toString(36).slice(2, 6));
      const dispatch = await executeAiPlanOnTargets(plan, targetChars, allChars, {
        runId: execRunId,
        skipPk: body?.skipPk !== false,
        staggerMs: body?.staggerMs ?? monitorAiConfig.staggerMs,
        leaderCharKey: body?.leaderCharKey || monitorAutoParty.leaderCharKey || 'auto'
      });
      const { charStates, compiledByTab, ...dispatchView } = dispatch;
      let runRec = existing;
      if (runRec) {
        runRec.executed = true;
        runRec.executedAt = Date.now();
        runRec.dispatch = dispatchView;
        runRec.charStates = charStates || {};
      } else {
        runRec = {
          runId: execRunId,
          at: Date.now(),
          executed: true,
          executedAt: Date.now(),
          instruction: String(body?.instruction || plan.summary || '直接執行 AI 計畫').slice(0, 600),
          provider: String(body?.provider || 'direct'),
          model: String(body?.model || 'direct'),
          via: 'direct',
          latencyMs: 0,
          targetCount: targetChars.length,
          targetTabs: Array.isArray(rawT) ? rawT : null,
          plan,
          dispatch: dispatchView,
          charStates: charStates || {},
          acks: []
        };
        aiRuns.unshift(runRec);
        if (aiRuns.length > 20) aiRuns.length = 20;
      }
      scheduleSaveAiRuns();
      scheduleMonitorBroadcast(true);
      return sendJson(res, 200, { ok: dispatch.ok, dispatch: dispatchView, run: serializeAiRunForView(runRec), ...buildAiStateView(), msg: dispatch.ok ? ('🚀 已派發 AI 計畫至 ' + dispatch.dispatchedCount + ' 隻角色') : '⚠ 沒有可派發的目標角色' });
    }

    if (req.method === 'POST' && urlPath === '/api/monitor/ai/retry') {
      let body;
      try { body = await readJsonBody(req, 65536); }
      catch (err) { return sendJson(res, err.message === 'PAYLOAD_TOO_LARGE' ? 413 : 400, { ok: false, error: err.message }); }
      const runId = String(body?.runId || '').trim();
      const targetRun = (runId ? aiRuns.find(r => r && r.runId === runId) : null) || aiRuns.find(r => r && r.executed);
      if (!targetRun || !targetRun.plan) {
        return sendJson(res, 404, { ok: false, error: 'RUN_NOT_FOUND', msg: '找不到可重試的 AI 執行紀錄' });
      }
      const snap = buildMonitorSnapshot(Date.now());
      const allChars = snap.characters || [];
      const explicitIds = Array.isArray(body?.tabIds) && body.tabIds.length ? new Set(body.tabIds.map(x => String(x || '').trim()).filter(Boolean)) : null;
      const retryIds = [];
      for (const cs of Object.values(targetRun.charStates || {})) {
        if (!cs || !cs.tabId) continue;
        if (explicitIds) {
          if (explicitIds.has(cs.tabId)) retryIds.push(cs.tabId);
        } else if (['failed', 'partial', 'aborted', 'skipped'].includes(cs.status)) {
          retryIds.push(cs.tabId);
        }
      }
      if (!retryIds.length) {
        return sendJson(res, 200, { ok: false, error: 'NOTHING_TO_RETRY', msg: '此批次沒有未完成（失敗／部分／中止／略過）的角色需要重試', run: serializeAiRunForView(targetRun), ...buildAiStateView() });
      }
      const retryChars = allChars.filter(c => c && retryIds.includes(c.tabId));
      if (!retryChars.length) {
        return sendJson(res, 200, { ok: false, error: 'RETRY_CHARS_OFFLINE', msg: '待重試的角色目前已離線', run: serializeAiRunForView(targetRun), ...buildAiStateView() });
      }
      const skipPlanIdxByTab = new Map();
      const priorDoneStepsByTab = new Map();
      const priorSpentGoldByTab = new Map();
      const wantSmartResume = body?.onlyUnfinishedSteps === true;
      if (wantSmartResume && Array.isArray(targetRun.plan?.steps)) {
        const totalPlanSteps = targetRun.plan.steps.length;
        for (const rc of retryChars) {
          const prevCs = targetRun.charStates?.[rc.tabId];
          const prevSteps = Array.isArray(prevCs?.stepResults) ? prevCs.stepResults : [];
          const doneList = prevSteps.filter(r => r && (r.status === 'done' || r.status === 'skipped'));
          if (doneList.length > 0 && doneList.length < totalPlanSteps) {
            const doneIdxSet = new Set();
            const preserved = [];
            for (const r of doneList) {
              const pIdx = Number.isInteger(Number(r.planIdx)) ? Number(r.planIdx) : Number(r.idx);
              if (Number.isInteger(pIdx) && pIdx >= 0 && pIdx < totalPlanSteps) {
                doneIdxSet.add(pIdx);
                preserved.push({ ...r, planIdx: pIdx });
              }
            }
            if (doneIdxSet.size > 0 && doneIdxSet.size < totalPlanSteps) {
              skipPlanIdxByTab.set(rc.tabId, doneIdxSet);
              priorDoneStepsByTab.set(rc.tabId, preserved);
              if (Number(prevCs?.spentGold) > 0) priorSpentGoldByTab.set(rc.tabId, Math.round(Number(prevCs.spentGold)));
            }
          }
        }
      }
      const dispatch = await executeAiPlanOnTargets(targetRun.plan, retryChars, allChars, {
        runId: targetRun.runId,
        skipPk: body?.skipPk !== false,
        staggerMs: body?.staggerMs ?? monitorAiConfig.staggerMs,
        leaderCharKey: body?.leaderCharKey || monitorAutoParty.leaderCharKey || 'auto',
        ...(skipPlanIdxByTab.size ? { skipPlanIdxByTab, priorDoneStepsByTab, priorSpentGoldByTab } : {})
      });
      const { charStates: retryStates, compiledByTab: retryCompiled, ...dispatchView } = dispatch;
      targetRun.retryCount = (Number(targetRun.retryCount) || 0) + 1;
      targetRun.lastRetryAt = Date.now();
      targetRun.charStates = { ...(targetRun.charStates || {}), ...(retryStates || {}) };
      scheduleSaveAiRuns();
      const retriedNames = Object.values(retryStates || {}).filter(x => x && x.status === 'dispatched').map(x => x.charName);
      const resumedCnt = skipPlanIdxByTab.size;
      scheduleMonitorBroadcast(true);
      return sendJson(res, 200, {
        ok: dispatch.ok,
        retriedCount: dispatch.dispatchedCount,
        resumedCount: resumedCnt,
        retriedNames,
        dispatch: dispatchView,
        run: serializeAiRunForView(targetRun),
        ...buildAiStateView(),
        msg: dispatch.dispatchedCount > 0
          ? ('🔄 已' + (resumedCnt > 0 ? '續跑重試' : '重新派發') + '至 ' + dispatch.dispatchedCount + ' 隻未完成角色：' + retriedNames.join('、'))
          : '⚠ 待重試角色目前皆無法派發（可能死亡／PK／離線）'
      });
    }

    if (req.method === 'POST' && urlPath === '/api/monitor/ai/command') {
      let body;
      try { body = await readJsonBody(req, 131072); }
      catch (err) { return sendJson(res, err.message === 'PAYLOAD_TOO_LARGE' ? 413 : 400, { ok: false, error: err.message }); }
      const instruction = String(body?.instruction || '').trim().slice(0, 2000);
      if (!instruction) return sendJson(res, 400, { ok: false, error: 'EMPTY_INSTRUCTION', msg: '請輸入要交給 AI 執行的指令' });

      // Smart Intent Router: answer fleet diagnostic/analytical questions instantly in 0ms without failing JSON plan validation!
      const refineRunIdPre = String(body?.refineRunId || '').trim();
      if (!body?.forcePlan && !body?.forceLlm && !refineRunIdPre && aiEngine.isAnalyticalQuery(instruction)) {
        const snapQ = buildMonitorSnapshot(Date.now());
        const advQ = buildAiFleetAdvisor(snapQ);
        const analysis = aiEngine.analyzeFleetQuery(instruction, snapQ, { advisor: advQ });
        return sendJson(res, 200, {
          ok: true,
          mode: 'analysis',
          analysis,
          msg: '📊 [0ms 艦隊智能問答] ' + analysis.headline,
          ...buildAiStateView()
        });
      }

      if (aiBusy) return sendJson(res, 429, { ok: false, error: 'AI_BUSY', msg: 'AI 正在思考上一個指令，請稍候完成後再送出' });

      const snap = buildMonitorSnapshot(Date.now());
      const allChars = snap.characters || [];
      const visSet = monitorAccountFilter.enabled ? new Set((monitorAccountFilter.keys || []).map(x => String(x || '').trim()).filter(Boolean)) : null;
      const visible = visSet ? allChars.filter(c => visSet.has(String(c?.charKey || c?.tabId || '').trim())) : allChars;
      const rawT = body?.targets;
      const invalid = monitorScopeError(rawT ?? undefined);
      if (invalid) return sendJson(res, 400, invalid);
      const targetChars = Array.isArray(rawT)
        ? allChars.filter(c => c && (rawT.includes(c.tabId) || rawT.includes(c.charKey)))
        : visible;
      const isLoginRecoverIntent = /(?:補登|補開|開頁登|開分頁登|離線.*(?:登入|補登|開啟)|頂號.*(?:重試|補登|登入))/.test(instruction);
      if (!targetChars.length && !isLoginRecoverIntent) {
        return sendJson(res, 200, { ok: false, error: 'NO_TARGETS', msg: '目前沒有可操作的線上角色，請確認已開啟遊戲分頁或勾選帳號（若要補登離線帳號可直接輸入「補登離線帳號」）' });
      }

      const prov = body?.provider === 'claude' ? 'claude' : (body?.provider === 'codex' ? 'codex' : monitorAiConfig.provider);
      const overrideCfg = (body?.config && typeof body.config === 'object') ? body.config : {};
      const effCfg = aiEngine.normalizeAiConfig({
        ...monitorAiConfig,
        ...overrideCfg,
        codex: { ...monitorAiConfig.codex, ...(overrideCfg.codex && typeof overrideCfg.codex === 'object' ? overrideCfg.codex : {}) },
        claude: { ...monitorAiConfig.claude, ...(overrideCfg.claude && typeof overrideCfg.claude === 'object' ? overrideCfg.claude : {}) },
        ...(body?.maxUnitPrice !== undefined ? { maxUnitPrice: body.maxUnitPrice } : {}),
        ...(body?.maxTotalSpend !== undefined ? { maxTotalSpend: body.maxTotalSpend } : {})
      });
      const executeNow = body?.executeNow !== undefined ? !!body.executeNow : effCfg.autoExecute !== false;

      const refineRunId = String(body?.refineRunId || '').trim();
      const prevRun = refineRunId ? aiRuns.find(r => r && r.runId === refineRunId) : null;
      const prevPlan = prevRun?.plan || null;

      aiBusy = true;
      const myCancelGen = aiCancelGen;
      const aiCtrl = new AbortController();
      activeAiAbortCtrl = aiCtrl;
      scheduleMonitorBroadcast(true);
      const runId = 'ai_' + Date.now() + '_' + (++aiRunSeq);
      try {
        const { plan, llm } = await aiEngine.generateAiPlan({
          instruction,
          targetChars,
          snapshot: snap,
          cfg: effCfg,
          provider: prov,
          signal: aiCtrl.signal,
          prevPlan,
          forceLlm: !!body?.forceLlm,
          extraCtx: {
            recentRuns: aiRuns.slice(0, 3).map(serializeAiRunForView).filter(Boolean),
            memoryRules: aiMemoryRules
          }
        });
        let dispatch = null;
        let charStates = {};
        let liveTargets = targetChars;
        const cancelled = (myCancelGen !== aiCancelGen || aiCtrl.signal.aborted);
        const heldForRisk = !!(executeNow && !cancelled && effCfg.confirmHighRisk !== false && body?.confirmHighRisk !== true && plan?.audit?.riskLevel === 'high');
        if (heldForRisk) {
          plan.warnings = ['🛑 高風險二次防護：系統偵測到高風險動作，已自動暫停直接派發！請核對下方步驟與警告無誤後再點擊「▶ 確認下發」', ...(Array.isArray(plan.warnings) ? plan.warnings : [])].slice(0, 12);
        }
        const willExecute = !!(executeNow && !cancelled && !heldForRisk);
        if (willExecute) {
          const freshSnap = buildMonitorSnapshot(Date.now());
          const freshAll = freshSnap.characters || [];
          const wantKeys = new Set(targetChars.map(c => String(c.charKey || c.tabId || '')).filter(Boolean));
          const wantTabs = new Set(targetChars.map(c => String(c.tabId || '')).filter(Boolean));
          const resolved = freshAll.filter(c => c && (wantTabs.has(String(c.tabId || '')) || wantKeys.has(String(c.charKey || c.tabId || ''))));
          liveTargets = resolved.length ? resolved : targetChars;
          const rawDisp = await executeAiPlanOnTargets(plan, liveTargets, freshAll.length ? freshAll : allChars, {
            runId,
            skipPk: body?.skipPk !== false,
            staggerMs: body?.staggerMs ?? effCfg.staggerMs,
            leaderCharKey: body?.leaderCharKey || monitorAutoParty.leaderCharKey || 'auto'
          });
          charStates = rawDisp.charStates || {};
          const { charStates: _cs, compiledByTab: _cb, ...dispView } = rawDisp;
          dispatch = dispView;
        }
        const runRec = {
          runId,
          at: Date.now(),
          instruction,
          provider: llm.provider,
          via: llm.via,
          model: llm.model,
          latencyMs: llm.latencyMs,
          targetCount: liveTargets.length,
          targetTabs: liveTargets.map(c => c.tabId),
          targetNames: liveTargets.map(c => stripRemoteCharTag(c.charName)),
          plan,
          executed: willExecute,
          executedAt: willExecute ? Date.now() : 0,
          heldForRisk,
          retryCount: 0,
          dispatch,
          charStates,
          acks: []
        };
        aiRuns.unshift(runRec);
        if (aiRuns.length > 20) aiRuns.length = 20;
        scheduleSaveAiRuns();
        const remErrTxt = Array.isArray(dispatch?.remoteErrors) && dispatch.remoteErrors.length
          ? (' · ⚠ ' + dispatch.remoteErrors.map(e => (e.label || e.nodeId) + '=' + e.error).join(', '))
          : '';
        const didExec = willExecute;
        const msg = cancelled
          ? ('⏹ 已中止派發：[' + llm.via + ' · ' + (llm.latencyMs / 1000).toFixed(1) + 's] 計畫已取消下發')
          : (heldForRisk
            ? ('🛑 [' + llm.via + '] 偵測到高風險動作，已安全暫停派發供您二次確認（核對後點「▶ 確認下發」）')
            : (didExec
              ? ('🤖 [' + llm.via + ' · ' + (llm.latencyMs / 1000).toFixed(1) + 's] ' + plan.summary + ' → 已派發 ' + (dispatch?.dispatchedCount || 0) + '/' + liveTargets.length + ' 隻' + remErrTxt)
              : ('🧠 [' + llm.via + ' · ' + (llm.latencyMs / 1000).toFixed(1) + 's] 已生成執行計畫（共 ' + plan.steps.length + ' 步，待確認下發）')));
        return sendJson(res, 200, { ok: !cancelled, cancelled, heldForRisk, run: serializeAiRunForView(runRec), executed: didExec, dispatch, msg, ...buildAiStateView() });
      } catch (err) {
        const isCancel = String(err?.message || '') === 'AI_CANCELLED';
        return sendJson(res, 200, { ok: false, cancelled: isCancel, error: isCancel ? 'AI_CANCELLED' : 'AI_PLAN_FAILED', msg: isCancel ? '⏹ 已中止 AI 指令思考' : ('⚠ AI 解析失敗：' + String(err?.message || err)) });
      } finally {
        if (activeAiAbortCtrl === aiCtrl) activeAiAbortCtrl = null;
        aiBusy = false;
        scheduleMonitorBroadcast(true);
      }
    }

    if (req.method === 'GET' && urlPath === '/api/monitor/auto-presets') {
      return sendJson(res, 200, { ok: true, presets: groupAutoPresets, activeConfig: groupAutoActive });
    }

    if (req.method === 'POST' && urlPath === '/api/monitor/auto-presets') {
      let body;
      try {
        body = await readJsonBody(req, 131072);
      } catch (err) {
        return sendJson(res, err.message === 'PAYLOAD_TOO_LARGE' ? 413 : 400, { ok: false, error: err.message });
      }
      const action = String(body?.action || 'save').trim();
      if (action === 'set-active') {
        if (!body?.settings || typeof body.settings !== 'object' || Array.isArray(body.settings)) {
          return sendJson(res, 400, { ok: false, error: 'INVALID_SETTINGS' });
        }
        const cleanCfg = { ...body.settings };
        delete cleanCfg.startGameAuto;
        groupAutoActive = cleanCfg;
        saveGroupAutoPresets();
        scheduleMonitorBroadcast(true);
        return sendJson(res, 200, { ok: true, presets: groupAutoPresets, activeConfig: groupAutoActive });
      }
      const name = String(body?.name || '').trim().slice(0, 40);
      if (!name) return sendJson(res, 400, { ok: false, error: 'MISSING_NAME' });
      if (action === 'delete') {
        const prevLen = groupAutoPresets.length;
        groupAutoPresets = groupAutoPresets.filter(p => p.name !== name);
        if (groupAutoPresets.length !== prevLen) {
          saveGroupAutoPresets();
          scheduleMonitorBroadcast(true);
        }
        return sendJson(res, 200, { ok: true, presets: groupAutoPresets, activeConfig: groupAutoActive });
      }
      if (action === 'rename') {
        const newName = String(body?.newName || '').trim().slice(0, 40);
        if (!newName) return sendJson(res, 400, { ok: false, error: 'MISSING_NEW_NAME' });
        const idx = groupAutoPresets.findIndex(p => p.name === name);
        if (idx < 0) return sendJson(res, 404, { ok: false, error: 'PRESET_NOT_FOUND' });
        if (newName !== name) {
          groupAutoPresets = groupAutoPresets.filter((p, i) => i === idx || p.name !== newName);
          const curIdx = groupAutoPresets.findIndex(p => p.name === name);
          if (curIdx >= 0) groupAutoPresets[curIdx] = { ...groupAutoPresets[curIdx], name: newName, updatedAt: Date.now() };
          saveGroupAutoPresets();
          scheduleMonitorBroadcast(true);
        }
        return sendJson(res, 200, { ok: true, presets: groupAutoPresets, activeConfig: groupAutoActive });
      }
      if (!body?.settings || typeof body.settings !== 'object' || Array.isArray(body.settings)) {
        return sendJson(res, 400, { ok: false, error: 'INVALID_SETTINGS' });
      }
      const cleanSettings = { ...body.settings };
      delete cleanSettings.startGameAuto;
      const entry = { name, updatedAt: Date.now(), settings: cleanSettings };
      const idx = groupAutoPresets.findIndex(p => p.name === name);
      if (idx >= 0) groupAutoPresets[idx] = entry;
      else groupAutoPresets.unshift(entry);
      if (groupAutoPresets.length > 30) groupAutoPresets = groupAutoPresets.slice(0, 30);
      saveGroupAutoPresets();
      scheduleMonitorBroadcast(true);
      return sendJson(res, 200, { ok: true, presets: groupAutoPresets, activeConfig: groupAutoActive });
    }

    if (req.method === 'POST' && urlPath === '/api/monitor/ack') {
      try { req.socket?.setNoDelay?.(true); } catch (_) {}
      let body;
      try {
        body = await readJsonBody(req, 16384);
      } catch (err) {
        return sendJson(res, err.message === 'PAYLOAD_TOO_LARGE' ? 413 : 400, { ok: false, error: err.message });
      }
      broadcastMonitorControlAck(body);
      return sendJson(res, 200, { ok: true });
    }

    if (req.method === 'POST' && urlPath === '/api/monitor/find-spotted') {
      try { req.socket?.setNoDelay?.(true); } catch (_) {}
      let body;
      try {
        body = await readJsonBody(req, 16384);
      } catch (err) {
        return sendJson(res, err.message === 'PAYLOAD_TOO_LARGE' ? 413 : 400, { ok: false, error: err.message });
      }
      const r = handleMonitorFindSpotted(body);
      return sendJson(res, r.ok ? 200 : 400, r);
    }

    if (req.method === 'GET' && urlPath === '/api/monitor/attacker-blacklist') {
      return sendJson(res, 200, { ok: true, attackerBlacklist: buildAttackerBlacklistView() });
    }

    if (req.method === 'POST' && urlPath === '/api/monitor/attacker-blacklist') {
      try { req.socket?.setNoDelay?.(true); } catch (_) {}
      let body = {};
      try { body = await readJsonBody(req, 32768); }
      catch (err) { return sendJson(res, err.message === 'PAYLOAD_TOO_LARGE' ? 413 : 400, { ok: false, error: err.message }); }
      const act = String(body?.action || (body?.type === 'attacker-hit' ? 'record' : 'add')).trim().toLowerCase();
      const now = Date.now();
      if (act === 'record') {
        const r = handleMonitorAttackerHit(body);
        return sendJson(res, 200, r);
      }
      if (act === 'add') {
        const name = String(body?.name || body?.attackerName || '').replace(/\s+/g, ' ').trim().slice(0, 48);
        if (!name) return sendJson(res, 400, { ok: false, error: 'MISSING_NAME', msg: '請輸入玩家名稱' });
        const server = normSquadSrv(body?.server || '') || 's2';
        const clan = String(body?.clan || '').replace(/\s+/g, ' ').trim().slice(0, 48);
        const note = String(body?.note || '').trim().slice(0, 120);
        const key = normAttackerKey(server, name);
        let entry = monitorAttackerBlacklist.items.find(x => x && normAttackerKey(x.server, x.name) === key) || null;
        if (entry) {
          if (clan) entry.clan = clan;
          if (note) entry.note = note;
          entry.lastAt = now;
        } else {
          entry = sanitizeAttackerEntry({
            id: 'atk_' + server + '_' + now.toString(36) + '_' + Math.random().toString(36).slice(2, 6),
            name, clan, server, hitCount: 0, note, manual: true, firstAt: now, lastAt: now
          }, now);
          if (entry) monitorAttackerBlacklist.items.unshift(entry);
        }
        monitorAttackerBlacklist.items.sort((a, b) => (b.lastAt || 0) - (a.lastAt || 0));
        if (monitorAttackerBlacklist.items.length > 300) monitorAttackerBlacklist.items.length = 300;
        monitorAttackerBlacklist.updatedAt = now;
        saveMonitorAttackerBlacklist();
        scheduleMonitorBroadcast(true);
        return sendJson(res, 200, { ok: true, entry, attackerBlacklist: buildAttackerBlacklistView(), msg: '☠ 已加入黑名單：' + name });
      }
      if (act === 'note') {
        const id = String(body?.id || '').trim();
        const note = String(body?.note ?? '').trim().slice(0, 120);
        const entry = monitorAttackerBlacklist.items.find(x => x && x.id === id);
        if (!entry) return sendJson(res, 404, { ok: false, error: 'NOT_FOUND', msg: '找不到該筆黑名單紀錄' });
        entry.note = note;
        monitorAttackerBlacklist.updatedAt = now;
        saveMonitorAttackerBlacklist();
        scheduleMonitorBroadcast(true);
        return sendJson(res, 200, { ok: true, entry, attackerBlacklist: buildAttackerBlacklistView(), msg: '✓ 已更新備註' });
      }
      if (act === 'remove' || act === 'delete') {
        const id = String(body?.id || '').trim();
        const name = String(body?.name || '').trim();
        const before = monitorAttackerBlacklist.items.length;
        monitorAttackerBlacklist.items = monitorAttackerBlacklist.items.filter(x => {
          if (!x) return false;
          if (id && x.id === id) return false;
          if (!id && name && String(x.name || '').toLowerCase() === name.toLowerCase()) return false;
          return true;
        });
        if (monitorAttackerBlacklist.items.length !== before) {
          monitorAttackerBlacklist.updatedAt = now;
          saveMonitorAttackerBlacklist();
          scheduleMonitorBroadcast(true);
        }
        return sendJson(res, 200, { ok: true, attackerBlacklist: buildAttackerBlacklistView(), msg: '🗑 已移出攻擊者黑名單' });
      }
      if (act === 'clear') {
        monitorAttackerBlacklist.items = [];
        monitorAttackerBlacklist.updatedAt = now;
        saveMonitorAttackerBlacklist();
        scheduleMonitorBroadcast(true);
        return sendJson(res, 200, { ok: true, attackerBlacklist: buildAttackerBlacklistView(), msg: '🧹 已清空攻擊者黑名單' });
      }
      if (act === 'sync-tabs') {
        const names = [...new Set(monitorAttackerBlacklist.items.map(x => String(x?.name || '').trim()).filter(Boolean))].slice(0, 100);
        const r = await dispatchMonitorControl({ action: 'sync-pk-blacklist', targets: 'all', payload: { names, replace: body?.replace === true }, skipPk: false, staggerMs: 0, humanStagger: false });
        return sendJson(res, 200, {
          ok: true,
          dispatchedCount: Number(r?.dispatchedCount) || 0,
          namesCount: names.length,
          attackerBlacklist: buildAttackerBlacklistView(),
          msg: '⚡ 已將 ' + names.length + ' 名黑名單同步至 ' + (Number(r?.dispatchedCount) || 0) + ' 個連線分頁'
        });
      }
      return sendJson(res, 400, { ok: false, error: 'UNKNOWN_ACTION' });
    }

    if (req.method === 'GET' && urlPath === '/api/monitor/treasure') {
      return sendJson(res, 200, { ok: true, treasureAlerts: buildTreasureAlertsView() });
    }

    if (req.method === 'POST' && urlPath === '/api/monitor/treasure') {
      try { req.socket?.setNoDelay?.(true); } catch (_) {}
      let body;
      try { body = await readJsonBody(req, 16384); }
      catch (err) { return sendJson(res, err.message === 'PAYLOAD_TOO_LARGE' ? 413 : 400, { ok: false, error: err.message }); }
      const r = handleMonitorTreasureDrop(body);
      return sendJson(res, r.ok ? 200 : 200, r);
    }

    if (req.method === 'POST' && urlPath === '/api/monitor/treasure/ack') {
      let body = {};
      try { body = await readJsonBody(req, 16384); } catch (_) {}
      const id = String(body?.id || '').trim();
      for (const it of monitorTreasureState.items) {
        if (!it) continue;
        if (!id || it.id === id) it.acked = true;
      }
      monitorTreasureState.updatedAt = Date.now();
      saveMonitorTreasureState();
      scheduleMonitorBroadcast(true);
      return sendJson(res, 200, { ok: true, treasureAlerts: buildTreasureAlertsView(), msg: '✓ 已確認關閉寶物警報' });
    }

    if (req.method === 'POST' && urlPath === '/api/monitor/treasure/clear') {
      monitorTreasureState.items = [];
      monitorTreasureState.updatedAt = Date.now();
      saveMonitorTreasureState();
      scheduleMonitorBroadcast(true);
      return sendJson(res, 200, { ok: true, treasureAlerts: buildTreasureAlertsView(), msg: '🧹 已清空寶物警報紀錄' });
    }

    if (req.method === 'POST' && urlPath === '/api/monitor/treasure/config') {
      let body = {};
      try { body = await readJsonBody(req, 16384); } catch (_) {}
      if (String(body?.action || '') === 'test') {
        const r = handleMonitorTreasureDrop({
          itemName: String(body?.itemName || '魔法書(流星雨)'),
          charName: String(body?.charName || '測試角色'),
          server: String(body?.server || 's3'),
          mapId: Number.isFinite(Number(body?.mapId)) ? Number(body.mapId) : 125,
          mapName: String(body?.mapName || '傲慢之塔 25樓'),
          count: 1,
          at: Date.now()
        }, null, { forceTest: true });
        return sendJson(res, 200, r);
      }
      if (Array.isArray(body?.keywords)) {
        const cleanKw = [...new Set(body.keywords.map(k => String(k || '').trim().slice(0, 32)).filter(Boolean))].slice(0, 150);
        if (cleanKw.length) {
          monitorTreasureState.keywords = cleanKw;
          monitorTreasureState.keywordsCustom = true;
          monitorTreasureState.updatedAt = Date.now();
          saveMonitorTreasureState();
          scheduleMonitorBroadcast(true);
        }
      }
      return sendJson(res, 200, { ok: true, treasureAlerts: buildTreasureAlertsView() });
    }

    if (req.method === 'POST' && urlPath === '/api/monitor/trace') {
      try { req.socket?.setNoDelay?.(true); } catch (_) {}
      let body;
      try {
        body = await readJsonBody(req, 16384);
      } catch (err) {
        return sendJson(res, err.message === 'PAYLOAD_TOO_LARGE' ? 413 : 400, { ok: false, error: err.message });
      }
      const r = ingestSquadCmdTrace(body);
      return sendJson(res, r.ok ? 200 : 400, r);
    }

    if (req.method === 'POST' && urlPath === '/api/monitor/system/action') {
      let body = {};
      try { body = await readJsonBody(req, 32768); } catch (_) {}
      const act = String(body?.action || '').trim().toLowerCase();
      const nowA = Date.now();
      if (act === 'backup-now') {
        ensureDirs(paths);
        const stamp = new Date(nowA).toISOString().replace(/[:.]/g, '-');
        const created = [];
        for (const [src, prefix] of [
          [paths.profilesFile, 'manual-profiles'],
          [paths.secretsFile, 'manual-secrets'],
          [monitorAccountsEncFile, 'manual-accounts']
        ]) {
          try {
            if (fs.existsSync(src)) {
              const dst = path.join(paths.backupDir, `${prefix}-${stamp}.json`);
              fs.copyFileSync(src, dst);
              created.push(path.basename(dst));
            }
          } catch (_) {}
        }
        buildMonitorSnapshot._bkCache = null;
        scheduleMonitorBroadcast(true);
        return sendJson(res, 200, { ok: true, action: act, created, msg: created.length ? (`💾 已建立 ${created.length} 份手動硬碟備份快照`) : '⚠ 無可備份之設定檔' });
      }
      if (act === 'force-peer-sync') {
        const wantNode = String(body?.nodeId || '').trim();
        const targets = [];
        for (const ns of remoteNodeStates.values()) {
          if (wantNode && ns.cfg.id !== wantNode) continue;
          if (ns.peerSync) {
            ns.peerSync.lastScriptPushVer = '';
            targets.push(ns);
          }
        }
        if (!targets.length) {
          return sendJson(res, 200, { ok: true, action: act, synced: 0, msg: '目前沒有設定遠端同步節點' });
        }
        await Promise.allSettled(targets.map(ns => Promise.race([
          runPeerProfileSync(ns, 'kick'),
          new Promise(r => setTimeout(r, 8000))
        ])));
        scheduleMonitorBroadcast(true);
        const okCnt = targets.filter(ns => ns.peerSync?.lastOk).length;
        return sendJson(res, 200, {
          ok: true,
          action: act,
          synced: okCnt,
          total: targets.length,
          msg: `🔄 已向 ${targets.length} 台遠端主機觸發雙向同步與腳本檢查（成功 ${okCnt}/${targets.length}）`
        });
      }
      if (act === 'prune-stale') {
        let removed = 0;
        for (const [tid, rec] of monitorTabs) {
          if (!rec || (nowA - (rec.updatedAt || 0)) > 35000) {
            monitorTabs.delete(tid);
            removed++;
          }
        }
        scheduleMonitorBroadcast(true);
        return sendJson(res, 200, { ok: true, action: act, removed, msg: removed > 0 ? (`🧹 已清理 ${removed} 個逾時離線分頁`) : '✨ 目前沒有逾時離線的幽靈分頁' });
      }
      if (act === 'clear-caches') {
        const tabBusyN = monitorTabBusyUntil.size;
        const ipBusyN = monitorIpBusyUntil.size;
        monitorTabBusyUntil.clear();
        monitorIpBusyUntil.clear();
        latestCache.checkedAt = 0;
        latestCache.entry = null;
        loaderCache.checkedAt = 0;
        loaderCache.entry = null;
        buildMonitorSnapshot._bkCache = null;
        const freshSnap = readScriptSnapshot(latestScriptFile, latestCache);
        scheduleMonitorBroadcast(true);
        return sendJson(res, 200, {
          ok: true,
          action: act,
          clearedBusy: tabBusyN + ipBusyN,
          scriptVersion: freshSnap?.version || '',
          msg: `⚡ 已刷新磁碟腳本快取（v${freshSnap?.version || '?'}）並清空 ${tabBusyN + ipBusyN} 筆排程冷卻快取`
        });
      }
      if (act === 'refresh-node-ip') {
        const ip = await refreshLocalNodePublicIp();
        scheduleMonitorBroadcast(true);
        return sendJson(res, 200, { ok: true, action: act, ip: ip || localNodeIpState.lanIp || '', msg: ip ? (`🌐 本機出口 IP 已更新：${ip}`) : '⚠ 暫無法取得外部出口 IP（保留內網 IP）' });
      }
      if (act === 'reconnect-node') {
        const wantNode = String(body?.nodeId || '').trim();
        const restartSsh = body?.restartSsh !== false;
        const onlyUnhealthy = body?.onlyUnhealthy === true;
        const targets = [];
        for (const ns of remoteNodeStates.values()) {
          if (wantNode && ns.cfg.id !== wantNode) continue;
          if (onlyUnhealthy && !wantNode) {
            const effRtt = ns.rttAvgMs > 0 ? ns.rttAvgMs : (ns.rttMs || 0);
            const healthy = remoteTransport(ns, Date.now()) === 'ws' && effRtt <= 600;
            if (healthy) continue;
          }
          if (typeof ns.forceReconnect === 'function') {
            ns.forceReconnect(restartSsh);
            targets.push(ns.cfg.label || ns.cfg.id);
          }
        }
        if (!targets.length) {
          if (onlyUnhealthy) {
            return sendJson(res, 200, { ok: true, action: act, reconnected: 0, nodes: [], msg: '✅ 所有遠端主機皆連線健康，無需重連' });
          }
          return sendJson(res, 404, { ok: false, action: act, error: 'NODE_NOT_FOUND', msg: wantNode ? ('找不到遠端節點：' + wantNode) : '目前沒有設定遠端節點' });
        }
        return sendJson(res, 200, {
          ok: true,
          action: act,
          reconnected: targets.length,
          nodes: targets,
          msg: `🔌 已觸發 ${targets.join('、')} ${restartSsh ? 'SSH 隧道＋WS ' : 'WS '}重新連線`
        });
      }
      if (act === 'ping-nodes') {
        const wantNode = String(body?.nodeId || '').trim();
        const targets = [];
        for (const ns of remoteNodeStates.values()) {
          if (wantNode && ns.cfg.id !== wantNode) continue;
          if (typeof ns.probeHealth === 'function') targets.push(ns);
        }
        if (!targets.length) {
          return sendJson(res, 200, { ok: true, action: act, results: [], msg: '目前沒有設定遠端節點' });
        }
        const results = await Promise.all(targets.map(ns => ns.probeHealth()));
        scheduleMonitorBroadcast(true);
        const summary = results.map(r => `${r.label} ${r.ok ? (r.rttMs + 'ms') : ('失敗(' + (r.error || 'err') + ')')}`).join(' · ');
        return sendJson(res, 200, { ok: true, action: act, results, msg: `📡 遠端探測完成：${summary}` });
      }
      return sendJson(res, 400, { ok: false, error: 'UNKNOWN_SYSTEM_ACTION', msg: '未知的系統維護指令：' + act });
    }

    if (req.method === 'GET' && urlPath === '/api/monitor/debug-bundle') {
      const nowD = Date.now();
      const chSummary = {};
      for (const [k, c] of squadChannels) {
        pruneSquadChannel(c, nowD);
        chSummary[k] = {
          ch: c.ch, srv: c.srv || 's2', seq: c.seq, wsClients: c.wsClients.size, waiters: c.waiters.size,
          peers: [...c.peers.entries()].map(([tid, rec]) => ({
            tabId: tid, bid: rec.msg?._bid || '', ver: rec.msg?._ver || c.tabVers.get(tid) || '',
            role: rec.msg?.role || '', name: rec.msg?.name || '', mapId: rec.msg?.mapId, followAll: !!rec.msg?.followAllActive, ageMs: nowD - rec.at
          }))
        };
      }
      return sendJson(res, 200, {
        ok: true,
        generatedAt: new Date(nowD).toISOString(),
        snapshot: buildMonitorSnapshot(nowD),
        channels: chSummary,
        recentHttp: squadRecentHttp.slice(-60)
      }, req);
    }

    if (req.method === 'GET' && urlPath === '/api/monitor/snapshot') {
      const parsedSnapUrl = new URL(req.url || '/', activeUrl);
      const slim = parsedSnapUrl.searchParams.get('slim') === '1';
      return sendJson(res, 200, buildMonitorSnapshot(Date.now(), slim ? { localOnly: true, bridge: true } : null), req);
    }

    if (req.method === 'POST' && urlPath === '/api/squad/post') {
      try { req.socket?.setNoDelay?.(true); } catch (_) {}
      let msg;
      try {
        msg = await readJsonBody(req, 65536);
      } catch (err) {
        return sendJson(res, err.message === 'PAYLOAD_TOO_LARGE' ? 413 : 400, { ok: false, error: err.message });
      }
      const r = ingestSquadMsg(msg, 'http');
      if (r.error) return sendJson(res, r.status || 400, { ok: false, error: r.error });
      return sendJson(res, 200, r);
    }

    if (req.method === 'GET' && urlPath === '/api/squad/delay') {
      try { req.socket?.setNoDelay?.(true); } catch (_) {}
      const parsedUrl = new URL(req.url, activeUrl);
      const rawMsStr = parsedUrl.searchParams.get('ms');
      const rawMs = (rawMsStr !== null && rawMsStr.trim() !== '') ? Number(rawMsStr) : NaN;
      const delayMs = Number.isFinite(rawMs) ? Math.max(10, Math.min(15000, Math.floor(rawMs))) : 85;
      const entry = { res, timer: null };
      const cleanup = () => {
        if (entry.timer) { clearTimeout(entry.timer); entry.timer = null; }
        squadDelayWaiters.delete(entry);
      };
      entry.timer = setTimeout(() => {
        cleanup();
        if (!res.writableEnded) {
          try { sendJson(res, 200, { ok: true, ms: delayMs, now: Date.now() }); } catch (_) {}
        }
      }, delayMs);
      req.on('close', cleanup);
      res.on('close', cleanup);
      squadDelayWaiters.add(entry);
      return;
    }

    if (req.method === 'GET' && urlPath === '/api/squad/debug') {
      const now = Date.now();
      const channels = {};
      for (const [chKey, c] of squadChannels) {
        pruneSquadChannel(c, now);
        channels[chKey] = {
          ch: c.ch,
          srv: c.srv || '',
          seq: c.seq,
          peers: [...c.peers.values()].map(r => ({ tabId: r.msg.tabId, bid: r.msg._bid || '', ver: r.msg._ver || c.tabVers.get(r.msg.tabId) || '', role: r.msg.role, name: r.msg.name, mapId: r.msg.mapId, followAll: !!r.msg.followAllActive, ageMs: now - r.at })),
          wsClients: [...c.wsClients].map(wc => ({ tabId: wc.tabId, bid: wc.bid, ver: wc.ver || c.tabVers.get(wc.tabId) || '', ageMs: now - (wc.openedAt || now) })),
          waiters: [...c.waiters].map(w => ({ tabId: w.tabId, bid: w.bid, ver: w.ver || c.tabVers.get(w.tabId) || '', sinceSeq: w.sinceSeq, ageMs: now - (w.openedAt || now) })),
          hbCount: c.events.length,
          cmdCount: c.cmdEvents.length,
          recentCmds: c.cmdEvents.slice(-10).map(e => ({ seq: e.seq, ageMs: now - e.ts, type: e.msg.type, cmd: e.msg.cmd || '', tabId: e.msg.tabId, bid: e.msg._bid || '', ver: e.msg._ver || c.tabVers.get(e.msg.tabId) || '', name: e.msg.leaderName || e.msg.name || '' }))
        };
      }
      return sendJson(res, 200, { ok: true, now, channels, recentHttp: squadRecentHttp.slice(-60) });
    }

    if (req.method === 'GET' && urlPath === '/api/squad/poll') {
      try { req.socket?.setNoDelay?.(true); } catch (_) {}
      const parsedUrl = new URL(req.url, activeUrl);
      const chan = getSquadChannel(parsedUrl.searchParams.get('ch'), parsedUrl.searchParams.get('srv') || '');
      const sinceStr = parsedUrl.searchParams.get('since');
      const sinceRaw = (sinceStr !== null && sinceStr.trim() !== '') ? Number(sinceStr) : NaN;
      const since = Number.isFinite(sinceRaw) && sinceRaw >= 0 ? Math.floor(sinceRaw) : 0;
      const tabId = String(parsedUrl.searchParams.get('tabId') || '').trim().slice(0, 64);
      const bid = String(parsedUrl.searchParams.get('bid') || '').trim().slice(0, 64);
      const ver = String(parsedUrl.searchParams.get('ver') || '').trim().slice(0, 32);
      const clientBootId = String(parsedUrl.searchParams.get('bootId') || '').trim().slice(0, 32);
      const freshJoin = parsedUrl.searchParams.get('fresh') === '1';
      if (tabId && ver) chan.tabVers.set(tabId, ver);
      if (tabId) { evictTabFromOtherChannels(tabId, chan.key); cancelPeerGraceTimer(chan, tabId); }
      const waitStr = parsedUrl.searchParams.get('wait');
      const waitRaw = (waitStr !== null && waitStr.trim() !== '') ? Number(waitStr) : NaN;
      const waitMs = Number.isFinite(waitRaw) ? Math.max(0, Math.min(25000, Math.floor(waitRaw))) : 18000;
      const now = Date.now();
      pruneSquadChannel(chan, now);

      // First join, server restarted (bootId mismatch), or seq gap: deliver live peer snapshot + recent cmd/sos
      const bootMismatch = !!(clientBootId && clientBootId !== SERVER_BOOT_ID);
      if (since === 0 || since > chan.seq || bootMismatch || (clientBootId && !canDeltaReplay(chan, since, clientBootId))) {
        const snapEvents = buildSquadSnapshot(chan, tabId, bid, freshJoin, now);
        logSquadHttp({ op: 'poll-snap', ch: chan.key, tabId, bid, since, seq: chan.seq, ev: snapEvents.length, fresh: freshJoin, bootMismatch });
        return sendJson(res, 200, { ok: true, ch: chan.ch, seq: chan.seq, bootId: SERVER_BOOT_ID, serverNow: now, snapshot: true, events: snapEvents });
      }

      const pending = collectPendingFor(chan, since, tabId, bid);
      if (pending.length || waitMs === 0) {
        if (pending.length) logSquadHttp({ op: 'poll-imm', ch: chan.key, tabId, bid, since, seq: chan.seq, ev: pending.length });
        return sendJson(res, 200, { ok: true, ch: chan.ch, seq: chan.seq, bootId: SERVER_BOOT_ID, serverNow: now, events: pending });
      }

      if (tabId) {
        for (const oldW of [...chan.waiters]) {
          if (oldW.tabId === tabId) {
            chan.waiters.delete(oldW);
            if (oldW.timer) { clearTimeout(oldW.timer); oldW.timer = null; }
            logSquadHttp({ op: 'poll-dedup', ch: chan.key, tabId, bid, ageMs: now - (oldW.openedAt || now) });
            try { if (!oldW.res.writableEnded) sendJson(oldW.res, 200, { ok: true, ch: chan.ch, seq: oldW.sinceSeq, bootId: SERVER_BOOT_ID, serverNow: now, events: [] }); } catch (_) {}
          }
        }
      }

      const waiter = { res, tabId, bid, ver, sinceSeq: since, openedAt: now, timer: null };
      const cleanup = () => {
        if (waiter.timer) { clearTimeout(waiter.timer); waiter.timer = null; }
        chan.waiters.delete(waiter);
      };
      waiter.timer = setTimeout(() => {
        cleanup();
        if (!res.writableEnded) {
          const missed = collectPendingFor(chan, waiter.sinceSeq, tabId, bid);
          if (missed.length || waitMs >= 1000) logSquadHttp({ op: 'poll-tmo', ch: chan.key, tabId, bid, since: waiter.sinceSeq, seq: chan.seq, ev: missed.length, ageMs: Date.now() - waiter.openedAt });
          try { sendJson(res, 200, { ok: true, ch: chan.ch, seq: chan.seq, bootId: SERVER_BOOT_ID, serverNow: Date.now(), events: missed }); } catch (_) {}
        }
      }, waitMs);
      req.on('close', () => {
        if (chan.waiters.has(waiter) && waitMs >= 1000) logSquadHttp({ op: 'poll-abort', ch: chan.key, tabId, bid, ageMs: Date.now() - waiter.openedAt });
        cleanup();
      });
      res.on('close', cleanup);
      chan.waiters.add(waiter);
      if (waitMs >= 1000) logSquadHttp({ op: 'poll-wait', ch: chan.key, tabId, bid, since, waiters: chan.waiters.size });
      return;
    }

    return sendJson(res, 404, { ok: false, error: 'NOT_FOUND' });
    } catch (err) {
      stabilityState.requestErrorCount++;
      recordServerError('http', err);
      if (!opts.quiet) console.error('[EdisonSync] Request error:', err?.message || err);
      if (!res.writableEnded) {
        try { sendJson(res, 500, { ok: false, error: 'INTERNAL_ERROR' }); } catch (_) {}
      }
    }
  });

  server.on('upgrade', (req, socket, head) => {
    socket.on('error', () => { try { socket.destroy(); } catch (_) {} });
    const reject = (code, msg) => {
      try { socket.write('HTTP/1.1 ' + code + ' ' + msg + '\r\nConnection: close\r\n\r\n'); } catch (_) {}
      try { socket.destroy(); } catch (_) {}
    };
    try {
      const hostHdr = String(req.headers.host || '').toLowerCase();
      if (!isAllowedHostHeader(hostHdr)) return reject(403, 'Forbidden');
      const activePort = server.address()?.port || listenPort || PORT;
      const activeUrl = 'http://' + HOST + ':' + activePort;
      const parsedUrl = new URL(req.url || '/', activeUrl);
      if (parsedUrl.pathname !== '/api/squad/ws' && parsedUrl.pathname !== '/api/monitor/ws') return reject(404, 'Not Found');
      const wsOrigin = String(req.headers.origin || '').trim();
      if (wsOrigin) {
        const wsOriginOk = parsedUrl.pathname === '/api/squad/ws'
          ? isAllowedGameClientOrigin(wsOrigin)
          : isAllowedMonitorOrigin(wsOrigin);
        if (!wsOriginOk) return reject(403, 'Forbidden');
      }
      const tk = String(req.headers['x-edison-token'] || parsedUrl.searchParams.get('tk') || '');
      const wsTokenOk = tokenEquals(tk, keys.token) || (parsedUrl.pathname === '/api/monitor/ws' && keys.monitorToken && tokenEquals(tk, keys.monitorToken));
      if (!wsTokenOk) return reject(401, 'Unauthorized');
      const wsKey = String(req.headers['sec-websocket-key'] || '').trim();
      if (!wsKey) return reject(400, 'Bad Request');

      const accept = crypto.createHash('sha1').update(wsKey + WS_GUID).digest('base64');
      socket.setNoDelay(true);
      try { socket.setKeepAlive(true, 15000); } catch (_) {}
      socket.write(
        'HTTP/1.1 101 Switching Protocols\r\n' +
        'Upgrade: websocket\r\n' +
        'Connection: Upgrade\r\n' +
        'Sec-WebSocket-Accept: ' + accept + '\r\n\r\n'
      );

      if (parsedUrl.pathname === '/api/monitor/ws') {
        const isBridge = parsedUrl.searchParams.get('role') === 'bridge' || parsedUrl.searchParams.get('slim') === '1';
        const useDelta = parsedUrl.searchParams.get('delta') === '1';
        const nowOpen = Date.now();
        const mc = { socket, openedAt: nowOpen, lastSeenAt: nowOpen, lastSentAt: 0, isBridge, useDelta, bpSkips: 0, huntTpRev: -1, bagCatRev: -1, petCatRev: -1, sentHeavy: new Map() };
        mc.compact = isBridge && useDelta && parsedUrl.searchParams.get('compact') === '1';
        monitorWsClients.add(mc);
        const initOpts = isBridge ? { localOnly: true, bridge: true, delta: useDelta, clientState: mc, pendingCommit: null } : null;
        const rawInitSnap = buildMonitorSnapshot(nowOpen, initOpts);
        const uiInitProj = (!isBridge && useDelta) ? projectUiDeltaSnapshot(rawInitSnap, mc) : null;
        const initSnap = uiInitProj ? uiInitProj.snap : rawInitSnap;
        const initCommit = uiInitProj ? uiInitProj.pendingCommit : initOpts?.pendingCommit;
        if (wsSendText(socket, { type: 'snapshot', ...initSnap }) === true) {
          mc.lastSentAt = nowOpen;
          if (initCommit) {
            if (initCommit.sentHeavy) mc.sentHeavy = initCommit.sentHeavy;
            if (initCommit.huntTpRev !== undefined) mc.huntTpRev = initCommit.huntTpRev;
            if (initCommit.bagCatRev !== undefined) mc.bagCatRev = initCommit.bagCatRev;
            if (initCommit.petCatRev !== undefined) mc.petCatRev = initCommit.petCatRev;
          }
        }
        let mbuf = (head && head.length) ? Buffer.from(head) : Buffer.alloc(0);
        let mFragChunks = null;
        let mFragBytes = 0;
        const handleMonText = (text) => {
          try {
            const msg = JSON.parse(text);
            if (msg?.type === 'ping') wsSendText(socket, { type: 'pong', ts: Date.now() });
            else if (msg?.type === 'refresh') {
              mc.sentHeavy.clear();
              mc.huntTpRev = -1;
              mc.bagCatRev = -1;
              mc.petCatRev = -1;
              const nowR = Date.now();
              const rOpts = mc.isBridge ? { localOnly: true, bridge: true, delta: mc.useDelta, clientState: mc, pendingCommit: null } : null;
              const rawRSnap = buildMonitorSnapshot(nowR, rOpts);
              const uiRProj = (!mc.isBridge && mc.useDelta) ? projectUiDeltaSnapshot(rawRSnap, mc) : null;
              const rSnap = uiRProj ? uiRProj.snap : rawRSnap;
              const rCommit = uiRProj ? uiRProj.pendingCommit : rOpts?.pendingCommit;
              if (wsSendText(socket, { type: 'snapshot', ...rSnap }) === true) {
                mc.lastSentAt = nowR;
                if (rCommit) {
                  if (rCommit.sentHeavy) mc.sentHeavy = rCommit.sentHeavy;
                  if (rCommit.huntTpRev !== undefined) mc.huntTpRev = rCommit.huntTpRev;
                  if (rCommit.bagCatRev !== undefined) mc.bagCatRev = rCommit.bagCatRev;
                  if (rCommit.petCatRev !== undefined) mc.petCatRev = rCommit.petCatRev;
                }
              }
            }
            else if (msg?.type === 'prune-offline') {
              const nowP = Date.now();
              for (const [tid, rec] of monitorTabs) if ((nowP - (rec.updatedAt || 0)) > MONITOR_STALE_MS) { monitorTabs.delete(tid); monitorHeavyRevs.delete(tid); }
              for (const chan of squadChannels.values()) {
                for (const [ptid, prec] of chan.peers) {
                  if (!prec || (nowP - (prec.at || 0)) > MONITOR_STALE_MS) chan.peers.delete(ptid);
                }
              }
              for (const ns of remoteNodeStates.values()) {
                if (ns.connected && ns.ws && ns.ws.readyState === 1) {
                  try { ns.ws.send('{"type":"prune-offline"}'); } catch (_) {}
                }
              }
              scheduleMonitorBroadcast(true);
            }
            else if (msg?.type === 'control') {
              Promise.resolve(dispatchMonitorControl(msg)).then(ctrlRes => {
                wsSendText(socket, { type: 'control-result', reqId: String(msg.reqId || ''), ...(ctrlRes && typeof ctrlRes === 'object' ? ctrlRes : { ok: false }) });
              }).catch(err => {
                wsSendText(socket, { type: 'control-result', reqId: String(msg.reqId || ''), ok: false, error: String(err?.message || err) });
              });
            }
          } catch (_) {}
        };
        const procMon = () => {
          while (mbuf.length >= 2) {
            const b0 = mbuf[0], b1 = mbuf[1];
            const fin = (b0 & 0x80) !== 0;
            const opcode = b0 & 0x0f, masked = (b1 & 0x80) !== 0;
            let len = b1 & 0x7f, offset = 2;
            if (len === 126) { if (mbuf.length < 4) break; len = mbuf.readUInt16BE(2); offset = 4; }
            else if (len === 127) { if (mbuf.length < 10) break; len = mbuf.readUInt32BE(2) * 0x100000000 + mbuf.readUInt32BE(6); offset = 10; }
            if (len > 65536) { try { socket.destroy(); } catch (_) {} return; }
            const maskLen = masked ? 4 : 0, total = offset + maskLen + len;
            if (mbuf.length < total) break;
            let payload = mbuf.subarray(offset + maskLen, total);
            if (masked) {
              const mask = mbuf.subarray(offset, offset + 4);
              const out = Buffer.allocUnsafe(len);
              for (let i = 0; i < len; i++) out[i] = payload[i] ^ mask[i & 3];
              payload = out;
            }
            mbuf = mbuf.subarray(total);
            mc.lastSeenAt = Date.now();
            if (opcode === 0x8) { try { socket.write(wsEncodeFrame(0x8, Buffer.alloc(0))); socket.end(); } catch (_) {} return; }
            if (opcode === 0x9) { if (payload.length <= 125) { try { socket.write(wsEncodeFrame(0xA, payload)); } catch (_) {} } continue; }
            if (opcode === 0x1) {
              if (fin) {
                mFragChunks = null;
                mFragBytes = 0;
                handleMonText(payload.toString('utf8'));
              } else {
                mFragChunks = [payload];
                mFragBytes = payload.length;
              }
            } else if (opcode === 0x0 && mFragChunks) {
              mFragBytes += payload.length;
              if (mFragBytes > 131072) { mFragChunks = null; mFragBytes = 0; try { socket.destroy(); } catch (_) {} return; }
              mFragChunks.push(payload);
              if (fin) {
                const joined = Buffer.concat(mFragChunks).toString('utf8');
                mFragChunks = null;
                mFragBytes = 0;
                handleMonText(joined);
              }
            }
          }
        };
        const dropMon = () => { clearSnapshotWait(mc); monitorWsClients.delete(mc); };
        socket.on('data', (chunk) => {
          if (mbuf.length + chunk.length > 131072) { try { socket.destroy(); } catch (_) {} return; }
          mbuf = mbuf.length ? Buffer.concat([mbuf, chunk]) : Buffer.from(chunk);
          procMon();
        });
        socket.on('close', dropMon);
        socket.on('error', dropMon);
        if (mbuf.length) procMon();
        return;
      }

      const isMonitorOnly = parsedUrl.searchParams.get('mode') === 'monitor' || String(parsedUrl.searchParams.get('ch') || '').trim() === '0';
      const srvParam = normSquadSrv(parsedUrl.searchParams.get('srv') || '') || 's2';
      const chan = isMonitorOnly ? null : getSquadChannel(parsedUrl.searchParams.get('ch'), srvParam);
      const tabId = String(parsedUrl.searchParams.get('tabId') || '').trim().slice(0, 64);
      const bid = String(parsedUrl.searchParams.get('bid') || '').trim().slice(0, 64);
      const ver = String(parsedUrl.searchParams.get('ver') || '').trim().slice(0, 32);
      const clientBootId = String(parsedUrl.searchParams.get('bootId') || '').trim().slice(0, 32);
      const sinceRaw = Number(parsedUrl.searchParams.get('since'));
      const since = Number.isFinite(sinceRaw) && sinceRaw > 0 ? Math.floor(sinceRaw) : 0;
      const freshJoin = parsedUrl.searchParams.get('fresh') === '1';
      if (chan && tabId && ver) chan.tabVers.set(tabId, ver);
      const now = Date.now();
      if (chan) pruneSquadChannel(chan, now);

      if (tabId) {
        const oldMon = monitorTabWsClients.get(tabId);
        if (oldMon) {
          monitorTabWsClients.delete(tabId);
          for (const tm of oldMon.delayTimers) clearTimeout(tm);
          oldMon.delayTimers.clear();
          try { oldMon.socket.destroy(); } catch (_) {}
        }
        evictTabFromOtherChannels(tabId, chan ? chan.key : '');
        if (chan) {
          cancelPeerGraceTimer(chan, tabId);
          for (const oldWc of [...chan.wsClients]) {
            if (oldWc.tabId === tabId) {
              chan.wsClients.delete(oldWc);
              for (const tm of oldWc.delayTimers) clearTimeout(tm);
              oldWc.delayTimers.clear();
              try { oldWc.socket.destroy(); } catch (_) {}
            }
          }
        }
      }

      const flushQueuedMonitorCmds = (targetTid) => {
        if (!targetTid) return;
        const queued = drainMonitorCmds(targetTid, Date.now());
        for (let qi = 0; qi < queued.length; qi++) {
          if (!wsSendText(socket, queued[qi])) {
            const rem = queued.slice(qi);
            const curQ = monitorCmdQueues.get(targetTid) || [];
            monitorCmdQueues.set(targetTid, rem.concat(curQ).slice(-24));
            break;
          }
        }
      };

      const wc = { socket, tabId, bid, ver, ch: chan ? chan.ch : 0, srv: chan ? chan.srv : srvParam, monitorOnly: isMonitorOnly, openedAt: now, lastSeenAt: now, delayTimers: new Set() };
      if (isMonitorOnly) {
        if (tabId) monitorTabWsClients.set(tabId, wc);
        logSquadHttp({ op: 'ws-open-mon', ch: 'monitor:' + srvParam, tabId, bid, ver, ws: monitorTabWsClients.size });
        wsSendText(socket, { type: 'welcome', ch: 0, mode: 'monitor', seq: 0, bootId: SERVER_BOOT_ID, serverNow: now, snapshot: false, events: [] });
      } else {
        chan.wsClients.add(wc);
        const useDelta = canDeltaReplay(chan, since, clientBootId);
        const initEvents = useDelta ? collectPendingFor(chan, since, tabId, bid) : buildSquadSnapshot(chan, tabId, bid, freshJoin, now);
        logSquadHttp({ op: 'ws-open', ch: chan.key, tabId, bid, ver, ws: chan.wsClients.size, delta: useDelta, since, ev: initEvents.length });
        wsSendText(socket, { type: 'welcome', ch: chan.ch, seq: chan.seq, bootId: SERVER_BOOT_ID, serverNow: now, snapshot: !useDelta, events: initEvents });
      }
      // Wait for this socket's first accepted telemetry before draining the
      // queue. A reused tabId may now belong to another character.

      let buf = (head && head.length) ? Buffer.from(head) : Buffer.alloc(0);
      let fragChunks = null;
      let fragBytes = 0;

      const handleWsText = (text) => {
        if (socket.destroyed || (isMonitorOnly ? monitorTabWsClients.get(tabId) !== wc : !chan.wsClients.has(wc))) return;
        wc.lastSeenAt = Date.now();
        let data;
        try { data = JSON.parse(text); } catch (_) { return; }
        if (!data || typeof data !== 'object') return;
        if (data.type === 'ping') {
          const nowP = Date.now();
          // A responding socket says nothing about the last character sample.
          wsSendText(socket, { type: 'pong', ts: nowP, serverNow: nowP, bootId: SERVER_BOOT_ID });
          return;
        }
        if (data.type === 'telemetry' || data.type === 'telemetry-bye' || data.type === 'monitor-cmd-ack') {
          if (!tabId || (data.tabId && data.tabId !== tabId)) return;
          data.tabId = tabId;
        }
        if (data.type === 'telemetry' || data.type === 'telemetry-bye') {
          if (!data.browserId && bid) data.browserId = bid;
          if (!data.ver && ver) data.ver = ver;
          if (!data.server) data.server = chan ? chan.srv : srvParam;
          const accepted = ingestMonitorTelemetry(data, 'ws');
          if (accepted.ok && !accepted.ignored) {
            wc.monitorCharKey = accepted.charKey || '';
            if (wc.monitorCharKey) flushQueuedMonitorCmds(tabId);
          }
          return;
        }
        if (data.type === 'monitor-cmd-ack') {
          broadcastMonitorControlAck(data);
          return;
        }
        if (data.type === 'find-spotted') {
          if (!data.finderTabId && tabId) data.finderTabId = tabId;
          if (!data.server) data.server = chan ? chan.srv : srvParam;
          handleMonitorFindSpotted(data);
          return;
        }
        if (data.type === 'treasure-drop') {
          if (!data.tabId && tabId) data.tabId = tabId;
          if (!data.server) data.server = chan ? chan.srv : srvParam;
          handleMonitorTreasureDrop(data);
          return;
        }
        if (data.type === 'attacker-hit') {
          if (!data.tabId && tabId) data.tabId = tabId;
          if (!data.server) data.server = chan ? chan.srv : srvParam;
          handleMonitorAttackerHit(data);
          return;
        }
        if (data.type === 'squad-cmd-trace') {
          if (!data.tabId && tabId) data.tabId = tabId;
          if (!data.server) data.server = chan ? chan.srv : srvParam;
          if (data.ch == null) data.ch = chan ? chan.ch : 0;
          ingestSquadCmdTrace(data);
          return;
        }
        if (data.type === 'delay') {
          const delayMs = Number.isFinite(Number(data.ms)) ? Math.max(10, Math.min(15000, Math.floor(Number(data.ms)))) : 85;
          const id = data.id;
          if (wc.delayTimers.size >= 16) {
            const oldestTm = wc.delayTimers.values().next().value;
            if (oldestTm) { clearTimeout(oldestTm); wc.delayTimers.delete(oldestTm); }
          }
          const tm = setTimeout(() => {
            wc.delayTimers.delete(tm);
            wsSendText(socket, { type: 'delay-ack', id, ms: delayMs, now: Date.now() });
          }, delayMs);
          wc.delayTimers.add(tm);
          return;
        }
        if (isMonitorOnly || !chan) return;
        if (!data.tabId && tabId) data.tabId = tabId;
        if (!data._bid && bid) data._bid = bid;
        if (!data._ver && ver) data._ver = ver;
        if (data.ch == null) data.ch = chan.ch;
        if (data._srv == null && chan.srv) data._srv = chan.srv;
        ingestSquadMsg(data, 'ws');
      };

      const processBuf = () => {
        while (buf.length >= 2) {
          const b0 = buf[0];
          const b1 = buf[1];
          const fin = (b0 & 0x80) !== 0;
          const opcode = b0 & 0x0f;
          const masked = (b1 & 0x80) !== 0;
          let len = b1 & 0x7f;
          let offset = 2;
          if (len === 126) {
            if (buf.length < 4) break;
            len = buf.readUInt16BE(2);
            offset = 4;
          } else if (len === 127) {
            if (buf.length < 10) break;
            const hi = buf.readUInt32BE(2);
            const lo = buf.readUInt32BE(6);
            len = hi * 0x100000000 + lo;
            offset = 10;
          }
          if (len > 131072) { try { socket.destroy(); } catch (_) {} return; }
          const maskLen = masked ? 4 : 0;
          const total = offset + maskLen + len;
          if (buf.length < total) break;
          let payload = buf.subarray(offset + maskLen, total);
          if (masked) {
            const mask = buf.subarray(offset, offset + 4);
            const out = Buffer.allocUnsafe(len);
            for (let i = 0; i < len; i++) out[i] = payload[i] ^ mask[i & 3];
            payload = out;
          }
          buf = buf.subarray(total);
          if (opcode === 0x8) {
            try { socket.write(wsEncodeFrame(0x8, Buffer.alloc(0))); } catch (_) {}
            try { socket.end(); } catch (_) {}
            return;
          }
          if (opcode === 0x9) {
            wc.lastSeenAt = Date.now();
            if (payload.length <= 125) {
              try { socket.write(wsEncodeFrame(0xA, payload)); } catch (_) {}
            }
            continue;
          }
          if (opcode === 0xA) {
            wc.lastSeenAt = Date.now();
            continue;
          }
          if (opcode === 0x1) {
            if (fin) {
              fragChunks = null;
              fragBytes = 0;
              handleWsText(payload.toString('utf8'));
            } else {
              fragChunks = [payload];
              fragBytes = payload.length;
            }
          } else if (opcode === 0x0 && fragChunks) {
            fragBytes += payload.length;
            if (fragBytes > 262144) { fragChunks = null; fragBytes = 0; try { socket.destroy(); } catch (_) {} return; }
            fragChunks.push(payload);
            if (fin) {
              const joined = Buffer.concat(fragChunks).toString('utf8');
              fragChunks = null;
              fragBytes = 0;
              handleWsText(joined);
            }
          }
        }
      };

      const cleanupWs = () => {
        if (isMonitorOnly) {
          if (!tabId || monitorTabWsClients.get(tabId) !== wc) return;
          monitorTabWsClients.delete(tabId);
          for (const tm of wc.delayTimers) clearTimeout(tm);
          wc.delayTimers.clear();
          logSquadHttp({ op: 'ws-close-mon', ch: 'monitor:' + srvParam, tabId, bid, ageMs: Date.now() - wc.openedAt, ws: monitorTabWsClients.size });
          return;
        }
        if (!chan || !chan.wsClients.delete(wc)) return;
        for (const tm of wc.delayTimers) clearTimeout(tm);
        wc.delayTimers.clear();
        logSquadHttp({ op: 'ws-close', ch: chan.key, tabId, bid, ageMs: Date.now() - wc.openedAt, ws: chan.wsClients.size });
        if (tabId) schedulePeerDisconnectGrace(chan, tabId);
      };
      wc.cleanup = cleanupWs;
      socket.on('data', (chunk) => {
        if (buf.length + chunk.length > 262144) { try { socket.destroy(); } catch (_) {} return; }
        buf = buf.length ? Buffer.concat([buf, chunk]) : Buffer.from(chunk);
        processBuf();
      });
      socket.on('close', cleanupWs);
      socket.on('error', cleanupWs);
      if (buf.length) processBuf();
    } catch (_) {
      try { socket.destroy(); } catch (_) {}
    }
  });

  server.keepAliveTimeout = 65000;
  server.headersTimeout = 70000;
  server.on('close', closeAllSquadWaiters);
  server.on('close', eventLog.flush);
  const shutdown = (cb, reason = 'shutdown') => {
    lifecycle('shutdown', reason);
    eventLog.flush();
    try { closeAllSquadWaiters(); } catch (_) {}
    try { if (typeof server.closeAllConnections === 'function') server.closeAllConnections(); } catch (_) {}
    return server.close(cb);
  };
  const onSigClose = signal => { try { shutdown(null, signal); } catch (_) {} process.exit(0); };
  if (require.main === module) {
    process.on('SIGINT', onSigClose);
    process.on('SIGTERM', onSigClose);
    process.on('exit', (code) => {
      try { lifecycle('shutdown', 'exit-' + code); } catch (_) {}
      for (const ns of remoteNodeStates.values()) {
        if (ns.sshProc) { try { ns.sshProc.kill(); } catch (_) {} ns.sshProc = null; }
      }
    });
    process.on('unhandledRejection', (reason) => {
      stabilityState.unhandledRejectionCount++;
      recordServerError('unhandledRejection', reason);
      if (!opts.quiet) console.error('[EdisonSync] UnhandledRejection (guarded):', reason?.message || reason);
    });
    process.on('uncaughtException', (err) => {
      stabilityState.uncaughtCount++;
      recordServerError('uncaughtException', err);
      if (!opts.quiet) console.error('[EdisonSync] UncaughtException (guarded):', err?.message || err);
      const nowU = Date.now();
      stabilityState.recentUncaughtTs.push(nowU);
      stabilityState.recentUncaughtTs = stabilityState.recentUncaughtTs.filter(t => (nowU - t) <= 60000);
      const isFatal = !!(err && (err.code === 'ERR_OUT_OF_MEMORY' || err.code === 'EADDRINUSE')) || stabilityState.recentUncaughtTs.length > 12;
      if (isFatal) {
        try { shutdown(null, 'fatal-exception'); } catch (_) {}
        process.exit(1);
      }
    });
  }

  server.on('error', (err) => {
    if (err && err.code === 'EADDRINUSE' && !opts.quiet) {
      console.log('ℹ Edison 本機同步服務已在背景執行中：http://' + HOST + ':' + listenPort);
      process.exit(0);
    }
    if (!opts.quiet) console.error('服務啟動失敗：', err);
    throw err;
  });

  server.listen(listenPort, HOST, () => {
    const launch = process.env.EDISON_START_REASON;
    lifecycle('startup', ['release', 'service', 'manual', 'rollback'].includes(launch) ? launch : 'unspecified');
    startConfiguredBridges();
    startPeerSync();
    const addr = server.address();
    if (!opts.quiet) {
      const snap = readScriptSnapshot(latestScriptFile, latestCache);
      console.log('======================================================');
      console.log('  Edison Local Sync Server (自動載入 + 角色檔/密碼同步)');
      console.log('======================================================');
      console.log('  位址   : http://' + HOST + ':' + addr.port);
      console.log('  腳本   : ' + (snap ? ('v' + snap.version + ' (' + Math.round(snap.byteLen / 1024) + ' KB)') : '未找到 latest'));
      console.log('  安裝頁 : http://' + HOST + ':' + addr.port + '/install/loader.user.js');
      console.log('  指揮台 : http://' + HOST + ':' + addr.port + '/monitor');
      if (configuredRemoteNodes.length) {
        console.log('  遠端橋 : ' + configuredRemoteNodes.map(n => n.label + ' (127.0.0.1:' + n.localPort + ')').join(', '));
        const __psNodes = configuredRemoteNodes.filter(n => n.profileSync);
        if (__psNodes.length) console.log('  設定檔 : 雙向同步 → ' + __psNodes.map(n => n.label + (n.profileSyncSecrets ? '（含密碼）' : '')).join(', ') + '（每 12 秒巡檢 · 本機變更 1.5 秒內推送）');
      }
      console.log('  資料夾 : ' + paths.dataDir);
      console.log('  狀態   : 已就緒 (rev #' + globalRev + ' · 角色 ' + Object.keys(profilesState.profiles || {}).length + ' 組)');
      console.log('  備份   : 自動保留最近 ' + MAX_BACKUPS + ' 份於 data\\backups\\');
      console.log('======================================================');
    }
  });

  return { server, keys, paths, shutdown, getRev: () => globalRev };
}

if (require.main === module) {
  if (process.argv.includes('--init-only')) {
    const keys = loadOrCreateKeys();
    console.log('Initialized Edison Local Sync keys & config:', CONFIG_JS_FILE, 'url:', keys.url);
    process.exit(0);
  }
  startServer();
}

module.exports = {
  loadOrCreateKeys,
  encryptJson,
  decryptJson,
  mergeProfilesState,
  mergeSecretsState,
  startServer,
  DATA_DIR,
  CONFIG_JS_FILE,
  PROFILES_FILE,
  SECRETS_FILE
};
