// ==UserScript==
// @name         Edison修改器 (GitHub自動載入殼)
// @namespace    https://webl1.com/
// @version      7.2.12-gh-loader-v3
// @description  直連 GitHub 公開 Repo 免 Token 自動抓取最新 Edison 修改器與角色設定檔（0ms 快取秒開、ETag 304 零限額定時巡檢、多分頁即時傳播、防降版保護、遊戲中自動免重整熱更新與本機雙源備援）
// @updateURL    https://raw.githubusercontent.com/nick1122/edison-project/main/Edison%E4%BF%AE%E6%94%B9%E5%99%A8-GitHub%E8%87%AA%E5%8B%95%E8%BC%89%E5%85%A5%E6%AE%BC.user.js
// @downloadURL  https://raw.githubusercontent.com/nick1122/edison-project/main/Edison%E4%BF%AE%E6%94%B9%E5%99%A8-GitHub%E8%87%AA%E5%8B%95%E8%BC%89%E5%85%A5%E6%AE%BC.user.js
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
// @connect      api.github.com
// @connect      raw.githubusercontent.com
// @connect      127.0.0.1
// @connect      localhost
// @inject-into  page
// @sandbox      JavaScript
// ==/UserScript==

(function () {
  'use strict';

  const LOADER_VERSION = '7.2.12-gh-loader-v3';
  const PERIODIC_CHECK_MS = 10 * 60 * 1000;
  const FOCUS_RECHECK_MIN_MS = 2 * 60 * 1000;
  const RELOAD_GUARD_WINDOW_MS = 60000;
  const RELOAD_GUARD_MAX_TRIES = 2;
  const DEFAULT_GH_CFG = {
    repo: 'nick1122/edison-project',
    branch: 'main',
    scriptPath: 'Edison修改器-latest.user.js',
    profilesPath: 'edison-local-sync/data/profiles.json',
    token: '',
    mode: 'github-first', // 'github-first' | 'local-first' | 'github-only'
    syncProfiles: true,
    localUrl: 'http://127.0.0.1:38945'
  };

  const CODE_KEY = '__edison_gh_loader_code_v1';
  const META_KEY = '__edison_gh_loader_meta_v1';
  const GH_CFG_KEY = '__edison_gh_loader_cfg_v1';
  const LOCAL_SYNC_CFG_KEY = '__edison_gh_loader_lsync_v1';
  const RELOAD_GUARD_KEY = '__edison_gh_loader_reloaded_sha';
  const EDISON_PROFILES_KEY = 'edison-mod-char-profiles-v1';
  const EDISON_SYNC_META_KEY = 'edison-local-sync-meta-v1';
  const EDISON_SHARED_BM_KEY = 'edison-mod-shared-hunt-bookmarks-v1';
  const LOADER_GUARD_SYM = Symbol.for('edison.loader.claimed.v1');
  const LOADER_API_SYM = Symbol.for('edison.loader.api.v1');
  const ACTIVE_RT_SYM = Symbol.for('__w_rt_active_runtime_v1');
  const CORE_ARGS_SYM = Symbol.for('__w_rt_core_args_v1');
  const RT_STATE_SYM = Symbol.for('__w_rt_state_v1');
  const LOADER_PRIVATE_PREFIXES = ['__edison_gh_loader_', '__edison_loader_'];
  const SCRIPT_INTEGRITY_RE = /EDISON_VERSION\s*=/;
  const pageWin = typeof unsafeWindow !== 'undefined' ? unsafeWindow : window;

  if (pageWin[LOADER_GUARD_SYM]) {
    console.warn('[Edison GH Loader] 已由另一支載入殼啟動 (' + (pageWin[LOADER_GUARD_SYM].loader || 'unknown') + ')，自動略過以避免重複執行。');
    return;
  }
  pageWin[LOADER_GUARD_SYM] = { loader: 'github', version: LOADER_VERSION, at: Date.now() };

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
  const gmDel = (k) => {
    try {
      if (typeof GM_deleteValue === 'function') GM_deleteValue(k);
      else if (typeof GM_setValue === 'function') GM_setValue(k, '');
    } catch (_) {}
  };
  const getR0Ref = () => pageWin[RT_STATE_SYM] || pageWin.__edisonR0 || null;
  const getCoreSlot = () => {
    const r0 = getR0Ref();
    return pageWin[CORE_ARGS_SYM] || (r0 && r0[CORE_ARGS_SYM]) || null;
  };
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const HOT_UPDATE_CAP = makeNonce();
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
  const isActivelyInPk = () => {
    try {
      const r0 = getR0Ref();
      const snap = r0?.__L1_liveCtl?.snapshot?.();
      if (snap && (snap.inPk || snap.pkActive || snap.manualPause)) return true;
      if (r0?.G?.inPk) return true;
    } catch (_) {}
    return false;
  };
  const extractCoreAbi = (code, fallback) => {
    const m = /EDISON_CORE_ABI\s*=\s*['"]([^'"]+)['"]/.exec(String(code || ''));
    return m ? m[1] : String(fallback || '');
  };
  const readJson = (k) => {
    try {
      const raw = gmGet(k, '');
      if (!raw) return null;
      return typeof raw === 'string' ? JSON.parse(raw) : raw;
    } catch (_) { return null; }
  };

  function getGhCfg() {
    const saved = readJson(GH_CFG_KEY) || {};
    return {
      repo: String(saved.repo || DEFAULT_GH_CFG.repo).trim().replace(/^https?:\/\/github\.com\/|^\/+|\/+$/g, ''),
      branch: String(saved.branch || DEFAULT_GH_CFG.branch).trim() || 'main',
      scriptPath: String(saved.scriptPath || DEFAULT_GH_CFG.scriptPath).trim().replace(/^\/+/, ''),
      profilesPath: String(saved.profilesPath || DEFAULT_GH_CFG.profilesPath).trim().replace(/^\/+/, ''),
      token: String(saved.token || '').trim(),
      mode: ['github-first', 'local-first', 'github-only'].includes(saved.mode) ? saved.mode : DEFAULT_GH_CFG.mode,
      syncProfiles: saved.syncProfiles !== false,
      autoHotUpdate: saved.autoHotUpdate !== false,
      localUrl: String(saved.localUrl || DEFAULT_GH_CFG.localUrl).trim().replace(/\/+$/, '')
    };
  }

  function saveGhCfg(patch) {
    const next = Object.assign(getGhCfg(), patch || {});
    gmSet(GH_CFG_KEY, JSON.stringify(next));
    return next;
  }

  let bannerHost = null;
  let bannerRoot = null;
  let hideTimer = 0;
  let retryTimer = 0;
  let deferredHotTimer = 0;
  let retryFailCount = 0;
  let booted = false;
  let lastSyncOkAt = 0;
  let lastSyncCheckAt = 0;
  let applyingSha = '';
  let pendingUpdate = null;

  // Strictly tracks what THIS tab is actually running (never overwritten by remote GM_addValueChangeListener)
  const runningState = {
    version: '',
    sha1: '',
    sourceSha: '',
    coreAbi: '',
    bootedAt: 0
  };

  function removeBanner() {
    if (hideTimer) { clearTimeout(hideTimer); hideTimer = 0; }
    try { bannerHost?.remove?.(); } catch (_) {}
    bannerHost = null;
    bannerRoot = null;
  }

  function ensureBannerRoot() {
    const rootTarget = document.documentElement || document.body;
    if (!rootTarget) return null;
    if (!bannerHost || !bannerHost.isConnected) {
      bannerHost = document.createElement('div');
      bannerHost.style.cssText = 'position:fixed;top:12px;right:12px;z-index:2147483647;pointer-events:auto;';
      bannerRoot = typeof bannerHost.attachShadow === 'function'
        ? bannerHost.attachShadow({ mode: 'closed' })
        : bannerHost;
      rootTarget.appendChild(bannerHost);
    }
    return bannerRoot;
  }

  function showBanner(opts) {
    const mount = () => {
      const root = ensureBannerRoot();
      if (!root) { setTimeout(mount, 50); return; }
      if (hideTimer) { clearTimeout(hideTimer); hideTimer = 0; }
      const tone = opts.tone || 'warn';
      const borderCol = tone === 'ok' ? '#3ee0cf' : (tone === 'err' ? '#ff6b63' : '#ffb85c');
      const bgCol = tone === 'ok' ? 'rgba(12,34,38,.96)' : (tone === 'err' ? 'rgba(42,14,20,.96)' : 'rgba(26,22,12,.96)');
      const wrap = document.createElement('div');
      wrap.style.cssText = 'width:330px;max-width:calc(100vw - 24px);padding:10px 12px;border-radius:10px;border:1px solid ' + borderCol +
        ';background:' + bgCol + ';color:#eef5ff;font:12px/1.45 system-ui,"Microsoft JhengHei",sans-serif;box-shadow:0 12px 32px rgba(0,0,0,.55);';
      const titleEl = document.createElement('div');
      titleEl.style.cssText = 'font-weight:800;margin-bottom:4px;color:' + borderCol + ';';
      titleEl.textContent = opts.title || 'Edison GitHub 自動載入殼';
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
      root.replaceChildren(wrap);
      if (opts.autoHideMs > 0) {
        hideTimer = setTimeout(() => { removeBanner(); }, opts.autoHideMs);
      }
    };
    mount();
  }

  function showSettingsModal(hintMsg) {
    const mount = () => {
      const root = ensureBannerRoot();
      if (!root) { setTimeout(mount, 50); return; }
      if (hideTimer) { clearTimeout(hideTimer); hideTimer = 0; }
      const cfg = getGhCfg();
      const wrap = document.createElement('div');
      wrap.style.cssText = 'width:348px;max-width:calc(100vw - 24px);padding:12px 14px;border-radius:12px;border:1px solid #3ee0cf;' +
        'background:rgba(10,20,34,.97);color:#eef5ff;font:12px/1.45 system-ui,"Microsoft JhengHei",sans-serif;box-shadow:0 16px 40px rgba(0,0,0,.68);';
      wrap.innerHTML = [
        '<div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:8px">',
        '  <strong style="color:#3ee0cf;font-size:13px">🐙 Edison GitHub 自動載入設定</strong>',
        '  <button type="button" id="gh-x" style="border:none;background:transparent;color:#9bb6d2;font-size:14px;cursor:pointer">✕</button>',
        '</div>',
        '<div id="gh-hint" style="display:none;margin-bottom:8px;padding:6px 8px;border-radius:7px;background:rgba(255,184,92,.14);border:1px solid rgba(255,184,92,.4);color:#ffe0a8;font-size:11px;white-space:pre-line;word-break:break-word"></div>',
        '<div style="font-size:11px;color:#9cb6d0;margin-bottom:4px">GitHub Repo (owner/repo)</div>',
        '<input id="gh-repo" type="text" style="width:100%;box-sizing:border-box;padding:6px 8px;margin-bottom:8px;border-radius:6px;border:1px solid #2e4a68;background:#081220;color:#eef5ff;font-size:11.5px">',
        '<div style="font-size:11px;color:#9cb6d0;margin-bottom:4px">GitHub Token（公開 Repo 免填留空即可；私人 Repo 才需填寫）</div>',
        '<input id="gh-token" type="password" placeholder="公開 Repo 留空免填" style="width:100%;box-sizing:border-box;padding:6px 8px;margin-bottom:8px;border-radius:6px;border:1px solid #2e4a68;background:#081220;color:#eef5ff;font-size:11.5px">',
        '<div style="display:flex;gap:8px;margin-bottom:8px">',
        '  <div style="flex:1"><div style="font-size:11px;color:#9cb6d0;margin-bottom:3px">更新來源順序</div>',
        '    <select id="gh-mode" style="width:100%;padding:5px 6px;border-radius:6px;border:1px solid #2e4a68;background:#081220;color:#eef5ff;font-size:11px">',
        '      <option value="github-first">GitHub 優先（推薦）</option>',
        '      <option value="local-first">本機優先（離線改 GitHub）</option>',
        '      <option value="github-only">僅連 GitHub</option>',
        '    </select>',
        '  </div>',
        '  <div style="width:86px"><div style="font-size:11px;color:#9cb6d0;margin-bottom:3px">分支</div>',
        '    <input id="gh-branch" type="text" style="width:100%;box-sizing:border-box;padding:5px 7px;border-radius:6px;border:1px solid #2e4a68;background:#081220;color:#eef5ff;font-size:11px">',
        '  </div>',
        '</div>',
        '<label style="display:flex;align-items:center;gap:6px;font-size:11px;color:#cfe2f5;margin-bottom:8px;cursor:pointer">',
        '  <input id="gh-sync-prof" type="checkbox"> <span>自動從 GitHub 合併較新的角色設定檔 (profiles.json)</span>',
        '</label>',
        '<div id="gh-msg" style="min-height:16px;font-size:11px;color:#8ee8dc;margin-bottom:8px;white-space:pre-line"></div>',
        '<div style="display:flex;gap:6px">',
        '  <button type="button" id="gh-save" style="flex:1;padding:7px 10px;border-radius:7px;border:1px solid #4ef2df;background:#12454c;color:#e8fffc;font-weight:800;font-size:11.5px;cursor:pointer">✓ 驗證並同步最新腳本</button>',
        '  <button type="button" id="gh-cancel" style="padding:7px 10px;border-radius:7px;border:1px solid #35506d;background:rgba(255,255,255,.06);color:#c5d8eb;font-size:11.5px;cursor:pointer">關閉</button>',
        '</div>',
        '<div style="margin-top:8px;font-size:10px;color:#7e99b5;line-height:1.4">公開 Repo（nick1122/edison-project）完全免 Token，開遊戲即自動比對最新版並透過 ETag 304 零限額檢查。</div>'
      ].join('');

      const hintEl = wrap.querySelector('#gh-hint');
      if (hintEl && hintMsg) {
        hintEl.textContent = String(hintMsg);
        hintEl.style.display = 'block';
      }
      wrap.addEventListener('keydown', (ev) => ev.stopPropagation());
      wrap.addEventListener('keyup', (ev) => ev.stopPropagation());
      wrap.addEventListener('keypress', (ev) => ev.stopPropagation());

      root.replaceChildren(wrap);
      const q = (id) => root.getElementById ? root.getElementById(id) : wrap.querySelector('#' + id);
      q('gh-repo').value = cfg.repo;
      q('gh-token').value = cfg.token;
      q('gh-mode').value = cfg.mode;
      q('gh-branch').value = cfg.branch;
      q('gh-sync-prof').checked = cfg.syncProfiles !== false;

      q('gh-x').onclick = removeBanner;
      q('gh-cancel').onclick = removeBanner;
      q('gh-save').onclick = async () => {
        const msgEl = q('gh-msg');
        const saveBtn = q('gh-save');
        const next = saveGhCfg({
          repo: q('gh-repo').value.trim() || DEFAULT_GH_CFG.repo,
          token: q('gh-token').value.trim(),
          mode: q('gh-mode').value,
          branch: q('gh-branch').value.trim() || 'main',
          syncProfiles: q('gh-sync-prof').checked
        });
        saveBtn.disabled = true;
        msgEl.style.color = '#8ee8dc';
        msgEl.textContent = '連線驗證 ' + next.repo + ' 中…';
        try {
          const res = await checkAndSync({ forceManual: true, forceProfiles: next.syncProfiles });
          if (res?.ok) {
            msgEl.style.color = '#5bf5c8';
            msgEl.textContent = '✓ 驗證成功！目前腳本 v' + (res.version || 'latest') + (res.updated ? '（已更新快取）' : '（已是最新版）');
          } else {
            msgEl.style.color = '#ff9a92';
            msgEl.textContent = '✗ ' + (res?.error || '連線失敗');
          }
        } catch (err) {
          msgEl.style.color = '#ff9a92';
          msgEl.textContent = '✗ ' + String(err?.message || err);
        } finally {
          saveBtn.disabled = false;
        }
      };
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

    throw new Error('inline script 編譯握手未完成');
  }

  const resolveAllowedLocalXhrUrl = (u) => {
    if (typeof u !== 'string' || !u) return '';
    try {
      const cfg = getGhCfg();
      const base = cfg.localUrl || DEFAULT_GH_CFG.localUrl;
      const parsed = new URL(u, base);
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
      addPair(base);
      addPair(DEFAULT_GH_CFG.localUrl);
      if (cachedLocalSyncCfg && cachedLocalSyncCfg.url) addPair(cachedLocalSyncCfg.url);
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

  async function computeGitBlobSha1Hex(text) {
    try {
      if (typeof crypto !== 'undefined' && crypto.subtle && typeof TextEncoder === 'function') {
        const enc = new TextEncoder();
        const body = enc.encode(String(text || ''));
        const header = enc.encode('blob ' + body.length + '\0');
        const combined = new Uint8Array(header.length + body.length);
        combined.set(header, 0);
        combined.set(body, header.length);
        const hashBuf = await crypto.subtle.digest('SHA-1', combined);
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
    return fn(scopedGet, scopedSet, scopedDel, scopedWatch, scopedXhr, pageWin, syncCfg || null);
  }

  function markRunning(code, meta) {
    runningState.version = String(meta?.version || extractVersionFromCode(code || '') || runningState.version || 'latest');
    const rawSha = String(meta?.contentSha1 || meta?.sha1 || '').toLowerCase();
    if (/^[0-9a-f]{40}$/.test(rawSha)) runningState.sha1 = rawSha;
    if (meta?.sha) runningState.sourceSha = String(meta.sha);
    runningState.coreAbi = String(meta?.coreAbi || extractCoreAbi(code, runningState.coreAbi || ''));
    runningState.bootedAt = Date.now();
    clearReloadGuardIfMatched(runningState.sha1 || runningState.sourceSha);
    if (pendingUpdate && runningState.sha1 && pendingUpdate.meta.contentSha1 === runningState.sha1) {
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

  function gmRequestEx(url, headers, timeoutMs) {
    return new Promise((resolve, reject) => {
      if (typeof GM_xmlhttpRequest !== 'function') {
        return reject(new Error('缺少 GM_xmlhttpRequest 權限'));
      }
      try {
        GM_xmlhttpRequest({
          method: 'GET',
          url,
          headers: headers || {},
          nocache: true,
          timeout: timeoutMs || 10000,
          onload: (res) => {
            const st = Number(res?.status) || 0;
            const rawHdrs = String(res?.responseHeaders || '');
            const etagM = /^etag\s*:\s*(.+)$/im.exec(rawHdrs);
            const etag = etagM ? etagM[1].trim() : '';
            if (st === 304) {
              return resolve({ status: 304, text: '', etag });
            }
            if (st < 200 || st >= 300) {
              const err = new Error('HTTP ' + st + (st === 401 ? '（Token 無效或已過期）' : (st === 403 ? '（GitHub API 暫時限流）' : (st === 404 ? '（找不到 Repo 或檔案）' : ''))));
              err.status = st;
              return reject(err);
            }
            resolve({ status: st, text: String(res.responseText || ''), etag });
          },
          onerror: () => reject(new Error('網路連線失敗：' + url)),
          ontimeout: () => reject(new Error('連線逾時：' + url))
        });
      } catch (e) {
        reject(e);
      }
    });
  }

  async function gmRequest(url, headers, timeoutMs) {
    const r = await gmRequestEx(url, headers, timeoutMs);
    return r.text;
  }

  function rawGithubUrl(cfg, ref, filePath) {
    const encodedPath = String(filePath || '').split('/').map((s) => encodeURIComponent(s)).join('/');
    return 'https://raw.githubusercontent.com/' + cfg.repo + '/' + encodeURIComponent(ref || cfg.branch) + '/' + encodedPath;
  }

  function extractVersionFromCode(code) {
    const m = /EDISON_VERSION\s*=\s*['"]([^'"]+)['"]/.exec(code) || /@version\s+(\S+)/.exec(code);
    return m ? m[1] : 'latest';
  }

  function mergeProfilesFromGitHub(remoteJsonText, forceOverwrite) {
    const remote = JSON.parse(remoteJsonText);
    if (!remote || typeof remote !== 'object' || !remote.profiles || typeof remote.profiles !== 'object') {
      throw new Error('GitHub profiles.json 格式無效');
    }
    const DEFAULT_NAME = '預設共用';
    const TOMBSTONE_TTL_MS = 180 * 24 * 60 * 60 * 1000;
    const now = Date.now();
    const isUnsafeKey = (k) => !k || k === '__proto__' || k === 'constructor' || k === 'prototype' || k === 'toString' || k === 'valueOf';
    const pruneDel = (map) => {
      const out = Object.create(null);
      if (!map || typeof map !== 'object') return out;
      const cutoff = now - TOMBSTONE_TTL_MS;
      for (const [k, ts] of Object.entries(map)) {
        if (isUnsafeKey(k) || k === DEFAULT_NAME) continue;
        const n = Number(ts) || 0;
        if (n > 0 && n >= cutoff) out[k] = n;
      }
      return out;
    };

    const localRaw = gmGet(EDISON_PROFILES_KEY, '');
    let local = null;
    try { local = localRaw ? (typeof localRaw === 'string' ? JSON.parse(localRaw) : localRaw) : null; } catch (_) {}
    const metaRaw = gmGet(EDISON_SYNC_META_KEY, '');
    let localMeta = null;
    try { localMeta = metaRaw ? (typeof metaRaw === 'string' ? JSON.parse(metaRaw) : metaRaw) : null; } catch (_) {}

    const nextProfiles = Object.create(null);
    if (local && local.profiles && typeof local.profiles === 'object') {
      for (const [k, v] of Object.entries(local.profiles)) {
        if (!isUnsafeKey(k) && v && typeof v === 'object') nextProfiles[k] = v;
      }
    }

    // Merge tombstones first from both PROFILES_KEY and LOCAL_SYNC_META_KEY (prevents resurrecting deleted profiles!)
    const nextDeleted = pruneDel(local?.deletedProfiles);
    for (const [name, delAt] of Object.entries(pruneDel(localMeta?.deletedProfiles))) {
      if (delAt > (nextDeleted[name] || 0)) nextDeleted[name] = delAt;
    }
    const incDeleted = pruneDel(remote.deletedProfiles);
    for (const [name, delAt] of Object.entries(incDeleted)) {
      if (delAt > (nextDeleted[name] || 0)) nextDeleted[name] = delAt;
    }

    let added = 0;
    let updated = 0;
    for (const [k, rEntry] of Object.entries(remote.profiles)) {
      if (isUnsafeKey(k) || !rEntry || typeof rEntry !== 'object') continue;
      const rUpd = Number(rEntry.updatedAt) || 0;
      const delAt = Number(nextDeleted[k]) || 0;
      if (!forceOverwrite && k !== DEFAULT_NAME && delAt > rUpd) continue;
      const lEntry = nextProfiles[k];
      const lUpd = Number(lEntry?.updatedAt) || 0;
      if (!lEntry) {
        nextProfiles[k] = rEntry;
        added++;
        if (delAt && rUpd >= delAt) delete nextDeleted[k];
      } else if (forceOverwrite || rUpd > lUpd) {
        nextProfiles[k] = rEntry;
        updated++;
        if (delAt && rUpd >= delAt) delete nextDeleted[k];
      }
    }

    // Enforce tombstones against existing local profiles
    for (const [name, delAt] of Object.entries(nextDeleted)) {
      if (name === DEFAULT_NAME) continue;
      const cur = nextProfiles[name];
      if (cur && (Number(cur.updatedAt) || 0) < delAt) {
        delete nextProfiles[name];
      }
    }

    // Merge charBindings using charBindingTimes (also reading timestamps from LOCAL_SYNC_META_KEY)
    const nextBindings = Object.create(null);
    const nextBindTimes = Object.create(null);
    const locBind = local?.charBindings && typeof local.charBindings === 'object' ? local.charBindings : {};
    const locBindT = Object.assign(
      {},
      localMeta?.charBindingTimes && typeof localMeta.charBindingTimes === 'object' ? localMeta.charBindingTimes : {},
      local?.charBindingTimes && typeof local.charBindingTimes === 'object' ? local.charBindingTimes : {}
    );
    for (const [ch, prof] of Object.entries(locBind)) {
      if (isUnsafeKey(ch) || isUnsafeKey(prof) || !nextProfiles[prof]) continue;
      nextBindings[ch] = prof;
      nextBindTimes[ch] = Number(locBindT[ch]) || Number(nextProfiles[prof]?.updatedAt) || 0;
    }
    const remBind = remote.charBindings && typeof remote.charBindings === 'object' ? remote.charBindings : {};
    const remBindT = remote.charBindingTimes && typeof remote.charBindingTimes === 'object' ? remote.charBindingTimes : {};
    for (const [ch, prof] of Object.entries(remBind)) {
      if (isUnsafeKey(ch) || isUnsafeKey(prof) || !nextProfiles[prof]) continue;
      const rT = Number(remBindT[ch]) || Number(nextProfiles[prof]?.updatedAt) || now;
      const cT = Number(nextBindTimes[ch]) || 0;
      if (forceOverwrite || !nextBindings[ch] || rT > cT) {
        nextBindings[ch] = prof;
        nextBindTimes[ch] = rT;
      }
    }

    const locAsAt = Math.max(Number(local?.autoSwitchAt) || 0, Number(localMeta?.autoSwitchAt) || 0);
    const remAsAt = Number(remote.autoSwitchAt) || 0;
    let nextAutoSwitch = local ? (local.autoSwitch !== false) : (remote.autoSwitch !== false);
    let nextAutoSwitchAt = locAsAt;
    if (typeof remote.autoSwitch === 'boolean' && (forceOverwrite || !local || remAsAt > locAsAt)) {
      nextAutoSwitch = remote.autoSwitch;
      nextAutoSwitchAt = remAsAt || now;
    }

    const outObj = {
      version: 1,
      activeName: (local && local.activeName && nextProfiles[local.activeName])
        ? local.activeName
        : (nextProfiles[remote.activeName] ? remote.activeName : (nextProfiles[DEFAULT_NAME] ? DEFAULT_NAME : (Object.keys(nextProfiles)[0] || DEFAULT_NAME))),
      autoSwitch: nextAutoSwitch,
      charBindings: nextBindings,
      profiles: nextProfiles
    };
    const outStr = JSON.stringify(outObj);
    const prevStr = local ? JSON.stringify({
      version: 1,
      activeName: local.activeName || DEFAULT_NAME,
      autoSwitch: local.autoSwitch !== false,
      charBindings: local.charBindings || {},
      profiles: local.profiles || {}
    }) : '';
    if (added > 0 || updated > 0 || !local || outStr !== prevStr) {
      gmSet(EDISON_PROFILES_KEY, outStr);
    }
    try {
      const nextMetaObj = Object.assign({}, (localMeta && typeof localMeta === 'object' && !Array.isArray(localMeta)) ? localMeta : { version: 1 }, {
        version: 1,
        autoSwitchAt: nextAutoSwitchAt,
        charBindingTimes: nextBindTimes,
        deletedProfiles: nextDeleted
      });
      const nextMetaStr = JSON.stringify(nextMetaObj);
      if (nextMetaStr !== (typeof metaRaw === 'string' ? metaRaw : '')) {
        gmSet(EDISON_SYNC_META_KEY, nextMetaStr);
      }
    } catch (_) {}

    // Also merge sharedHuntBookmarks if newer
    const rBm = remote.sharedHuntBookmarks;
    if (rBm && Array.isArray(rBm.items) && rBm.items.length > 0) {
      let lBm = null;
      try {
        const lBmRaw = gmGet(EDISON_SHARED_BM_KEY, '');
        lBm = lBmRaw ? (typeof lBmRaw === 'string' ? JSON.parse(lBmRaw) : lBmRaw) : null;
      } catch (_) {}
      const rBmAt = Number(rBm.updatedAt) || 0;
      const lBmAt = Number(lBm?.updatedAt) || 0;
      if (forceOverwrite || !lBm || rBmAt > lBmAt || (!lBm.items?.length && rBm.items.length > 0)) {
        gmSet(EDISON_SHARED_BM_KEY, JSON.stringify({
          version: 1,
          updatedAt: rBmAt || Date.now(),
          items: rBm.items
        }));
      }
    }
    return { added, updated, total: Object.keys(nextProfiles).length };
  }

  function readReloadGuard() {
    try {
      const raw = sessionStorage.getItem(RELOAD_GUARD_KEY);
      if (raw) {
        const p = JSON.parse(raw);
        if (p && typeof p === 'object') return p;
      }
    } catch (_) {}
    const gmRec = readJson(RELOAD_GUARD_KEY);
    return (gmRec && typeof gmRec === 'object') ? gmRec : null;
  }

  function writeReloadGuard(rec) {
    const str = JSON.stringify(rec);
    try { sessionStorage.setItem(RELOAD_GUARD_KEY, str); return; } catch (_) {}
    gmSet(RELOAD_GUARD_KEY, str);
  }

  function clearReloadGuardIfMatched(sha) {
    if (!sha) return;
    const rec = readReloadGuard();
    if (rec && String(rec.sha || '').toLowerCase() === String(sha).toLowerCase()) {
      try { sessionStorage.removeItem(RELOAD_GUARD_KEY); } catch (_) {}
      gmDel(RELOAD_GUARD_KEY);
    }
  }

  function verifyCachePersisted(expectedLen) {
    try {
      const c = gmGet(CODE_KEY, '');
      if (typeof c !== 'string' || c.length < 50000 || !SCRIPT_INTEGRITY_RE.test(c)) return false;
      if (expectedLen && c.length !== expectedLen) return false;
      return true;
    } catch (_) {
      return false;
    }
  }

  function reloadOnceForSha(sha, msg, expectedLen) {
    const normSha = String(sha || '').toLowerCase();
    if (!verifyCachePersisted(expectedLen)) return false;
    const now = Date.now();
    const rec = readReloadGuard();
    const sameWindow = !!(rec && String(rec.sha || '').toLowerCase() === normSha && (now - (Number(rec.at) || 0)) < RELOAD_GUARD_WINDOW_MS);
    const tries = sameWindow ? (Number(rec.tries) || 1) : 0;
    if (normSha && tries >= RELOAD_GUARD_MAX_TRIES) return false;
    if (normSha) writeReloadGuard({ sha: normSha, at: now, tries: tries + 1 });
    showBanner({ tone: 'ok', title: '🐙 Edison GitHub 自動更新', message: msg });
    setTimeout(() => { try { location.reload(); } catch (_) {} }, 350);
    return true;
  }

  function ghHeaders(token, accept) {
    const h = {
      Accept: accept || 'application/vnd.github+json',
      'X-GitHub-Api-Version': '2022-11-28'
    };
    if (token) h.Authorization = 'Bearer ' + token;
    return h;
  }

  async function fetchFromGitHubRawFallback(cfg, cachedMeta, opts) {
    const bust = '?t=' + Date.now();
    const code = await gmRequest(rawGithubUrl(cfg, cfg.branch, cfg.scriptPath) + bust, {}, 20000);
    if (!code || code.length < 50000 || !SCRIPT_INTEGRITY_RE.test(code)) {
      throw new Error('GitHub Raw 腳本不完整（長度 ' + (code ? code.length : 0) + '）');
    }
    const version = extractVersionFromCode(code);
    const contentSha1 = await computeSha1Hex(code);
    const pseudoSha = contentSha1 ? ('raw:' + contentSha1) : ('raw:' + version + ':' + code.length);
    const sameRunning = !!(booted && contentSha1 && runningState.sha1 && runningState.sha1 === contentSha1);
    const scriptUpdated = !booted || !!opts.forceRedownload || !sameRunning;

    let profResult = null;
    if (opts.forceProfiles || cfg.syncProfiles) {
      try {
        const profText = await gmRequest(rawGithubUrl(cfg, cfg.branch, cfg.profilesPath) + bust, {}, 12000);
        profResult = mergeProfilesFromGitHub(profText, !!opts.forceOverwriteProfiles);
      } catch (e) {
        console.warn('[Edison GH Loader] raw profiles.json 同步略過：', e);
      }
    }
    return {
      source: 'github-raw',
      sha: pseudoSha,
      contentSha1,
      treeEtag: cachedMeta?.treeEtag || '',
      version,
      code: scriptUpdated ? code : '',
      scriptUpdated,
      profilesSha: cachedMeta?.profilesSha || '',
      profResult
    };
  }

  async function fetchFromGitHub(cfg, cachedMeta, opts) {
    const apiBase = 'https://api.github.com/repos/' + cfg.repo;
    const treeHeaders = ghHeaders(cfg.token, 'application/vnd.github+json');
    const canUseEtag = !!(booted && cachedMeta && cachedMeta.treeEtag && runningState.sha1 && runningState.sha1 === String(cachedMeta.contentSha1 || '').toLowerCase() && !opts.forceRedownload && !opts.forceProfiles && (!cfg.syncProfiles || !!cachedMeta.profilesSha));
    if (canUseEtag) {
      treeHeaders['If-None-Match'] = cachedMeta.treeEtag;
    }

    let treeRes;
    try {
      treeRes = await gmRequestEx(
        apiBase + '/git/trees/' + encodeURIComponent(cfg.branch) + '?recursive=1',
        treeHeaders,
        8000
      );
    } catch (err) {
      if (!cfg.token && (err?.status === 403 || err?.status === 429)) {
        return fetchFromGitHubRawFallback(cfg, cachedMeta, opts);
      }
      throw err;
    }

    if (treeRes.status === 304) {
      return {
        source: 'github',
        sha: cachedMeta.sha,
        contentSha1: cachedMeta.contentSha1 || '',
        treeEtag: treeRes.etag || cachedMeta.treeEtag,
        version: cachedMeta.version || 'latest',
        code: '',
        scriptUpdated: false,
        profilesSha: cachedMeta.profilesSha || '',
        profResult: null
      };
    }

    const tree = JSON.parse(treeRes.text);
    if (!tree || !Array.isArray(tree.tree)) throw new Error('無法讀取 GitHub 檔案樹');
    const treeEtag = treeRes.etag || cachedMeta?.treeEtag || '';
    // Note: tree.sha from /git/trees/<branch> is a Git tree SHA, which 404s on raw.githubusercontent.com; use branch ref!
    const rawFallbackRef = String(cfg.branch || 'main');

    const scriptNode = tree.tree.find((x) => x && x.type === 'blob' && x.path === cfg.scriptPath);
    if (!scriptNode || !scriptNode.sha) {
      throw new Error('Repo 中找不到腳本：' + cfg.scriptPath);
    }

    let scriptUpdated = false;
    let code = '';
    let version = cachedMeta?.version || 'latest';
    let contentSha1 = cachedMeta?.contentSha1 || '';
    const diskMeta = readJson(META_KEY);
    const tabMatchesNode = !!(booted && runningState.sourceSha && runningState.sourceSha === scriptNode.sha);

    if (opts.forceRedownload || !tabMatchesNode) {
      // Reuse already-downloaded GM cache if another tab just fetched this exact Git blob SHA
      if (!opts.forceRedownload && diskMeta && diskMeta.sha === scriptNode.sha) {
        const diskCode = gmGet(CODE_KEY, '');
        if (typeof diskCode === 'string' && diskCode.length >= 50000 && SCRIPT_INTEGRITY_RE.test(diskCode)) {
          const diskBlobSha = await computeGitBlobSha1Hex(diskCode);
          if (!diskBlobSha || diskBlobSha === String(scriptNode.sha).toLowerCase()) {
            code = diskCode;
            contentSha1 = (await computeSha1Hex(code)) || diskMeta.contentSha1 || '';
            version = extractVersionFromCode(code);
            scriptUpdated = !(booted && contentSha1 && runningState.sha1 === contentSha1);
          }
        }
      }
      if (!code) {
        try {
          code = await gmRequest(
            apiBase + '/git/blobs/' + scriptNode.sha,
            ghHeaders(cfg.token, 'application/vnd.github.raw+json'),
            20000
          );
        } catch (err) {
          if (!cfg.token && (err?.status === 403 || err?.status === 429)) {
            code = await gmRequest(rawGithubUrl(cfg, rawFallbackRef, cfg.scriptPath) + '?t=' + Date.now(), {}, 20000);
          } else {
            throw err;
          }
        }
        if (!code || code.length < 50000 || !SCRIPT_INTEGRITY_RE.test(code)) {
          throw new Error('GitHub 下載的腳本不完整（長度 ' + (code ? code.length : 0) + '）');
        }
        const actualBlobSha = await computeGitBlobSha1Hex(code);
        if ((!actualBlobSha && typeof crypto !== 'undefined' && crypto.subtle) || (actualBlobSha && actualBlobSha !== String(scriptNode.sha).toLowerCase())) {
          throw new Error('GitHub 腳本 Blob SHA-1 校驗不符（預期 ' + String(scriptNode.sha).slice(0, 8) + '，實得 ' + (actualBlobSha || 'empty').slice(0, 8) + '）');
        }
        contentSha1 = await computeSha1Hex(code);
        version = extractVersionFromCode(code);
        scriptUpdated = !!opts.forceRedownload || !booted || !(contentSha1 && runningState.sha1 === contentSha1);
      }
    }

    let profResult = null;
    let profilesSha = cachedMeta?.profilesSha || '';
    let profilesFailed = false;
    const profNode = tree.tree.find((x) => x && x.type === 'blob' && x.path === cfg.profilesPath);
    if (profNode && profNode.sha && (opts.forceProfiles || (cfg.syncProfiles && profNode.sha !== profilesSha))) {
      try {
        let profText = '';
        try {
          profText = await gmRequest(
            apiBase + '/git/blobs/' + profNode.sha,
            ghHeaders(cfg.token, 'application/vnd.github.raw+json'),
            12000
          );
        } catch (err) {
          if (!cfg.token && (err?.status === 403 || err?.status === 429)) {
            profText = await gmRequest(rawGithubUrl(cfg, rawFallbackRef, cfg.profilesPath) + '?t=' + Date.now(), {}, 12000);
          } else {
            throw err;
          }
        }
        profResult = mergeProfilesFromGitHub(profText, !!opts.forceOverwriteProfiles);
        profilesSha = profNode.sha;
      } catch (e) {
        profilesFailed = true;
        console.warn('[Edison GH Loader] profiles.json 同步略過：', e);
      }
    }

    return {
      source: 'github',
      sha: scriptNode.sha,
      contentSha1,
      treeEtag: profilesFailed ? '' : treeEtag,
      version,
      code,
      scriptUpdated,
      profilesSha,
      profResult
    };
  }

  async function fetchFromLocal(cfg, cachedMeta, timeoutMs, opts) {
    const metaRaw = await gmRequest(cfg.localUrl + '/script/meta?t=' + Date.now(), { 'X-Edison-Loader': '1' }, timeoutMs || 1500);
    const meta = JSON.parse(metaRaw);
    if (!meta || meta.ok !== true || !meta.sha1) throw new Error('本機服務回傳無效');
    if (meta.syncCfg && typeof meta.syncCfg === 'object') {
      cachedLocalSyncCfg = meta.syncCfg;
      gmSet(LOCAL_SYNC_CFG_KEY, JSON.stringify(meta.syncCfg));
      try { getR0Ref()?.__L1_localSyncApplyCfg?.(cachedLocalSyncCfg); } catch (_) {}
    }
    const wantSha = String(meta.sha1).toLowerCase();
    const localShaKey = 'local:' + wantSha;
    let code = '';
    let scriptUpdated = false;
    const diskMeta = readJson(META_KEY);
    const forceRedownload = !!(opts && opts.forceRedownload);
    const sameRunning = !!(booted && runningState.sha1 && runningState.sha1 === wantSha);
    if (forceRedownload || !sameRunning) {
      if (!forceRedownload && diskMeta && (diskMeta.sha === localShaKey || diskMeta.contentSha1 === wantSha)) {
        const diskCode = gmGet(CODE_KEY, '');
        if (typeof diskCode === 'string' && diskCode.length >= 50000 && SCRIPT_INTEGRITY_RE.test(diskCode)) {
          const diskSha = await computeSha1Hex(diskCode);
          if (!diskSha || diskSha === wantSha) {
            code = diskCode;
            scriptUpdated = true;
          }
        }
      }
      if (!code) {
        code = await gmRequest(cfg.localUrl + '/script/latest.js?sha=' + encodeURIComponent(meta.sha1) + '&t=' + Date.now(), { 'X-Edison-Loader': '1' }, 15000);
        if (!code || code.length < 50000 || !SCRIPT_INTEGRITY_RE.test(code)) {
          throw new Error('本機腳本不完整');
        }
        const actualSha = await computeSha1Hex(code);
        if (wantSha && ((!actualSha && typeof crypto !== 'undefined' && crypto.subtle) || (actualSha && actualSha !== wantSha))) {
          throw new Error('本機腳本 SHA-1 校驗不符（預期 ' + wantSha.slice(0, 8) + '，實得 ' + (actualSha || 'empty').slice(0, 8) + '）');
        }
        scriptUpdated = true;
      }
    }
    return {
      source: 'local',
      sha: localShaKey,
      contentSha1: wantSha,
      version: String(meta.version || extractVersionFromCode(code || '') || 'latest'),
      code,
      scriptUpdated,
      syncCfg: meta.syncCfg || null
    };
  }

  // 1) Synchronous 0ms Warm Boot from GM cache at document-start (CSP-safe)
  const cachedCode = gmGet(CODE_KEY, '');
  let cachedMeta = readJson(META_KEY);
  let cachedLocalSyncCfg = readJson(LOCAL_SYNC_CFG_KEY);

  function tryWarmBoot(code) {
    if (booted) return true;
    const warmMeta = {
      version: cachedMeta?.version || extractVersionFromCode(code),
      sha: cachedMeta?.sha || '',
      contentSha1: (cachedMeta && Number(cachedMeta.size) === code.length) ? String(cachedMeta.contentSha1 || '').toLowerCase() : '',
      coreAbi: cachedMeta?.coreAbi || extractCoreAbi(code, '')
    };
    try {
      runEdison(code, cachedLocalSyncCfg, warmMeta);
      if (!runningState.sha1) {
        computeSha1Hex(code).then((s) => { if (s && !runningState.sha1) runningState.sha1 = s; }).catch(() => {});
      }
      return true;
    } catch (err) {
      if (err && err._edisonCompileError) {
        console.error('[Edison GH Loader] 快取編譯失敗，清除快取並重新下載：', err);
        cachedMeta = null;
        runningState.sha1 = '';
        runningState.version = '';
        gmSet(CODE_KEY, '');
        gmSet(META_KEY, '');
      } else {
        console.error('[Edison GH Loader] 執行期錯誤（保留快取以防重複執行）：', err);
      }
      return false;
    }
  }

  if (typeof cachedCode === 'string' && cachedCode.length > 50000 && SCRIPT_INTEGRITY_RE.test(cachedCode)) {
    if (document.documentElement || document.head || document.body) {
      tryWarmBoot(cachedCode);
    } else if (typeof MutationObserver === 'function') {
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

  function showManualUpdateBanner(code, nextMeta, canHot, profNote, reasonNote) {
    const contentSha1 = nextMeta.contentSha1 || nextMeta.sha1 || '';
    const acts = [];
    if (canHot) {
      acts.push({
        label: '⚡ 免重整熱更新',
        onClick: async () => {
          if (applyingSha) return;
          if (deferredHotTimer) { clearTimeout(deferredHotTimer); deferredHotTimer = 0; }
          removeBanner();
          const tgtSha = String(contentSha1 || nextMeta.sha || 'manual').toLowerCase();
          applyingSha = tgtSha;
          try {
            const rt = pageWin[ACTIVE_RT_SYM];
            const r = await rt.hotUpdate({
              codeOverride: code,
              metaOverride: Object.assign({}, nextMeta, { sha1: contentSha1 }),
              _loaderCap: HOT_UPDATE_CAP,
              force: true,
              via: 'gh-loader-banner'
            });
            if (r && (r.swapped || r.ok)) {
              markRunning(code, nextMeta);
            } else if (r && !r.swapped && !r.ok) {
              showBanner({ tone: 'warn', title: '⚠ 熱更新未套用', message: r.detail || '請改用重整套用', actions: [{ label: '↻ 立即重整', onClick: () => { try { location.reload(); } catch (_) {} } }, { label: '✕ 關閉', onClick: removeBanner }] });
            }
          } catch (e) {
            showBanner({ tone: 'err', title: '✗ 熱更新異常', message: String(e?.message || e), autoHideMs: 8000 });
          } finally {
            if (applyingSha === tgtSha) applyingSha = '';
          }
        }
      });
    }
    acts.push({ label: '↻ 立即重整套用', onClick: () => { try { location.reload(); } catch (_) {} } });
    acts.push({ label: '✕ 稍後再說', onClick: removeBanner });
    showBanner({
      tone: 'ok',
      title: '🐙 已就緒新版 Edison v' + nextMeta.version,
      message: (reasonNote || (canHot
        ? '可點「⚡ 免重整熱更新」秒速套用（不斷線、不重登）。'
        : '此版本含底層核心變更，按 F5 或點下方按鈕即可切換至最新版。')) + (profNote || ''),
      actions: acts
    });
  }

  async function applyUpdateToRunningTab(code, nextMeta, opts) {
    const targetSha = String(nextMeta.contentSha1 || nextMeta.sha1 || '').toLowerCase();
    const guardSha = targetSha || String(nextMeta.sha || '');
    if (targetSha && runningState.sha1 === targetSha) return { ok: true, skipped: true };
    if (applyingSha) {
      pendingUpdate = { code, meta: nextMeta };
      return { ok: false, busy: true };
    }
    if (deferredHotTimer) { clearTimeout(deferredHotTimer); deferredHotTimer = 0; }
    applyingSha = guardSha;
    pendingUpdate = { code, meta: nextMeta };
    try {
      const __r0Ref = getR0Ref();
      const inWorld = !!(__r0Ref && __r0Ref.G && __r0Ref.G.inWorld);
      if (!inWorld) {
        if (!reloadOnceForSha(guardSha, '✨ 偵測到新版 Edison v' + nextMeta.version + '，自動重整套用中…', code.length)) {
          showManualUpdateBanner(code, nextMeta, false, opts?.profNote, '新版 v' + nextMeta.version + ' 已寫入快取，請按 F5 重整完成套用。');
        }
        return { ok: true, reloading: true };
      }

      const rt = pageWin[ACTIVE_RT_SYM];
      const cSlot = getCoreSlot();
      const newAbi = nextMeta.coreAbi || extractCoreAbi(code, '');
      const canHot = !!(rt && typeof rt.hotUpdate === 'function' && cSlot && newAbi && cSlot.coreAbi === newAbi);
      const autoHot = getGhCfg().autoHotUpdate !== false;

      if (canHot && autoHot && !opts?.bannerOnly) {
        if (isActivelyInPk()) {
          showManualUpdateBanner(code, nextMeta, true, opts?.profNote, '目前處於 PK／手動操作中，已暫緩自動熱更新；結束後會自動套用，也可隨時手動點選。');
          if (!deferredHotTimer) {
            deferredHotTimer = setTimeout(() => {
              deferredHotTimer = 0;
              if (pendingUpdate && runningState.sha1 !== pendingUpdate.meta.contentSha1) {
                applyUpdateToRunningTab(pendingUpdate.code, pendingUpdate.meta, {});
              }
            }, 8000);
          }
          return { ok: true, deferred: true };
        }
        if (opts?.staggerMs > 0) await sleep(opts.staggerMs);
        if (targetSha && runningState.sha1 === targetSha) return { ok: true, skipped: true };
        const pendingGuard = String(pendingUpdate?.meta?.contentSha1 || pendingUpdate?.meta?.sha1 || pendingUpdate?.meta?.sha || '').toLowerCase();
        if (pendingGuard && pendingGuard !== guardSha.toLowerCase()) return { ok: true, skipped: true };
        if (runningState.version && nextMeta.version && compareSemver(nextMeta.version, runningState.version) < 0) return { ok: true, skipped: true };
        try {
          const r = await rt.hotUpdate({
            codeOverride: code,
            metaOverride: Object.assign({}, nextMeta, { sha1: targetSha }),
            _loaderCap: HOT_UPDATE_CAP,
            force: true,
            via: opts?.via || 'gh-loader-auto'
          });
          if (r && (r.swapped || r.ok)) {
            markRunning(code, nextMeta);
            showBanner({
              tone: 'ok',
              title: '⚡ 已自動免重整更新至 v' + nextMeta.version,
              message: '不斷線即時套用完成（#' + targetSha.slice(0, 8) + '）。' + (opts?.profNote || ''),
              autoHideMs: 5000
            });
            return { ok: true, swapped: true };
          }
        } catch (e) {
          console.warn('[Edison GH Loader] 自動免重整熱更新失敗，改顯示手動橫幅：', e);
        }
      }

      showManualUpdateBanner(code, nextMeta, canHot, opts?.profNote);
      return { ok: true, prompted: true };
    } finally {
      if (applyingSha === guardSha) applyingSha = '';
      const queued = pendingUpdate;
      const queuedSha = String(queued?.meta?.contentSha1 || queued?.meta?.sha1 || '').toLowerCase();
      const queuedGuard = queuedSha || String(queued?.meta?.sha || '');
      if (!applyingSha && queued && queuedGuard && queuedGuard !== guardSha && (!queuedSha || queuedSha !== runningState.sha1)) {
        setTimeout(() => {
          if (!applyingSha && pendingUpdate && String(pendingUpdate.meta?.contentSha1 || pendingUpdate.meta?.sha1 || pendingUpdate.meta?.sha || '') === queuedGuard) {
            applyUpdateToRunningTab(pendingUpdate.code, pendingUpdate.meta, {}).catch(() => {});
          }
        }, 50);
      }
    }
  }

  if (typeof GM_addValueChangeListener === 'function') {
    try {
      GM_addValueChangeListener(META_KEY, async (_k, _o, newVal, remote) => {
        if (!remote || !newVal) return;
        try {
          const parsed = typeof newVal === 'string' ? JSON.parse(newVal) : newVal;
          if (!parsed || typeof parsed !== 'object') return;
          cachedMeta = parsed;
          const newSha = String(parsed.contentSha1 || '').toLowerCase();
          if (!booted || !newSha || newSha === runningState.sha1) return;
          if (runningState.version && parsed.version && compareSemver(parsed.version, runningState.version) < 0) return;
          const sharedCode = gmGet(CODE_KEY, '');
          if (typeof sharedCode !== 'string' || sharedCode.length < 50000 || !SCRIPT_INTEGRITY_RE.test(sharedCode)) return;
          const actualSha = await computeSha1Hex(sharedCode);
          if (actualSha && actualSha !== newSha) return;
          const staggerMs = 400 + Math.floor(Math.random() * 2000);
          await applyUpdateToRunningTab(sharedCode, Object.assign({}, parsed, { contentSha1: newSha, sha1: newSha }), { staggerMs, via: 'gh-loader-cross-tab' });
        } catch (_) {}
      });
    } catch (_) {}
  }

  try {
    Object.defineProperty(pageWin, LOADER_API_SYM, {
      value: Object.freeze({
        loader: 'github',
        version: LOADER_VERSION,
        verifyHotCap: (cap) => typeof cap === 'string' && cap === HOT_UPDATE_CAP,
        compile: compileViaInlineScript,
        invokeCompiled: (fn, syncCfg) => invokeCompiledEdison(fn, syncCfg || cachedLocalSyncCfg),
        notifyRunning: (info) => {
          if (!info || typeof info !== 'object') return;
          if (info.version) runningState.version = String(info.version);
          if (info.sha1) runningState.sha1 = String(info.sha1).toLowerCase();
          if (info.coreAbi) runningState.coreAbi = String(info.coreAbi);
          runningState.bootedAt = Date.now();
          clearReloadGuardIfMatched(runningState.sha1);
        },
        saveCache: (code, meta) => {
          if (typeof code === 'string' && code.length > 50000 && SCRIPT_INTEGRITY_RE.test(code)) {
            gmSet(CODE_KEY, code);
            if (meta && typeof meta === 'object') {
              const rawSha = String(meta.contentSha1 || meta.sha1 || '').toLowerCase();
              const parsedVer = extractVersionFromCode(code);
              cachedMeta = Object.assign({}, cachedMeta || {}, {
                version: (parsedVer && parsedVer !== 'latest') ? parsedVer : (meta.version || 'latest'),
                sha: meta.sha || cachedMeta?.sha || (rawSha ? 'local:' + rawSha : ''),
                contentSha1: /^[0-9a-f]{40}$/.test(rawSha) ? rawSha : (cachedMeta?.contentSha1 || ''),
                coreAbi: extractCoreAbi(code, '') || meta.coreAbi || '',
                size: code.length,
                updatedAt: Date.now()
              });
              gmSet(META_KEY, JSON.stringify(cachedMeta));
            }
          }
        },
        clearCache: () => {
          cachedMeta = null;
          gmDel(CODE_KEY);
          gmDel(META_KEY);
        },
        info: () => ({
          loader: 'github',
          version: LOADER_VERSION,
          booted,
          source: cachedMeta?.source || '',
          runningVersion: runningState.version,
          runningSha1: runningState.sha1,
          cachedVersion: cachedMeta?.version || '',
          cachedSha: cachedMeta?.sha || '',
          contentSha1: cachedMeta?.contentSha1 || '',
          cachedSize: Number(cachedMeta?.size) || 0,
          autoHotUpdate: getGhCfg().autoHotUpdate,
          lastSyncOkAt
        }),
        fetchLatest: async (opts) => {
          const cfg = getGhCfg();
          const fetchOpts = { forceRedownload: !!(opts && opts.forceRedownload) };
          const metaForCheck = opts?.forceRedownload ? null : cachedMeta;
          let r = null;
          if (cfg.mode === 'local-first') {
            try { r = await fetchFromLocal(cfg, metaForCheck, 2500, fetchOpts); } catch (_) { r = await fetchFromGitHub(cfg, metaForCheck, fetchOpts); }
          } else if (cfg.mode === 'github-first') {
            try { r = await fetchFromGitHub(cfg, metaForCheck, fetchOpts); } catch (_) { r = await fetchFromLocal(cfg, metaForCheck, 2500, fetchOpts); }
          } else {
            r = await fetchFromGitHub(cfg, metaForCheck, fetchOpts);
          }
          const code = (r && r.code) || gmGet(CODE_KEY, '');
          if (!code || code.length < 50000 || !SCRIPT_INTEGRITY_RE.test(code)) return { ok: false, error: '找不到有效腳本內容' };
          // Always return raw content SHA-1 in meta.sha1 so __edPerformHotUpdate integrity check passes for all sources!
          const contentSha1 = (await computeSha1Hex(code)) || (r?.contentSha1 || '');
          const nextMeta = {
            source: r?.source || cachedMeta?.source || 'github',
            version: r?.version || extractVersionFromCode(code),
            sha: r?.sha || cachedMeta?.sha || '',
            contentSha1,
            sha1: contentSha1,
            coreAbi: extractCoreAbi(code, ''),
            treeEtag: typeof r?.treeEtag === 'string' ? r.treeEtag : (cachedMeta?.treeEtag || ''),
            profilesSha: r?.profilesSha || cachedMeta?.profilesSha || '',
            size: code.length,
            updatedAt: Date.now(),
            syncCfg: r?.syncCfg || cachedLocalSyncCfg || null
          };
          if (r?.scriptUpdated && r.code) {
            gmSet(CODE_KEY, code);
            gmSet(META_KEY, JSON.stringify({
              source: nextMeta.source,
              version: nextMeta.version,
              sha: nextMeta.sha,
              contentSha1: nextMeta.contentSha1,
              coreAbi: nextMeta.coreAbi,
              treeEtag: nextMeta.treeEtag,
              profilesSha: nextMeta.profilesSha,
              size: nextMeta.size,
              updatedAt: nextMeta.updatedAt
            }));
            cachedMeta = nextMeta;
          }
          return { ok: true, code, meta: nextMeta };
        },
        hotUpdate: (opts) => {
          const rt = pageWin[ACTIVE_RT_SYM];
          if (!rt || typeof rt.hotUpdate !== 'function') return Promise.resolve({ ok: false, needsReload: true, detail: '目前腳本版本尚未支援免重整熱更新' });
          return rt.hotUpdate(opts || {});
        }
      }),
      configurable: false,
      enumerable: false,
      writable: false
    });
  } catch (_) {}

  // 2) Live sync check (GitHub / Local dual-source)
  let checking = false;
  async function checkAndSync(opts) {
    opts = opts || {};
    if (checking) return { ok: false, error: '同步中，請稍候' };
    checking = true;
    lastSyncCheckAt = Date.now();
    try {
      const cfg = getGhCfg();
      let res = null;

      if (cfg.mode === 'local-first') {
        try {
          res = await fetchFromLocal(cfg, cachedMeta, 1400, opts);
        } catch (_) {
          res = await fetchFromGitHub(cfg, cachedMeta, opts);
        }
      } else if (cfg.mode === 'github-first') {
        const shouldProbeLocal = !booted || !cachedLocalSyncCfg || !!opts.forceManual;
        const localProbe = shouldProbeLocal
          ? gmRequest(cfg.localUrl + '/script/meta?t=' + Date.now(), { 'X-Edison-Loader': '1' }, 700)
            .then((raw) => {
              try {
                const m = JSON.parse(raw);
                if (m?.syncCfg) {
                  cachedLocalSyncCfg = m.syncCfg;
                  gmSet(LOCAL_SYNC_CFG_KEY, JSON.stringify(cachedLocalSyncCfg));
                }
              } catch (_) {}
            })
            .catch(() => {})
          : Promise.resolve();
        try {
          res = await fetchFromGitHub(cfg, cachedMeta, opts);
          if (!booted && !cachedLocalSyncCfg) await localProbe;
        } catch (ghErr) {
          try {
            res = await fetchFromLocal(cfg, cachedMeta, 1500, opts);
          } catch (_) {
            throw ghErr;
          }
        }
      } else {
        res = await fetchFromGitHub(cfg, cachedMeta, opts);
      }

      lastSyncOkAt = Date.now();
      retryFailCount = 0;
      if (retryTimer) { clearTimeout(retryTimer); retryTimer = 0; }

      const contentSha1 = res.code
        ? ((await computeSha1Hex(res.code)) || res.contentSha1 || '')
        : (res.contentSha1 || cachedMeta?.contentSha1 || '');
      const nextMeta = {
        source: res.source,
        version: res.version,
        sha: res.sha,
        contentSha1,
        sha1: contentSha1,
        coreAbi: res.code ? extractCoreAbi(res.code, '') : (cachedMeta?.coreAbi || ''),
        treeEtag: typeof res.treeEtag === 'string' ? res.treeEtag : (cachedMeta?.treeEtag || ''),
        profilesSha: res.profilesSha || cachedMeta?.profilesSha || '',
        size: res.code ? res.code.length : (cachedMeta?.size || 0),
        updatedAt: Date.now()
      };

      // Guard against accidental downgrade across dual-source (e.g. local 7.2.12 vs older GitHub 7.2.3)
      const isDowngrade = !!(booted && !opts.forceRedownload && runningState.version && nextMeta.version && compareSemver(nextMeta.version, runningState.version) < 0);
      const effectiveUpdated = !isDowngrade && res.scriptUpdated && !!res.code;

      if (effectiveUpdated) {
        gmSet(CODE_KEY, res.code);
      }
      if (!isDowngrade) {
        const metaChanged = !cachedMeta ||
          cachedMeta.source !== nextMeta.source ||
          cachedMeta.version !== nextMeta.version ||
          cachedMeta.sha !== nextMeta.sha ||
          cachedMeta.contentSha1 !== nextMeta.contentSha1 ||
          cachedMeta.treeEtag !== nextMeta.treeEtag ||
          cachedMeta.profilesSha !== nextMeta.profilesSha ||
          cachedMeta.size !== nextMeta.size;
        if (metaChanged) {
          gmSet(META_KEY, JSON.stringify({
            source: nextMeta.source,
            version: nextMeta.version,
            sha: nextMeta.sha,
            contentSha1: nextMeta.contentSha1,
            coreAbi: nextMeta.coreAbi,
            treeEtag: nextMeta.treeEtag,
            profilesSha: nextMeta.profilesSha,
            size: nextMeta.size,
            updatedAt: nextMeta.updatedAt
          }));
          cachedMeta = nextMeta;
        }
      }

      if (effectiveUpdated) {
        if (!booted) {
          removeBanner();
          const mainAlreadyInDom = !!(document.querySelector && document.querySelector('script[src*="/js/main"]'));
          if (document.readyState === 'loading' && !mainAlreadyInDom) {
            runEdison(res.code, res.syncCfg || cachedLocalSyncCfg, nextMeta);
            setTimeout(() => {
              const __r0Ref = getR0Ref();
              const coreOk = !!(__r0Ref && __r0Ref.__L1_edisonCoreBoot);
              const hasMain = !!(document.querySelector && document.querySelector('script[src*="/js/main"]'));
              if (!coreOk && hasMain) {
                reloadOnceForSha(nextMeta.contentSha1 || nextMeta.sha, '已從 GitHub 同步 Edison v' + nextMeta.version + '，自動重整套用核心補丁…', res.code.length);
              }
            }, 2200);
          } else {
            if (!reloadOnceForSha(nextMeta.contentSha1 || nextMeta.sha, '✓ 已從 GitHub 下載 Edison v' + nextMeta.version + '，自動重整套用中…', res.code.length)) {
              try { runEdison(res.code, res.syncCfg || cachedLocalSyncCfg, nextMeta); } catch (_) {}
            }
          }
        } else {
          const profNote = (res.profResult && (res.profResult.added || res.profResult.updated))
            ? ('\n（同時已合併設定檔：新增 ' + res.profResult.added + ' 組、更新 ' + res.profResult.updated + ' 組）')
            : '';
          await applyUpdateToRunningTab(res.code, nextMeta, {
            profNote,
            via: opts.forceManual ? 'gh-loader-manual' : 'gh-loader-auto'
          });
        }
      } else if (res.profResult && (res.profResult.added > 0 || res.profResult.updated > 0)) {
        showBanner({
          tone: 'ok',
          title: '📥 已從 GitHub 同步角色設定檔',
          message: '新增 ' + res.profResult.added + ' 組、更新 ' + res.profResult.updated + ' 組（共 ' + res.profResult.total + ' 組）。按 F5 重新整理即可套用新設定。',
          autoHideMs: 10000,
          actions: [
            { label: '↻ 立即重整', onClick: () => { try { location.reload(); } catch (_) {} } },
            { label: '✕ 關閉', onClick: removeBanner }
          ]
        });
      } else if (opts.forceManual) {
        showBanner({
          tone: 'ok',
          title: isDowngrade ? '✓ 本機版本較新（已保留）' : '✓ 已是 GitHub 最新版',
          message: '目前執行：v' + (runningState.version || nextMeta.version) + '（遠端：v' + nextMeta.version + ' · ' + cfg.repo + '@' + cfg.branch + '）',
          autoHideMs: 5000
        });
      }

      return { ok: true, version: isDowngrade ? runningState.version : nextMeta.version, updated: effectiveUpdated, skippedDowngrade: isDowngrade, profResult: res.profResult };
    } catch (err) {
      const msg = String(err?.message || err);
      if (!booted || opts.forceManual) {
        if (err?.status === 401 || err?.status === 404) {
          showSettingsModal('GitHub 驗證失敗：' + msg);
        } else {
          showBanner({
            tone: 'warn',
            title: '⚠ Edison GitHub 載入殼連線異常',
            message: '原因：' + msg + (booted ? '\n目前繼續以本機快取版本運作。' : ''),
            actions: [
              { label: '↻ 重試', onClick: () => checkAndSync({ forceManual: true }) },
              { label: '⚙ 設定 Token', onClick: () => showSettingsModal('') },
              { label: '✕ 隱藏', onClick: removeBanner }
            ]
          });
        }
      }
      if (!booted && !retryTimer) {
        retryFailCount++;
        const waitMs = retryFailCount <= 2 ? 5000 : (retryFailCount <= 5 ? 15000 : 45000);
        retryTimer = setTimeout(() => {
          retryTimer = 0;
          if (!booted && !document.hidden && !checking) checkAndSync();
        }, waitMs);
      }
      return { ok: false, error: msg };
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

  if (typeof setInterval === 'function') {
    setInterval(() => {
      if (document.hidden || checking) return;
      if ((Date.now() - lastSyncCheckAt) < (PERIODIC_CHECK_MS - 10000)) return;
      checkAndSync();
    }, PERIODIC_CHECK_MS);
  }

  // Register Tampermonkey menu commands
  if (typeof GM_registerMenuCommand === 'function') {
    try {
      GM_registerMenuCommand('⚡ 免重整熱更新 (不斷線)', async () => {
        const rt = pageWin[ACTIVE_RT_SYM];
        if (rt && typeof rt.hotUpdate === 'function') {
          try {
            const r = await rt.hotUpdate({ force: true, via: 'gh-menu' });
            if (r && (r.swapped || r.ok) && cachedMeta) {
              markRunning(gmGet(CODE_KEY, ''), cachedMeta);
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
      GM_registerMenuCommand('📊 檢視載入殼狀態 / 版本', () => {
        const rt = pageWin[ACTIVE_RT_SYM];
        const liveVer = (rt && typeof rt.info === 'function' ? rt.info()?.version : '') || cachedMeta?.version || '尚未載入';
        const kb = cachedMeta?.size ? (Math.round(cachedMeta.size / 102.4) / 10) + ' KB' : '0 KB';
        const cfg = getGhCfg();
        showBanner({
          tone: booted ? 'ok' : 'warn',
          title: '📊 Edison GitHub 載入殼狀態',
          message:
            '載入殼版本：' + LOADER_VERSION +
            '\n目前腳本：v' + liveVer + '（' + kb + '）' +
            '\n來源：' + (cachedMeta?.source || cfg.mode) + ' · ' + cfg.repo + '@' + cfg.branch +
            '\nSHA-1：#' + (cachedMeta?.contentSha1 || cachedMeta?.sha || '—').slice(0, 12),
          autoHideMs: 10000,
          actions: [
            { label: '🔄 檢查更新', onClick: () => checkAndSync({ forceManual: true }) },
            { label: '✕ 關閉', onClick: removeBanner }
          ]
        });
      });
      GM_registerMenuCommand('🔄 立即檢查 GitHub 腳本更新', () => { checkAndSync({ forceManual: true }); });
      GM_registerMenuCommand('📥 立即從 GitHub 拉取設定檔 (profiles.json)', () => {
        checkAndSync({ forceManual: true, forceProfiles: true, forceOverwriteProfiles: true });
      });
      GM_registerMenuCommand('⚙ 切換「遊戲中自動免重整熱更新」', () => {
        const next = saveGhCfg({ autoHotUpdate: !getGhCfg().autoHotUpdate });
        showBanner({
          tone: 'ok',
          title: '⚙ 載入殼自動熱更新設定',
          message: '遊戲中偵測新版時自動免重整熱更新：' + (next.autoHotUpdate ? '已開啟（推薦）' : '已關閉（僅顯示提示橫幅）'),
          autoHideMs: 4500
        });
      });
      GM_registerMenuCommand('⚙ 設定 GitHub Repo 與更新來源模式', () => { showSettingsModal(''); });
      GM_registerMenuCommand('🗑 清除快取並重新從 GitHub 下載', () => {
        gmSet(CODE_KEY, '');
        gmSet(META_KEY, '');
        cachedMeta = null;
        checkAndSync({ forceManual: true, forceRedownload: true, forceProfiles: true });
      });
    } catch (_) {}
  }

  checkAndSync();
})();
