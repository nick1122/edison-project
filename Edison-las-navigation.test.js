'use strict';

// No page bootstrap, network, game accounts or persisted state. Exercise the
// real inter-map controller and navigator against a translated local grid.
const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const fixture = join(__dirname, 'Edison-spot-navigation.test.js');
const src = readFileSync(fixture, 'utf8');
const end = src.indexOf("test('live movement masks");
assert.ok(end > 0);
const { setup, key, u, f, section } = vm.compileFunction(
  src.slice(0, end) + '\nreturn {setup, key, u, f, section};',
  ['require', '__dirname'], { filename: fixture }
)(require, __dirname);

const las = new vm.Script([
  section('const __navMem=', 'const __navResetMacro='),
  section('const __navSectorInfo=', 'const __navMarkBlocked='),
  section('const __navOpenScore=', 'const __SA_CAP='),
  section('const __navFrontierEscape=', '__r0.__L1_navCtl='),
  section('const __mmSnapLoadedTile=', 'let __spotLeg='),
  section('const __mmWideWalk=', '__r0.__L1_mapNavCtl='),
  section('const __toiListPortals=', 'const __toiFindPortalToward='),
  section('const __toiWalkToPortal=', 'const __toiStepOffPortal='),
  section('const LAS_PRISON_HUNT_ID=', 'const __lasPhasePc='),
  '({step:huntStepLasPortal,hop:huntLasCurrentHop,plan:huntResolveLasPlan,markDanger:lasMarkDangerMap,isDanger:lasIsDangerMap,graph:LAS_GRAPH,wide:__mmWideWalk,portal:__toiWalkToPortal,',
  '  side:__navSideStep,wall:__navWallSlide,list:__toiListPortals,regionReadyAt:__mmRegionReadyAt,mem:__navMem})'
].join('\n'));

const gate = { x:32770, y:32849, to:451, cells:[[32770,32849],[32770,32848],[32770,32850]] };
const wrong = { x:32655, y:32853, to:400, cells:[[32655,32853]] };
const delta = (p,x,y) => Math.max(Math.abs(p.x-x),Math.abs(p.y-y));
const tickMs = 240;

function createGate(x = 32749, y = 32849, ox = 32640, oy = 32720) {
  const env = setup(256);
  const { context:c, In:g, masks, walls, hunt:st } = env;
  const me = g.me;
  const entries = [], steps = [], live = [gate,wrong];
  let walkingMap=450, expectedExit=451;
  const { d } = c.zn.map;
  Object.assign(d, { gameX0:ox, gameY0:oy });
  const pass = (x,y) => x>ox && y>oy && x<ox+d.cw-1 && y<oy+d.ch-1 &&
    env.reg[((y-oy)>>3)*d.rnx+((x-ox)>>3)].ready && !walls.has(key(x,y));
  c.zn.pass = (lx,ly) => pass(lx+ox,ly+oy) ? 3 : 0;
  c.zn.canStep = (x,y,dir,block) => {
    const nx = x+u[dir], ny = y+f[dir];
    return pass(nx,ny) && !block?.(nx,ny) && (!u[dir] || !f[dir] || (pass(x,ny) && pass(nx,y)));
  };
  // The native engine's grid API delegates to the same production A*.
  c.zn.astar = (sx,sy,tx,ty,block,pad,allowPartial,maxNodes) =>
    env.astar(sx,sy,tx,ty,{spotBlock:block,pad,allowPartial,maxNodes});
  for (const p of live) for (const [px,py] of p.cells) masks.portalExactInt.add(key(px,py));
  Object.assign(g, { mapId:450, st:{hp:200}, path:null, goal:null });
  Object.assign(me, { x, y, stepMs:tickMs, walking:false });
  c.now = 1798350000000;
  c.Date = class extends Date { static now() { return c.now; } };
  let seed=450;
  c.Math=Object.create(Math);
  c.Math.random=()=>(seed=(Math.imul(1664525,seed)+1013904223)>>>0)/4294967296;
  Object.assign(st, { active:true, mapId:451, stage:'las-walk', start:c.now, stageAt:c.now,
    cmdId:'fixture-450', label:'1F', autoMode:'none' });
  function move(dir) {
    const nx=me.x+u[dir], ny=me.y+f[dir], k=key(nx,ny);
    assert.equal(g.mapId,walkingMap,'stale move after map change');
    assert.ok(c.zn.canStep(me.x,me.y,dir),'wall or diagonal clipping at '+nx+','+ny);
    for (const mask of ['unsafeInt','pcInt','dynHardInt','occupiedInt'])
      assert.ok(!masks[mask].has(k),'entered '+mask+' at '+nx+','+ny);
    assert.ok(!live.some(p=>p.to!==expectedExit && p.cells.some(([px,py])=>px===nx && py===ny)),
      'walked through a different portal');
    Object.assign(me,{x:nx,y:ny,walking:true});
    steps.push({x:nx,y:ny});
    return true;
  }
  const ready = () => ({pending:env.reg[0].ready?0:env.reg.length,targetReady:env.reg[0].ready});
  Object.assign(c,{
    HUNT_WARP_WAIT_MS:10000, __emptyIntSet:new Set(),
    __sqCollectPortals:()=>({items:live}), __mmEnsureNavRegions:ready,
    Ic:()=>false, yc:()=>false, Sc:move, lasPhasePcSync:()=>{}, lasCheckMobWaferBoost:()=>{}
  });
  c.__lv.En = {
    move(sx,sy,dir) {
      assert.deepEqual([sx,sy],[me.x,me.y]);
      return move(dir);
    },
    enterPortal(tx,ty) {
      entries.push({x:tx,y:ty,at:c.now,map:g.mapId,distance:delta(me,tx,ty)});
    }
  };
  const nav = las.runInContext(c);
  c.__navMem=nav.mem;
  c.__r0.__L1_isAutoPortalGuardActive=()=>true;
  c.__r0.__L1_navCtl={sideStep:nav.side,wallSlide:nav.wall,smartAstar:env.astar};
  c.__r0.__L1_toiNavCtl={walkToPortal:nav.portal,listPortals:nav.list};
  Object.assign(c.__r0.__L1_mapNavCtl,{
    wideWalk:nav.wide,ensureRegions:ready,keepRegionsWarm:()=>{},regionReadyAt:nav.regionReadyAt
  });
  function tick(ms=tickMs) {
    c.now+=ms;
    me.walking=false;
    return nav.step(st,g,c.now,st.mapId);
  }
  function advance() {
    if (!g.path?.length || me.walking) return;
    if (!c.__r0.__L1_mapNavCtl.spotStep(false,move)) move(g.path.shift());
  }
  function changeMap(mapId,x,y,next) {
    walkingMap=mapId;
    expectedExit=next;
    Object.assign(g,{mapId,path:null,goal:null});
    Object.assign(me,{x,y,walking:false});
    live.length=0;
    masks.portalExactInt.clear();
    for(const [to,px,py,cells] of nav.graph[mapId]||[]){
      live.push({to,x:px,y:py,cells});
      for(const [cx,cy] of cells) masks.portalExactInt.add(key(cx,cy));
    }
  }
  function cross(limit=220) {
    for (let i=0;i<limit && !entries.length;i++) {
      const r=tick();
      assert.ok(r.ok && !r.arrived, r.msg || 'premature arrival on map 450');
      if (!entries.length) advance();
    }
    assert.ok(entries.length,'never entered 1F from '+me.x+','+me.y);
    assert.ok(entries.every(e=>e.map===450 && e.distance<=1 && gate.cells.some(([x,y])=>x===e.x && y===e.y)),
      'must use a valid 451 cell from an adjacent square');
    g.mapId=451;
    const n=entries.length;
    assert.equal(tick().arrived,true);
    assert.equal(entries.length,n,'old portal command after receiving map 451');
  }
  return {...env,me,live,entries,steps,nav,groupTick:env.tick,tick,advance,cross,changeMap};
}

