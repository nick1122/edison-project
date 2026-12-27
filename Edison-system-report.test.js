'use strict';

// Run only the sharing boundary. Fixtures contain synthetic data and no page or network.
const test = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const vm = require('node:vm');
const source = readFileSync(join(__dirname, 'Edison修改器-latest.user.js'), 'utf8');
const start = source.indexOf('__r0.__L1_sysBuildReport=');
const end = source.indexOf('__r0.__L1_bgHasUrgentDue=', start);
assert.ok(start >= 0 && end > start);
const reportScript = new vm.Script(source.slice(start,end)+'\n({report:sysReport,section:sysReportSection})');
const contentTag = '0123456789ab';
const fresh = () => ({checked:true, checking:false, current:{sha1:contentTag,byteLen:112},riskLevel:'safe'});
function setup() {
  const providers = {
    __L1_sysHealthSnapshot: () => ({memOk:true,memMb:132,memTrendMbPerHr:-3.5,rxAgeSec:null}),
    __L1_backgroundDebug: () => ({active:true,requestedMs:100}),
    __L1_renderPerfStats: () => ({estFps:45,capFps:null,stopRenderActive:false}),
    __L1_privacyShieldDebug: () => ({enabled:true,patched:true,profileAudit:{ok:true},selfAudit:{score:98,issues:['placeholder']}}),
    __L1_diagStealthDebug: () => ({patched:true,stealthScore:90}),
    __L1_patchHealthSummary: () => ({ready:true,failed:false,matchedSymbols:12,totalSymbols:12,
      matchedPatches:1,totalPatches:2,cspViolationsCount:0}),
    __L1_coreWatch:fresh,__L1_protoWatch:fresh,__L1_fpWatch:fresh,__L1_diagWatch:fresh,
    __L1_guardWatch: () => ({checked:true,count:3,totalTargets:3,hasUnackedChanges:false,riskLevel:'safe'})
  };
  const env={__r0:providers,EDISON_VERSION:'local-test',__serverHostKey:'s2'};
  return {...reportScript.runInNewContext(env),providers,env};
}

test('full and health summaries preserve valid booleans, null readings, signed trends and content tags',()=>{
  const {report,providers}=setup();
  const data=report(true);
  assert.equal(data.unavailable.length,0);
  assert.equal(data.privacy.privacyScore,98);
  assert.equal(data.privacy.stealthScore,90);
  assert.equal(data.privacy.issueCount,1);
  assert.equal(data.guardWatch.ready,true);
  assert.equal(data.coreWatch.current.sha1,contentTag);
  const healthOnly=JSON.parse(providers.__L1_sysBuildReport());
  assert.equal(healthOnly.coreWatch,undefined);
  assert.equal(healthOnly.health.memTrendMbPerHr,-3.5);
  assert.equal(healthOnly.health.rxAgeSec,null);
  assert.equal(healthOnly.renderPerf.capFps,null);
  assert.equal(healthOnly.renderPerf.stopRenderActive,false);
});

test('core-only reports omit server, privacy, health and performance without invoking those providers',()=>{
  const {providers,report}=setup();
  let reads=0;
  for(const key of ['sysHealthSnapshot','privacyShieldDebug','diagStealthDebug','renderPerfStats','backgroundDebug'])
    providers['__L1_'+key]=()=>{reads++;};
  const minimal=report(true,false);
  assert.equal(reads,0);
  for(const key of ['health','privacy','server','renderPerf','bgClock'])assert.ok(!(key in minimal));
  assert.ok(minimal.patchHealth.complete && minimal.coreWatch.ready);
});

test('a loaded core with absent, empty or incompatible totals is still incomplete',()=>{
  const {providers,report}=setup();
  const base=providers.__L1_patchHealthSummary();
  for(const values of [{totalSymbols:0},{matchedPatches:3},{matchedSymbols:1.1},{cspViolationsCount:null}]){
    providers.__L1_patchHealthSummary=()=>({...base,...values});
    const data=report(true);
    assert.equal(data.patchHealth.complete,false);
    assert.deepEqual([...data.unavailable],['patchHealth']);
  }
});

