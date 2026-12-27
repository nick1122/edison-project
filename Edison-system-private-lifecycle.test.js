'use strict';

// Only local lifecycle, storage and consent functions. No game or request code
// runs here. All browser-like objects below are plain, in-memory test doubles.
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const vm=require('node:vm');
const source=fs.readFileSync(path.join(__dirname,'Edison修改器-latest.user.js'),'utf8');
function part(a,b){
  const i=source.indexOf(a),j=source.indexOf(b,i+1);
  assert.ok(i>=0&&j>i,a);
  return source.slice(i,j);
}
const lifecycle=new vm.Script([
  "'use strict';",
  part('// One privacy lifetime','// New and migrated local history rows'),
  part('function sysNewWatchHistory(','function readFpWatchStore('),
  part('function savePrivacySettings()', 'function sysPrivacyReview('),
  part("const _watchCleanBtn=", 'if(_psCleanBtn)_psCleanBtn.onclick='),
  part('function __privacyScanResidualFp()', '__r0.__L1_privacyAuditProfiles='),
  '({start:sysWatchTicket,live:sysWatchLive,cache:sysWatchCache,fail:sysWatchFailure,forget:sysForgetWatch,'+
    'mask:sysSetWatchMask,life:sysWatchPrivacy,status:sysWatchStorageStatus,save:savePrivacySettings})'
].join('\n'));
const secret='SENSITIVE_TEST_VALUE';
const sample=()=>({sha1:'aa0123456789',ver:'20261201ab23',byteLen:4321,checkedAt:42,
  url:'https://invalid.test/?account='+secret,rawText:secret,account:secret});
const row=()=>JSON.stringify({version:1,acked:sample(),lastSeen:sample(),history:[{details:secret}]});
const state=()=>({rawText:secret,rawBytes:new Uint8Array([11]),lastStatus:secret,residualCleanCount:0,
  watch:{checking:true,checked:true,summary:secret,error:secret,historyCount:1,
    current:sample(),acked:sample(),lastSeen:sample(),diffs:[secret]}});
function fixture(mask=null,manager=null){
  const events={},messages=[],nodes=new Map();
  const fp=state(),diag=Object.assign(state(),{lastSentAcct:secret,lastSentChar:secret});
  const store=new Map([['fp',row()],['diag',row()],['unrelated',secret]]);
  const cfg={privacyShieldOn:true,diagStealthOn:true};
  const ctx={__edGen:1,__bootState:{gen:1},__installTag:'unit',__hasGmStorage:false,
    __edScope:{disposed:false,disposers:[]},edWatchKey(){},
    setTimeout:()=>1,clearTimeout(){},
    __r0:{L1_MOD:cfg},FP_WATCH_STORAGE_KEY:'fp',DIAG_WATCH_STORAGE_KEY:'diag',
    privacyShieldState:fp,diagStealthState:diag,
    window:{confirm:()=>false},document:{cookie:''},
    __PRIVACY_RESIDUAL_FP_RE:/^synthetic-/,__PRIVACY_RESIDUAL_SAFE_RE:/^reserved-/,
    __edOn:(_target,event,cb)=>{events[event]=cb;},
    sessionStorage:{getItem(){if(mask==='unavailable')throw Error(secret);return mask;},length:0},
    localStorage:{getItem:key=>store.get(key)??null,setItem:(key,value)=>store.set(key,value),
      get length(){return store.size;},key:i=>[...store.keys()][i],removeItem:key=>store.delete(key)},
    $:id=>{if(!nodes.has(id))nodes.set(id,{disabled:false});return nodes.get(id);},
    maskEpoch:0,systemMasked:()=>false,refreshDiagWatchUI(){},clearSharePreview(){},
    privacyMessage:(message,warning=false)=>messages.push({message,warning}),saveSettings:()=>false};
  if(manager)Object.assign(ctx,{__hasGmStorage:true,
    GM_getValue:(key,fallback)=>manager.get(key)??fallback,
    GM_setValue:(key,value)=>manager.set(key,value)});
  const api=lifecycle.runInNewContext(ctx);
  return {api,ctx,cfg,events,messages,store,fp,diag,button:ctx.$('#l1-privacy-clear-local')};
}