test('450→451 uses the live 1F portal, never the nearer cavern exit, and waits for map confirmation',()=>{
  const a=createGate();
  const hop=a.nav.hop(a.In,451,a.hunt);
  assert.equal(hop.to,451);
  assert.ok(hop.exclude.some(([x,y])=>x===wrong.x && y===wrong.y));
  assert.equal(delta(a.me,gate.x,gate.y),21);
  a.live.push({to:400,x:32758,y:32849,cells:[[32758,32849]]});
  // Simulate the portal list arriving before the automatic mask refresh.
  a.cross();
  assert.ok(a.steps.length>=20);
});

test('450→451 follows a long detour even when the portal gets farther away',()=>{
  const a=createGate();
  for (let y=gate.y-37;y<=gate.y+37;y++) a.walls.add(key(32757,y));
  a.cross();
  assert.ok(a.steps.some(p=>Math.abs(p.y-gate.y)>37));
  assert.ok(a.context.__navMem.smartAstarHits>0);
});

test('450→451 updates a cached route when its next tile becomes occupied',()=>{
  const a=createGate();
  assert.equal(a.tick().ok,true);
  a.advance();
  assert.ok(a.In.path?.length);
  const dir=a.In.path[0], k=key(a.me.x+u[dir],a.me.y+f[dir]);
  a.masks.pcInt.add(k);
  a.masks.occupiedInt.add(k);
  a.cross();
  assert.ok(!a.steps.some(p=>key(p.x,p.y)===k));
});

test('an obstructed north door can be bypassed through a different 451 entrance tile',()=>{
  const a=createGate(32749,32840);
  for (let y=32847;y<=32849;y++)
    for (let x=32769;x<=32771;x++) a.walls.add(key(x,y));
  a.cross();
  assert.equal(a.entries[0].y,32850);
});

test('an intermediate map in a two-hop run gets its own branch and entrance state',()=>{
  const a=createGate(32769,32849);
  a.hunt.mapId=452;
  assert.ok(a.tick().ok);
  assert.equal(a.entries.length,1);
  assert.equal(a.hunt.lasHopTo,451);
  a.In.mapId=451;
  Object.assign(a.me,{x:32725,y:32848});
  a.live.length=0;
  const hop=a.nav.hop(a.In,452,a.hunt);
  assert.equal(hop.to,452);
  assert.equal(hop.step,2);
  assert.equal(hop.total,2);
  a.live.push(hop.portal);
  const r=a.tick();
  assert.ok(r.ok && !r.arrived);
  assert.equal(a.entries.length,1,'never re-enter the old gate');
  assert.equal(a.hunt.lasHopTo,452);
  assert.equal(a.hunt.lasEnterTries||0,0);
  assert.deepEqual(a.hunt.lasBranchWps,hop.waypoints);
});

for(const loop of [false,true]) test('450→451 bounds '+(loop?'two-tile oscillation':'stalled movement')+' within 60s',()=>{
  const a=createGate();
  let r;
  for(let i=0;i<120;i++){
    if(loop) a.me.x=32749+(i%2);
    r=a.tick(500);
    assert.ok(!r.arrived && !a.entries.length,'did not change maps');
    if(!r.ok) break;
  }
  assert.equal(r.err,'las-stuck','no progress after 60s');
});

test('450→451 does not spend the stall budget waiting for regions for 20s',()=>{
  const a=createGate();
  a.reg.forEach(r=>{r.ready=false;});
  for(let i=0;i<21;i++){
    const r=a.tick(1000);
    assert.ok(r.ok && !r.arrived,r.msg);
    assert.ok(!a.In.path?.length && !a.entries.length,'unloaded terrain is not navigable');
  }
  a.reg.forEach(r=>{r.ready=true;});
  a.cross();
});

test('stale portal coordinates from another map cannot substitute for the 450 gate',()=>{
  const a=createGate(32766,32849);
  const ctl=a.context.__r0.__L1_toiNavCtl;
  const stale={to:451,x:32767,y:32849,cells:[[32767,32849]]};
  const list=ctl.listPortals;
  ctl.listPortals=()=>({mapId:451,ready:true,portals:[stale]});
  assert.ok(a.tick().ok);
  assert.equal(a.entries.length,0);
  ctl.listPortals=list;
  a.cross();
});

