'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { once } = require('node:events');
const runtime = require('../spot-runtime');

function createTempServer(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'edison-mutex-'));
  const previous = process.env.EDISON_SYNC_DATA_DIR;
  process.env.EDISON_SYNC_DATA_DIR = dir;
  let instance;
  t.after(async () => {
    if (instance?.server?.listening) await new Promise(resolve => instance.shutdown(resolve));
    if (previous == null) delete process.env.EDISON_SYNC_DATA_DIR;
    else process.env.EDISON_SYNC_DATA_DIR = previous;
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const { startServer } = require('../server');
  instance = startServer({ dataDir: dir, port: 0, quiet: true, disableExternalIpProbe: true });
  return { instance, dir };
}

test('spotRuntime.busy yields to manual takeover and conflicting modes while preserving armed path-hunt', () => {
  const base = {
    tripStage: '',
    deathReturnStage: '',
    followCharStage: '',
    groupFindStage: '',
    aiExecStage: '',
    autoPartyStage: '',
    pathHuntStage: '',
    manualTakeover: false,
    marketRunActive: false,
    newbieAutoActive: false
  };
  assert.equal(runtime.busy(base), false);
  assert.equal(runtime.busy({ ...base, manualTakeover: true }), true);
  assert.equal(runtime.busy({ ...base, marketRunActive: true }), true);
  assert.equal(runtime.busy({ ...base, newbieAutoActive: true }), true);
  assert.equal(runtime.busy({ ...base, autoPartyStage: 'walk' }), true);
  assert.equal(runtime.busy({ ...base, autoPartyStage: 'idle' }), false);
  assert.equal(runtime.busy({ ...base, pathHuntStage: 'running' }), true);
  assert.equal(runtime.busy({ ...base, pathHuntStage: 'walk' }), true);
  assert.equal(runtime.busy({ ...base, pathHuntStage: 'armed' }), false);
  assert.equal(runtime.busy({ ...base, pathHuntStage: 'idle' }), false);
});

test('server persists manualTakeover/mode telemetry, accepts manual-takeover control, and cancels stale follow-char on move-all or follow-char-stop', async t => {
  const { instance } = createTempServer(t);
  await once(instance.server, 'listening');
  const api = async (route, body) => {
    const res = await fetch('http://127.0.0.1:' + instance.server.address().port + '/api/monitor/' + route, {
      method: body === undefined ? 'GET' : 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Edison-Token': instance.keys.token },
      body: body === undefined ? undefined : JSON.stringify(body)
    });
    return res.json();
  };

  // Report characters including one in manualTakeover + marketRunActive/newbieAutoActive flags.
  assert.equal((await api('report', {
    server: 's2', charId: 1, tabId: 'tab1', charName: '隊長一',
    controlCapable: true, inWorld: true, mapId: 8, x: 100, y: 100, hp: 100, maxHp: 100
  })).ok, true);
  assert.equal((await api('report', {
    server: 's2', charId: 2, tabId: 'tab2', charName: '接管二',
    controlCapable: true, inWorld: true, mapId: 8, x: 105, y: 100, hp: 100, maxHp: 100,
    manualTakeover: true, manualTakeoverReason: '手動介入(WASD)', manualTakeoverAt: 1700000000000,
    marketRunActive: true, newbieAutoActive: false
  })).ok, true);
  assert.equal((await api('report', {
    server: 's2', charId: 3, tabId: 'tab3', charName: '跟隨三',
    controlCapable: true, inWorld: true, mapId: 8, x: 110, y: 100, hp: 100, maxHp: 100,
    newbieAutoActive: true
  })).ok, true);

  const snap = await api('snapshot');
  const c2 = snap.characters.find(c => c.tabId === 'tab2');
  const c3 = snap.characters.find(c => c.tabId === 'tab3');
  assert.equal(c2.manualTakeover, true);
  assert.equal(c2.manualTakeoverReason, '手動介入(WASD)');
  assert.equal(c2.manualTakeoverAt, 1700000000000);
  assert.equal(c2.marketRunActive, true);
  assert.equal(c2.newbieAutoActive, false);
  assert.equal(c3.manualTakeover, false);
  assert.equal(c3.newbieAutoActive, true);

  // Assign a spot to tab2 while manualTakeover is active -> charSpot view must explicitly show manual takeover yield.
  const setSpot = await api('char-spots/set', {
    charKey: 's2:2',
    charName: '接管二',
    enabled: true,
    primary: { mapId: 8, spotName: '測試點', x: 180, y: 180, autoMode: 'game' }
  });
  assert.equal(setSpot.ok, true);
  const snapSpot = await api('snapshot');
  const c2Spot = snapSpot.characters.find(c => c.tabId === 'tab2')?.charSpot;
  assert.ok(c2Spot && c2Spot.assigned, 'expected assigned charSpot');
  assert.equal(c2Spot.stage, 'waiting-task');
  assert.match(c2Spot.stageLabel, /🖐 玩家手動接管中（已禮讓.*手動介入\(WASD\)/);

  // Remote manual-takeover control action must be accepted and queued.
  const ctrl = await api('control', {
    action: 'manual-takeover',
    targets: ['tab2'],
    payload: { active: false, resume: true }
  });
  assert.equal(ctrl.ok, true, ctrl.error);
  assert.equal(ctrl.dispatchedCount, 1);

  const drained2 = await api('report', {
    server: 's2', charId: 2, tabId: 'tab2', charName: '接管二',
    controlCapable: true, inWorld: true, mapId: 8, x: 105, y: 100, hp: 100, maxHp: 100,
    manualTakeover: false
  });
  const mtCmd = (drained2.commands || []).find(c => c.action === 'manual-takeover');
  assert.ok(mtCmd, 'expected manual-takeover command to be delivered');
  assert.equal(mtCmd.payload.active, false);
  assert.equal(mtCmd.payload.resume, true);

  // Start follow-char on tab2 & tab3, then stop tab2 via /api/monitor/control follow-char-stop
  // and move tab3 via /api/monitor/move-all -> followChar must clear both and deactivate cleanly.
  const startFollow = await api('follow-char', { targetTabId: 'tab1', targets: ['tab2', 'tab3'] });
  assert.equal(startFollow.ok, true);
  assert.equal(startFollow.followChar.active, true);

  const stopOneViaControl = await api('control', { action: 'follow-char-stop', targets: ['tab2'] });
  assert.equal(stopOneViaControl.ok, true);
  const afterControlStop = await api('snapshot');
  assert.equal(afterControlStop.followChar.active, true);
  assert.deepEqual(afterControlStop.followChar.members.map(m => m.tabId), ['tab3']);

  const moveRemaining = await api('move-all', {
    kind: 'coords', targets: ['tab3'], autoMode: 'none', mapId: 8, x: 140, y: 140, staggerMs: 0
  });
  assert.equal(moveRemaining.ok, true);
  const afterMoveAll = await api('snapshot');
  assert.equal(afterMoveAll.followChar.active, false);
  assert.deepEqual(afterMoveAll.followChar.members, []);
});

test('web console excludes manualTakeover characters from false idle/abnormal alarms and wires takeover pill + wheel', () => {
  const html = fs.readFileSync(path.join(__dirname, '..', 'monitor-web.html'), 'utf8');
  assert.match(html, /data-flt="takeover"/);
  assert.match(html, /id="mt-banner"/);
  assert.match(html, /id:\s*'takeover'/);
  assert.match(html, /if \(c\.manualTakeover\) \{\s*standby\+\+;\s*normal\+\+;\s*continue;\s*\}/);
  assert.match(html, /&& !c\.pkEnabled && !c\.manualTakeover\);/);
});