test('initialization scrubs legacy shared fields, URLs, exception text and the two stores only',()=>{
  const {fp,diag,store,api}=fixture();
  for(const item of [fp,diag]){
    assert.doesNotMatch(JSON.stringify(item),new RegExp(secret));
    assert.equal(item.watch.checking,false);
    assert.equal(item.watch.current.checkedAt,42);
    assert.equal(item.watch.acked.sha1,sample().sha1);
  }
  for(const key of ['fp','diag']){
    assert.equal(api.status[key],true);
    assert.doesNotMatch(store.get(key),new RegExp(secret));
  }
  assert.equal(store.get('unrelated'),secret);
  assert.doesNotMatch(source,/diagStealthState\.lastSent(?:Acct|Char)\s*=/);
});
for(const mode of ['1','invalid','unavailable']){
  test('boot with mask '+mode+' denies local retention before the panel exists',()=>{
    const {api}=fixture(mode);
    for(const which of ['fp','diag'])assert.equal(api.start(which),null);
    api.mask(false);
    assert.ok(api.start('fp'));
  });
}
for(const kind of ['fp','diag']){
  test(kind+' mask cycle blocks both late data and late errors, without damaging newer data',()=>{
    const f=fixture('0'),{api}=f;
    const previous=api.start(kind);
    assert.ok(api.cache(previous,[1],secret));
    api.mask(true);
    assert.equal(f[kind].rawText,'');
    assert.equal(f[kind].rawBytes,null);
    assert.equal(api.start(kind),null);
    api.mask(false);
    const next=api.start(kind);
    assert.ok(api.cache(next,[2],'new'));
    assert.equal(api.cache(previous,[3],secret),false);
    assert.equal(api.fail(previous),false);
    assert.equal(f[kind].rawText,'new');
  });
  test(kind+' turning off clears a pending read even if preferences cannot be saved',()=>{
    const f=fixture(),{api,cfg,messages}=f;
    const flag=kind==='fp'?'privacyShieldOn':'diagStealthOn';
    const old=api.start(kind);
    const other=api.start(kind==='fp'?'diag':'fp');
    api.cache(old,[1],secret);
    f[kind].watch.checking=true;
    cfg[flag]=false;
    api.save();
    assert.equal(f[kind].rawBytes,null);
    assert.equal(f[kind].rawText,'');
    assert.equal(f[kind].watch.checking,false);
    assert.equal(api.start(kind),null);
    assert.equal(api.live(other),true);
    assert.equal(messages.at(-1).warning,true);
    cfg[flag]=true;
    assert.equal(api.cache(old,[2],secret),false);
  });
  test(kind+' reading fails closed on configuration errors and the source error is never persisted',()=>{
    const f=fixture(),{api,ctx}=f;
    const current=api.start(kind);
    api.cache(current,[2],secret);
    assert.equal(api.fail(current),true);
    assert.equal(f[kind].rawText,'');
    assert.equal(f[kind].rawBytes,null);
    assert.doesNotMatch(JSON.stringify(f[kind].watch),new RegExp(secret));
    Object.defineProperty(ctx.__r0,'L1_MOD',{get(){throw Error(secret);}});
    assert.equal(api.live(current),false);
    assert.equal(api.start(kind),null);
  });
  test(kind+' pagehide without automatic masking and hot reload discard stale work',()=>{
    const f=fixture(),{api,ctx,events}=f;
    const old=api.start(kind);
    api.cache(old,[3],secret);
    events.pagehide();
    assert.equal(f[kind].rawText,'');
    assert.equal(api.start(kind),null);
    events.pageshow();
    assert.equal(api.live(old),false);
    const fresh=api.start(kind);
    ctx.__bootState.gen++;
    f[kind].rawText='new-instance';
    assert.equal(api.cache(fresh,[4],secret),false);
    assert.equal(api.fail(fresh),false);
    assert.equal(f[kind].rawText,'new-instance');
  });
  test(kind+' source integration guards every asynchronous boundary before cache commits',()=>{
    const name=kind==='fp'?'Fp':'Diag';
    const region=part('async function fetchAndAudit'+name+'Module(','function ackCurrent'+name+'Watch(');
    const segments=region.split('await ');
    assert.ok(segments.length>=4);
    for(const segment of segments.slice(1)){
      assert.match(segment,/^[^;]+;if\(!sysWatch(?:Live|Cache)\(ticket[,)]/);
    }
    assert.match(region,/if\(!sysWatchFailure\(ticket\)\)return null/);
    assert.doesNotMatch(region,/systemMasked\(|\.raw(?:Bytes|Text)\s*=|\.message\b/);
    assert.match(region,/delete cur\.url/);
  });
}

test('cancelled or masked confirmation cannot erase histories',()=>{
  const {api,ctx,store,button}=fixture();
  const snapshot=Array.from(store);
  button.onclick();
  ctx.window.confirm=()=>{ctx.maskEpoch++;return true;};
  button.onclick();
  ctx.systemMasked=()=>true;
  button.onclick();
  assert.deepEqual(Array.from(store),snapshot);
  assert.equal(button.disabled,false);
  assert.equal(api.status.diag,true);
});
test('the extra website cleanup is independent of the manager, its warnings and its active work',async()=>{
  const manager=new Map([['fp',row()],['diag',row()]]);
  const {api,ctx,store,messages}=fixture(null,manager);
  const origin=ctx.$('#l1-privacy-clear-origin');
  assert.equal(origin.hidden,false);
  const before=[...manager],local=[...store];
  const active=api.start('fp');
  await origin.onclick();
  assert.deepEqual([...store],local);
  ctx.window.confirm=message=>{assert.match(message,/目前網站儲存區/);return true;};
  api.life.blocked.add('diag');
  await origin.onclick();
  assert.equal(messages.at(-1).warning,false);
  assert.equal(api.live(active),true);
  assert.deepEqual([...manager],before);
  assert.equal(store.get('unrelated'),secret);
  for(const key of ['fp','diag']){
    assert.doesNotMatch(store.get(key),new RegExp(secret));
    assert.deepEqual(JSON.parse(store.get(key)).history,[]);
    assert.equal(JSON.parse(store.get(key)).acked.sha1,sample().sha1);
  }
  assert.equal(fixture().ctx.$('#l1-privacy-clear-origin').hidden,true);
});

test('a readable malformed marker needs explicit consent to recover and never enters a message',async()=>{
  const {api,ctx,store,messages,button}=fixture();
  store.set('fp-clear',secret);
  const original=[...store];
  assert.equal(api.start('diag'),null);
  await button.onclick();
  assert.deepEqual([...store],original);
  ctx.window.confirm=()=>true;
  await button.onclick();
  assert.equal(messages.at(-1).warning,false);
  assert.doesNotMatch(JSON.stringify(messages),new RegExp(secret));
  assert.match(store.get('fp-clear'),/^[1-9][0-9]{0,14}$/);
  assert.ok(api.start('diag'));
  for(const key of ['fp','diag'])assert.deepEqual(JSON.parse(store.get(key)).history,[]);
});

test('a denied marker read is never treated as permission to repair it',async()=>{
  const {ctx,store,messages,button}=fixture();
  const original=[...store],read=ctx.localStorage.getItem;
  ctx.localStorage.getItem=key=>{if(key==='fp-clear')throw Error(secret);return read(key);};
  ctx.window.confirm=()=>true;
  await button.onclick();
  assert.deepEqual([...store],original);
  assert.equal(messages.at(-1).warning,true);
  assert.doesNotMatch(JSON.stringify(messages),new RegExp(secret));
  ctx.localStorage.getItem=read;
  await button.onclick();
  assert.equal(messages.at(-1).warning,false);
});
test('history clearing reports each failure, invalidates both tickets and retries without erasing baselines',()=>{
  const {api,ctx,fp,diag,messages,store,button}=fixture();
  const tickets=[api.start('fp'),api.start('diag')];
  ctx.window.confirm=()=>true;
  const save=ctx.localStorage.setItem;
  ctx.localStorage.setItem=(key,value)=>{if(key!=='diag')save(key,value);};
  button.onclick();
  assert.equal(fp.watch.historyCount,0);
  assert.equal(diag.watch.historyCount,1);
  assert.equal(messages.at(-1).warning,true);
  assert.match(messages.at(-1).message,/diag\.js/);
  assert.doesNotMatch(messages.at(-1).message,new RegExp(secret));
  for(const t of tickets)assert.equal(api.cache(t,[1],secret),false);
  ctx.localStorage.setItem=save;
  button.onclick();
  assert.equal(diag.watch.historyCount,0);
  assert.equal(messages.at(-1).warning,false);
  for(const key of ['fp','diag']){
    const obj=JSON.parse(store.get(key));
    assert.equal(obj.acked.sha1,sample().sha1);
    assert.deepEqual(obj.history,[]);
  }
  assert.equal(store.get('unrelated'),secret);
});

test('legacy storage actions expose counts only and refuse deletion without consent or complete visibility',()=>{
  const {ctx,store}=fixture();
  const id='synthetic-'+secret;
  store.set(id,secret);
  const scan=ctx.__r0.__L1_privacyScanResidualFp,clean=ctx.__r0.__L1_privacyCleanResidualFp;
  assert.equal(scan().total,1);
  assert.doesNotMatch(JSON.stringify(scan()),new RegExp(secret));
  assert.equal(clean().cancelled,true);
  assert.equal(store.get(id),secret);
  ctx.window.confirm=()=>true;
  ctx.sessionStorage={get length(){throw Error(secret);}};
  assert.equal(scan().complete,false);
  assert.equal(clean(),null);
  assert.equal(store.get(id),secret);
  ctx.sessionStorage={length:0};
  ctx.localStorage.removeItem=()=>{};
  const result=clean();
  assert.equal(result.removed,0);
  assert.equal(result.remaining,1);
  assert.doesNotMatch(JSON.stringify(result),new RegExp(secret));
});