test('an inactive portal control is not counted as a successful enter attempt',()=>{
  const a=createGate(32769,32849);
  const ctl=a.context.__r0.__L1_toiNavCtl;
  const walk=ctl.walkToPortal;
  ctl.walkToPortal=()=>({ok:false, wait:'status'});
  for(let i=0;i<10;i++) assert.ok(a.tick().ok);
  assert.equal(a.hunt.lasEnterTries||0,0);
  assert.equal(a.entries.length,0);
  ctl.walkToPortal=walk;
  a.cross();
});

test('a distant cell attached to the right 1F portal ID cannot move the gate to the actor',()=>{
  const a=createGate();
  const bogus=[a.me.x+1,a.me.y];
  a.live[0]={...gate,cells:[bogus,...gate.cells]};
  assert.ok(a.tick().ok);
  assert.equal(a.entries.length,0);
  a.cross();
  assert.ok(!a.steps.some(p=>p.x===bogus[0] && p.y===bogus[1]));
});

test('conflicting destinations at the same coordinates block entry until the feed agrees',()=>{
  const a=createGate(32769,32849);
  a.live.push({...gate,to:400});
  for(let i=0;i<12;i++) {
    const r=a.tick();
    assert.ok(r.ok && !r.arrived);
    assert.ok(!a.In.path?.length && !a.entries.length);
  }
  a.live.pop();
  a.cross();
});

test('a newly reported exit blocks the next cached step before the next planning tick',()=>{
  const a=createGate();
  assert.ok(a.tick().ok && a.In.path?.length);
  const dir=a.In.path[0],x=a.me.x+u[dir],y=a.me.y+f[dir];
  a.live.push({to:400,x,y,cells:[[x,y]]});
  // The portal list is newer than the terrain mask and the 220ms planner.
  assert.ok(a.tick(80).ok);
  a.advance();
  assert.ok(!a.steps.some(p=>p.x===x && p.y===y));
  a.cross();
});

test('a gate conflict interrupts an already committed path until the conflict clears',()=>{
  const a=createGate();
  assert.ok(a.tick().ok && a.In.path?.length);
  a.live.push({...gate,to:400});
  for(let i=0;i<4;i++){
    assert.ok(a.tick(250).ok);
    a.advance();
    assert.equal(a.steps.length,0,'the old path must stop during a destination conflict');
    assert.equal(a.entries.length,0);
  }
  a.live.pop();
  a.cross();
});

for(const mask of ['unsafeInt','occupiedInt','dynHardInt','dynBlockInt'])
  test('a delayed gate bounce avoids '+mask+' even when the map tile is passable',()=>{
    const a=createGate(gate.x,gate.y);
    // The first non-portal candidate clockwise from north is northeast.
    const blocked=key(gate.x+1,gate.y-1);
    a.masks[mask].add(blocked);
    assert.ok(a.tick().ok);
    assert.ok(a.tick(1000).ok);
    assert.equal(a.entries.length,2);
    assert.ok(a.tick(1100).ok);
    assert.ok(!a.steps.some(p=>key(p.x,p.y)===blocked));
  });

test('an acknowledged gate request is not repeated during 800ms of transition latency',()=>{
  const a=createGate(32769,32849);
  assert.equal(a.tick().ok,true);
  assert.equal(a.entries.length,1);
  for(let i=0;i<10;i++){
    const r=a.tick(80);
    assert.ok(r.ok && !r.arrived);
    assert.equal(a.entries.length,1);
  }
  a.In.mapId=451;
  assert.equal(a.tick(80).arrived,true);
  assert.equal(a.entries.length,1);
});

for(const mode of ['map','regions']) test('a persistent '+mode+' load reports its own timeout after 45s',()=>{
  const a=createGate();
  if(mode==='regions') a.reg.forEach(r=>{r.ready=false;});
  else a.context.zn.ready=false;
  for(let i=0;i<45;i++){
    const r=a.tick(1000);
    assert.ok(r.ok && !r.arrived,r.msg);
    assert.ok(!a.In.path?.length && !a.entries.length);
  }
  const r=a.tick(1200);
  assert.equal(r.err,'las-walk-timeout');
  assert.ok(!a.entries.length);
});

function createDesert(x,y) {
  const a=createGate(x,y,32720,33040);
  a.changeMap(4,x,y,47);
  const c=a.context;
  c.ANT_PORTAL_WALK_TIMEOUT_MS=180000;
  a.desertStep=vm.runInContext([
    section('const ANT_CAVE_HUNT_ENTRIES=', ']);')+']);',
    section('function huntFindAntCaveById(', 'let huntWarpPending=null;'),
    'groupHunt.antEntry=huntFindAntCaveByMap(47);huntStepDesertPortal'
  ].join('\n'),c);
  Object.assign(a.hunt,{stage:'ant-walk',mapId:47});
  return a;
}

test('desert entrance uses the same guarded steps after the 25-tile transfer',()=>{
  const a=createDesert(32844,33197);
  for(let n=0;n<90 && !a.entries.length;n++){
    a.me.walking=false;
    const r=a.desertStep(a.hunt,a.In,a.context.now+=240);
    assert.ok(r.ok && !r.arrived,r.msg);
    if(!a.entries.length)a.advance();
  }
  assert.equal(a.entries.length,1);
  assert.deepEqual([a.entries[0].x,a.entries[0].y],[32839,33172]);
  assert.equal(a.hunt.antEnterTries,1);
  assert.equal(a.hunt.lasStats,undefined);
});

test('desert reconnect preserves the outstanding gate request and its retry window',()=>{
  const a=createDesert(32838,33172);
  const run=ms=>a.groupTick(a.context.now+=ms);
  run(100);
  assert.equal(a.entries.length,1);
  a.In.reconnecting=true;
  run(100);
  a.In.reconnecting=false;
  run(350);
  assert.equal(a.entries.length,1,'reconnect must not send a second gate request');
  assert.equal(a.hunt.antNav.lasStats.entries,1);
  assert.equal(a.hunt.stage,'ant-walk');
  a.In.mapId=47;
  run(100);
  assert.equal(a.hunt.stage,'ant-settle');
  assert.equal(a.entries.length,1);
});

