'use strict';

// Run only the userscript's data projections and UI handlers. No game code,
// network, browser, clipboard, timers or persisted profile data is used.
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const vm=require('node:vm');
const source=fs.readFileSync(path.join(__dirname,'Edison修改器-latest.user.js'),'utf8');
function part(start,end){
  const i=source.indexOf(start), j=source.indexOf(end,i);
  assert.ok(i>=0&&j>i,start);
  return source.slice(i,j);
}
const code=new vm.Script([
  "'use strict';",
  part('__r0.__L1_sysBuildReport=', '__r0.__L1_bgHasUrgentDue='),
  part('function sysDeviceStatus(', '__r0.__L1_privacyShieldDebug=sysDeviceStatus;'),
  part('function sysNewWatchHistory(', 'function readFpWatchStore('),
  part('function sysWatchAllowed(', 'function sysForgetWatch('),
  part('async function __edCopyText(', 'function __edDownloadFile('),
  part('function sysWatchView(', 'function sysWatchAvailable('),
  part('async function sysRunCheck(item)', 'async function sysRunChecks(items)'),
  part('function sysRenderChecks(', 'function sysScanSummary('),
  part('let sysReviewBusy=', '_coreScanAll.onclick='),
  part('function sysCheckDetail(', 'function sysWatchUpdated('),
  part('function copyCheck(', "copyCheck('l1-core-watch-copy'"),
  part('function protectedDownload()', "for(const id of ['l1-prof-card','l1-login-card'])"),
  part("$('#l1-core-export').onclick=async", 'const _coreScanAll='),
  part('const fpExpBtn=', 'const openCoreDiagCard='),
  part("$('#l1-core-watch-bundle').onclick=async", 'for(const id of rawControls){'),
  part('function sysPrivacyReview(', 'function refreshDiagWatchUI('),
  part('function refreshSysPrivacyTile(', 'function refreshSysOverviewUI('),
  part('function sysWatchUpdated(', '__r0.__L1_coreWatchOnUpdate='),
  part('function sysPrivacySnapshot(', 'function coreMessage('),
  part("$('#l1-privacy-audit-copy').onclick=", 'const fpExpBtn='),
  part("$('#l1-core-copy').onclick=", 'refreshDiagWatchUI();\nrefreshCoreWatchUI();'),
  `({section:sysReportSection,report:sysReport,share:sysSummaryForSharing,privacy:sysPrivacySnapshot,
    view:sysWatchView,display:displayPrivacyChecks,render:sysRenderChecks,changed:sysWatchUpdated,clear:clearSharePreview,
    device:sysDeviceStatus,history:sysNewWatchHistory,fpStatus:sysFpStatus,diagStatus:sysDiagStatus,
    invalidate:sysInvalidateWatchPanel,run:sysRunCheck,
    detail:sysRefreshCheckDetail,bindCopy:copyCheck,confirm:sysConfirmChecks})`
].join('\n'));

