'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const source = fs.readFileSync(path.join(__dirname, 'Edison修改器-latest.user.js'), 'utf8');

// Only compile the named local storage and manual review functions.
function extract(name) {
  const start = source.indexOf('function ' + name + '(');
  assert.notEqual(start, -1, name);
  const text = source.slice(start, start + 5000);
  for (const match of text.matchAll(/}/g)) {
    try {
      return new vm.Script(text.slice(0, match.index + 1), {filename: name});
    } catch (error) {
      if (!(error instanceof SyntaxError)) throw error;
    }
  }
  assert.fail('Incomplete function ' + name);
}

const isPrivate = label => label === 'Fp' || label === 'Diag';
const privateStart = source.indexOf('function sysNewWatchHistory(');
const privateEnd = source.indexOf('function readFpWatchStore(', privateStart);
assert.ok(privateStart >= 0 && privateEnd > privateStart);
const privateHelpers = [
  extract('sysReportField'), extract('sysReportNumber'),
  new vm.Script(source.slice(privateStart, privateEnd), {filename: 'private-watch-storage'})
];
const labels = ['Fp', 'Diag', 'Core', 'Proto', 'Guard'];
const scripts = new Map(labels.map(label => [label, [
  ...(isPrivate(label) ? privateHelpers : []),
  extract('read' + label + 'WatchStore'),
  extract('write' + label + 'WatchStore'),
  extract('ackCurrent' + label + 'Watch')
]]));

function fixture(label) {
  const lower = label.toLowerCase();
  const key = label.toUpperCase() + '_WATCH_STORAGE_KEY';
  const acked = isPrivate(label) ? {sha1: 'abc000000001', byteLen: 1024} : {sha1: 'old'};
  const current = isPrivate(label) ? {sha1: 'abc000000002', byteLen: 2048} : {sha1: 'new', moduleCount: 1};
  const state = label === 'Guard' ? {
    files: {
      first: {sha1: 'new', changed: true, hits: ['a'], auditedHits: ['old']},
      second: {sha1: 'other', changed: true, hits: ['b']},
      third: {sha1: 'held', changed: true, hits: ['c', 'fixed']}
    },
    alerts: ['pending'], riskLevel: 'danger', summary: 'pending'
  } : {
    current, acked,
    dismissedSha1: acked.sha1, changedFromAcked: true, isFirstBaseline: true,
    diffs: ['before'], diff: {before: true}, summary: 'pending', riskLevel: 'warn'
  };
  const original = JSON.stringify(label === 'Guard' ? {first: {sha1: 'old'}} :
    {version: 1, acked, history: [{sha1: 'older'}]});
  const storage = {value: original, mode: 'reject', calls: 0};
  const events = [];
  function edStoreSet(k, value) {
    storage.calls++;
    if (storage.mode === 'throw') throw new Error('mock write error');
    if (storage.mode !== 'save' || k !== label) return false;
    storage.value = value;
    return true;
  }
  const ctx = vm.createContext({
    [key]: label,
    edStoreGet: () => storage.value,
    edStoreSet,
    ...(isPrivate(label) ? {
      __hasGmStorage: false, sysWatchStorageStatus: {fp:true,diag:true}, sysWatchRevisionSeen:new Set(),
      sysWatchPrivacy: {session:0,shared:'0'}, sysSyncWatchClear:()=>true,sysReadClearRevision:()=>'0',
      localStorage: {
        getItem: k => k === label ? storage.value : null,
        setItem(k, value) {
          if (!edStoreSet(k, String(value))) throw new Error('mock write rejected');
        }
      }
    } : {}),
    [lower + 'WatchState']: state,
    privacyShieldState: {watch: state}, diagStealthState: {watch: state},
    ['__' + lower + 'WatchCacheRaw']: null, ['__' + lower + 'WatchCacheObj']: null,
    CORE_KNOWN_BASELINE: {}, DIAG_KNOWN_BASELINE: {},
    GUARD_NEVER_ACK_HITS: new Set(['fixed']), GUARD_WATCH_FILES: [],
    slimCoreSnapshotForStorage: x => ({...x}), slimProtoSnapshotForStorage: x => ({...x}),
    diffCoreSnapshots: () => ({}), diffProtocolSnapshots: () => ({}),
    diffDiagSnapshots: () => ({wireChanged: true}),
    ackCurrentGuardWatch: () => events.push('other review'),
    __r0: Object.fromEntries(labels.map(item => [
      '__L1_' + item.toLowerCase() + 'WatchOnUpdate', () => events.push(item)
    ]))
  });
  for (const script of scripts.get(label)) script.runInContext(ctx);
  return {state, storage, events, status:ctx.sysWatchStorageStatus, ack: ctx['ackCurrent' + label + 'Watch'],
    write: ctx['write' + label + 'WatchStore']};
}

for (const label of labels) {
  test(label + ' preserves pending review on failed writes and allows retry', () => {
    const {state, storage, events, status, ack} = fixture(label);
    const before = JSON.stringify(state);
    const original = storage.value;
    for (const mode of ['reject', 'throw']) {
      storage.mode = mode;
      assert.equal(ack(), false, mode);
      if (isPrivate(label)) assert.equal(status[label.toLowerCase()], false);
      assert.equal(JSON.stringify(state), before);
      assert.equal(storage.value, original);
      assert.deepEqual(events, []);
    }
    assert.equal(storage.calls, 2);
    storage.mode = 'save';
    assert.equal(ack(), true);
    if (isPrivate(label)) assert.equal(status[label.toLowerCase()], true);
    assert.equal(storage.calls, 3);
    // Guard changes also refresh the diagnostics card. No other baseline may be written.
    assert.deepEqual(events, label === 'Guard' ? ['Diag', 'Guard'] : [label]);
    const saved = JSON.parse(storage.value);
    if (label === 'Guard') {
      assert.deepEqual(Object.keys(saved), ['first', 'second']);
      assert.equal(saved.first.sha1, 'new');
      assert.equal(state.files.first.changed, false);
      assert.equal(state.files.second.changed, false);
      assert.deepEqual(state.files.first.auditedHits, ['a']);
      assert.deepEqual(state.files.third.hits, ['fixed']);
      assert.equal(state.files.third.changed, true);
      assert.equal(state.riskLevel, 'danger');
    } else {
      const expected = isPrivate(label) ? 'abc000000002' : 'new';
      assert.equal(saved.acked.sha1, expected);
      assert.deepEqual(saved.history, isPrivate(label)
        ? [{day: null, warning: true, count: null}] : [{sha1: 'older'}]);
      assert.equal(state.acked.sha1, expected);
      if (isPrivate(label)) assert.equal(saved.acked.byteLen, 2048);
      assert.equal(state.changedFromAcked, false);
      if (label === 'Core' || label === 'Proto') {
        assert.equal(ack(), true);
        assert.equal(storage.calls, 3, 'identical persisted value requires no rewrite');
      }
    }
  });

  test(label + ' reports a serialization failure without writing', () => {
    const {storage, write} = fixture(label);
    const circular = isPrivate(label) ? {sha1: 'invalid', byteLen: 1024} : {};
    circular.acked = circular;
    storage.mode = 'save';
    assert.equal(write(circular), false);
    assert.equal(storage.calls, 0);
  });
}
