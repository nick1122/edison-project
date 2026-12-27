'use strict';

// Run the real AUTO loop and its stateful waits with an isolated game clock.
// No userscript bootstrap, browser API, network or saved settings are used.
const test = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const vm = require('node:vm');
const source = readFileSync(join(__dirname, 'Edison修改器-latest.user.js'), 'utf8');
function section(from, to) {
  const start = source.indexOf(from);
  const end = source.indexOf(to, start);
  assert.ok(start >= 0 && end > start, from);
  return source.slice(start, end);
}
const build = new vm.Script([
  section('const __edHumanRt=', 'function edHumanThreshold('),
  section('function edHumanPostKillJitterMs(', '__r0.__L1_humanCtl='),
  section('function autoPkReadVitals(', 'function autoPkVitalRuleLabel('),
  section('function autoLowHpReadVitals(', '\n'),
  section('let autoInTick=false;function autoTick()', 'const TRIP_TICK_MS='),
  '({tick:autoTick, rt:__edHumanRt, wait:edHumanCheckAutoBreak, info:()=>edHumanActionInfo(autoState,Date.now())})'
].join('\n'));

const mob = id => ({id, x:11, y:10, hp:100});
function setup() {
  const G = { inWorld:true, me:{x:10, y:10}, mapId:7, st:{name:'test', hp:100, maxHp:100} };
  const cfg = { squadRole:'off', squadHumanProfile:'natural', squadHumanCmdOn:true };
  const s = { mapId:7, home:{x:10,y:10}, target:null, threats:new Map(),
    chaseWatch:new Map(), badShotSpots:new Set() };
  const calls = { targets:0, attacks:[], patrols:0 };
  const env = {
    now:1_000_000, clock:100, candidate:null, Date:{now:()=>env.now}, performance:{now:()=>env.clock},
    clamp:(v,lo,hi)=>Math.min(hi,Math.max(lo,v)),
    __r0:{ G, L1_MOD:cfg, isMob:()=>true, atkStart(t){ calls.attacks.push(t.id); G.atk=t; } },
    myAutoOn:true, autoState:s, autoSpellDue:null, autoSpellNext:0, autoPendingWake:null,
    pk:{}, squad:{}, bgDispatch:{}, autoSummonState:{}, autoLowHpPending:null,
    autoPvpEscapePending:null, AUTO_THREAT_MEMORY_MS:11000, AUTO_NO_PROGRESS_MS:5000,
    autoEffectivePatrolStyle:()=>cfg.autoPatrolStyle||'free',
    moves:[], autoMoveAdjacent(t){ env.moves.push(t.id); return true; },
    autoPickTarget(){ calls.targets++; return env.candidate; },
    autoDist:(p,q)=>Math.max(Math.abs(p.x-q.x),Math.abs(p.y-q.y)),
    autoPatrol(){ calls.patrols++; }, autoStopAttack(){ s.attacking=G.atk=null; },
    mobLabel:()=>'', autoRange:()=>1, autoActiveSpellRange:()=>0, autoHasLOS:()=>true,
    autoRangedInRange:()=>true, autoCountAttackSeconds:()=>true
  };
  for(const name of [
    'autoCleanupIndividualRecords','autoStatus','autoSyncReconnectPause','squadIsFollowAutoActive',
    'autoIsBlacklisted','autoIsIgnoredIndividual','autoCheckLowHpEscape','autoCheckPvpEscape',
    'autoCheckCrowdTeleport','autoCheckBlacklistTeleport','pkBlacklistTryLock','pkClearTryStart',
    'autoCheckAutoPk','autoCheckBossPk','autoCheckBlacklistSpell','autoCheckIdleTeleport',
    'autoCheckStuckTeleport','autoEvadeThreat','squadAutoTickHook','autoEvadePortalZone',
    'autoCheckStuck','autoEnforceHomeLeash','autoClearOwnRoute','autoSpellClearTimer',
    'autoRefreshMissStreak','autoSummonEquipBusy','autoSpellAnyEnabled','autoCheckNoMobTeleport'
  ]) env[name]=()=>false;
  const api=build.runInNewContext(env);
  api.rt.nextBreakAt=env.now;
  return {G,cfg,s,env,calls,...api};
}

function combat() {
  const fx=setup();
  fx.cfg.squadHumanCombatOn=true;
  fx.rt.nextBreakAt=fx.env.now+60000;
  fx.advance=ms=>{ fx.env.now+=ms; fx.env.clock+=ms; fx.tick(); };
  return fx;
}

