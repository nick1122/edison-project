'use strict';

// Exercise the shipped handlers without starting the page, workers or network.
const test = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const vm = require('node:vm');
const source = readFileSync(join(__dirname, 'Edison修改器-latest.user.js'), 'utf8');
function part(first,last) {
  const i=source.indexOf(first), j=source.indexOf(last,i);
  assert.ok(i>=0 && j>i, first);
  return source.slice(i,j);
}

function fixture() {
  const reportHelpers=vm.runInNewContext(part('function sysReportField(', 'function sysPatchSummary(')+
    '\n({sysReportField,sysReportRecord,sysWatchSummary,sysIsPrivateWatch,sysPrivateWatchFlags})',{});
  const nodes=new Map();
  function $(id) {
    if(!nodes.has(id))nodes.set(id,{
      dataset:{},classList:{toggle(){}},setAttribute(k,v){this[k]=v;}
    });
    return nodes.get(id);
  }
  const cfg={privacyIsolateMode:'tab',loginAccount:'example',sysMemWarnMb:901};
  return {
    $,cfg,__r0:{L1_MOD:cfg},__setTxt:(el,value)=>el.textContent=value,__setCol:(el,value)=>el.color=value,
    ...reportHelpers,setTimeout,clearTimeout,clearSharePreview(){},systemMasked:()=>false,
    renderPrivacyReview(summary,views){assert.equal(summary,null);assert.equal(views.length,0);},
    sysScanBusy:false,shareEpoch:0,maskEpoch:0,reviewRequired:new Set(),
    __hasGmStorage:false,sysWithWatchLock:fn=>fn(),sysSyncWatchClear:()=>true,sysWatchPrivacy:{session:0},
    readFpWatchStore:()=>({acked:null}),readDiagWatchStore:()=>({acked:null}),
    saveSettings:()=>true, PROFILE_SAVE_ERROR:'storage error',
    clamp:(v,a,b,d)=>Number.isFinite(+v)?Math.max(a,Math.min(+v,b)):d
  };
}
const modes=new vm.Script([
  part('function sysMemThreshold(', 'function sanitizeSettingsObject('),
  part('const sysModeBase=', 'function sysSetTile('),
  part('function saveSystemControls(', 'const _sysApplyAllBtn='),
  part('const systemSwitches=', 'const healthButtons='),
  'function renderBgControls(){_syncSysPresetChips();}',
  '({applySysPreset,sysModes,sysHealthTone})'
].join('\n'));

test('every preset transition clears incompatible settings, preserves identity and tracks manual changes',()=>{
  const ctx=fixture(), {$,cfg}=ctx;
  const {applySysPreset,sysModes}=modes.runInNewContext(ctx);
  const keys=Object.keys(sysModes);
  for(const from of keys)for(const to of keys) {
    applySysPreset(from);
    applySysPreset(to);
    assert.equal(cfg.bgKeepPkOn,to==='pk');
    assert.equal(cfg.sysFreezeReloadOn,to==='cloud');
    assert.equal(cfg.bgUnfocusedStopRenderOn,to==='cloud');
    assert.equal(cfg.bgEcoRenderOn,to!=='pk');
    assert.equal(cfg.privacyIsolateMode,'tab');
    assert.equal(cfg.loginAccount,'example');
    assert.equal(cfg.sysMemWarnMb,901);
    const selected=()=>keys.filter(k=>$('#l1-sys-preset-'+k)['aria-pressed']==='true');
    assert.deepEqual(selected(),[to]);
    $('#s-bg-boost').onchange({target:{checked:false}});
    assert.deepEqual(selected(),[]);
  }
});

test('memory settings handle exact bounds, missing input, and blocked writes',()=>{
  const ctx=fixture(), {$,cfg}=ctx;
  modes.runInNewContext(ctx);
  for(const [v,want] of [[100,300],[900.6,901],[4100,4096],[4096,4096],['',4096]]) {
    const target={value:String(v),valueAsNumber:+v};
    $('#s-sys-mem-warn-mb').onchange({target});
    assert.equal(target.value,String(want));
    assert.equal(cfg.sysMemWarnMb,want);
  }
  ctx.saveSettings=()=>false;
  $('#s-sys-freeze-mins').onchange({target:{value:'17'}});
  assert.equal(cfg.sysFreezeReloadMins,17);
  assert.match($('#l1-sys-health-feedback').textContent,/storage error/);
});

