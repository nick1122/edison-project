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

test('Main.js Deep Security Audit: l1web_dev per-scope isolation, no Error.prepareStackTrace footprint, fallback-aware 70-font measureText, AudioContext.baseLatency, WebGL2 limits, anti-local-scan & sensor anti-theft', async () => {
  const realStorage = new Map([['l1web_dev', 'REALSHAREDDEVICE0001'], ['l1web_acc', 'myacct']]);
  const wsAttempts = [];
  const fetchAttempts = [];

  const mainRealm = vm.createContext({
    URL,
    Blob,
    Int32Array,
    Float32Array,
    Uint8Array,
    Uint8ClampedArray,
    Map,
    Set,
    Promise,
    setTimeout,
    clearTimeout,
    __realStorage: realStorage,
    __wsAttempts: wsAttempts,
    __fetchAttempts: fetchAttempts
  });

  vm.runInContext(`
    var window = this;
    var location = { href: 'https://s3.webl1.com/', origin: 'https://s3.webl1.com', hostname: 's3.webl1.com', host: 's3.webl1.com', pathname: '/' };
    function DOMException(msg, name) { this.message = msg; this.name = name || 'Error'; }
    function Storage() {}
    Storage.prototype.getItem = function getItem(k) { return __realStorage.has(k) ? __realStorage.get(k) : null; };
    Storage.prototype.setItem = function setItem(k, v) { __realStorage.set(String(k), String(v)); };
    var localStorage = Object.create(Storage.prototype);
    function Navigator() {}
    Navigator.prototype.sendBeacon = function sendBeacon(u) { __fetchAttempts.push('beacon:' + u); return true; };
    var navigator = Object.create(Navigator.prototype);
    function fetch(inp) { __fetchAttempts.push('fetch:' + inp); return Promise.resolve({ ok: true, status: 200 }); }
    function WebSocket(url) { __wsAttempts.push(String(url)); this.url = url; this.readyState = 1; }
    WebSocket.CONNECTING = 0; WebSocket.OPEN = 1; WebSocket.CLOSING = 2; WebSocket.CLOSED = 3;
    function EventSource(url) { __fetchAttempts.push('es:' + url); this.url = url; }
    function CanvasRenderingContext2D() { this.font = '72px monospace'; }
    CanvasRenderingContext2D.prototype.measureText = function measureText(t) {
      // Simulate real Windows host: Arial & Microsoft JhengHei installed (different width from generic), PingFang TC / Ubuntu / Droid Sans NOT installed (same width as generic)
      const f = String(this.font || '');
      let w = t.length * 10;
      if (/serif/i.test(f) && !/sans-serif/i.test(f)) w = t.length * 11;
      else if (/sans-serif/i.test(f)) w = t.length * 12;
      if (/Arial|Microsoft JhengHei/i.test(f)) w = t.length * 14.5;
      return { width: w, actualBoundingBoxLeft: 0, actualBoundingBoxRight: w };
    };
    function WebGLRenderingContext() {}
    WebGLRenderingContext.prototype.getParameter = function getParameter(p) { return -1; };
    function WebGL2RenderingContext() {}
    WebGL2RenderingContext.prototype.getParameter = function getParameter(p) { return -1; };
    function BaseAudioContext() {}
    Object.defineProperty(BaseAudioContext.prototype, 'sampleRate', { get() { return 44100; }, configurable: true, enumerable: true });
    function AudioContext() {}
    AudioContext.prototype = Object.create(BaseAudioContext.prototype);
    Object.defineProperty(AudioContext.prototype, 'baseLatency', { get() { return 0.005333; }, configurable: true, enumerable: true });
    Object.defineProperty(AudioContext.prototype, 'outputLatency', { get() { return 0.042; }, configurable: true, enumerable: true });
    function Performance() {}
    Object.defineProperty(Performance.prototype, 'memory', {
      get() { return { jsHeapSizeLimit: 8589934592, totalJSHeapSize: 120000000, usedJSHeapSize: 90000000 }; },
      configurable: true, enumerable: true
    });
    var performance = Object.create(Performance.prototype);
    function Clipboard() {}
    Clipboard.prototype.read = function read() { return Promise.resolve(['SECRET']); };
    Clipboard.prototype.readText = function readText() { return Promise.resolve('SECRET_CLIPBOARD'); };
    Clipboard.prototype.writeText = function writeText(t) { return Promise.resolve('WROTE:' + t); };
    var clipboard = Object.create(Clipboard.prototype);
    function USB() {} USB.prototype.getDevices = function getDevices() { return Promise.resolve([{ vendorId: 1234 }]); };
    function HID() {} HID.prototype.getDevices = function getDevices() { return Promise.resolve([{ vendorId: 5678 }]); };
    function Serial() {} Serial.prototype.getPorts = function getPorts() { return Promise.resolve([{ port: 'COM3' }]); };
    function Bluetooth() {} Bluetooth.prototype.getAvailability = function getAvailability() { return Promise.resolve(true); };
    function Keyboard() {} Keyboard.prototype.getLayoutMap = function getLayoutMap() { return Promise.resolve(new Map([['KeyQ', 'q']])); };
    function queryLocalFonts() { return Promise.resolve([{ family: 'SecretFont' }]); }
    function getScreenDetails() { return Promise.resolve({ screens: [{ width: 3840 }] }); }
    var __bootState = { globalHooks: {}, ownBlobUrls: new Set() };
    var __edOwnBlobUrls = __bootState.ownBlobUrls;
    var __edTrackOwnBlobUrl = (u) => { __edOwnBlobUrls.add(u); return u; };
    var __r0 = {
      L1_MOD: { privacyShieldOn: true, privacyRuntimeApiShieldOn: true, privacyBlockBeaconNetOn: true, privacyBlockPerfBeaconOn: true, diagStealthOn: true, privacyVirtualProfile: 'rtx4060', privacyIsolateMode: 'chrome', privacyFpSalt: '' },
      __L1_fpDeviceId: () => 'AbCdEfGhIjKlMnOpQr12'
    };
    var chromeFpRt = { grp: 0, tabId: '1122334455667788' };
    var privacyShieldState = { beaconNetBlockedCount: 0, beaconNetBreakdown: {}, perfBeaconBlocked: false, perfBeaconCount: 0, residualBlockedCount: 0 };
    var diagStealthState = {};
    var __privacySameSiteHost = (h) => h === 's3.webl1.com' || h.endsWith('.webl1.com');
    var __PRIVACY_BEACON_PATH_RE = /^\\/api\\/(?:diag|perf|beacon|fp|clientlog|vfb|telemetry|metrics|hwlog|analytics|collect|trace|heartbeat|fplog|diaglog|adsrc)(?:\\/|$)/i;
    var __privacyIsBlockedTelemetryUrl = (raw) => { try { var u = new URL(String(raw || ''), location.href); return __privacySameSiteHost(u.hostname) && __PRIVACY_BEACON_PATH_RE.test(u.pathname); } catch (_) { return false; } };
    var __privacySnapshotIdentity = () => ({ fpTag: 'abcdef123456', key: 'rtx4060' });
    var buildVirtualHwInfo = () => ({
      key: 'rtx4060',
      hwStr: 'v=1;glv=Google Inc. (NVIDIA);glr=ANGLE (NVIDIA, NVIDIA GeForce RTX 4060 Direct3D11 vs_5_0 ps_5_0, D3D11);scr=1920x1080x24;avl=1920x1032;dpr=100;cpu=16;mem=8;tz=Asia/Taipei/-480;lng=zh-TW,zh,en-US,en;plt=Win32;tch=0;auc=48000/2/100;uad=Windows/15.0.0/x86/64/;gpu=nvidia/ada//;mq=slfh-'
    });
  `, mainRealm);

  vm.runInContext(DEEP_BLOCK, mainRealm);

  // 1. No Error.prepareStackTrace descriptor footprint (keeps errlog.js rxSite integrity clean!)
  assert.equal(vm.runInContext('Object.getOwnPropertyDescriptor(Error, "prepareStackTrace")', mainRealm), undefined);

  // 2. l1web_dev isolated via Storage.prototype, real localStorage never overwritten, l1web_adsrc blocked, normal keys preserved
  assert.equal(vm.runInContext('localStorage.getItem("l1web_dev")', mainRealm), 'AbCdEfGhIjKlMnOpQr12');
  assert.equal(vm.runInContext('localStorage.getItem("l1web_acc")', mainRealm), 'myacct');
  vm.runInContext('localStorage.setItem("l1web_dev", "ATTACKER_OVERWRITE_1"); localStorage.setItem("l1web_adsrc", "utm");', mainRealm);
  assert.equal(realStorage.get('l1web_dev'), 'REALSHAREDDEVICE0001');
  assert.equal(realStorage.has('l1web_adsrc'), false);

  // 3. Fallback-aware 70-font measureText: uninstalled PingFang/Ubuntu/Droid Sans MUST equal generic fallback width (0 false detections!), while installed Arial stays distinct from generic!
  const fontProbe = vm.runInContext(`
    const ctx = Object.create(CanvasRenderingContext2D.prototype);
    ctx.canvas = { isConnected: false, width: 300, height: 150 };
    const sample = 'mmmmmmmmmlli10OQ天堂多開WMwm';
    const w = (f) => { ctx.font = '72px ' + f; return ctx.measureText(sample).width; };
    const baseMono = w('monospace');
    const baseSerif = w('serif');
    const baseSans = w('sans-serif');
    const detected = (name) => w('"' + name + '",monospace') !== baseMono || w('"' + name + '",serif') !== baseSerif || w('"' + name + '",sans-serif') !== baseSans;
    ({
      pingFang: detected('PingFang TC'),
      ubuntu: detected('Ubuntu'),
      droidSans: detected('Droid Sans'),
      arial: detected('Arial'),
      jhengHei: detected('Microsoft JhengHei')
    });
  `, mainRealm);
  assert.equal(fontProbe.pingFang, false, 'uninstalled macOS font must NOT falsely trigger on Win32');
  assert.equal(fontProbe.ubuntu, false, 'uninstalled Linux font must NOT falsely trigger on Win32');
  assert.equal(fontProbe.droidSans, false, 'uninstalled Android font must NOT falsely trigger on Win32');
  assert.equal(fontProbe.arial, true, 'installed Windows font must stay detected');
  assert.equal(fontProbe.jhengHei, true, 'installed Windows CJK font must stay detected');

  // 4. AudioContext.baseLatency & outputLatency + WebGL1/WebGL2 fp.js limits + performance.memory quantization
  const hwChecks = vm.runInContext(`
    const ac = Object.create(AudioContext.prototype);
    ({
      baseLatency: ac.baseLatency,
      outputLatency: ac.outputLatency,
      glMaxTexUnits: WebGLRenderingContext.prototype.getParameter(0x8872),
      glMaxCombinedTex: WebGLRenderingContext.prototype.getParameter(0x8B4D),
      glMaxVertUniformVec: WebGLRenderingContext.prototype.getParameter(0x8DFB),
      gl2Max3D: WebGL2RenderingContext.prototype.getParameter(0x8073),
      gl2MaxSamples: WebGL2RenderingContext.prototype.getParameter(0x8D57),
      gl2MaxUboBindings: WebGL2RenderingContext.prototype.getParameter(0x8A2F),
      heapLimit: performance.memory.jsHeapSizeLimit
    });
  `, mainRealm);
  assert.equal(hwChecks.baseLatency, 0.01);
  assert.equal(hwChecks.outputLatency, 0.02);
  assert.equal(hwChecks.glMaxTexUnits, 16);
  assert.equal(hwChecks.glMaxCombinedTex, 32);
  assert.equal(hwChecks.glMaxVertUniformVec, 4096);
  assert.equal(hwChecks.gl2Max3D, 2048);
  assert.equal(hwChecks.gl2MaxSamples, 8);
  assert.equal(hwChecks.gl2MaxUboBindings, 72);
  assert.equal(hwChecks.heapLimit, 4294705152);

  // 5. Anti-Localhost / LAN / Tailscale / Extension scan blocking on WebSocket + origWs preserved for Edison own squadRelay
  const scanRes = vm.runInContext(`
    const s1 = new WebSocket('ws://127.0.0.1:38945/api/squad/ws');
    const s2 = new WebSocket('ws://localhost:9222/devtools/browser');
    const s3 = new WebSocket('ws://192.168.1.1:8080/');
    const s4 = new WebSocket('ws://100.91.84.80:38945/');
    const sOk = new WebSocket('wss://s3.webl1.com/ws');
    ({
      blockedStates: [s1.readyState, s2.readyState, s3.readyState, s4.readyState],
      okState: sOk.readyState,
      hasOrigWs: typeof __bootState.globalHooks.origWs === 'function',
      localScanCount: privacyShieldState.beaconNetBreakdown.localScan || 0
    });
  `, mainRealm);
  assert.deepEqual(Array.from(scanRes.blockedStates), [3, 3, 3, 3]);
  assert.equal(scanRes.okState, 1);
  assert.equal(scanRes.hasOrigWs, true);
  assert.equal(scanRes.localScanCount, 4);
  assert.deepEqual(wsAttempts, ['wss://s3.webl1.com/ws']);

  // 6. Hardware & Clipboard-read anti-theft (clipboard writeText stays functional!)
  const sensorRes = await vm.runInContext(`(async () => {
    const fail = async (p) => { try { await p; return 'ALLOWED'; } catch (e) { return e.name || 'ERR'; } };
    return {
      clipRead: await fail(clipboard.read()),
      clipReadText: await fail(clipboard.readText()),
      clipWriteText: await clipboard.writeText('32751,32784'),
      localFonts: await fail(queryLocalFonts()),
      screenDetails: await fail(getScreenDetails()),
      usbLen: (await Object.create(USB.prototype).getDevices()).length,
      hidLen: (await Object.create(HID.prototype).getDevices()).length,
      serialLen: (await Object.create(Serial.prototype).getPorts()).length,
      btAvail: await Object.create(Bluetooth.prototype).getAvailability(),
      kbdSize: (await Object.create(Keyboard.prototype).getLayoutMap()).size
    };
  })()`, mainRealm);
  assert.equal(sensorRes.clipRead, 'NotAllowedError');
  assert.equal(sensorRes.clipReadText, 'NotAllowedError');
  assert.equal(sensorRes.clipWriteText, 'WROTE:32751,32784');
  assert.equal(sensorRes.localFonts, 'NotAllowedError');
  assert.equal(sensorRes.screenDetails, 'NotAllowedError');
  assert.equal(sensorRes.usbLen, 0);
  assert.equal(sensorRes.hidLen, 0);
  assert.equal(sensorRes.serialLen, 0);
  assert.equal(sensorRes.btAvail, false);
  assert.equal(sensorRes.kbdSize, 0);

  // 7. Static wiring checks: /api/adsrc, /perfbeacon.json, __privacyIsLocalScanUrl, neutralizeAdSrcInSource, neutralizeL1WebDevInSource, origWs in squadRelayWsConnect
  assert.match(SRC, /__PRIVACY_BEACON_PATH_RE=[^\n]*\|adsrc\)/);
  assert.match(SRC, /function __privacyIsPerfCfgUrl\(/);
  assert.match(SRC, /function __privacyIsLocalScanUrl\(/);
  assert.match(SRC, /function neutralizeAdSrcInSource\(/);
  assert.match(SRC, /function neutralizeL1WebDevInSource\(/);
  assert.match(SRC, /__bootState\?\.globalHooks\?\.origWs\)\|\|WebSocket/);
  assert.match(SRC, /'f86cfb453031','ace99464631a'/);
});