test('AUTO lets a cast finish before patrol or pursuit, releasing immediately on early completion',()=>{
  for(const kind of ['patrol','move']){
    const {tick,info,advance,G,env,calls,s}=combat();
    if(kind==='move'){
      env.candidate={...mob(1),x:20};
      env.autoRangedInRange=()=>false;
    }
    G.castActUntil=env.clock+170;
    tick();
    assert.equal(info().actionKind,kind);
    assert.equal(info().actionReason,'cast');
    assert.equal(info().actionRemainingMs,170);
    advance(30);
    assert.equal(info().actionRemainingMs,140);
    assert.equal(calls.patrols+env.moves.length,0);
    G.castActUntil=0;
    advance(5);
    assert.equal(calls.patrols+env.moves.length,1);
    assert.equal(s.humanWait,null);
    assert.equal(info().actionWaits,1);
    assert.equal(info().actionInterrupts,0);
  }
});

test('finishing a previous attack delays retargeting once and never stacks with the kill wait',()=>{
  const {G,s,tick,info,env,advance,calls,rt}=combat();
  s.target={...mob(1),dead:true};
  env.candidate=mob(2);
  Object.assign(G.me,{act:'attack',actT:80,actMs:110});
  tick();
  assert.equal(info().actionReason,'attack');
  assert.equal(info().actionRemainingMs,90);
  advance(89);
  assert.deepEqual(calls.attacks,[]);
  advance(1);
  assert.deepEqual(calls.attacks,[2]);
  assert.equal(rt.postKillReactCount,0);
  assert.equal(info().actionLimited,0);
});

test('an observed walking-to-stationary transition settles just once before firing',()=>{
  const {tick,advance,G,env,info,calls}=combat();
  G.me.walking=true;
  G.me.stepMs=240;
  env.candidate=mob(2);
  tick();
  assert.equal(info().actionWaits,0);
  G.me.walking=false;
  G.me.x++;
  advance(60);
  assert.equal(info().actionReason,'settle');
  assert.equal(info().actionRemainingMs,60);
  advance(59);
  assert.deepEqual(calls.attacks,[]);
  advance(1);
  assert.deepEqual(calls.attacks,[2]);
  assert.equal(info().actionWaits,1);
});

test('a stale or perpetually extended animation has only one bounded wait',()=>{
  for(const profile of ['natural','relaxed','stealth']){
    const {tick,G,env,info,cfg,calls,advance}=combat();
    cfg.squadHumanProfile=profile;
    G.castUntil=env.clock+2000;
    tick();
    const cap=info().actionRemainingMs;
    assert.ok(cap>0&&cap<=260);
    for(let i=0;i<20;i++){
      G.castUntil=env.clock+2000;
      advance(20);
      if((i+1)*20>=cap)assert.ok(calls.patrols>0);
    }
    assert.equal(info().actionWaits,1);
    assert.equal(info().actionLimited,1);
    assert.equal(info().actionRemainingMs,0);
  }
});

test('both switches are required and fast/off skip combat pacing even with a cast in progress',()=>{
  for(const patch of [{squadHumanCmdOn:false},{squadHumanCombatOn:false},{squadHumanCombatOn:undefined},
    {squadHumanProfile:'fast'},{squadHumanProfile:'off'}]){
    const {tick,cfg,G,env,calls,info}=combat();
    Object.assign(cfg,patch);
    G.castUntil=env.clock+180;
    env.candidate=mob(1);
    tick();
    assert.deepEqual(calls.attacks,[1]);
    assert.equal(info().actionWaits,0);
  }
});

test('damage, threats, changed targets and urgent decisions invalidate a pending action on the same tick',()=>{
  for(const interrupt of [
    ({G})=>G.st.hp=97, ({G})=>G.me.act='hurt',
    ({s,env})=>s.threats.set('threat',{at:env.now}), ({s})=>s.targetChoice='🎯 組隊集火',
    ({s})=>s.targetChoice='確認攻擊者，優先反擊', ({env})=>env.candidate=mob(2),
    ({env})=>env.candidate.y++, ({G})=>G.me.x++, ({G})=>G.me={...G.me},
    ({cfg})=>cfg.squadHumanCombatOn=false, ({cfg})=>cfg.squadHumanCmdOn=false,
    ({cfg})=>cfg.squadHumanProfile='fast', ({cfg})=>cfg.squadHumanProfile='off',
    ({env})=>env.groupHunt={active:true}, ({env})=>env.followChar={active:true}
  ]){
    const fx=combat();
    fx.env.candidate=mob(1);
    fx.G.castUntil=fx.env.clock+170;
    fx.tick();
    assert.equal(fx.info().actionKind,'attack');
    interrupt(fx);
    fx.advance(1);
    assert.deepEqual(fx.calls.attacks,[fx.env.candidate.id],String(interrupt));
    assert.equal(fx.info().actionInterrupts,1,String(interrupt));
    assert.equal(fx.s.humanWait,null);
  }
});

