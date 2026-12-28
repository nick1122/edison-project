'use strict';

// Exercise the actual userscript functions in a local grid. The userscript's
// page bootstrap, storage, networking and game controls never run here.
const test = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const vm = require('node:vm');
const source = readFileSync(join(__dirname, 'Edison修改器-latest.user.js'), 'utf8');
function section(first, last) {
  const start = source.indexOf(first);
  const end = source.indexOf(last, start);
  assert.ok(start >= 0 && end > start, first);
  return source.slice(start, end);
}
const build = new vm.Script([
  section('const __SA_CAP=', 'const __navFrontierEscape='),
  section('const __mmInMap=', 'const __mmGetEls='),
  section('const __mmRegionReadyAt=', 'const __mmEnsureNavRegions='),
  section('let __spotLeg=', 'const __mmWideWalk='),
  section('const groupHunt={', 'function monitorBuildHuntCatalog('),
  section('let monitorSpotEpoch=', 'function monitorEmitSquadCmdTrace('),
  '__r0.__L1_mapNavCtl = { spotWalk: __mmSpotWalk, spotPreview: __mmSpotPreview, spotStep: __mmSpotStep };',
  '({astar:__navSmartAstar, walk:__mmSpotWalk, hunt:groupHunt, tick:groupHuntTick, cmd:monitorHandleControlCmd, reason:groupHuntTerminalReason, cancel:groupHuntCancel, setLeg:leg=>{__spotLeg=leg}})'
].join('\n'));
const u = [0, 1, 1, 1, 0, -1, -1, -1];
const f = [-1, -1, 0, 1, 1, 1, 0, -1];
const key = (x, y) => (x << 16) | y;
const noop = () => {};
const autoDist = (p, q) => Math.max(Math.abs(p.x - q.x), Math.abs(p.y - q.y));
function setup(size = 48) {
  const walls = new Set();
  const masks = { mobRiskMap: new Map() };
  for (const mask of ['occupiedInt', 'pcInt', 'unsafeInt', 'portalExactInt', 'portalPadInt', 'dynBlockInt', 'dynHardInt']) {
    masks[mask] = new Set();
  }
  const In = { inWorld: true, me: { x: 5, y: 5 }, mapId: 42 };
  const d = { gameX0: 0, gameY0: 0, cw: size, ch: size, rs: 8, rnx: size / 8, rny: size / 8 };
  const reg = Array.from({ length: d.rnx * d.rny }, () => ({ ready: true }));
  const pass = (x, y) => x > 0 && y > 0 && x < size - 1 && y < size - 1 && !walls.has(key(x, y));
  const canStep = (x, y, dir, blocked) => {
    const nx = x + u[dir], ny = y + f[dir];
    return pass(nx, ny) && !blocked?.(nx, ny) && (!u[dir] || !f[dir] || (pass(x, ny) && pass(nx, y)));
  };
  const calls = [], queued = [], timers = new Map();
  const squad = { _monitorCmdTimers: new Map() };
  const ctl = {
    setGameAuto(on) { In.autoOn = on; calls.push(['game', on]); return {ok:true}; },
    stopMove() { In.path = null; In.goal = null; }
  };
  const context = {
    In, u, f, autoDist, __lv: { En: true }, __r0: { G: In, L1_MOD: {}, __L1_squadCtl: ctl },
    zn: { map:{ d, reg }, ready:true, canStep, pass },
    __navMem: { heat:new Map(), smartAstarHits:0, smoothSaved:0 },
    __autoBuildMasks: () => masks, __autoPortalGuardSet:()=>null, __navRecordSector:noop, __navHeatAt:()=>0,
    __dirOf: (dx, dy) => u.findIndex((v, i) => v === dx && f[i] === dy),
    __navMarkBlocked: (x,y) => masks.dynBlockInt.add(key(x,y)),
    __mmEnsureNavRegions: (sx,sy,tx,ty) => ({
      pending:reg.filter(r => !r.ready).length,
      targetReady:reg[(ty>>3)*d.rnx+(tx>>3)]?.ready
    }),
    __autoCommitPath(path, x, y) { In.path = [...path]; In.goal = [x, y]; },
    performance: { now: () => context.now }, now: Date.now(),
    document: { hidden:false }, pk:{ enabled:false }, squad, loginFlow:{},
    myAutoOn:false, pathHunt:{}, deathReturn:{}, autoPvpEscapePending:null, autoLowHpPending:null,
    autoReviveRt:{}, edIsCharDeadNow:()=>true, edTryReviveNow:()=>({ok:true}),
    huntWarpPending:null, huntRawTeleports:()=>[], huntFindAntCaveByMap:noop,
    huntFindOumByMap:noop, huntFindLasByMap:noop, autoIsReconnecting:()=>false,
    CAVERN400_MAP_ID:400, LAS_PRISON_MAP_ID:496, LAS_UNDERGROUND_NAMES:{},
    GROUP_HUNT_WALK_TIMEOUT_MS:180000, lasPhasePcRelease:noop, autoStatus:noop,
    cancelNativeMapNav:noop, huntRefreshButton:noop, squadClearReturnState:noop,
    monitorTelemetry:{ seenCmdIds:new Set() }, monitorSendControlAck:(...args)=>calls.push(args),
    monitorTelemetryTick:noop,
    squadArmDelay(ms, fn) {
      const task = { fn, cancel() { this.cancelled = true; } };
      queued.push(task);
      return task;
    },
    setTimeout(fn, ms) { const id = Symbol(); timers.set(id, { fn, ms }); return id; },
    clearTimeout(id) { timers.delete(id); },
    setMyAuto(on) { context.myAutoOn = on; calls.push(['edison', on]); },
    pathHuntStart() { context.pathHunt.active = true; return true; },
    pathHuntStop() { context.pathHunt.active = false; }
  };
  const api = build.runInNewContext(context);
  const cmd = (seq, action, payload, delayMs = 0) =>
    api.cmd({ action, id:'mc_' + seq + '_1000', issuedAt:1000, payload, delayMs });
  return { ...api, cmd, context, walls, masks, reg, In, calls, queued, timers, canStep, pass };
}
function trace(env, path) {
  const p = { ...env.In.me }, cells = [];
  for (const d of path) {
    assert.ok(env.canStep(p.x,p.y,d), 'a route may not cross a wall or clip corners');
    p.x += u[d]; p.y += f[d];
    cells.push(key(p.x, p.y));
  }
  return { ...p, cells };
}
const spot = { spotRun:true, mapId:42, x:20, y:5, arriveRadius:1, autoMode:'game' };

