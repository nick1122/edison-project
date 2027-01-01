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
  // Case A: LAS transit deaths on 530 heading to 472 (no backup spot configured) -> 1st en-route death rests 60s; 2nd death switches to backup LAS route; 1st death on backup stops
  const trkLas = { activeSlot: 'primary', stage: 'boot-deploying', failoverCount: 0 };
  const profNoBackup = { onLimitAction: 'rest', backup: { enabled: false } };
  const d1 = runtime.recordDeath(trkLas, profNoBackup, 10000, { destMapId: 472, deathMapId: 530 });
  assert.equal(d1.action, 'revive');
  assert.equal(d1.enRoute, true);
  assert.equal(d1.backoffSec, 60);
  const d2 = runtime.recordDeath(trkLas, profNoBackup, 90000, { destMapId: 472, deathMapId: 530 });
  assert.equal(d2.action, 'backup-route');
  assert.equal(d2.routeKind, 'las');
  assert.equal(trkLas.onBackupRoute, true);
  assert.deepEqual(trkLas.avoidLasMaps, [530]);
  assert.deepEqual(trkLas.avoidMaps, [530]);
  const d3 = runtime.recordDeath(trkLas, profNoBackup, 150000, { destMapId: 472, deathMapId: 462 });
  assert.equal(d3.action, 'blocked');
  assert.equal(trkLas.stage, 'blocked');
  assert.match(trkLas.restReason, /備用路線陣亡 1 次/);

  // Case B: Deaths on target map itself (at spot) with backup spot enabled -> 1st death retries after 10s; 2nd switches to backup spot; 1st death on backup stops
  const trkSpot = { activeSlot: 'primary', stage: 'watching', everAtSpot: true, failoverCount: 0 };
  const profBackup = { onLimitAction: 'rest', backup: { enabled: true, spotName: '備用點' } };
  const b1 = runtime.recordDeath(trkSpot, profBackup, 10000, { destMapId: 472, deathMapId: 472 });
  assert.equal(b1.action, 'revive');
  assert.equal(b1.enRoute, false);
  assert.equal(b1.backoffSec, 10);
  const fb = runtime.recordDeath(trkSpot, profBackup, 50000, { destMapId: 472, deathMapId: 472 });
  assert.equal(fb.action, 'fallback');
  assert.equal(trkSpot.activeSlot, 'backup');
  assert.equal(trkSpot.failoverCount, 1);
  const stopBackup = runtime.recordDeath(trkSpot, profBackup, 90000, { destMapId: 47, deathMapId: 47 });
  assert.equal(stopBackup.action, 'blocked');
  assert.equal(trkSpot.stage, 'blocked');

  // Case C: Non-LAS map at spot with no backup spot -> 2nd death stops immediately
  const trkNone = { activeSlot: 'primary', stage: 'watching', everAtSpot: true, failoverCount: 0 };
  assert.equal(runtime.recordDeath(trkNone, profNoBackup, 10000, { destMapId: 47, deathMapId: 47 }).action, 'revive');
  const stopNone = runtime.recordDeath(trkNone, profNoBackup, 50000, { destMapId: 47, deathMapId: 47 });
  assert.equal(stopNone.action, 'blocked');
  assert.match(trkNone.restReason, /連續陣亡 2 次且無備用路線/);

  // Case D: OUM en-route deaths on 401 heading to 310 -> 1st rests 60s; 2nd switches to OUM alternative route avoiding 401
  const trkOum = { activeSlot: 'primary', stage: 'boot-deploying', failoverCount: 0 };
  const o1 = runtime.recordDeath(trkOum, profNoBackup, 10000, { destMapId: 310, deathMapId: 401 });
  assert.equal(o1.action, 'revive');
  assert.equal(o1.backoffSec, 60);
  const o2 = runtime.recordDeath(trkOum, profNoBackup, 90000, { destMapId: 310, deathMapId: 401 });
  assert.equal(o2.action, 'backup-route');
  assert.equal(o2.routeKind, 'oum');
  assert.deepEqual(trkOum.avoidMaps, [401]);

  // Case E: TOI climbing deaths on 111 heading to 113 -> 1st rests 60s; 2nd switches to TOI alternative floor route
  const trkToi = { activeSlot: 'primary', stage: 'boot-deploying', failoverCount: 0 };
  assert.equal(runtime.recordDeath(trkToi, profNoBackup, 10000, { destMapId: 113, deathMapId: 111 }).backoffSec, 60);
  const t2 = runtime.recordDeath(trkToi, profNoBackup, 90000, { destMapId: 113, deathMapId: 111 });
  assert.equal(t2.action, 'backup-route');
  assert.equal(t2.routeKind, 'toi');
  assert.deepEqual(trkToi.avoidMaps, [111]);

  // Case F: General same-map en-route death far from dest -> 1st rests 60s; 2nd switches to same-map detour + alt warp
  const trkDetour = { activeSlot: 'primary', stage: 'boot-deploying', failoverCount: 0 };
  const g1 = runtime.recordDeath(trkDetour, profNoBackup, 10000, {
    destMapId: 30, destX: 33200, destY: 32500, arriveRadius: 2,
    deathMapId: 30, deathX: 33120, deathY: 32480, lastWarpId: 88
  });
  assert.equal(g1.action, 'revive');
  assert.equal(g1.enRoute, true);
  assert.equal(g1.backoffSec, 60);
  const g2 = runtime.recordDeath(trkDetour, profNoBackup, 90000, {
    destMapId: 30, destX: 33200, destY: 32500, arriveRadius: 2,
    deathMapId: 30, deathX: 33120, deathY: 32480, lastWarpId: 88
  });
  assert.equal(g2.action, 'backup-route');
  assert.equal(g2.routeKind, 'detour');
  assert.equal(trkDetour.onBackupRoute, true);
  assert.deepEqual(trkDetour.avoidWarpIds, [88]);
  assert.equal(trkDetour.avoidDeathZones.length, 1);
  assert.deepEqual(trkDetour.avoidDeathZones[0], { mapId: 30, x: 33120, y: 32480, radius: 14 });
});

test('char-spots batch distribute-spots assigns round-robin with per-spot anti-stack spread and supports backup slot', async (t) => {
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

  // Report 4 live chars
  for (let i = 1; i <= 4; i++) {
    await api('report', { ...actor, tabId: 'dist-tab-' + i, charId: 500 + i, charName: '分流' + i, inWorld: true, controlCapable: true });
  }
  const targets = ['s2:501', 's2:502', 's2:503', 's2:504'];
  const spots = [
    { spotName: '奧塔一樓', mapId: 101, x: 32700, y: 32800, autoMode: 'game' },
    { spotName: '龍之谷', mapId: 30, x: 33100, y: 32400, autoMode: 'edison' }
  ];

  // 1) Round-robin primary distribution with spread radius 2
  const res = await api('char-spots/batch', {
    op: 'distribute-spots',
    targets,
    slot: 'primary',
    spots,
    autoSpreadRadius: 2,
    groupTag: '分流組',
    dispatchAfter: false
  });
  assert.equal(res.status, 200);
  assert.equal(res.data.ok, true);
  assert.equal(res.data.affected, 4);

  const st = res.data.charSpots.spots;
  assert.equal(st['s2:501'].primary.mapId, 101);
  assert.equal(st['s2:502'].primary.mapId, 30);
  assert.equal(st['s2:503'].primary.mapId, 101);
  assert.equal(st['s2:504'].primary.mapId, 30);
  assert.equal(st['s2:501'].groupTag, '分流組');
  // 2 chars on map 101 should have distinct coordinates due to per-spot anti-stack spread
  assert.notDeepEqual(
    [st['s2:501'].primary.x, st['s2:501'].primary.y],
    [st['s2:503'].primary.x, st['s2:503'].primary.y]
  );

  // 2) Backup slot distribution
  const bkRes = await api('char-spots/batch', {
    op: 'distribute-spots',
    targets: ['s2:501', 's2:502'],
    slot: 'backup',
    spots: [{ spotName: '備用點A', mapId: 47, x: 32600, y: 32700, autoMode: 'game' }],
    autoSpreadRadius: 2
  });
  assert.equal(bkRes.status, 200);
  assert.equal(bkRes.data.charSpots.spots['s2:501'].backup.enabled, true);
  assert.equal(bkRes.data.charSpots.spots['s2:501'].backup.mapId, 47);

  // 3) Empty spots array rejected cleanly with 400
  const bad = await api('char-spots/batch', { op: 'distribute-spots', targets, spots: [] });
  assert.equal(bad.status, 400);
  assert.equal(bad.data.error, 'INVALID_SPOTS');
});

test('per-spot nativeAutoConfig persists on primary/backup/custom locations, merges over preset, and dispatches per-slot', async (t) => {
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

  // Save a global base preset
  const ps = await api('auto-presets', {
    action: 'save',
    name: '基礎打幣',
    settings: { sections: ['hunt', 'supply'], roamOn: true, roamRange: 20, potOn: true, hpPct: 70 }
  });
  assert.equal(ps.status, 200);

  // Report 1 live char
  await api('report', { ...actor, tabId: 'spot-auto-tab', charId: 777, charName: '專點測試', mapId: 4, x: 33400, y: 32800, inWorld: true, controlCapable: true });

  // Set primary (preset + custom override) and backup (standalone custom auto)
  const setRes = await api('char-spots/set', {
    charKey: 's2:777',
    charName: '專點測試',
    server: 's2',
    enabled: true,
    primary: {
      spotName: '歐姆地監',
      mapId: 310,
      x: 32800,
      y: 32850,
      autoMode: 'game',
      nativeAutoPreset: '基礎打幣',
      nativeAutoConfig: { sections: ['escape', 'supply'], hpPct: 82, homeOn: true, homeHpPct: 38, pvpOn: true }
    },
    backup: {
      enabled: true,
      spotName: '龍之谷備用',
      mapId: 30,
      x: 33100,
      y: 32400,
      autoMode: 'game',
      nativeAutoConfig: { sections: ['hunt', 'supply'], roamOn: true, roamRange: 0, potOn: true, hpPct: 65 }
    },
    dispatchNow: true
  });
  assert.equal(setRes.status, 200);
  assert.equal(setRes.data.ok, true);
  assert.equal(setRes.data.charSpots.spots['s2:777'].primary.nativeAutoConfig.hpPct, 82);
  assert.equal(setRes.data.charSpots.spots['s2:777'].backup.nativeAutoConfig.hpPct, 65);

  // Pull queued primary command and verify merged nativeAutoPatch (preset roamOn + custom hpPct 82 + pvpOn)
  const r1 = await api('report', { ...actor, tabId: 'spot-auto-tab', charId: 777, charName: '專點測試', mapId: 4, x: 33400, y: 32800, inWorld: true, controlCapable: true });
  const cmd1 = (r1.data.commands || []).find(c => c.action === 'group-hunt');
  assert.ok(cmd1, 'primary dispatch command should exist');
  assert.equal(cmd1.payload.nativeAutoPatch.roamOn, true);
  assert.equal(cmd1.payload.nativeAutoPatch.hpPct, 82);
  assert.equal(cmd1.payload.nativeAutoPatch.pvpOn, true);
  assert.ok(cmd1.payload.nativeAutoPatch.sections.includes('hunt'));
  assert.ok(cmd1.payload.nativeAutoPatch.sections.includes('escape'));

  // Update backup spot AUTO via batch update-fields (slot: 'backup') without altering backup coordinates
  const updBk = await api('char-spots/batch', {
    op: 'update-fields',
    slot: 'backup',
    targets: ['s2:777'],
    fields: { nativeAutoConfig: { sections: ['hunt', 'supply'], roamOn: true, roamRange: 12, potOn: true, hpPct: 68 } }
  });
  assert.equal(updBk.status, 200);
  assert.equal(updBk.data.charSpots.spots['s2:777'].backup.x, 33100);
  assert.equal(updBk.data.charSpots.spots['s2:777'].backup.nativeAutoConfig.hpPct, 68);
  assert.equal(updBk.data.charSpots.spots['s2:777'].primary.nativeAutoConfig.hpPct, 82);

  // Switch to backup & dispatch -> should carry backup's own nativeAutoPatch (hpPct 68, roamRange 12)
  const sw = await api('char-spots/batch', { op: 'switch-slot', slot: 'backup', targets: ['s2:777'], dispatchAfter: true });
  assert.equal(sw.status, 200);
  const r2 = await api('report', { ...actor, tabId: 'spot-auto-tab', charId: 777, charName: '專點測試', mapId: 4, x: 33400, y: 32800, inWorld: true, controlCapable: true });
  const cmd2 = (r2.data.commands || []).find(c => c.action === 'group-hunt');
  assert.ok(cmd2, 'backup dispatch command should exist');
  assert.equal(cmd2.payload.mapId, 30);
  assert.equal(cmd2.payload.nativeAutoPatch.hpPct, 68);
  assert.equal(cmd2.payload.nativeAutoPatch.roamRange, 12);

  // Custom location persists nativeAutoConfig
  const locRes = await api('locations', {
    action: 'save',
    name: '高壓奧7',
    mapId: 107,
    x: 32720,
    y: 32790,
    nativeAutoConfig: { sections: ['escape', 'supply'], noMobTpOn: true, teleSec: 8, hpPct: 84 }
  });
  assert.equal(locRes.status, 200);
  assert.equal(locRes.data.item.nativeAutoConfig.hpPct, 84);
  assert.equal(locRes.data.item.nativeAutoConfig.noMobTpOn, true);
});

