// ==UserScript==
// @name         Edison修改器
// @namespace    https://webl1.com/
// @version      7.2.12-local-loader-v10
// @description  自動載入本機最新 Edison 修改器＋本機硬碟角色檔／加密登入密碼雙向同步（免 file:// 權限、相容無 unsafe-eval CSP、0ms 快取秒開、多分頁去重與即時傳播、遊戲中自動免重整熱更新、載入殼新版提示與 localhost/GitHub 備援）
// @match        https://s2.webl1.com/*
// @match        https://*.webl1.com/*
// @noframes
// @run-at       document-start
// @grant        GM_getValue
// @grant        GM_setValue
// @grant        GM_deleteValue
// @grant        GM_addValueChangeListener
// @grant        GM_xmlhttpRequest
// @grant        GM_registerMenuCommand
// @grant        unsafeWindow
// @connect      127.0.0.1
// @connect      localhost
// @connect      raw.githubusercontent.com
// @downloadURL  http://127.0.0.1:38945/install/loader.user.js
// @updateURL    http://127.0.0.1:38945/install/loader.user.js
// @inject-into  page
// @sandbox      JavaScript
// ==/UserScript==

(function () {
  'use strict';

  const LOADER_VERSION = '7.2.12-local-loader-v10';
  const BASE_URL = (typeof __EDISON_LOADER_URL === 'string' && __EDISON_LOADER_URL)
    ? __EDISON_LOADER_URL.replace(/\/+$/, '')
    : 'http://127.0.0.1:38945';
  const GITHUB_FALLBACK_URL = 'https://raw.githubusercontent.com/nick1122/edison-project/main/Edison%E4%BF%AE%E6%94%B9%E5%99%A8-latest.user.js';
  const CODE_KEY = '__edison_loader_code_v2';
  const META_KEY = '__edison_loader_meta_v2';
  const CFG_KEY = '__edison_loader_cfg_v2';
  const PREFS_KEY = '__edison_loader_prefs_v1';
  const DL_LOCK_KEY = '__edison_loader_dl_lock_v1';
  const RELOAD_GUARD_KEY = '__edison_loader_reloaded_sha';
  const LOADER_GUARD_SYM = Symbol.for('edison.loader.claimed.v1');
  const LOADER_API_SYM = Symbol.for('edison.loader.api.v1');
  const ACTIVE_RT_SYM = Symbol.for('__w_rt_active_runtime_v1');
  const CORE_ARGS_SYM = Symbol.for('__w_rt_core_args_v1');
  const RT_STATE_SYM = Symbol.for('__w_rt_state_v1');
  const LOADER_PRIVATE_PREFIXES = ['__edison_gh_loader_', '__edison_loader_'];
  const SCRIPT_INTEGRITY_RE = /EDISON_VERSION\s*=/;
  const DL_LOCK_TTL_MS = 10000;
  const PERIODIC_CHECK_MS = 60000;
  const FOCUS_RECHECK_MIN_MS = 30000;
  const RELOAD_GUARD_WINDOW_MS = 60000;
  const RELOAD_GUARD_MAX_TRIES = 2;
  const pageWin = typeof unsafeWindow !== 'undefined' ? unsafeWindow : window;

  let activeBaseUrl = BASE_URL;
  const altLoopbackUrl = (() => {
    try {
      const u = new URL(BASE_URL);
      if (u.hostname === '127.0.0.1') { u.hostname = 'localhost'; return u.toString().replace(/\/+$/, ''); }
      if (u.hostname === 'localhost') { u.hostname = '127.0.0.1'; return u.toString().replace(/\/+$/, ''); }
    } catch (_) {}
    return '';
  })();

  if (pageWin[LOADER_GUARD_SYM]) {
    console.warn('[Edison Local Loader] 已由另一支載入殼啟動 (' + (pageWin[LOADER_GUARD_SYM].loader || 'unknown') + ')，自動略過以避免重複執行。');
    return;
  }
  pageWin[LOADER_GUARD_SYM] = { loader: 'local', version: LOADER_VERSION, at: Date.now() };

  const isLoaderPrivateKey = (k) => {
    const s = String(k || '');
    return LOADER_PRIVATE_PREFIXES.some((p) => s.startsWith(p));
  };
  const makeNonce = () => {
    try {
      if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') {
        const b = new Uint8Array(16);
        crypto.getRandomValues(b);
        return '__eb_' + Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');
      }
    } catch (_) {}
    return '__eb_' + Math.random().toString(36).slice(2) + Date.now().toString(36);
  };
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const tabOwnerId = makeNonce();
  const HOT_UPDATE_CAP = makeNonce();

  const gmGet = (k, d) => {
    try { return typeof GM_getValue === 'function' ? GM_getValue(k, d) : d; } catch (_) { return d; }
  };
  const gmSet = (k, v) => {
    try { if (typeof GM_setValue === 'function') GM_setValue(k, v); } catch (_) {}
  };
  const gmDel = (k) => {
    try {
      if (typeof GM_deleteValue === 'function') GM_deleteValue(k);
      else if (typeof GM_setValue === 'function') GM_setValue(k, '');
    } catch (_) {}
  };
  const readJson = (k) => {
    try {
      const raw = gmGet(k, '');
      if (!raw) return null;
      return typeof raw === 'string' ? JSON.parse(raw) : raw;
    } catch (_) { return null; }
  };
  const readPrefs = () => {
    const p = readJson(PREFS_KEY);
    return {
      autoHotUpdate: p && typeof p.autoHotUpdate === 'boolean' ? p.autoHotUpdate : true
    };
  };
  const savePrefs = (patch) => {
    const next = Object.assign(readPrefs(), patch || {});
    gmSet(PREFS_KEY, JSON.stringify(next));
    return next;
  };
  const extractVersion = (code, fallback) => {
    const m = /EDISON_VERSION\s*=\s*['"]([^'"]+)['"]/.exec(String(code || ''));
    return m ? m[1] : String(fallback || 'latest');
  };
  const extractCoreAbi = (code, fallback) => {
    const m = /EDISON_CORE_ABI\s*=\s*['"]([^'"]+)['"]/.exec(String(code || ''));
    return m ? m[1] : String(fallback || '');
  };
  const parseSemver = (v) => {
    const m = /(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?/.exec(String(v || ''));
    if (!m) return null;
    const pre = m[4] ? m[4].split(/[.-]/).filter(Boolean) : [];
    return { major: Number(m[1]), minor: Number(m[2]), patch: Number(m[3]), pre };
  };
  const compareSemver = (a, b) => {
    const pa = parseSemver(a);
    const pb = parseSemver(b);
    if (!pa || !pb) return 0;
    if (pa.major !== pb.major) return pa.major > pb.major ? 1 : -1;
    if (pa.minor !== pb.minor) return pa.minor > pb.minor ? 1 : -1;
    if (pa.patch !== pb.patch) return pa.patch > pb.patch ? 1 : -1;
    if (!pa.pre.length && !pb.pre.length) return 0;
    if (!pa.pre.length) return 1;
    if (!pb.pre.length) return -1;
    const len = Math.max(pa.pre.length, pb.pre.length);
    for (let i = 0; i < len; i++) {
      const sa = pa.pre[i], sb = pb.pre[i];
      if (sa === undefined) return -1;
      if (sb === undefined) return 1;
      const ma = /^([A-Za-z]*)(\d+)$/.exec(sa);
      const mb = /^([A-Za-z]*)(\d+)$/.exec(sb);
      if (ma && mb && ma[1].toLowerCase() === mb[1].toLowerCase()) {
        const na = Number(ma[2]), nb = Number(mb[2]);
        if (na !== nb) return na > nb ? 1 : -1;
      } else if (sa !== sb) {
        return sa > sb ? 1 : -1;
      }
    }
    return 0;
  };
  const getR0Ref = () => pageWin[RT_STATE_SYM] || pageWin.__edisonR0 || null;
  const getCoreSlot = () => {
    const r0 = getR0Ref();
    return pageWin[CORE_ARGS_SYM] || (r0 && r0[CORE_ARGS_SYM]) || null;
  };
  const isActivelyInPk = () => {
    try {
      const r0 = getR0Ref();
      const snap = r0?.__L1_liveCtl?.snapshot?.();
      if (snap && (snap.inPk || snap.pkActive || snap.manualPause)) return true;
      if (r0?.G?.inPk) return true;
    } catch (_) {}
    return false;
  };

  let bannerHost = null;
  let bannerRoot = null;
  let retryTimer = 0;
  let bootedRetryTimer = 0;
  let periodicTimer = 0;
  let deferredHotTimer = 0;
  let hideTimer = 0;
  let retryFailCount = 0;
  let bootedRetryFailCount = 0;
  let userDismissedBanner = false;
  let booted = false;
  let lastSyncOkAt = 0;
  let lastSyncCheckAt = 0;
  let loaderUpdatePromptedVer = '';
  let applyingSha = '';
  let pendingUpdate = null;

  // Strictly tracks what THIS tab is actually running (never overwritten by remote GM_addValueChangeListener)
  const runningState = {
    version: '',
    sha1: '',
    coreAbi: '',
    bootedAt: 0
  };

  function hideBannerOnly() {
    userDismissedBanner = true;
    if (hideTimer) { clearTimeout(hideTimer); hideTimer = 0; }
    try { bannerHost?.remove?.(); } catch (_) {}
    bannerHost = null;
    bannerRoot = null;
  }

  function removeBanner() {
    if (retryTimer) { clearTimeout(retryTimer); retryTimer = 0; }
    if (hideTimer) { clearTimeout(hideTimer); hideTimer = 0; }
    retryFailCount = 0;
    userDismissedBanner = false;
    try { bannerHost?.remove?.(); } catch (_) {}
    bannerHost = null;
    bannerRoot = null;
  }

  function showBanner(opts) {
    const mount = () => {
      const rootTarget = document.documentElement || document.body;
      if (!rootTarget) { setTimeout(mount, 50); return; }
      if (!bannerHost || !bannerHost.isConnected) {
        bannerHost = document.createElement('div');
        bannerHost.style.cssText = 'position:fixed;top:12px;right:12px;z-index:2147483647;pointer-events:auto;';
        bannerRoot = typeof bannerHost.attachShadow === 'function'
          ? bannerHost.attachShadow({ mode: 'closed' })
          : bannerHost;
        rootTarget.appendChild(bannerHost);
      }
      const tone = opts.tone || 'warn';
      const borderCol = tone === 'ok' ? '#3ee0cf' : (tone === 'err' ? '#ff6b63' : '#ffb85c');
      const bgCol = tone === 'ok' ? 'rgba(12,34,38,.96)' : (tone === 'err' ? 'rgba(42,14,20,.96)' : 'rgba(26,22,12,.96)');
      const wrap = document.createElement('div');
      wrap.style.cssText = 'width:332px;max-width:calc(100vw - 24px);padding:10px 12px;border-radius:10px;border:1px solid ' + borderCol +
        ';background:' + bgCol + ';color:#eef5ff;font:12px/1.45 system-ui,"Microsoft JhengHei",sans-serif;box-shadow:0 12px 32px rgba(0,0,0,.55);';
      const titleEl = document.createElement('div');
      titleEl.style.cssText = 'font-weight:800;margin-bottom:4px;color:' + borderCol + ';';
      titleEl.textContent = opts.title || 'Edison 自動載入殼';
      const bodyEl = document.createElement('div');
      bodyEl.style.cssText = 'font-size:11px;color:#d6e4f5;white-space:pre-line;word-break:break-word;';
      bodyEl.textContent = opts.message || '';
      wrap.appendChild(titleEl);
      wrap.appendChild(bodyEl);
      if (Array.isArray(opts.actions) && opts.actions.length) {
        const bar = document.createElement('div');
        bar.style.cssText = 'display:flex;gap:6px;margin-top:8px;flex-wrap:wrap;';
        for (const act of opts.actions) {
          const btn = document.createElement('button');
          btn.type = 'button';
          btn.textContent = act.label;
          btn.style.cssText = 'flex:1;min-width:80px;padding:5px 8px;border-radius:6px;border:1px solid ' + borderCol +
            ';background:rgba(255,255,255,.08);color:#fff;font-size:11px;font-weight:700;cursor:pointer;';
          btn.onclick = act.onClick;
          bar.appendChild(btn);
        }
        wrap.appendChild(bar);
      }
      if (hideTimer) { clearTimeout(hideTimer); hideTimer = 0; }
      if (bannerRoot.replaceChildren) {
        bannerRoot.replaceChildren(wrap);
      } else {
        bannerRoot.innerHTML = '';
        bannerRoot.appendChild(wrap);
      }
      if (opts.autoHideMs > 0) {
        hideTimer = setTimeout(() => { hideTimer = 0; if (bannerHost) removeBanner(); }, opts.autoHideMs);
      }
    };
    mount();
  }

  // CSP-safe synchronous compiler: works under `script-src 'self' 'unsafe-inline'` (zero eval / new Function)
  function compileViaInlineScript(code) {
    const mountParent = document.documentElement || document.head || document.body;
    if (!mountParent) throw new Error('DOM 根節點尚未就緒');
    const tok = makeNonce();
    const sig = 'GM_getValue,GM_setValue,GM_deleteValue,GM_addValueChangeListener,GM_xmlhttpRequest,unsafeWindow,__EDISON_LOCAL_SYNC_CFG';
    let compiled = null;

    const onBoot = (ev) => {
      if (ev && typeof ev.detail === 'function') compiled = ev.detail;
    };
    pageWin.addEventListener(tok, onBoot, { once: true });
    const sc1 = document.createElement('script');
    sc1.textContent =
      '(function(){var __f=function(' + sig + '){\n' + code + '\n};' +
      'window.dispatchEvent(new CustomEvent(' + JSON.stringify(tok) + ',{detail:__f}));})();';
    try {
      mountParent.appendChild(sc1);
    } finally {
      try { sc1.remove(); } catch (_) {}
      try { pageWin.removeEventListener(tok, onBoot); } catch (_) {}
    }
    if (typeof compiled === 'function') return compiled;

    const sc2 = document.createElement('script');
    sc2.textContent =
      '(function(){var __f=function(' + sig + '){\n' + code + '\n};' +
      'Object.defineProperty(window,' + JSON.stringify(tok) + ',{value:__f,configurable:true,enumerable:false});})();';
    try {
      mountParent.appendChild(sc2);
      if (typeof pageWin[tok] === 'function') compiled = pageWin[tok];
    } finally {
      try { sc2.remove(); } catch (_) {}
      try { delete pageWin[tok]; } catch (_) {}
    }
    if (typeof compiled === 'function') return compiled;

    throw new Error('inline script 編譯握手未完成（可能頁面停用 inline script 或腳本語法異常）');
  }

  const resolveAllowedLocalXhrUrl = (u) => {
    if (typeof u !== 'string' || !u) return '';
    try {
      const parsed = new URL(u, activeBaseUrl);
      if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return '';
      if (parsed.pathname.startsWith('/install/')) return '';
      const allowedOrigins = new Set();
      const addPair = (raw) => {
        if (!raw) return;
        try {
          const o = new URL(String(raw));
          if (o.hostname !== '127.0.0.1' && o.hostname !== 'localhost' && o.hostname !== '[::1]') return;
          allowedOrigins.add(o.origin);
          if (o.hostname === '127.0.0.1') { o.hostname = 'localhost'; allowedOrigins.add(o.origin); }
          else if (o.hostname === 'localhost') { o.hostname = '127.0.0.1'; allowedOrigins.add(o.origin); }
        } catch (_) {}
      };
      addPair(activeBaseUrl);
      addPair(BASE_URL);
      addPair(altLoopbackUrl);
      if (cachedCfg && cachedCfg.url) addPair(cachedCfg.url);
      return allowedOrigins.has(parsed.origin) ? parsed.href : '';
    } catch (_) { return ''; }
  };
  const isAllowedLocalXhrUrl = (u) => !!resolveAllowedLocalXhrUrl(u);

  async function computeSha1Hex(text) {
    try {
      if (typeof crypto !== 'undefined' && crypto.subtle && typeof TextEncoder === 'function') {
        const bytes = new TextEncoder().encode(String(text || ''));
        const hashBuf = await crypto.subtle.digest('SHA-1', bytes);
        return Array.from(new Uint8Array(hashBuf), (b) => b.toString(16).padStart(2, '0')).join('');
      }
    } catch (_) {}
    return '';
  }

  const scopedGet = typeof GM_getValue === 'function'
    ? (k, d) => ((typeof k !== 'string' || isLoaderPrivateKey(k)) ? d : GM_getValue(k, d))
    : undefined;
  const scopedSet = typeof GM_setValue === 'function'
    ? (k, v) => { if (typeof k === 'string' && !isLoaderPrivateKey(k)) return GM_setValue(k, v); }
    : undefined;
  const scopedDel = typeof GM_deleteValue === 'function'
    ? (k) => { if (typeof k === 'string' && !isLoaderPrivateKey(k)) return GM_deleteValue(k); }
    : undefined;
  const scopedWatch = typeof GM_addValueChangeListener === 'function'
    ? (k, cb) => ((typeof k !== 'string' || isLoaderPrivateKey(k)) ? 0 : GM_addValueChangeListener(k, cb))
    : undefined;
  const scopedXhr = typeof GM_xmlhttpRequest === 'function'
    ? (details) => {
        const safeUrl = (details && typeof details === 'object') ? resolveAllowedLocalXhrUrl(details.url) : '';
        if (!safeUrl) {
          try { details?.onerror?.(new Error('BLOCKED_NON_LOCAL_XHR')); } catch (_) {}
          return { abort() {} };
        }
        const safeHeaders = {};
        if (details.headers && typeof details.headers === 'object') {
          for (const [hk, hv] of Object.entries(details.headers)) {
            if (typeof hk !== 'string' || typeof hv !== 'string') continue;
            if (hk.toLowerCase() === 'x-edison-loader') continue;
            safeHeaders[hk] = hv;
          }
        }
        const cloned = {
          method: typeof details.method === 'string' ? details.method : 'GET',
          url: safeUrl,
          headers: safeHeaders,
          ...(details.data !== undefined ? { data: details.data } : {}),
          ...(typeof details.timeout === 'number' ? { timeout: details.timeout } : {}),
          ...(typeof details.responseType === 'string' ? { responseType: details.responseType } : {}),
          ...(typeof details.nocache === 'boolean' ? { nocache: details.nocache } : {}),
          ...(typeof details.onload === 'function' ? { onload: details.onload } : {}),
          ...(typeof details.onerror === 'function' ? { onerror: details.onerror } : {}),
          ...(typeof details.ontimeout === 'function' ? { ontimeout: details.ontimeout } : {}),
          ...(typeof details.onabort === 'function' ? { onabort: details.onabort } : {}),
          ...(typeof details.onprogress === 'function' ? { onprogress: details.onprogress } : {})
        };
        return GM_xmlhttpRequest(cloned);
      }
    : undefined;

  function invokeCompiledEdison(fn, syncCfg) {
    return fn(
      scopedGet,
      scopedSet,
      scopedDel,
      scopedWatch,
      scopedXhr,
      pageWin,
      syncCfg || null
    );
  }

  function markRunning(code, meta) {
    runningState.version = String(meta?.version || extractVersion(code, runningState.version || 'latest'));
    if (meta?.sha1) runningState.sha1 = String(meta.sha1).toLowerCase();
    runningState.coreAbi = String(meta?.coreAbi || extractCoreAbi(code, runningState.coreAbi || ''));
    runningState.bootedAt = Date.now();
    clearReloadGuardIfMatched(runningState.sha1);
    if (pendingUpdate && runningState.sha1 && pendingUpdate.meta.sha1 === runningState.sha1) {
      pendingUpdate = null;
    }
  }

  function runEdison(code, syncCfg, meta) {
    if (booted) return;
    let fn;
    try {
      fn = compileViaInlineScript(code);
    } catch (compileErr) {
      compileErr._edisonCompileError = true;
      throw compileErr;
    }
    booted = true;
    markRunning(code, meta);
    try {
      invokeCompiledEdison(fn, syncCfg);
    } catch (runErr) {
      runErr._edisonRuntimeError = true;
      throw runErr;
    }
  }

  function gmFetchAbsolute(fullUrl, headers, timeoutMs) {
    return new Promise((resolve, reject) => {
      if (typeof GM_xmlhttpRequest !== 'function') {
        return reject(new Error('缺少 GM_xmlhttpRequest 權限，請確認載入殼標頭完整'));
      }
      try {
        GM_xmlhttpRequest({
          method: 'GET',
          url: fullUrl,
          headers: headers || {},
          nocache: true,
          timeout: timeoutMs || 3500,
          onload: (res) => {
            const st = Number(res?.status) || 0;
            if (st < 200 || st >= 300) return reject(new Error('HTTP ' + st + (res?.statusText ? (' ' + res.statusText) : '')));
            resolve(String(res.responseText || ''));
          },
          onerror: (res) => {
            const extra = String(res?.error || res?.statusText || '').trim();
            const st = Number(res?.status) || 0;
            const detail = extra || (st ? ('status ' + st) : '');
            const err = new Error('無法連線 ' + fullUrl.split('?')[0].replace(/\/script\/.*$/, '') + (detail ? ('（' + detail + '）') : ''));
            err._networkError = true;
            reject(err);
          },
          ontimeout: () => {
            const err = new Error('連線逾時 ' + fullUrl.split('?')[0].replace(/\/script\/.*$/, ''));
            err._networkError = true;
            reject(err);
          }
        });
      } catch (e) {
        reject(e);
      }
    });
  }

  async function gmFetch(path, timeoutMs) {
    try {
      return await gmFetchAbsolute(activeBaseUrl + path, { 'X-Edison-Loader': '1' }, timeoutMs);
    } catch (primaryErr) {
      if (primaryErr && primaryErr._networkError && altLoopbackUrl) {
        const fallbackBase = activeBaseUrl === BASE_URL ? altLoopbackUrl : BASE_URL;
        try {
          const text = await gmFetchAbsolute(fallbackBase + path, { 'X-Edison-Loader': '1' }, Math.min(timeoutMs || 3500, 3500));
          activeBaseUrl = fallbackBase;
          return text;
        } catch (_) {}
      }
      throw primaryErr;
    }
  }

  async function gmFetchWithRetry(path, timeoutMs, retries) {
    let lastErr;
    const tries = Math.max(1, Number(retries) || 1);
    for (let i = 0; i < tries; i++) {
      try {
        return await gmFetch(path, timeoutMs);
      } catch (err) {
        lastErr = err;
        if (i + 1 < tries) await sleep(350 * (i + 1));
      }
    }
    throw lastErr;
  }

  function readReloadGuard() {
    try {
      const raw = sessionStorage.getItem(RELOAD_GUARD_KEY);
      if (raw) {
        const p = JSON.parse(raw);
        if (p && typeof p === 'object') return { store: 'ss', rec: p };
      }
    } catch (_) {}
    const gmRec = readJson(RELOAD_GUARD_KEY);
    if (gmRec && typeof gmRec === 'object') return { store: 'gm', rec: gmRec };
    return { store: 'none', rec: null };
  }

  function writeReloadGuard(rec) {
    const str = JSON.stringify(rec);
    try {
      sessionStorage.setItem(RELOAD_GUARD_KEY, str);
      return;
    } catch (_) {}
    gmSet(RELOAD_GUARD_KEY, str);
  }

  function clearReloadGuardIfMatched(sha) {
    if (!sha) return;
    const { rec } = readReloadGuard();
    if (rec && String(rec.sha || '').toLowerCase() === String(sha).toLowerCase()) {
      try { sessionStorage.removeItem(RELOAD_GUARD_KEY); } catch (_) {}
      gmDel(RELOAD_GUARD_KEY);
    }
  }

  function verifyCachePersisted(expectedSha, expectedLen) {
    try {
      const m = readJson(META_KEY);
      const c = gmGet(CODE_KEY, '');
      if (!m || typeof c !== 'string') return false;
      if (expectedLen && c.length !== expectedLen) return false;
      if (expectedSha && String(m.sha1 || '').toLowerCase() !== String(expectedSha).toLowerCase()) return false;
      return SCRIPT_INTEGRITY_RE.test(c);
    } catch (_) {
      return false;
    }
  }

  // Smart reload guard: allows up to 2 tries within a 60s window (prevents infinite loops AND prevents permanent lockouts)
  function reloadOnceForSha(sha, msg, expectedLen) {
    const normSha = String(sha || '').toLowerCase();
    if (normSha && !verifyCachePersisted(normSha, expectedLen)) {
      return false;
    }
    const now = Date.now();
    const { rec } = readReloadGuard();
    const sameWindow = !!(rec && String(rec.sha || '').toLowerCase() === normSha && (now - (Number(rec.at) || 0)) < RELOAD_GUARD_WINDOW_MS);
    const tries = sameWindow ? (Number(rec.tries) || 1) : 0;
    if (normSha && tries >= RELOAD_GUARD_MAX_TRIES) {
      return false;
    }
    if (normSha) {
      writeReloadGuard({ sha: normSha, at: now, tries: tries + 1 });
    }
    showBanner({ tone: 'ok', title: '⚡ Edison 本機自動更新', message: msg });
    setTimeout(() => { try { location.reload(); } catch (_) {} }, 350);
    return true;
  }

  // 1) Synchronous 0ms Warm Boot from GM cache at document-start (CSP-safe)
  let cachedCode = gmGet(CODE_KEY, '');
  let cachedMeta = readJson(META_KEY);
  let cachedCfg = readJson(CFG_KEY);

  function persistCache(code, meta) {
    if (typeof code !== 'string' || code.length < 50000 || !SCRIPT_INTEGRITY_RE.test(code)) return false;
    const curDiskMeta = readJson(META_KEY);
    const nextSha = String(meta?.sha1 || '').toLowerCase();
    const sameCodeOnDisk = !!(nextSha && curDiskMeta && String(curDiskMeta.sha1 || '').toLowerCase() === nextSha && Number(curDiskMeta.size) === code.length);
    if (!sameCodeOnDisk) {
      gmSet(CODE_KEY, code);
    }
    if (meta && typeof meta === 'object') {
      const parsedVer = extractVersion(code, '');
      const normalized = {
        version: String(parsedVer || meta.version || 'latest'),
        sha1: nextSha,
        coreAbi: String(extractCoreAbi(code, '') || meta.coreAbi || ''),
        size: code.length,
        updatedAt: Number(meta.updatedAt) || Date.now()
      };
      cachedMeta = normalized;
      if (!sameCodeOnDisk || curDiskMeta?.version !== normalized.version || curDiskMeta?.coreAbi !== normalized.coreAbi) {
        gmSet(META_KEY, JSON.stringify(normalized));
      }
    }
    return true;
  }

  async function tryReadVerifiedGmCache(expectedSha1) {
    const want = String(expectedSha1 || '').toLowerCase();
    if (!want) return '';
    const diskMeta = readJson(META_KEY);
    if (!diskMeta || String(diskMeta.sha1 || '').toLowerCase() !== want) return '';
    const code = gmGet(CODE_KEY, '');
    if (typeof code !== 'string' || code.length < 50000 || !SCRIPT_INTEGRITY_RE.test(code)) return '';
    const actualSha = await computeSha1Hex(code);
    if (actualSha && actualSha !== want) return '';
    cachedMeta = diskMeta;
    return code;
  }

  // Coalesce multi-tab downloads: when 10-30 tabs see a new sha1 simultaneously, only 1 tab fetches & writes 4.9MB
  async function fetchCodeCoalesced(meta, opts) {
    const wantSha = String(meta.sha1 || '').toLowerCase();
    const forceRedownload = !!(opts && opts.forceRedownload);

    if (!forceRedownload && wantSha) {
      const reused = await tryReadVerifiedGmCache(wantSha);
      if (reused) return { code: reused, fromSharedCache: true };

      const lock = readJson(DL_LOCK_KEY);
      if (lock && lock.sha === wantSha && lock.owner !== tabOwnerId && (Date.now() - (Number(lock.at) || 0)) < DL_LOCK_TTL_MS) {
        for (let i = 0; i < 10; i++) {
          await sleep(300 + (i < 3 ? Math.floor(Math.random() * 120) : 0));
          const shared = await tryReadVerifiedGmCache(wantSha);
          if (shared) return { code: shared, fromSharedCache: true };
          const curLock = readJson(DL_LOCK_KEY);
          if (!curLock || curLock.sha !== wantSha || (Date.now() - (Number(curLock.at) || 0)) >= DL_LOCK_TTL_MS) break;
        }
      }
    }

    if (wantSha) {
      gmSet(DL_LOCK_KEY, JSON.stringify({ sha: wantSha, owner: tabOwnerId, at: Date.now() }));
    }
    try {
      const code = await gmFetchWithRetry('/script/latest.js?sha=' + encodeURIComponent(meta.sha1) + '&t=' + Date.now(), 15000, 2);
      if (!code || code.length < 50000 || !SCRIPT_INTEGRITY_RE.test(code)) {
        throw new Error('下載的腳本內容不完整（長度 ' + (code ? code.length : 0) + '）');
      }
      const actualSha = await computeSha1Hex(code);
      if (wantSha && ((!actualSha && typeof crypto !== 'undefined' && crypto.subtle) || (actualSha && actualSha !== wantSha))) {
        throw new Error('腳本 SHA-1 校驗不符（預期 ' + wantSha.slice(0, 8) + '，實得 ' + (actualSha || 'empty').slice(0, 8) + '）');
      }
      const resolvedSha = actualSha || wantSha;
      const nextMeta = {
        version: String(meta.version || extractVersion(code, 'latest')),
        sha1: resolvedSha,
        coreAbi: String(meta.coreAbi || extractCoreAbi(code, '')),
        size: code.length,
        updatedAt: Date.now()
      };
      persistCache(code, nextMeta);
      return { code, actualSha: resolvedSha, meta: nextMeta, fromSharedCache: false };
    } finally {
      try {
        const curLock = readJson(DL_LOCK_KEY);
        if (curLock && curLock.owner === tabOwnerId) gmDel(DL_LOCK_KEY);
      } catch (_) {}
    }
  }

  function applySyncCfg(nextCfg) {
    if (!nextCfg || typeof nextCfg !== 'object') return;
    const prevCfgStr = JSON.stringify(cachedCfg || null);
    const nextCfgStr = JSON.stringify(nextCfg);
    cachedCfg = nextCfg;
    if (prevCfgStr !== nextCfgStr) {
      gmSet(CFG_KEY, nextCfgStr);
      try {
        getR0Ref()?.__L1_localSyncApplyCfg?.(cachedCfg);
      } catch (_) {}
    }
  }

  function checkLoaderSelfUpdate(serverLoaderVer) {
    const remoteVer = String(serverLoaderVer || '').trim();
    if (!remoteVer || remoteVer === LOADER_VERSION || loaderUpdatePromptedVer === remoteVer) return;
    if (compareSemver(remoteVer, LOADER_VERSION) <= 0) return;
    loaderUpdatePromptedVer = remoteVer;
    const installUrl = activeBaseUrl + '/install/loader.user.js?t=' + Date.now();
    showBanner({
      tone: 'warn',
      title: '⬆ 載入殼有新版 v' + remoteVer,
      message: '目前載入殼為 v' + LOADER_VERSION + '。\n點下方按鈕即可由 Tampermonkey 一鍵覆蓋升級至最新載入殼。',
      actions: [
        { label: '⚡ 一鍵升級載入殼', onClick: () => { removeBanner(); try { window.open(installUrl, '_blank', 'noopener'); } catch (_) { location.href = installUrl; } } },
        { label: '✕ 稍後', onClick: removeBanner }
      ]
    });
  }

  function showManualUpdateBanner(nextMeta, canHot, reasonNote) {
    const acts = [];
    if (canHot) {
      acts.push({
        label: '⚡ 免重整熱更新',
        onClick: async () => {
          if (applyingSha) return;
          if (deferredHotTimer) { clearTimeout(deferredHotTimer); deferredHotTimer = 0; }
          removeBanner();
          const tgtSha = String(nextMeta.sha1 || '').toLowerCase();
          applyingSha = tgtSha || 'manual';
          try {
            const code = await tryReadVerifiedGmCache(tgtSha);
            if (!code) {
              showBanner({ tone: 'warn', title: '⚠ 快取已過期', message: '正在重新檢查本機最新腳本…', autoHideMs: 4000 });
              checkAndSync({ forceManual: true });
              return;
            }
            const rt = pageWin[ACTIVE_RT_SYM];
            const r = await rt.hotUpdate({ codeOverride: code, metaOverride: nextMeta, _loaderCap: HOT_UPDATE_CAP, force: true, via: 'local-loader-banner' });
            if (r && (r.swapped || r.ok)) {
              markRunning(code, nextMeta);
              pendingUpdate = null;
            } else if (r && !r.swapped && !r.ok) {
              showBanner({ tone: 'warn', title: '⚠ 熱更新未套用', message: r.detail || '請改用重整套用', actions: [{ label: '↻ 立即重整', onClick: () => { try { location.reload(); } catch (_) {} } }, { label: '✕ 關閉', onClick: removeBanner }] });
            }
          } catch (e) {
            showBanner({ tone: 'err', title: '✗ 熱更新異常', message: String(e?.message || e), autoHideMs: 8000 });
          } finally {
            if (applyingSha === (tgtSha || 'manual')) applyingSha = '';
          }
        }
      });
    }
    acts.push({ label: '↻ 立即重整套用', onClick: () => { try { location.reload(); } catch (_) {} } });
    acts.push({ label: '✕ 稍後再說', onClick: removeBanner });
    showBanner({
      tone: 'ok',
      title: '✨ 已就緒新版 Edison v' + nextMeta.version,
      message: reasonNote || (canHot
        ? '可點「⚡ 免重整熱更新」秒速套用（不斷線、不重登）。'
        : '此版本含底層核心變更，按 F5 或點下方按鈕即可切換至最新版。'),
      actions: acts
    });
  }

  // Guaranteed update application for a running tab (never pins 10.8MB code string in pendingUpdate/banner closures!)
  async function applyUpdateToRunningTab(code, nextMeta, opts) {
    const targetSha = String(nextMeta.sha1 || '').toLowerCase();
    if (!targetSha || runningState.sha1 === targetSha) return { ok: true, skipped: true };
    if (applyingSha) {
      pendingUpdate = { meta: nextMeta };
      return { ok: false, busy: true };
    }
    if (deferredHotTimer) { clearTimeout(deferredHotTimer); deferredHotTimer = 0; }
    applyingSha = targetSha;
    pendingUpdate = { meta: nextMeta };
    try {
      let liveCode = typeof code === 'string' && code.length > 50000 ? code : await tryReadVerifiedGmCache(targetSha);
      if (!liveCode) return { ok: false, missingCache: true };
      const __r0Ref = getR0Ref();
      const inWorld = !!(__r0Ref && __r0Ref.G && __r0Ref.G.inWorld);
      if (!inWorld) {
        if (!reloadOnceForSha(targetSha, '✨ 偵測到本機新版 Edison v' + nextMeta.version + '，自動重整套用中…', liveCode.length)) {
          showManualUpdateBanner(nextMeta, false, '新版 v' + nextMeta.version + ' 已寫入快取，請按 F5 重整完成套用。');
        }
        return { ok: true, reloading: true };
      }

      const rt = pageWin[ACTIVE_RT_SYM];
      const cSlot = getCoreSlot();
      const newAbi = nextMeta.coreAbi || extractCoreAbi(liveCode, '');
      const canHot = !!(rt && typeof rt.hotUpdate === 'function' && cSlot && newAbi && cSlot.coreAbi === newAbi);
      const autoHot = readPrefs().autoHotUpdate !== false;

      if (canHot && autoHot && !opts?.bannerOnly) {
        if (isActivelyInPk()) {
          // Defer auto hot-update until PK finishes, and keep a persistent banner visible (without retaining 10.8MB code)
          liveCode = '';
          showManualUpdateBanner(nextMeta, true, '目前處於 PK／手動操作中，已暫緩自動熱更新；結束後會自動套用，也可隨時手動點選。');
          if (!deferredHotTimer) {
            deferredHotTimer = setTimeout(() => {
              deferredHotTimer = 0;
              if (pendingUpdate && runningState.sha1 !== pendingUpdate.meta.sha1) {
                applyUpdateToRunningTab('', pendingUpdate.meta, {});
              }
            }, 8000);
          }
          return { ok: true, deferred: true };
        }
        // Small anti-herd jitter when propagated across 10-30 tabs simultaneously
        if (opts?.staggerMs > 0) await sleep(opts.staggerMs);
        if (runningState.sha1 === targetSha) return { ok: true, skipped: true };
        if (pendingUpdate && String(pendingUpdate.meta?.sha1 || '').toLowerCase() !== targetSha) return { ok: true, skipped: true };
        if (runningState.version && nextMeta.version && compareSemver(nextMeta.version, runningState.version) < 0) return { ok: true, skipped: true };
        try {
          const r = await rt.hotUpdate({ codeOverride: liveCode, metaOverride: nextMeta, _loaderCap: HOT_UPDATE_CAP, force: true, via: opts?.via || 'local-loader-auto' });
          if (r && (r.swapped || r.ok)) {
            markRunning(liveCode, nextMeta);
            pendingUpdate = null;
            showBanner({
              tone: 'ok',
              title: '⚡ 已自動免重整更新至 v' + nextMeta.version,
              message: '不斷線即時套用完成（#' + targetSha.slice(0, 8) + '）。',
              autoHideMs: 5000
            });
            return { ok: true, swapped: true };
          }
        } catch (e) {
          console.warn('[Edison Loader] 自動免重整熱更新失敗，改顯示手動橫幅：', e);
        }
      }

      liveCode = '';
      showManualUpdateBanner(nextMeta, canHot);
      return { ok: true, prompted: true };
    } finally {
      if (applyingSha === targetSha) applyingSha = '';
      const queued = pendingUpdate;
      const queuedSha = String(queued?.meta?.sha1 || '').toLowerCase();
      if (!applyingSha && queued && queuedSha && queuedSha !== targetSha && queuedSha !== runningState.sha1) {
        setTimeout(() => {
          if (!applyingSha && pendingUpdate && String(pendingUpdate.meta?.sha1 || '').toLowerCase() === queuedSha && queuedSha !== runningState.sha1) {
            applyUpdateToRunningTab('', pendingUpdate.meta, {}).catch(() => {});
          }
        }, 50);
      }
    }
  }

  async function fetchFromGithubBackup(opts) {
    const code = await gmFetchAbsolute(GITHUB_FALLBACK_URL + '?t=' + Date.now(), {}, 20000);
    if (!code || code.length < 50000 || !SCRIPT_INTEGRITY_RE.test(code)) {
      throw new Error('GitHub 備援腳本內容不完整（長度 ' + (code ? code.length : 0) + '）');
    }
    const sha1 = await computeSha1Hex(code);
    const meta = {
      version: extractVersion(code, 'latest'),
      sha1: sha1 || ('gh-' + code.length),
      coreAbi: extractCoreAbi(code, ''),
      size: code.length,
      updatedAt: Date.now()
    };
    persistCache(code, meta);
    if (opts && opts.returnCodeOnly) {
      return { ok: true, code, version: meta.version, sha1: meta.sha1, coreAbi: meta.coreAbi };
    }
    if (!booted) {
      removeBanner();
      const mainAlreadyInDom = !!(document.querySelector && document.querySelector('script[src*="/js/main"]'));
      if (document.readyState === 'loading' && !mainAlreadyInDom) {
        runEdison(code, cachedCfg, meta);
      } else if (!reloadOnceForSha(meta.sha1, '✓ 已從 GitHub 備援載入 Edison v' + meta.version + '，自動重整套用核心補丁…', code.length)) {
        runEdison(code, cachedCfg, meta);
      }
    } else {
      await applyUpdateToRunningTab(code, meta, { via: 'local-loader-gh-backup' });
    }
    return { ok: true, version: meta.version, sha1: meta.sha1 };
  }

  // Cross-tab instant update propagation: when another tab caches a newer version, apply it locally with 0 HTTP traffic!
  if (typeof GM_addValueChangeListener === 'function') {
    try {
      GM_addValueChangeListener(META_KEY, async (_k, _o, newVal, remote) => {
        if (!remote || !newVal) return;
        try {
          const parsed = typeof newVal === 'string' ? JSON.parse(newVal) : newVal;
          if (!parsed || typeof parsed !== 'object' || !parsed.sha1) return;
          cachedMeta = parsed;
          const newSha = String(parsed.sha1).toLowerCase();
          if (!booted || !newSha || newSha === runningState.sha1) return;
          if (runningState.version && parsed.version && compareSemver(parsed.version, runningState.version) < 0) return;
          // Stagger BEFORE reading/hashing 5.4MB from GM storage to prevent 30-tab simultaneous ~465MB RAM spike
          const staggerMs = 400 + Math.floor(Math.random() * 2400);
          await sleep(staggerMs);
          if (!booted || runningState.sha1 === newSha) return;
          const sharedCode = await tryReadVerifiedGmCache(newSha);
          if (!sharedCode) return;
          await applyUpdateToRunningTab(sharedCode, {
            version: String(parsed.version || extractVersion(sharedCode, 'latest')),
            sha1: newSha,
            coreAbi: String(parsed.coreAbi || extractCoreAbi(sharedCode, '')),
            size: sharedCode.length,
            updatedAt: Number(parsed.updatedAt) || Date.now()
          }, { staggerMs: 0, via: 'local-loader-cross-tab' });
        } catch (_) {}
      });
      GM_addValueChangeListener(CFG_KEY, (_k, _o, newVal, remote) => {
        if (!remote || !newVal) return;
        try {
          const parsed = typeof newVal === 'string' ? JSON.parse(newVal) : newVal;
          if (parsed && typeof parsed === 'object') {
            cachedCfg = parsed;
            getR0Ref()?.__L1_localSyncApplyCfg?.(cachedCfg);
          }
        } catch (_) {}
      });
    } catch (_) {}
  }

  try {
    Object.defineProperty(pageWin, LOADER_API_SYM, {
      value: Object.freeze({
        loader: 'local',
        version: LOADER_VERSION,
        verifyHotCap: (cap) => typeof cap === 'string' && cap === HOT_UPDATE_CAP,
        compile: compileViaInlineScript,
        invokeCompiled: (fn, syncCfg) => invokeCompiledEdison(fn, syncCfg || cachedCfg),
        notifyRunning: (info) => {
          if (!info || typeof info !== 'object') return;
          if (info.version) runningState.version = String(info.version);
          if (info.sha1) runningState.sha1 = String(info.sha1).toLowerCase();
          if (info.coreAbi) runningState.coreAbi = String(info.coreAbi);
          runningState.bootedAt = Date.now();
          clearReloadGuardIfMatched(runningState.sha1);
        },
        saveCache: (code, meta) => {
          persistCache(code, meta);
        },
        clearCache: () => {
          cachedMeta = null;
          gmDel(CODE_KEY);
          gmDel(META_KEY);
          gmDel(DL_LOCK_KEY);
        },
        info: () => ({
          loader: 'local',
          version: LOADER_VERSION,
          baseUrl: activeBaseUrl,
          booted,
          runningVersion: runningState.version,
          runningSha1: runningState.sha1,
          cachedVersion: cachedMeta?.version || '',
          cachedSha1: cachedMeta?.sha1 || '',
          cachedSize: Number(cachedMeta?.size) || 0,
          autoHotUpdate: readPrefs().autoHotUpdate,
          lastSyncOkAt
        }),
        fetchGithubBackup: fetchFromGithubBackup,
        fetchLatest: async (opts) => {
          const metaRaw = await gmFetchWithRetry('/script/meta?t=' + Date.now(), 4500, 2);
          const meta = JSON.parse(metaRaw);
          if (!meta || meta.ok !== true || !meta.sha1) return { ok: false, error: '伺服器回傳格式無效' };
          applySyncCfg(meta.syncCfg);
          const { code, actualSha: coalescedSha, fromSharedCache } = await fetchCodeCoalesced(meta, { forceRedownload: !!(opts && opts.forceRedownload) });
          const actualSha = coalescedSha || (await computeSha1Hex(code)) || String(meta.sha1).toLowerCase();
          const resultMeta = {
            version: String(meta.version || extractVersion(code, 'latest')),
            sha1: actualSha,
            coreAbi: String(meta.coreAbi || extractCoreAbi(code, '')),
            size: code.length,
            syncCfg: meta.syncCfg || cachedCfg || null
          };
          if (fromSharedCache) cachedMeta = resultMeta;
          return { ok: true, code, meta: resultMeta };
        },
        hotUpdate: (opts) => {
          const rt = pageWin[ACTIVE_RT_SYM];
          if (!rt || typeof rt.hotUpdate !== 'function') {
            return Promise.resolve({ ok: false, needsReload: true, detail: '目前腳本版本尚未支援免重整熱更新' });
          }
          return rt.hotUpdate(opts || {});
        }
      }),
      configurable: false,
      enumerable: false,
      writable: false
    });
  } catch (_) {}

  function tryWarmBoot(code) {
    if (booted) return true;
    const warmMeta = {
      version: cachedMeta?.version || extractVersion(code, 'latest'),
      sha1: (cachedMeta && Number(cachedMeta.size) === code.length) ? String(cachedMeta.sha1 || '').toLowerCase() : '',
      coreAbi: cachedMeta?.coreAbi || extractCoreAbi(code, '')
    };
    try {
      runEdison(code, cachedCfg, warmMeta);
      // If cachedMeta lacked a verified sha1 (legacy cache), compute asynchronously so runningState.sha1 is exact
      if (!runningState.sha1) {
        computeSha1Hex(code).then((s) => { if (s && !runningState.sha1) runningState.sha1 = s; }).catch(() => {});
      }
      return true;
    } catch (err) {
      if (err && err._edisonCompileError) {
        console.error('[Edison Loader] 快取編譯失敗，清除快取並重新下載：', err);
        cachedMeta = null;
        runningState.sha1 = '';
        runningState.version = '';
        gmSet(CODE_KEY, '');
        gmSet(META_KEY, '');
        showBanner({
          tone: 'err',
          title: '⚠ Edison 快取語法異常，正在重新同步…',
          message: String(err?.message || err)
        });
      } else {
        console.error('[Edison Loader] 執行期錯誤（保留快取以防重複執行）：', err);
      }
      return false;
    }
  }

  if (typeof cachedCode === 'string' && cachedCode.length > 50000 && SCRIPT_INTEGRITY_RE.test(cachedCode)) {
    if (document.documentElement || document.head || document.body) {
      const bootSrc = cachedCode;
      cachedCode = '';
      tryWarmBoot(bootSrc);
    } else if (typeof MutationObserver === 'function') {
      const domObs = new MutationObserver(() => {
        if (booted) { cachedCode = ''; try { domObs.disconnect(); } catch (_) {} return; }
        if (document.documentElement || document.head || document.body) {
          try { domObs.disconnect(); } catch (_) {}
          const bootSrc = cachedCode;
          cachedCode = '';
          tryWarmBoot(bootSrc);
        }
      });
      try { domObs.observe(document, { childList: true }); } catch (_) {}
      setTimeout(() => {
        try { domObs.disconnect(); } catch (_) {}
        if (!booted && (document.documentElement || document.head || document.body)) {
          const bootSrc = cachedCode;
          cachedCode = '';
          tryWarmBoot(bootSrc);
        }
      }, 0);
    }
  }

  // 2) Live sync check against local server (127.0.0.1:38945)
  let checking = false;
  async function checkAndSync(opts) {
    opts = opts || {};
    if (checking) return { ok: false, busy: true, error: '同步中，請稍候' };
    checking = true;
    lastSyncCheckAt = Date.now();
    try {
      const metaRaw = await gmFetch('/script/meta?t=' + Date.now(), opts.forceManual ? 4500 : 3000);
      const meta = JSON.parse(metaRaw);
      if (!meta || meta.ok !== true || !meta.sha1) throw new Error('伺服器回傳格式無效');

      lastSyncOkAt = Date.now();
      bootedRetryFailCount = 0;
      if (bootedRetryTimer) { clearTimeout(bootedRetryTimer); bootedRetryTimer = 0; }
      applySyncCfg(meta.syncCfg);
      if (meta.loaderVersion) checkLoaderSelfUpdate(meta.loaderVersion);

      const targetSha = String(meta.sha1).toLowerCase();
      const targetVer = String(meta.version || 'latest');
      // Compare against THIS tab's actual runningState.sha1 (never the shared cachedMeta!)
      if (booted && !opts.forceRedownload && runningState.sha1 && runningState.sha1 === targetSha) {
        removeBanner();
        if (opts.forceManual) {
          showBanner({
            tone: 'ok',
            title: '✓ 本機腳本已是最新版',
            message: '版本：v' + (runningState.version || targetVer) + '\nSHA-1：#' + targetSha.slice(0, 8) + ' · 載入殼：' + LOADER_VERSION,
            autoHideMs: 4500
          });
        }
        return { ok: true, updated: false, version: runningState.version || targetVer, sha1: targetSha };
      }

      // Guard against accidental downgrade when running a newer version (unless explicit forceRedownload)
      if (booted && !opts.forceRedownload && runningState.version && targetVer && compareSemver(targetVer, runningState.version) < 0) {
        return { ok: true, updated: false, skippedDowngrade: true, version: runningState.version, sha1: runningState.sha1 };
      }

      const { code, actualSha: coalescedSha, meta: coalescedMeta, fromSharedCache } = await fetchCodeCoalesced(meta, { forceRedownload: !!opts.forceRedownload });
      const actualSha = coalescedSha || (await computeSha1Hex(code)) || targetSha;
      const nextMeta = coalescedMeta || {
        version: String(meta.version || extractVersion(code, 'latest')),
        sha1: actualSha,
        coreAbi: String(meta.coreAbi || extractCoreAbi(code, '')),
        size: code.length,
        updatedAt: Date.now()
      };
      if (fromSharedCache) cachedMeta = nextMeta;

      if (!booted) {
        removeBanner();
        const mainAlreadyInDom = !!(document.querySelector && document.querySelector('script[src*="/js/main"]'));
        if (document.readyState === 'loading' && !mainAlreadyInDom) {
          try {
            runEdison(code, cachedCfg, nextMeta);
            setTimeout(() => {
              const __r0Ref = getR0Ref();
              const coreOk = !!(__r0Ref && __r0Ref.__L1_edisonCoreBoot);
              const hasMain = !!(document.querySelector && document.querySelector('script[src*="/js/main"]'));
              if (!coreOk && hasMain) {
                reloadOnceForSha(nextMeta.sha1, '已同步 Edison v' + nextMeta.version + '，自動重整以接管遊戲核心…', code.length);
              }
            }, 2200);
          } catch (runErr) {
            console.error('[Edison Loader] 執行失敗：', runErr);
            showBanner({
              tone: 'err',
              title: '⚠ Edison 載入殼執行失敗',
              message: String(runErr?.message || runErr)
            });
          }
        } else {
          if (!reloadOnceForSha(nextMeta.sha1, '✓ 已從本機同步 Edison v' + nextMeta.version + '，自動重整套用核心補丁…', code.length)) {
            try { runEdison(code, cachedCfg, nextMeta); } catch (e) { console.error('[Edison Loader]', e); }
          }
        }
      } else {
        await applyUpdateToRunningTab(code, nextMeta, {
          staggerMs: opts.forceManual ? 0 : (fromSharedCache ? (300 + Math.floor(Math.random() * 1500)) : 0),
          via: opts.forceManual ? 'local-loader-manual' : 'local-loader-auto'
        });
      }
      return { ok: true, updated: true, version: nextMeta.version, sha1: actualSha, fromSharedCache };
    } catch (err) {
      const detail = String(err?.message || err);
      if (!booted) {
        retryFailCount++;
        if (!userDismissedBanner) {
          showBanner({
            tone: 'warn',
            title: '⚠ Edison 自動載入殼：未連上本機服務',
            message:
              '原因：' + detail +
              '\n\n常見原因：\n1. 本機同步服務未啟動：請執行 E:\\edisonProject\\edison-local-sync\\啟動同步服務.bat（或 背景靜默啟動.vbs）\n2. Chrome「區域網路存取」或 Tampermonkey「@connect 127.0.0.1」被封鎖（請允許連線 127.0.0.1）\n3. 若此電腦未跑本機服務，可直接點「🐙 GitHub 備援」。',
            actions: [
              { label: '↻ 立即重試', onClick: () => { userDismissedBanner = false; retryFailCount = 0; checkAndSync({ forceManual: true }); } },
              {
                label: '🐙 GitHub 備援',
                onClick: async () => {
                  showBanner({ tone: 'ok', title: '🐙 正在從 GitHub 備援下載…', message: '下載最新 Edison 修改器中，請稍候…' });
                  try {
                    await fetchFromGithubBackup();
                  } catch (ghErr) {
                    showBanner({
                      tone: 'err',
                      title: '✗ GitHub 備援載入失敗',
                      message: String(ghErr?.message || ghErr),
                      actions: [
                        { label: '↻ 重試本機', onClick: () => checkAndSync({ forceManual: true }) },
                        { label: '✕ 關閉', onClick: hideBannerOnly }
                      ]
                    });
                  }
                }
              },
              { label: '✕ 隱藏', onClick: hideBannerOnly }
            ]
          });
        }
        if (!retryTimer) {
          const delayMs = retryFailCount <= 2 ? 3000 : (retryFailCount <= 5 ? 10000 : 30000);
          retryTimer = setTimeout(() => {
            retryTimer = 0;
            if (booted) { removeBanner(); return; }
            if (document.hidden) return;
            checkAndSync();
          }, delayMs);
        }
      } else {
        if (opts.forceManual) {
          showBanner({
            tone: 'warn',
            title: '⚠ 無法連線本機同步服務',
            message: '原因：' + detail + '\n目前繼續以本機快取版本運作。',
            autoHideMs: 8000,
            actions: [
              { label: '↻ 重試', onClick: () => checkAndSync({ forceManual: true }) },
              { label: '✕ 關閉', onClick: removeBanner }
            ]
          });
        } else if (!lastSyncOkAt && bootedRetryFailCount < 5 && !bootedRetryTimer) {
          bootedRetryFailCount++;
          const waitMs = Math.min(60000, 10000 * bootedRetryFailCount);
          bootedRetryTimer = setTimeout(() => {
            bootedRetryTimer = 0;
            if (!document.hidden && !checking) checkAndSync();
          }, waitMs);
        }
      }
      return { ok: false, error: detail };
    } finally {
      checking = false;
    }
  }

  document.addEventListener('visibilitychange', () => {
    if (document.hidden || checking) return;
    if (!booted) {
      checkAndSync();
    } else if (!lastSyncOkAt || (Date.now() - lastSyncCheckAt) >= FOCUS_RECHECK_MIN_MS) {
      checkAndSync();
    }
  });

  // Periodic lightweight 300B /script/meta check so long-running tabs never miss a local update
  if (typeof setInterval === 'function') {
    periodicTimer = setInterval(() => {
      if (document.hidden || checking) return;
      if ((Date.now() - lastSyncCheckAt) < (PERIODIC_CHECK_MS - 5000)) return;
      checkAndSync();
    }, PERIODIC_CHECK_MS);
  }

  if (typeof GM_registerMenuCommand === 'function') {
    try {
      GM_registerMenuCommand('⚡ 免重整熱更新 (不斷線)', async () => {
        const rt = pageWin[ACTIVE_RT_SYM];
        if (rt && typeof rt.hotUpdate === 'function') {
          try {
            const r = await rt.hotUpdate({ force: true, via: 'local-menu' });
            if (r && (r.swapped || r.ok) && cachedMeta?.sha1) {
              markRunning('', cachedMeta);
            }
            if (r && !r.swapped && !r.skipped) {
              showBanner({ tone: r.ok ? 'ok' : 'warn', title: r.ok ? '⚡ 熱更新狀態' : '⚠ 熱更新未套用', message: r.detail || r.error || '請稍後再試', autoHideMs: 7000 });
            }
          } catch (e) {
            showBanner({ tone: 'err', title: '✗ 熱更新失敗', message: String(e?.message || e), autoHideMs: 8000 });
          }
        } else {
          checkAndSync({ forceManual: true });
        }
      });
      GM_registerMenuCommand('🔄 立即檢查本機腳本更新', () => {
        checkAndSync({ forceManual: true });
      });
      GM_registerMenuCommand('⚙ 切換「遊戲中自動免重整熱更新」', () => {
        const next = savePrefs({ autoHotUpdate: !readPrefs().autoHotUpdate });
        showBanner({
          tone: 'ok',
          title: '⚙ 載入殼自動熱更新設定',
          message: '遊戲中偵測新版時自動免重整熱更新：' + (next.autoHotUpdate ? '已開啟（推薦）' : '已關閉（僅顯示提示橫幅）'),
          autoHideMs: 4500
        });
      });
      GM_registerMenuCommand('📊 檢視載入殼狀態 / 版本', () => {
        const rt = pageWin[ACTIVE_RT_SYM];
        const liveVer = (rt && typeof rt.info === 'function' ? rt.info()?.version : '') || runningState.version || cachedMeta?.version || '尚未載入';
        const kb = cachedMeta?.size ? (Math.round(cachedMeta.size / 102.4) / 10) + ' KB' : '0 KB';
        showBanner({
          tone: booted ? 'ok' : 'warn',
          title: '📊 Edison 本機載入殼狀態',
          message:
            '載入殼版本：' + LOADER_VERSION +
            '\n目前執行：v' + liveVer + '（#' + (runningState.sha1 || '—').slice(0, 10) + '）' +
            '\n快取版本：v' + (cachedMeta?.version || '—') + '（' + kb + ' · #' + (cachedMeta?.sha1 || '—').slice(0, 10) + '）' +
            '\n自動熱更新：' + (readPrefs().autoHotUpdate ? '開啟' : '關閉') +
            '\n同步位址：' + activeBaseUrl +
            '\n上次連線：' + (lastSyncOkAt ? new Date(lastSyncOkAt).toLocaleTimeString() : '尚未成功'),
          autoHideMs: 10000,
          actions: [
            { label: '🔄 檢查更新', onClick: () => checkAndSync({ forceManual: true }) },
            { label: '✕ 關閉', onClick: removeBanner }
          ]
        });
      });
      GM_registerMenuCommand('🐙 從 GitHub 備援載入最新腳本', async () => {
        showBanner({ tone: 'ok', title: '🐙 正在從 GitHub 備援下載…', message: '下載最新 Edison 修改器中，請稍候…' });
        try {
          await fetchFromGithubBackup();
        } catch (ghErr) {
          showBanner({ tone: 'err', title: '✗ GitHub 備援載入失敗', message: String(ghErr?.message || ghErr), autoHideMs: 8000 });
        }
      });
      GM_registerMenuCommand('🗑 清除快取並重新從本機下載', () => {
        cachedMeta = null;
        gmDel(CODE_KEY);
        gmDel(META_KEY);
        gmDel(DL_LOCK_KEY);
        checkAndSync({ forceManual: true, forceRedownload: true });
      });
    } catch (_) {}
  }

  checkAndSync();
})();