test('live movement masks use the shared monster classifier across script scopes', () => {
  const mask = new vm.Script(section('let __autoMaskCache=', ';;try{__r0.__L1_autoWalkAdjacent=') + ';__autoBuildMasks()');
  const me={x:100,y:100}, creature={x:102,y:100}, player={x:104,y:100,isPc:true};
  const context = {
    In:{ me, mapId:102, objs:new Map([[1,me],[2,creature],[3,player]]) },
    __r0:{L1_MOD:{autoAvoidPortalOn:false}}, performance:{now:()=>100},
    __navCollectDynBlocks:()=>({dynBlockInt:new Set(),dynHardInt:new Set()}), __emptyIntSet:new Set()
  };
  const basic = mask.runInNewContext({ ...context });
  assert.ok(basic.occupiedInt.has(key(102,100)) && basic.occupiedInt.has(key(104,100)));
  assert.equal(basic.mobRiskMap.size,0);
  context.__r0.__L1_pkCtl={isMobTarget:o=>o===creature};
  const classified = mask.runInNewContext({ ...context });
  assert.ok(classified.mobRiskMap.get(key(101,100))>0);
  assert.ok(classified.pcInt.has(key(104,100)));
});

test('A* accepts reachable tiles in the arrival area with a blocked centre and U detour', () => {
  const env = setup();
  for (let y=2; y<=10; y++) env.walls.add(key(8,y));
  for (let x=2; x<=8; x++) {
    env.walls.add(key(x,2));
    env.walls.add(key(x,10));
  }
  env.walls.add(key(20,5));
  const route = env.walk(20,5,{ radius:1 });
  const end = trace(env,env.In.path);
  assert.equal(route.partial,false);
  assert.ok(end.cells.some(k => (k>>16)<2));
  assert.equal(autoDist(end,spot),1);
  assert.deepEqual(env.In.goal,[end.x,end.y]);
});

test('dynamic blockers, unsafe tiles and portals invalidate the cached next leg', () => {
  const env = setup();
  const original = env.walk(20,5);
  assert.equal(original.steps,15);
  env.In.me.walking=true;
  assert.equal(env.walk(20,5).moving,true);
  env.masks.occupiedInt.add(key(6,5));
  env.masks.unsafeInt.add(key(8,5));
  env.masks.portalExactInt.add(key(9,5));
  env.masks.dynBlockInt.add(key(19,5));
  const route = env.walk(20,5);
  assert.ok(route.ok && !route.moving);
  const end=trace(env,env.In.path);
  assert.equal(autoDist(end,spot),0);
  for(const x of [6,8,9,19]) assert.ok(!end.cells.includes(key(x,5)));
});

test('region loading and partial routes never count as arrival', () => {
  const env=setup();
  env.reg.forEach((r,i) => { if(i%6>=1)r.ready=false; });
  const leg=env.walk(20,5,{radius:1});
  assert.equal(leg.partial,true);
  assert.ok(env.In.goal[0]<8);
  env.In.me.x=env.In.goal[0];
  assert.equal(env.walk(20,5,{radius:1}).loading,true);
  env.reg.forEach(r=>{r.ready=true;});
  assert.equal(env.walk(20,5,{radius:1}).partial,false);
  assert.equal(env.walk(-1,5).wait,'out-of-map');
});

test('stalled first step is excluded and the new route starts elsewhere', () => {
  const env=setup();
  env.walk(20,5);
  env.context.now+=2000;
  env.walk(20,5,{stuck:true,attempt:1});
  assert.ok(env.masks.dynBlockInt.has(key(6,5)));
  assert.ok(!trace(env,env.In.path).cells.includes(key(6,5)));
});

test('a fully occupied goal reports the blocker and can recover on the next sample', () => {
  const env=setup();
  for(let y=4;y<=6;y++)for(let x=19;x<=21;x++)env.masks.occupiedInt.add(key(x,y));
  assert.equal(env.walk(20,5,{radius:1}).wait,'blocked-goal');
  assert.equal(env.In.path,null);
  env.masks.occupiedInt.delete(key(20,6));
  assert.equal(env.walk(20,5,{radius:1}).partial,false);
  assert.deepEqual(env.In.goal,[20,6]);
});

test('real monitor deployment starts AUTO only inside radius and reports the command id', () => {
  const env=setup();
  assert.equal(env.cmd(1,'group-hunt',{...spot,routeAttempt:2}),true);
  assert.equal(env.hunt.spotRoute.attempt,2);
  env.tick(env.context.now+500);
  assert.equal(env.hunt.stage,'walk');
  assert.ok(env.In.path.length);
  env.In.me.x=18;
  env.hunt.walkRetry=8;
  env.tick(env.context.now+1500);
  assert.equal(env.hunt.stage,'walk');
  assert.ok(!env.In.autoOn);
  env.In.me.x=19;
  env.tick(env.context.now+1800);
  assert.equal(env.hunt.stage,'settle');
  env.tick(env.context.now+3400);
  assert.equal(env.hunt.lastOutcome,'arrived');
  assert.equal(env.hunt.lastCmdId,'mc_1_1000');
  assert.equal(env.In.autoOn,true);
  assert.ok(env.hunt.autoRetryTimers.length);
  env.cmd(2,'group-hunt-stop',{spotStop:true});
  assert.equal(env.In.autoOn,false);
  assert.equal(env.hunt.autoRetryTimers.length,0);
  assert.equal(env.hunt.autoVerify,null);
});

test('AUTO stop clears an abandoned final step but preserves movement from later commands', () => {
  for(const resume of [false,true]){
    const env=setup();
    env.In.autoOn=true;
    env.In.me.walking=true;
    env.In.path=[2,2];
    env.In.goal=[7,5];
    env.cmd(1,'group-hunt-stop',{spotStop:true});
    assert.equal(env.In.path,null);
    assert.equal(env.In.goal,null);
    if(resume)env.cmd(2,'group-hunt',spot);
    for(const {fn,ms} of env.timers.values())if(ms>=420)fn();
    assert.equal(env.In.me.walking,resume);
    assert.equal(env.In.me.x,5);
  }
});

