'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createMonitorLog } = require('../monitor-log');

test('one LOG entry per actor and terminal route, including snapshots after restart', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'edison-route-log-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  let log = createMonitorLog(dir);
  const query = () => log.query(new URLSearchParams('category=control')).events;
  const actor = { charKey:'local', online:true, mapId:42, x:5, y:4, groupHuntCmdId:'mc_1_1000',
    groupHuntOutcome:'cancelled', groupHuntCode:'panel-stop', groupHuntReason:'AUTO 按鈕取消群體掛機前往',
    groupHuntStatus:'尋路統計 · 首段 14 · 占用 1' };
  for (const patch of [{ online:false }, { stale:true }, { groupHuntStage:'walk' },
    { groupHuntCmdId:'' }, { groupHuntOutcome:'moving' }, { charKey:'s:acct:hidden' }]) {
    log.recordRoute({ ...actor, ...patch });
  }
  assert.equal(query().length, 0);
  for (let i=0;i<50;i++) log.recordRoute(actor);
  assert.equal(query().length,1);
  const cancel = query()[0];
  assert.equal(cancel.level,'info');
  assert.equal(cancel.code,'route-cancelled');
  assert.equal(cancel.details.clientCode,'panel-stop');
  assert.equal(cancel.details.reason,actor.groupHuntReason);
  assert.match(cancel.message,/占用 1/);
  const peer = { ...actor, charKey:'peer/other', groupHuntOutcome:'arrived', groupHuntCode:'arrived' };
  log.recordRoute(peer);
  assert.equal(query()[0].code,'route-arrived');
  assert.equal(query()[0].details.reason,undefined);
  log.flush();
  log = createMonitorLog(dir);
  log.recordRoute(peer);
  log.recordRoute(actor);
  assert.equal(query().length,2);
  log.recordRoute({ ...actor, groupHuntCmdId:'mc_2_2000', groupHuntOutcome:'failed',
    groupHuntReason:'blocked token=private', groupHuntCode:'walk-stuck', groupHuntStatus:'' });
  assert.equal(query().length,3);
  assert.equal(query()[0].level,'warn');
  assert.doesNotMatch(JSON.stringify(query()),/private|acct:hidden/);
  log.flush();
});
