'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const source = fs.readFileSync(path.join(__dirname, 'Edison修改器-latest.user.js'), 'utf8');
function part(a, b) {
  const i = source.indexOf(a), j = source.indexOf(b, i + 1);
  assert.ok(i >= 0 && j > i, 'missing slice: ' + a);
  return source.slice(i, j);
}

const script = new vm.Script([
  "'use strict';",
  part('// One privacy lifetime', '// New and migrated local history rows'),
  part('function sysNewWatchHistory(', 'function readFpWatchStore('),
  part('let __sysPrivateRescanTimer=0;', 'const CORE_WATCH_STORAGE_KEY='),
  '({ session: sysPrivateSessionChanged, forget: sysForgetWatch, mask: sysSetWatchMask, rescan: sysSchedulePrivateWatchRescan, life: sysWatchPrivacy })'
].join('\n'));

function createEnv(opts = {}) {
  const timers = new Map();
  let nextId = 1;
  const calls = { fp: 0, diag: 0 };
  const store = new Map();
  const fp = {
    rawText: 'old-fp', rawBytes: new Uint8Array([1]), lastStatus: 'ok',
    fpUrl: 'https://s3.webl1.com/js/fp.js?v=20261206hw',
    watch: {
      checked: true, checking: false, error: '', riskLevel: 'safe',
      current: { sha1: '67b38664d6f6', byteLen: 12516, checkedAt: 1000 },
      acked: { sha1: '67b38664d6f6', byteLen: 12516 },
      diffs: [], historyCount: 0
    }
  };
  const diag = {
    rawText: 'old-diag', rawBytes: new Uint8Array([2]), lastStatus: 'ok',
    diagUrl: 'https://s3.webl1.com/js/diag.js?v=20261208uw1908',
    watch: {
      checked: true, checking: false, error: '', riskLevel: 'warn',
      current: { sha1: '6c71a4fd21fc', byteLen: 29241, checkedAt: 1000 },
      acked: { sha1: '6c71a4fd21fc', byteLen: 29241 },
      diffs: ['d1'], historyCount: 1
    }
  };
  const ctx = {
    __edGen: 1, __bootState: { gen: 1 }, __installTag: 't', __hasGmStorage: false,
    __edScope: { disposed: false, disposers: [] },
    __r0: { L1_MOD: { privacyShieldOn: opts.fpOn !== false, diagStealthOn: opts.diagOn !== false } },
    FP_WATCH_STORAGE_KEY: 'fp', DIAG_WATCH_STORAGE_KEY: 'diag',
    privacyShieldState: fp, diagStealthState: diag,
    edWatchKey() {}, __edOn() {}, window: {}, document: { hidden: false },
    sessionStorage: { getItem: () => (opts.masked ? '1' : null) },
    localStorage: {
      getItem: k => store.get(k) ?? null,
      setItem: (k, v) => store.set(k, String(v)),
      removeItem: k => store.delete(k)
    },
    setTimeout(fn, ms) { const id = nextId++; timers.set(id, { fn, ms }); return id; },
    clearTimeout(id) { timers.delete(id); },
    resolveWatchedModuleUrl: kind => kind === 'fp' ? fp.fpUrl : diag.diagUrl,
    fetchAndAuditFpModule: () => {
      calls.fp++;
      fp.watch.checked = true;
      fp.watch.current = { sha1: '67b38664d6f6', byteLen: 12516, checkedAt: Date.now() };
    },
    fetchAndAuditDiagModule: () => {
      calls.diag++;
      diag.watch.checked = true;
      diag.watch.current = { sha1: '6c71a4fd21fc', byteLen: 29241, checkedAt: Date.now() };
    }
  };
  const api = script.runInNewContext(ctx);
  const flushTimers = () => {
    for (const [id, t] of [...timers.entries()]) {
      timers.delete(id);
      t.fn();
    }
  };
  return { api, ctx, fp, diag, calls, timers, flushTimers };
}

test('session reset clears checked/current cleanly and schedules a debounced fresh audit for fp/diag', () => {
  const { api, fp, diag, calls, flushTimers } = createEnv();
  // Simulate login transition + character profile switch + UI apply burst
  api.session();
  assert.equal(fp.watch.checked, false);
  assert.equal(fp.watch.current, null);
  assert.equal(diag.watch.checked, false);
  assert.equal(diag.watch.current, null);
  assert.equal(diag.watch.riskLevel, 'safe');

  api.session();
  api.session();
  assert.equal(calls.fp, 0);
  assert.equal(calls.diag, 0);

  // Debounce coalesces all 3 resets into a single re-audit per module
  flushTimers();
  assert.equal(calls.fp, 1);
  assert.equal(calls.diag, 1);
  assert.equal(fp.watch.checked, true);
  assert.equal(fp.watch.current.sha1, '67b38664d6f6');
  assert.equal(diag.watch.checked, true);
  assert.equal(diag.watch.current.sha1, '6c71a4fd21fc');
});

test('non-session forget keeps checked status and minimized current baseline', () => {
  const { api, fp, diag } = createEnv();
  api.forget('fp', false);
  api.forget('diag', false);
  assert.equal(fp.watch.checked, true);
  assert.equal(fp.watch.current.sha1, '67b38664d6f6');
  assert.equal(diag.watch.checked, true);
  assert.equal(diag.watch.current.sha1, '6c71a4fd21fc');
});

test('scheduled rescan stays silent when masked, suspended, or disabled', () => {
  const maskedEnv = createEnv({ masked: true });
  maskedEnv.api.session();
  maskedEnv.flushTimers();
  assert.deepEqual(maskedEnv.calls, { fp: 0, diag: 0 });

  const disabledEnv = createEnv({ fpOn: false, diagOn: true });
  disabledEnv.api.session();
  disabledEnv.flushTimers();
  assert.deepEqual(disabledEnv.calls, { fp: 0, diag: 1 });

  const suspendedEnv = createEnv();
  suspendedEnv.api.session();
  suspendedEnv.api.life.suspended = true;
  suspendedEnv.flushTimers();
  assert.deepEqual(suspendedEnv.calls, { fp: 0, diag: 0 });
});

test('core and protocol baselines are updated to S2 20261229kt / S3 20261231qa / 20261228kb with collectsrc.js, pweye.js and slstep.js', () => {
  assert.match(source, /__CORE_BASE_S2=Object\.freeze\(\{ver:"20261229kt",byteLen:195142,sha1:"2d3df1b6acb1"/);
  assert.match(source, /__CORE_BASE_S3=Object\.freeze\(\{ver:"20261231qa",byteLen:196345,sha1:"2a8d574e91b5"/);
  assert.match(source, /"collectsrc\.js"/);
  assert.match(source, /"slstep\.js":"20261228fv"/);
  assert.match(source, /"pweye\.js"/);
  assert.match(source, /s2:Object\.freeze\(\{ver:'20261228kb',byteLen:69175,sha1:'bd78fe5718c9',sha256:'8c1a63af4a68b1d4'\}\)/);
  assert.match(source, /s3:Object\.freeze\(\{ver:'20261228kb',byteLen:69711,sha1:'a7953fa1553d',sha256:'ee48ab4a5637bb8c'\}\)/);
});