test('surrounded role fails with a bounded retry count and no AUTO', () => {
  const env=setup();
  for(let d=0;d<8;d++)env.walls.add(key(5+u[d],5+f[d]));
  env.cmd(2,'group-hunt',spot);
  for(let t=0;t<15000;t+=250)env.tick(env.context.now+t);
  assert.equal(env.hunt.lastOutcome,'failed');
  assert.equal(env.hunt.lastCode,'walk-stuck');
  assert.equal(env.hunt.lastCmdId,'mc_2_1000');
  assert.ok(!env.In.autoOn);
});

test('stop cancels active work, late deliveries and pending timer callbacks', () => {
  const env=setup();
  env.cmd(1,'group-hunt',spot,3000);
  env.cmd(2,'path-hunt-start',{spotRun:true},3000);
  env.cmd(3,'game-auto',{spotRun:true,on:true},2500);
  env.context.myAutoOn=true;
  env.context.pathHunt.active=true;
  env.cmd(5,'group-hunt-stop',{spotStop:true});
  assert.equal(env.queued.length,3);
  for(const task of env.queued){
    assert.ok(task.cancelled);
    task.fn();
  }
  assert.equal(env.cmd(4,'group-hunt',spot),false);
  assert.ok(!env.hunt.active&&!env.In.autoOn&&!env.context.pathHunt.active&&!env.context.myAutoOn);
  env.cmd(6,'group-hunt',spot);
  assert.ok(env.hunt.active);
  env.cmd(7,'group-hunt-stop',{spotStop:true});
  assert.ok(!env.hunt.active);
});

test('indexed heap and shared scratch arrays match breadth-first reachability on 100 seeded maps', () => {
  const env=setup(24);
  let seed=29;
  const random=()=>((seed=(Math.imul(seed,1664525)+1013904223)>>>0)/0x100000000);
  for(let i=0;i<100;i++){
    const target={ x:19, y:19 }, radius=i%4;
    env.walls.clear();
    for(let y=1;y<23;y++)for(let x=1;x<23;x++){
      if(random()<0.32)env.walls.add(key(x,y));
    }
    env.walls.delete(key(5,5));
    const visited=new Set([key(5,5)]),queue=[{x:5,y:5}];
    let reachable=false;
    for(const p of queue){
      if(autoDist(p,target)<=radius){reachable=true;break;}
      for(let d=0;d<8;d++){
        if(!env.canStep(p.x,p.y,d))continue;
        const x=p.x+u[d],y=p.y+f[d],k=key(x,y);
        if(!visited.has(k)){visited.add(k);queue.push({x,y});}
      }
    }
    const r=env.astar(5,5,19,19,{
      stopDist:radius, allowPartial:false, attempt:i, spotBlock:i%2?()=>false:null
    });
    assert.equal(!!r,reachable,'map '+i);
    if(r)assert.ok(autoDist(trace(env,r.path),target)<=radius);
  }
});

test('unloaded regions time out without counting control lock or reconnect time', () => {
  const env=setup(),start=env.context.now;
  env.reg.forEach(r=>{r.ready=false;});
  env.cmd(1,'group-hunt',spot);
  env.tick(start+50);
  env.In.st={stun:true};
  env.tick(start+100);
  env.In.st.stun=false;
  env.tick(start+16100);
  assert.ok(env.hunt.active);
  env.In.reconnecting=true;
  env.tick(start+16500);
  env.In.reconnecting=false;
  env.tick(start+32500);
  assert.ok(env.hunt.active);
  env.tick(start+45500);
  assert.equal(env.hunt.lastCode,'walk-timeout');
});

test('stop cancels only spot-initiated revival retries', () => {
  const env=setup();
  env.cmd(1,'revive-char',{spotRun:true});
  assert.ok(env.context.autoReviveRt.manualActive);
  env.cmd(2,'group-hunt-stop',{spotStop:true});
  assert.equal(env.context.autoReviveRt.manualActive,false);
  env.cmd(3,'revive-char',{});
  env.cmd(4,'group-hunt-stop',{spotStop:true});
  assert.equal(env.context.autoReviveRt.manualActive,true);
});

test('clear ground takes a minimum-turn path, but hazards cannot be shortcut', () => {
  const env=setup(192);
  const open=env.walk(165,60);
  assert.equal(open.expanded,0);
  assert.equal(open.steps,160);
  assert.equal(env.In.path.filter((d,i,p)=>i>0&&d!==p[i-1]).length,1);
  env.masks.mobRiskMap.set(key(6,5),4);
  env.masks.mobRiskMap.set(key(6,6),4);
  const cautious=env.walk(30,10);
  assert.ok(cautious.expanded>0);
  assert.ok(!trace(env,env.In.path).cells.some(k=>env.masks.mobRiskMap.has(k)));
});

test('yield to a crossing player once, resume when clear or detour after the grace period', () => {
  for(const clear of [true,false]){
    const env=setup();
    env.context.__r0.L1_MOD.squadHumanCmdOn=true;
    env.walk(20,5);
    env.masks.pcInt.add(key(6,5));
    env.masks.occupiedInt.add(key(6,5));
    assert.equal(env.walk(20,5).wait,'yield-player');
    assert.equal(env.In.path,null);
    env.context.now+=180;
    assert.equal(env.walk(20,5).wait,'yield-player');
    if(clear){env.masks.pcInt.clear();env.masks.occupiedInt.clear();}
    env.context.now+=200;
    assert.ok(env.walk(20,5).ok);
    assert.equal(trace(env,env.In.path).cells.includes(key(6,5)),clear);
    assert.equal(env.masks.dynBlockInt.size,0);
  }
});

test('strict step execution stops at new obstacles and ignores unrelated movement', () => {
  const env=setup();
  env.walk(20,5);
  const step=env.context.__r0.__L1_mapNavCtl.spotStep;
  env.masks.portalExactInt.add(key(6,5));
  assert.ok(step(false,()=>assert.fail('portal entered')).replan);
  assert.equal(env.In.path,null);
  env.masks.portalExactInt.clear();
  env.walk(20,5);
  assert.ok(step(false,()=>false).replan);
  assert.ok(env.masks.dynBlockInt.has(key(6,5)));
  env.In.path=[2];
  assert.equal(step(false,()=>assert.fail('unrelated movement')),null);
});