test('throwing providers and accessors are isolated, and error messages never reach JSON',()=>{
  const {report,providers}=setup();
  const fail=()=>{throw Error('fixture-private');};
  Object.defineProperty(providers,'__L1_sysHealthSnapshot',{get:fail});
  providers.__L1_diagStealthDebug=fail;
  providers.__L1_protoWatch=fail;
  delete providers.__L1_fpWatch;
  providers.__L1_renderPerfStats=()=>({get estFps(){return fail();},drawn:13});
  const data=report(true);
  assert.equal(data.health,null);
  assert.equal(data.privacy.privacyScore,98);
  assert.equal(data.privacy.stealthScore,null);
  assert.equal(data.renderPerf.drawn,13);
  assert.equal(data.coreWatch.ready,true);
  assert.deepEqual([...data.unavailable],['health','privacy','protoWatch','fpWatch']);
  assert.doesNotMatch(JSON.stringify(data),/fixture-private/);
});

test('sharing reads only expected primitive fields and never calls payload conversion hooks',()=>{
  const {report,providers,env}=setup();
  let invoked=0;
  const tainted={toString(){invoked++;return contentTag;},toJSON(){invoked++;return 'private';}};
  env.__serverHostKey='s2/private';
  providers.__L1_privacyShieldDebug=()=>({
    enabled:true,patched:true,groupIndex:71,browserTag:'private',
    selfAudit:{score:301,issues:{length:'private'}},
    profileAudit:{ok:'private',collisionCount:true,groupTabs:2}
  });
  providers.__L1_diagStealthDebug=()=>({patched:true,stealthScore:-3});
  providers.__L1_sysHealthSnapshot=()=>({memOk:1,memMb:true,lagMs:Infinity,memPeakMb:-1,cleanCount:5});
  providers.__L1_coreWatch=()=>({checked:true,current:{sha1:tainted,byteLen:33},riskLevel:tainted});
  const data=report(true);
  assert.equal(data.server,null);
  assert.equal(data.privacy.groupIndex,undefined);
  assert.equal(data.privacy.privacyScore,null);
  assert.equal(data.privacy.stealthScore,null);
  assert.equal(data.privacy.issueCount,null);
  assert.equal(data.privacy.profileAudit,null);
  assert.deepEqual({...data.health},{cleanCount:5});
  assert.equal(data.coreWatch.ready,false);
  assert.equal(data.coreWatch.riskLevel,null);
  assert.doesNotMatch(JSON.stringify(data),/private/);
  assert.equal(invoked,0);
});

test('one-section copies never call unrelated providers or unknown actions',()=>{
  const {section,providers}=setup();
  let other=0;
  providers.__L1_backgroundDebug=providers.__L1_doSomething=()=>{other++;};
  assert.equal(section('coreWatch').current.sha1,contentTag);
  assert.equal(section('privacy').issueCount,1);
  assert.equal(section('doSomething'),null);
  assert.equal(section('__proto__'),null);
  assert.equal(other,0);
});

test('not-yet-loaded or failed watches cannot appear safe using an earlier reading',()=>{
  const {report,providers}=setup();
  providers.__L1_coreWatch=()=>({...fresh(),failed:true});
  providers.__L1_protoWatch=()=>({...fresh(),checking:true});
  providers.__L1_diagWatch=()=>({...fresh(),error:'private'});
  providers.__L1_guardWatch=()=>({checked:true,count:0,totalTargets:9,riskLevel:'safe'});
  providers.__L1_fpWatch=()=>({...fresh(),checked:false});
  const data=report(true);
  for(const key of ['coreWatch','protoWatch','guardWatch','diagWatch','fpWatch']){
    assert.ok(data.unavailable.includes(key));
    assert.equal(data[key].ready,false);
    assert.equal(data[key].riskLevel,null);
    assert.equal(data[key].current,null);
  }
  assert.doesNotMatch(JSON.stringify(data),/private/);
});

test('pending privacy checks omit misleading scores and malformed tags are never shared',()=>{
  const {report,providers}=setup();
  providers.__L1_diagStealthDebug=()=>({patched:false,stealthScore:100});
  providers.__L1_privacyShieldDebug=()=>({enabled:true,patched:false,selfAudit:{score:100}});
  providers.__L1_coreWatch=()=>({...fresh(),current:{sha1:'a'.repeat(32),url:'hxxp://private'}});
  const data=report(true);
  assert.equal(data.privacy.privacyScore,null);
  assert.equal(data.privacy.stealthScore,null);
  assert.equal(data.coreWatch.current,null);
  assert.doesNotMatch(JSON.stringify(data),/private|a{32}/);
});

