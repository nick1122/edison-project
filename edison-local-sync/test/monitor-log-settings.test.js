'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createMonitorLog } = require('../monitor-log');

function scratch(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'edison-log-settings-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function failure(log, details) {
  return log.add('warn', 'settings', 'replication-failed', '同步未完成', null, details).details;
}

test('settings failures correlate across reload without storing or indexing the raw node id', t => {
  const dir = scratch(t);
  const log = createMonitorLog(dir);
  const node = 'private-site-alpha';
  const first = failure(log, { node, op: 'import', statusCode: 404, legacy: true, completed: 2 });
  assert.match(first.node, /^node-[0-9a-f]{16}$/);
  assert.deepEqual(first, { node: first.node, op: 'import', statusCode: 404, legacy: true, completed: 2 });
  assert.equal(failure(log, { node, op: 'set' }).node, first.node);
  assert.notEqual(failure(log, { node: 'other-site' }).node, first.node);
  assert.notEqual(failure(log, { node: first.node }).node, first.node);
  assert.equal(log.query(new URLSearchParams({ q: node })).total, 0);
  log.flush();
  const stored = fs.readFileSync(path.join(dir, 'monitor-events.log'), 'utf8');
  assert.ok(!stored.includes(node) && !stored.includes('other-site'));
  const restored = createMonitorLog(dir);
  const matches = restored.query(new URLSearchParams({ q: first.node }));
  assert.equal(matches.total, 2);
  assert.deepEqual(matches.events.at(-1).details, first);
  assert.equal(failure(restored, { node }).node, first.node);
  restored.flush();
});

test('only known operations, booleans and nonnegative integer counts pass the settings failure filter', t => {
  const log = createMonitorLog(scratch(t));
  for (const op of ['config', 'import', 'set']) {
    const details = { op, legacy: false, completed: 0 };
    assert.deepEqual(failure(log, details), details);
  }
  for (const bad of ['2', -1, 1.5, NaN, Infinity, Number.MAX_SAFE_INTEGER + 1, null, {}, []]) {
    assert.deepEqual(failure(log, { node: {}, op: '/set?private', legacy: bad, completed: bad }),
      { op: 'unknown' });
  }
  assert.deepEqual(failure(log, { node: ' ', op: ['import'], legacy: 1, completed: false }), { op: 'unknown' });
  assert.deepEqual(failure(log, { statusCode: 404 }), { statusCode: 404 });
  log.flush();
});

test('replication fields stay unavailable on unrelated events, including after reload', t => {
  const dir = scratch(t);
  const log = createMonitorLog(dir);
  const extra = { node: 'private-site', op: 'set', legacy: true, completed: 1 };
  for (const [category, code] of [['control', 'replication-failed'], ['settings', 'replication-legacy']]) {
    assert.deepEqual(log.add('info', category, code, '', null, extra).details, {});
  }
  log.flush();
  const stored = createMonitorLog(dir).query(new URLSearchParams()).events;
  assert.deepEqual(stored.map(e => e.details), [{}, {}]);
});