const seed=1710000000000;
function fresh(i=0){
  return {checked:true,checking:false,riskLevel:'safe',checkedAt:seed+i,
    current:{sha1:i?'cafe00345678':'abcdef012345',checkedAt:seed+i,byteLen:1230+i,
      url:'private-value',rawText:'private-value',moduleCount:81+i},
    history:['private-value'],token:'private-value'};
}
function setup(){
  const nodes=new Map(),copies=[],files=[],messages=[],timers=new Map();
  let serial=0,now=seed+5000;
  const $=id=>{
    if(!nodes.has(id))nodes.set(id,{
      dataset:{},style:{},removeAttribute(){},querySelector:key=>$(id+' '+key),setAttribute(key,value){this[key]=value;},
      addEventListener(key,fn){this['on'+key]=fn;}
    });
    return nodes.get(id);
  };
  const fp={key:'fpWatch',name:'fp',ackId:'l1-fp-ack',state:fresh()};
  const diag={key:'diagWatch',name:'diag',ackId:'l1-diag-ack',state:fresh(1)};
  const ps={enabled:true,patched:true,groupTabs:33,totalTabs:77,
    profileAudit:{ok:true,uniqueGpus:111,uniqueIds:333,groupCount:444,totalTabs:77},
    selfAudit:{score:100,issues:[]},hwPreview:'private-value',perfBeaconCount:89};
  const ds={patched:true,stealthScore:99};
  const note=message=>messages.push(message);
  const ctx={
    $,cfg:{},sysWatches:[fp,diag],guardWatchState:{},sysScanBusy:false,updateHook(){},window:{confirm:()=>false},
    _coreAckAll:$('#ack'),sysPrivacyReading:undefined,__setCol:(el,c)=>el.style.color=c,
    sysWatchPrivacy:{consent:0,session:0,masked:false,suspended:false,blocked:new Set()},__bootState:{gen:1},__edGen:1,
    __hasGmStorage:false,sysWithWatchLock:fn=>fn(),sysSyncWatchClear:()=>true,sysPanelSession:0,releaseCheckWait:null,recentChecks:[],renderCheckHistory(){},
    readFpWatchStore:()=>({acked:null}),readDiagWatchStore:()=>({acked:null}),
    __r0:{L1_MOD:{},__L1_privacyShieldDebug:()=>ps,__L1_diagStealthDebug:()=>ds,
      __L1_fpWatch:()=>fp.state,__L1_diagWatch:()=>diag.state},
    EDISON_VERSION:'test',__serverHostKey:'s1',systemMasked:()=>false,
    activePreview:null,previewTimer:0,maskEpoch:0,shareEpoch:0,reviewRequired:new Set(),
    reportExtras:{checked:false},coreMessage:note,privacyMessage:note,
    __setTxt:(el,t)=>el.textContent=t,
    sysResult:(id,t,tone)=>Object.assign($('#'+id),{textContent:t,tone}),
    sysSetTile:(id,t,tone)=>Object.assign($('#tile-'+id),{textContent:t,tone}),
    sysFeedback:(id,t)=>$(id).textContent=t,
    panel:{isConnected:false},queueMicrotask:fn=>fn(),
    Date:class extends Date {static now(){return now;}},
    setTimeout:fn=>{timers.set(++serial,fn);return serial;},clearTimeout:id=>timers.delete(id),
    navigator:{clipboard:{writeText:async t=>copies.push(t)}},
    __edDownloadFile:(_name,text)=>files.push(text)
  };
  const api=code.runInNewContext(ctx);
  return {ctx,api,$,fp,diag,ps,ds,copies,files,messages,timers,advance:n=>now+=n};
}
const privateFields=/private-value|abcdef012345|cafe00345678|byteLen|checkedAt|sha1|rawText|uniqueGpus|uniqueIds|totalTabs|groupTabs|moduleCount|perfBeaconCount|groupCount|hwPreview/i;

for(const target of ['fp','diag'])test(target+' baseline approved elsewhere while waiting cannot be overwritten by an old confirmation',async()=>{
  const {ctx,api,$,fp,diag}=setup(),item=target==='fp'?fp:diag;
  let baseline={sha1:'112233445566'},attempts=0;
  ctx[target==='fp'?'readFpWatchStore':'readDiagWatchStore']=()=>({acked:baseline});
  item.state.changedFromAcked=true;
  item.ack=()=>{attempts++;return true;};
  ctx.window.confirm=()=>true;
  ctx.sysWithWatchLock=fn=>{
    baseline={sha1:'998877665544'};
    return Promise.resolve(fn());
  };
  await api.confirm([item]);
  assert.equal(attempts,0);
  assert.match($('#l1-core-export-status').textContent,/結果已變更/);
});

test('a session reset clears private and combined panel records and revokes previews without dropping core-only history',async()=>{
  const {ctx,api,$,fp,diag,copies}=setup();
  ctx.panel.isConnected=true;
  ctx.recentChecks.push({key:'coreWatch'},{key:'fpWatch'},{key:'coreWatch,diagWatch'});
  fp.reading=fresh(2);
  diag.reading=fresh(3);
  $('#l1-privacy-preview').onclick();
  assert.ok(ctx.activePreview);
  api.invalidate();
  assert.equal(ctx.activePreview,null);
  assert.equal($('#l1-privacy-payload pre').textContent,'');
  assert.equal(fp.reading,null);
  assert.equal(diag.reading,null);
  assert.deepEqual(ctx.recentChecks,[{key:'coreWatch'}]);
  await $('#l1-privacy-audit-copy').onclick();
  assert.equal(copies.length,0);
});

for(const reject of [false,true])test('a prior session cannot repaint a private row with late '+(reject?'failure':'success'),async()=>{
  const {api,fp,ctx}=setup();
  let release;
  fp.run=()=>new Promise((ok,no)=>{release=()=>reject?no(Error('private-value')):ok(fresh(4));});
  const old=api.run(fp);
  api.invalidate();
  const current=fresh(5);
  fp.reading=current;
  fp.last='done';
  release();
  await old;
  assert.equal(ctx.sysPanelSession,1);
  assert.equal(fp.reading,current);
  assert.equal(fp.last,'done');
});

