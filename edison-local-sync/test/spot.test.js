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