test('player attack at Spot 1 followed by returning to town automatically switches to Backup Spot', async (t) => {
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

  // Enable guard with minimal town delay
  await api('char-spots/config', { guardEnabled: true, autoStartOnBoot: true, bootDelaySec: 2, townReturnDelaySec: 3, defaultRetryDelaySec: 2 });

  // Configure 2 chars with Spot 1 (map 310) + Backup Spot (map 30)
  // Char A: switchBackupOnPvpTown = true (default)
  // Char B: switchBackupOnPvpTown = true, normal town return (no PvP hit) -> stays on Spot 1
  const spot1 = { spotName: '練功點1·歐姆', mapId: 310, x: 32800, y: 32850, autoMode: 'game', nativeAutoConfig: { sections: ['supply'], potOn: true, hpPct: 75 } };
  const spotBk = { enabled: true, spotName: '備用點·龍谷', mapId: 30, x: 33100, y: 32400, autoMode: 'game', nativeAutoConfig: { sections: ['supply'], potOn: true, hpPct: 85 } };

  await api('char-spots/set', { charKey: 's2:801', charName: '被攻換點角', server: 's2', enabled: true, primary: spot1, backup: spotBk, switchBackupOnPvpTown: true });
  await api('char-spots/set', { charKey: 's2:802', charName: '正常補水角', server: 's2', enabled: true, primary: spot1, backup: spotBk, switchBackupOnPvpTown: true });

  // Step 1: Both chars are hunting normally at Spot 1 (map 310)
  const huntingA = { ...actor, tabId: 'pvp-a', charId: 801, charName: '被攻換點角', mapId: 310, x: 32800, y: 32850, zoneKind: 'normal', gameAutoOn: true, hpPct: 95, inWorld: true, controlCapable: true };
  const huntingB = { ...actor, tabId: 'pvp-b', charId: 802, charName: '正常補水角', mapId: 310, x: 32800, y: 32850, zoneKind: 'normal', gameAutoOn: true, hpPct: 95, inWorld: true, controlCapable: true };
  await api('report', huntingA);
  await api('report', huntingB);
  await new Promise(r => setTimeout(r, 2900)); // let guard coordinator observe watching at Spot 1

  // Step 2: Char A gets attacked by hostile player "紅名殺手" at Spot 1 and IMMEDIATELY recalls to town (safe zone, map 4)
  // (pvpHitEvent stays attached for 90s even after recalling to town within 0.2s!)
  const hitEv = { id: 1, at: Date.now(), attackerId: 9999, attackerName: '紅名殺手', mapId: 310, x: 32800, y: 32850, dmg: 180, source: 'attack' };
  await api('report', { ...huntingA, mapId: 4, mapName: '奇岩村莊', x: 33430, y: 32815, zoneKind: 'safe', gameAutoOn: false, hpPct: 90, pvpHitEvent: hitEv });
  await api('report', { ...huntingB, mapId: 4, mapName: '奇岩村莊', x: 33432, y: 32815, zoneKind: 'safe', gameAutoOn: false, hpPct: 90 });
  await new Promise(r => setTimeout(r, 3100)); // let guard coordinator refresh cache and react to town return

  // Verify snapshot: Char A switched to backup slot; Char B remained on primary slot!
  const snapRes = await fetch(base + '/api/monitor/snapshot', { headers: { 'X-Edison-Token': instance.keys.token } });
  const snap = await snapRes.json();
  const cA = (snap.characters || []).find(c => c.charId === 801);
  const cB = (snap.characters || []).find(c => c.charId === 802);
  assert.ok(cA?.charSpot, 'Char A charSpot state exists');
  assert.ok(cB?.charSpot, 'Char B charSpot state exists');
  assert.equal(cA.charSpot.activeSlot, 'backup', 'Char A must switch to backup spot after player attack + town return');
  assert.equal(cA.charSpot.spotName, '備用點·龍谷');
  assert.match(cA.charSpot.lastDriftReason || '', /紅名殺手/);
  assert.equal(cB.charSpot.activeSlot, 'primary', 'Char B normal town return without player attack must stay on Spot 1');
});

test('Spot Library custom spots persist map-wide behavior, linked fallback spot, import, and apply-location deploys full fleet policy', async (t) => {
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

  // 1) Save Backup Spot in Spot Library with tight formation & custom AUTO
  const fbRes = await api('locations', {
    action: 'save',
    name: '備用龍谷外圍',
    category: '備用安全',
    mapId: 30,
    x: 33100,
    y: 32400,
    defaultAutoMode: 'game',
    behavior: { formation: 'tight', spreadRadius: 0, patrolRadius: 12, arriveRadius: 2, autoPartyMode: 'stay-party', pvpPolicy: 'peaceful' },
    nativeAutoConfig: { sections: ['supply'], potOn: true, hpPct: 80 }
  });
  assert.equal(fbRes.status, 200);
  const fbId = fbRes.data.item.id;
  assert.equal(fbRes.data.item.behavior.formation, 'tight');

  // 2) Save Primary Spot in Spot Library with anchor formation, evade-backup, linked fallbackSpotId, guardPolicy, and custom AUTO
  const mainRes = await api('locations', {
    action: 'save',
    name: '歐姆深處定點',
    category: '高危PVP',
    mapId: 310,
    x: 32800,
    y: 32850,
    defaultAutoMode: 'game',
    groupTag: '歐姆團',
    priority: 2,
    fallbackSpotId: fbId,
    behavior: { formation: 'anchor', spreadRadius: 2, patrolRadius: 0, arriveRadius: 2, autoPartyMode: 'stay-party', pvpPolicy: 'evade-backup' },
    guardPolicy: { driftRadius: 22, maxReturns: 2, onLimitAction: 'fallback', minHpToReturnPct: 72, switchBackupOnPvpTown: true, scheduleEnabled: true, activeHours: '22:00-09:00' },
    nativeAutoConfig: { sections: ['supply'], potOn: true, hpPct: 84 }
  });
  assert.equal(mainRes.status, 200);
  const mainId = mainRes.data.item.id;
  assert.equal(mainRes.data.item.fallbackSpotId, fbId);

  // 3) Report 2 live chars and deploy via apply-location
  await api('report', { ...actor, tabId: 'lib-1', charId: 901, charName: '圖庫甲', mapId: 4, x: 33400, y: 32800, inWorld: true, controlCapable: true });
  await api('report', { ...actor, tabId: 'lib-2', charId: 902, charName: '圖庫乙', mapId: 4, x: 33401, y: 32800, inWorld: true, controlCapable: true });

  const dep = await api('char-spots/batch', {
    op: 'apply-location',
    locationId: mainId,
    targets: ['s2:901', 's2:902'],
    slot: 'primary',
    applyLinkedFallback: true,
    applyGuardPolicy: true,
    dispatchAfter: false
  });
  assert.equal(dep.status, 200);
  assert.equal(dep.data.affected, 2);

  const p1 = dep.data.charSpots.spots['s2:901'];
  const p2 = dep.data.charSpots.spots['s2:902'];
  // Primary anchor formation -> patrolRadius 0, roamRange 0 merged into nativeAutoConfig, and spread coordinates distinct
  assert.equal(p1.primary.mapId, 310);
  assert.equal(p1.primary.patrolRadius, 0);
  assert.equal(p1.primary.nativeAutoConfig.hpPct, 84);
  assert.equal(p1.primary.nativeAutoConfig.roamRange, 0);
  assert.equal(p1.primary.nativeAutoConfig.noMobTpOn, false);
  assert.notDeepEqual([p1.primary.x, p1.primary.y], [p2.primary.x, p2.primary.y]);
  // Linked backup spot auto-populated with tight formation (same exact x,y!) and its own AUTO
  assert.equal(p1.backup.enabled, true);
  assert.equal(p1.backup.mapId, 30);
  assert.equal(p1.backup.tightPack, true);
  assert.equal(p1.backup.nativeAutoConfig.hpPct, 80);
  assert.equal(p1.backup.nativeAutoConfig.politeOn, true);
  assert.deepEqual([p1.backup.x, p1.backup.y], [p2.backup.x, p2.backup.y]);
  // Guard policy & group tag applied
  assert.equal(p1.groupTag, '歐姆團');
  assert.equal(p1.priority, 2);
  assert.equal(p1.driftRadius, 22);
  assert.equal(p1.switchBackupOnPvpTown, true);
  assert.equal(p1.scheduleEnabled, true);
  assert.equal(p1.activeHours, '22:00-09:00');

  // 4) Import custom locations merges cleanly
  const imp = await api('locations', {
    action: 'import',
    merge: true,
    items: [{ name: '匯入傲7', mapId: 107, category: '傲慢', behavior: { formation: 'roam', patrolRadius: 30, pvpPolicy: 'counter-pk' } }]
  });
  assert.equal(imp.status, 200);
  assert.equal(imp.data.count, 1);
  assert.ok(imp.data.items.some(x => x.name === '匯入傲7' && x.behavior.formation === 'roam'));
});