for(const key of ['fpWatch','diagWatch']){
  test(key+' share data does not vary with source tag, length, counters or sample time',()=>{
    const {api,ctx}=setup();
    const name='__L1_'+key,first=api.section(key);
    assert.equal(first.ready,true);
    ctx.__r0[name]=()=>fresh(123);
    assert.deepEqual(api.section(key),first);
    for(const extra of [true,false]){
      const data=api.report(true,extra);
      assert.deepEqual(data[key],first);
      assert.doesNotMatch(JSON.stringify(data),privateFields);
    }
  });
  test(key+' invalid times and state accessors cannot create a valid UI or shared reading',()=>{
    const {api,ctx}=setup();
    const item=ctx.sysWatches.find(row=>row.key===key);
    let getters=0;
    for(const invalid of [
      {...fresh(),checkedAt:seed-33},fresh(24*3600000),{...fresh(),changedFromAcked:'false'},
      Object.defineProperty(fresh(),'current',{get(){getters++;throw Error('private-value');}}),
      Object.defineProperty(fresh(),'checking',{get(){getters++;return false;}})
    ]){
      item.state=invalid;
      assert.equal(api.view(item).valid,false);
      assert.equal(api.section(key).ready,false);
      assert.ok(api.share().unavailable.includes(key));
      assert.ok(api.privacy().unavailable.includes(key));
    }
    assert.equal(getters,0);
  });
  test(key+' manual result takes precedence over previously cached provider data in both reports',()=>{
    const {api,ctx}=setup();
    const item=ctx.sysWatches.find(row=>row.key===key);
    let reads=0;
    ctx.__r0['__L1_'+key]=()=>{reads++;return fresh();};
    item.reading={...fresh(),riskLevel:'warn',changedFromAcked:true};
    for(const mask of [false,true]){
      ctx.systemMasked=()=>mask;
      for(const data of [api.share()[key],api.privacy().checks[key]]){
        assert.equal(data.ready,true);
        assert.equal(data.changed,true);
        assert.equal(data.warning,true);
      }
    }
    assert.equal(reads,0);
    for(const last of ['busy','stale','error','stopped','timeout']){
      item.last=last;
      assert.equal(api.share()[key].ready,false);
      assert.equal(api.privacy().checks[key].ready,false);
    }
  });
}

test('self-assessment cannot make missing, failed or changed checks appear complete',()=>{
  const {api,$,ps,ds,fp,diag}=setup();
  const refresh=()=>api.display(ps,ds);
  refresh();
  assert.equal($('#l1-privacy-evidence').textContent,'2/2 項有效');
  assert.equal($('#tile-sec').tone,'ok');
  fp.state={};
  refresh();
  assert.equal($('#l1-privacy-evidence').textContent,'1/2 項有效');
  assert.equal($('#tile-sec').tone,'warn');
  assert.doesNotMatch($('#tile-sec').textContent,/自評/);
  diag.state.error='private-value';
  refresh();
  assert.equal($('#tile-sec').tone,'danger');
  assert.equal($('#l1-privacy-evidence').textContent,'0/2 項有效');
  diag.state=fresh();
  fp.state={...fresh(),changedFromAcked:true};
  refresh();
  assert.equal($('#tile-sec').tone,'warn');
  assert.equal($('#l1-privacy-sec-kpi-badge').textContent,'有待查項目');
});

test('an unavailable provider, disabled assessment and pending reload cannot yield an all-clear',()=>{
  const {api,ctx,ps}=setup();
  ps.needsReloadForNewIdentity=true;
  assert.equal(api.privacy().privacy.privacyScore,null);
  assert.ok(api.report(false).unavailable.includes('privacy'));
  ctx.__r0.__L1_privacyShieldDebug=()=>{throw Error('private-value');};
  assert.equal(api.privacy().privacy.stealthScore,99);
  assert.equal(api.privacy().privacy.privacyScore,null);
  ctx.__r0.L1_MOD={diagStealthOn:false};
  assert.equal(api.privacy(),null);
});

test('all status labels update together during a check without resampling private statistics',()=>{
  const {api,ctx,$,ps,ds,fp,diag}=setup();
  api.display(ps,ds);
  assert.doesNotMatch(JSON.stringify(ctx.sysPrivacyReading),privateFields);
  ctx.__r0.__L1_privacyShieldDebug=()=>assert.fail('progress must use cached summary');
  fp.last='busy';
  diag.last='timeout';
  api.render();
  assert.equal($('#tile-sec').textContent,'檢查中');
  assert.equal($('#l1-privacy-evidence').textContent,'0/2 項有效');
  assert.equal($('#l1-result-diagWatch').textContent,'逾時');
  assert.match($('#l1-fp-watch-status').textContent,/檢查中/);
  assert.equal($('#l1-fp-ack').disabled,true);
  assert.equal(api.share().diagWatch.timedOut,true);
  fp.last='done';
  api.render();
  assert.equal($('#l1-privacy-evidence').textContent,'1/2 項有效');
  assert.equal($('#l1-privacy-sec-kpi-badge').textContent,'結果未更新');
});