test('a file count cannot substitute for a missing module and partial checks do not imply safety',()=>{
  const {report,providers}=setup();
  providers.__L1_coreWatch=()=>({checked:true,count:9,checkedAt:91,riskLevel:'safe'});
  providers.__L1_guardWatch=()=>({checked:true,count:3,totalTargets:9,riskLevel:'safe'});
  const data=report(true);
  assert.equal(data.coreWatch.ready,false);
  assert.equal(data.coreWatch.count,undefined);
  assert.equal(data.guardWatch.partial,true);
  assert.equal(data.guardWatch.riskLevel,null);
  assert.deepEqual([...data.unavailable],['coreWatch','guardWatch']);
  providers.__L1_guardWatch=()=>({checked:true,count:3,totalTargets:9,riskLevel:'warn'});
  assert.equal(report(true).guardWatch.riskLevel,'warn');
});

test('incomplete, mismatched and untrusted module results never publish a current reading',()=>{
  const {section,providers}=setup();
  const valid=fresh();
  const missing={...valid};
  delete missing.checked;
  for(const entry of [
    missing, {...valid,checked:1}, {...valid,checking:'false'}, {...valid,failed:0},
    {...valid,checkedAt:-4}, {...valid,riskLevel:'unsupported'},
    {...valid,current:{sha1:contentTag}}, {...valid,current:{byteLen:123}},
    {...valid,current:{sha1:contentTag,byteLen:0}},
    {...valid,current:{sha1:contentTag,byteLen:1.5}},
    {...valid,current:{sha1:'malformed',byteLen:44}},
    {...valid,current:Object.assign([],valid.current)},
    {...valid,current:{...valid.current,checkedAt:Infinity}}
  ]){
    providers.__L1_coreWatch=()=>entry;
    const current=section('coreWatch');
    assert.equal(current.ready,false);
    assert.equal(current.current,null);
    assert.equal(current.riskLevel,null);
  }
});

test('a malformed or absent guard total never validates a count, but additional files are allowed',()=>{
  const {section,providers}=setup();
  const valid=providers.__L1_guardWatch();
  for(const key of ['count','totalTargets']){
    for(const value of [0,-4,2.25,Number.MAX_SAFE_INTEGER,NaN,undefined,null,'15']){
      providers.__L1_guardWatch=()=>({...valid,[key]:value});
      const summary=section('guardWatch');
      assert.equal(summary.ready,false);
      assert.equal(summary.riskLevel,null);
      assert.equal(summary.current,null);
    }
  }
  providers.__L1_guardWatch=()=>({...valid,count:5});
  assert.equal(section('guardWatch').ready,true);
  assert.equal(section('guardWatch').partial,false);
  assert.equal(section('guardWatch').riskLevel,'safe');
});

test('metrics preserve legitimate decimals but reject impossible values and fractional counts',()=>{
  const {section,providers}=setup();
  providers.__L1_sysHealthSnapshot=()=>({
    memPct:101,memTier:1.4,memWarnMb:4097,cleanCount:2.25,memTrendMbPerHr:-3.5,
    audioCtxCount:2.01,rttMs:11.5,longTask10m:Number.MAX_SAFE_INTEGER,rxAgeSec:0.1
  });
  providers.__L1_renderPerfStats=()=>({drawn:7.1,skipped:4,capFps:0.5,estFps:99999});
  providers.__L1_backgroundDebug=()=>({requestedMs:0,ticks:123,errors:2.5});
  assert.deepEqual({...section('health')},{memTrendMbPerHr:-3.5,rttMs:11.5,rxAgeSec:0.1});
  assert.deepEqual({...section('renderPerf')},{skipped:4,capFps:0.5});
  assert.deepEqual({...section('bgClock')},{ticks:123});
  const baseline=providers.__L1_patchHealthSummary();
  for(const override of [{ready:1},{failed:'false'},{totalPatches:2**41}]){
    providers.__L1_patchHealthSummary=()=>({...baseline,...override});
    assert.equal(section('patchHealth').complete,false);
  }
});

test('untrusted providers and state flags never execute getters or supply inherited readings',()=>{
  const {section,providers}=setup();
  let calls=0;
  const getter=()=>{calls++;return fresh;};
  Object.defineProperty(providers,'__L1_diagWatch',{get:getter});
  assert.equal(section('diagWatch'),null);
  const fromParent=Object.create({__L1_protoWatch:getter});
  Object.setPrototypeOf(providers,fromParent);
  delete providers.__L1_protoWatch;
  assert.equal(section('protoWatch'),null);
  for(const key of ['checking','failed','error']){
    const guarded=Object.defineProperty(fresh(),key,{get:getter});
    providers.__L1_coreWatch=()=>guarded;
    assert.equal(section('coreWatch').current,null);
  }
  assert.equal(calls,0);
});
