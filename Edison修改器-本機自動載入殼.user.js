// ==UserScript==
// @name         Edison修改器
// @namespace    https://webl1.com/
// @version      7.0.149-local-loader-v4
// @description  自動載入本機最新 Edison 修改器＋本機硬碟角色檔／加密登入密碼雙向同步（免 file:// 權限、相容無 unsafe-eval CSP、0ms 快取秒開）
// @match        https://s2.webl1.com/*
// @match        https://*.webl1.com/*
// @run-at       document-start
// @grant        GM_getValue
// @grant        GM_setValue
// @grant        GM_deleteValue
// @grant        GM_addValueChangeListener
// @grant        GM_xmlhttpRequest
// @grant        unsafeWindow
// @connect      127.0.0.1
// @connect      localhost
// @downloadURL  http://127.0.0.1:38945/install/loader.user.js
// @updateURL    http://127.0.0.1:38945/install/loader.user.js
// @inject-into  page
// @sandbox      JavaScript
// ==/UserScript==

(function () {
  'use strict';

  const BASE_URL = (typeof __EDISON_LOADER_URL === 'string' && __EDISON_LOADER_URL)
    ? __EDISON_LOADER_URL.replace(/\/+$/, '')
    : 'http://127.0.0.1:38945';
  const CODE_KEY = '__edison_loader_code_v2';
  const META_KEY = '__edison_loader_meta_v2';
  const CFG_KEY = '__edison_loader_cfg_v2';
  const RELOAD_GUARD_KEY = '__edison_loader_reloaded_sha';
  const LOADER_GUARD_SYM = Symbol.for('edison.loader.claimed.v1');
  const LOADER_PRIVATE_PREFIXES = ['__edison_gh_loader_', '__edison_loader_'];
  const SCRIPT_INTEGRITY_RE = /EDISON_VERSION\s*=/;
  const pageWin = typeof unsafeWindow !== 'undefined' ? unsafeWindow : window;

  if (pageWin[LOADER_GUARD_SYM]) {
    console.warn('[Edison Local Loader] 已由另一支載入殼啟動 (' + (pageWin[LOADER_GUARD_SYM].loader || 'unknown') + ')，自動略過以避免重複執行。');
    return;
  }
  pageWin[LOADER_GUARD_SYM] = { loader: 'local', at: Date.now() };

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

  const gmGet = (k, d) => {
    try { return typeof GM_getValue === 'function' ? GM_getValue(k, d) : d; } catch (_) { return d; }
  };
  const gmSet = (k, v) => {
    try { if (typeof GM_setValue === 'function') GM_setValue(k, v); } catch (_) {}
  };
  const readJson = (k) => {
    try {
      const raw = gmGet(k, '');
      if (!raw) return null;
      return typeof raw === 'string' ? JSON.parse(raw) : raw;
    } catch (_) { return null; }
  };

  let bannerHost = null;
  let bannerRoot = null;
  let retryTimer = 0;
  let booted = false;

  function hideBannerOnly() {
    try { bannerHost?.remove?.(); } catch (_) {}
    bannerHost = null;
    bannerRoot = null;
  }

  function removeBanner() {
    if (retryTimer) { clearInterval(retryTimer); retryTimer = 0; }
    hideBannerOnly();
  }

  function showBanner(opts) {
    const mount = () => {
      const rootTarget = document.documentElement || document.body;
      if (!rootTarget) { setTimeout(mount, 50); return; }
      if (!bannerHost) {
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
      if (bannerRoot.replaceChildren) {
        bannerRoot.replaceChildren(wrap);
      } else {
        bannerRoot.innerHTML = '';
        bannerRoot.appendChild(wrap);
      }
      if (opts.autoHideMs > 0) {
        setTimeout(() => { if (bannerHost) removeBanner(); }, opts.autoHideMs);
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

  function runEdison(code, syncCfg) {
    const fn = compileViaInlineScript(code);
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
    fn(
      scopedGet,
      scopedSet,
      scopedDel,
      scopedWatch,
      typeof GM_xmlhttpRequest === 'function' ? GM_xmlhttpRequest : undefined,
      pageWin,
      syncCfg || null
    );
    booted = true;
  }

  function gmFetch(path, timeoutMs) {
    return new Promise((resolve, reject) => {
      if (typeof GM_xmlhttpRequest !== 'function') {
        return reject(new Error('缺少 GM_xmlhttpRequest 權限，請確認載入殼標頭完整'));
      }
      try {
        GM_xmlhttpRequest({
          method: 'GET',
          url: BASE_URL + path,
          headers: { 'X-Edison-Loader': '1' },
          nocache: true,
          timeout: timeoutMs || 3500,
          onload: (res) => {
            const st = Number(res?.status) || 0;
            if (st < 200 || st >= 300) return reject(new Error('HTTP ' + st));
            resolve(String(res.responseText || ''));
          },
          onerror: () => reject(new Error('無法連線 ' + BASE_URL)),
          ontimeout: () => reject(new Error('連線逾時 ' + BASE_URL))
        });
      } catch (e) {
        reject(e);
      }
    });
  }

  function reloadOnceForSha(sha, msg) {
    let lastSha = '';
    try { lastSha = sessionStorage.getItem(RELOAD_GUARD_KEY) || ''; } catch (_) {}
    if (sha && lastSha === sha) return false;
    try { if (sha) sessionStorage.setItem(RELOAD_GUARD_KEY, sha); } catch (_) {}
    showBanner({ tone: 'ok', title: '⚡ Edison 本機自動更新', message: msg });
    setTimeout(() => { try { location.reload(); } catch (_) {} }, 350);
    return true;
  }

  // 1) Synchronous 0ms Warm Boot from GM cache at document-start (CSP-safe)
  const cachedCode = gmGet(CODE_KEY, '');
  let cachedMeta = readJson(META_KEY);
  let cachedCfg = readJson(CFG_KEY);

  if (typeof cachedCode === 'string' && cachedCode.length > 50000 && SCRIPT_INTEGRITY_RE.test(cachedCode)) {
    try {
      runEdison(cachedCode, cachedCfg);
    } catch (err) {
      console.error('[Edison Loader] 快取執行失敗，清除快取並重新下載：', err);
      cachedMeta = null;
      gmSet(CODE_KEY, '');
      gmSet(META_KEY, '');
      showBanner({
        tone: 'err',
        title: '⚠ Edison 快取載入異常，正在重新同步…',
        message: String(err?.message || err)
      });
    }
  }

  // 2) Live sync check against local server (127.0.0.1:38945)
  let checking = false;
  async function checkAndSync() {
    if (checking) return;
    checking = true;
    try {
      const metaRaw = await gmFetch('/script/meta?t=' + Date.now(), 3000);
      const meta = JSON.parse(metaRaw);
      if (!meta || meta.ok !== true || !meta.sha1) throw new Error('伺服器回傳格式無效');

      if (meta.syncCfg && typeof meta.syncCfg === 'object') {
        cachedCfg = meta.syncCfg;
        gmSet(CFG_KEY, JSON.stringify(cachedCfg));
      }

      if (booted && cachedMeta && cachedMeta.sha1 === meta.sha1) {
        removeBanner();
        return;
      }

      const code = await gmFetch('/script/latest.js?sha=' + encodeURIComponent(meta.sha1), 8000);
      if (!code || code.length < 50000 || !SCRIPT_INTEGRITY_RE.test(code)) {
        throw new Error('下載的腳本內容不完整（長度 ' + (code ? code.length : 0) + '）');
      }

      const nextMeta = {
        version: String(meta.version || 'latest'),
        sha1: String(meta.sha1),
        size: code.length,
        updatedAt: Date.now()
      };
      gmSet(CODE_KEY, code);
      gmSet(META_KEY, JSON.stringify(nextMeta));
      cachedMeta = nextMeta;

      if (!booted) {
        removeBanner();
        const mainAlreadyInDom = !!(document.querySelector && document.querySelector('script[src*="/js/main"]'));
        if (document.readyState === 'loading' && !mainAlreadyInDom) {
          try {
            runEdison(code, cachedCfg);
            setTimeout(() => {
              const coreOk = !!(pageWin.__edisonR0 && pageWin.__edisonR0.__L1_edisonCoreBoot);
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
            try { runEdison(code, cachedCfg); } catch (e) { console.error('[Edison Loader]', e); }
          }
        }
      } else {
        const inWorld = !!(pageWin.__edisonR0 && pageWin.__edisonR0.G && pageWin.__edisonR0.G.inWorld);
        if (!inWorld) {
          reloadOnceForSha(nextMeta.sha1, '✨ 偵測到本機新版 Edison v' + nextMeta.version + '，自動重整套用中…');
        } else {
          showBanner({
            tone: 'ok',
            title: '✨ 已背景下載新版 Edison v' + nextMeta.version,
            message: '目前正在遊戲中不中斷連線，按 F5 或點下方按鈕即可立即切換至最新版。',
            autoHideMs: 15000,
            actions: [
              { label: '↻ 立即重整套用', onClick: () => { try { location.reload(); } catch (_) {} } },
              { label: '✕ 稍後再說', onClick: removeBanner }
            ]
          });
        }
      }
    } catch (err) {
      if (!booted) {
        const detail = String(err?.message || err);
        showBanner({
          tone: 'warn',
          title: '⚠ Edison 自動載入殼：未連上本機服務',
          message: '原因：' + detail + '\n\n首次載入請先啟動本機服務：\nE:\\edisonProject\\edison-local-sync\\啟動同步服務.bat\n（或 背景靜默啟動.vbs）\n\n啟動後會自動下載並快取，無須重新貼上腳本。',
          actions: [
            { label: '↻ 立即重試', onClick: () => { checkAndSync(); } },
            { label: '✕ 隱藏', onClick: hideBannerOnly }
          ]
        });
        if (!retryTimer) {
          retryTimer = setInterval(() => { if (!booted) checkAndSync(); else removeBanner(); }, 3000);
        }
      }
    } finally {
      checking = false;
    }
  }

  checkAndSync();
})();
