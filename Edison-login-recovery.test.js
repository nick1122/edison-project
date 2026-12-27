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
  '({flow:loginFlow,tick:loginTick,stage:loginComputeStage,run,ready:loginReloadState})'
].join('\n'));
const bridge = new vm.Script([
  'const In=__r0.G, bo=In, zn={ready:true}, __lgNorm=v=>String(v||"").normalize("NFKC").trim().toLocaleLowerCase();',
  'let __lgQueuePos=-1,__lgQueueAt=0,__lgMaint=false,__lgKickedAt=0,__lgLastMsg="",__lgLastMsgAt=0;',
  'const __lgReadRelinkQueue=()=>"";',
  cut('const __lgCanEnter=', '};}catch(_){};try{__r0.G=In;'),
  '};'
].join('\n'));
const getter = new vm.Script('({' + cut('get nativeEnter(){', ',get so(){') + '})');
function attach(f,fresh=true) {
  Object.assign(f.st,{screen:'select',inWorld:false,hasMe:false,acct:'test',reconnecting:true,relogWanted:true});
  const lv={relogIdx:1,En:{},Ln:{},qn:1,Dn:[{name:'A'}],relogCancel:()=>f.calls.push('cancel')};
  if(fresh){
    // The injected module has its own lexical scope. The outer script must
    // call the getter, not a free variable with the same name.
    const mod=getter.runInNewContext({__edisonNativeEnter:target=>f.calls.push(['enter',target.name])});
    Object.defineProperty(lv,'nativeEnter',Object.getOwnPropertyDescriptor(mod,'nativeEnter'));
  }
  Object.assign(f.ctx,{__lv:lv,performance:{now:f.now},Js:()=>f.calls.push('submit')});
  bridge.runInContext(f.ctx);
  return lv;
}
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

test('real native bridge hands stale reconnect flags to a live selector or login screen', () => {
  for(const screen of ['select','login']){
    const f=fixture(), lv=attach(f);
    f.st.screen=screen;
    f.flow.reconnResetAt=f.now()-20000;
    const state=f.ctx.__r0.__L1_loginCtl.state();
    assert.equal(state.enterCap,true);
    assert.equal(f.stage(state),screen==='select'?'char-select':'login-screen');
    f.tick();
    f.step(1500);
    f.step(100);
    assert.deepEqual(f.calls,['cancel',screen==='select'?['enter','A']:'submit']);
    assert.equal(f.st.reconnecting,false);
    assert.equal(lv.relogIdx,-1);
    assert.equal(f.flow.reconnResetAt,0);
  }
});

test('hot attach on an older core leaves selection alone without reload or missing-symbol errors', () => {
  const f=fixture();
  attach(f,false);
  f.tick();
  for(let i=0;i<6;i++)f.step(11000);
  assert.match(f.flow.status,/需重新整理/);
  assert.equal(f.flow.charAttempts,0);
  assert.deepEqual(f.calls,[]);
});

test('game with a stale roster is not a selector and a synchronous close still ends the broken link', () => {
  for(const transition of [true,false]){
    const f=fixture(), lv=attach(f);
    f.st.screen='game';
    lv.Ln.close=()=>{f.calls.push('close');lv.En=null;if(transition)f.st.screen='login';};
    lv.Ln.onEnd=()=>{f.calls.push('end');f.st.screen='login';};
    f.tick();
    f.step(45000);
    assert.deepEqual(f.calls.filter(v=>v!=='wake'),transition?['close']:['close','end']);
    f.step(3100);
    f.step(1300);
    assert.equal(f.calls.at(-1),'submit');
  }
});

function stuck(){
  const f=fixture();
  Object.assign(f.st,{inWorld:false,hasMe:false,hasConn:false,enterCap:true,reconnecting:true,chars:[{name:'A',slot:1}]});
  f.c.loginRemember=true;
  const storage=new Map();
  Object.assign(f.ctx,{
    __hasGmStorage:true,__installSecret:'installation',INSTALL_SECRET_GM_KEY:'key',GM_getValue:()=> 'installation',
    loginSecretProfKey:()=> 'profile',readGmSecretMap:()=>({test:'mock'}),readGmProfileSecretMap:()=>({}),
    readSessionSecretStore:()=>({map:{test:'mock'},profMap:{}}),
    sessionStorage:{getItem:k=>storage.get(k)??null,setItem:(k,v)=>storage.set(k,v)},
    location:{reload:()=>f.calls.push('reload')}
  });
  f.flow.reconnResetAt=f.now();
  return f;
}
test('recovery reports only flags and requires a restorable, explicitly bound account', () => {
  const f=stuck();
  const flags=()=>JSON.parse(JSON.stringify(f.ready(f.st,f.c)));
  assert.deepEqual(flags(),{loginReloadReady:true,loginSessionReady:true});
  f.ctx.GM_getValue=()=> 'other';
  assert.deepEqual(flags(),{loginReloadReady:true,loginSessionReady:false});
  f.ctx.readGmSecretMap=()=>({another:'mock'});
  f.ctx.readGmProfileSecretMap=()=>({profile:{a:'',p:'mock'}});
  assert.deepEqual(flags(),{loginReloadReady:false,loginSessionReady:false});
  f.ctx.GM_getValue=()=> 'installation';
  f.ctx.readSessionSecretStore=()=>({map:{},profMap:{profile:{a:'other',p:'mock'}},def:'mock'});
  assert.deepEqual(flags(),{loginReloadReady:false,loginSessionReady:false});
  f.ctx.readSessionSecretStore=()=>({map:{},profMap:{profile:{a:'test',p:'mock'}}});
  assert.deepEqual(flags(),{loginReloadReady:false,loginSessionReady:true});
  f.ctx.loginIsSharedProfile=()=>true;
  assert.deepEqual(flags(),{loginReloadReady:false,loginSessionReady:false});
});

