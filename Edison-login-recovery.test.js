'use strict';

// Execute the actual browser state machine with a simulated game, time and
// panel. No network, browser storage or real account data is used.
const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const source = readFileSync(join(__dirname, 'Edison修改器-latest.user.js'), 'utf8');
function cut(a,b) {
  const i = source.indexOf(a), j = source.indexOf(b, i + a.length);
  assert.ok(i >= 0 && j > i, a);
  return source.slice(i,j);
}
const script = new vm.Script([
  cut('const LOGIN_TRANSIENT_CODES=', 'const loginDomFillState='),
  cut('function loginBackoffMs(', '__r0.__L1_loginSeenAccount='),
  cut('function loginEffectiveAutoOn(', '(()=>{try{const h=String(location.hash'),
  cut("__edOn(window,'online',()=>{if(!loginEffectiveAutoOn", 'function loginReadInputs('),
  cut('function loginRecoveryCommandBlock(', 'function createPanel('),
  "function run(pl){const act='login-control',cid='test';",
  cut("if(act==='login-control'){try{const c=", 'return false;};if(__monDelayMs'),
  '}',
  '({flow:loginFlow,tick:loginTick,stage:loginComputeStage,run})'
].join('\n'));
function fixture() {
  let time = 1900000000000;
  const st = {screen:'game', inWorld:true, hasMe:true, hasConn:true, currentChar:'A', account:'test', chars:[]};
  const c = {loginAccount:'test',loginAutoOn:true, loginCharName:'A', loginWatchdogOn:true, squadRole:'off'};
  const pin = {acct:'test',charName:'A',slot:1,hasSlot:true};
  const events = {}, calls = [], acks = [], no = () => {};
  const ctl = {
    state: () => st, clearFlags: no, checkAlive: () => calls.push('check'),
    kickRelog: () => { calls.push('wake'); return {ok:true}; },
    forceReconnect: hard => { calls.push(hard ? 'reset' : 'soft'); return true; },
    enter: (slot,name) => { calls.push(['enter',slot,name]); return {ok:true,slot,name}; },
    login: () => { calls.push('submit'); return true; }
  };
  const ctx = {
    Date: {now:()=>time}, document: {hidden:true,getElementById:no}, window:{}, navigator:{onLine:true},
    __edOn: (_,evt,fn) => { events[evt] = fn; }, setTimeout:no, __serverHostKey:'s2',squadTabId:'tab',
    __r0: {G:st,L1_MOD:c,__L1_loginCtl:ctl}, loginIsSharedProfile:()=>false, loginReadTabPin:()=>pin,
    loginWriteTabPin:no, loginPatchTabPin:no, loginResetDomTouch:no, loginFillGameForm:no,
    loginRefreshUI:no, loginResolveTabAccount:()=>({account:pin.acct}), loginLookupSavedPasswordForAcct:()=>'',
    cleanProfileName:x=>String(x||'').trim(), checkCharacterProfileAutoSwitch:no,
    uiEl:no, uiActiveEl:no, anomalyLogAdd:no, saveSettings:no, profileStore:{}, loginPassword:'mock',
    myAutoOn:false, pk:{enabled:false}, squad:{active:false}, squadClearRush:no, squadClearFollowAll:no,
    monitorSendControlAck:(id,act,ok,detail)=>acks.push({ok,detail}), clamp:n=>n
  };
  const api = script.runInNewContext(ctx);
  return {...api,st,c,pin,ctl,calls,events,acks,ctx,now:()=>time,step:ms=>{time+=ms;api.tick();}};
}

test('one 45s watchdog covers retained world, lost socket and pending native token', () => {
  for (const state of [{reconnecting:true},{relogWanted:true},{hasConn:false,linkState:'down'}]) {
    const f=fixture();
    f.tick();
    Object.assign(f.st,state);
    f.tick();
    assert.equal(f.stage(f.st),'reconnecting');
    f.step(44999);
    assert.ok(!f.calls.includes('reset'));
    f.step(1);
    f.step(60000);
    assert.deepEqual(f.calls.filter(x=>x==='reset'||x==='submit'),['reset']);
    Object.assign(f.st,{reconnecting:false,relogWanted:false,hasConn:true});
    f.step(50);
    f.step(1000);
    assert.equal(f.flow.totalRecoveries,1);
  }
});

test('the native timer carries across loss of world and full recovery is counted once', () => {
  const f=fixture();
  f.tick();
  f.st.reconnecting=true;
  f.tick();
  Object.assign(f.st,{inWorld:false,hasMe:false,relogWanted:true});
  f.step(25000);
  f.step(20000);
  assert.equal(f.calls.at(-1),'reset');
  Object.assign(f.st,{inWorld:true,hasMe:true,reconnecting:false,relogWanted:false});
  f.step(5000);
  assert.equal(f.flow.totalRecoveries,1);
});

test('queue and offline periods suspend the deadline and never cause a replay', () => {
  const f=fixture();
  f.st.reconnecting=true;
  f.tick();
  f.st.queued=true;
  f.calls.length=0;
  f.step(60000);
  assert.equal(f.stage(f.st),'queued');
  f.st.queued=false;
  f.ctx.navigator.onLine=false;
  f.step(60000);
  assert.deepEqual(f.calls,[]);
  f.ctx.navigator.onLine=true;
  f.step(50);
  f.step(44000);
  assert.ok(!f.calls.includes('reset'));
  f.step(1000);
  assert.equal(f.calls.at(-1),'reset');
});