test('a newer manual trip supersedes a scheduled training route', () => {
  const env=setup();
  env.cmd(1,'group-hunt',spot,2200);
  const manual={...spot,spotRun:false,x:14};
  env.cmd(2,'group-hunt',manual);
  assert.equal(env.queued[0].cancelled,true);
  env.queued[0].fn();
  assert.equal(env.hunt.cmdId,'mc_2_1000');
  assert.equal(env.hunt.tx,14);
  assert.equal(env.cmd(1,'group-hunt',spot),false);
});

test('a sealed room never starts a partial route into a known dead end', () => {
  const env=setup();
  for(let y=1;y<47;y++)env.walls.add(key(15,y));
  assert.equal(env.walk(20,5).wait,'no-path');
  assert.equal(env.In.path,null);
  env.walls.delete(key(15,16));
  assert.equal(env.walk(20,5).partial,false);
});

test('movement respects a pending skill and rechecks arrival after the last step', () => {
  const env=setup(),start=env.context.now;
  env.context.__r0.L1_MOD.squadHumanCmdOn=true;
  env.cmd(1,'group-hunt',spot);
  env.In.castActUntil=start+500;
  env.tick(start+50);
  assert.equal(env.In.path,null);
  env.context.now=start+620;
  env.tick(start+620);
  assert.ok(env.In.path.length);
  Object.assign(env.In.me,{x:19,walking:true,stepMs:520});
  env.tick(start+1100);
  env.tick(start+1780);
  assert.equal(env.hunt.stage,'settle');
  assert.ok(!env.In.autoOn);
  Object.assign(env.In.me,{x:18,walking:false});
  env.tick(start+1900);
  assert.equal(env.hunt.stage,'walk');
  assert.ok(!env.In.autoOn);
});

test('a loaded-map preview measures a barrier without taking over the active journey', () => {
  const env=setup(96);
  env.In.me.x=22; env.In.me.y=32;
  for(let y=23;y<=42;y++)env.walls.add(key(26,y));
  env.masks.occupiedInt.add(key(24,32));
  env.cmd(1,'group-hunt',{...spot,x:20,y:12,autoMode:'none'});
  env.tick(env.context.now+100);
  const prior=env.In.path,goal=env.In.goal;
  const preview={previewOnly:true,target:{x:31,y:32,mapId:42,radius:1}};
  assert.equal(env.cmd(2,'group-hunt-sync',preview),true);
  assert.match(env.calls.at(-1)[3],/路線預檢 .*直距 9 .*步數 \d+ .*連續障礙 20 .*占用 1/);
  assert.equal(env.In.path,prior);
  assert.equal(env.In.goal,goal);
  assert.equal(env.hunt.cmdId,'mc_1_1000');
  assert.equal(env.cmd(3,'group-hunt-sync',{previewOnly:true,target:{x:80,y:32,mapId:42}}),false);
  assert.equal(env.cmd(4,'group-hunt-sync',{previewOnly:true,target:{x:20,y:32,mapId:999}}),false);
  assert.equal(env.In.path,prior);
});

test('per-trip pacing yields on a crossing and records summaries without modifying user preferences', () => {
  const env=setup(),c=env.context.__r0.L1_MOD,now=env.context.now;
  c.squadHumanCmdOn=false;
  env.cmd(1,'group-hunt',{...spot,spotPace:'natural',autoMode:'none'});
  env.tick(now+30);
  env.masks.occupiedInt.add(key(6,5));
  env.masks.pcInt.add(key(6,5));
  env.tick(now+350);
  assert.equal(env.In.path,null);
  env.masks.occupiedInt.clear();env.masks.pcInt.clear();
  env.context.now+=420;
  env.tick(now+770);
  assert.ok(env.In.path.length);
  env.In.me.x=19;env.tick(now+1120);env.tick(now+2800);
  assert.equal(env.hunt.lastOutcome,'arrived');
  assert.match(env.hunt.lastRouteReport.summary,/首段 14 .*計畫 2 .*遇阻 1 .*讓行 1/);
  assert.equal(c.squadHumanCmdOn,false);
  env.cmd(2,'group-hunt',{...spot,x:5,autoMode:'none'});
  assert.equal(env.hunt.spotRoute.natural,false);
  assert.equal(env.hunt.spotRoute.stats.yields,0);
});

test('terminal telemetry keeps cancellation reason and distinguishes occupied tiles from other blockers', () => {
  const env=setup(), now=env.context.now;
  env.cmd(1,'group-hunt',{...spot,autoMode:'none'});
  env.tick(now+50);
  env.masks.occupiedInt.add(key(6,5));
  env.tick(now+400);
  env.masks.occupiedInt.clear();
  assert.equal(env.hunt.spotRoute.stats.occupied,1);
  const oldAckCount = env.calls.filter(c => c[0]==='mc_1_1000' && !c[2]).length;
  env.cmd(2,'group-hunt-stop',{});
  assert.equal(env.hunt.lastOutcome,'cancelled');
  assert.equal(env.hunt.lastCode,'console-stop');
  assert.equal(env.reason(),'主控台停止群體掛機移動');
  assert.equal(env.hunt.lastRouteReport.id,'mc_1_1000');
  assert.match(env.hunt.lastRouteReport.summary,/占用 1 · 直距 14 · 牆長 0$/);
  assert.equal(env.calls.filter(c => c[0]==='mc_1_1000' && !c[2]).length,oldAckCount);
  env.cmd(3,'group-hunt',{...spot,autoMode:'none'});
  assert.equal(env.reason(),'');
  assert.equal(env.hunt.spotRoute.stats.occupied,0);
  env.tick(now+700);
  env.masks.dynBlockInt.add(key(6,5));
  env.tick(now+1100);
  assert.ok(env.hunt.spotRoute.stats.obstacles>0);
  assert.equal(env.hunt.spotRoute.stats.occupied,0);
});

test('terminal statistics measure the actual first segment around the wall', () => {
  const env=setup(96),now=env.context.now;
  env.In.me.x=22;env.In.me.y=32;
  for(let y=23;y<=42;y++)env.walls.add(key(26,y));
  env.cmd(1,'group-hunt',{...spot,x:31,y:32,autoMode:'none'});
  env.tick(now+80);
  const stats=env.hunt.spotRoute.stats;
  assert.equal(stats.wall,20);
  assert.ok(stats.first>stats.direct);
  assert.equal(stats.occupied,0);
  assert.equal(stats.direct,autoDist(env.In.me,{x:env.In.goal[0],y:env.In.goal[1]}));
});