test('disabled local settings override a stale positive self-assessment',()=>{
  const {api,ctx,$,ps,ds}=setup();
  ctx.__r0.L1_MOD={privacyShieldOn:false,diagStealthOn:false};
  api.display(ps,ds);
  assert.equal($('#l1-privacy-ready').textContent,'未啟用');
  assert.equal(api.privacy().privacy.privacyScore,null);
  assert.equal(api.privacy().privacy.stealthScore,null);
});

test('only approved privacy fields reach actual preview, clipboard and JSON handlers',async()=>{
  const {ctx,$,copies,files}=setup();
  ctx.reportExtras.checked=true;
  $('#l1-privacy-preview').onclick();
  const p=$('#l1-privacy-payload pre').textContent;
  assert.ok(JSON.parse(p).checks.fpWatch.ready);
  await $('#l1-privacy-audit-copy').onclick();
  assert.equal(copies[0],p);
  $('#l1-core-preview').onclick();
  const core=$('#l1-core-payload pre').textContent;
  await $('#l1-core-copy').onclick();
  $('#l1-core-export-full-audit').onclick();
  assert.equal(copies[1],core);
  assert.equal(files[0],core);
  for(const text of [p,core,ctx.__r0.__L1_sysBuildReport()])assert.doesNotMatch(text,privateFields);
});

test('suspended timers never replace expired preview contents with a new unseen export',async()=>{
  const {ctx,$,copies,files,advance,fp}=setup();
  $('#l1-core-preview').onclick();
  advance(61000);
  fp.state.error='private-value';
  $('#l1-core-export-full-audit').onclick();
  await $('#l1-core-copy').onclick();
  assert.equal(files.length+copies.length,0);
  assert.equal(ctx.activePreview,null);
  assert.equal($('#l1-core-payload pre').textContent,'');
  $('#l1-core-preview').onclick();
  $('#l1-core-export-full-audit').onclick();
  assert.equal(JSON.parse(files[0]).fpWatch.failed,true);
});

test('active checks block new previews and a changed result invalidates review',async()=>{
  const {api,ctx,$,copies,files}=setup();
  ctx.sysScanBusy=true;
  $('#l1-privacy-preview').onclick();
  $('#l1-core-preview').onclick();
  await $('#l1-privacy-audit-copy').onclick();
  $('#l1-core-export-full-audit').onclick();
  assert.equal(ctx.activePreview,null);
  assert.equal(files.length+copies.length,0);
  ctx.sysScanBusy=false;
  $('#l1-privacy-preview').onclick();
  api.changed(()=>{});
  await $('#l1-privacy-audit-copy').onclick();
  assert.equal(copies.length,0);
  assert.equal($('#l1-privacy-payload pre').textContent,'');
});

for(const reject of [true,false])test('delayed clipboard '+(reject?'denial':'success')+' cannot reinsert data or report stale success after a mask cycle',async()=>{
  const {ctx,$,messages}=setup();
  let complete,attempts=0;
  ctx.document={createElement(){attempts++;throw Error('private-value');}};
  ctx.navigator.clipboard.writeText=()=>new Promise((resolve,fail)=>{complete=reject?()=>fail(Error('private-value')):resolve;});
  const pending=$('#l1-privacy-audit-copy').onclick();
  ctx.maskEpoch++;
  complete();
  await pending;
  assert.equal(attempts,0);
  assert.equal($('#l1-privacy-audit-copy').disabled,false);
  assert.doesNotMatch(messages.join(' '),/已複製|private-value/);
});

test('the two built-in local endpoints and their update notifications expose status only',()=>{
  const {ctx,api,fp,diag}=setup();
  ctx.privacyShieldState={watch:fp.state};
  ctx.diagStealthState={watch:diag.state};
  for(const [key,status] of [['fpWatch',api.fpStatus],['diagWatch',api.diagStatus]]){
    ctx.__r0['__L1_'+key]=status;
    const flags=status();
    assert.equal(flags.ready,true);
    assert.deepEqual(flags,api.section(key));
    assert.ok(Object.values(flags).every(v=>v===null||typeof v==='boolean'));
    assert.doesNotMatch(JSON.stringify(flags),privateFields);
    const calls=[...source.matchAll(new RegExp('__L1_'+key+'OnUpdate\\?\\.\\(([^)]*)\\)','g'))];
    assert.ok(calls.length);
    for(const call of calls)assert.equal(call[1],'');
  }
});