test('flagship Spot Hub: spotStats analytics, smart multi-spot distribute-locations by preferredClasses, backupPvpAction rest, and party-spot', async (t) => {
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

  await api('char-spots/config', { guardEnabled: true, autoStartOnBoot: true, bootDelaySec: 2, townReturnDelaySec: 3, defaultRetryDelaySec: 2 });

  // Create Backup Spot + 2 Primary Spots (one ranged-preferred, one melee-preferred)
  const bk = await api('locations', {
    action: 'save',
    name: '備用安全點',
    category: '備用安全',
    mapId: 30,
    x: 33100,
    y: 32400,
    defaultAutoMode: 'game',
    behavior: { formation: 'tight', spreadRadius: 0, patrolRadius: 12, preferredClasses: 'all' },
    nativeAutoConfig: { sections: ['supply'], potOn: true, hpPct: 80 }
  });
  const bkId = bk.data.item.id;

  const rangedSpot = await api('locations', {
    action: 'save',
    name: '妖精遠程高地',
    category: '練功',
    mapId: 310,
    x: 32800,
    y: 32850,
    defaultAutoMode: 'game',
    fallbackSpotId: bkId,
    behavior: { formation: 'spread', spreadRadius: 2, patrolRadius: 16, preferredClasses: 'ranged', pvpPolicy: 'evade-backup' },
    guardPolicy: { switchBackupOnPvpTown: true, autoReturnPrimaryMin: 20, backupPvpAction: 'rest' },
    nativeAutoConfig: { sections: ['supply'], potOn: true, hpPct: 78 }
  });
  const meleeSpot = await api('locations', {
    action: 'save',
    name: '騎士近戰前線',
    category: '高危PVP',
    mapId: 105,
    x: 32720,
    y: 32790,
    defaultAutoMode: 'game',
    fallbackSpotId: bkId,
    behavior: { formation: 'anchor', spreadRadius: 2, patrolRadius: 0, preferredClasses: 'melee', pvpPolicy: 'evade-backup' },
    guardPolicy: { switchBackupOnPvpTown: true, autoReturnPrimaryMin: 30, backupPvpAction: 'rest' },
    nativeAutoConfig: { sections: ['supply'], potOn: true, hpPct: 85 }
  });

  // Report 2 live chars: 1 Elf (ranged), 1 Knight (melee)
  const elfBase = { ...actor, tabId: 'hub-elf', charId: 951, charName: '遠程妖精', className: '妖精', mapId: 310, x: 32800, y: 32850, zoneKind: 'normal', gameAutoOn: true, hpPct: 95, gold10m: 20000, kills10m: 30, inWorld: true, controlCapable: true };
  const knBase = { ...actor, tabId: 'hub-kn', charId: 952, charName: '近戰騎士', className: '騎士', mapId: 105, x: 32720, y: 32790, zoneKind: 'normal', gameAutoOn: true, hpPct: 95, gold10m: 15000, kills10m: 20, inWorld: true, controlCapable: true };
  await api('report', elfBase);
  await api('report', knBase);

  // 1) Smart multi-spot distribution matches preferredClasses (Elf -> rangedSpot, Knight -> meleeSpot)
  const dist = await api('char-spots/batch', {
    op: 'distribute-locations',
    locationIds: [rangedSpot.data.item.id, meleeSpot.data.item.id],
    targets: ['s2:951', 's2:952'],
    applyLinkedFallback: true,
    applyGuardPolicy: true,
    dispatchAfter: false
  });
  assert.equal(dist.status, 200);
  assert.equal(dist.data.affected, 2);
  const elfProf = dist.data.charSpots.spots['s2:951'];
  const knProf = dist.data.charSpots.spots['s2:952'];
  assert.equal(elfProf.primary.mapId, 310, 'Elf must be routed to ranged-preferred spot');
  assert.equal(knProf.primary.mapId, 105, 'Knight must be routed to melee-preferred spot');
  assert.equal(elfProf.autoReturnPrimaryMin, 20);
  assert.equal(elfProf.backupPvpAction, 'rest');
  assert.equal(elfProf.backup.enabled, true);
  assert.equal(elfProf.backup.mapId, 30);

  // 2) Verify live spotStats analytics & fleet summary KPIs
  const snap1 = await (await fetch(base + '/api/monitor/snapshot', { headers: { 'X-Edison-Token': instance.keys.token } })).json();
  const stats = snap1.charSpots?.spotStats || [];
  assert.ok(stats.length >= 2, 'spotStats should aggregate active spots');
  const elfStat = stats.find(s => s.mapId === 310);
  assert.ok(elfStat, 'rangedSpot stat entry exists');
  assert.equal(elfStat.assignedCount, 1);
  assert.equal(elfStat.totalGoldPerHour, 120000);
  assert.equal(elfStat.totalKillsPerHour, 180);
  assert.ok(elfStat.charKeys.includes('s2:951'));
  assert.equal(snap1.charSpots.summary.totalGoldPerHour, 210000);

  // 3) One-click spot-scoped party-spot succeeds
  const partyRes = await api('char-spots/batch', { op: 'party-spot', targets: ['s2:951', 's2:952'] });
  assert.equal(partyRes.status, 200);
  assert.equal(partyRes.data.ok, true);

  // 4) Switch Elf to backup, then simulate player attack on Backup Spot (map 30) + town return -> backupPvpAction: 'rest' puts Elf into 'resting'
  await api('char-spots/batch', { op: 'switch-slot', slot: 'backup', targets: ['s2:951'], dispatchAfter: false });
  await api('report', { ...elfBase, mapId: 30, x: 33100, y: 32400, zoneKind: 'normal', gameAutoOn: true });
  await new Promise(r => setTimeout(r, 2900));
  const bkHit = { id: 77, at: Date.now(), attackerId: 8888, attackerName: '備點殺手', mapId: 30, x: 33100, y: 32400, dmg: 210, source: 'attack' };
  await api('report', { ...elfBase, mapId: 4, mapName: '奇岩村莊', x: 33430, y: 32815, zoneKind: 'safe', gameAutoOn: false, hpPct: 88, pvpHitEvent: bkHit });
  await new Promise(r => setTimeout(r, 3100));

  const snap2 = await (await fetch(base + '/api/monitor/snapshot', { headers: { 'X-Edison-Token': instance.keys.token } })).json();
  const elfLive = (snap2.characters || []).find(c => c.charId === 951);
  assert.equal(elfLive?.charSpot?.stage, 'resting', 'Backup PvP attack + town return with backupPvpAction=rest must rest safely');
  assert.match(elfLive?.charSpot?.lastDriftReason || '', /備點殺手/);
});

test('Phase 1-2: spotHistory analytics & grading, maxCharsPerSpot cap, rebalance-spots, maxWeightToDepartPct gate, next-favorite cascade, and clone location', async (t) => {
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

  await api('char-spots/config', { guardEnabled: true, autoStartOnBoot: true, bootDelaySec: 2, townReturnDelaySec: 2, defaultRetryDelaySec: 2 });

  // 1) Create 2 spots with maxCharsPerSpot caps + clone test
  const sA = await api('locations', {
    action: 'save',
    name: '高產狹窄點A',
    category: '練功',
    mapId: 310,
    x: 32800,
    y: 32850,
    behavior: { formation: 'spread', preferredClasses: 'ranged', maxCharsPerSpot: 1, autoPartyMode: 'stay-party' },
    guardPolicy: { maxWeightToDepartPct: 80, lowYieldFailoverMin: 15, minKillsPer10m: 3, backupPvpAction: 'next-favorite' }
  });
  const sB = await api('locations', {
    action: 'save',
    name: '寬闊分流點B',
    category: '練功',
    mapId: 311,
    x: 32820,
    y: 32870,
    behavior: { formation: 'spread', preferredClasses: 'ranged', maxCharsPerSpot: 3 },
    guardPolicy: { maxWeightToDepartPct: 80 }
  });
  const cloned = await api('locations', { action: 'clone', id: sA.data.item.id, name: '高產狹窄點A-複本' });
  assert.equal(cloned.status, 200);
  assert.equal(cloned.data.item.behavior.maxCharsPerSpot, 1);
  assert.equal(cloned.data.item.guardPolicy.maxWeightToDepartPct, 80);

  // 2) Report 3 ranged Elves and distribute across sA (cap 1) & sB (cap 3)
  await api('report', { ...actor, tabId: 'cap-1', charId: 961, charName: '妖精一', className: '妖精', mapId: 310, x: 32800, y: 32850, zoneKind: 'normal', gameAutoOn: true, hpPct: 95, gold10m: 25000, kills10m: 35, spotTelemetry: { nearbyPlayers: 4 }, inWorld: true, controlCapable: true });
  await api('report', { ...actor, tabId: 'cap-2', charId: 962, charName: '妖精二', className: '妖精', mapId: 311, x: 32820, y: 32870, zoneKind: 'normal', gameAutoOn: true, hpPct: 95, gold10m: 14000, kills10m: 20, spotTelemetry: { nearbyPlayers: 1 }, inWorld: true, controlCapable: true });
  await api('report', { ...actor, tabId: 'cap-3', charId: 963, charName: '妖精三', className: '妖精', mapId: 311, x: 32822, y: 32870, zoneKind: 'normal', gameAutoOn: true, hpPct: 95, gold10m: 15000, kills10m: 22, inWorld: true, controlCapable: true });

  const dist = await api('char-spots/batch', {
    op: 'distribute-locations',
    locationIds: [sA.data.item.id, sB.data.item.id],
    targets: ['s2:961', 's2:962', 's2:963'],
    dispatchAfter: false
  });
  assert.equal(dist.status, 200);
  const maps = ['s2:961', 's2:962', 's2:963'].map(k => dist.data.charSpots.spots[k].primary.mapId);
  assert.equal(maps.filter(m => m === 310).length, 1, 'Spot A maxCharsPerSpot=1 must be strictly respected');
  assert.equal(maps.filter(m => m === 311).length, 2, 'Overflow chars must spill into Spot B');
  assert.equal(dist.data.charSpots.spots['s2:961'].maxWeightToDepartPct, 80);

  // 3) Sample spotHistory & verify analytics grading + customLocations enrichment
  const sampled = await api('char-spots/analytics', { op: 'sample-now' });
  assert.equal(sampled.status, 200);
  const rep = sampled.data.analytics;
  assert.ok(rep.totalTrackedSpots >= 2);
  const stA = rep.spots.find(s => s.mapId === 310);
  assert.ok(stA && stA.efficiencyScore >= 70 && ['S', 'A'].includes(stA.grade), 'High-yield safe spot should score S or A');
  assert.equal(stA.avgCrowd, 4);
  const locsGet = await api('locations');
  const locA = locsGet.data.items.find(x => x.id === sA.data.item.id);
  assert.ok(locA?.analytics?.histAvgGoldPerHour >= 150000);

  // 4) Rebalance spots works cleanly
  const reb = await api('char-spots/batch', { op: 'rebalance-spots', targets: ['s2:961', 's2:962', 's2:963'], locationIds: [sA.data.item.id, sB.data.item.id], dispatchAfter: false });
  assert.equal(reb.status, 200);
  assert.equal(reb.data.affected, 3);

  // 5) Overweight town gate (maxWeightToDepartPct=80) holds char in town-recover
  await api('char-spots/set', {
    charKey: 's2:970', charName: '負重測試', server: 's2', enabled: true,
    primary: { spotName: '歐姆', mapId: 310, x: 32800, y: 32850, autoMode: 'game' },
    backup: { enabled: true, spotName: '備點A', mapId: 30, x: 33100, y: 32400, autoMode: 'game' },
    favorites: [{ spotName: '三級安全點C', mapId: 47, x: 32600, y: 32700, autoMode: 'game' }],
    maxWeightToDepartPct: 80,
    backupPvpAction: 'next-favorite'
  });
  await api('report', { ...actor, tabId: 'wt-1', charId: 970, charName: '負重測試', mapId: 4, x: 33430, y: 32815, zoneKind: 'safe', hpPct: 100, weightPct: 88, inWorld: true, controlCapable: true });
  await new Promise(r => setTimeout(r, 4200));
  const snapW = await (await fetch(base + '/api/monitor/snapshot', { headers: { 'X-Edison-Token': instance.keys.token } })).json();
  const wtLive = (snapW.characters || []).find(c => c.charId === 970);
  assert.equal(wtLive?.charSpot?.stage, 'town-recover', 'Overweight char in town must wait in town-recover');
  assert.match(wtLive?.charSpot?.diagnosis || '', /負重/);

  // 6) Backup PvP hit + next-favorite cascade promotes favorite #1 to active backup!
  await api('char-spots/batch', { op: 'switch-slot', slot: 'backup', targets: ['s2:970'], dispatchAfter: false });
  await api('report', { ...actor, tabId: 'wt-1', charId: 970, charName: '負重測試', mapId: 30, x: 33100, y: 32400, zoneKind: 'normal', gameAutoOn: true, hpPct: 95, weightPct: 40, inWorld: true, controlCapable: true });
  await new Promise(r => setTimeout(r, 2900));
  await api('report', { ...actor, tabId: 'wt-1', charId: 970, charName: '負重測試', mapId: 4, x: 33430, y: 32815, zoneKind: 'safe', gameAutoOn: false, hpPct: 90, weightPct: 40, pvpHitEvent: { id: 91, at: Date.now(), attackerId: 7777, attackerName: '追殺者', mapId: 30, dmg: 190 }, inWorld: true, controlCapable: true });
  await new Promise(r => setTimeout(r, 3100));
  const snapCas = await (await fetch(base + '/api/monitor/snapshot', { headers: { 'X-Edison-Token': instance.keys.token } })).json();
  const casLive = (snapCas.characters || []).find(c => c.charId === 970);
  assert.equal(casLive?.charSpot?.activeSlot, 'backup');
  assert.equal(casLive?.charSpot?.spotName, '三級安全點C', 'next-favorite must cascade to Favorite #1 when attacked at Backup Spot');
});