test('group cancel releases the path and subsequent ticks cannot move or enter a portal',()=>{
  const a=createGate();
  const run = () => a.groupTick(a.context.now+=tickMs);
  run();
  assert.ok(a.In.path?.length);
  a.cancel('cancel test');
  a.me.x=gate.x;
  for(let i=0;i<12;i++) run();
  assert.equal(a.hunt.active,false);
  assert.ok(!a.In.path?.length);
  assert.equal(a.entries.length,0);
});

// Interleave four independent clients. Floor landings and response latency are
// synthetic. The branch table, path search, per-tick controller and move checks
// all come from the userscript. A loop ends only after the final map is observed.
const landing = {
  451:[32725,32848],452:[32723,32825],453:[32723,32851],454:[32728,32875],
  455:[32724,32851],456:[32752,32869],457:[32722,32821],460:[32793,32866],
  491:[32777,32806],495:[32753,32757],496:[32802,32815]
};
const runners = [
  ['fast',180,[451,452,453,454,455]],
  ['natural',240,[451,452,453,456]],
  ['relaxed',350,[451,452,453,457,460]],
  ['off',290,[451,491,495,496]]
];

test('observed 450 to 496 landings survive two delayed region loads on a simulated grid',()=>{
  // These are the first coordinates sampled on each map, not a collision
  // map. The simulated paths between them need not match the live route.
  const a=createGate(32746,32844);
  a.hunt.mapId=496;
  const landings=[[451,32726,32848],[491,32682,32742],[495,32723,32861],[496,32791,32815]];
  for(const [i,[map,x,y]] of landings.entries()){
    if(i===2 || i===3){
      a.reg.forEach(r=>{r.ready=false;});
      for(let j=0;j<15;j++){
        assert.equal(a.tick().ok,true);
        assert.equal(a.entries.length,i);
        assert.ok(!a.In.path?.length);
      }
      a.reg.forEach(r=>{r.ready=true;});
    }
    for(let n=0;n<350 && a.entries.length===i;n++){
      const result=a.tick();
      assert.ok(result.ok&&!result.arrived,result.msg);
      if(a.entries.length===i)a.advance();
    }
    assert.equal(a.entries.length,i+1);
    const portal=a.live.find(p=>p.to===map);
    assert.ok(portal?.cells.some(([tx,ty])=>tx===a.entries[i].x&&ty===a.entries[i].y));
    a.changeMap(map,x,y,landings[i+1]?.[0]);
  }
  assert.equal(a.tick().arrived,true);
  assert.equal(a.hunt.lasStats.hops,4);
  assert.equal(a.hunt.lasStats.entries,4);
  assert.ok(a.hunt.lasStats.loads>=2);
});

test('parallel Las journeys retain their own destination across floors, delays and navigation profiles',t=>{
  const laps=process.env.EDISON_NAV_ENDURANCE==='1'?12:1;
  let hops=0,steps=0,actorMs=0;
  for(let lap=0;lap<laps;lap++){
    const clients=runners.map(([profile,pace,route],i)=>{
      const a=createGate(32749-i,32846+((i+lap)%6));
      a.me.stepMs=pace;
      a.hunt.mapId=route.at(-1);
      Object.assign(a.context.__r0.L1_MOD,{squadHumanProfile:profile,squadHumanCmdOn:profile!=='off'});
      return {a,profile,route,pace,index:0,pending:0,done:false};
    });
    for(let turn=0;turn<950 && clients.some(c=>!c.done);turn++){
      for(const role of clients){
        if(role.done)continue;
        const {a,route,pace,profile}=role;
        if(role.pending && --role.pending===0){
          const id=route[role.index++];
          a.changeMap(id,...landing[id],route[role.index]);
          hops++;
        }
        const r=a.tick(pace);
        actorMs+=pace;
        assert.ok(r.ok, profile+' on '+a.In.mapId+' '+r.msg);
        assert.equal(a.context.__r0.L1_MOD.squadHumanProfile,profile);
        if(r.arrived){
          assert.equal(role.index,route.length);
          assert.equal(a.In.mapId,route.at(-1));
          assert.equal(a.entries.length,route.length);
          assert.equal(a.hunt.lasStats.hops,route.length);
          assert.equal(a.hunt.lasStats.entries,route.length);
          role.done=true;
          steps+=a.steps.length;
        }else if(role.pending){
          assert.equal(a.entries.length,role.index+1,'duplicate request while waiting for the next floor');
        }else if(a.entries.length>role.index){
          const e=a.entries[role.index];
          const portal=a.live.find(p=>p.to===route[role.index]);
          assert.ok(portal && portal.cells.some(([x,y])=>x===e.x && y===e.y),
            profile+' used the wrong gate on '+e.map);
          assert.ok(e.distance<=1);
          role.pending=1+((lap+role.index)%3);
        }else a.advance();
      }
    }
    for(const role of clients) assert.ok(role.done,role.profile+' stopped on '+role.a.In.mapId);
    assert.equal(new Set(clients.map(({a})=>a.hunt.lasStats)).size,clients.length);
  }
  assert.equal(hops,laps*18);
  t.diagnostic(laps*4+' simulated journeys, '+hops+' confirmed gates, '+steps+' legal moves, '+
    (actorMs/1000).toFixed(1)+' combined actor-seconds');
});