test('one settled reload is limited to a new core with a verified restore path, survives reinitialization', () => {
  const f=stuck();
  f.step(14999);
  assert.deepEqual(f.calls,[]);
  f.step(1);
  f.step(5000);
  assert.deepEqual(f.calls,['reload']);
  const next=stuck();
  next.ctx.sessionStorage=f.ctx.sessionStorage;
  next.step(60000);
  assert.deepEqual(next.calls,[]);
  const sessionOnly=stuck();
  sessionOnly.c.loginRemember=false;
  sessionOnly.step(15000);
  assert.deepEqual(sessionOnly.calls,['reload']);
});

test('no reload for uncertain identity, live links, queues, PK, safety stops or failed marker writes', () => {
  for(const prevent of [
    f=>{f.st.enterCap=false;},f=>{f.c.loginWatchdogOn=false;},f=>{f.c.loginAutoOn=false;},
    f=>{f.st.inWorld=true;},f=>{f.st.hasConn=true;},f=>{f.ctx.pk.enabled=true;},
    f=>{f.flow.manualPause=true;},f=>{f.flow.kickedStop=true;},f=>{f.flow.blocked=true;},
    f=>{f.st.queued=true;},f=>{f.st.linkLimit=true;},f=>{f.st.linkFull=true;},
    f=>{f.flow.retryAfter=f.now()+90000;},f=>{f.st.chars=[{name:'other'}];},
    f=>{f.pin.acct='other';},f=>{f.ctx.loginPassword='mismatch';},
    f=>{f.ctx.sessionStorage.setItem=()=>{};},f=>{f.ctx.sessionStorage.setItem=()=>{throw Error('denied');};}
  ]){
    const f=stuck();
    prevent(f);
    f.step(16000);
    assert.ok(!f.calls.includes('reload'),String(prevent));
  }
});

function legacySelection(){
  const f=stuck();
  Object.assign(f.st,{screen:'select',hasConn:true,reconnecting:false,selectReady:true,enterCap:false});
  f.c.loginRemember=false;
  return f;
}
test('old core selection: verify the same active identity for 15 seconds, then reload once',()=>{
  const f=legacySelection();
  f.tick(); f.step(9000); f.step(5999);
  assert.deepEqual(f.calls,[]);
  f.step(1); f.step(4000);
  assert.deepEqual(f.calls,['reload']);
  const next=legacySelection();
  next.ctx.sessionStorage=f.ctx.sessionStorage;
  next.tick();next.step(8000);next.step(8000);
  assert.deepEqual(next.calls,[]);
});
test('legacy migration cannot cross an account, interrupted selection or a login safety stop',()=>{
  for(const prevent of [
    f=>f.st.account='',f=>f.st.chars.push({name:'A'}),f=>f.st.chars[0].name='B',
    f=>f.pin.acct='other',f=>f.st.queuePaused=true,f=>f.st.linkMaint=true,
    f=>f.ctx.loginPassword='',f=>f.c.loginWatchdogOn=false,f=>f.ctx.pk.enabled=true,
    f=>f.flow.manualPause=true,f=>f.st.linkDup=true,f=>f.flow.kickedStop=true,
    f=>f.ctx.readSessionSecretStore=()=>({map:{},profMap:{}}),f=>f.flow.blocked=true,
    f=>f.ctx.sessionStorage.setItem=()=>{},f=>f.st.hasConn=false
  ]){
    const f=legacySelection();
    f.tick();f.step(8000);prevent(f);f.step(8000);
    assert.ok(!f.calls.includes('reload'),String(prevent));
  }
  const f=legacySelection();
  f.tick(); f.step(8000); f.st.screen='unknown'; f.step(1000);
  f.st.screen='select'; f.step(7000);
  assert.ok(!f.calls.includes('reload'));
});
