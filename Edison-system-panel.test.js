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

test('system tab version bar and EDISON_VERSION stay in sync with userscript @version',()=>{
  const headerVer=/^\/\/\s*@version\s+(\S+)/m.exec(source)?.[1];
  const constVer=/const EDISON_VERSION='([^']+)'/.exec(source)?.[1];
  assert.ok(headerVer&&constVer);
  assert.equal(constVer,headerVer);
  assert.match(source,/id="l1-sys-ver-bar"/);
  assert.match(source,/id="l1-sys-update-now"[^>]*>🔄 更新版本<\/button>/);
  assert.match(source,/id="s-sys-auto-update-on"/);
  assert.match(source,/@updateURL\s+https:\/\/raw\.githubusercontent\.com\/nick1122\/edison-project\/main\/Edison%E4%BF%AE%E6%94%B9%E5%99%A8-latest\.user\.js/);
  assert.match(source,/@downloadURL\s+https:\/\/raw\.githubusercontent\.com\/nick1122\/edison-project\/main\/Edison%E4%BF%AE%E6%94%B9%E5%99%A8-latest\.user\.js/);
  assert.match(source,/@connect\s+raw\.githubusercontent\.com/);
});

test('manual version update supports loader forceRedownload, GitHub fallback, and cache-before-reload',async()=>{
  const crypto=require('node:crypto');
  const hotCode=part("const EDISON_GITHUB_RAW_URL=",'function monitorSendControlAck(');
  const makeRemoteScript=(ver)=>`// ==UserScript==\n// @version ${ver}\n// ==/UserScript==\nconst EDISON_VERSION='${ver}';const EDISON_CORE_ABI='core-abi-v1';\n`+'a'.repeat(52000);
  const sha1=(s)=>crypto.createHash('sha1').update(s).digest('hex');

  function makeHotCtx(opts={}){
    const LOADER_SYM=Symbol.for('edison.loader.api.v1');
    const CORE_SYM=Symbol.for('__w_rt_core_args_v1');
    const HANDOFF_SYM=Symbol.for('__w_rt_hot_handoff_v1');
    const saved=[];
    const gmUrls=[];
    const headUrls=[];
    let disposed=0;
    const win={};
    if(opts.coreSlot!==null)win[CORE_SYM]=opts.coreSlot||{coreAbi:'core-abi-v1',args:[]};
    if(opts.loaderApi)win[LOADER_SYM]=opts.loaderApi;
    const ctx={
      window:win,
      __r0:{},
      __ED_CORE_ARGS_SYM:CORE_SYM,
      __ED_LOADER_API_SYM:LOADER_SYM,
      __ED_HANDOFF_SYM:HANDOFF_SYM,
      EDISON_VERSION:opts.curVer||'7.2.61-gemini',
      EDISON_CORE_ABI:'core-abi-v1',
      __bootState:{hotStats:{lastSha1:opts.curSha||'',lastErr:''},autoUpdate:opts.autoUpdate||null},
      __edScope:{disposed:false},
      pk:opts.pk||{enabled:false},
      myAutoOn:false,
      __edSha1Hex:async(t)=>sha1(t),
      __edGmGetLocalText:async(url)=>{gmUrls.push(url);return opts.onGet(url);},
      __edGmHeadMeta:opts.onHead?(async(url)=>{headUrls.push(url);return opts.onHead(url);}):undefined,
      __edShowHotToast(){},
      __edDispose(){disposed++;},
      __natSetTo(){},
      location:{reload(){}},
      console
    };
    const fn=vm.runInNewContext(hotCode+'\n__edPerformHotUpdate',ctx);
    return {fn,gmUrls,headUrls,saved,ctx,getDisposed:()=>disposed};
  }

  // 1) Already up-to-date: passes forceRedownload:true to loader and skips swap cleanly
  const sameScript=makeRemoteScript('7.2.61-gemini');
  const sameSha=sha1(sameScript);
  let seenFetchOpts=null;
  const upToDate=makeHotCtx({
    curVer:'7.2.61-gemini',
    curSha:sameSha,
    loaderApi:{
      loader:'github',
      fetchLatest:async(o)=>{seenFetchOpts=o;return{ok:true,code:sameScript,meta:{version:'7.2.61-gemini',sha1:sameSha}};},
    }
  });
  const r1=await upToDate.fn({force:false,forceRedownload:true,allowGithubFallback:true,cacheBeforeReload:true});
  assert.equal(seenFetchOpts.forceRedownload,true);
  assert.equal(r1.ok,true);
  assert.equal(r1.skipped,true);
  assert.match(r1.detail,/已是最新版本/);

  // 2) Loader fails & no coreSlot: falls back to GitHub Raw, saves into loader cache, and returns needsReload+cachedNew
  const newerScript=makeRemoteScript('7.2.62-gemini');
  const cachedCalls=[];
  const fallback=makeHotCtx({
    curVer:'7.2.61-gemini',
    curSha:sameSha,
    coreSlot:null,
    loaderApi:{
      loader:'local',
      fetchLatest:async()=>{throw new Error('local offline');},
      saveCache:(code,meta)=>{cachedCalls.push({len:code.length,meta});}
    },
    onGet:(url)=>{
      assert.match(url,/raw\.githubusercontent\.com\/nick1122\/edison-project\/main\//);
      return newerScript;
    }
  });
  const r2=await fallback.fn({force:false,forceRedownload:true,allowGithubFallback:true,cacheBeforeReload:true});
  assert.equal(r2.ok,false);
  assert.equal(r2.needsReload,true);
  assert.equal(r2.cachedNew,true);
  assert.equal(r2.toVersion,'7.2.62-gemini');
  assert.equal(r2.via,'github-raw');
  assert.equal(cachedCalls.length,1);
  assert.equal(cachedCalls[0].meta.version,'7.2.62-gemini');

  // 3) Semver downgrade protection: refuses to downgrade 7.2.61 -> 7.2.59 when force is false
  const olderScript=makeRemoteScript('7.2.59-gemini');
  const down=makeHotCtx({
    curVer:'7.2.61-gemini',
    curSha:sameSha,
    loaderApi:{
      loader:'github',
      fetchLatest:async()=>({ok:true,code:olderScript,meta:{version:'7.2.59-gemini',sha1:sha1(olderScript)}})
    }
  });
  const r3=await down.fn({force:false,allowGithubFallback:false});
  assert.equal(r3.ok,true);
  assert.equal(r3.skipped,true);
  assert.equal(r3.skippedDowngrade,true);
  assert.equal(down.getDisposed(),0);

  // 4) Combat/PK busy deferral: caches update and marks pending without disrupting PK
  const deferSaved=[];
  const busyPk=makeHotCtx({
    curVer:'7.2.61-gemini',
    curSha:sameSha,
    pk:{enabled:true},
    loaderApi:{
      loader:'github',
      fetchLatest:async()=>({ok:true,code:newerScript,meta:{version:'7.2.62-gemini',sha1:sha1(newerScript)}}),
      saveCache:(code,meta)=>{deferSaved.push(meta.version);}
    }
  });
  const r4=await busyPk.fn({force:false,deferIfBusy:true,allowGithubFallback:false});
  assert.equal(r4.ok,true);
  assert.equal(r4.deferred,true);
  assert.equal(busyPk.getDisposed(),0);
  assert.deepEqual(deferSaved,['7.2.62-gemini']);
  assert.equal(busyPk.ctx.__bootState.autoUpdate.pending.version,'7.2.62-gemini');

  // 5) Lightweight HEAD ETag check: skips full download (0 GET calls) when GitHub ETag unchanged
  const headSkip=makeHotCtx({
    curVer:'7.2.61-gemini',
    curSha:sameSha,
    autoUpdate:{lastCheckAt:0,lastOkAt:0,lastSource:'github-raw',lastGhEtag:'"abc123"',lastGhLen:52100,pending:null,failSha:'',failCount:0,lastErr:''},
    onHead:()=>({etag:'"abc123"',len:52100,status:200}),
    onGet:(url)=>{
      if(url.includes('/script/meta'))throw new Error('local offline');
      throw new Error('must NOT download full body when ETag matches');
    }
  });
  const r5=await headSkip.fn({force:false,lightweight:true,allowGithubFallback:true});
  assert.equal(r5.ok,true);
  assert.equal(r5.skipped,true);
  assert.equal(r5.via,'github-head');
  assert.equal(headSkip.headUrls.length,1);
});

test('native AUTO template clone preserves positive sell and negative delete IDs up to maxSell and sets flag 8192',()=>{
  const naStart=source.indexOf('const __naClamp=');
  const naEnd=source.indexOf('__r0.__L1_nativeAutoCtl=',naStart);
  assert.ok(naStart>0&&naEnd>naStart,'could not locate nativeAuto snapshot/patch helpers');
  const sent=[];
  const makeList=[];
  for(let i=1;i<=85;i++)makeList.push(40000+i);
  makeList.push(-40901,-40902,-40903); // auto-delete items beyond index 80!
  const ctx={
    In:{
      inWorld:true,
      st:{type:2},
      autoSettings:{
        flags:8192,
        maxSell:100,
        sell:makeList,
        buffs:[],boss:{},ignore:{},prio:{},pets:[],
        roamRange:20,teleSec:10,hpPct:70,potion:40010,potKeep:40010
      },
      skillMasks:[]
    },
    __lv:{En:{autoSettings:(s)=>sent.push(s)}},
    __soBySid:()=>null,
    Math,Number,String,Array,Object,Set,Map,JSON,Boolean
  };
  const api=vm.runInNewContext(source.slice(naStart,naEnd)+'\n({snap:__naRead,apply:__naApplyPatch})',ctx);
  const snap=api.snap();
  assert.equal(snap.rawLists.sell.length,88,'must not truncate sell+delete list at 80');
  assert.equal(snap.rawLists.sellOn,true);
  assert.deepEqual(JSON.parse(JSON.stringify(snap.rawLists.sell.slice(-3))),[-40901,-40902,-40903]);

  // Apply to target character whose auto-sell/delete flag 8192 was previously OFF
  ctx.In.autoSettings={
    flags:0,
    maxSell:100,
    sell:[],
    buffs:[],boss:{},ignore:{},prio:{},pets:[],
    roamRange:20,teleSec:10,hpPct:70,potion:40010,potKeep:40010
  };
  const res=api.apply({
    sections:['clone'],
    cloneLists:true,
    rawLists:{
      sell:[...snap.rawLists.sell, 40901], // duplicate abs of -40901 must be deduplicated
      sellOn:true,
      boss:{},ignore:{},prio:{}
    }
  });
  assert.equal(res.ok,true);
  assert.equal(sent.length,1);
  assert.equal(sent[0].sell.length,88);
  assert.ok(sent[0].sell.includes(-40901)&&sent[0].sell.includes(-40903),'negative delete IDs preserved');
  assert.ok(!sent[0].sell.includes(40901),'abs-duplicate positive ID skipped');
  assert.equal(!!(sent[0].flags&8192),true,'master auto-sell/delete flag 8192 enabled');
});