test('530→536→467→472 Mercenary Training Ground route completes cleanly and skips mob-camped waypoints immediately',()=>{
  const a=createGate(32874,32820,32640,32720);
  let urgentWaferCalls=0;
  a.context.lasCheckMobWaferBoost=(_now,opts)=>{if(opts?.urgent)urgentWaferCalls++;};
  a.changeMap(530,32874,32820,536);
  a.hunt.mapId=472;
  // First verify mob-camped waypoint 1 (32854,32838) is skipped immediately instead of waiting 7.4s.
  a.masks.mobInt=new Set();
  for(let dy=-2;dy<=2;dy++)for(let dx=-2;dx<=2;dx++){
    const k=key(32854+dx,32838+dy);
    a.masks.occupiedInt.add(k);
    a.masks.mobInt.add(k);
    a.masks.mobRiskMap.set(k,9.0);
  }
  a.masks.mobNear=6; a.masks.mobAdj=2;
  a.masks.mobRiskMap.set(key(32874,32820),5.0);
  // Surround actor so breakout returns mob-boxed on wp 0 -> must immediately skip to wp 1 and fire urgent wafer.
  for(let d=0;d<8;d++){
    const k=key(32874+u[d],32820+f[d]);
    a.masks.occupiedInt.add(k); a.masks.mobInt.add(k);
  }
  const r0=a.tick();
  assert.ok(r0.ok);
  assert.equal(a.hunt.lasWpIdx,1,'mob-camped waypoint must be skipped immediately');
  assert.ok(urgentWaferCalls>=1,'urgent wafer boost must trigger under mob surge');

  // Clear the synthetic surround and complete the full 530 → 536 → 467 → 472 journey.
  a.masks.occupiedInt.clear(); a.masks.mobInt.clear(); a.masks.mobRiskMap.clear();
  a.masks.mobNear=0; a.masks.mobAdj=0;
  const legs=[[536,32746,32785],[467,32664,32850],[472,32723,32797]];
  for(const [i,[nextMap,lx,ly]] of legs.entries()){
    for(let n=0;n<360 && a.entries.length===i;n++){
      const r=a.tick();
      assert.ok(r.ok && !r.arrived, r.msg);
      if(a.entries.length===i)a.advance();
    }
    assert.equal(a.entries.length,i+1,'failed to reach portal to '+nextMap);
    const portal=a.live.find(p=>p.to===nextMap);
    assert.ok(portal?.cells.some(([tx,ty])=>tx===a.entries[i].x && ty===a.entries[i].y));
    a.changeMap(nextMap,lx,ly,legs[i+1]?.[0]);
  }
  assert.equal(a.tick().arrived,true);
  assert.equal(a.hunt.lasStats.hops,3);
  assert.equal(a.hunt.lasStats.entries,3);
});

test('swarmed 530 triggers LAS route failover to 267 Black Magic Lab for 472 and restores after cooldown',()=>{
  const a=createGate();
  a.context.huntRawTeleports=()=>[
    {id:269,map:530,cost:5900,name:'格蘭肯神殿'},
    {id:267,map:461,cost:4900,name:'黑魔法研究室'},
    {id:268,map:473,cost:5400,name:'冥法軍訓練場'}
  ];
  a.In.mapId=4; a.In.st={level:80,gold:50000};
  const normal=a.nav.plan(472,a.In);
  assert.equal(normal.ok,true);
  assert.equal(normal.warp.id,269);
  assert.deepEqual([...normal.route.path],[530,536,467,472]);

  // Mark 530 as swarmed/dangerous -> must automatically route via 267 (461→462→463→467→472).
  a.nav.markDanger(530,'lowhp-home',180000,a.context.now);
  assert.equal(a.nav.isDanger(530,a.context.now),true);
  const failover=a.nav.plan(472,a.In);
  assert.equal(failover.ok,true);
  assert.equal(failover.warp.id,267);
  assert.equal(failover.avoidedDanger,true);
  assert.deepEqual([...failover.route.path],[461,462,463,467,472]);
  assert.match(failover.summary,/避開暴走區/);

  // After cooldown expires, fastest 269 route is restored automatically.
  a.context.now+=181000;
  assert.equal(a.nav.isDanger(530,a.context.now),false);
  const restored=a.nav.plan(472,a.In);
  assert.equal(restored.warp.id,269);
});

test('low-HP character returning to town during las-walk does not suicide-rewarp back into the swarm',()=>{
  const a=createGate();
  let warpCalls=0;
  a.context.__r0.__L1_tripWarp=()=>{warpCalls++;return true;};
  a.context.huntStepLasPortal=()=>({ok:false,err:'off-route',rewarp:true,msg:'偏離路線'});
  a.context.huntResolveLasPlan=()=>({ok:true,mode:'warp-450',warp:{id:269,map:530},route:{hops:3}});
  a.In.mapId=4;
  a.In.st={hp:120,maxHp:400}; // 30% HP
  Object.assign(a.hunt,{active:true,stage:'las-walk',mapId:472,start:a.context.now,stageAt:a.context.now});
  a.groupTick(a.context.now+=240);
  assert.equal(warpCalls,0,'must not re-warp at 30% HP');
  assert.equal(a.hunt.active,false);
  assert.equal(a.hunt.lastCode,'lowhp-rewarp-guard');
});

