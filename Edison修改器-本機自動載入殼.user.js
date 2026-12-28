// ==UserScript==
// @name         Edison修改器
// @namespace    https://webl1.com/
// @version      7.2.12-local-loader-v8
// @description  自動載入本機最新 Edison 修改器＋本機硬碟角色檔／加密登入密碼雙向同步（免 file:// 權限、相容無 unsafe-eval CSP、0ms 快取秒開、多分頁下載去重、localhost/GitHub 備援、SHA-1 校驗與⚡免重整熱更新）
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

  const LOADER_VERSION = '7.2.12-local-loader-v8';
  const BASE_URL = (typeof __EDISON_LOADER_URL === 'string' && __EDISON_LOADER_URL)
    ? __EDISON_LOADER_URL.replace(/\/+$/, '')
    : 'http://127.0.0.1:38945';
  const GITHUB_FALLBACK_URL = 'https://raw.githubusercontent.com/nick1122/edison-project/main/Edison%E4%BF%AE%E6%94%B9%E5%99%A8-latest.user.js';
  let activeBaseUrl = BASE_URL;
  const altLoopbackUrl = (() => {
    try {
      const u = new URL(BASE_URL);
      if (u.hostname === '127.0.0.1') { u.hostname = 'localhost'; return u.toString().replace(/\/+$/, ''); }
      if (u.hostname === 'localhost') { u.hostname = '127.0.0.1'; return u.toString().replace(/\/+$/, ''); }
    } catch (_) {}
    return '';
  })();
  const CODE_KEY = '__edison_loader_code_v2';
  const META_KEY = '__edison_loader_meta_v2';
  const CFG_KEY = '__edison_loader_cfg_v2';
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
  const FOCUS_RECHECK_MIN_MS = 300000;
  const pageWin = typeof unsafeWindow !== 'undefined' ? unsafeWindow : window;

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
  const extractVersion = (code, fallback) => {
    const m = /EDISON_VERSION\s*=\s*['"]([^'"]+)['"]/.exec(String(code || ''));
    return m ? m[1] : String(fallback || 'latest');
  };
  const extractCoreAbi = (code, fallback) => {
    const m = /EDISON_CORE_ABI\s*=\s*['"]([^'"]+)['"]/.exec(String(code || ''));
    return m ? m[1] : String(fallback || '');
  };
  const getR0Ref = () => pageWin[RT_STATE_SYM] || pageWin.__edisonR0 || null;
  const getCoreSlot = () => {
    const r0 = getR0Ref();
    return pageWin[CORE_ARGS_SYM] || (r0 && r0[CORE_ARGS_SYM]) || null;
  };

  let bannerHost = null;
  let bannerRoot = null;
  let retryTimer = 0;
  let bootedRetryTimer = 0;
  let hideTimer = 0;
  let retryFailCount = 0;
  let bootedRetryFailCount = 0;
  let userDismissedBanner = false;
  let booted = false;
  let lastSyncOkAt = 0;
  let lastSyncCheckAt = 0;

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
      wrap.style.cssText = 'width:320px;max-width:calc(100vw - 24px);padding:10px 12px;border-radius:10px;border:1px solid ' + borderCol +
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
        bar.style.cssText = 'display:flex;gap:6px;margin-top:8px;';
        for (const act of opts.actions) {
          const btn = document.createElement('button');
          btn.type = 'button';
          btn.textContent = act.label;
          btn.style.cssText = 'flex:1;padding:5px 8px;border-radius:6px;border:1px solid ' + borderCol +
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

    // 1) Primary zero-window-property CustomEvent handshake (synchronous)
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

    // 2) Fallback: transient non-enumerable slot immediately deleted in same synchronous tick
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

  const isAllowedLocalXhrUrl = (u) => {
    try {
      const parsed = new URL(String(u || ''), BASE_URL);
      return (parsed.protocol === 'http:' || parsed.protocol === 'https:') &&
        (parsed.hostname === '127.0.0.1' || parsed.hostname === 'localhost' || parsed.hostname === '[::1]');
    } catch (_) { return false; }
  };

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
    ? (k, d) => (isLoaderPrivateKey(k) ? d : GM_getValue(k, d))
    : undefined;
  const scopedSet = typeof GM_setValue === 'function'
    ? (k, v) => { if (!isLoaderPrivateKey(k)) return GM_setValue(k, v); }
    : undefined;
  const scopedDel = typeof GM_deleteValue === 'function'
    ? (k) => { if (!isLoaderPrivateKey(k)) return GM_deleteValue(k); }
    : undefined;
  const scopedWatch = typeof GM_addValueChangeListener === 'function'
    ? (k, cb) => (isLoaderPrivateKey(k) ? 0 : GM_addValueChangeListener(k, cb))
    : undefined;
  const scopedXhr = typeof GM_xmlhttpRequest === 'function'
    ? (details) => {
        if (!details || typeof details !== 'object' || !isAllowedLocalXhrUrl(details.url)) {
          try { details?.onerror?.(new Error('BLOCKED_NON_LOCAL_XHR')); } catch (_) {}
          return { abort() {} };
        }
        return GM_xmlhttpRequest(details);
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

  function runEdison(code, syncCfg) {
    if (booted) return;
    let fn;
    try {
      fn = compileViaInlineScript(code);
    } catch (compileErr) {
      compileErr._edisonCompileError = true;
      throw compileErr;
    }
    booted = true;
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

  async function fetchFromGithubBackup() {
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
    if (!booted) {
      removeBanner();
      const mainAlreadyInDom = !!(document.querySelector && document.querySelector('script[src*="/js/main"]'));
      if (document.readyState === 'loading' && !mainAlreadyInDom) {
        runEdison(code, cachedCfg);
        runningSha1 = meta.sha1;
      } else if (!reloadOnceForSha(meta.sha1, '✓ 已從 GitHub 備援載入 Edison v' + meta.version + '，自動重整套用核心補丁…')) {
        runEdison(code, cachedCfg);
        runningSha1 = meta.sha1;
      }
    } else {
      showBanner({
        tone: 'ok',
        title: '🐙 已從 GitHub 備援更新快取 v' + meta.version,
        message: '已寫入本機快取，按 F5 或點下方按鈕即可套用。',
        autoHideMs: 12000,
        actions: [
          { label: '↻ 立即重整', onClick: () => { try { location.reload(); } catch (_) {} } },
          { label: '✕ 關閉', onClick: removeBanner }
        ]
      });
    }
    return { ok: true, version: meta.version, sha1: meta.sha1 };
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

  function reloadOnceForSha(sha, msg) {
    let lastSha = '';
    let ssOk = false;
    try { lastSha = sessionStorage.getItem(RELOAD_GUARD_KEY) || ''; ssOk = true; } catch (_) {}
    if (!ssOk) {
      const rec = readJson(RELOAD_GUARD_KEY);
      if (rec && rec.sha === sha && (Date.now() - (Number(rec.at) || 0)) < 120000) lastSha = rec.sha;
    }
    if (sha && lastSha === sha) return false;
    if (ssOk) {
      try { if (sha) sessionStorage.setItem(RELOAD_GUARD_KEY, sha); } catch (_) {}
    } else if (sha) {
      gmSet(RELOAD_GUARD_KEY, JSON.stringify({ sha, at: Date.now() }));
    }
    showBanner({ tone: 'ok', title: '⚡ Edison 本機自動更新', message: msg });
    setTimeout(() => { try { location.reload(); } catch (_) {} }, 350);
    return true;
  }

  // 1) Synchronous 0ms Warm Boot from GM cache at document-start (CSP-safe)
  const cachedCode = gmGet(CODE_KEY, '');
  let cachedMeta = readJson(META_KEY);
  let cachedCfg = readJson(CFG_KEY);
  let runningSha1 = (cachedMeta && typeof cachedMeta.sha1 === 'string') ? cachedMeta.sha1.toLowerCase() : '';

  function persistCache(code, meta) {
    if (typeof code !== 'string' || code.length < 50000 || !SCRIPT_INTEGRITY_RE.test(code)) return false;
    const curDiskMeta = readJson(META_KEY);
    const nextSha = String(meta?.sha1 || '').toLowerCase();
    const sameCodeOnDisk = !!(nextSha && curDiskMeta && String(curDiskMeta.sha1 || '').toLowerCase() === nextSha && Number(curDiskMeta.size) === code.length);
    if (!sameCodeOnDisk) {
      gmSet(CODE_KEY, code);
    }
    if (meta && typeof meta === 'object') {
      const normalized = {
        version: String(meta.version || extractVersion(code, 'latest')),
        sha1: nextSha,
        coreAbi: String(meta.coreAbi || extractCoreAbi(code, '')),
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
      if (actualSha && wantSha && actualSha !== wantSha) {
        throw new Error('腳本 SHA-1 校驗不符（預期 ' + wantSha.slice(0, 8) + '，實得 ' + actualSha.slice(0, 8) + '）');
      }
      return { code, fromSharedCache: false };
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

  // Keep cross-tab metadata fresh without forcing redundant downloads
  if (typeof GM_addValueChangeListener === 'function') {
    try {
      GM_addValueChangeListener(META_KEY, (_k, _o, newVal, remote) => {
        if (!remote || !newVal) return;
        try {
          const parsed = typeof newVal === 'string' ? JSON.parse(newVal) : newVal;
          if (parsed && typeof parsed === 'object' && parsed.sha1) cachedMeta = parsed;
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
      value: {
        loader: 'local',
        version: LOADER_VERSION,
        compile: compileViaInlineScript,
        invokeCompiled: (fn, syncCfg) => invokeCompiledEdison(fn, syncCfg || cachedCfg),
        saveCache: (code, meta) => {
          if (persistCache(code, meta)) {
            if (meta?.sha1) runningSha1 = String(meta.sha1).toLowerCase();
          }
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
          runningSha1,
          cachedVersion: cachedMeta?.version || '',
          cachedSha1: cachedMeta?.sha1 || '',
          cachedSize: Number(cachedMeta?.size) || 0,
          lastSyncOkAt
        }),
        fetchGithubBackup: fetchFromGithubBackup,
        fetchLatest: async (opts) => {
          const metaRaw = await gmFetchWithRetry('/script/meta?t=' + Date.now(), 4500, 2);
          const meta = JSON.parse(metaRaw);
          if (!meta || meta.ok !== true || !meta.sha1) return { ok: false, error: '伺服器回傳格式無效' };
          applySyncCfg(meta.syncCfg);
          const { code } = await fetchCodeCoalesced(meta, { forceRedownload: !!(opts && opts.forceRedownload) });
          const actualSha = (await computeSha1Hex(code)) || String(meta.sha1).toLowerCase();
          const resultMeta = {
            version: String(meta.version || extractVersion(code, 'latest')),
            sha1: actualSha,
            coreAbi: String(meta.coreAbi || extractCoreAbi(code, '')),
            size: code.length,
            syncCfg: meta.syncCfg || cachedCfg || null
          };
          persistCache(code, resultMeta);
          return { ok: true, code, meta: resultMeta };
        },
        hotUpdate: (opts) => {
          const rt = pageWin[ACTIVE_RT_SYM];
          if (!rt || typeof rt.hotUpdate !== 'function') {
            return Promise.resolve({ ok: false, needsReload: true, detail: '目前腳本版本尚未支援免重整熱更新' });
          }
          return rt.hotUpdate(opts || {});
        }
      },
      configurable: true,
      enumerable: false,
      writable: true
    });
  } catch (_) {}

  function tryWarmBoot(code) {
    if (booted) return true;
    try {
      runEdison(code, cachedCfg);
      runningSha1 = String(cachedMeta?.sha1 || '').toLowerCase();
      return true;
    } catch (err) {
      if (err && err._edisonCompileError) {
        console.error('[Edison Loader] 快取編譯失敗，清除快取並重新下載：', err);
        cachedMeta = null;
        runningSha1 = '';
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
      tryWarmBoot(cachedCode);
    } else if (typeof MutationObserver === 'function') {
      // Wait synchronously for documentElement before <head>/main.js parses (avoids cold-miss F5)
      const domObs = new MutationObserver(() => {
        if (booted) { try { domObs.disconnect(); } catch (_) {} return; }
        if (document.documentElement || document.head || document.body) {
          try { domObs.disconnect(); } catch (_) {}
          tryWarmBoot(cachedCode);
        }
      });
      try { domObs.observe(document, { childList: true }); } catch (_) {}
      setTimeout(() => {
        try { domObs.disconnect(); } catch (_) {}
        if (!booted && (document.documentElement || document.head || document.body)) {
          tryWarmBoot(cachedCode);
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

      const targetSha = String(meta.sha1).toLowerCase();
      const activeSha = runningSha1 || String(cachedMeta?.sha1 || '').toLowerCase();
      if (booted && !opts.forceRedownload && activeSha === targetSha) {
        removeBanner();
        if (opts.forceManual) {
          showBanner({
            tone: 'ok',
            title: '✓ 本機腳本已是最新版',
            message: '版本：v' + String(meta.version || cachedMeta?.version || 'latest') + '\nSHA-1：#' + targetSha.slice(0, 8) + ' · 載入殼：' + LOADER_VERSION,
            autoHideMs: 4500
          });
        }
        return { ok: true, updated: false, version: String(meta.version || 'latest'), sha1: targetSha };
      }

      const { code, fromSharedCache } = await fetchCodeCoalesced(meta, { forceRedownload: !!opts.forceRedownload });
      const nextMeta = {
        version: String(meta.version || extractVersion(code, 'latest')),
        sha1: targetSha,
        coreAbi: String(meta.coreAbi || extractCoreAbi(code, '')),
        size: code.length,
        updatedAt: Date.now()
      };
      if (!fromSharedCache || opts.forceRedownload) {
        persistCache(code, nextMeta);
      } else {
        cachedMeta = nextMeta;
      }

      if (!booted) {
        removeBanner();
        const mainAlreadyInDom = !!(document.querySelector && document.querySelector('script[src*="/js/main"]'));
        if (document.readyState === 'loading' && !mainAlreadyInDom) {
          try {
            runEdison(code, cachedCfg);
            runningSha1 = targetSha;
            setTimeout(() => {
              const __r0Ref = getR0Ref();
              const coreOk = !!(__r0Ref && __r0Ref.__L1_edisonCoreBoot);
              const hasMain = !!(document.querySelector && document.querySelector('script[src*="/js/main"]'));
              if (!coreOk && hasMain) {
                reloadOnceForSha(nextMeta.sha1, '已同步 Edison v' + nextMeta.version + '，自動重整以接管遊戲核心…');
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
          if (!reloadOnceForSha(nextMeta.sha1, '✓ 已從本機同步 Edison v' + nextMeta.version + '，自動重整套用核心補丁…')) {
            try { runEdison(code, cachedCfg); runningSha1 = targetSha; } catch (e) { console.error('[Edison Loader]', e); }
          }
        }
      } else {
        const __r0Ref = getR0Ref();
        const inWorld = !!(__r0Ref && __r0Ref.G && __r0Ref.G.inWorld);
        if (!inWorld) {
          reloadOnceForSha(nextMeta.sha1, '✨ 偵測到本機新版 Edison v' + nextMeta.version + '，自動重整套用中…');
        } else {
          const rt = pageWin[ACTIVE_RT_SYM];
          const cSlot = getCoreSlot();
          const newAbi = nextMeta.coreAbi || extractCoreAbi(code, '');
          const canHot = !!(rt && typeof rt.hotUpdate === 'function' && cSlot && newAbi && cSlot.coreAbi === newAbi);
          const acts = [];
          if (canHot) {
            acts.push({
              label: '⚡ 免重整熱更新',
              onClick: async () => {
                removeBanner();
                try {
                  const r = await rt.hotUpdate({ codeOverride: code, metaOverride: nextMeta, force: true, via: 'local-loader-banner' });
                  if (r && (r.swapped || r.ok)) {
                    runningSha1 = targetSha;
                  } else if (r && !r.swapped && !r.ok) {
                    showBanner({ tone: 'warn', title: '⚠ 熱更新未套用', message: r.detail || '請改用重整套用', autoHideMs: 8000, actions: [{ label: '↻ 立即重整', onClick: () => { try { location.reload(); } catch (_) {} } }, { label: '✕ 關閉', onClick: removeBanner }] });
                  }
                } catch (e) {
                  showBanner({ tone: 'err', title: '✗ 熱更新異常', message: String(e?.message || e), autoHideMs: 8000 });
                }
              }
            });
          }
          acts.push({ label: '↻ 立即重整套用', onClick: () => { try { location.reload(); } catch (_) {} } });
          acts.push({ label: '✕ 稍後再說', onClick: removeBanner });
          showBanner({
            tone: 'ok',
            title: '✨ 已背景下載新版 Edison v' + nextMeta.version,
            message: canHot
              ? '目前正在遊戲中，可點「⚡ 免重整熱更新」秒速套用（不斷線、不重登）。'
              : '目前正在遊戲中不中斷連線，按 F5 或點下方按鈕即可立即切換至最新版。',
            autoHideMs: 18000,
            actions: acts
          });
        }
      }
      return { ok: true, updated: true, version: nextMeta.version, sha1: targetSha, fromSharedCache };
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
              '\n\n常見原因：\n1. 本機同步服務未啟動：請執行 E:\\edisonProject\\edison-local-sync\\啟動同步服務.bat（或 背景靜默啟動.vbs）\n2. Chrome「區域網路存取」或 Tampermonkey「@connect 127.0.0.1」被封鎖（請允許連線 127.0.0.1）\n3. 若此電腦未跑本機服務，可直接點「🐙 GitHub 備援載入」。',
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
          // Quiet background reconnect when tab warm-booted during a brief server restart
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

  if (typeof GM_registerMenuCommand === 'function') {
    try {
      GM_registerMenuCommand('⚡ 免重整熱更新 (不斷線)', async () => {
        const rt = pageWin[ACTIVE_RT_SYM];
        if (rt && typeof rt.hotUpdate === 'function') {
          try {
            const r = await rt.hotUpdate({ force: true, via: 'local-menu' });
            if (r && (r.swapped || r.ok) && cachedMeta?.sha1) runningSha1 = String(cachedMeta.sha1).toLowerCase();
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
      GM_registerMenuCommand('📊 檢視載入殼狀態 / 版本', () => {
        const rt = pageWin[ACTIVE_RT_SYM];
        const liveVer = (rt && typeof rt.info === 'function' ? rt.info()?.version : '') || cachedMeta?.version || '尚未載入';
        const kb = cachedMeta?.size ? (Math.round(cachedMeta.size / 102.4) / 10) + ' KB' : '0 KB';
        showBanner({
          tone: booted ? 'ok' : 'warn',
          title: '📊 Edison 本機載入殼狀態',
          message:
            '載入殼版本：' + LOADER_VERSION +
            '\n目前腳本：v' + liveVer + '（' + kb + '）' +
            '\nSHA-1：#' + (runningSha1 || cachedMeta?.sha1 || '—').slice(0, 12) +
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