test('local device status counts issues without reading previews, names or full audit findings',()=>{
  const {api,ctx}=setup();
  let previews=0,reads=0;
  ctx.privacyShieldState={patched:true,hwPreview:'private-value',account:'private-value'};
  ctx.buildVirtualHwInfo=()=>{previews++;throw Error('private-value');};
  Object.assign(ctx.__r0,{
    L1_MOD:{},__L1_privacyShieldDebug:api.device,
    __L1_privacySelfAudit:()=>{reads++;return {score:81,issues:['private-value'],token:'private-value'};},
    __L1_privacyAuditProfiles:()=>({ok:false,totalTabs:2,profiles:['private-value']})
  });
  const initial=api.device();
  assert.deepEqual({...initial.selfAudit},{score:81,issueCount:1});
  assert.doesNotMatch(JSON.stringify(initial),/private-value|hwPreview|profiles|account/);
  assert.equal(api.section('privacy').issueCount,1);
  assert.equal(previews,0);
  assert.equal(reads,2);
  ctx.__r0.L1_MOD.privacyShieldOn=false;
  ctx.__r0.L1_MOD.diagStealthOn=false;
  ctx.__r0.__L1_diagStealthDebug=()=>{reads++;};
  assert.deepEqual({...api.device()},{enabled:false});
  assert.equal(api.section('privacy').privacyScore,null);
  assert.equal(reads,2);
});

test('a partial storage scan cannot return an all-clear despite a high local self-assessment',()=>{
  const {api,ctx}=setup();
  ctx.privacyShieldState={patched:true};
  ctx.__r0.__L1_privacySelfAudit=()=>({residualTotal:null,score:100,issues:[]});
  ctx.__r0.__L1_privacyAuditProfiles=()=>({ok:true,totalTabs:1});
  ctx.__r0.__L1_privacyShieldDebug=api.device;
  assert.equal(api.device().selfAudit.score,null);
  assert.equal(api.device().selfAudit.issueCount,null);
  assert.ok(api.privacy().unavailable.includes('privacy'));
});

test('a failed or inaccessible self-assessment stays unavailable and never leaks exception text',()=>{
  const {api,ctx}=setup();
  ctx.privacyShieldState={patched:true};
  let gets=0;
  Object.defineProperty(ctx.__r0,'__L1_privacyAuditProfiles',{get(){gets++;throw Error('private-value');}});
  ctx.__r0.__L1_privacySelfAudit=()=>{throw Error('private-value');};
  const data=api.device();
  assert.equal(data.profileAudit,null);
  assert.equal(data.selfAudit.score,null);
  assert.equal(data.selfAudit.issueCount,null);
  assert.equal(gets,0);
  assert.doesNotMatch(JSON.stringify(data),/private-value/);
});

test('new local fp and diag history stores only a UTC day, a warning flag and the difference count',()=>{
  const {api}=setup();
  const data=api.history('warn',['private-value',fresh()]);
  assert.match(data.day,/^\d{4}-\d{2}-\d{2}$/);
  assert.deepEqual({...data},{day:data.day,warning:true,count:2});
  assert.equal(api.history('safe',[]).warning,false);
  let gets=0;
  assert.equal(api.history('danger',{get length(){gets++;return 1;}}).count,null);
  assert.equal(gets,0);
  assert.equal(api.history('warn',{length:-1}).count,null);
  assert.equal(source.split('history.unshift(sysNewWatchHistory(').length-1,2);
});

function coreFixture(){
  const fixture=setup(),{ctx,api}=fixture;
  const core={key:'coreWatch',name:'core',ackId:'ack-core',state:fresh()};
  const proto={key:'protoWatch',name:'proto',ackId:'ack-proto',state:fresh(1)};
  const guard={key:'guardWatch',name:'guard',ackId:'ack-guard',
    state:{checked:true,files:{one:fresh().current},riskLevel:'safe'}};
  ctx.GUARD_WATCH_FILES=['one'];
  ctx.sysWatches.unshift(core,proto,guard);
  api.bindCopy('copy-core',core,'l1-core-watch-list');
  api.bindCopy('copy-proto',proto,'l1-proto-watch-list');
  return {...fixture,core,proto,guard};
}

for(const name of ['core','proto']){
  test(name+' detail, JSON and copied item use the same validated reading without touching stale providers',async()=>{
    const fixture=coreFixture(),{api,ctx,$,copies}=fixture,item=fixture[name];
    let reads=0;
    ctx.__r0['__L1_'+item.key]=()=>{reads++;return item.state;};
    item.reading={...fresh(2),riskLevel:'warn',changedFromAcked:true,diff:{items:[{},{}]}};
    item.reading.current.byteLen=2048;
    api.render();
    api.detail(item);
    assert.match($('#l1-'+name+'-watch-list').textContent,/2\.0 KB.*2 項差異/);
    assert.equal($('#ack-'+name).disabled,true);
    const data=api.share()[item.key];
    assert.equal(data.current.byteLen,2048);
    await $('#copy-'+name).onclick();
    assert.deepEqual(JSON.parse(copies[0]),JSON.parse(JSON.stringify(data)));
    assert.doesNotMatch(copies[0],/private-value/);
    assert.equal(reads,0);
    item.last='timeout';
    item.waiting=true;
    api.detail(item);
    assert.match($('#l1-'+name+'-watch-list').textContent,/尚未結束/);
    item.waiting=false;
    api.detail(item);
    assert.match($('#l1-'+name+'-watch-list').textContent,/可重新檢查/);
    await $('#copy-'+name).onclick();
    assert.equal(copies.length,1);
    assert.equal(api.share()[item.key].current,null);
  });
}

