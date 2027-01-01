'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const SRC = fs.readFileSync(path.join(__dirname, 'Edison修改器-latest.user.js'), 'utf8');

function extractBlock(startMarker, endMarker) {
  const s = SRC.indexOf(startMarker);
  assert.ok(s >= 0, 'missing start marker: ' + startMarker);
  const e = SRC.indexOf(endMarker, s);
  assert.ok(e > s, 'missing end marker: ' + endMarker);
  return SRC.slice(s, e);
}

const DEEP_BLOCK = extractBlock(
  'if(!__bootState.globalHooks.privacyFpDeepShieldInstalled)',
  'const __PRIVACY_RESIDUAL_FP_RE='
);

test('Userscript Privacy Shield v2: non-constructible native wrappers, cross-realm iframe toString & symbol hiding', () => {
  // Create a simulated main realm + fresh iframe sub-realm inside vm
  const subRealm = vm.createContext({});
  vm.runInContext(`
    var window = this;
    function Navigator() {}
    Object.defineProperties(Navigator.prototype, {
      hardwareConcurrency: { get() { return 32; }, configurable: true, enumerable: true },
      deviceMemory: { get() { return 32; }, configurable: true, enumerable: true },
      platform: { get() { return 'Linux x86_64'; }, configurable: true, enumerable: true },
      webdriver: { get() { return true; }, configurable: true, enumerable: true },
      language: { get() { return 'en-US'; }, configurable: true, enumerable: true },
      languages: { get() { return ['en-US']; }, configurable: true, enumerable: true },
      maxTouchPoints: { get() { return 5; }, configurable: true, enumerable: true }
    });
    Navigator.prototype.getGamepads = function getGamepads() { return [{ id: 'USB-PAD' }]; };
    var navigator = Object.create(Navigator.prototype);
    function WebGLRenderingContext() {}
    WebGLRenderingContext.prototype.getParameter = function getParameter(p) {
      if (p === 37445) return 'REAL_VENDOR';
      if (p === 37446) return 'REAL_GPU_LEAK';
      return 0;
    };
    WebGLRenderingContext.prototype.getShaderPrecisionFormat = function getShaderPrecisionFormat() {
      return { rangeMin: 1, rangeMax: 1, precision: 1 };
    };
    function WebGLShaderPrecisionFormat() {}
    function RTCPeerConnection(cfg) { this._cfg = cfg; }
    RTCPeerConnection.prototype.setConfiguration = function setConfiguration(cfg) { this._cfg = cfg; };
    function Screen() {}
    Object.defineProperties(Screen.prototype, {
      width: { get() { return 3440; }, configurable: true, enumerable: true },
      height: { get() { return 1440; }, configurable: true, enumerable: true },
      availWidth: { get() { return 3440; }, configurable: true, enumerable: true },
      availHeight: { get() { return 1400; }, configurable: true, enumerable: true },
      colorDepth: { get() { return 30; }, configurable: true, enumerable: true },
      pixelDepth: { get() { return 30; }, configurable: true, enumerable: true },
      isExtended: { get() { return true; }, configurable: true, enumerable: true }
    });
    var screen = Object.create(Screen.prototype);
    var devicePixelRatio = 2;
    var outerWidth = 1280, outerHeight = 720, innerWidth = 1260, innerHeight = 680;
    var document = { defaultView: window, createElement() { return {}; } };
    function fetch() { return Promise.resolve({ ok: true }); }
  `, subRealm);

  const mainRealm = vm.createContext({
    URL,
    Blob,
    Int32Array,
    Float32Array,
    Uint8Array,
    Uint8ClampedArray,
    setTimeout,
    clearTimeout,
    __subRealm: vm.runInContext('this', subRealm)
  });

  vm.runInContext(`
    var window = this;
    var location = { href: 'https://s2.webl1.com/', origin: 'https://s2.webl1.com', hostname: 's2.webl1.com', host: 's2.webl1.com', pathname: '/' };
    function Navigator() {}
    Object.defineProperties(Navigator.prototype, {
      hardwareConcurrency: { get() { return 32; }, configurable: true, enumerable: true },
      deviceMemory: { get() { return 32; }, configurable: true, enumerable: true },
      platform: { get() { return 'Win32'; }, configurable: true, enumerable: true },
      webdriver: { get() { return true; }, configurable: true, enumerable: true },
      language: { get() { return 'en-US'; }, configurable: true, enumerable: true },
      languages: { get() { return ['en-US']; }, configurable: true, enumerable: true },
      maxTouchPoints: { get() { return 5; }, configurable: true, enumerable: true },
      userAgent: { get() { return 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/134.0.6998.89'; }, configurable: true, enumerable: true }
    });
    Navigator.prototype.getGamepads = function getGamepads() { return [{ id: 'USB-PAD' }]; };
    var navigator = Object.create(Navigator.prototype);
    function Screen() {}
    Object.defineProperties(Screen.prototype, {
      width: { get() { return 3840; }, configurable: true, enumerable: true },
      height: { get() { return 2160; }, configurable: true, enumerable: true },
      availWidth: { get() { return 3840; }, configurable: true, enumerable: true },
      availHeight: { get() { return 2112; }, configurable: true, enumerable: true },
      colorDepth: { get() { return 24; }, configurable: true, enumerable: true },
      pixelDepth: { get() { return 24; }, configurable: true, enumerable: true },
      isExtended: { get() { return true; }, configurable: true, enumerable: true }
    });
    var screen = Object.create(Screen.prototype);
    var devicePixelRatio = 1;
    var outerWidth = 2200, outerHeight = 1200, innerWidth = 2180, innerHeight = 1140;
    function matchMedia(q) { return { media: q, matches: false, addEventListener() {} }; }
    var __canvasMode = 'flat';
    function CanvasRenderingContext2D() {}
    CanvasRenderingContext2D.prototype.getImageData = function getImageData(sx, sy, sw, sh) {
      const d = new Uint8ClampedArray(sw * sh * 4);
      for (let y = 0; y < sh; y++) {
        for (let x = 0; x < sw; x++) {
          const i = (y * sw + x) * 4;
          if (__canvasMode === 'flat') {
            d[i] = 120; d[i + 1] = 140; d[i + 2] = 160; d[i + 3] = 255;
          } else {
            // High-contrast diagonal edge & text-like strokes
            const edge = ((x + y) % 5 === 0) ? 230 : 40;
            d[i] = edge; d[i + 1] = (edge + 30) & 255; d[i + 2] = (255 - edge); d[i + 3] = 255;
          }
        }
      }
      return { width: sw, height: sh, data: d };
    };
    CanvasRenderingContext2D.prototype.measureText = function measureText(t) {
      return { width: t.length * 8, actualBoundingBoxLeft: 0, actualBoundingBoxRight: t.length * 8 };
    };
    function HTMLCanvasElement() {}
    HTMLCanvasElement.prototype.toDataURL = function toDataURL() { return 'data:image/png;base64,AAA'; };
    function WebGLRenderingContext() {}
    WebGLRenderingContext.prototype.getParameter = function getParameter(p) { return p; };
    WebGLRenderingContext.prototype.getShaderPrecisionFormat = function getShaderPrecisionFormat() { return { rangeMin: 1, rangeMax: 1, precision: 1 }; };
    function WebGLShaderPrecisionFormat() {}
    function RTCPeerConnection(cfg) { this._cfg = cfg; }
    RTCPeerConnection.prototype.setConfiguration = function setConfiguration(cfg) { this._cfg = cfg; };
    function Performance() {}
    Performance.prototype.getEntriesByType = function getEntriesByType() {
      return [
        { name: 'https://s2.webl1.com/js/main.js', entryType: 'resource' },
        { name: 'https://api.ipify.org?format=json', entryType: 'resource' },
        { name: 'http://127.0.0.1:38945/api/health', entryType: 'resource' },
        { name: 'blob:https://s2.webl1.com/own-core-blob', entryType: 'resource' }
      ];
    };
    var performance = Object.create(Performance.prototype);
    function HTMLIFrameElement() {}
    Object.defineProperty(HTMLIFrameElement.prototype, 'contentWindow', {
      get() { return __subRealm; }, configurable: true, enumerable: true
    });
    function Worker(url, opts) { this.url = url; this.opts = opts; }
    var __bootState = { globalHooks: {}, ownBlobUrls: new Set(['blob:https://s2.webl1.com/own-core-blob']) };
    var __edOwnBlobUrls = __bootState.ownBlobUrls;
    var __edTrackOwnBlobUrl = (u) => { __edOwnBlobUrls.add(u); return u; };
    var __edisonBgWorkerUrl = 'blob:https://s2.webl1.com/edison-bg-clock';
    var __r0 = { L1_MOD: { privacyShieldOn: true, privacyRuntimeApiShieldOn: true, privacyBlockBeaconNetOn: true, privacyBlockPerfBeaconOn: true, diagStealthOn: true, privacyVirtualProfile: 'rtx4060', privacyIsolateMode: 'chrome', privacyFpSalt: '' } };
    var chromeFpRt = { grp: 0, tabId: 'a1b2c3d4e5f60708' };
    var privacyShieldState = { beaconNetBlockedCount: 0, beaconNetBreakdown: {}, perfBeaconBlocked: false, perfBeaconCount: 0 };
    var diagStealthState = {};
    var __privacySameSiteHost = (h) => h === 's2.webl1.com' || h.endsWith('.webl1.com');
    var __PRIVACY_BEACON_PATH_RE = /^\\/api\\/(?:diag|perf|beacon|fp|clientlog|vfb|telemetry|metrics|hwlog|analytics|collect|trace|heartbeat|fplog|diaglog)(?:\\/|$)/i;
    var __privacyIsBlockedTelemetryUrl = (raw) => { try { var u = new URL(String(raw || ''), location.href); return __privacySameSiteHost(u.hostname) && __PRIVACY_BEACON_PATH_RE.test(u.pathname); } catch (_) { return false; } };
    var __privacySnapshotIdentity = () => ({ fpTag: '123456789abc', key: 'rtx4060' });
    var buildVirtualHwInfo = () => ({
      key: 'rtx4060',
      hwStr: 'v=1;glv=Google Inc. (NVIDIA);glr=ANGLE (NVIDIA, NVIDIA GeForce RTX 4060 Direct3D11 vs_5_0 ps_5_0, D3D11);scr=1920x1080x24;avl=1920x1032;dpr=100;cpu=16;mem=8;tz=Asia/Taipei/-480;lng=zh-TW,zh,en-US,en;plt=Win32;tch=0;auc=48000/2/100;uad=Windows/15.0.0/x86/64/;gpu=nvidia/ada//;mq=slfh-'
    });
    window[Symbol.for('edison.loader.api.v1')] = { ok: true };
    window[Symbol.for('__w_rt_state_v1')] = { gen: 1 };
    window[Symbol.for('normal.app.sym')] = 42;
  `, mainRealm);

  vm.runInContext(DEEP_BLOCK, mainRealm);

  // 1. Direct Symbol access still works, but Object.getOwnPropertySymbols & Reflect.ownKeys hide Edison symbols
  assert.equal(vm.runInContext('window[Symbol.for("edison.loader.api.v1")].ok', mainRealm), true);
  const visibleSyms = vm.runInContext('Object.getOwnPropertySymbols(window).map(s => s.description)', mainRealm);
  assert.ok(!visibleSyms.includes('edison.loader.api.v1'));
  assert.ok(!visibleSyms.includes('__w_rt_state_v1'));
  assert.ok(visibleSyms.includes('normal.app.sym'));
  const visibleOwn = vm.runInContext('Reflect.ownKeys(window).filter(k => typeof k === "symbol").map(s => s.description)', mainRealm);
  assert.ok(!visibleOwn.includes('edison.loader.api.v1'));

  // 2. Wrapped methods are non-constructible and report exact native toString
  assert.throws(() => vm.runInContext('new HTMLCanvasElement.prototype.toDataURL()', mainRealm), {
    name: 'TypeError',
    message: /not a constructor/
  });
  assert.equal(
    vm.runInContext('Function.prototype.toString.call(Object.getOwnPropertyDescriptor(Navigator.prototype, "hardwareConcurrency").get)', mainRealm),
    'function get hardwareConcurrency() { [native code] }'
  );

  // 3. Cross-realm iframe propagation: accessing iframe.contentWindow patches subRealm & shares nativeFns
  const iframeCheck = vm.runInContext(`
    const ifr = Object.create(HTMLIFrameElement.prototype);
    const sw = ifr.contentWindow;
    ({
      toStringCheck: sw.Function.prototype.toString.call(window.HTMLCanvasElement.prototype.toDataURL),
      subCpu: sw.navigator.hardwareConcurrency,
      subPlat: sw.navigator.platform,
      subWebdriver: sw.navigator.webdriver,
      subGlr: sw.WebGLRenderingContext.prototype.getParameter(37446),
      subGamepadsNull: sw.navigator.getGamepads().every(g => g === null),
      subHiddenSyms: sw.Object.getOwnPropertySymbols(window).map(s => s.description)
    });
  `, mainRealm);
  assert.equal(iframeCheck.toStringCheck, 'function toDataURL() { [native code] }');
  assert.equal(iframeCheck.subCpu, 16);
  assert.equal(iframeCheck.subPlat, 'Win32');
  assert.equal(iframeCheck.subWebdriver, false);
  assert.match(iframeCheck.subGlr, /RTX 4060/);
  assert.equal(iframeCheck.subGamepadsNull, true);
  assert.ok(!iframeCheck.subHiddenSyms.includes('edison.loader.api.v1'));

  // 4. Physical screen clamping: outerWidth=2200 > 1920 => clamps up to 2560x1440 (never impossible!)
  assert.equal(vm.runInContext('screen.width', mainRealm), 2560);
  assert.equal(vm.runInContext('screen.height', mainRealm), 1440);
  assert.equal(vm.runInContext('screen.isExtended', mainRealm), false);
  assert.equal(vm.runInContext('matchMedia("(device-width: 2560px)").matches', mainRealm), true);
  assert.equal(vm.runInContext('matchMedia("(color-gamut: p3)").matches', mainRealm), false);

  // 5. Win D3D11 WebGL shader precision returns 127/127/23 for LOW_FLOAT (0x8DF0), NOT mobile 15/15/10
  const spf = vm.runInContext('WebGLRenderingContext.prototype.getShaderPrecisionFormat(0x8B30, 0x8DF0)', mainRealm);
  assert.equal(spf.rangeMin, 127);
  assert.equal(spf.rangeMax, 127);
  assert.equal(spf.precision, 23);

  // 6. RTCPeerConnection.prototype.setConfiguration forces relay & empties iceServers
  const rtcCfg = vm.runInContext(`
    const pc = new RTCPeerConnection({});
    pc.setConfiguration({ iceServers: [{ urls: 'stun:stun.l.google.com:19302' }], iceTransportPolicy: 'all' });
    pc._cfg;
  `, mainRealm);
  assert.deepEqual(Array.from(rtcCfg.iceServers), []);
  assert.equal(rtcCfg.iceTransportPolicy, 'relay');

  // 7. PerformanceResourceTiming hides ipify, 127.0.0.1:38945, and tracked Edison blob URLs
  const perfNames = vm.runInContext('performance.getEntriesByType("resource").map(e => e.name)', mainRealm);
  assert.deepEqual(Array.from(perfNames), ['https://s2.webl1.com/js/main.js']);

  // 8. Worker blocks perfbeacon.js & skips Edison bg clock worker
  const wTest = vm.runInContext(`
    const bg = new Worker(__edisonBgWorkerUrl);
    const pb = new Worker('/js/perfbeacon.js');
    ({ bgUrl: bg.url, pbBlocked: privacyShieldState.perfBeaconBlocked });
  `, mainRealm);
  assert.equal(wTest.bgUrl, 'blob:https://s2.webl1.com/edison-bg-clock');
  assert.equal(wTest.pbBlocked, true);

  // 9. Edge-aware canvas perturbation: opaque solid-color canvas remains 100% untouched (cvn=0), while high-contrast edge pixels are deterministically perturbed
  const canvasTest = vm.runInContext(`
    const ctx = Object.create(CanvasRenderingContext2D.prototype);
    ctx.canvas = { isConnected: false, width: 64, height: 64 };
    __canvasMode = 'flat';
    const outSolid = ctx.getImageData(0, 0, 64, 64);
    let solidDiff = 0;
    for (let i = 0; i < outSolid.data.length; i += 4) {
      if (outSolid.data[i] !== 120 || outSolid.data[i+1] !== 140 || outSolid.data[i+2] !== 160 || outSolid.data[i+3] !== 255) solidDiff++;
    }
    __canvasMode = 'edge';
    const outEdge1 = ctx.getImageData(0, 0, 64, 64);
    const outEdge2 = ctx.getImageData(0, 0, 64, 64);
    let edgeDiffFromBase = 0, edgeDeterminismDiff = 0;
    for (let y = 0; y < 64; y++) {
      for (let x = 0; x < 64; x++) {
        const i = (y * 64 + x) * 4;
        const base = ((x + y) % 5 === 0) ? 230 : 40;
        if (outEdge1.data[i] !== base || outEdge1.data[i+1] !== ((base + 30) & 255) || outEdge1.data[i+2] !== (255 - base)) edgeDiffFromBase++;
        if (outEdge1.data[i] !== outEdge2.data[i] || outEdge1.data[i+1] !== outEdge2.data[i+1] || outEdge1.data[i+2] !== outEdge2.data[i+2]) edgeDeterminismDiff++;
      }
    }
    ({ solidDiff, edgeDiffFromBase, edgeDeterminismDiff });
  `, mainRealm);
  assert.equal(canvasTest.solidDiff, 0);
  assert.ok(canvasTest.edgeDiffFromBase > 0, 'edge/text pixels must be perturbed');
  assert.equal(canvasTest.edgeDeterminismDiff, 0, 'perturbation must be deterministic within session');
});