test('an occupied gate gets one short wait before a long legal detour, then a reopening shortens the cached route', () => {
  const env=setup(96),now=env.context.now;
  for(let y=1;y<=27;y++)if(y!==5)env.walls.add(key(11,y));
  const stats={first:0,plans:0,turns:0,wide:0,obstacles:0,occupied:0,yields:0};
  const opts={run:'gate',natural:true,stats,radius:1};
  const route=delta=>{env.context.now=now+delta;return env.walk(20,5,opts);};
  assert.equal(route(0).steps,14);
  env.masks.occupiedInt.add(key(11,5));
  assert.equal(route(200).wait,'yield-player');
  assert.equal(env.In.path,null);
  assert.equal(route(630).wait,'yield-player');
  assert.equal(stats.yields,1);
  assert.equal(stats.occupied,1);
  const detour=route(1050);
  assert.ok(detour.ok&&detour.steps>40);
  assert.ok(!trace(env,env.In.path).cells.includes(key(11,5)));
  env.masks.occupiedInt.clear();
  assert.equal(route(1700).steps,detour.steps);
  assert.equal(route(2500).steps,14);
  assert.equal(stats.plans,3);
  assert.ok(trace(env,env.In.path).cells.includes(key(11,5)));
});

test('a short transient obstruction cannot force a long detour or override a closed gate', () => {
  const env=setup(96),now=env.context.now;
  for(let y=1;y<=27;y++)if(y!==5)env.walls.add(key(11,y));
  const opts={run:'gate',stats:{plans:0,turns:0,wide:0,obstacles:0,occupied:0,yields:0},radius:1};
  env.walk(20,5,opts);
  env.masks.occupiedInt.add(key(11,5));
  env.context.now=now+180;
  assert.equal(env.walk(20,5,opts).wait,'yield-player');
  env.masks.occupiedInt.clear();
  env.context.now=now+550;
  assert.equal(env.walk(20,5,opts).steps,14);
  env.masks.portalExactInt.add(key(11,5));
  env.context.now=now+950;
  assert.ok(env.walk(20,5,opts).steps>40);
  env.context.now=now+3250;
  assert.ok(env.walk(20,5,opts).steps>40);
  assert.ok(!trace(env,env.In.path).cells.includes(key(11,5)));
});


test('a temporary closure across the whole corridor advances to a safe prefix, waits and resumes', () => {
  const env=setup(64),start=env.context.now;
  for(let y=1;y<63;y++)if(y!==5)env.walls.add(key(11,y));
  const opts={run:'traffic',traffic:{},stats:{plans:0,turns:0,wide:0,obstacles:0,occupied:0,yields:0},radius:1};
  const plan=delta=>{env.context.now=start+delta;return env.walk(20,5,opts);};
  assert.equal(plan(0).steps,14);
  env.masks.occupiedInt.add(key(11,5));
  const prefix=plan(120);
  assert.equal(prefix.partial,true);
  assert.equal(prefix.steps,4);
  assert.deepEqual([...env.In.goal],[9,5]);
  assert.ok(!trace(env,env.In.path).cells.includes(key(11,5)));
  env.In.me.x=9; env.In.path=null;
  for(const ms of [960,1300,2400,4900,7300]){
    assert.equal(plan(ms).wait,'yield-traffic');
    assert.equal(env.In.path,null);
  }
  assert.equal(opts.stats.yields,1);
  env.masks.occupiedInt.clear();
  assert.equal(plan(7600).steps,10);
  assert.equal(trace(env,env.In.path).x,19);
});

test('a persistent or hazardous closure cannot keep renewing the temporary traffic window', () => {
  const env=setup(64),start=env.context.now;
  for(let y=1;y<63;y++)if(y!==5)env.walls.add(key(7,y));
  const opts={run:'traffic',traffic:{},stats:{plans:0,turns:0,wide:0,obstacles:0,occupied:0,yields:0},radius:1};
  const plan=delta=>{env.context.now=start+delta;return env.walk(20,5,opts);};
  assert.equal(plan(0).steps,14);
  env.masks.occupiedInt.add(key(7,5));
  assert.equal(plan(160).wait,'yield-traffic');
  for(const ms of [9000,16000,30000])assert.equal(plan(ms).wait,'no-path');
  opts.traffic={};
  env.masks.portalExactInt.add(key(7,5));
  assert.equal(plan(35000).wait,'no-path');
  assert.equal(env.In.path,null);
});

test('a costly detour is deferred when a temporary occupant on the short route clears', () => {
  const env=setup(96),start=env.context.now;
  for(let y=1;y<=29;y++)if(y!==5)env.walls.add(key(7,y));
  const opts={run:'traffic',traffic:{},stats:{plans:0,turns:0,wide:0,obstacles:0,occupied:0,yields:0},radius:1};
  const plan=delta=>{env.context.now=start+delta;return env.walk(20,5,opts);};
  assert.equal(plan(0).steps,14);
  env.masks.occupiedInt.add(key(7,5));
  assert.equal(plan(100).wait,'yield-traffic');
  assert.equal(plan(2400).wait,'yield-traffic');
  env.masks.occupiedInt.clear();
  assert.equal(plan(2700).steps,14);
  assert.equal(opts.stats.yields,1);
});


test('first live plan rechecks a newly occupied entrance instead of committing a 60-step retreat', () => {
  const env=setup(96),t=env.context.now;
  for(let y=1;y<=34;y++)if(y!==5)env.walls.add(key(7,y));
  env.cmd(1,'group-hunt-sync',{previewOnly:true,target:{mapId:42,x:13,y:5,radius:1}});
  assert.match(env.calls.at(-1)[3],/步數 7 /);
  env.masks.pcInt.add(key(7,5));env.masks.occupiedInt.add(key(7,5));
  env.cmd(2,'group-hunt',{...spot,x:13,spotPace:'natural',autoMode:'none'});
  for(let ms=100;ms<=4800;ms+=480){
    env.context.now=t+ms;env.tick(t+ms);
    assert.equal(env.In.path,null);
    assert.equal(env.hunt.spotRoute.stats.plans,0);
    assert.equal(env.hunt.spotRoute.stats.stalls,0);
  }
  assert.equal(env.hunt.spotRoute.stats.yields,1);
  env.masks.pcInt.clear();env.masks.occupiedInt.clear();
  env.context.now=t+5400;env.tick(t+5400);
  assert.equal(env.hunt.spotRoute.stats.first,7);
  assert.equal(trace(env,env.In.path).x,12);
});