test('invalid row data cannot invoke accessors or prevent valid groups from rendering',()=>{
  const {api,core,proto,guard,$}=coreFixture();
  let reads=0;
  const bad={enumerable:true,get(){reads++;throw Error('private-value');}};
  Object.defineProperty(core.state.current,'byteLen',bad);
  Object.defineProperty(proto.state,'current',bad);
  Object.defineProperty(guard.state.files,'one',bad);
  assert.equal(api.render(),2);
  for(const item of [core,proto,guard]){
    api.detail(item);
    assert.ok(api.share().unavailable.includes(item.key));
    assert.equal($('#'+item.ackId).disabled,true);
  }
  assert.equal(api.view(guard).partial,true);
  assert.equal(reads,0);
});

test('a pending copy cannot overwrite refreshed result text even when no preview was open',async()=>{
  const {ctx,$,api}=coreFixture();
  let finish;
  ctx.navigator.clipboard.writeText=()=>new Promise(resolve=>finish=resolve);
  const pending=$('#copy-core').onclick();
  api.changed(()=>{});
  $('#l1-core-watch-list').textContent='updated';
  finish();
  await pending;
  assert.equal($('#l1-core-watch-list').textContent,'updated');
  assert.equal($('#copy-core').disabled,false);
});

test('guard metadata cannot turn inaccessible fields or pretend lists into a clean result',()=>{
  const {api,guard}=coreFixture();
  let reads=0;
  for(const field of ['hits','rawHits','changed']){
    guard.state.files.one=Object.defineProperty(fresh().current,field,{
      get(){reads++;throw Error('private-value');}
    });
    assert.equal(api.view(guard).partial,true);
    assert.equal(api.share().guardWatch.ready,false);
  }
  for(const hits of [{length:0},'unknown',{length:Symbol('invalid')}]){
    guard.state.files.one={...fresh().current,hits};
    assert.equal(api.view(guard).valid,false);
  }
  assert.equal(reads,0);
});

test('a changed guard entry of the same length invalidates the old confirmation',()=>{
  const {ctx,api,guard}=coreFixture();
  let calls=0;
  guard.state.files.one.hits=['old'];
  guard.ack=()=>{calls++;return true;};
  ctx.window.confirm=()=>{guard.state.files.one.hits[0]='new';return true;};
  api.confirm([guard]);
  assert.equal(calls,0);
});

test('private checks cannot be approved from a masked screen or a dialog surviving a mask cycle',()=>{
  const {ctx,api,fp,diag,$}=coreFixture();
  let calls=0,prompts=0;
  for(const item of [fp,diag]){
    item.state.changedFromAcked=true;
    item.ack=()=>{calls++;return true;};
  }
  ctx.window.confirm=()=>{prompts++;ctx.maskEpoch++;return true;};
  ctx.systemMasked=()=>true;
  api.render();
  api.confirm(ctx.sysWatches);
  assert.equal(prompts,0);
  assert.equal($('#l1-fp-ack').hidden,true);
  assert.equal($('#l1-diag-ack').disabled,true);
  ctx.systemMasked=()=>false;
  api.render();
  api.confirm([fp,diag]);
  assert.equal(prompts,1);
  assert.equal(calls,0);
  assert.equal($('#l1-fp-ack').disabled,false);
});

test('confirming a batch never approves replacement data and still saves independent rows',()=>{
  const {ctx,api,core,proto,guard,fp,diag,$}=coreFixture();
  const saved=[];
  for(const item of ctx.sysWatches){
    if(item===guard)item.state.files.one.changed=true;
    else item.state.changedFromAcked=true;
    item.ack=()=>{saved.push(item.key);item.state.changedFromAcked=false;return true;};
  }
  ctx.window.confirm=()=>{
    core.state.current={...core.state.current};
    guard.state.files.one={...guard.state.files.one};
    fp.state.current.sha1='abcdef123456';
    diag.state.riskLevel='warn';
    api.confirm([proto]);
    return true;
  };
  api.confirm(ctx.sysWatches);
  assert.deepEqual(saved,['protoWatch']);
  assert.match($('#l1-core-export-status').textContent,/1\/5.*4 項結果已變更/);
  assert.equal($('#ack-core').disabled,false);
  assert.equal($('#ack-proto').disabled,true);
});