test('camera events change one setting without resampling other sliders or scaling twice',()=>{
  const ctx=fixture(), {cfg}=ctx;
  Object.assign(cfg,{zoom:1,bowRange:10,move:0.885});
  let zooms=0,writes=0;
  ctx.__r0.__L1_applyZoom=()=>zooms++;
  ctx.saveSettingsDebounced=()=>writes++;
  ctx.inputs={bow:{value:'14'},zoom:{value:'1.25'},move:{value:'0.9'}};
  ctx.vals={bow:{},zoom:{}};
  vm.runInNewContext(part('function syncCamera(', 'inputs.patrol.addEventListener('),ctx);
  ctx.inputs.bow.oninput({target:ctx.inputs.bow});
  assert.equal(cfg.zoom,1);
  assert.equal(zooms,0);
  ctx.inputs.zoom.oninput({target:ctx.inputs.zoom});
  assert.equal(cfg.move,0.885);
  assert.equal(zooms,1);
  assert.equal(writes,2);
  assert.equal(ctx.$('#l1-cam-kpi-badge').textContent,'14格 · 1.25×');
});

test('periodic UI updates sample health once and do not rerun private audits or overwrite feedback',()=>{
  const ctx=fixture();
  let visible=false,reads=0;
  Object.assign(ctx,{
    uiSectionActive:()=>visible,localSyncHasXhr:()=>true,localSync:{state:'bad-response'},
    sysWatches:[],sysWatchView:()=>{},sysScanBusy:false,patchFailed:false,patchReady:true,
    __setCol:(el,col)=>el.color=col
  });
  ctx.$('#s-lsync-on').checked=true;
  ctx.$('#l1-sys-health-feedback').textContent='done';
  ctx.__r0.__L1_privacyShieldDebug=()=>assert.fail('privacy audit during periodic update');
  ctx.__r0.__L1_sysHealthSnapshot=()=>{reads++;return {memOk:false,lagMs:0,reloadBlocked:true};};
  ctx.__r0.__L1_patchHealthSummary=()=>({missedPatches:[],symMissing:[]});
  const update=vm.runInNewContext([
    part('function sysLocalRead(', 'function sysResult('),
    part('function sysHealthTone(', 'function renderBgControls('),
    part('function refreshSysHealthUI(', 'function refreshBgLabUI('),
    'refreshSysHealthUI'
  ].join('\n'),ctx);
  update();
  assert.equal(reads,0);
  visible=true;
  update();
  assert.equal(reads,1);
  assert.equal(ctx.$('#l1-sys-ov-health').dataset.tone,'danger');
  assert.match(ctx.$('#l1-sys-ov-core-val').textContent,/格式錯誤/);
  assert.equal(ctx.$('#l1-sys-health-feedback').textContent,'done');
  ctx.__r0.__L1_renderPerfStats=ctx.__r0.__L1_sysHealthSnapshot=()=>{throw Error('fixture-sensitive-error');};
  update();
  assert.equal(ctx.$('#l1-sys-ov-health-val').textContent,'尚無監控資料');
  assert.match(ctx.$('#l1-sys-ov-core-val').textContent,/格式錯誤/);
});