test('groupHunt reviving waits for 75% HP, switches to backup LAS route on 2nd death, and stops on 1st backup death',()=>{
  const a=createGate();
  let reviveCalls=0;
  a.context.edTryReviveNow=()=>{reviveCalls++;return {ok:true};};
  a.context.huntRawTeleports=()=>[
    {id:269,map:530,cost:5900,name:'格蘭肯神殿'},
    {id:267,map:461,cost:4900,name:'黑魔法研究室'}
  ];
  a.context.LAS_GRAPH=a.nav.graph;
  a.context.lasMarkDangerMap=a.nav.markDanger;
  a.context.huntResolveLasPlan=a.nav.plan;
  Object.assign(a.hunt,{
    active:true, stage:'reviving', mapId:472, label:'3F 傭兵訓練場',
    autoRevive:true, reviveCount:0, reviveMax:3, reviveStartAt:a.context.now,
    reviveAliveAt:0, onBackupRoute:false, recentDeaths:[],
    resumeOpts:{mapId:472,autoMode:'none'}
  });
  // Alive in town at 25% HP -> must wait for HP recovery instead of rushing back after 1.2s
  a.In.dead=false; a.me.dead=false; a.In.mapId=4;
  a.In.st={hp:100,maxHp:400,level:80,gold:50000};
  a.groupTick(a.context.now+=240);
  a.groupTick(a.context.now+=3000);
  assert.equal(a.hunt.stage,'reviving','must wait while HP is only 25%');
  assert.match(a.hunt.status,/75%/);

  // 1st death on primary transit map 530 -> enters reviving with 60s rest before retrying primary
  a.hunt.stage='las-walk';
  a.hunt.recentDeaths=[];
  a.hunt.onBackupRoute=false;
  a.In.mapId=530; a.In.dead=true; a.In.st={hp:0,maxHp:400,level:80,gold:50000};
  a.groupTick(a.context.now+=240);
  assert.equal(a.hunt.active,true);
  assert.equal(a.hunt.stage,'reviving');
  assert.equal(a.hunt.reviveRestMs,60000,'1st en-route death must rest 60s before retrying primary');
  assert.equal(a.hunt.onBackupRoute,false);
  // Revives to full HP in town -> still waits for full 60s rest before retrying
  a.In.dead=false; a.me.dead=false; a.In.mapId=4; a.In.st={hp:400,maxHp:400,level:80,gold:50000};
  a.groupTick(a.context.now+=240);
  a.groupTick(a.context.now+=30000);
  assert.equal(a.hunt.stage,'reviving','must keep resting at 30s even at 100% HP');
  assert.match(a.hunt.status,/休息/);

  // 2nd death on primary transit map 530 -> switches to backup route (avoidLasMaps=[530], onBackupRoute=true)
  a.hunt.recentDeaths=[a.context.now-30000];
  a.hunt.stage='las-walk';
  a.In.mapId=530; a.In.dead=true; a.In.st={hp:0,maxHp:400,level:80,gold:50000};
  a.groupTick(a.context.now+=240);
  assert.equal(a.hunt.active,true,'must keep active to revive and take backup route');
  assert.equal(a.hunt.stage,'reviving');
  assert.equal(a.hunt.onBackupRoute,true);
  assert.deepEqual([...a.hunt.resumeOpts.avoidLasMaps],[530]);
  assert.equal(a.hunt.resumeOpts.onBackupRoute,true);
  assert.equal(a.hunt.reviveRestMs,12000,'backup route switch uses short recovery cooldown');

  // 1st death while on backup route -> immediate hard stop + safe town revive
  a.hunt.stage='las-walk';
  a.In.mapId=462; a.In.dead=true; a.In.st={hp:0,maxHp:400,level:80,gold:50000};
  a.groupTick(a.context.now+=240);
  assert.equal(a.hunt.active,false);
  assert.equal(a.hunt.lastCode,'death-loop-stop');
  assert.equal(reviveCalls,1,'still triggers safe town revive before stopping');
});

test('LAS Dijkstra and current hop route around intermediate danger maps inside the graph',()=>{
  const a=createGate();
  a.context.huntRawTeleports=()=>[
    {id:269,map:530,cost:5900,name:'格蘭肯神殿'},
    {id:267,map:461,cost:4900,name:'黑魔法研究室'}
  ];
  a.In.mapId=4;
  a.In.st={hp:400,maxHp:400,level:80,gold:50000};
  // Normally 530→536→467→472. Mark intermediate map 536 (NOT warp 530!) as dangerous.
  a.nav.markDanger(536,'primary-2-deaths',600000,a.context.now);
  const plan=a.nav.plan(472,a.In);
  assert.equal(plan.ok,true);
  assert.equal(plan.avoidedDanger,true);
  assert.ok(!plan.route.path.includes(536),'alternative LAS route must bypass dangerous intermediate map 536');
  assert.equal(plan.warp.id,267,'must switch from 530→536 route to 267 (461→462→463→467→472)');
  // Mid-journey hop while standing on 461 also avoids any marked intermediate danger map
  a.In.mapId=461; a.me.x=32740; a.me.y=32840;
  const hop=a.nav.hop(a.In,472,a.hunt);
  assert.equal(hop.to,462);
});

test('LAS cross-map transit proactively consumes class-matched Stage-2 speed items and respects active buff/priority',()=>{
  const a=createGate();
  const boostSrc=section('const __LAS_HASTE2_IDS=','__r0.__L1_lasPrison=');
  const ctx=a.context;
  const drunk=[];
  let pots=[];
  let buffState={active:false,remSec:null,tracked:true};
  let mobCount=0;
  ctx.autoStatus=()=>{};
  ctx.__r0.G=a.In;
  ctx.__r0.__L1_autoSpellCtl={nearbyMobCount:()=>({count:mobCount})};
  ctx.__r0.__L1_pkCtl={
    buffPotions:()=>pots,
    buffState:()=>buffState,
    drinkBuff:(tplId,name)=>{drunk.push({tplId,name});return{drunk:true,tplId,name,remainCount:9};}
  };
  const checkBoost=vm.runInContext(boostSrc+'\nlasCheckMobWaferBoost',ctx);
  ctx.lasCheckMobWaferBoost=checkBoost;

  // 1) Elf on 530→536 transit with 0 mobs: prefers Elf Wafer over expensive Honor Coin and skips Knight Brave Potion (classOk=false)
  pots=[
    {tplId:40014,rawTid:40014,name:'勇敢藥水',count:10,kind:'haste2',classOk:false},
    {tplId:40733,rawTid:40733,name:'名譽貨幣',count:5,kind:'haste2',classOk:true},
    {tplId:40068,rawTid:40068,name:'精靈餅乾',count:8,kind:'haste2',classOk:true}
  ];
  a.changeMap(530,32874,32820,536);
  a.hunt.mapId=472;
  const r1=a.tick();
  assert.ok(r1.ok);
  assert.equal(drunk.length,1);
  assert.equal(drunk[0].tplId,40068,'must consume Elf Wafer first during LAS transit even with 0 mobs');

  // 2) Already active Stage-2 buff with remSec > 6s -> does not waste another item
  buffState={active:true,remSec:180,tracked:true};
  assert.equal(checkBoost(ctx.now+=15000,{transit:true}),null);
  assert.equal(drunk.length,1);

  // 3) Stage-2 buff expiring (remSec <= 6s) -> Knight drinks Bravery Potion; Ivory Tower variant preferred first
  pots=[
    {tplId:40014,rawTid:40014,name:'勇敢藥水',count:10,kind:'haste2',classOk:true},
    {tplId:49305,rawTid:49305,name:'象牙塔勇敢藥水',count:3,kind:'haste2',classOk:true}
  ];
  buffState={active:true,remSec:5,tracked:true};
  const resKnight=checkBoost(ctx.now+=15000,{transit:true});
  assert.equal(resKnight?.ate,true);
  assert.equal(drunk.at(-1).tplId,49305);

  // 4) Royal drinks Devil's Blood (40031), Dragon Knight drinks Yggdrasil / Tree of Life Fruit (49158)
  buffState={active:false,remSec:null,tracked:true};
  pots=[{tplId:40031,rawTid:40031,name:'惡魔之血',count:4,kind:'haste2',classOk:true}];
  assert.equal(checkBoost(ctx.now+=15000,{transit:true})?.tplId,40031);

  pots=[{tplId:49158,rawTid:49158,name:'生命之樹果實',count:4,kind:'haste2',classOk:true}];
  assert.equal(checkBoost(ctx.now+=15000,{transit:true})?.tplId,49158);

  // 5) Wizard/DarkElf with only Honor Coin (40733) falls back to Honor Coin during transit
  pots=[{tplId:40733,rawTid:40733,name:'名譽貨幣',count:4,kind:'haste2',classOk:true}];
  assert.equal(checkBoost(ctx.now+=15000,{transit:true})?.tplId,40733);

  // 6) Non-transit walk still requires >=4 mobs (or >=3 urgent) so peaceful walks do not waste potions
  mobCount=2;
  assert.equal(checkBoost(ctx.now+=15000,null),null);
  mobCount=4;
  assert.equal(checkBoost(ctx.now+=15000,null)?.ate,true);

  // 7) Desert portal walk (desert=true) does NOT call lasCheckMobWaferBoost
  const d=createDesert(32844,33197);
  let desertBoostCalls=0;
  d.context.lasCheckMobWaferBoost=()=>{desertBoostCalls++;};
  d.desertStep(d.hunt,d.In,d.context.now+=240);
  assert.equal(desertBoostCalls,0,'desert walk must not trigger LAS transit boost');
});