test('prompt exceptions and failed writes leave pending items eligible for retry',()=>{
  const {ctx,api,core,proto,$}=coreFixture();
  const status=$('#l1-core-export-status');
  let attempts=0;
  core.state.changedFromAcked=proto.state.changedFromAcked=true;
  core.ack=()=>{attempts++;return false;};
  proto.ack=()=>{attempts++;throw Error('private-value');};
  ctx.window.confirm=()=>{throw Error('private-value');};
  api.confirm([core,proto]);
  assert.equal(attempts,0);
  assert.match(status.textContent,/尚未變更/);
  ctx.window.confirm=()=>true;
  api.confirm([core,proto]);
  assert.equal(attempts,2);
  assert.match(status.textContent,/0\/2.*2 項未儲存/);
  assert.doesNotMatch(status.textContent,/private-value/);
  assert.equal($('#ack').disabled,false);
});

test('all six raw download handlers reject hidden, busy, declined and interrupted requests before any read',async()=>{
  const {ctx,$,files}=setup();
  let prompts=0,reads=0;
  const read=()=>{reads++;throw Error('private-value');};
  for(const key of ['getCoreForExport','exportCoreChangedBundleTxt','exportGuardWatchBundleTxt'])ctx[key]=read;
  ctx.protoWatchState=ctx.privacyShieldState=ctx.diagStealthState={get rawText(){return read();}};
  for(const name of ['core-export','core-watch-bundle','proto-export','guard-export','fp-export','diag-export']){
    const btn=$('#l1-'+name);
    ctx.window.confirm=()=>{prompts++;return true;};
    ctx.systemMasked=()=>true;
    await btn.onclick();
    ctx.systemMasked=()=>false;
    ctx.sysScanBusy=true;
    await btn.onclick();
    ctx.sysScanBusy=false;
    ctx.window.confirm=()=>false;
    await btn.onclick();
    ctx.window.confirm=()=>{ctx.maskEpoch++;return true;};
    await btn.onclick();
    ctx.window.confirm=()=>{throw Error('private-value');};
    await btn.onclick();
    assert.ok(!btn.disabled);
  }
  assert.equal(reads+prompts+files.length,0);
});

test('masking cancels a delayed raw download without reporting a retrieval failure or a success',async()=>{
  const {ctx,$,files}=setup();
  let finish;
  ctx.window.confirm=()=>true;
  ctx.getCoreForExport=()=>new Promise(resolve=>finish=resolve);
  const button=$('#l1-core-export');
  const pending=button.onclick();
  assert.equal(button.disabled,true);
  ctx.maskEpoch++;
  finish({text:'private-value'});
  await pending;
  assert.equal(button.disabled,false);
  assert.equal(files.length,0);
  assert.match($('#l1-core-export-status').textContent,/遮蔽取消/);
});

for(const key of ['fp','diag'])test(key+' clearing private data revokes old consent before a replacement can be downloaded',async()=>{
  const {ctx,$,files}=setup();
  const flag=key==='fp'?'privacyShieldOn':'diagStealthOn';
  const button=$('#l1-'+key+'-export');
  const state={rawText:''};
  ctx.privacyShieldState=ctx.diagStealthState=state;
  let finish,reads=0,prompts=0;
  ctx.window.confirm=()=>{prompts++;return true;};
  ctx.fetchAndAuditFpModule=ctx.fetchAndAuditDiagModule=()=>{
    reads++;
    return new Promise(resolve=>finish=resolve);
  };
  ctx.__r0.L1_MOD[flag]=false;
  const disabled=button.onclick();
  assert.equal(prompts+reads,0);
  await disabled;
  ctx.__r0.L1_MOD[flag]=true;
  const pending=button.onclick();
  assert.equal(reads,1);
  ctx.sysWatchPrivacy.consent++;
  state.rawText='private-value';
  finish();
  await pending;
  assert.equal(files.length,0);
  assert.equal(button.disabled,false);
});

for(const key of ['fp','diag'])test(key+' export stays locked across refresh and mask changes until completion',async()=>{
  const {api,ctx,$,ps,ds,files}=setup();
  const button=$('#l1-'+key+'-export');
  button.id='l1-'+key+'-export';
  const state={rawText:''};
  let reads=0,prompts=0,finish;
  const delayed=()=>{reads++;return new Promise(resolve=>finish=resolve);};
  ctx.privacyShieldState=ctx.diagStealthState=state;
  ctx.fetchAndAuditFpModule=ctx.fetchAndAuditDiagModule=delayed;
  ctx.window.confirm=()=>{prompts++;return true;};
  const pending=button.onclick();
  api.display(ps,ds);
  assert.equal(button.disabled,true);
  ctx.maskEpoch++;
  ctx.systemMasked=()=>true;
  api.display(ps,ds);
  ctx.systemMasked=()=>false;
  api.display(ps,ds);
  assert.equal(button.disabled,true);
  await button.onclick();
  assert.equal(reads,1);
  assert.equal(prompts,1);
  state.rawText='private-value';
  finish();
  await pending;
  assert.equal(button.disabled,false);
  assert.equal(files.length,0);
});