test('shared reports limit fields to readings, omitting identifiers, URLs, free text and nested debug data',()=>{
  const sensitive='account-example-private';
  const raw={
    enabled:true,memMb:987,profileAudit:{ok:true,groupTabs:3,summary:sensitive},
    browserTag:sensitive,scopeLabel:sensitive,lastSentIdentity:sensitive,loadError:sensitive,
    checked:true,checking:false,riskLevel:'safe',
    current:{sha1:'abcdef123456',byteLen:120,url:sensitive,rawText:sensitive},status:sensitive,
    history:[sensitive],lastError:sensitive,loginPassword:sensitive
  };
  raw.circular=raw;
  const ctx=fixture();
  for (const key of ['privacyShieldDebug','diagStealthDebug','sysHealthSnapshot','renderPerfStats','backgroundDebug',
    'patchHealthSummary','coreWatch','protoWatch','diagWatch','fpWatch','guardWatch'])ctx.__r0['__L1_'+key]=()=>raw;
  Object.assign(ctx,{EDISON_VERSION:'test',__serverHostKey:'s2'});
  const report=vm.runInNewContext(part('__r0.__L1_sysBuildReport=', '__r0.__L1_bgHasUrgentDue=')+'\nsysReport',ctx);
  const full=report(true);
  assert.equal(full.health.memMb,987);
  assert.deepEqual({...full.privacy.profileAudit},{ok:true});
  assert.equal('groupTabs' in full.privacy.profileAudit,false);
  assert.equal(full.coreWatch.current.sha1,'abcdef123456');
  for(const txt of [ctx.__r0.__L1_sysBuildReport(),JSON.stringify(full)])assert.ok(!txt.includes(sensitive));
});

test('full scan distinguishes stale, failed and incomplete data from fresh results and unlocks controls',async()=>{
  const ctx=fixture(), {$}=ctx;
  const fresh=()=>({checked:true,riskLevel:'safe',current:{sha1:'123456789abc',byteLen:120}});
  const guard={checked:true,riskLevel:'safe',files:{one:fresh().current}};
  let acknowledgements=0;
  Object.assign(ctx,{
    coreWatchState:fresh(), protoWatchState:fresh(), guardWatchState:guard,
    diagStealthState:{watch:{}},privacyShieldState:{watch:{}},capturedCore:null,
    getCoreForExport:async()=>{throw Error('missing');},
    fetchAndAuditProtocolModule:()=>({...fresh(),error:'failed'}),
    runGuardWatchAudit:()=>guard, fetchAndAuditDiagModule:()=>({checked:true}),
    fetchAndAuditFpModule:()=>Object.assign(ctx.privacyShieldState.watch,fresh(),{changedFromAcked:true}),
    updateHook(){},window:{confirm:()=>false}
  });
  for(const name of ['Core','Proto','Guard','Diag','Fp'])ctx['ackCurrent'+name+'Watch']=()=>{acknowledgements++;};
  vm.runInNewContext(part('const _coreScanAll=',"$('#l1-diag-alert-close').onclick="),ctx);
  const btn=$('#l1-core-scan-all'),ack=$('#l1-core-ack-all'),status=$('#l1-core-export-status');
  const pending=btn.onclick();
  assert.equal(btn.disabled,true);
  assert.equal(ack.disabled,true);
  assert.equal($('#l1-fp-ack').disabled,true);
  await pending;
  assert.match(status.textContent,/1\/5/);
  assert.match(status.textContent,/待檢查 fp/);
  assert.equal(btn.disabled,false);
  assert.equal(ack.disabled,false);
  ctx.coreWatchState.changedFromAcked=true;
  ack.onclick();
  assert.equal(acknowledgements,0);
  ctx.window.confirm=()=>true;
  $('#l1-core-watch-ack').onclick();
  assert.equal(acknowledgements,0);
  ack.onclick();
  assert.equal(acknowledgements,1);
  ctx.capturedCore={text:'example',url:'local'};
  ctx.runCoreWatchAudit=ctx.fetchAndAuditProtocolModule=ctx.fetchAndAuditDiagModule=ctx.fetchAndAuditFpModule=fresh;
  ctx.runGuardWatchAudit=()=>{guard.files.one=fresh().current;return guard;};
  await btn.onclick();
  assert.match(status.textContent,/✓.*5\/5/);
});