test('Phase 4-9: 60-char stress distribution, O(1) cache & perf budget, diagnostics API, heal-issues, and edge-case clamping', async (t) => {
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

  // Create 6 spots (3 ranged cap=10, 3 melee cap=10) + test extreme clamping values
  const locIds = [];
  for (let i = 0; i < 6; i++) {
    const isRanged = i < 3;
    const res = await api('locations', {
      action: 'save',
      name: `壓測點${i + 1}`,
      category: '練功',
      mapId: 310 + i,
      x: 32800 + i * 10,
      y: 32850,
      behavior: { formation: 'spread', preferredClasses: isRanged ? 'ranged' : 'melee', maxCharsPerSpot: i === 0 ? 999 : 10 },
      guardPolicy: { maxWeightToDepartPct: 999, autoReturnPrimaryMin: 9999, lowYieldFailoverMin: 999 }
    });
    assert.equal(res.status, 200);
    if (i === 0) {
      assert.equal(res.data.item.behavior.maxCharsPerSpot, 50, 'maxCharsPerSpot clamped to 50');
      assert.equal(res.data.item.guardPolicy.maxWeightToDepartPct, 98, 'maxWeightToDepartPct clamped to 98');
      assert.equal(res.data.item.guardPolicy.autoReturnPrimaryMin, 720, 'autoReturnPrimaryMin clamped to 720');
      assert.equal(res.data.item.guardPolicy.lowYieldFailoverMin, 120, 'lowYieldFailoverMin clamped to 120');
      // Update cap back to 10 for balanced 60-char test
      await api('locations', { action: 'edit', id: res.data.item.id, name: `壓測點${i + 1}`, mapId: 310 + i, x: 32800, y: 32850, behavior: { formation: 'spread', preferredClasses: 'ranged', maxCharsPerSpot: 10 } });
    }
    locIds.push(res.data.item.id);
  }

  // Report 60 live characters concurrently (30 ranged Elves/Wizards, 30 melee Knights/DarkElves)
  const targets = [];
  await Promise.all(Array.from({ length: 60 }, (_, idx) => {
    const cid = 5000 + idx;
    const isRanged = idx < 30;
    targets.push('s2:' + cid);
    return api('report', {
      ...actor,
      tabId: 'stress-' + idx,
      charId: cid,
      charName: (isRanged ? '壓測妖' : '壓測騎') + idx,
      className: isRanged ? (idx % 2 === 0 ? '妖精' : '法師') : (idx % 2 === 0 ? '騎士' : '黑暗妖精'),
      mapId: 4, x: 33400 + (idx % 10), y: 32800, zoneKind: 'safe', hpPct: 95,
      gold10m: 12000 + (idx % 5) * 2000, kills10m: 18 + (idx % 7),
      spotTelemetry: { nearbyPlayers: idx % 6, nearbyHostiles: 0, lastArrivalMs: 1800 },
      inWorld: true, controlCapable: true
    });
  }));

  // Distribute all 60 chars across 6 spots and verify performance + exact capacity cap (10 each)
  const t0 = Date.now();
  const dist = await api('char-spots/batch', { op: 'distribute-locations', locationIds: locIds, targets, dispatchAfter: false });
  const elapsedMs = Date.now() - t0;
  assert.equal(dist.status, 200);
  assert.equal(dist.data.affected, 60);
  assert.ok(elapsedMs < 2000, `60-char distribution should complete quickly (took ${elapsedMs}ms)`);
  const countsByMap = new Map();
  for (const k of targets) {
    const m = dist.data.charSpots.spots[k].primary.mapId;
    countsByMap.set(m, (countsByMap.get(m) || 0) + 1);
  }
  for (let i = 0; i < 6; i++) {
    assert.equal(countsByMap.get(310 + i), 10, `Spot ${i + 1} should receive exactly 10 matched characters`);
  }

  // Diagnostics & Analytics APIs respond cleanly & fast on 60 characters
  const diag = await api('char-spots/diagnostics');
  assert.equal(diag.status, 200);
  assert.equal(diag.data.ok, true);
  assert.ok(typeof diag.data.healthScore === 'number' && diag.data.healthScore >= 0 && diag.data.healthScore <= 100);
  assert.ok(Array.isArray(diag.data.recommendations));

  // Heal-issues API heals drifted chars cleanly
  const heal = await api('char-spots/batch', { op: 'heal-issues', targets: targets.slice(0, 5), dispatchAfter: false });
  assert.equal(heal.status, 200);
  assert.equal(heal.data.ok, true);

  // Analytics reset-all clears history & refreshes cache cleanly
  const rst = await api('char-spots/analytics', { op: 'reset-all' });
  assert.equal(rst.status, 200);
  assert.equal(rst.data.ok, true);

  // Reject invalid analytics op cleanly
  const badAna = await api('char-spots/analytics', { op: 'bogus-op' });
  assert.equal(badAna.status, 400);
});

test('R11-R20: hostile evade, coordinated danger-zone evac, pre-departure supply gate, migrate-low-yield, danger-zones, plan-schedules & timeline', async (t) => {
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

  await api('char-spots/config', { guardEnabled: true, autoStartOnBoot: true, bootDelaySec: 2, townReturnDelaySec: 2, defaultRetryDelaySec: 2 });

  // 1) Danger-zones API mark & list + clear
  const dzMark = await api('char-spots/danger-zones', { op: 'mark', spotName: '歐姆高危區', mapId: 310, durationMin: 15, reason: '紅名團出沒' });
  assert.equal(dzMark.status, 200);
  assert.equal(dzMark.data.dangerZones.length, 1);
  assert.ok(dzMark.data.dangerZones[0].remainSec > 800);

  // 2) Plan-schedules API save / toggle / delete
  const scSave = await api('char-spots/plan-schedules', { op: 'save', timeHHMM: '23:00', planName: '夜間安全方案', dispatchAfter: true });
  assert.equal(scSave.status, 200);
  assert.equal(scSave.data.planSchedules.length, 1);
  const scId = scSave.data.planSchedules[0].id;
  const scTog = await api('char-spots/plan-schedules', { op: 'toggle', id: scId, enabled: false });
  assert.equal(scTog.data.planSchedules[0].enabled, false);
  const scDel = await api('char-spots/plan-schedules', { op: 'delete', id: scId });
  assert.equal(scDel.data.planSchedules.length, 0);

  // 3) Pre-departure supply gate (minHpPotsToDepart=30) holds char in town-recover when pot=10
  await api('char-spots/set', {
    charKey: 's2:6101', charName: '補水門檻角', server: 's2', enabled: true,
    primary: { spotName: '龍谷', mapId: 30, x: 33100, y: 32400, autoMode: 'game' },
    backup: { enabled: true, spotName: '安全備點', mapId: 47, x: 32600, y: 32700, autoMode: 'game' },
    minHpPotsToDepart: 30, minTpScrollsToDepart: 10
  });
  await api('report', { ...actor, tabId: 'sup-1', charId: 6101, charName: '補水門檻角', mapId: 4, x: 33430, y: 32815, zoneKind: 'safe', hpPct: 100, aiBrief: { pot: 10, tp: 25 }, inWorld: true, controlCapable: true });

  // 4) Hostile nearby auto-evade (evadeHostilesCount=2) triggers immediate switch to Backup Spot
  await api('char-spots/set', {
    charKey: 's2:6102', charName: '紅名預警角', server: 's2', enabled: true,
    primary: { spotName: '奧5獵場', mapId: 105, x: 32720, y: 32790, autoMode: 'game' },
    backup: { enabled: true, spotName: '安全備點', mapId: 47, x: 32600, y: 32700, autoMode: 'game' },
    evadeHostilesCount: 2
  });
  await api('report', { ...actor, tabId: 'evd-1', charId: 6102, charName: '紅名預警角', mapId: 105, x: 32720, y: 32790, zoneKind: 'normal', gameAutoOn: true, hpPct: 95, spotTelemetry: { nearbyPlayers: 3, nearbyHostiles: 2 }, inWorld: true, controlCapable: true });

  await new Promise(r => setTimeout(r, 4200));

  const snap = await (await fetch(base + '/api/monitor/snapshot', { headers: { 'X-Edison-Token': instance.keys.token } })).json();
  const supLive = (snap.characters || []).find(c => c.charId === 6101);
  const evdLive = (snap.characters || []).find(c => c.charId === 6102);
  assert.equal(supLive?.charSpot?.stage, 'town-recover', 'Low HP potions in town must wait in town-recover');
  assert.match(supLive?.charSpot?.diagnosis || '', /補藥/);
  assert.equal(evdLive?.charSpot?.activeSlot, 'backup', 'Hostile nearby >= evadeHostilesCount must switch to Backup Spot');
  assert.match(evdLive?.charSpot?.lastDriftReason || '', /敵對玩家/);

  // 5) migrate-low-yield moves underperforming hunter to safe Spot Library location
  await api('locations', { action: 'save', name: '高產S點', category: '打幣', mapId: 315, x: 32850, y: 32880, behavior: { formation: 'spread', preferredClasses: 'ranged', maxCharsPerSpot: 5 } });
  await api('char-spots/set', { charKey: 's2:6103', charName: '低產妖精', server: 's2', enabled: true, primary: { spotName: '舊低產點', mapId: 30, x: 33100, y: 32400, autoMode: 'game' } });
  await api('report', { ...actor, tabId: 'mig-1', charId: 6103, charName: '低產妖精', className: '妖精', mapId: 30, x: 33100, y: 32400, zoneKind: 'normal', gameAutoOn: true, gold10m: 500, kills10m: 1, inWorld: true, controlCapable: true });
  const mig = await api('char-spots/batch', { op: 'migrate-low-yield', targets: ['s2:6103'], thresholdPct: 80, dispatchAfter: false });
  assert.equal(mig.status, 200);
  assert.equal(mig.data.affected, 1);
  assert.equal(mig.data.charSpots.spots['s2:6103'].primary.spotName, '高產S點');

  // 6) Timeline API returns recorded spot events
  const tl = await api('char-spots/timeline?limit=20');
  assert.equal(tl.status, 200);
  assert.ok(tl.data.items.length >= 2, 'Timeline must record danger-mark, hostile-evade, and migrate-low-yield events');
  await api('char-spots/danger-zones', { op: 'clear-all' });
});

