'use strict';

const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');

const source=fs.readFileSync(path.join(__dirname,'Edison修改器-latest.user.js'),'utf8');
const deepStart=source.indexOf('if(!__bootState.globalHooks.privacyFpDeepShieldInstalled)');
const deepEnd=source.indexOf('const __PRIVACY_RESIDUAL_FP_RE=',deepStart);
const deep=deepStart>=0&&deepEnd>deepStart?source.slice(deepStart,deepEnd):'';

test('deep fingerprint shield installs one reversible native-looking suite',()=>{
  assert.ok(deep.length>10000);
  assert.match(deep,/privacyDeepToStringInstalled/);
  assert.match(deep,/nativeToString\(/);
  assert.match(deep,/Function\.prototype\.toString/);
  assert.match(deep,/nativeFns=new WeakMap\(\)/);
  assert.match(deep,/privacyDeepToStringInstalled=true/);
  assert.match(deep,/if\(!__bootState\.globalHooks\.privacyDeepToStringInstalled\)\{try\{Object\.defineProperty\(fn,'toString'/);
});

test('deep shield treats hidden or offscreen connected canvases as fingerprint surfaces',()=>{
  assert.match(deep,/getBoundingClientRect\(\)/);
  assert.match(deep,/getComputedStyle\(canvas\)/);
  assert.match(deep,/cs\.visibility==='hidden'/);
  assert.match(deep,/cs\.display==='none'/);
});

test('deep shield covers canvas, WebGL, audio, environment and WebRTC probes',()=>{
  for(const marker of ['CanvasRenderingContext2D','OffscreenCanvasRenderingContext2D','WebGLRenderingContext',
    'WebGL2RenderingContext','OfflineAudioContext','AnalyserNode','NavigatorUAData',
    'NetworkInformation','SpeechSynthesis','RTCIceCandidate','RTCSessionDescription']){
    assert.ok(deep.includes(marker),marker);
  }
});

test('third-round hardening covers graphics precision, WebGPU, WebRTC stats, resource timing and storage',()=>{
  for(const marker of ['getShaderPrecisionFormat','requestAdapter','getStats','maxTouchPoints',
    'getEntriesByType','getEntriesByName','supportedEntryTypes','Storage.prototype','residualBlockedCount']){
    assert.ok(deep.includes(marker),marker);
  }
  assert.match(deep,/0x8DF0/);
  assert.match(deep,/javascript\/blocked/);
  assert.match(deep,/module-diag/);
  assert.match(deep,/module-fp/);
});

test('module and telemetry blocking covers scripts, workers, images and events without breaking native identity',()=>{
  assert.match(deep,/HTMLScriptElement/);
  assert.match(deep,/window\.Worker/);
  assert.match(deep,/telemetry/);
  assert.match(deep,/WebSocket/);
  assert.match(deep,/EventSource/);
  assert.match(deep,/HTMLImageElement/);
  assert.match(deep,/'ws:'/);
  assert.match(deep,/'wss:'/);
});

test('shared telemetry path matcher blocks diagnostic and collection endpoints but stays scoped to /api paths',()=>{
  const re=/\/api\/(?:diag|perf|beacon|fp|clientlog|vfb|telemetry|metrics|hwlog|analytics|collect|trace|heartbeat|fplog|diaglog)(?:\/|$)/i;
  for(const path of ['/api/diag','/api/diag/next','/api/vfb/x?y=1','/api/diaglog','/api/analytics/x']){
    assert.match(path,re);
  }
  assert.doesNotMatch('/api/client/quest',re);
  assert.doesNotMatch('/js/main.js',re);
  assert.ok(source.includes('__PRIVACY_BEACON_PATH_RE='));
});

test('fp/diag hardening eliminates toString own-property leaks, WebGPU/UA mismatches, and clean-mode heartbeat self-blocking',()=>{
  assert.match(source,/earlyNativeFns/);
  assert.match(deep,/delete efn\.toString/);
  assert.match(deep,/buildGpuAdapterInfo/);
  assert.match(deep,/requestAdapterInfo/);
  assert.match(deep,/if\(p===7936\)return'WebKit'/);
  assert.match(deep,/if\(p===7937\)return'WebKit WebGL'/);
  assert.match(deep,/\(__uaMatch&&__uaMatch\[1\]\)\|\|'131'/);
  assert.doesNotMatch(deep,/version:'124'/);
  assert.match(source,/__bootState\.globalHooks\.origFetch=origFetch\.bind\(window\)/);
  assert.match(source,/const __fDiag=__bootState\.globalHooks\.origFetch\|\|fetch;__fDiag\('\/api\/diag'/);
  assert.match(source,/function resolveWatchedModuleUrl\(kind\)/);
  assert.match(source,/const fpUrl=resolveWatchedModuleUrl\('fp'\)/);
  assert.match(source,/const diagUrl=resolveWatchedModuleUrl\('diag'\)/);
  assert.match(source,/const protoUrl=resolveWatchedModuleUrl\('protocol'\)/);
  assert.match(source,/for\(const reqFile of GUARD_WATCH_FILES\)\{if\(!urlMap\[reqFile\]\)urlMap\[reqFile\]=location\.origin\+'\/js\/'\+reqFile;\}/);
});

test('S3 20261231qa core, protocol, and guard baselines are updated with prior hashes preserved',()=>{
  assert.match(source,/__CORE_BASE_S3=Object\.freeze\(\{ver:"20261231qa",byteLen:196345,sha1:"2a8d574e91b5"/);
  assert.match(source,/"hud\.js":"20261231cl"/);
  assert.match(source,/"collect\.js":"20261231cl"/);
  assert.match(source,/"market\.js":"20261231cl"/);
  assert.match(source,/"xmas\.js":"20261231qa"/);
  assert.match(source,/"collectsrc\.js"/);
  assert.match(source,/CORE_AUDITED_SHA1S=new Set\([^\n]{0,260}'2dd2b06a6ba7'[^\n]{0,260}'ca54c6f5116e'[^\n]{0,260}'35b39715d88d'/);
  assert.match(source,/s3:Object\.freeze\(\{ver:'20261228kb',byteLen:69711,sha1:'a7953fa1553d',sha256:'ee48ab4a5637bb8c'\}\)/);
  assert.match(source,/PROTO_AUDITED_SHA1S=new Set\([^\n]{0,260}'34a12a5aea33'[^\n]{0,260}'0d3e8cdcff05'/);
  assert.match(source,/'xmaslogin\.js':Object\.freeze\(\{sha1:'dffc259a34f2',hits:Object\.freeze\(\[\]\)\}\)/);
});

test('S2 20261229kt core baseline and inviteHello per-account privacy isolation are wired',()=>{
  assert.match(source,/__CORE_BASE_S2=Object\.freeze\(\{ver:"20261229kt",byteLen:195142,sha1:"2d3df1b6acb1"/);
  assert.match(source,/"hud\.js":"20261229us"/);
  assert.match(source,/"slstep\.js":"20261228fv"/);
  assert.match(source,/"pweye\.js"/);
  assert.match(source,/"invite\.js":"20261228fr"/);
  assert.match(source,/"daily\.js":"20261228fr"/);
  assert.match(source,/"market\.js":"20261227rk"/);
  assert.match(source,/CORE_AUDITED_SHA1S=new Set\([^\n]{0,260}'01050659adda'[^\n]{0,260}'0491be8711b1'/);
  assert.match(source,/__r0\.__L1_fpInviteHello=function\(raw\)/);
  assert.match(source,/__edWrapMethod\(conn,'inviteHello'/);
});