test('LAS transit boost works with locked wafers, map-loading state, female classType>=32, welfare potions, and Stage-1 haste',()=>{
  const normSrc=section('const __scrollNorm=','const __coreZhCmp=');
  const parsedInvSrc=section('let __invSnapRev=-1','let __csUseSkillSeq=0');
  const scrollSrc=section('const __scrollHardExcludeRe=','const __listAttackScrolls=');
  const pkBuffSrc=section('const __pkBuffClassRules=','const __pkMapleMap=');
  const lasWaferSrc=section('const __LAS_HASTE2_IDS=','__r0.__L1_lasPrison=');

  const used=[];
  const logs=[];
  const ctx=vm.createContext({
    console,Date,Math,Set,Map,Number,String,Array,Object,RegExp,
    performance:{now:()=>50000},setTimeout:()=>0,
    __r0:{G:null,L1_MOD:{}},__invRev:1,L:49900,
    W:new Map([[9001,40068],[9002,40018],[9003,40014],[9004,49304]]),
    S:new Set([9001,9002,9004]), // ALL locked!
    s:(x)=>({'$110':'精靈餅乾','$1652':'強化 綠色藥水','$943':'勇敢藥水','$7735':'福利森林藥水'}[x]||x),
    M:(raw)=>({it:raw,id:raw.id,nid:raw.name,base:({'$110':'精靈餅乾','$1652':'強化 綠色藥水','$943':'勇敢藥水','$7735':'福利森林藥水'}[raw.name]||raw.name),full:({'$110':'精靈餅乾','$1652':'強化 綠色藥水','$943':'勇敢藥水','$7735':'福利森林藥水'}[raw.name]||raw.name),count:raw.count,tpl:{id:({9001:40068,9002:40018,9003:40014,9004:49304})[raw.id],type:'potion'},equipped:false,cat:'道具',identified:true,bless:1}),
    In:{
      inWorld:true,me:{id:1001,x:32800,y:32800,dead:false,act:''},myId:1001,
      dead:false,reconnecting:false,autoOn:false,mapId:530,
      st:{type:34,hp:1000,maxHp:1000}, // Female Elf (32 + 2)
      effectIds:new Set([3,21,26,48,156]), // NO haste1 (1001) and NO haste2 (1016)
      effRaw:{at:50000,list:[{id:3,sec:600},{id:48,sec:600}]},
      hasteSt:0,
      inv:new Map([
        [9001,{id:9001,name:'$110',count:5,useType:0,identified:true,bless:1}],
        [9002,{id:9002,name:'$1652',count:10,useType:0,identified:true,bless:1}],
        [9003,{id:9003,name:'$943',count:5,useType:0,identified:true,bless:1}],
      ])
    },
    zn:{ready:false}, // map still loading!
    yc:()=>false,
    __lv:{En:{useItem:(id)=>used.push(id)},so:[]},
    __soIndex:()=>({byNormName:new Map(),bySid:new Map(),targetList:[]}),
    __scrollSidFromTid:()=>0,__scrollSidMap:{},
    __edisonEffInfo:()=>null,
    autoStatus:()=>{},
    anomalyLogAdd:(cat,title,msg)=>logs.push({cat,title,msg})
  });
  ctx.__r0.G=ctx.In;
  vm.runInContext(
    normSrc+'\n'+parsedInvSrc+'\n'+scrollSrc+'\n'+pkBuffSrc+'\n'+lasWaferSrc+
    '\n__r0.__L1_pkCtl={buffPotions:__pkBuffList,buffState:__pkBuffActiveState,drinkBuff:__pkBuffDrink};\n__r0._lasCheck=lasCheckMobWaferBoost;\n__r0._rt=__lasWaferRt;',
    ctx
  );

  // 1) Locked 精靈餅乾 + locked 強化綠色藥水 + female Elf (type=34) + map still loading (zn.ready=false)
  const r1=ctx.__r0._lasCheck(100000,{transit:true});
  assert.equal(r1?.ate,true,'must consume locked Elven Wafer even while map is loading for female Elf');
  assert.equal(r1?.tplId,40068);
  assert.deepEqual(used,[9002,9001],'must drink locked Stage-1 green potion AND locked Stage-2 Elven Wafer');
  assert.ok(ctx.__r0._rt.lastBanner.includes('精靈餅乾'));

  // 2) Welfare Forest Potion (49304, locked) takes priority over normal Elven Wafer (40068)
  used.length=0;
  ctx.In.inv.set(9004,{id:9004,name:'$7735',count:3,useType:0,identified:true,bless:1});
  ctx.In.hasteSt=1;
  ctx.__invRev++;
  const r2=ctx.__r0._lasCheck(106000,{transit:true});
  assert.equal(r2?.ate,true);
  assert.equal(r2?.tplId,49304,'must prioritize welfare forest potion 49304');
  assert.deepEqual(used,[9004]);

  // 3) Empty Stage-2 bag logs warning cleanly and sets lastSkipReason='no-stage2'
  used.length=0;
  ctx.In.inv.delete(9001);
  ctx.In.inv.delete(9004);
  ctx.__invRev++;
  const r3=ctx.__r0._lasCheck(112000,{transit:true});
  assert.equal(r3,null);
  assert.equal(ctx.__r0._rt.lastSkipReason,'no-stage2');
  assert.ok(logs.some(l=>l.title==='跨圖缺少二段加速'));
});