test('R83-R95: 100-char stress benchmark, report charSpotState push, circular fallback guard & orphan plan schedule cleanup', async (t) => {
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

  // 1) Circular fallbackSpotId guard (A -> B, then try B -> A -> must strip circular link!)
  const locA = await api('locations', { action: 'save', name: '循環測試A', mapId: 310, x: 32800, y: 32850 });
  const locB = await api('locations', { action: 'save', name: '循環測試B', mapId: 311, x: 32810, y: 32850, fallbackSpotId: locA.data.item.id });
  const locAEdit = await api('locations', { action: 'edit', id: locA.data.item.id, name: '循環測試A', mapId: 310, x: 32800, y: 32850, fallbackSpotId: locB.data.item.id });
  assert.equal(locAEdit.status, 200);
  assert.equal(locAEdit.data.item.fallbackSpotId, undefined, 'Circular fallbackSpotId A<->B must be broken automatically');
  assert.match(locAEdit.data.msg || '', /循環/);

  // 2) Plan deletion cascades cleanup on orphan planSchedules
  await api('char-spots/set', { charKey: 's2:7001', charName: '排程測', server: 's2', enabled: true, primary: { spotName: '循環測試A', mapId: 310, x: 32800, y: 32850, autoMode: 'game' } });
  const pl = await api('char-spots/plans', { op: 'save', name: '待刪方案' });
  await api('char-spots/plan-schedules', { op: 'save', timeHHMM: '06:00', planId: pl.data.plan.id, planName: '待刪方案' });
  await api('char-spots/plans', { op: 'delete', id: pl.data.plan.id });
  const scAfter = await api('char-spots/plan-schedules');
  assert.equal(scAfter.data.planSchedules.length, 0, 'Orphan planSchedule must be removed when its plan is deleted');

  // 3) Report response includes compact charSpotState for in-game Mini Spot HUD
  const repPush = await api('report', { ...actor, tabId: 'hud-1', charId: 7001, charName: '排程測', mapId: 310, x: 32800, y: 32850, gameAutoOn: true, inWorld: true, controlCapable: true });
  assert.equal(repPush.status, 200);
  assert.equal(repPush.data.charSpotState?.assigned, true);
  assert.equal(repPush.data.charSpotState?.spotName, '循環測試A');

  // 4) 100-character concurrent stress distribution across 10 spots
  const tenIds = [];
  for (let i = 0; i < 10; i++) {
    const r = await api('locations', { action: 'save', name: `百角點${i + 1}`, mapId: 320 + i, x: 32800 + i * 5, y: 32850, behavior: { formation: 'spread', preferredClasses: i < 5 ? 'ranged' : 'melee', maxCharsPerSpot: 10 } });
    tenIds.push(r.data.item.id);
  }
  const t0 = Date.now();
  const cKeys = [];
  await Promise.all(Array.from({ length: 100 }, (_, i) => {
    const cid = 8000 + i;
    cKeys.push('s2:' + cid);
    return api('report', { ...actor, tabId: 's100-' + i, charId: cid, charName: '百角' + i, className: i < 50 ? '妖精' : '騎士', mapId: 4, x: 33400, y: 32800, zoneKind: 'safe', hpPct: 95, gold10m: 15000, kills10m: 20, inWorld: true, controlCapable: true });
  }));
  const d100 = await api('char-spots/batch', { op: 'distribute-locations', locationIds: tenIds, targets: cKeys, dispatchAfter: false });
  const dt = Date.now() - t0;
  assert.equal(d100.status, 200);
  assert.equal(d100.data.affected, 100);
  assert.ok(dt < 3000, `100-char report + distribute should stay fast (took ${dt}ms)`);
});

test('adjust-coords batch API supports set with anti-stack spread, relative dx/dy shift, re-scatter, and clearXY while preserving AUTO', async (t) => {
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

  await api('report', { ...actor, tabId: 'ac-1', charId: 9101, charName: '座標甲', mapId: 310, x: 32800, y: 32850, inWorld: true, controlCapable: true });
  await api('report', { ...actor, tabId: 'ac-2', charId: 9102, charName: '座標乙', mapId: 310, x: 32802, y: 32850, inWorld: true, controlCapable: true });
  const autoCfg = { sections: ['supply'], potOn: true, hpPct: 83 };
  await api('char-spots/set', { charKey: 's2:9101', charName: '座標甲', server: 's2', primary: { spotName: '歐姆', mapId: 310, x: 32800, y: 32850, autoMode: 'game', nativeAutoConfig: autoCfg } });
  await api('char-spots/set', { charKey: 's2:9102', charName: '座標乙', server: 's2', primary: { spotName: '歐姆', mapId: 310, x: 32800, y: 32850, autoMode: 'game', nativeAutoConfig: autoCfg } });

  // 1) Set with spreadRadius=2 produces distinct coords & preserves nativeAutoConfig
  const rSet = await api('char-spots/batch', { op: 'adjust-coords', mode: 'set', slot: 'primary', targets: ['s2:9101', 's2:9102'], x: 32820, y: 32860, autoSpreadRadius: 2, dispatchAfter: false });
  assert.equal(rSet.status, 200);
  assert.equal(rSet.data.affected, 2);
  const p1 = rSet.data.charSpots.spots['s2:9101'].primary;
  const p2 = rSet.data.charSpots.spots['s2:9102'].primary;
  assert.notDeepEqual([p1.x, p1.y], [p2.x, p2.y]);
  assert.equal(p1.nativeAutoConfig.hpPct, 83, 'adjust-coords must preserve per-spot nativeAutoConfig');

  // 2) Relative shift (+5, -3)
  const rShift = await api('char-spots/batch', { op: 'adjust-coords', mode: 'shift', slot: 'primary', targets: ['s2:9101'], dx: 5, dy: -3, dispatchAfter: false });
  assert.equal(rShift.status, 200);
  assert.equal(rShift.data.charSpots.spots['s2:9101'].primary.x, p1.x + 5);
  assert.equal(rShift.data.charSpots.spots['s2:9101'].primary.y, p1.y - 3);

  // 3) ClearXY -> whole-map mode
  const rClr = await api('char-spots/batch', { op: 'adjust-coords', mode: 'set', slot: 'primary', targets: ['s2:9102'], clearXY: true, dispatchAfter: false });
  assert.equal(rClr.status, 200);
  assert.equal(rClr.data.charSpots.spots['s2:9102'].primary.x, null);
  assert.equal(rClr.data.charSpots.spots['s2:9102'].primary.y, null);
});

test('en-route spot death rests 60s before retrying primary once, then switches to alternative path on 2nd death even if client auto-revives quickly', async (t) => {
  const dir = scratch(t);
  process.env.EDISON_SYNC_DATA_DIR = dir;
  const { startServer } = require('../server');
  t.mock.timers.enable({ apis: ['Date', 'setInterval'], now: Date.now() });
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
    const data = await r.json();
    assert.equal(data.ok, true, route + ' ' + data.error);
    return data;
  };
  const char = { ...actor, tabId: 'death-strat-1', charId: 9501, charName: '路上陣亡測', mapId: 4, x: 33400, y: 32800, zoneKind: 'safe', hp: 400, maxHp: 400, hpPct: 100 };
  const report = patch => api('report', { ...char, ...patch });
  const live = async () => (await api('snapshot')).characters.find(c => c.charKey === 's2:9501').charSpot;
  const tick = async (ms, raw = {}) => {
    await report(raw);
    t.mock.timers.tick(ms);
    await new Promise(resolve => setImmediate(resolve));
    return (await report(raw)).commands;
  };

  await report();
  await api('char-spots/config', { guardEnabled: true, respectHumanStagger: false, townReturnDelaySec: 6, autoRevive: true });
  await api('char-spots/set', {
    charKey: 's2:9501', charName: '路上陣亡測', server: 's2', enabled: true,
    primary: { spotName: '龍之谷中段', mapId: 30, x: 33200, y: 32500, arriveRadius: 2, autoMode: 'game' }
  });

  // 1) Initial dispatch to primary spot
  await api('char-spots/batch', { op: 'start-auto-hunt', targets: ['s2:9501'] });
  const cmd1 = (await report()).commands.find(c => c.action === 'group-hunt');
  assert.ok(cmd1, 'first trip dispatched');
  assert.equal(cmd1.payload.onBackupRoute, undefined);

  // 2) 1st en-route death: client sends dead-enroute & already auto-revived in town before guard polls
  await api('ack', { action: 'group-hunt', tabId: char.tabId, cmdId: cmd1.id, ok: false, detail: '💀 前往 龍之谷中段 途中角色死亡' });
  const dead1Report = {
    mapId: 4, x: 33400, y: 32800, zoneKind: 'safe', dead: false, hpPct: 100,
    groupHuntCmdId: cmd1.id, groupHuntStage: '', groupHuntOutcome: 'failed', groupHuntCode: 'dead-enroute',
    groupHuntReason: '💀 前往 龍之谷中段 途中角色死亡',
    groupHuntDeathMapId: 30, groupHuntDeathX: 33120, groupHuntDeathY: 32480, groupHuntWarpId: 88
  };
  await tick(2000, dead1Report);
  const afterD1 = await live();
  assert.equal(afterD1.stage, 'boot-wait');
  assert.match(afterD1.stageLabel, /陣亡休息/);
  assert.ok(afterD1.nextRetryInMs >= 50000, 'must rest ~60s after 1st en-route death, got ' + afterD1.nextRetryInMs);

  // At +40s, must STILL be resting and NOT dispatch yet
  const midCmds = await tick(40000, dead1Report);
  assert.equal(midCmds.some(c => c.action === 'group-hunt'), false, 'must not retry before 60s rest expires');

  // At +25s more (total >= 65s), must retry primary route ONCE (without onBackupRoute)
  const retryCmds = await tick(25000, dead1Report);
  const cmd2 = retryCmds.find(c => c.action === 'group-hunt');
  assert.ok(cmd2, 'must retry primary route after 60s rest');
  assert.equal(cmd2.payload.onBackupRoute, undefined, '1st retry must still use primary route');
  assert.equal(cmd2.payload.avoidDeathZones, undefined);

  // 3) 2nd en-route death on the retry -> switches to alternative path (onBackupRoute + avoidDeathZones + avoidWarpIds)
  await tick(2000, { mapId: 30, x: 33120, y: 32480, zoneKind: 'normal', dead: true, hp: 0, hpPct: 0, groupHuntCmdId: cmd2.id, groupHuntStage: 'walk', groupHuntWarpId: 88 });
  const dead2State = await live();
  assert.equal(dead2State.stage, 'reviving');
  // Revive in town
  await tick(2000, { mapId: 4, x: 33400, y: 32800, zoneKind: 'safe', dead: false, hp: 400, hpPct: 100, groupHuntCmdId: cmd2.id, groupHuntStage: '' });
  const altWaitState = await live();
  assert.match(altWaitState.stageLabel, /替代路徑/);
  const altCmds = await tick(15000, { mapId: 4, x: 33400, y: 32800, zoneKind: 'safe', dead: false, hp: 400, hpPct: 100, groupHuntCmdId: cmd2.id, groupHuntStage: '' });
  const cmd3 = altCmds.find(c => c.action === 'group-hunt');
  assert.ok(cmd3, 'must dispatch alternative path after 2nd en-route death');
  assert.equal(cmd3.payload.onBackupRoute, true);
  assert.equal(cmd3.payload.altRoute, true);
  assert.deepEqual(cmd3.payload.avoidWarpIds, [88]);
  assert.deepEqual(cmd3.payload.avoidDeathZones, [{ mapId: 30, x: 33120, y: 32480, radius: 14 }]);

  // 4) 1st death on alternative path -> immediate hard stop (blocked) after safe revive, never dispatches again
  await tick(2000, { mapId: 30, x: 33150, y: 32520, zoneKind: 'normal', dead: true, hp: 0, hpPct: 0, groupHuntCmdId: cmd3.id, groupHuntStage: 'walk' });
  const afterBlockedRevive = await tick(2000, { mapId: 4, x: 33400, y: 32800, zoneKind: 'safe', dead: false, hp: 400, hpPct: 100, groupHuntCmdId: cmd3.id, groupHuntStage: '' });
  assert.equal(afterBlockedRevive.some(c => c.action === 'group-hunt'), false);
  const blockedState = await live();
  assert.equal(blockedState.stage, 'blocked');
  assert.match(blockedState.restReason, /備用路線陣亡 1 次/);
});