test('unchanged cached responses, malformed readings and incomplete file sets cannot be acknowledged',async()=>{
  const ctx=fixture(), {$}=ctx;
  const state={checked:true,riskLevel:'warn',current:{sha1:'0123456789ab',byteLen:121},changedFromAcked:true};
  const guard={checked:true,riskLevel:'warn',files:{one:{changed:true}}};
  let prompts=0;
  Object.assign(ctx,{
    GUARD_WATCH_FILES:['one','two'],coreWatchState:state,protoWatchState:{},guardWatchState:guard,
    diagStealthState:{watch:{}},privacyShieldState:{watch:{}},capturedCore:{text:'x',url:'example'},
    runCoreWatchAudit:()=>state,fetchAndAuditProtocolModule:()=>({...state,current:{sha1:'bad'}}),
    runGuardWatchAudit:()=>{guard.files.one={changed:true,sha1:'0123456789ab',byteLen:123};return guard;},
    fetchAndAuditDiagModule:()=>null,fetchAndAuditFpModule:()=>null,
    updateHook(){},window:{confirm(){prompts++;return true;}}
  });
  for(const key of ['Core','Proto','Guard','Diag','Fp'])ctx['ackCurrent'+key+'Watch']=()=>assert.fail('invalid baseline');
  ctx.systemMasked=()=>true;
  ctx.sysReport=()=>({unavailable:[],coreWatch:{ready:true,current:state.current},guardWatch:{ready:true}});
  const share=vm.runInNewContext([
    part('const _coreScanAll=',"$('#l1-diag-alert-close').onclick="),
    part('function sysSummaryForSharing(', 'function clearSharePreview('),
    'sysSummaryForSharing'
  ].join('\n'),ctx);
  await $('#l1-core-scan-all').onclick();
  assert.equal($('#l1-core-coverage').textContent,'0/5');
  assert.equal($('#l1-result-coreWatch').textContent,'未更新');
  assert.equal($('#l1-result-protoWatch').textContent,'無資料');
  assert.equal($('#l1-result-guardWatch').textContent,'部分資料');
  const report=share();
  assert.equal(report.coreWatch.stale,true);
  assert.equal(report.coreWatch.current,null);
  assert.equal(report.guardWatch.partial,true);
  assert.equal(report.guardWatch.ready,false);
  assert.equal(report.unavailable.length,5);
  $('#l1-core-ack-all').onclick();
  assert.equal(prompts,0);
});

function checkFixture() {
  const ctx=fixture();
  let timeout=null;
  Object.assign(ctx,{
    coreWatchState:{},protoWatchState:{},guardWatchState:{files:{}},
    diagStealthState:{watch:{}},privacyShieldState:{watch:{}},capturedCore:null,
    setTimeout(fn,ms){assert.equal(ms,30000);timeout=fn;return 9;},
    clearTimeout(id){assert.equal(id,9);timeout=null;},updateHook(){},
    window:{confirm:()=>assert.fail('unexpected confirmation')}
  });
  for(const name of ['Core','Proto','Guard','Diag','Fp'])ctx['ackCurrent'+name+'Watch']=()=>assert.fail('no baseline');
  const api=vm.runInNewContext([
    part('const _coreScanAll=',"$('#l1-diag-alert-close').onclick="),
    part('function sysSummaryForSharing(', 'function clearSharePreview('),
    '({recentChecks,share:sysSummaryForSharing})'
  ].join('\n'),ctx);
  ctx.reportExtras={checked:false};
  ctx.sysReport=()=>({unavailable:[],protoWatch:{ready:true,current:{sha1:'0123456789ab'}}});
  return {...ctx,ctx,api,getTimeout:()=>timeout};
}

for(const reason of ['stop','timeout'])test(reason+' releases the UI and ignores late results even if a provider updates its cache',async()=>{
  const {ctx,$,api,getTimeout}=checkFixture();
  let finish;
  ctx.fetchAndAuditProtocolModule=()=>new Promise(resolve=>{finish=resolve;});
  const button=$('#l1-proto-recheck');
  const job=button.onclick();
  assert.equal($('#l1-check-stop').hidden,false);
  if(reason==='stop')$('#l1-check-stop').onclick();
  else getTimeout()();
  await job;
  const title=reason==='stop'?'已停止等待':'逾時';
  assert.equal(getTimeout(),null);
  assert.equal($('#l1-check-stop').hidden,true);
  assert.equal($('#l1-result-protoWatch').textContent,title);
  assert.equal(button.disabled,true);
  assert.equal($('#l1-guard-rescan').disabled,false);
  Object.assign(ctx.protoWatchState,{checked:true,changedFromAcked:true,riskLevel:'warn',
    current:{byteLen:131,sha1:'0123456789ab'}});
  finish(ctx.protoWatchState);
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(button.disabled,false);
  assert.equal($('#l1-result-protoWatch').textContent,title);
  assert.equal($('#l1-proto-ack').disabled,true);
  const report=api.share();
  assert.equal(report.protoWatch.current,null);
  assert.equal(report.protoWatch[reason==='stop'?'stopped':'timedOut'],true);
  assert.ok(report.unavailable.includes('protoWatch'));
  ctx.fetchAndAuditProtocolModule=()=>({...ctx.protoWatchState,current:{byteLen:190,sha1:'001122334455'}});
  await button.onclick();
  assert.equal($('#l1-core-coverage').textContent,'1/5');
  assert.match($('#l1-core-export-status').textContent,/與上次相比/);
});