test('manual logout, kick, rejected login, PK and disabled auto prevent native and silent resets', () => {
  for(const pause of [
    f=>{f.flow.manualPause=true;}, f=>{f.flow.blocked=true;}, f=>{f.flow.kickedStop=true;},
    f=>{f.ctx.pk.enabled=true;}, f=>{f.c.loginAutoOn=false;}
  ]){
    const f=fixture();
    f.tick();
    pause(f);
    f.st.rxAgeMs=55000;
    f.step(60000);
    f.st.reconnecting=true;
    f.tick();
    f.step(60000);
    assert.deepEqual(f.calls,[]);
  }
});

test('no hard reset without existing credentials or when watchdog is off', () => {
  for (const disable of [f=>{f.ctx.loginPassword='';},f=>{f.c.loginWatchdogOn=false;}]){
    const f=fixture();
    disable(f);
    f.st.reconnecting=true;
    f.tick();
    f.step(90000);
    assert.ok(!f.calls.includes('reset'));
  }
  const f=fixture();
  f.ctx.loginPassword='';
  Object.assign(f.st,{screen:'login',inWorld:false,hasMe:false});
  f.tick();
  f.step(60000);
  assert.deepEqual(f.calls,[]);
});

test('a paused logout cannot resume pending AUTO on an old in-world frame', () => {
  const f=fixture();
  f.tick();
  f.c.loginPostAuto='edison';
  f.flow.manualPause=true;
  f.flow.autoStartPending=true;
  f.step(20000);
  assert.equal(f.flow.autoStartPending,false);
  assert.deepEqual(f.calls,[]);
});

test('an online event cannot truncate a cooldown and rejected handoffs are rate limited', () => {
  const f=fixture();
  Object.assign(f.st,{screen:'login',inWorld:false,hasMe:false});
  f.ctl.login=()=>{f.calls.push('submit');return false;};
  f.flow.retryAfter=f.now()+30000;
  f.events.online();
  f.step(29999);
  assert.deepEqual(f.calls,[]);
  f.step(1);
  for(let i=0;i<12;i++)f.step(300);
  assert.deepEqual(f.calls,['submit']);
  f.step(400);
  assert.deepEqual(f.calls,['submit','submit']);
});

test('selection follows the character name and never falls back to an occupied slot', () => {
  for (const which of ['missing','moved','ambiguous','normalized duplicate','account mismatch']){
    const f=fixture();
    Object.assign(f.st,{screen:'select',selectReady:true,inWorld:false,hasMe:false,chars:[{slot:1,name:'other'}]});
    if(which!=='missing')f.st.chars.push({slot:2,name:'A'});
    if(which==='ambiguous')f.st.chars.push({slot:3,name:'A'});
    if(which==='normalized duplicate')f.st.chars[0].name='ａ';
    if(which==='account mismatch')f.st.account='other';
    f.tick();
    f.step(300);
    f.step(9000);
    assert.deepEqual(f.calls,which==='moved'?[['enter',2,'A']]:[]);
    assert.equal(f.flow.blocked,which!=='moved');
  }
});

test('slot-only selection waits out a reset and does not repeat within ten seconds', () => {
  const f=fixture();
  f.c.loginCharName=f.pin.charName='';
  Object.assign(f.st,{screen:'select',selectReady:true,inWorld:false,hasMe:false,chars:[{slot:1,name:'B'}]});
  f.flow.retryAfter=f.now()+8000;
  f.tick();
  f.step(7900);
  assert.deepEqual(f.calls,[]);
  f.step(100);
  f.step(250);
  f.step(9999);
  assert.deepEqual(f.calls,[['enter',1,'B']]);
});

test('delayed auto recovery checks identity and state before entering a login-control handler', () => {
  const cmd={sub:'retry-now',autoRecovery:true,account:'test',charName:'A',targetTabId:'tab',server:'s2'};
  for(const invalid of [
    {server:'s3'}, {targetTabId:'elsewhere'}, {account:'another'}, {charName:'other'}, {forceSwitch:true},
    f=>{f.flow.manualPause=true;}, f=>{f.flow.loginSentAt=f.now();}, f=>{f.st.reconnecting=true;},
    f=>{f.st.queued=true;}, f=>{f.ctx.pk.enabled=true;}, f=>{f.c.loginAutoOn=false;},
    f=>{f.st.inWorld=true;}, f=>{f.flow.blocked=true;}, f=>{f.flow.retryAfter=f.now()+1000;}
  ]){
    const f=fixture();
    Object.assign(f.st,{screen:'login',inWorld:false,hasMe:false});
    if(typeof invalid==='function')invalid(f);
    assert.equal(f.run({...cmd,...invalid}),false);
    assert.equal(f.acks[0].ok,false);
    assert.deepEqual(f.calls,[]);
  }
  const f=fixture();
  Object.assign(f.st,{screen:'login',inWorld:false,hasMe:false});
  f.c.loginAutoOn=false;
  f.pin.auto=true;
  assert.equal(f.run({...cmd,sub:'apply-login'}),true);
  assert.equal(f.run({...cmd,sub:'apply-login'}),false);
  assert.deepEqual(f.calls,['submit']);
});