test('per-spot routePolicy supports all 3 difficulty modes for both en-route deaths and town recalls', async (t) => {
  // Unit verification of all 3 policies in spotRuntime.recordDeath
  const prof1 = { routePolicy: 'retry-3-pause', backup: { enabled: true, spotName: '備用點' } };
  const trk1 = { activeSlot: 'primary', stage: 'boot-deploying', failoverCount: 0 };
  const p1a = runtime.recordDeath(trk1, prof1, 10000, { destMapId: 472, deathMapId: 530, kind: 'death' });
  assert.equal(p1a.action, 'revive'); assert.equal(p1a.backoffSec, 60); assert.equal(p1a.count, 1); assert.equal(p1a.limit, 3);
  const p1b = runtime.recordDeath(trk1, prof1, 90000, { destMapId: 472, deathMapId: 530, kind: 'town-recall' });
  assert.equal(p1b.action, 'revive'); assert.equal(p1b.backoffSec, 60); assert.equal(p1b.count, 2); assert.equal(p1b.limit, 3);
  const p1c = runtime.recordDeath(trk1, prof1, 180000, { destMapId: 472, deathMapId: 530, kind: 'death' });
  assert.equal(p1c.action, 'blocked'); assert.equal(trk1.stage, 'blocked'); assert.equal(trk1.onBackupRoute, undefined);
  assert.match(trk1.restReason, /3 次上限/);

  const prof2 = { routePolicy: 'retry-2-switch', backup: { enabled: false } };
  const trk2 = { activeSlot: 'primary', stage: 'boot-deploying', failoverCount: 0 };
  const p2a = runtime.recordDeath(trk2, prof2, 10000, { destMapId: 472, deathMapId: 530, kind: 'town-recall' });
  assert.equal(p2a.action, 'revive'); assert.equal(p2a.backoffSec, 60); assert.equal(p2a.count, 1);
  const p2b = runtime.recordDeath(trk2, prof2, 90000, { destMapId: 472, deathMapId: 530, kind: 'death' });
  assert.equal(p2b.action, 'backup-route'); assert.equal(p2b.routeKind, 'las'); assert.equal(trk2.onBackupRoute, true);

  const prof3 = { routePolicy: 'switch-on-1', backup: { enabled: false } };
  const trk3 = { activeSlot: 'primary', stage: 'boot-deploying', failoverCount: 0 };
  const p3a = runtime.recordDeath(trk3, prof3, 10000, { destMapId: 310, deathMapId: 401, kind: 'town-recall' });
  assert.equal(p3a.action, 'backup-route'); assert.equal(p3a.routeKind, 'oum'); assert.equal(trk3.onBackupRoute, true);
  assert.deepEqual(trk3.avoidMaps, [401]);
  const p3b = runtime.recordDeath(trk3, prof3, 50000, { destMapId: 310, deathMapId: 320, kind: 'town-recall' });
  assert.equal(p3b.action, 'blocked');

  // End-to-end server test: persistence, copy-from, update-fields, and live en-route lowhp-home handling for switch-on-1 & retry-3-pause
  const dir = scratch(t);
  process.env.EDISON_SYNC_DATA_DIR = dir;
  const { startServer } = require('../server');
  t.mock.timers.enable({ apis: ['Date', 'setInterval'], now: Date.now() });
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
    const data = await r.json();
    assert.equal(data.ok, true, route + ' ' + data.error);
    return data;
  };
  const cA = { ...actor, tabId: 'rp-a', charId: 9601, charName: '策略甲', mapId: 4, x: 33400, y: 32800, zoneKind: 'safe', hp: 400, maxHp: 400, hpPct: 100 };
  const cB = { ...actor, tabId: 'rp-b', charId: 9602, charName: '策略乙', mapId: 4, x: 33400, y: 32800, zoneKind: 'safe', hp: 400, maxHp: 400, hpPct: 100 };
  await api('report', cA);
  await api('report', cB);
  await api('char-spots/config', { guardEnabled: true, respectHumanStagger: false, townReturnDelaySec: 6, autoRevive: true });
  await api('char-spots/set', {
    charKey: 's2:9601', charName: '策略甲', server: 's2', enabled: true, routePolicy: 'switch-on-1',
    primary: { spotName: '歐姆地監', mapId: 310, x: 32800, y: 32850, arriveRadius: 2, autoMode: 'game' }
  });

  // copy-from propagates routePolicy; update-fields updates it cleanly
  await api('char-spots/batch', { op: 'copy-from', sourceCharKey: 's2:9601', targets: ['s2:9602'], copyGuard: true });
  let snap = await api('snapshot');
  assert.equal(snap.characters.find(c => c.charKey === 's2:9602').charSpot.routePolicy, 'switch-on-1');
  await api('char-spots/batch', { op: 'update-fields', targets: ['s2:9602'], fields: { routePolicy: 'retry-3-pause' } });
  snap = await api('snapshot');
  assert.equal(snap.characters.find(c => c.charKey === 's2:9602').charSpot.routePolicy, 'retry-3-pause');

  // Policy 3 ('switch-on-1') on 策略甲: 1st en-route lowhp-home on map 401 immediately switches to alternative OUM route!
  await api('char-spots/batch', { op: 'start-auto-hunt', targets: ['s2:9601'] });
  const cmd1 = (await api('report', cA)).commands.find(c => c.action === 'group-hunt');
  assert.equal(cmd1.payload.routePolicy, 'switch-on-1');
  assert.equal(cmd1.payload.onBackupRoute, undefined);

  await api('report', {
    ...cA, groupHuntCmdId: cmd1.id, groupHuntStage: '', groupHuntOutcome: 'failed', groupHuntCode: 'lowhp-home',
    groupHuntReason: '🩸 低血量危急回城（HP 18%），中止前往以免低血重返怪堆',
    groupHuntDeathMapId: 401, groupHuntDeathX: 32740, groupHuntDeathY: 32800
  });
  t.mock.timers.tick(2000);
  await new Promise(resolve => setImmediate(resolve));
  snap = await api('snapshot');
  assert.match(snap.characters.find(c => c.charKey === 's2:9601').charSpot.stageLabel, /替代路徑/);
  t.mock.timers.tick(15000);
  await new Promise(resolve => setImmediate(resolve));
  const cmd2 = (await api('report', cA)).commands.find(c => c.action === 'group-hunt');
  assert.ok(cmd2, 'switch-on-1 must dispatch alternative route right after 1st town recall');
  assert.equal(cmd2.payload.onBackupRoute, true);
  assert.deepEqual(cmd2.payload.avoidMaps, [401]);
});

test('guard-free mode (守點+自由打): switches to Free Hunt when knocked away and returns to guarded spot after 10 minutes', async (t) => {
  // 1) Pure runtime position semantics for guard-free
  const dest = { mapId: 105, x: 32750, y: 32800, arriveRadius: 2 };
  const trk = { stage: 'watching', everAtSpot: true, freeHuntUntil: 0 };
  const t0 = 1_700_000_000_000;
  // Normal patrolling on same map relies on AUTO's own range (no leash pull-back even at 25 tiles)
  const pRoam = runtime.position({ mapId: 105, x: 32775, y: 32800, zoneKind: 'normal' }, dest, trk, 16, 'guard-free', t0);
  assert.equal(pRoam.reached, true);
  assert.equal(pRoam.freeRoam, true);
  assert.equal(pRoam.freeHuntActive, false);
  // Active 10-min Free Hunt on same hunting map: 110 tiles away IS reached (freeRoam=true)
  trk.freeHuntUntil = t0 + 600_000;
  const pFree = runtime.position({ mapId: 105, x: 32860, y: 32700, zoneKind: 'normal' }, dest, trk, 20, 'guard-free', t0 + 1000);
  assert.equal(pFree.reached, true);
  assert.equal(pFree.freeRoam, true);
  assert.equal(pFree.freeHuntActive, true);
  // Safe zone town NEVER counts as Free Hunt reached
  assert.equal(runtime.position({ mapId: 105, x: 32860, y: 32700, zoneKind: 'safe' }, dest, trk, 20, 'guard-free', t0 + 1000).reached, false);
  // After 10 minutes expire: reached becomes false -> triggers return to guarded spot
  const pExp = runtime.position({ mapId: 105, x: 32860, y: 32700, zoneKind: 'normal' }, dest, trk, 20, 'guard-free', t0 + 600_001);
  assert.equal(pExp.freeHuntActive, false);
  assert.equal(pExp.reached, false);

  // 2) Full end-to-end server lifecycle with mocked timers
  const dir = scratch(t);
  process.env.EDISON_SYNC_DATA_DIR = dir;
  const { startServer } = require('../server');
  t.mock.timers.enable({ apis: ['Date', 'setInterval'], now: Date.now() });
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
    const data = await r.json();
    assert.equal(data.ok, true, route + ' ' + data.error);
    return data;
  };
  const tickLoop = async (ms) => {
    t.mock.timers.tick(ms);
    await new Promise(resolve => setTimeout(resolve, 20));
  };

  const c1 = {
    ...actor, tabId: 'gf-1', charId: 9701, charName: '守點自由甲',
    mapId: 105, x: 32750, y: 32800, zoneKind: 'normal',
    autoMode: 'edison', edisonAutoOn: true, gameAutoOn: false, hp: 900, maxHp: 900, hpPct: 100
  };
  const c2 = {
    ...actor, tabId: 'gf-2', charId: 9702, charName: '守點自由乙',
    mapId: 105, x: 32750, y: 32800, zoneKind: 'normal',
    autoMode: 'edison', edisonAutoOn: true, gameAutoOn: false, hp: 900, maxHp: 900, hpPct: 100
  };
  await api('report', c1);
  await api('report', c2);
  await api('char-spots/config', { guardEnabled: true, respectHumanStagger: false, townReturnDelaySec: 4, defaultRetryDelaySec: 4 });
  await api('char-spots/set', {
    charKey: 's2:9701', charName: '守點自由甲', server: 's2', enabled: true,
    driftMode: 'guard-free', driftRadius: 20,
    primary: { spotName: '傲慢5F守點', mapId: 105, x: 32750, y: 32800, teleportId: 90105, arriveRadius: 2, autoMode: 'edison', patrolRadius: 12 }
  });
  // copy-from propagates guard-free and default 10-min freeHuntReturnMin
  await api('char-spots/batch', { op: 'copy-from', sourceCharKey: 's2:9701', targets: ['s2:9702'], copyGuard: true });

  await tickLoop(2500);
  let snap = await api('snapshot');
  const s1 = snap.characters.find(c => c.charKey === 's2:9701').charSpot;
  const s2 = snap.characters.find(c => c.charKey === 's2:9702').charSpot;
  assert.equal(s1.driftMode, 'guard-free');
  assert.equal(s1.freeHuntReturnMin, 10);
  assert.equal(s1.stage, 'hunting');
  assert.match(s1.stageLabel, /守點\+自由打/);
  assert.equal(s2.driftMode, 'guard-free');
  assert.equal(s2.freeHuntReturnMin, 10);

  // Case A: 守點自由甲 gets knocked away on the same map (random TP -> 110 tiles away)
  const knockedC1 = {
    ...c1, x: 32860, y: 32700,
    knockoutEvent: { id: 1, at: Date.now(), kind: 'pvp-tp', reason: '遭紅人攻擊瞬移逃生', fromMap: 105, fromX: 32750, fromY: 32800 }
  };
  await api('report', knockedC1);
  await tickLoop(4000);
  const repA = await api('report', knockedC1);
  // MUST switch client to free-hunt AUTO, and MUST NOT pull back to guarded spot!
  assert.ok(repA.commands.some(c => c.action === 'edison-auto' && c.payload?.freeHunt === true), 'must dispatch edison-auto with freeHunt=true');
  assert.equal(repA.commands.some(c => c.action === 'group-hunt'), false, 'must NOT walk back to guarded spot during 10-min Free Hunt');

  snap = await api('snapshot');
  const s1Free = snap.characters.find(c => c.charKey === 's2:9701').charSpot;
  assert.equal(s1Free.stage, 'hunting');
  assert.equal(s1Free.freeHuntActive, true);
  assert.ok(s1Free.freeHuntRemainSec > 550 && s1Free.freeHuntRemainSec <= 600);
  assert.match(s1Free.stageLabel, /自由打中/);

  // At +5 minutes: refresh telemetry, STILL free hunting (no premature return!)
  t.mock.timers.tick(300_000);
  await api('report', { ...knockedC1 });
  await tickLoop(4000);
  const repMid = await api('report', { ...knockedC1 });
  assert.equal(repMid.commands.some(c => c.action === 'group-hunt'), false, 'still free hunting at 5 min');
  snap = await api('snapshot');
  assert.equal(snap.characters.find(c => c.charKey === 's2:9701').charSpot.freeHuntActive, true);

  // At +10 minutes: Free Hunt expires -> automatically dispatches group-hunt back to guarded spot (32750, 32800)!
  t.mock.timers.tick(302_000);
  await api('report', { ...knockedC1 });
  await tickLoop(4000);
  await api('report', { ...knockedC1 });
  await tickLoop(4000);
  const repRet = await api('report', { ...knockedC1 });
  const retCmd = repRet.commands.find(c => c.action === 'group-hunt');
  assert.ok(retCmd, 'must dispatch group-hunt back to guarded spot after 10 minutes');
  assert.equal(retCmd.payload.mapId, 105);
  assert.equal(retCmd.payload.x, 32750);
  assert.equal(retCmd.payload.y, 32800);
  assert.equal(retCmd.payload.freeHunt, undefined);

  // Case B: 守點自由乙 knocked back to town (safe zone) -> warps to hunting map in Free Hunt mode (x:null,y:null,freeHunt:true)
  const townC2 = {
    ...c2, mapId: 4, x: 33400, y: 32800, zoneKind: 'safe', autoMode: 'off', edisonAutoOn: false,
    knockoutEvent: { id: 1, at: Date.now(), kind: 'pvp-home', reason: '遭紅人攻擊回城' }
  };
  await api('report', townC2);
  await tickLoop(4000);
  await api('report', townC2);
  await tickLoop(6000);
  const repTown = await api('report', townC2);
  const fhWarpCmd = repTown.commands.find(c => c.action === 'group-hunt');
  assert.ok(fhWarpCmd, 'knocked to town must return to hunting map in Free Hunt mode');
  assert.equal(fhWarpCmd.payload.mapId, 105);
  assert.equal(fhWarpCmd.payload.x, null);
  assert.equal(fhWarpCmd.payload.y, null);
  assert.equal(fhWarpCmd.payload.freeHunt, true);
});