test('masking hides fp and diag diagnostics, evidence and controls, and refreshes them after unmasking',()=>{
  const {api,ctx,$,ps,ds}=setup();
  api.display(ps,ds);
  assert.equal($('#l1-privacy-evidence').textContent,'2/2 項有效');
  assert.equal($('#l1-privacy-evidence').hidden,false);
  ctx.systemMasked=()=>true;
  api.display(ps,ds);
  for(const id of ['l1-fp-watch-status','l1-diag-stealth-status','l1-diag-change-status',
    'l1-privacy-evidence','l1-privacy-shield-status','l1-privacy-audit-status','l1-privacy-slot-live',
    'l1-privacy-device-live','l1-privacy-sec-kpi-badge','l1-result-diagWatch','l1-result-fpWatch']){
    assert.equal($('#'+id).hidden,true,id);
    assert.equal($('#'+id).textContent,'',id);
  }
  assert.equal($('#l1-privacy-ready').hidden,true);
  assert.equal($('#l1-privacy-ready').textContent,'已遮蔽');
  assert.equal($('#l1-diag-alert-bar').hidden,true);
  assert.equal($('#l1-diag-alert-text').textContent,'');
  for(const id of ['l1-fp-export','l1-fp-recheck','l1-fp-ack','l1-diag-export','l1-diag-recheck','l1-diag-ack']){
    assert.equal($('#'+id).hidden,true,id);
    assert.equal($('#'+id).disabled,true,id);
  }
  for(const id of ['l1-privacy-rotate','l1-privacy-rotate-all','l1-privacy-clean-res','l1-privacy-copy-hw',
    's-diag-stealth-on','s-diag-report-mode','s-privacy-shield-on','s-privacy-isolate-mode',
    's-privacy-hw-mode','s-privacy-virtual-profile','s-privacy-block-perf','s-privacy-block-beacon-net',
    's-privacy-rt-api','s-privacy-stealth-ip']){
    assert.equal($('#'+id).hidden,true,id);
    assert.equal($('#'+id).disabled,true,id);
  }
  assert.equal($('#l1-privacy-shield-status').hidden,true);
  assert.equal($('#tile-sec').textContent,'隱私自評已遮蔽');
  ctx.systemMasked=()=>false;
  api.display(ps,ds);
  assert.equal($('#l1-privacy-evidence').hidden,false);
  assert.equal($('#l1-privacy-evidence').textContent,'2/2 項有效');
  assert.equal($('#l1-fp-watch-status').hidden,false);
  assert.match($('#l1-fp-watch-status').textContent,/已取得/);
  assert.equal($('#l1-result-diagWatch').hidden,false);
  assert.match($('#l1-result-diagWatch').textContent,/已取得/);
  assert.equal($('#l1-fp-recheck').hidden,false);
  assert.equal($('#l1-fp-ack').hidden,false);
  assert.equal($('#l1-privacy-rotate').hidden,false);
  assert.equal($('#l1-privacy-rotate').disabled,false);
  assert.equal($('#s-diag-stealth-on').hidden,false);
  assert.equal($('#s-diag-stealth-on').disabled,false);
});

test('masked batch confirmation skips fp.js and diag.js while still confirming independent rows',()=>{
  const fixture=coreFixture(),{ctx,api,core}=fixture,$=fixture.$;
  const fp=ctx.sysWatches.find(w=>w.key==='fpWatch'),diag=ctx.sysWatches.find(w=>w.key==='diagWatch');
  const saved=[];
  let prompts=0;
  core.state.changedFromAcked=fp.state.changedFromAcked=diag.state.changedFromAcked=true;
  core.ack=()=>{saved.push('coreWatch');core.state.changedFromAcked=false;return true;};
  fp.ack=()=>{saved.push('fpWatch');return true;};
  diag.ack=()=>{saved.push('diagWatch');return true;};
  ctx.systemMasked=()=>true;
  ctx.window.confirm=()=>{prompts++;return true;};
  api.confirm(ctx.sysWatches);
  assert.deepEqual(saved,['coreWatch']);
  assert.equal(prompts,1);
  assert.match($('#l1-core-export-status').textContent,/已標記 1\/1 項/);
  assert.match($('#l1-core-export-status').textContent,/遮蔽中已略過 2 項 fp\.js／diag\.js 確認/);
});

