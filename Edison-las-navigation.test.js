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
  '({step:huntStepLasPortal,hop:huntLasCurrentHop,graph:LAS_GRAPH,wide:__mmWideWalk,portal:__toiWalkToPortal,',
  '  side:__navSideStep,wall:__navWallSlide,list:__toiListPortals,regionReadyAt:__mmRegionReadyAt,mem:__navMem})'
].join('\n'));

const gate = { x:32770, y:32849, to:451, cells:[[32770,32849],[32770,32848],[32770,32850]] };
const wrong = { x:32655, y:32853, to:400, cells:[[32655,32853]] };
const delta = (p,x,y) => Math.max(Math.abs(p.x-x),Math.abs(p.y-y));
const tickMs = 240;

function createGate(x = 32749, y = 32849) {
  const env = setup(256);
  const { context:c, In:g, masks, walls, hunt:st } = env;
  const me = g.me;
  const entries = [], steps = [], live = [gate,wrong];
  let walkingMap=450, expectedExit=451;
  const ox = 32640, oy = 32720;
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
    for(const [to,px,py,cells] of nav.graph[mapId]){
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