test('confirmed arrival with AUTO mob-chase drift inside driftRadius counts as reached, and ACK/remote grace avoids false no-start', () => {
  // 1) Client strictly arrived and turned on AUTO, which chased a mob 4 tiles away before telemetry poll
  const trk = { stage: 'boot-deploying', cmdId: 'mc_arr_1', everAtSpot: false };
  const arrivedDrifted = {
    ...actor,
    x: 104, y: 100, // dist=4 > arriveRadius=2, but <= driftRadius=28
    groupHuntCmdId: 'mc_arr_1',
    groupHuntOutcome: 'arrived',
    groupHuntStage: '',
    gameAutoOn: true
  };
  assert.equal(runtime.position(arrivedDrifted, goal, trk, 28, 'leash').reached, true,
    'confirmed arrival within driftRadius must be accepted instead of triggering interrupted:arrived');
  // Outside driftRadius or without matching arrived outcome still must NOT count as reached
  assert.equal(runtime.position({ ...arrivedDrifted, x: 135 }, goal, trk, 28, 'leash').reached, false);
  assert.equal(runtime.position({ ...arrivedDrifted, groupHuntOutcome: '' }, goal, trk, 28, 'leash').reached, false);

  // 2) Remote VPS character gets 35s start grace, and positive ACK extends grace by +15s past ackAt
  const trkRem = {};
  runtime.beginTrip(trkRem, { cmdId: 'mc_rem_1' }, 1000);
  const remActor = { ...actor, charKey: 'remote:contabo-sg:s3:1', remoteNodeId: 'contabo-sg', groupHuntStage: '', updatedAt: 1 };
  const inspectRem = now => {
    remActor.updatedAt++;
    return runtime.inspectTrip(trkRem, remActor, runtime.position(remActor, goal, trkRem, 28), now);
  };
  assert.equal(inspectRem(24000), null, 'remote node must not fail no-start at 23s');
  // Client ACKs at 34s -> deadline extends to 49s
  trkRem.ackAt = 34000;
  assert.equal(inspectRem(40000), null, 'positive group-hunt ACK grants post-ACK telemetry grace');
  assert.equal(inspectRem(50000).code, 'no-start', 'still times out cleanly if telemetry never follows ACK');
});

test('anti-loss intelligence: deterministic resource/access failures fast-fail or instant-fallback, portal-enter-fail tagged, and rapid loss spiral auto-protects', () => {
  // 1) no-gold stops immediately (never wastes 5 retries)
  const trkGold = { activeSlot: 'primary', consecutiveFails: 0 };
  runtime.beginTrip(trkGold, { cmdId: 'cmd_gold' }, 1000);
  const cGold = { ...actor, groupHuntCmdId: 'cmd_gold', groupHuntOutcome: 'failed', groupHuntCode: 'no-gold', groupHuntReason: '金幣不足無法傳送' };
  const fGold = runtime.inspectTrip(trkGold, cGold, runtime.position(cGold, goal, trkGold, 28), 2000);
  assert.equal(fGold.deterministic, true);
  assert.equal(fGold.resourceShortage, true);
  assert.equal(runtime.recovery(trkGold, { backup: { enabled: true, mapId: 9 } }, fGold, 5, 2000), 'blocked');
  assert.equal(trkGold.stage, 'blocked');

  // 2) low-level immediately fails over to Backup spot on 1st hit (instead of 5 retries)
  const trkLv = { activeSlot: 'primary', consecutiveFails: 0, failoverCount: 0 };
  runtime.beginTrip(trkLv, { cmdId: 'cmd_lv' }, 1000);
  const cLv = { ...actor, groupHuntCmdId: 'cmd_lv', groupHuntOutcome: 'failed', groupHuntCode: 'low-level', groupHuntReason: '等級不足無法傳送' };
  const fLv = runtime.inspectTrip(trkLv, cLv, runtime.position(cLv, goal, trkLv, 28), 2000);
  assert.equal(fLv.deterministic, true);
  assert.equal(fLv.resourceShortage, false);
  assert.equal(runtime.recovery(trkLv, { backup: { enabled: true, mapId: 9, spotName: '安全備點' } }, fLv, 5, 2000), 'fallback');
  assert.equal(trkLv.activeSlot, 'backup');
  assert.equal(trkLv.failoverCount, 1);

  // 3) portal-enter-fail is tagged with portalFail:true for smart alternate cross-map routing
  const trkP = { activeSlot: 'primary', consecutiveFails: 0 };
  runtime.beginTrip(trkP, { cmdId: 'cmd_p' }, 1000);
  const cP = { ...actor, mapId: 536, groupHuntCmdId: 'cmd_p', groupHuntOutcome: 'failed', groupHuntCode: 'portal-enter-fail', groupHuntReason: '傳點未切圖' };
  const fP = runtime.inspectTrip(trkP, cP, runtime.position(cP, { ...goal, mapId: 472 }, trkP, 28), 2000);
  assert.equal(fP.code, 'portal-enter-fail');
  assert.equal(fP.portalFail, true);

  // 4) recordLossSpiral: 3 rapid loss setbacks in 10 min -> failover to backup on primary, protective rest on backup
  const trkSp = { activeSlot: 'primary', failoverCount: 0 };
  const profBk = { backup: { enabled: true, mapId: 9, spotName: '避險備用點' } };
  assert.equal(runtime.recordLossSpiral(trkSp, profBk, 10_000, { reason: '低血量(12%)緊急瞬移' }).triggered, false);
  assert.equal(runtime.recordLossSpiral(trkSp, profBk, 90_000, { reason: '低血量(15%)緊急瞬移' }).triggered, false);
  const hit1 = runtime.recordLossSpiral(trkSp, profBk, 180_000, { reason: '回到安全區（奇岩城鎮）' });
  assert.equal(hit1.triggered, true);
  assert.equal(hit1.action, 'fallback');
  assert.equal(trkSp.activeSlot, 'backup');

  // On backup spot, 3 rapid loss setbacks enter protective rest
  assert.equal(runtime.recordLossSpiral(trkSp, profBk, 200_000, { reason: '低血量緊急瞬移' }).triggered, false);
  assert.equal(runtime.recordLossSpiral(trkSp, profBk, 260_000, { reason: '低血量緊急瞬移' }).triggered, false);
  const hit2 = runtime.recordLossSpiral(trkSp, profBk, 320_000, { reason: '低血量緊急瞬移' });
  assert.equal(hit2.triggered, true);
  assert.equal(hit2.action, 'rest');
  assert.equal(trkSp.stage, 'resting');
});

test('assign-spot and char-spots/set validate coordinates cleanly, parse x,y pairs, support virtual teleports & mapId 0, and return clear msg on INVALID_SPOT', async (t) => {
  const dir = scratch(t);
  process.env.EDISON_SYNC_DATA_DIR = dir;
  const { startServer } = require('../server');
  const instance = startServer({ dataDir: dir, port: 0, quiet: true, disableExternalIpProbe: true });
  t.after(async () => { if (instance.server.listening) await new Promise(resolve => instance.shutdown(resolve)); });
  await once(instance.server, 'listening');
  const base = 'http://127.0.0.1:' + instance.server.address().port;
  const postRaw = async (route, body) => {
    const r = await fetch(base + '/api/monitor/' + route, {
      method: 'POST',
      body: JSON.stringify(body),
      headers: { 'Content-Type': 'application/json', 'X-Edison-Token': instance.keys.token }
    });
    return { status: r.status, data: await r.json() };
  };

  // Register a live character so assign-spot has a target
  const rep = await postRaw('report', {
    tabId: 'tab-val-1', server: 's3', charId: 7701, charName: '測試驗證角',
    inWorld: true, mapId: 400, x: 32867, y: 32886, hp: 1000, maxHp: 1000
  });
  assert.equal(rep.status, 200);

  // 1) Partial X/Y (null or 0) -> 400 INVALID_SPOT with descriptive Chinese msg
  const partial1 = await postRaw('char-spots/batch', { op: 'assign-spot', targets: ['s3:7701'], spot: { mapId: 28, x: 32751, y: null } });
  assert.equal(partial1.status, 400);
  assert.equal(partial1.data.error, 'INVALID_SPOT');
  assert.match(partial1.data.msg, /同時填寫/);

  const partial2 = await postRaw('char-spots/batch', { op: 'assign-spot', targets: ['s3:7701'], spot: { mapId: 400, x: 32867, y: 0 } });
  assert.equal(partial2.status, 400);
  assert.equal(partial2.data.error, 'INVALID_SPOT');
  assert.match(partial2.data.msg, /同時填寫/);

  // 2) Negative mapId -> 400 INVALID_SPOT with clear msg
  const negMap = await postRaw('char-spots/batch', { op: 'assign-spot', targets: ['s3:7701'], spot: { mapId: -1 } });
  assert.equal(negMap.status, 400);
  assert.equal(negMap.data.error, 'INVALID_SPOT');
  assert.match(negMap.data.msg, /不可為負數/);

  // 3) Empty mapId & teleportId -> 400 INVALID_SPOT with clear msg
  const emptyDest = await postRaw('char-spots/batch', { op: 'assign-spot', targets: ['s3:7701'], spot: { mapId: null, teleportId: 0 } });
  assert.equal(emptyDest.status, 400);
  assert.equal(emptyDest.data.error, 'INVALID_SPOT');
  assert.match(emptyDest.data.msg, /地圖 ID/);

  // 4) Virtual teleport (x:0, y:0) -> 200 ok, normalized to full-map (x:null, y:null)
  const virtTp = await postRaw('char-spots/batch', {
    op: 'assign-spot', targets: ['s3:7701'],
    spot: { spotName: '大洞穴·北區（拉門進入）', mapId: 400, x: 0, y: 0, teleportId: 93400 }
  });
  assert.equal(virtTp.status, 200);
  assert.equal(virtTp.data.ok, true);
  assert.equal(virtTp.data.charSpots.spots['s3:7701'].primary.x, null);
  assert.equal(virtTp.data.charSpots.spots['s3:7701'].primary.y, null);

  // 5) Talking Island mapId: 0 -> 200 ok
  const mapZero = await postRaw('char-spots/batch', {
    op: 'assign-spot', targets: ['s3:7701'],
    spot: { spotName: '說話之島', mapId: 0, x: null, y: null }
  });
  assert.equal(mapZero.status, 200);
  assert.equal(mapZero.data.charSpots.spots['s3:7701'].primary.mapId, 0);

  // 6) Pasted "32751,32786" in x with empty y + "圖28" in mapId -> 200 ok, parsed cleanly
  const pasted = await postRaw('char-spots/batch', {
    op: 'assign-spot', targets: ['s3:7701'],
    spot: { mapId: '圖28', x: '32751,32786', y: '' }
  });
  assert.equal(pasted.status, 200);
  assert.equal(pasted.data.charSpots.spots['s3:7701'].primary.mapId, 28);
  assert.equal(pasted.data.charSpots.spots['s3:7701'].primary.x, 32751);
  assert.equal(pasted.data.charSpots.spots['s3:7701'].primary.y, 32786);

  // 7) /char-spots/set with partial primary X/Y -> 400 INVALID_SPOT_PROFILE with clear msg
  const badSet = await postRaw('char-spots/set', {
    charKey: 's3:7701', charName: '測試驗證角', server: 's3',
    primary: { mapId: 28, x: 32751, y: null }
  });
  assert.equal(badSet.status, 400);
  assert.equal(badSet.data.error, 'INVALID_SPOT_PROFILE');
  assert.match(badSet.data.msg, /主練功點無效.*同時填寫/);
});