test('priority actions and native AUTO take precedence even during a combat wait',()=>{
  for(const interrupt of [
    ({env})=>env.autoCheckLowHpEscape=()=>true, ({G})=>G.autoOn=true,
    ({env})=>env.autoCheckPvpEscape=()=>true, ({env})=>env.autoCheckNoMobTeleport=()=>true
  ]){
    const fx=combat();
    fx.G.castUntil=fx.env.clock+170;
    fx.tick();
    assert.equal(fx.info().actionKind,'patrol');
    interrupt(fx);
    fx.advance(1);
    assert.equal(fx.info().actionInterrupts,1,String(interrupt));
    assert.equal(fx.calls.patrols,0);
    assert.deepEqual(fx.calls.attacks,[]);
  }
});

test('manual input during a pending transition keeps the new route or attack intact',()=>{
  for(const override of [
    ({G})=>G.path=[1], ({G})=>G.goal={x:20,y:30}, ({G})=>G.atk=mob(3),
    ({env})=>env.__r0.__L1_mapNavCtl={active:()=>true}
  ]){
    const fx=combat();
    fx.G.castUntil=fx.env.clock+170;
    fx.tick();
    assert.equal(fx.info().actionKind,'patrol');
    override(fx);
    const {path,goal,atk}=fx.G;
    fx.env.candidate=mob(1);
    fx.env.autoClearOwnRoute=()=>assert.fail('manual route overwritten');
    fx.env.cancelNativeMapNav=()=>assert.fail('native navigation cancelled');
    fx.advance(1);
    assert.equal(fx.G.path,path);
    assert.equal(fx.G.goal,goal);
    assert.equal(fx.G.atk,atk);
    assert.equal(fx.calls.patrols,0);
    assert.deepEqual(fx.calls.attacks,[]);
    assert.equal(fx.info().actionInterrupts,1);
  }
});

test('the same target leaving range allows the current swing to finish before pursuing',()=>{
  const {tick,advance,env,G,info}=combat();
  env.candidate=mob(1);
  tick();
  Object.assign(G.me,{act:'attack',actT:90,actMs:150});
  env.candidate.x=15;
  env.autoRangedInRange=()=>false;
  advance(10);
  assert.equal(info().actionKind,'move');
  assert.equal(info().actionReason,'attack');
  assert.deepEqual(env.moves,[]);
  advance(130);
  assert.deepEqual(env.moves,[1]);
});

test('a ready self skill is serviced first, and a new enemy preempts a patrol wait',()=>{
  const {tick,advance,env,G,calls,info}=combat();
  let skills=0;
  env.autoSpellAnyEnabled=()=>true;
  env.autoSpellActiveList=()=>[];
  env.__r0.__L1_autoSpellCtl={hasSelfReady:()=>true};
  env.autoSpellTick=()=>{skills++;G.castUntil=env.clock+190;};
  tick();
  assert.equal(skills,1);
  assert.equal(info().actionKind,'patrol');
  env.candidate=mob(1);
  advance(1);
  assert.equal(skills,2);
  assert.deepEqual(calls.attacks,[1]);
  assert.equal(info().actionInterrupts,1);
});

test('an available target preempts an idle break in the same AUTO tick',()=>{
  const {tick,env,calls,rt,s}=setup();
  tick();
  assert.ok(rt.breakUntil>env.now && s.humanWait);
  env.now+=50;
  env.candidate=mob(1);
  tick();
  assert.deepEqual(calls,{targets:2, attacks:[1], patrols:0});
  assert.equal(rt.breakUntil,0);
  assert.equal(rt.postKillReactCount,0);
  assert.equal(s.humanWait,null);
});