test('a still-occupied entrance eventually uses the long legal route and records its first plan', () => {
  const env=setup(96),t=env.context.now;
  for(let y=1;y<=34;y++)if(y!==5)env.walls.add(key(7,y));
  env.masks.occupiedInt.add(key(7,5));
  const stats={plans:0,first:0,turns:0,wide:0,yields:0,obstacles:0,occupied:0};
  const opts={run:'fresh',traffic:{},stats,radius:1};
  assert.equal(env.walk(13,5,opts).wait,'yield-traffic');
  env.context.now=t+7600;
  assert.ok(env.walk(13,5,opts).ok);
  assert.ok(stats.first>=60);
  assert.ok(!trace(env,env.In.path).cells.includes(key(7,5)));
});


test('a sharp turn follows stride and checks occupancy again before taking a step', () => {
  const env=setup(),start=env.context.now;
  const cfg=env.context.__r0.L1_MOD;
  Object.assign(cfg,{squadHumanCmdOn:true,squadHumanProfile:'natural',squadHumanInertiaOn:true});
  env.In.st={hp:100,maxHp:100};
  const step=env.context.__r0.__L1_mapNavCtl.spotStep;
  const arrange=()=>{
    Object.assign(env.In.me,{x:7,y:5,stepMs:240});
    const path=env.In.path=[4,4];
    env.In.goal=[7,7];
    env.masks.occupiedInt.clear();
    const stats={obstacles:0,occupied:0,yields:0};
    env.setLeg({path,me:env.In.me,map:42,gx:7,gy:7,cells:[key(5,5),key(6,5),key(7,5),key(7,6),key(7,7)],
      dirs:[2,2,4,4],stats,lastHp:100});
    return stats;
  };
  const moves=[];
  const move=d=>{moves.push(d);return true;};
  let stats=arrange();
  assert.equal(step(false,move).waiting,true);
  env.context.now=start+28;
  assert.equal(step(false,move).waiting,true);
  assert.equal(stats.corners,1);
  env.masks.occupiedInt.add(key(7,6));
  assert.equal(step(false,move).replan,true);
  assert.deepEqual(moves,[]);
  assert.equal(stats.occupied,1);
  stats=arrange();
  assert.equal(step(false,move).waiting,true);
  env.context.now+=130;
  assert.equal(step(false,move).stepped,true);
  assert.deepEqual(moves,[4]);
  for(const interrupt of [()=>cfg.squadHumanCmdOn=false,()=>cfg.squadHumanInertiaOn=false,()=>cfg.squadHumanProfile='fast',
      ()=>cfg.squadHumanProfile='off',()=>env.In.st.hp=98,()=>env.In.st.hp=30]){
    Object.assign(cfg,{squadHumanCmdOn:true,squadHumanProfile:'natural',squadHumanInertiaOn:true});
    env.In.st.hp=100;
    arrange();
    assert.equal(step(false,move).waiting,true);
    interrupt();
    assert.equal(step(false,move).stepped,true);
  }
});

test('a superseded AI step cannot stop a different trip on timeout or cancellation', () => {
  for(const action of ['tick','cancel','owner']){
    const env=setup();
    env.cmd(1,'group-hunt',{...spot,autoMode:'none'});
    env.tick(env.context.now+80);
    const path=env.In.path, owner={};
    env.hunt.aiOwner=action==='owner'?owner:null;
    const ai={active:true,cmdId:'ai',steps:[{}],curStep:{op:'group-hunt'},sub:{phase:'wait-gh',routeOwner:owner}};
    const ctx=env.context;
    ctx.aiExec=ai; ctx.groupHunt=env.hunt; ctx.groupHuntCancel=env.cancel;
    ctx.aiExecReset=()=>{ai.active=false;ai.sub=null;};
    ctx.aiExecBuildUnfinishedReason=()=> 'superseded';
    const funcs=section('function aiExecCancel(','function aiExecAdvance(') +
      section('function aiExecTick(','const G=__r0.G,aiC=')+' throw Error("stale AI continued"); }';
    new vm.Script(funcs + (action==='tick'?'aiExecTick(9999999);':'aiExecCancel();')).runInNewContext(ctx);
    assert.equal(ai.active,false);
    assert.equal(env.hunt.active,action!=='owner');
    if(action!=='owner')assert.equal(env.In.path,path);
  }
});

test('move-all arrival stops walking before settling and enforces in-place game AUTO', () => {
  const env=setup(),start=env.context.now;
  const patches=[];
  let curNa={roamOn:true,roamRange:15,chase:0,noMobTpOn:true,follow:true};
  env.context.__r0.__L1_nativeAutoCtl={
    read:()=>({...curNa}),
    applyPatch(p){
      patches.push(p);
      curNa={...curNa,...p};
      return {ok:true,changedCount:4};
    }
  };
  env.context.__r0.L1_MOD.squadHumanCmdOn=false;
  env.cmd(1,'group-hunt',{mapId:42,x:10,y:5,autoMode:'game',inPlaceAuto:true});
  assert.equal(env.hunt.stage,'walk');
  assert.equal(env.hunt.inPlaceAuto,true);
  Object.assign(env.In.me,{x:10,y:5,walking:true,stepMs:300});
  env.In.path=[2,2]; env.In.goal=[12,5];
  env.tick(start+50);
  assert.equal(env.hunt.stage,'settle');
  assert.equal(env.In.path,null,'must stop residual path on entering settle');
  assert.equal(env.In.goal,null);
  // While still mid-step, settle waits for !me.walking before enabling AUTO.
  env.tick(start+500);
  assert.equal(env.hunt.stage,'settle');
  assert.equal(patches.length,0);
  assert.ok(!env.In.autoOn);
  // Step completes -> settle finishes -> applies stand-in-place patch before turning on game AUTO.
  env.In.me.walking=false;
  env.tick(start+550);
  assert.equal(env.hunt.active,false);
  assert.equal(patches.length,1);
  assert.deepEqual(JSON.parse(JSON.stringify(patches[0])),{sections:['hunt','escape'],roamOn:true,roamRange:0,chase:1,noMobTpOn:false,follow:false});
  assert.ok(!env.In.autoOn,'game AUTO waits briefly for server autoSettings before toggling on');
  assert.equal(env.context.squad.gameAutoDesired,true);
  // Run the 180ms deferred fireGameAuto timer.
  const deferTimer=[...env.timers.values()].find(t=>t.ms===180);
  assert.ok(deferTimer,'expected 180ms defer timer after native autoSettings patch');
  deferTimer.fn();
  assert.equal(env.In.autoOn,true);
});