test('anchor guard mode (嚴格原地) forces game native AUTO range to 0 on dispatch, live update-fields/set, and continuous guard tick', async (t) => {
  const dir = scratch(t);
  process.env.EDISON_SYNC_DATA_DIR = dir;
  const { startServer } = require('../server');
  t.mock.timers.enable({ apis: ['Date', 'setInterval'], now: Date.now() });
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
    const data = await r.json();
    assert.equal(data.ok, true, route + ' ' + data.error);
    return data;
  };
  const tickLoop = async (ms) => {
    t.mock.timers.tick(ms);
    await new Promise(resolve => setImmediate(resolve));
    await new Promise(resolve => setImmediate(resolve));
  };

  await api('char-spots/config', { guardEnabled: true, autoStartOnBoot: true, respectHumanStagger: false });

  // 1) Assign spot with driftMode:'anchor' + dispatchAfter:true, even with a custom nativeAutoConfig that had roamRange:20 & noMobTpOn:true
  const charA = {
    tabId: 'tab-anc-1', server: 's3', charId: 8801, charName: '原地甲',
    inWorld: true, controlCapable: true, mapId: 28, x: 32720, y: 32720, hp: 1000, maxHp: 1000, hpPct: 100,
    gameAutoOn: false, nativeAuto: { roamOn: true, roamRange: 20, chase: 0, noMobTpOn: true, follow: true }
  };
  await api('report', charA);
  await api('char-spots/batch', {
    op: 'assign-spot',
    targets: ['s3:8801'],
    slot: 'primary',
    driftMode: 'anchor',
    driftRadius: 10,
    dispatchAfter: true,
    spot: {
      spotName: '四通路定點', mapId: 28, x: 32751, y: 32786, autoMode: 'game', patrolRadius: 16,
      nativeAutoConfig: { sections: ['hunt', 'escape', 'supply'], roamOn: false, roamRange: 20, noMobTpOn: true, hpPct: 80 }
    }
  });
  const rep1 = await api('report', charA);
  const ghCmd = rep1.commands.find(c => c.action === 'group-hunt');
  assert.ok(ghCmd, 'dispatchAfter must send group-hunt');
  assert.equal(ghCmd.payload.patrolRadius, 0);
  assert.equal(ghCmd.payload.inPlaceAuto, true);
  assert.equal(ghCmd.payload.nativeAutoPatch.roamOn, true);
  assert.equal(ghCmd.payload.nativeAutoPatch.roamRange, 0);
  assert.equal(ghCmd.payload.nativeAutoPatch.chase, 1);
  assert.equal(ghCmd.payload.nativeAutoPatch.noMobTpOn, false);
  assert.equal(ghCmd.payload.nativeAutoPatch.follow, false);
  assert.equal(ghCmd.payload.nativeAutoPatch.hpPct, 80, 'other native AUTO settings must be preserved');

  // 2) Live character already hunting at spot in free-map -> user clicks "僅套用守點" (update-fields driftMode:'anchor')
  const charB = {
    tabId: 'tab-anc-2', server: 's3', charId: 8802, charName: '原地乙',
    inWorld: true, controlCapable: true, mapId: 28, x: 32751, y: 32786, hp: 1000, maxHp: 1000, hpPct: 100,
    gameAutoOn: true, nativeAuto: { roamOn: true, roamRange: 14, chase: 0, noMobTpOn: false, follow: false }
  };
  await api('report', charB);
  await api('char-spots/batch', {
    op: 'assign-spot', targets: ['s3:8802'], slot: 'primary', driftMode: 'free-map', dispatchAfter: false,
    spot: { spotName: '四通路自由', mapId: 28, x: 32751, y: 32786, autoMode: 'game', patrolRadius: 16 }
  });
  await api('report', charB); // drain any unrelated commands
  const updRes = await api('char-spots/batch', {
    op: 'update-fields', targets: ['s3:8802'], slot: 'both',
    fields: { driftMode: 'anchor', driftRadius: 10 }
  });
  assert.equal(updRes.anchorAutoSynced, 1, 'update-fields to anchor must immediately sync native AUTO range=0');
  assert.equal(updRes.charSpots.spots['s3:8802'].primary.patrolRadius, 0, 'server must clamp patrolRadius to 0 for anchor');
  const rep2 = await api('report', charB);
  const naCmd = rep2.commands.find(c => c.action === 'native-auto-settings');
  assert.ok(naCmd, 'online character must receive native-auto-settings immediately');
  assert.equal(naCmd.payload.roamOn, true);
  assert.equal(naCmd.payload.roamRange, 0);
  assert.equal(naCmd.payload.chase, 1);
  assert.equal(naCmd.payload.noMobTpOn, false);
  assert.equal(naCmd.payload.follow, false);

  // 3) Already anchor-ready character does NOT receive redundant commands on update-fields
  const charBReady = { ...charB, nativeAuto: { roamOn: true, roamRange: 0, chase: 1, noMobTpOn: false, follow: false } };
  await api('report', charBReady);
  const updReady = await api('char-spots/batch', {
    op: 'update-fields', targets: ['s3:8802'], slot: 'both',
    fields: { driftMode: 'anchor', driftRadius: 8 }
  });
  assert.equal(updReady.anchorAutoSynced || 0, 0, 'already range-0 character must not get redundant native-auto-settings');

  // 4) Continuous guard tick enforces range=0 if nativeAuto drifts back to non-zero while hunting in anchor mode
  await tickLoop(16000);
  await api('report', { ...charB, nativeAuto: { roamOn: true, roamRange: 18, chase: 0, noMobTpOn: false, follow: false } });
  await tickLoop(3000);
  const rep3 = await api('report', { ...charB, nativeAuto: { roamOn: true, roamRange: 18, chase: 0, noMobTpOn: false, follow: false } });
  const guardNa = rep3.commands.find(c => c.action === 'native-auto-settings');
  assert.ok(guardNa, 'guard tick must auto-correct drifted roamRange back to 0 in anchor mode');
  assert.equal(guardNa.payload.roamOn, true);
  assert.equal(guardNa.payload.roamRange, 0);
  assert.equal(guardNa.payload.chase, 1);
});

test('autoSpreadRadius=0 (散0格) enables tightPack convergence with exact coords, packSlots, and >=9-char overflow protection', async (t) => {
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
    const data = await r.json();
    assert.equal(data.ok, true, route + ' ' + data.error);
    return data;
  };

  await api('char-spots/config', { guardEnabled: true, autoStartOnBoot: false, respectHumanStagger: false });

  // Register 3 online characters
  const chars = [1, 2, 3].map(i => ({
    tabId: 'tab-tp-' + i, server: 's3', charId: 9100 + i, charName: '緊密' + i,
    inWorld: true, controlCapable: true, mapId: 28, x: 32720, y: 32720, hp: 1000, maxHp: 1000, hpPct: 100
  }));
  for (const c of chars) await api('report', c);

  // 1) Assign with autoSpreadRadius: 0 (even when spot.tightPack is false!) -> tightPack becomes true, exact (32751, 32786), packSlots 0..2
  const res3 = await api('char-spots/batch', {
    op: 'assign-spot',
    targets: chars.map(c => 's3:' + c.charId),
    slot: 'primary',
    autoSpreadRadius: 0,
    dispatchAfter: true,
    spot: { spotName: '四通路核心', mapId: 28, x: 32751, y: 32786, autoMode: 'game', tightPack: false, arriveRadius: 2 }
  });
  for (const c of chars) {
    const p = res3.charSpots.spots['s3:' + c.charId].primary;
    assert.equal(p.x, 32751);
    assert.equal(p.y, 32786);
    assert.equal(p.tightPack, true, 'autoSpreadRadius=0 must enable tightPack automatically');
    assert.equal(p.arriveRadius, 2);
  }
  const slots = [];
  for (const c of chars) {
    const rep = await api('report', c);
    const gh = rep.commands.find(cmd => cmd.action === 'group-hunt');
    assert.ok(gh, 'char must receive group-hunt');
    assert.equal(gh.payload.tightPack, true);
    assert.equal(gh.payload.x, 32751);
    assert.equal(gh.payload.y, 32786);
    assert.equal(gh.payload.packTotal, 3);
    slots.push(gh.payload.packSlot);
  }
  assert.deepEqual(slots.sort((a, b) => a - b), [0, 1, 2], 'multi-char tightPack dispatch must assign unique packSlots');

  // 2) adjust-coords with autoSpreadRadius: 2 disables tightPack and spreads; autoSpreadRadius: 0 re-enables tightPack with exact coords
  const adjSpread = await api('char-spots/batch', {
    op: 'adjust-coords', mode: 'set', slot: 'primary', targets: chars.map(c => 's3:' + c.charId),
    mapId: 28, x: 32760, y: 32790, autoSpreadRadius: 2, dispatchAfter: false
  });
  for (const c of chars) {
    assert.equal(adjSpread.charSpots.spots['s3:' + c.charId].primary.tightPack, false);
  }
  const adjTight = await api('char-spots/batch', {
    op: 'adjust-coords', mode: 'set', slot: 'primary', targets: chars.map(c => 's3:' + c.charId),
    mapId: 28, x: 32760, y: 32790, autoSpreadRadius: 0, dispatchAfter: false
  });
  for (const c of chars) {
    const p = adjTight.charSpots.spots['s3:' + c.charId].primary;
    assert.equal(p.x, 32760);
    assert.equal(p.y, 32790);
    assert.equal(p.tightPack, true);
  }

  // 3) 9+ characters with autoSpreadRadius: 0 keep tightPack:true and expand arriveRadius to 3 for narrow-corridor overflow safety
  const extra = [];
  for (let i = 4; i <= 10; i++) {
    const c = {
      tabId: 'tab-tp-' + i, server: 's3', charId: 9100 + i, charName: '緊密' + i,
      inWorld: true, controlCapable: true, mapId: 28, x: 32720, y: 32720, hp: 1000, maxHp: 1000, hpPct: 100
    };
    extra.push(c);
    await api('report', c);
  }
  const all10 = [...chars, ...extra];
  const res10 = await api('char-spots/batch', {
    op: 'assign-spot', targets: all10.map(c => 's3:' + c.charId), slot: 'primary',
    autoSpreadRadius: 0, dispatchAfter: false,
    spot: { spotName: '四通路10角', mapId: 28, x: 32751, y: 32786, autoMode: 'game', arriveRadius: 2 }
  });
  for (const c of all10) {
    const p = res10.charSpots.spots['s3:' + c.charId].primary;
    assert.equal(p.x, 32751);
    assert.equal(p.y, 32786);
    assert.equal(p.tightPack, true);
    assert.equal(p.arriveRadius, 3, '9+ chars tight-packed onto 1 tile must get arriveRadius=3 overflow protection');
  }
});