test('manual check history is capped, has no source data, and can be cleared independently',async()=>{
  const {ctx,$,api}=checkFixture();
  ctx.fetchAndAuditProtocolModule=()=>({checked:true,riskLevel:'safe',
    current:{sha1:'0123456789ab',byteLen:91,url:'private-test',rawText:'private-test'}});
  for(let i=0;i<7;i++)await $('#l1-proto-recheck').onclick();
  assert.equal(api.recentChecks.length,5);
  assert.doesNotMatch(JSON.stringify(api.recentChecks),/private-test|0123456789ab/);
  assert.match($('#l1-recent-lines').textContent,/與上次狀態相同/);
  $('#l1-check-clear').onclick();
  assert.equal(api.recentChecks.length,0);
  assert.equal($('#l1-recent-lines').textContent,'');
  assert.equal($('#l1-core-coverage').textContent,'1/5');
});

test('sensitive copies never put data into the document when the clipboard API is missing',async()=>{
  let attempts=0;
  const copy=vm.runInNewContext(part('async function __edCopyText(', 'function __edDownloadFile(')+'\n__edCopyText',{
    navigator:{},document:{createElement(){attempts++;throw Error('unexpected fallback');}}
  });
  await assert.rejects(copy('private-test',{noFallback:true,throwOnFail:true}),/剪貼簿/);
  assert.equal(attempts,0);
});

test('a pending source download stays cancelled after a mask and unmask cycle',()=>{
  const downloads=[];
  const ctx={maskEpoch:1,systemMasked:()=>false,coreMessage(){},__edDownloadFile:name=>downloads.push(name)};
  const make=vm.runInNewContext(part('function protectedDownload()', "\nfor(const id of ['l1-prof-card','l1-login-card'])")+'\nprotectedDownload',ctx);
  const old=make();
  ctx.maskEpoch++;
  assert.throws(()=>old('first'),/已取消/);
  make()('second');
  assert.deepEqual(downloads,['second']);
});

test('preview locks the exact payload then clears both display and snapshot after one minute',()=>{
  const ctx=fixture(), {$}=ctx;
  let expire=null,samples=0;
  for(const id of ['#l1-core-diag-box','#l1-privacy-security-box'])$(id).addEventListener=()=>{};
  for(const id of ['#l1-core-payload','#l1-privacy-payload'])$(id).querySelector=()=>$(id+' pre');
  Object.assign(ctx,{
    activePreview:null,previewTimer:0,reportExtras:{checked:false},
    coreMessage:()=>{},privacyMessage:()=>{},sysSummaryForSharing:()=>({sample:++samples}),
    setTimeout(fn,ms){assert.equal(ms,60000);expire=fn;return 1;},
    clearTimeout(){expire=null;}
  });
  const get=vm.runInNewContext(part('function clearSharePreview(', 'function coreMessage(')+'\nshareSnapshot',ctx);
  $('#l1-core-preview').onclick();
  const first=get('core');
  assert.equal(first.text,$('#l1-core-payload pre').textContent);
  assert.equal(first.data.sample,1);
  assert.equal(get('core'),first);
  expire();
  assert.equal(ctx.activePreview,null);
  assert.equal($('#l1-core-payload pre').textContent,'');
  assert.equal($('#l1-core-payload').hidden,true);
  assert.equal(get('core'),null);
  assert.equal(samples,1);
  $('#l1-core-preview').onclick();
  assert.equal(get('core').data.sample,2);
});