test('damage above the low HP threshold wakes the actor, even after healing',()=>{
  const {tick,G,s,calls,rt}=setup();
  G.st.hp=91;
  tick();
  G.st.hp=100;
  tick();
  assert.ok(s.humanWait);
  G.st.hp=96;
  tick();
  assert.equal(calls.patrols,1);
  assert.equal(rt.breakUntil,0);
  tick();
  assert.equal(rt.microBreaks,1);
});

test('movement, skills, tasks and setting changes invalidate an active break',()=>{
  for(const interrupt of [
    ({G})=>G.me.walking=true, ({G})=>G.me.x++, ({G})=>G.path=[3],
    ({G})=>G.atk=mob(2), ({G})=>G.castActUntil=150, ({G})=>G.me={...G.me},
    ({env})=>env.groupHunt={active:true}, ({env})=>env.followChar={active:true},
    ({env})=>env.tripRun={stage:'return'}, ({env})=>env.aiExec={active:true},
    ({env})=>env.pk.enabled=true, ({cfg})=>cfg.squadHumanProfile='fast',
    ({cfg})=>cfg.squadHumanCmdOn=false, ({cfg})=>cfg.humanAutoBreakOn=false,
    ({env,s})=>s.threats.set('2',{at:env.now})
  ]){
    const fx=setup();
    fx.tick();
    assert.ok(fx.s.humanWait);
    interrupt(fx);
    fx.tick();
    assert.equal(fx.s.humanWait,null,String(interrupt));
    assert.equal(fx.rt.breakUntil,0,String(interrupt));
  }
});

test('a priority action that exits before target selection clears the wait',()=>{
  const {env,tick,s,calls,rt}=setup();
  tick();
  env.autoCheckLowHpEscape=()=>true;
  tick();
  assert.equal(calls.targets,1);
  assert.equal(s.humanWait,null);
  assert.equal(rt.breakUntil,0);
});

test('old threat records expire and an idle wait cannot follow a map change',()=>{
  const {G,s,tick,env,rt,wait}=setup();
  s.threats.set('stale',{at:env.now-env.AUTO_THREAT_MEMORY_MS-1});
  tick();
  assert.ok(s.humanWait);
  G.mapId++;
  assert.equal(wait(G,s,null,null,env.now),false);
  assert.equal(rt.breakUntil,0);
  assert.equal(s.humanWait,null);
});

test('a priority selection never starts a post-kill wait in the first place',()=>{
  for(const choice of ['確認攻擊者，優先反擊','近身疑似追擊，防衛反擊','🎯 組隊集火']){
    const {s,tick,env,calls,rt}=setup();
    s.target={...mob(1),act:'death'};
    s.targetChoice=choice;
    env.candidate=mob(2);
    tick();
    assert.deepEqual(calls.attacks,[2]);
    assert.equal(rt.postKillReactCount,0);
  }
});

test('only a confirmed death followed by a new target starts a single short wait',()=>{
  const {env,tick,s,calls,rt}=setup();
  env.candidate=mob(1);
  tick();
  env.candidate=mob(2);
  tick();
  assert.deepEqual(calls.attacks,[1,2]);
  s.target.hp=0;
  env.candidate=mob(3);
  tick();
  assert.equal(rt.postKillReactCount,1);
  const deadline=s.humanWait.until;
  env.now=deadline-1;
  tick();
  assert.deepEqual(calls.attacks,[1,2]);
  env.now=deadline;
  tick();
  assert.deepEqual(calls.attacks,[1,2,3]);
  assert.equal(rt.postKillReactCount,1);
  assert.equal(s.humanWait,null);
});

test('threats, focus fire, damage, new targets and disabling delays override post-kill waits',()=>{
  for(const interrupt of [
    ({s})=>s.targetChoice='確認攻擊者，優先反擊', ({s})=>s.targetChoice='近身疑似追擊，防衛反擊',
    ({s})=>s.targetChoice='🎯 組隊集火', ({G})=>G.st.hp=99, ({env})=>env.candidate=mob(3),
    ({cfg})=>cfg.humanPostKillJitterOn=false, ({cfg})=>cfg.squadHumanCmdOn=false
  ]){
    const fx=setup();
    fx.s.target={...mob(1),dead:true};
    fx.env.candidate=mob(2);
    fx.tick();
    assert.ok(fx.s.humanWait);
    interrupt(fx);
    fx.tick();
    assert.deepEqual(fx.calls.attacks,[fx.env.candidate.id],String(interrupt));
    assert.equal(fx.s.humanWait,null);
  }
});
