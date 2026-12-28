'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { once } = require('node:events');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const runtime = require('../spot-runtime');
const { createMonitorLog } = require('../monitor-log');

function scratch(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'edison-spots-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

const goal = { mapId: 8, spotName: '測試', x: 100, y: 100, arriveRadius: 2, autoMode: 'game' };
test('local actions do not replicate, remote changes go only to the owning host', () => {
  assert.equal(runtime.remoteChanges([{ charKey: 's3:1' }], ['s3:2']).size, 0);
  const remote = { charKey: 'remote:a:s3:1' };
  const changes = runtime.remoteChanges([remote, { charKey: 's3:2' }], ['remote:b:s3:1']);
  assert.deepEqual(changes.get('a'), { spots: { 'remote:a:s3:1': remote }, removals: [] });
  assert.deepEqual(changes.get('b'), { spots: {}, removals: ['remote:b:s3:1'] });
});
const actor = { server: 's2', charId: 1, charName: '測試甲', tabId: 'test-tab', controlCapable: true,
  mapId: 8, x: 40, y: 40, hp: 100, maxHp: 100, hpPct: 100, inWorld: true };

test('first arrival is strict, patrolling is tolerant, missing data is not an arrival', () => {
  const trk = { stage: 'boot-deploying', cmdId: 'cmd' };
  const pos = patch => runtime.position({ ...actor, ...patch }, goal, trk, 28);
  assert.equal(pos({ x: 100, y: 103 }).reached, false);
  assert.equal(pos({ x: 100, y: 102 }).reached, true);
  assert.equal(pos({ x: 100, y: null }).reached, false);
  assert.equal(pos({ x: 100, y: 100, mapId: 7 }).reached, false);
  Object.assign(trk, { stage: 'watching', everAtSpot: true });
  assert.equal(pos({ x: 128, y: 100 }).reached, true);
  assert.equal(pos({ x: 129, y: 100 }).reached, false);
  const warp = { mapId: null, teleportId: 16 };
  const confirmed = { ...actor, groupHuntOutcome: 'arrived', groupHuntCmdId: 'cmd' };
  assert.equal(runtime.position(actor, warp, trk, 28).reached, false);
  assert.equal(runtime.position(confirmed, warp, trk, 28).reached, true);
});

test('only a terminal cancellation of the current trip can pause the guard', () => {
  const trk = { activeSlot: 'primary', consecutiveFails: 0 };
  runtime.beginTrip(trk, { cmdId: 'trip' }, 1000);
  const cancel = { ...actor, groupHuntOutcome: 'cancelled', groupHuntCmdId: 'trip', groupHuntReason: '取消前往' };
  const inspect = patch => {
    const c = { ...cancel, ...patch };
    return runtime.inspectTrip(trk, c, runtime.position(c, goal, trk, 28), 2000);
  };
  assert.equal(inspect({ groupHuntCmdId: 'old' }), null);
  assert.equal(inspect({ groupHuntStage: 'walk' }), null);
  assert.deepEqual(inspect({ groupHuntStage: 'idle' }), { code: 'cancelled', reason: '取消前往' });
  assert.equal(inspect({ groupHuntStage: 'cancelled', groupHuntCode: 'panel-stop' }).code, 'cancelled');
  for (const groupHuntOutcome of ['failed', 'cancelled']) {
    assert.equal(inspect({ groupHuntOutcome, groupHuntCode: 'ai-timeout' }).code, 'ai-timeout');
  }
  runtime.recovery(trk, {}, { reason: 'stuck' }, 2, 3000);
  assert.equal(runtime.tripCancellation(trk, cancel), null);
});

test('scheduled commands, duplicate telemetry and combat are not treated as stalls', () => {
  const trk = {};
  runtime.beginTrip(trk, { cmdId: 'trip', delayMs: 45000 }, 1000);
  const c = { ...actor, groupHuntStage: 'walk', updatedAt: 1 };
  const inspect = now => runtime.inspectTrip(trk, c, runtime.position(c, goal, trk, 28), now);
  assert.equal(inspect(39000), null);
  assert.equal(inspect(46000), null);
  assert.equal(inspect(62000), null);
  c.updatedAt++;
  assert.equal(inspect(62001).code, 'stationary');
  assert.equal(runtime.inspectHunt(trk, actor, 1000), null);
  assert.equal(runtime.inspectHunt(trk, actor, 60000), null);
  assert.equal(runtime.inspectHunt(trk, { ...c, walking: true }, 61000), null);
  assert.equal(runtime.inspectHunt(trk, { ...c, walking: true, killsSession: 1 }, 95000), null);
  assert.equal(runtime.inspectHunt(trk, { ...c, walking: true, killsSession: 1, updatedAt: 3 }, 126000).code, 'hunt-stalled');
});

test('loops, wrong command outcomes, interrupted trips, bounded retry and one-way fallback', () => {
  const trk = { activeSlot: 'primary', consecutiveFails: 0, failoverCount: 0 };
  runtime.beginTrip(trk, { cmdId: 'trip' }, 1000);
  const c = { ...actor, groupHuntStage: 'walk', groupHuntOutcome: 'failed', groupHuntCmdId: 'old' };
  const inspect = now => runtime.inspectTrip(trk, c, runtime.position(c, goal, trk, 28), now);
  for (let i = 0; i < 13; i++) {
    c.x = 40 + i % 2;
    assert.equal(inspect(1000 + i * 2000), null);
  }
  c.x++;
  assert.equal(inspect(29000).code, 'loop');
  c.groupHuntCmdId = 'trip';
  const issue = inspect(30000);
  assert.equal(issue.code, 'unreachable');
  const p = { onLimitAction: 'fallback', backup: { enabled: true } };
  const results = [1, 2, 3, 4].map(n => runtime.recovery(trk, p, issue, 2, n * 30000));
  assert.deepEqual(results, ['retry', 'fallback', 'retry', 'blocked']);
  assert.equal(trk.activeSlot, 'backup');
  assert.equal(trk.failoverCount, 1);
  assert.equal(trk.returnAt, 0);
  runtime.beginTrip(trk, { cmdId: 'new' }, 1000);
  c.groupHuntStage = '';
  assert.equal(inspect(24000).code, 'no-start');
});

test('loading, detours and control locks get grace without suppressing a real timeout', () => {
  const trk = {};
  const c = { ...actor, groupHuntStage: 'portal-walk' };
  runtime.beginTrip(trk, { cmdId: 'journey' }, 1000);
  const sample = now => runtime.inspectTrip(trk, c, runtime.position(c, goal, trk, 28), now);
  assert.equal(sample(1000), null);
  for (let i = 1; i <= 9; i++) {
    c.x--;
    assert.equal(sample(1000 + i * 9000), null);
  }
  c.x--;
  assert.equal(sample(92000).code, 'no-progress');
  c.debuffs = ['冰凍'];
  assert.equal(runtime.held(c), true);
  runtime.suspend(trk, 93000);
  c.debuffs = [];
  c.groupHuntStage = 'warp';
  assert.equal(sample(94000), null);
  assert.equal(sample(117000), null);
  c.groupHuntStage = '';
  assert.equal(sample(118000), null);
  assert.equal(sample(125000).code, 'interrupted');
  assert.equal(runtime.busy({ tripStage: 'idle' }), false);
  assert.equal(runtime.busy({ tripStage: 'shopping' }), true);
  assert.equal(runtime.autoOn({ gameAutoOn: true }, 'edison'), false);
  assert.equal(runtime.autoOn({ pathHuntStage: 'walk' }, 'path'), true);
});

test('lateral detours may keep moving, but only until arrival, a stall or the hard trip limit', () => {
  const dest = { ...goal, x: 500, y: 500 };
  const trk = {};
  const c = { ...actor, groupHuntStage: 'walk', groupHuntCmdId: 'trip' };
  const sample = (seconds, x, y) => {
    Object.assign(c, { x, y, updatedAt: seconds + 1 });
    return runtime.inspectTrip(trk, c, runtime.position(c, dest, trk, 28), 1000 + seconds * 1000);
  };
  runtime.beginTrip(trk, { cmdId: 'trip' }, 1000);
  for (let i = 0; i <= 110; i++) assert.equal(sample(i, 40, 40 + i), null);
  assert.equal(trk.watch.detouring, true);
  assert.equal(sample(111, 41, 150), null);
  assert.equal(trk.watch.detouring, false);
  assert.equal(sample(126, 41, 150).code, 'stationary');
  runtime.beginTrip(trk, { cmdId: 'trip' }, 1000);
  for (let i = 0; i < 420; i++) assert.equal(sample(i, 40, 40 + i), null);
  assert.ok(trk.watch.visited.size <= 256);
  assert.equal(sample(420, 40, 460).code, 'timeout');
  runtime.beginTrip(trk, { cmdId: 'trip' }, 1000);
  for (let i = 0; i < 90; i++) assert.equal(sample(i, 40, 40 + i % 12), null);
  assert.equal(sample(90, 40, 46).code, 'no-progress');
});

test('a manual journey owns movement during a retry, stale reports do not cancel a fresh dispatch', () => {
  const trk = { consecutiveFails: 0 };
  const c = { ...actor, groupHuntStage: 'walk', groupHuntCmdId: 'manual', groupHuntUpdatedAt: 900 };
  runtime.beginTrip(trk, { cmdId: 'spot' }, 1000);
  assert.equal(runtime.otherTrip(trk, c), false);
  assert.equal(runtime.otherTrip(trk, { ...c, groupHuntUpdatedAt: 1100 }), true);
  assert.equal(runtime.otherTrip(trk, { ...c, groupHuntCmdId: '', groupHuntUpdatedAt: 1100 }), true);
  runtime.recovery(trk, {}, { reason: 'stuck' }, 2, 2000);
  assert.equal(runtime.otherTrip(trk, { ...c, groupHuntCmdId: 'spot' }), false);
  assert.equal(runtime.otherTrip(trk, c), true);
  assert.equal(runtime.otherTrip(trk, { ...c, groupHuntStage: 'complete' }), false);
  trk.manualTrip = { tabId: actor.tabId, cmdId: 'manual', until: 10000 };
  assert.equal(runtime.otherTrip(trk, actor, 9000), true);
  assert.equal(runtime.otherTrip(trk, { ...actor, tabId: 'new-tab' }, 9000), false);
  assert.equal(runtime.otherTrip(trk, actor, 10000), false);
  assert.equal(runtime.otherTrip(trk, { ...c, groupHuntStage: 'complete' }, 9000), false);
});

test('journal filters, monotonic cursor, retention, restart and credential exclusion', t => {
  const dir = scratch(t);
  const log = createMonitorLog(dir, { capacity: 4 });
  const c = { charKey: 's2:1', charName: '測試' };
  for (let i = 0; i < 6; i++) log.add(i % 2 ? 'warn' : 'info', 'spot', 'retry', '路線 ' + i, c);
  const first = log.query(new URLSearchParams('limit=2'));
  assert.equal(first.total, 4);
  assert.equal(first.hasMore, true);
  const second = log.query(new URLSearchParams('before=' + first.events[1].id));
  assert.equal(second.events.length, 2);
  assert.equal(second.hasMore, false);
  assert.equal(log.query(new URLSearchParams('q=路線&level=warn&category=spot&charKey=s2:1')).total, 2);
  assert.equal(log.query(new URLSearchParams('until=1')).total, 0);
  log.add('error', 'system', 'test', 'token=FAKESECRET', { charKey: 's2:acct:FAKESECRET' }, { payload: 'FAKESECRET', reason: 'https://example.com/?tk=FAKESECRET' });
  log.flush();
  assert.doesNotMatch(fs.readFileSync(path.join(dir, 'monitor-events.log'), 'utf8'), /FAKESECRET/);
  const reloaded = createMonitorLog(dir);
  assert.equal(reloaded.query(new URLSearchParams()).counts.error, 1);
  assert.ok(reloaded.add('info', 'system', 'start', '啟動').id > first.events[0].id);
  reloaded.flush();
});

test('event files rotate, reload in order and tolerate a torn record', t => {
  const dir = scratch(t);
  const log = createMonitorLog(dir, { maxBytes: 500 });
  for (let i = 0; i < 20; i++) {
    log.add('info', 'spot', 'step', 'step ' + i);
    log.flush();
  }
  assert.equal(fs.readdirSync(dir).length, 2);
  fs.appendFileSync(path.join(dir, 'monitor-events.log'), '{"partial"');
  const newer = createMonitorLog(dir);
  const items = newer.query(new URLSearchParams()).events;
  assert.equal(items[0].message, 'step 19');
  assert.ok(items[0].id > items[1].id);
  assert.ok(items.length < 20);
  newer.add('info', 'system', 'start', 'restored');
  newer.flush();
  assert.equal(createMonitorLog(dir).query(new URLSearchParams()).events[0].message, 'restored');
});

test('isolated local service controls, recovery, automation and persisted stop', async t => {
  const dir = scratch(t);
  process.env.EDISON_SYNC_DATA_DIR = dir;
  const { startServer } = require('../server');
  t.mock.timers.enable({ apis: ['Date', 'setInterval'], now: Date.now() });
  const run = () => startServer({ dataDir: dir, port: 0, quiet: true, disableExternalIpProbe: true });
  let instance = run();
  t.after(async () => { if (instance.server.listening) await new Promise(resolve => instance.shutdown(resolve)); });
  await once(instance.server, 'listening');
  const url = route => 'http://127.0.0.1:' + instance.server.address().port + '/api/monitor/' + route;
  const api = async (route, body) => {
    const r = await fetch(url(route), { method: body ? 'POST' : 'GET', body: body && JSON.stringify(body),
      headers: { 'Content-Type': 'application/json', 'X-Edison-Token': instance.keys.token } });
    const result = await r.json();
    assert.equal(result.ok, true, route + ' ' + result.error);
    return result;
  };
  const report = patch => api('report', { ...actor, ...patch });
  const op = (op, targets = ['s2:1']) => api('char-spots/batch', { op, targets });
  const live = async () => (await api('snapshot')).characters.find(c => c.charKey === 's2:1').charSpot;
  const tick = async (ms, raw) => {
    await report(raw);
    await live();
    t.mock.timers.tick(ms);
    await new Promise(resolve => setImmediate(resolve));
    return (await report(raw)).commands;
  };
  assert.equal((await fetch(url('char-spots/logs'))).status, 401);
  assert.equal((await report()).charKey, 's2:1');
  const other = { charId: 2, tabId: 'other', charName: '測試乙' };
  await report(other);
  await api('char-spots/config', { guardEnabled: false, respectHumanStagger: false, maxConsecutiveFails: 2 });
  await api('char-spots/set', { charKey: 's2:2', primary: goal, enabled: true });
  await api('char-spots/set', { charKey: 's2:1', primary: goal, enabled: false });
  assert.equal((await live()).runState, 'paused');
  assert.equal((await op('start-auto-hunt', [])).affected, 0);
  assert.equal((await op('start-auto-hunt')).dispatchResult.dispatchedCount, 1);
  assert.equal((await live()).runState, 'running');
  const outside = (await api('snapshot')).characters.find(c => c.charKey === 's2:2').charSpot;
  assert.equal(outside.stage, 'guard-off');
  assert.equal(outside.enabled, true);
  await op('pause-auto-hunt');
  const paused = await report();
  assert.ok(paused.commands.some(c => c.payload.spotStop));
  assert.ok(!paused.commands.some(c => c.payload.spotRun));
  assert.equal((await live()).stage, 'paused');

  // A player's stop must outrank arrival, without issuing another stop or
  // consuming a recovery attempt. A repeated report must remain harmless.
  const cancelled = { groupHuntOutcome: 'cancelled', groupHuntCode: 'panel-stop', groupHuntReason: '手動取消' };
  const spotAction = c => c.payload.spotRun || c.payload.spotStop;
  let previous = '';
  for (const xy of [100, 45]) {
    await op('start-auto-hunt');
    const departure = (await report()).commands.find(c => c.action === 'group-hunt');
    if (previous) {
      await tick(2000, { ...cancelled, groupHuntCmdId: previous });
      assert.equal((await live()).runState, 'running');
    }
    await tick(2000, { groupHuntCmdId: departure.id, groupHuntStage: 'walk' });
    const terminal = { ...cancelled, groupHuntCmdId: departure.id, x: xy, y: xy };
    assert.ok(!(await tick(2000, terminal)).some(spotAction));
    assert.ok(!(await tick(6000, terminal)).some(spotAction));
    const state = await live();
    assert.equal(state.runState, 'paused');
    assert.equal(state.recoveryAttempts, 0);
    assert.equal(state.diagnosis, cancelled.groupHuntReason);
    const entries = (await api('char-spots/logs?category=spot')).events.filter(
      e => e.code === 'pause-auto-hunt' && e.details.cmdId === departure.id);
    assert.equal(entries.length, 1);
    assert.equal(entries[0].details.reason, cancelled.groupHuntReason);
    previous = departure.id;
  }
  await report(other);
  const untouched = (await api('snapshot')).characters.find(c => c.charKey === 's2:2').charSpot;
  assert.equal(untouched.runState, 'running');
  assert.equal(untouched.stage, 'guard-off');

  await op('start-auto-hunt');
  const timed = (await report()).commands.find(c => c.action === 'group-hunt');
  await tick(2000, { ...cancelled, x: 100, y: 100, groupHuntCmdId: timed.id, groupHuntCode: 'ai-timeout' });
  assert.equal((await live()).stage, 'recovering');
  const autoRetry = (await tick(6000, { ...cancelled, groupHuntCmdId: timed.id })).find(c => c.action === 'group-hunt');
  assert.equal(autoRetry.payload.routeAttempt, 1);
  await op('stop-auto-hunt');
  await report();

  await op('start-auto-hunt');
  await api('control', { action: 'group-hunt', targets: [actor.tabId],
    payload: { ...goal, x: 75 }, humanStagger: false });
  const queue = (await report()).commands.filter(c => c.action === 'group-hunt');
  assert.equal(queue.length, 1);
  assert.equal(queue[0].payload.x, 75);
  assert.equal((await tick(2000, {})).some(c => c.payload.spotRun || c.payload.spotStop), false);
  assert.equal((await live()).stage, 'waiting-task');
  await op('pause-auto-hunt');
  await report();
  await op('start-auto-hunt');
  const cmd = (await report()).commands.find(c => c.action === 'group-hunt');
  assert.equal(cmd.payload.spotRun, true);
  assert.equal(cmd.payload.arriveRadius, 2);
  const moving = { groupHuntCmdId: cmd.id, groupHuntStage: 'walk' };
  await tick(2000, moving);
  for (let i = 0; i < 8; i++) await tick(2000, moving);
  const recovering = await live();
  assert.equal(recovering.stage, 'recovering', JSON.stringify(recovering));
  assert.equal(recovering.recoveryAttempts, 1);
  const manual = { groupHuntCmdId: 'manual', groupHuntStage: 'walk', groupHuntUpdatedAt: Date.now() };
  assert.equal((await tick(6000, manual)).some(c => c.payload.spotRun || c.payload.spotStop), false);
  assert.equal((await live()).stage, 'waiting-task');
  const retry = (await tick(2000, {})).find(c => c.action === 'group-hunt');
  assert.equal(retry.payload.routeAttempt, 1);
  await tick(2000, { ...moving, groupHuntCmdId: retry.id });
  manual.groupHuntUpdatedAt = Date.now();
  assert.equal((await tick(2000, manual)).some(c => c.payload.spotRun || c.payload.spotStop), false);
  assert.equal((await live()).stage, 'waiting-task');
  const resumed = (await tick(4000, {})).find(c => c.action === 'group-hunt');
  assert.equal(resumed.payload.routeAttempt, 1);
  assert.equal((await live()).recoveryAttempts, 1);
  const arrived = { x: 100, y: 100, groupHuntCmdId: resumed.id, groupHuntOutcome: 'arrived' };
  await tick(2000, arrived);
  const auto = await tick(4000, arrived);
  assert.ok(auto.some(c => c.action === 'game-auto' && c.payload.on));
  await report({ ...arrived, gameAutoOn: true });
  assert.equal((await live()).stage, 'hunting');
  const stopped = await op('stop-auto-hunt');
  assert.equal(stopped.stopResult.dispatchedCount, 1);
  assert.ok((await report()).commands.some(c => c.action === 'game-auto' && !c.payload.on));
  assert.equal((await live()).stage, 'stopped');
  assert.equal((await live()).recoveryAttempts, 0);
  assert.equal((await report(other)).commands.some(c => c.payload.spotRun), false);
  assert.equal((await api('char-spots/dispatch', { targets: ['s2:1'] })).dispatchedCount, 0);
  assert.ok((await api('char-spots/logs?level=warn')).events.some(e => e.code === 'stationary'));
  await new Promise(resolve => instance.shutdown(resolve));
  instance = run();
  await once(instance.server, 'listening');
  await report();
  assert.equal((await live()).runState, 'stopped');
  assert.ok((await api('char-spots/logs')).events.some(e => e.code === 'stop-auto-hunt'));
  await api('char-spots/set', { charKey: 's2:1', primary: { ...goal, autoMode: 'path' }, autoEnsureAutoOn: false, minGoldToDepart: 10 });
  await report({ gold: 2 });
  assert.equal((await op('start-auto-hunt')).dispatchResult.skippedGold, 1);
  assert.equal((await live()).stage, 'waiting-gold');
  const pathCmd = (await tick(4000, { gold: 40 })).find(c => c.action === 'group-hunt');
  assert.equal(pathCmd.payload.autoMode, 'none');
  await tick(2000, { ...arrived, groupHuntCmdId: pathCmd.id });
  const pathAuto = await tick(4000, { ...arrived, groupHuntCmdId: pathCmd.id });
  assert.ok(pathAuto.some(c => c.action === 'path-hunt-start'));
  await report({ type: 'telemetry-bye' });
  const offline = await op('stop-auto-hunt');
  assert.equal(offline.stopResult.unconfirmedCount, 1);
  await report();
  assert.equal((await live()).stage, 'stopped');

  // A negative command acknowledgement must only affect its own journey.
  await api('char-spots/set', { charKey: 's2:1', primary: goal, minGoldToDepart: 0,
    backup: { ...goal, x: 200, enabled: true }, onLimitAction: 'fallback' });
  await op('start-auto-hunt');
  let route = (await report()).commands.find(c => c.action === 'group-hunt');
  const reject = cmdId => api('ack', { action: 'group-hunt', tabId: actor.tabId, cmdId, ok: false, detail: '目的地不可達' });
  await reject('superseded');
  await tick(2000, { groupHuntStage: 'walk', groupHuntCmdId: route.id });
  assert.equal((await live()).recoveryAttempts, 0);
  for (let failure = 1; failure <= 4; failure++) {
    await reject(route.id);
    await tick(2000, {});
    const current = await live();
    assert.equal(current.recoveryAttempts, failure);
    assert.equal(current.activeSlot, failure < 2 ? 'primary' : 'backup');
    if (failure === 4) {
      assert.equal(current.stage, 'blocked');
      assert.equal((await tick(12000, {})).some(c => c.payload.spotRun), false);
      break;
    }
    assert.equal(current.stage, 'recovering');
    route = (await tick(6000, {})).find(c => c.action === 'group-hunt');
    assert.equal(route.payload.x, failure < 2 ? 100 : 200);
  }
  assert.ok((await api('char-spots/logs?level=error&category=spot&charKey=s2%3A1')).events.some(e => e.details.reason === 'blocked'));
});

test('batch copy-from, update-fields, and accounts batch-update preserve individual coordinates and update metadata cleanly', async t => {
  const dir = scratch(t);
  process.env.EDISON_SYNC_DATA_DIR = dir;
  const { startServer } = require('../server');
  const instance = startServer({ dataDir: dir, port: 0, quiet: true, disableExternalIpProbe: true });
  t.after(async () => { if (instance.server.listening) await new Promise(resolve => instance.shutdown(resolve)); });
  await once(instance.server, 'listening');
  const url = route => 'http://127.0.0.1:' + instance.server.address().port + '/api/monitor/' + route;
  const api = async (route, body) => {
    const r = await fetch(url(route), {
      method: body ? 'POST' : 'GET',
      body: body && JSON.stringify(body),
      headers: { 'Content-Type': 'application/json', 'X-Edison-Token': instance.keys.token }
    });
    return { status: r.status, data: await r.json() };
  };

  await api('report', { ...actor, charId: 1, tabId: 'tab-1', charName: '騎士甲' });
  await api('report', { ...actor, charId: 2, tabId: 'tab-2', charName: '騎士乙' });
  await api('report', { ...actor, charId: 3, tabId: 'tab-3', charName: '妖精丙' });

  await api('char-spots/set', {
    charKey: 's2:1',
    groupTag: '打幣一組',
    onLimitAction: 'fallback',
    maxReturns: 4,
    minHpToReturnPct: 75,
    scheduleEnabled: true,
    activeHours: '09:00-22:00',
    primary: { mapId: 8, spotName: '奇岩地監', x: 100, y: 120, autoMode: 'game', patrolRadius: 18, nativeAutoPreset: '省水掛機' },
    backup: { enabled: true, mapId: 9, spotName: '備用點', x: 50, y: 60, autoMode: 'edison' }
  });

  // copy-from with spread copies primary, backup, guard, schedule, groupTag to targets (skipping source)
  const copyRes = await api('char-spots/batch', {
    op: 'copy-from',
    sourceCharKey: 's2:1',
    targets: ['s2:1', 's2:2', 's2:3'],
    autoSpreadRadius: 3
  });
  assert.equal(copyRes.status, 200);
  assert.equal(copyRes.data.ok, true);
  assert.equal(copyRes.data.affected, 2);
  const p2 = copyRes.data.charSpots.spots['s2:2'];
  const p3 = copyRes.data.charSpots.spots['s2:3'];
  assert.equal(p2.groupTag, '打幣一組');
  assert.equal(p2.onLimitAction, 'fallback');
  assert.equal(p2.maxReturns, 4);
  assert.equal(p2.scheduleEnabled, true);
  assert.equal(p2.activeHours, '09:00-22:00');
  assert.equal(p2.primary.nativeAutoPreset, '省水掛機');
  assert.equal(p2.backup.mapId, 9);
  assert.ok(p2.primary.x !== 100 || p2.primary.y !== 120, 'spread offset applied to target');
  assert.ok(p2.primary.x !== p3.primary.x || p2.primary.y !== p3.primary.y, 'distinct spread coords');

  // update-fields updates metadata & primary autoPreset without touching individual mapId/x/y
  const prevX2 = p2.primary.x;
  const prevY2 = p2.primary.y;
  const updRes = await api('char-spots/batch', {
    op: 'update-fields',
    targets: ['s2:2', 's2:3'],
    fields: {
      groupTag: '傲慢二組',
      nativeAutoPreset: '衝等全力',
      autoMode: 'edison',
      maxReturns: 6,
      scheduleEnabled: false
    }
  });
  assert.equal(updRes.status, 200);
  assert.equal(updRes.data.affected, 2);
  const u2 = updRes.data.charSpots.spots['s2:2'];
  assert.equal(u2.groupTag, '傲慢二組');
  assert.equal(u2.primary.nativeAutoPreset, '衝等全力');
  assert.equal(u2.primary.autoMode, 'edison');
  assert.equal(u2.primary.x, prevX2);
  assert.equal(u2.primary.y, prevY2);
  assert.equal(u2.maxReturns, 6);
  assert.equal(u2.scheduleEnabled, false);

  // accounts batch-update supports server, hostTag, groupTag, postLoginAuto, autoMatchChar
  const s1 = await api('accounts', { action: 'save', account: 'acc1', server: 's2', charName: '騎士甲' });
  const s2 = await api('accounts', { action: 'save', account: 'acc2', server: 's2', charName: '騎士乙' });
  const batchAcct = await api('accounts', {
    action: 'batch-update',
    ids: [s1.data.savedId, s2.data.savedId],
    server: 's3',
    hostTag: 'host-b',
    groupTag: '打幣組',
    postLoginAuto: 'game',
    autoLoginOn: true,
    watchdogOn: false,
    autoMatchChar: false
  });
  assert.equal(batchAcct.status, 200);
  assert.equal(batchAcct.data.updatedCount, 2);
  for (const it of batchAcct.data.accounts) {
    assert.equal(it.server, 's3');
    assert.equal(it.hostTag, 'host-b');
    assert.equal(it.groupTag, '打幣組');
    assert.equal(it.postLoginAuto, 'game');
    assert.equal(it.autoLoginOn, true);
    assert.equal(it.watchdogOn, false);
    assert.equal(it.autoMatchChar, false);
  }
});

test('batch-credentials saves uniform/per-item passwords, autofills live non-world tabs, and handshakes maint shortcuts', async t => {
  const dir = scratch(t);
  process.env.EDISON_SYNC_DATA_DIR = dir;
  const { startServer } = require('../server');
  const instance = startServer({ dataDir: dir, port: 0, quiet: true, disableExternalIpProbe: true });
  t.after(async () => { if (instance.server.listening) await new Promise(resolve => instance.shutdown(resolve)); });
  await once(instance.server, 'listening');
  const base = 'http://127.0.0.1:' + instance.server.address().port;
  const api = async (route, body) => {
    const r = await fetch(base + '/api/monitor/' + route, {
      method: body ? 'POST' : 'GET',
      body: body && JSON.stringify(body),
      headers: { 'Content-Type': 'application/json', 'X-Edison-Token': instance.keys.token }
    });
    return { status: r.status, data: await r.json() };
  };

  // Create 3 accounts: one already has password, two missing passwords
  await api('accounts', { action: 'save', account: 'alpha', password: 'keep-me-password', server: 's2', charName: '阿法' });
  await api('accounts', { action: 'save', account: 'beta', server: 's2', charName: '貝塔' });
  await api('accounts', { action: 'save', account: 'gamma', server: 's2', charName: '伽馬' });

  // Open 3 live tabs: alpha inWorld, beta on login-screen, gamma in maint
  await api('report', { ...actor, tabId: 'tab-alpha', charId: 101, charName: '阿法', inWorld: true, controlCapable: true, loginAccount: 'alpha', loginStage: 'in-world', loginHasPassword: true });
  await api('report', { ...actor, tabId: 'tab-beta', charId: 0, charName: '', inWorld: false, controlCapable: true, loginAccount: 'beta', loginCharName: '貝塔', loginStage: 'login-screen', loginHasPassword: false });
  await api('report', { ...actor, tabId: 'tab-gamma', charId: 0, charName: '', inWorld: false, controlCapable: true, loginAccount: 'gamma', loginCharName: '伽馬', loginStage: 'maint', loginHasPassword: false });

  // 1) uniformPassword + missingOnly + alsoFillLiveTabs (triggerLogin: true -> beta triggers, gamma in maint does NOT trigger, alpha inWorld skipped)
  const uni = await api('accounts', {
    action: 'batch-credentials',
    uniformPassword: 'shared-pass-99',
    missingOnly: true,
    alsoFillLiveTabs: true,
    triggerLogin: true
  });
  assert.equal(uni.status, 200);
  assert.equal(uni.data.ok, true);
  assert.equal(uni.data.updatedCount, 2);
  assert.equal(uni.data.filledTabsCount, 2);
  const byAcct = new Map(uni.data.accounts.map(a => [a.account, a]));
  assert.equal(byAcct.get('alpha').hasPassword, true);
  assert.equal(byAcct.get('beta').hasPassword, true);
  assert.equal(byAcct.get('gamma').hasPassword, true);

  // Pull queued commands via report for each tab
  const rAlpha = await api('report', { ...actor, tabId: 'tab-alpha', charId: 101, charName: '阿法', inWorld: true, controlCapable: true, loginAccount: 'alpha', loginStage: 'in-world', loginHasPassword: true });
  const rBeta = await api('report', { ...actor, tabId: 'tab-beta', charId: 0, charName: '', inWorld: false, controlCapable: true, loginAccount: 'beta', loginCharName: '貝塔', loginStage: 'login-screen', loginHasPassword: false });
  const rGamma = await api('report', { ...actor, tabId: 'tab-gamma', charId: 0, charName: '', inWorld: false, controlCapable: true, loginAccount: 'gamma', loginCharName: '伽馬', loginStage: 'maint', loginHasPassword: false });

  assert.equal((rAlpha.data.commands || []).some(c => c.action === 'login-control'), false, 'inWorld tab must not receive apply-login');
  const betaCmd = (rBeta.data.commands || []).find(c => c.action === 'login-control' && c.payload?.sub === 'apply-login');
  const gammaCmd = (rGamma.data.commands || []).find(c => c.action === 'login-control' && c.payload?.sub === 'apply-login');
  assert.ok(betaCmd, 'beta login-screen tab receives apply-login');
  assert.equal(betaCmd.payload.password, 'shared-pass-99');
  assert.equal(betaCmd.payload.triggerNow, true);
  assert.ok(gammaCmd, 'gamma maint tab receives apply-login');
  assert.equal(gammaCmd.payload.password, 'shared-pass-99');
  assert.equal(gammaCmd.payload.triggerNow, false, 'maint tab must fill credentials without hammering login');

  // Verify alpha's original password was NOT overwritten by uniformPassword missingOnly, and secretsData mirrored all 3
  const secRes = await fetch(base + '/api/sync', { headers: { 'X-Edison-Token': instance.keys.token } });
  const secData = await secRes.json();
  assert.equal(secData.secretsData?.accountSecrets?.alpha?.p, 'keep-me-password');
  assert.equal(secData.secretsData?.accountSecrets?.beta?.p, 'shared-pass-99');
  assert.equal(secData.secretsData?.accountSecrets?.gamma?.p, 'shared-pass-99');

  // 2) items update + createMissing + fill-only (triggerLogin: false)
  const perItem = await api('accounts', {
    action: 'batch-credentials',
    createMissing: true,
    alsoFillLiveTabs: true,
    triggerLogin: false,
    items: [
      { account: 'beta', password: 'beta-new-pass', server: 's2' },
      { account: 'delta', password: 'delta-pass', charName: '德爾塔', server: 's3' }
    ]
  });
  assert.equal(perItem.status, 200);
  assert.equal(perItem.data.updatedCount, 1);
  assert.equal(perItem.data.createdCount, 1);
  assert.equal(perItem.data.filledTabsCount, 1);
  const rBeta2 = await api('report', { ...actor, tabId: 'tab-beta', charId: 0, charName: '', inWorld: false, controlCapable: true, loginAccount: 'beta', loginCharName: '貝塔', loginStage: 'login-screen', loginHasPassword: false });
  const betaCmd2 = (rBeta2.data.commands || []).find(c => c.action === 'login-control' && c.payload?.sub === 'apply-login');
  assert.ok(betaCmd2);
  assert.equal(betaCmd2.payload.password, 'beta-new-pass');
  assert.equal(betaCmd2.payload.triggerNow, false);

  // 3) Chrome shortcut auto-handshake (#ed_acct=delta&ed_auto=1) works even on maint stage with triggerNow: false
  const rDelta = await api('report', {
    ...actor,
    server: 's3',
    tabId: 'tab-delta-shortcut',
    charId: 0,
    charName: '',
    inWorld: false,
    controlCapable: true,
    loginUrlAuto: true,
    loginAccount: 'delta',
    loginCharName: '德爾塔',
    loginStage: 'maint',
    loginHasPassword: false,
    loginAutoOn: false
  });
  const deltaCmd = (rDelta.data.commands || []).find(c => c.action === 'login-control' && c.payload?.sub === 'apply-login');
  assert.ok(deltaCmd, 'shortcut auto-handshake should fill credentials during maint');
  assert.equal(deltaCmd.payload.password, 'delta-pass');
  assert.equal(deltaCmd.payload.triggerNow, false);
});

test('2 deaths on primary switch to backup route or backup spot, and 1 death on backup stops immediately', () => {
  // Case A: LAS transit deaths on 530 heading to 472 (no backup spot configured) -> 2nd death switches to backup LAS route; 1st death on backup stops
  const trkLas = { activeSlot: 'primary', stage: 'boot-deploying', failoverCount: 0 };
  const profNoBackup = { onLimitAction: 'rest', backup: { enabled: false } };
  const d1 = runtime.recordDeath(trkLas, profNoBackup, 10000, { destMapId: 472, deathMapId: 530 });
  assert.equal(d1.action, 'revive');
  assert.equal(d1.backoffSec, 10);
  const d2 = runtime.recordDeath(trkLas, profNoBackup, 60000, { destMapId: 472, deathMapId: 530 });
  assert.equal(d2.action, 'backup-route');
  assert.equal(trkLas.onBackupRoute, true);
  assert.deepEqual(trkLas.avoidLasMaps, [530]);
  const d3 = runtime.recordDeath(trkLas, profNoBackup, 120000, { destMapId: 472, deathMapId: 462 });
  assert.equal(d3.action, 'blocked');
  assert.equal(trkLas.stage, 'blocked');
  assert.match(trkLas.restReason, /備用路線陣亡 1 次/);

  // Case B: Deaths on target map itself with backup spot enabled -> 2nd death switches to backup spot; 1st death on backup stops
  const trkSpot = { activeSlot: 'primary', stage: 'watching', failoverCount: 0 };
  const profBackup = { onLimitAction: 'rest', backup: { enabled: true, spotName: '備用點' } };
  assert.equal(runtime.recordDeath(trkSpot, profBackup, 10000, { destMapId: 472, deathMapId: 472 }).action, 'revive');
  const fb = runtime.recordDeath(trkSpot, profBackup, 50000, { destMapId: 472, deathMapId: 472 });
  assert.equal(fb.action, 'fallback');
  assert.equal(trkSpot.activeSlot, 'backup');
  assert.equal(trkSpot.failoverCount, 1);
  const stopBackup = runtime.recordDeath(trkSpot, profBackup, 90000, { destMapId: 47, deathMapId: 47 });
  assert.equal(stopBackup.action, 'blocked');
  assert.equal(trkSpot.stage, 'blocked');

  // Case C: Non-LAS map with no backup spot -> 2nd death stops immediately
  const trkNone = { activeSlot: 'primary', stage: 'watching', failoverCount: 0 };
  assert.equal(runtime.recordDeath(trkNone, profNoBackup, 10000, { destMapId: 47, deathMapId: 47 }).action, 'revive');
  const stopNone = runtime.recordDeath(trkNone, profNoBackup, 50000, { destMapId: 47, deathMapId: 47 });
  assert.equal(stopNone.action, 'blocked');
  assert.match(trkNone.restReason, /連續陣亡 2 次且無備用路線/);
});
