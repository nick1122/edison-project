'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createMonitorLog } = require('../monitor-log');

test('LAS sampling bounds progress messages and preserves a non-spot terminal across restarts', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'edison-las-log-'));
  t.after(() => fs.rmSync(dir, {recursive:true,force:true}));
  let log = createMonitorLog(dir);
  const events = () => log.query(new URLSearchParams('category=control')).events;
  const actor = {charKey:'remote:host:test', online:true, inWorld:true, mapId:450, x:32749,y:32848,
    groupHuntStage:'las-walk',groupHuntOutcome:'moving',groupHuntCmdId:'mc_las',updatedAt:12000};
  for (let n=0;n<100;n++) log.recordRoute(actor);
  for (const status of ['等待載圖','接近中','等待載圖','重算#1','重算#2','重算#4','重算#1']) {
    log.recordRoute({...actor,groupHuntStatus:status});
  }
  log.recordRoute({...actor,mapId:451,stale:true});
  log.recordRoute({...actor,mapId:451,reconnecting:true});
  log.recordRoute({...actor,mapId:451,updatedAt:11000});
  assert.equal(events().length,4);
  log.recordRoute({...actor,mapId:451,updatedAt:15000,groupHuntStage:'las-settle'});
  assert.match(events()[0].message,/450 → 451/);
  log.flush();
  log = createMonitorLog(dir);
  const terminal = {...actor,mapId:451,groupHuntStage:'',groupHuntOutcome:'arrived',
    groupHuntCode:'arrived',groupHuntStatus:'跨圖 1 段 · 進門 1 · 遇阻 2'};
  log.recordRoute(terminal);
  log.recordRoute(terminal);
  log.recordRoute(actor);
  assert.equal(events().length,6);
  assert.equal(events()[0].code,'route-arrived');
  assert.match(events()[0].message,/進門 1/);
  log.flush();
});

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
