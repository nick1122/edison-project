'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const source = fs.readFileSync(path.join(__dirname, 'Edison修改器-latest.user.js'), 'utf8');
const entries = source.match(/const ANT_CAVE_HUNT_ENTRIES=Object\.freeze\(\[.*?\]\);/);
assert.ok(entries);
const start = source.indexOf('function huntFindAntCaveById(');
const end = source.indexOf('function huntStepDesertPortal(', start);
assert.ok(start >= 0 && end > start);

function fixture() {
  const G = {inWorld:true, mapId:4, me:{x:33441,y:32798}, st:{gold:100,level:15}};
  const gate = {id:425,map:4,x:32844,y:33197,cost:1000};
  const cheap = {id:408,map:4,x:32790,y:33170,cost:100};
  const catalog = [gate,cheap];
  const st = {stage:'ant-warp', stageAt:1000, mapId:47, warpId:408, warpTx:cheap.x, warpTy:cheap.y,
    fromMap:4, fromX:G.me.x, fromY:G.me.y};
  const sent = [], cancelled = [];
  const context = vm.createContext({
    huntRawTeleports:()=>catalog, HUNT_WARP_WAIT_MS:20000, groupHunt:st,
    __r0:{__L1_tripWarp(id){sent.push(id);return true;}},
    groupHuntCancel(msg,silent,ack,code){cancelled.push(code);}
  });
  vm.runInContext(entries[0]+'\n'+source.slice(start,end),context);
  st.antEntry = context.huntFindAntCaveByMap(47);
  return {G, gate, cheap, catalog, st, sent,cancelled,
    plan:(id=47)=>context.huntResolveAntPlan(id,G), tick:now=>context.groupHuntAntWarpTick(G,now)};
}

test('desert routing ranks valid affordable landings before distance',()=>{
  const {G,gate,cheap,catalog,plan} = fixture();
  catalog.push({id:99,map:4,x:32840,y:33171,lv:60,cost:0},
    {id:87,map:4,x:null,y:null,cost:0},{id:90,map:4,x:32840,y:33171,need:true},
    {id:92047,map:47,antPortal:true},{id:18,map:47,cost:5000});
  assert.equal(plan(92047).warp,cheap);
  G.st.gold=1000;
  assert.equal(plan().warp,gate);
  catalog.push({id:11,map:47,cost:1000});
  assert.equal(plan().mode,'direct-warp');
  assert.equal(plan().warp.id,11);
  G.me={x:32844,y:33197};
  assert.equal(plan().mode,'walk-portal');
  assert.equal(plan().walkDist,25);
  G.mapId=47;
  assert.equal(plan().mode,'arrived');
});

test('a distant same-map character cannot start a 602-cell walk or fund an unrelated warp',()=>{
  const {G,catalog,plan} = fixture();
  G.st.gold=0;
  assert.equal(plan().err,'no-gold');
  catalog.splice(0,catalog.length,{id:420,map:4,x:33434,y:32802,cost:10},{id:421,map:4,x:null,y:33198});
  assert.equal(plan().err,'no-warp');
  catalog.length=0;
  assert.equal(plan().err,'no-warp');
  G.me={x:32844,y:33197};
  assert.equal(plan().mode,'walk-portal');
});

test('only explicit cost and balance data support an insufficient gold diagnosis',()=>{
  const {G,gate,catalog,plan} = fixture();
  catalog.length=1;
  for(const value of [null,undefined,'',false,NaN,-1]) {
    G.st.gold=value;
    assert.notEqual(plan().err,'no-gold');
  }
  G.st.gold=0;
  gate.cost=undefined;
  assert.notEqual(plan().err,'no-gold');
  gate.cost='1000';
  assert.equal(plan().err,'no-gold');
  gate.lv=40;
  assert.equal(plan().err,'low-level');
});

test('group desert transfer with no landing evidence does not resend or infer a failed payment',()=>{
  const {G,sent,cancelled,tick} = fixture();
  G.st.gold=0;
  for(const now of [1300,8100,11000,20999])tick(now);
  assert.deepEqual(sent,[]);
  assert.deepEqual(cancelled,[]);
  tick(21001);
  assert.deepEqual(cancelled,['ant-warp-timeout']);
  assert.deepEqual(sent,[]);
});

test('only the unsent deferred desert request can issue once, after revalidation',()=>{
  const {st,sent,tick} = fixture();
  st.antWarpPending=true;
  tick(1800);
  tick(12000);
  assert.deepEqual(sent,[408]);
  assert.equal(st.antWarpPending,false);
  const b=fixture();
  b.st.antWarpPending=true;
  b.G.st.gold=1;
  b.tick(1800);
  assert.deepEqual(b.cancelled,['no-gold']);
  assert.deepEqual(b.sent,[]);
  const c=fixture();
  c.st.antWarpPending=true;
  c.cheap.x++;
  c.tick(1800);
  assert.deepEqual(c.cancelled,['ant-warp-changed']);
  assert.deepEqual(c.sent,[]);
});

test('unrelated same-map displacement cannot acknowledge a landing, stable gate proximity can',()=>{
  const {G,st,sent,tick} = fixture();
  G.me.x-=40;
  tick(1300);
  tick(1800);
  assert.equal(st.stage,'ant-warp');
  G.me={x:32844,y:33197};
  tick(2200);
  tick(2400);
  assert.equal(st.stage,'ant-warp');
  tick(2800);
  assert.equal(st.stage,'ant-walk');
  assert.equal(st.antStuckCount,0);
  assert.deepEqual(sent,[]);
  const b=fixture();
  b.G.mapId=47;
  b.tick(1450);
  assert.equal(b.st.stage,'ant-settle');
  assert.deepEqual(b.sent,[]);
});