test('Userscript Privacy Shield v2: AudioContext resume uses WeakSet (no __edMuteWrapped), GM IP probe & RFC1918 filter, dtUrl & privacy-shield-cfg wired', () => {
  assert.doesNotMatch(SRC, /__edMuteWrapped/);
  assert.match(SRC, /__sysMutedResumeFns/);
  assert.match(SRC, /addUrl\(diagStealthState\.dtUrl\)/);
  assert.match(SRC, /if\(act==='privacy-shield-cfg'\)/);
  assert.match(SRC, /const useGm=typeof GM_xmlhttpRequest==='function'/);
  assert.doesNotMatch(SRC, /id='__ed_hot_toast_host'/);

  // Unit-test monitorNormalizePublicIp RFC1918 / CGNAT / link-local rejection
  const fnSrc = extractBlock('function monitorNormalizePublicIp(', 'function monitorProbeOutboundIp(');
  const ctx = vm.createContext({});
  vm.runInContext(fnSrc, ctx);
  assert.equal(ctx.monitorNormalizePublicIp('192.168.1.50'), '');
  assert.equal(ctx.monitorNormalizePublicIp('10.20.30.40'), '');
  assert.equal(ctx.monitorNormalizePublicIp('172.16.0.1'), '');
  assert.equal(ctx.monitorNormalizePublicIp('100.64.12.34'), '');
  assert.equal(ctx.monitorNormalizePublicIp('169.254.10.1'), '');
  assert.equal(ctx.monitorNormalizePublicIp('fe80::1'), '');
  assert.equal(ctx.monitorNormalizePublicIp('fd7a:115c:a1e0::1'), '');
  assert.equal(ctx.monitorNormalizePublicIp('203.0.113.45'), '203.0.113.45');
  assert.equal(ctx.monitorNormalizePublicIp('2001:db8::1'), '2001:db8::1');
});