test('map 450 respawn pile (32744,32818) surrounded by PCs, pets, dolls and nearby mobs escapes cleanly under LAS phasePc',()=>{
  // 1) Verify __autoBuildMasks skips magic dolls, separates pets/summons into soft petInt, and exports phasePc
  const maskScript = new vm.Script(section('let __autoMaskCache=', ';;try{__r0.__L1_autoWalkAdjacent=') + ';__autoBuildMasks()');
  const me = { x:32744, y:32818 };
  const pc1 = { x:32744, y:32819, isPc:true };
  const pet1 = { x:32745, y:32819, master:'彳彳' };
  const doll1 = { x:32743, y:32819, isDoll:true };
  const mob1 = { x:32746, y:32818 };
  const mCtx = {
    In:{ me, mapId:450, objs:new Map([[1,me],[2,pc1],[3,pet1],[4,doll1],[5,mob1]]) },
    __r0:{ L1_MOD:{ autoAvoidPortalOn:false }, __L1_lasPhasePcForce:true, __L1_pkCtl:{ isMobTarget:o=>o===mob1, isBoss:()=>false } },
    performance:{ now:()=>200 },
    __navCollectDynBlocks:()=>({ dynBlockInt:new Set(), dynHardInt:new Set() }),
    __emptyIntSet:new Set()
  };
  const built = maskScript.runInNewContext(mCtx);
  assert.equal(built.phasePc, true, 'LAS force phasePc must propagate to masks.phasePc');
  assert.ok(built.spotPcInt.has(key(32744,32819)), 'PC stays tracked in spotPcInt for soft avoidance');
  assert.ok(!built.occupiedInt.has(key(32744,32819)), 'PC must not hard-block occupiedInt under phasePc');
  assert.ok(built.petInt.has(key(32745,32819)) && !built.occupiedInt.has(key(32745,32819)), 'pet/summon goes to soft petInt, never hard occupiedInt');
  assert.ok(!built.occupiedInt.has(key(32743,32819)) && !built.petInt.has(key(32743,32819)), 'magic doll never blocks movement');
  assert.ok(built.occupiedInt.has(key(32746,32818)) && built.mobInt.has(key(32746,32818)), 'real monsters remain hard-blocked');

  // 2) Full 450→451 run from respawn tile (32744,32818) completely ringed by 27 PCs & 57 pets + 2 nearby mobs
  const a = createGate(32744, 32818);
  a.masks.spotPcInt = new Set();
  a.masks.petInt = new Set();
  a.masks.mobInt = new Set();
  a.masks.phasePc = true;
  // Surround (32744,32818) with a 3-ring wall of PCs and pets
  for (let dy=-2; dy<=2; dy++) for (let dx=-2; dx<=2; dx++) {
    if (!dx && !dy) continue;
    const k = key(32744+dx, 32818+dy);
    a.masks.spotPcInt.add(k);
    a.masks.petInt.add(k);
  }
  // Place 2 real mobs 2 tiles away (matches live snapshot pc=27 mob=2)
  for (const [mx,my] of [[32746,32818],[32742,32818]]) {
    const mk = key(mx, my);
    a.masks.occupiedInt.add(mk);
    a.masks.mobInt.add(mk);
    a.masks.mobRiskMap.set(mk, 4.5);
  }
  a.masks.mobNear = 2; a.masks.mobAdj = 2;
  a.cross(260);
  assert.ok(a.steps.length >= 25, 'must walk out of crowded (32744,32818) and enter 451');
  assert.equal(a.hunt.lasStats.yields, 0, 'phasePc must never deadlock in yield-traffic');
  assert.ok(!a.steps.some(p=>key(p.x,p.y)===key(32746,32818) || key(p.x,p.y)===key(32742,32818)),
    'still avoids real monsters while phasing through PCs and pets');

  // 3) Without phasePc, 8-way wall/NPC surround with ZERO adjacent mobs must NOT falsely report mob-boxed
  const b = createGate(32744, 32818);
  b.masks.spotPcInt = new Set();
  b.masks.mobInt = new Set();
  b.masks.phasePc = false;
  for (let d=0; d<8; d++) b.masks.occupiedInt.add(key(32744+u[d], 32818+f[d]));
  // Mobs exist 4 tiles away (mobNear=2, mobAdj=0) -> not actually mob-boxed
  b.masks.mobInt.add(key(32748, 32818));
  b.masks.mobNear = 2; b.masks.mobAdj = 0;
  const r = b.context.__r0.__L1_mapNavCtl.spotWalk(32748, 32848, { radius:2, run:'no-false-box', allowBreakout:true });
  assert.equal(r.ok, false);
  assert.equal(r.wait, 'no-path', 'must report no-path rather than false mob-boxed when 0 mobs are adjacent');
});