test('move-all with edison AUTO locks stand-in-place and clears stale fixed spot when no XY', () => {
  const env=setup(),start=env.context.now;
  env.context.autoState={};
  const cfg=env.context.__r0.L1_MOD;
  Object.assign(cfg,{squadHumanCmdOn:false,autoHuntMode:'fixed',autoPatrolStyle:'ring',autoPatrol:true,autoFreeFind:false,autoTownSpot:{map:42,x:30,y:30}});
  env.context.__r0.__L1_mapClosestFreePos=()=>({x:9,y:5,rad:1,alreadyBest:true});
  env.cmd(1,'group-hunt',{mapId:42,x:10,y:5,autoMode:'edison',inPlaceAuto:true});
  assert.equal(cfg.autoPatrolStyle,'stand');
  assert.equal(cfg.autoPatrol,false);
  // Land 1 tile off center due to neighbor occupying (10,5); anchor at landed tile (9,5).
  Object.assign(env.In.me,{x:9,y:5,walking:false});
  env.hunt.walkTx=9; env.hunt.walkTy=5;
  env.tick(start+50);
  assert.equal(env.hunt.stage,'settle');
  env.tick(start+500);
  assert.equal(env.context.myAutoOn,true);
  assert.equal(cfg.autoPatrolStyle,'stand');
  assert.deepEqual(JSON.parse(JSON.stringify(cfg.autoTownSpot)),{map:42,x:9,y:5});
  assert.deepEqual(JSON.parse(JSON.stringify(env.context.autoState.home)),{x:9,y:5});
  // Map-only arrival without XY resets stale fixed hunt mode to current.
  env.context.myAutoOn=false;
  cfg.autoHuntMode='fixed';
  cfg.autoPatrolStyle='ring';
  env.cmd(2,'group-hunt',{mapId:42,autoMode:'edison',inPlaceAuto:true});
  assert.equal(cfg.autoHuntMode,'current');
  assert.equal(cfg.autoPatrolStyle,'stand');
  assert.equal(env.context.myAutoOn,true);
});

test('live movement masks track mob density, exact monster tiles and wider boss threat radius', () => {
  const mask = new vm.Script(section('let __autoMaskCache=', ';;try{__r0.__L1_autoWalkAdjacent=') + ';__autoBuildMasks()');
  const me={x:100,y:100}, m1={x:101,y:100}, m2={x:102,y:101}, boss={x:105,y:100};
  const context = {
    In:{ me, mapId:530, objs:new Map([[1,me],[2,m1],[3,m2],[4,boss]]) },
    __r0:{ L1_MOD:{autoAvoidPortalOn:false}, __L1_pkCtl:{ isMobTarget:o=>o!==me, isBoss:o=>o===boss } },
    performance:{now:()=>100},
    __navCollectDynBlocks:()=>({dynBlockInt:new Set(),dynHardInt:new Set()}), __emptyIntSet:new Set()
  };
  const out = mask.runInNewContext(context);
  assert.equal(out.mobNear, 3);
  assert.equal(out.mobAdj, 2);
  assert.ok(out.mobInt.has(key(101,100)) && out.mobInt.has(key(105,100)));
  assert.ok((out.mobRiskMap.get(key(109,100)) || 0) > 0, 'boss extends threat halo to radius 4');
  assert.ok((out.mobRiskMap.get(key(105,100)) || 0) > (out.mobRiskMap.get(key(101,100)) || 0) * 1.2);
});

test('mob swarm blocking a corridor never freezes in yield-traffic and detours immediately', () => {
  const env = setup(96), start = env.context.now;
  for (let y = 1; y <= 27; y++) if (y !== 5) env.walls.add(key(7, y));
  env.masks.mobInt = new Set([key(7, 5)]);
  env.masks.occupiedInt.add(key(7, 5));
  env.masks.mobNear = 4;
  env.masks.mobAdj = 2;
  env.masks.mobRiskMap.set(key(7, 5), 8.5);
  const stats = { plans:0, turns:0, wide:0, obstacles:0, occupied:0, yields:0 };
  const res = env.walk(20, 5, { run:'mob-gate', traffic:{}, stats, radius:1, allowBreakout:true });
  assert.ok(res.ok, 'must immediately route around a mob-blocked corridor instead of waiting');
  assert.equal(res.mobSurge, true);
  assert.equal(stats.yields, 0);
  assert.ok(!trace(env, env.In.path).cells.includes(key(7, 5)));
});

test('a dense mob swarm converging onto the cached path triggers preemptive rerouting', () => {
  const env = setup(48);
  const initial = env.walk(24, 5, { run:'preempt', radius:1 });
  assert.equal(initial.ok, true);
  assert.ok(trace(env, env.In.path).cells.includes(key(10, 5)));
  // Simulate a mob pack surging onto (9..11, 5) while actor is still at (5,5)
  for (let x = 9; x <= 11; x++) env.masks.mobRiskMap.set(key(x, 5), 6.5);
  env.masks.mobNear = 5;
  const replanned = env.walk(24, 5, { run:'preempt', radius:1 });
  assert.ok(replanned.ok && replanned.replanned);
  const cells = trace(env, env.In.path).cells;
  assert.ok(!cells.includes(key(10, 5)), 'rerouted path avoids the newly converged mob pack');
});

test('corridor sealed by a mob swarm triggers legal BFS breakout, and 8-way surround reports mob-boxed', () => {
  const env = setup(48);
  env.In.me.x = 12; env.In.me.y = 12;
  // Build a sealed wall at x=15 with a single opening at y=12 occupied by a mob pack
  for (let y = 1; y < 47; y++) if (y !== 12) env.walls.add(key(15, y));
  env.masks.mobInt = new Set([key(15, 12), key(14, 12), key(13, 12)]);
  for (const k of env.masks.mobInt) env.masks.occupiedInt.add(k);
  env.masks.mobNear = 5;
  env.masks.mobAdj = 2;
  env.masks.mobRiskMap.set(key(12, 12), 5.2);
  env.masks.mobRiskMap.set(key(13, 12), 8.0);
  env.masks.mobRiskMap.set(key(11, 12), 1.5);
  const stats = { plans:0, turns:0, wide:0, obstacles:0, occupied:0, yields:0, breakouts:0 };
  const brk = env.walk(25, 12, { run:'brk', stats, radius:1, allowBreakout:true });
  assert.equal(brk.ok, true);
  assert.equal(brk.breakout, true);
  assert.equal(stats.breakouts, 1);
  const end = trace(env, env.In.path);
  assert.ok(end.x < 12 || end.y !== 12, 'breakout moves away from the mob choke into safer open space');
  assert.ok((env.masks.mobRiskMap.get(key(end.x, end.y)) || 0) < 5.2);

  // Now surround all 8 adjacent tiles with monsters -> immediate mob-boxed signal
  for (let d = 0; d < 8; d++) {
    const k = key(12 + u[d], 12 + f[d]);
    env.masks.occupiedInt.add(k);
    env.masks.mobInt.add(k);
  }
  env.masks.mobAdj = 8;
  const boxed = env.walk(25, 12, { run:'brk2', stats, radius:1, allowBreakout:true });
  assert.equal(boxed.ok, false);
  assert.equal(boxed.wait, 'mob-boxed');
  assert.equal(boxed.mobSurge, true);
});

test('move-all tightPack fills true circular Euclidean rings, fans incoming slots across cardinal tiles, and squeezes inward without oscillation', () => {
  // Compile the real __L1_mapClosestFreePos helper from the userscript.
  const closestSrc = section('__r0.__L1_mapClosestFreePos=', ';}catch(e){};try{__r0.__L1_autoStuckProbe=');
  const env = setup(48);
  const ctx = env.context;
  ctx.In.objs = new Map();
  ctx.zn.flags = (ox, oy) => (ox > 0 && oy > 0 && ox < 47 && oy < 47 && !env.walls.has(key(ox, oy))) ? 15 : 0;
  ctx.__autoBuildMasks = () => env.masks;
  ctx.__autoDirectLine = () => true;
  ctx.__r0.__L1_isAutoPortalGuardActive = () => false;
  vm.runInContext(closestSrc + ';', ctx);
  const closest = ctx.__r0.__L1_mapClosestFreePos;

  // 1) Center (20,20) occupied by static PC -> 4 incoming characters from the west with packSlot 0..3
  //    fan out cleanly onto the 4 DISTINCT cardinal tiles (d2=1) instead of colliding on (19,20)!
  const staticPc = (id, x, y) => ({ id, isPc:true, x, y, walking:false });
  ctx.In.objs.set(100, staticPc(100, 20, 20));
  ctx.In.me.x = 12; ctx.In.me.y = 20;
  const picks = new Set();
  for (let slot = 0; slot < 4; slot++) {
    const p = closest(20, 20, 6, { tightPack:true, packSlot:slot, packTotal:4, packSeed:7 });
    assert.equal(p.d2, 1, 'slot ' + slot + ' must land on cardinal ring d2=1');
    picks.add(p.x + ',' + p.y);
  }
  assert.equal(picks.size, 4, '4 incoming slots must spread onto all 4 cardinal tiles without collision');

  // 2) Pack 21 characters sequentially around (20,20) -> all 21 must fit tightly within d2 <= 5 (eu <= 2.24, Chebyshev <= 2)
  ctx.In.objs.clear();
  const placed = [];
  for (let i = 0; i < 21; i++) {
    ctx.In.me.x = 10; ctx.In.me.y = 20;
    const p = closest(20, 20, 6, { tightPack:true, packSlot:i, packTotal:21, packSeed:11 });
    assert.ok(p && p.d2 <= 5, 'char #' + i + ' must pack within d2<=5, got d2=' + p?.d2);
    placed.push(p);
    ctx.In.objs.set(200 + i, staticPc(200 + i, p.x, p.y));
  }
  assert.equal(new Set(placed.map(p => p.x + ',' + p.y)).size, 21, 'all 21 packed tiles are distinct');

  // 3) Diagonal (21,21) [d2=2] tightens to cardinal (21,20) [d2=1] when cardinal opens up;
  //    once all d2<=1 are occupied, (21,21) stays put (alreadyBest=true) with zero oscillation.
  ctx.In.objs.clear();
  ctx.In.objs.set(300, staticPc(300, 20, 20));
  ctx.In.me.x = 21; ctx.In.me.y = 21;
  const tighten = closest(20, 20, 6, { tightPack:true });
  assert.equal(tighten.d2, 1, 'corner (21,21) [d2=2] must tighten into open cardinal [d2=1]');
  assert.ok(!tighten.alreadyBest);

  ctx.In.objs.set(301, staticPc(301, 21, 20));
  ctx.In.objs.set(302, staticPc(302, 19, 20));
  ctx.In.objs.set(303, staticPc(303, 20, 21));
  ctx.In.objs.set(304, staticPc(304, 20, 19));
  const settled = closest(20, 20, 6, { tightPack:true });
  assert.equal(settled.alreadyBest, true, 'must stay at (21,21) with zero musical chairs when d2<=1 is full');
  assert.equal(settled.x, 21);
  assert.equal(settled.y, 21);

  // 4) groupHunt settle squeeze check pulls (21,21) [d2=2] inward when cardinal (21,20) [d2=1] opens during settle
  ctx.In.objs.delete(301); // free (21,20)
  ctx.__r0.L1_MOD.squadHumanCmdOn = false;
  ctx.In.me.x = 21; ctx.In.me.y = 21; ctx.In.me.walking = false;
  env.cmd(9, 'group-hunt', { mapId:42, x:20, y:20, autoMode:'none', tightPack:true, packSlot:2, packTotal:10, arriveRadius:2 });
  assert.equal(env.hunt.tightPack, true);
  assert.equal(env.hunt.packSlot, 2);
  // Start in settle at (21,21) -> squeeze check must detect freed (21,20) and resume walk inward!
  env.hunt.stage = 'settle';
  env.hunt.arrivalAt = ctx.now;
  env.hunt.stageAt = ctx.now;
  env.tick(ctx.now + 300);
  assert.equal(env.hunt.stage, 'walk', 'settle squeeze check must step inward from d2=2 to freed d2=1');
  assert.equal(env.hunt.walkTargetD2, 1);
});



