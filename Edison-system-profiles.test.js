'use strict';

// Only run the profile and form handlers. All storage, timers, UI and network
// calls are isolated in memory, independently for each test.
const test = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const vm = require('node:vm');
const source = readFileSync(join(__dirname, 'Edison修改器-latest.user.js'), 'utf8');
function section(start, end) {
  const a = source.indexOf(start), b = source.indexOf(end, a);
  assert.ok(a >= 0 && b > a, start);
  return source.slice(a, b);
}
const profileScript = new vm.Script([
  section('const SETTINGS_KEY=', 'const __hasGmStorage='),
  section('function cleanHuntBookmarks(', 'function ensureSharedHuntBookmarks('),
  section('function cleanProfileName(', 'const TAB_PROFILE_KEY='),
  section('const profileStore=', 'function readTabProfileName('),
  section('let __profileDiskRawCache=', 'function loadProfileStore('),
  section('let __saveSettingsDebounceTimer=', 'let profilePostEnterTimers='),
  section('function localSyncBootCfg(', 'localSyncStartLifecycle();'),
  section('const SYS_SYNC_ALL_KEYS=', 'function __privacySnapshotIdentity('),
  section('function readLoginSecret(', 'function saveLoginSecret('),
  section('function loginReadInputs(', 'function loginRefreshUI('),
  '({profileStore,localSync,PROFILES_KEY,LOCAL_SYNC_CFG_KEY,SHARED_HUNT_BOOKMARKS_KEY,DEFAULT_PROFILE_NAME,' +
    'saveSettings,saveSettingsDebounced,persistProfileStore,exportAllProfilesBundle,importAllProfilesBundle,' +
    'renameProfile,deleteProfile,switchProfile,localSyncRun,localSyncWriteCfg,localSyncReadCfg,localSyncNormalizeUrl,loginReadInputs})'
].join('\n'));

function setup() {
  const disk = new Map(), writes = [], effects = [], pending = [], blocked = new Set(), timers = new Map();
  const fields = {
    's-login-account': { value:'Alice' }, 's-login-password': { value:'old-secret' },
    's-login-remember': { checked:true }
  };
  const noop = () => {};
  const env = {
    __hasGmStorage:true, __edSettingsRev:0, EDISON_VERSION:'test', TOWN_LIST_MAX:5, AUTO_SPELL_RULE_COUNT:1,
    __EDISON_LOCAL_SYNC_CFG:{ token:'a'.repeat(64), syncSecrets:false },
    window:{}, __edOn:noop, edWatchKey:noop, writeTabProfileName:noop,
    sysPrivateSessionChanged:noop,
    __r0:{ L1_MOD:{loginAccount:'Alice',loginRemember:true,bgTickMs:50} },
    clamp:(n,a,b,f) => Number.isFinite(+n) ? Math.max(a,Math.min(b,+n)) : f,
    __privacyVirtualCache:{}, validTownTypeId:()=>false, detectLiveCharName:()=>'', loginIsSharedProfile:()=>false,
    setTimeout(fn) { const id=Symbol(); timers.set(id,fn); return id; },
    clearTimeout(id) { timers.delete(id); },
    edStoreGet:k => disk.get(k) ?? null,
    edStoreSet(k,v) { if(blocked.has(k)) return false; writes.push(k); disk.set(k,v); return true; },
    GM_xmlhttpRequest:req => pending.push(req),
    applySettingsToMod(settings) { effects.push('apply'); Object.assign(env.__r0.L1_MOD,settings); },
    deleteLoginProfileSecret:n => effects.push('delete:'+n),
    renameLoginProfileSecret:(a,b) => effects.push('rename:'+a+':'+b),
    uiEl:k => fields[k], loginPassword:'old-secret', loginReadTabPin:()=>null,
    loginSecretProfKey:()=>'A', loginSecretAcctKey:a=>a.toLowerCase(),
    loginEffectiveSlot:()=>1, loginState:()=>null, loginWriteTabPin:noop, loginResolveTabAccount:()=>({account:''}),
    loginResetDomTouch:noop, loginFillGameForm:noop, saveLoginSecret:a=>effects.push('save:'+a),
    readGmSecretMap:()=>({bob:'new-secret'}), readGmProfileSecretMap:()=>({A:{a:'alice',p:'old-secret'}}),
    readSessionSecretStore:()=>({map:{},profMap:{},def:'unbound-secret'}), GM_getValue:()=>'unbound-secret',
    PK_RANDOM_WL_DEFAULTS:[], PK_RANDOM_WL_V2_ADD:[], PK_RANDOM_WL_V3_ADD:[], PK_RANDOM_WL_V4_ADD:[], PK_RANDOM_WL_V5_ADD:[]
  };
  for (const name of ['AutoSpellRules','PkBlacklist','PkRandomWhitelist','PkSpellRules','PkBuffRules','PkEquipSet','AutoPkWhitelist',
    'AutoWaypoints','Blacklist','BlacklistAction','BlacklistRules','TownTypeNames','MarketItemFloors',
    'MobName','SquadFocusPeers','SquadBuffRules','PathHuntRoutes']) env['clean'+name] = () => [];
  const api = profileScript.runInNewContext(env);
  const {profileStore:p,localSync:sync,PROFILES_KEY:key,DEFAULT_PROFILE_NAME:shared}=api;
  p.activeName='A';
  p.charBindings.one='A';
  p.profiles.A={name:'A',charName:'one',updatedAt:4,settings:{...env.__r0.L1_MOD}};
  p.profiles[shared]={name:shared,updatedAt:3,settings:{}};
  assert.equal(api.persistProfileStore({replaceAll:true,fromLocalSync:true}),true);
  writes.length=0;
  function reply(data) { pending.shift().onload({status:200,responseText:JSON.stringify({ok:true,...data})}); }
  return {...api,env,p,sync,key,fields,disk,pending,writes,blocked,effects,reply,timers};
}
const bundle = profiles => ({format:'edison-mod-profiles',schemaVersion:1,profiles});
const row = tick => ({settings:{bgTickMs:tick}});

test('invalid imports and duplicate normalized names leave pending edits intact', () => {
  const e=setup();
  e.saveSettingsDebounced();
  for(const profiles of [[],{A:null},{A:[]},{A:{settings:{}}},{A:{settings:'bad'}},{A:{bad:1}},
    {constructor:row(100)}, {A:row(50),' A ':row(100)}]) {
    assert.throws(()=>e.importAllProfilesBundle(bundle(profiles)));
  }
  assert.equal(e.p.profiles.A.settings.bgTickMs,50);
  assert.equal(e.timers.size,1);
  assert.deepEqual(e.writes,[]);
  assert.deepEqual(e.effects,[]);
});

test('valid imports retain pending edits, ignore invalid bindings, and export without secrets', () => {
  const e=setup();
  e.env.__r0.L1_MOD.bgTickMs=33;
  e.saveSettingsDebounced();
  const data=bundle({B:{settings:{bgTickMs:100,loginPassword:'never-export'}},A:null});
  data.charBindings={one:'B',two:'A'};
  const result=e.importAllProfilesBundle(data);
  assert.equal(result.added,1);
  assert.equal(result.skipped,1);
  assert.equal(e.p.charBindings.one,'B');
  assert.equal(e.p.charBindings.two,undefined);
  const out=e.exportAllProfilesBundle();
  assert.equal(out.profiles.A.settings.bgTickMs,33);
  assert.equal(out.profiles.B.settings.bgTickMs,100);
  assert.doesNotMatch(JSON.stringify(out),/never-export|old-secret|loginPassword/);
});

test('failed writes cannot switch profiles, change bindings, or move or delete secrets', () => {
  const e=setup();
  e.blocked.add(e.key);
  assert.equal(e.renameProfile('A','B').ok,false);
  assert.equal(e.deleteProfile('A').ok,false);
  assert.equal(e.switchProfile('B',{createIfMissing:true}).ok,false);
  assert.throws(()=>e.importAllProfilesBundle({...bundle({A:row(33)}),sharedHuntBookmarks:[{map:9,x:2,y:3}]}),/無法寫入/);
  assert.equal(e.p.activeName,'A');
  assert.equal(e.p.charBindings.one,'A');
  assert.equal(e.p.profiles.A.settings.bgTickMs,50);
  assert.equal(e.p.profiles.B,undefined);
  assert.deepEqual(e.effects,[]);
  assert.deepEqual(e.writes,[]);
  e.blocked.clear();
  assert.equal(e.renameProfile('A','B').ok,true);
  assert.equal(e.p.charBindings.one,'B');
  assert.equal(e.deleteProfile('B').ok,true);
  assert.equal(e.p.charBindings.one,undefined);
  assert.equal(e.p.activeName,e.DEFAULT_PROFILE_NAME);
  assert.deepEqual(e.effects,['rename:A:B','delete:B','apply']);
});

test('separate bookmark write errors are reported after successful profile import', () => {
  const e=setup();
  e.blocked.add(e.SHARED_HUNT_BOOKMARKS_KEY);
  const result=e.importAllProfilesBundle({...bundle({B:row(33)}),sharedHuntBookmarks:[{map:9,x:2,y:3}]});
  assert.equal(result.bookmarksSaved,false);
  assert.equal(e.p.profiles.B.settings.bgTickMs,33);
});

test('account field changes never persist the previous password or reuse a generic fallback', () => {
  const e=setup();
  const changes=[];
  e.env.sysPrivateSessionChanged=(...args)=>changes.push(args);
  const edit = account => {
    e.fields['s-login-account'].value=account;
    e.loginReadInputs({accountChangedOnly:true,debounced:true});
    assert.equal(e.fields['s-login-password'].value,'');
    e.loginReadInputs({accountChangedOnly:true});
    return e.fields['s-login-password'].value;
  };
  assert.equal(edit('Bob'),'new-secret');
  assert.equal(edit('Carol'),'');
  assert.ok(changes.length>=2);
  assert.ok(changes.every(args=>args.length===0),'privacy cleanup never receives account or password data');
  assert.deepEqual(e.effects,[]);
});

test('connection configuration rejects invalid local ports and preserves prior settings on write failure', () => {
  const e=setup();
  for(const url of ['http://localhost:0','http://localhost:65536','http://127.0.0.1:12/path','http://example.test']) {
    assert.equal(e.localSyncNormalizeUrl(url),'');
  }
  assert.equal(e.localSyncNormalizeUrl('http://localhost:65535/'),'http://localhost:65535');
  e.blocked.add(e.LOCAL_SYNC_CFG_KEY);
  assert.equal(e.localSyncWriteCfg({enabled:false}),null);
  assert.equal(e.localSyncReadCfg().enabled,true);
});

test('manual sync flushes pending edits and ignores a POST reply superseded by later edits', async () => {
  const e=setup();
  e.env.__r0.L1_MOD.bgTickMs=33;
  e.saveSettingsDebounced();
  const active=e.localSyncRun();
  const payload=JSON.parse(e.pending[0].data);
  assert.equal(payload.profilesData.profiles.A.settings.bgTickMs,33);
  assert.equal(payload.secretsData,null);
  e.env.__r0.L1_MOD.bgTickMs=100;
  assert.equal(e.saveSettings(),true);
  e.reply({...payload,rev:9});
  assert.equal((await active).code,'dirty');
  assert.equal(JSON.parse(e.disk.get(e.key)).profiles.A.settings.bgTickMs,100);
  assert.equal(e.sync.lastRev,0);
  assert.equal(e.timers.size,1);
});

test('sync disabled in flight neither applies stale data nor changes status to connected', async () => {
  const e=setup();
  const active=e.localSyncRun();
  e.localSyncWriteCfg({enabled:false});
  e.reply({profilesData:{profiles:{B:row(33)}},rev:13});
  assert.equal((await active).code,'config-changed');
  assert.equal(e.sync.lastRev,0);
  assert.equal(e.p.activeName,'A');
  assert.deepEqual(e.writes,[e.LOCAL_SYNC_CFG_KEY]);
});

test('failed POST is retried by merging local changes before the next read-only poll', async () => {
  const e=setup();
  e.sync.lastSyncAt=1;
  e.sync.lastRev=7;
  const first=e.localSyncRun();
  e.pending.shift().onerror();
  assert.equal((await first).ok,false);
  const second=e.localSyncRun('poll','poll');
  assert.equal(e.pending[0].method,'POST');
  e.reply({...JSON.parse(e.pending[0].data),rev:8});
  assert.equal((await second).ok,true);
  assert.equal(e.sync.lastRev,8);
  const poll=e.localSyncRun('poll','poll');
  assert.equal(e.pending[0].method,'GET');
  e.reply({rev:8});
  assert.equal((await poll).unchanged,true);
});

test('remote data is not marked synced when browser storage refuses the write', async () => {
  const e=setup();
  e.blocked.add(e.key);
  const active=e.localSyncRun();
  e.reply({profilesData:{profiles:{B:row(33)}},rev:2});
  assert.equal((await active).code,'storage');
  assert.equal(e.p.activeName,'A');
  assert.equal(e.sync.lastRev,0);
  assert.deepEqual(e.effects,[]);
});

test('disabled secret sync also opts out when polling a new revision', async () => {
  const e=setup();
  e.sync.lastSyncAt=1;
  e.sync.lastRev=7;
  const poll=e.localSyncRun('poll','poll');
  e.reply({rev:8});
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(e.pending[0].method,'POST');
  const sent=JSON.parse(e.pending[0].data);
  assert.deepEqual(sent,{syncSecrets:false});
  e.reply({profilesData:{profiles:{A:row(33)}},secretsData:null,rev:8});
  assert.equal((await poll).ok,true);
  assert.equal(e.sync.lastRev,8);
  assert.equal(e.p.profiles.A.settings.bgTickMs,33);
});

test('one-off settings sync never sends or imports passwords, even when the preference is on', async () => {
  for(const enabled of [true,false]){
    const e=setup();
    const cfg=e.localSyncWriteCfg({enabled,syncSecrets:true});
    const saved=e.disk.get(e.LOCAL_SYNC_CFG_KEY);
    e.sync.lastRev=6;
    e.sync.lastSyncAt=1;
    e.env.readGmProfileSecretMap=e.env.readGmSecretMap=()=>{throw new Error('secret read');};
    e.env.writeGmProfileSecretMap=e.env.writeGmSecretMap=()=>{throw new Error('secret write');};
    e.env.__r0.L1_MOD.bgTickMs=33;
    e.saveSettingsDebounced();
    const run=e.localSyncRun('manual','profiles-only');
    assert.equal(e.pending.length,1);
    const sent=JSON.parse(e.pending[0].data);
    assert.equal(sent.syncSecrets,false);
    assert.equal(sent.secretsData,null);
    assert.equal(sent.profilesData.profiles.A.settings.bgTickMs,33);
    assert.doesNotMatch(e.pending[0].data,/old-secret|new-secret|unbound-secret/);
    e.reply({profilesData:{profiles:{A:row(33),B:row(100)}},secretsData:{accountSecrets:{alice:{p:'ignore-me'}}},rev:9});
    const r=await run;
    assert.equal(r.ok,true);
    assert.equal(r.rev,9);
    assert.equal(e.p.profiles.B.settings.bgTickMs,100);
    assert.equal(e.env.loginPassword,'old-secret');
    assert.equal(e.sync.lastRev,6,'a settings-only reply cannot mark the secret store up to date');
    assert.equal(e.localSyncReadCfg(),cfg);
    assert.equal(e.disk.get(e.LOCAL_SYNC_CFG_KEY),saved);
    assert.equal(e.pending.length,0);
    assert.equal(e.timers.size,0);
  }
});

test('busy and interrupted settings-only requests cannot enqueue an ordinary sync', async () => {
  const e=setup();
  e.localSyncWriteCfg({enabled:false,syncSecrets:true});
  const run=e.localSyncRun('manual','profiles-only');
  assert.equal((await e.localSyncRun('manual','profiles-only')).code,'profiles-busy');
  assert.equal((await e.localSyncRun('manual','sync')).code,'profiles-busy');
  assert.equal(e.pending.length,1);
  const sent=JSON.parse(e.pending[0].data);
  e.env.__r0.L1_MOD.bgTickMs=100;
  e.saveSettings();
  e.reply({...sent,rev:9});
  assert.equal((await run).code,'dirty');
  assert.equal(e.sync.queuedReason,'');
  assert.equal(e.timers.size,0);
  assert.equal(e.pending.length,0);
  assert.equal(e.sync.inFlight,false);
  assert.equal(e.sync.profilesOnly,false);
  assert.equal(e.p.profiles.A.settings.bgTickMs,100);
  const ordinary=e.localSyncRun();
  assert.equal(JSON.parse(e.pending[0].data).syncSecrets,true);
  assert.equal((await e.localSyncRun('manual','profiles-only')).code,'profiles-busy');
  e.pending.shift().onerror();
  assert.equal((await ordinary).ok,false);
  assert.equal(e.timers.size,0);
});

test('a one-off reply is discarded after a settings change and a network error does not schedule a full merge', async () => {
  const e=setup();
  e.localSyncWriteCfg({syncSecrets:true});
  const first=e.localSyncRun('manual','profiles-only');
  e.localSyncWriteCfg({syncSecrets:false});
  e.reply({profilesData:{profiles:{B:row(33)}},rev:9});
  assert.equal((await first).code,'config-changed');
  assert.equal(e.p.activeName,'A');
  e.localSyncWriteCfg({syncSecrets:true});
  const second=e.localSyncRun('manual','profiles-only');
  e.pending.shift().ontimeout();
  assert.equal((await second).code,'timeout');
  assert.match(e.sync.status,/這次只同步設定/);
  assert.equal(e.timers.size,0);
  assert.ok(!e.sync.needsMerge);
  assert.equal(e.sync.queuedReason,'');
});

test('the panel allows a password opt-out while auto sync is off and prevents conflicting manual clicks', async () => {
  const e=setup(), controls=new Map(), messages=[];
  e.localSyncWriteCfg({enabled:false,syncSecrets:true});
  function $(selector) {
    if(!controls.has(selector))controls.set(selector,{disabled:false});
    return controls.get(selector);
  }
  vm.runInNewContext(section('const refreshLocalSyncUI=',"$('#l1-lsync-cfg-toggle').onclick="), {
    $,localSync:e.sync,localSyncReadCfg:e.localSyncReadCfg,localSyncWriteCfg:e.localSyncWriteCfg,
    localSyncRun:e.localSyncRun,localSyncHasXhr:()=>true,__hasGmStorage:true,
    uiActiveEl:()=>null,uiSectionActive:()=>false,systemMasked:()=>false,refreshProfileUI:msg=>messages.push(msg)
  });
  const passwords=$('#s-lsync-secrets'), ordinary=$('#l1-lsync-now'), once=$('#l1-lsync-profiles-only');
  assert.equal(passwords.checked,true);
  assert.equal(passwords.disabled,false);
  passwords.onchange({target:{checked:false}});
  assert.equal(e.localSyncReadCfg().syncSecrets,false);
  assert.equal(e.localSyncReadCfg().enabled,false);
  assert.equal(e.pending.length,0);
  passwords.onchange({target:{checked:true}});
  const run=once.onclick();
  assert.equal(ordinary.disabled,true);
  assert.equal(once.disabled,true);
  await ordinary.onclick();
  assert.equal(e.pending.length,1);
  const sent=JSON.parse(e.pending[0].data);
  assert.equal(sent.syncSecrets,false);
  assert.equal(sent.secretsData,null);
  e.reply({...sent,rev:12});
  await run;
  assert.equal(ordinary.disabled,false);
  assert.equal(once.disabled,false);
  assert.equal(passwords.checked,true);
  assert.match(messages.at(-1),/未同步密碼/);
});

test('invalid profile responses cannot wipe existing data', async () => {
  for (const profiles of [[null],{}, {A:{}}, {A:{settings:[]}}, {A:{settings:{unknown:true}}},
    {A:row(33),' A ':row(50)}, {constructor:row(50)}]) {
    const e=setup();
    const active=e.localSyncRun();
    e.reply({profilesData:{profiles},rev:99});
    assert.equal((await active).code,'bad-response');
    assert.equal(e.sync.lastRev,0);
    assert.equal(e.p.activeName,'A');
    assert.deepEqual(e.writes,[]);
  }
});

test('system batch is idempotent and only changes shared system fields', () => {
  const e=setup();
  const c=e.env.__r0.L1_MOD;
  Object.assign(c,{sysMemWarnMb:4096,sysMuteMode:'bg',privacyFpSalt:'abcd',privacyVirtualProfile:'rx6600'});
  assert.ok(e.saveSettings());
  const stamp=e.p.profiles.A.updatedAt;
  const first=e.env.__r0.__L1_sysApplyToAllProfiles();
  assert.equal(first.ok,true);
  assert.equal(first.changed,1);
  assert.equal(first.count,2);
  const dest=e.p.profiles[e.DEFAULT_PROFILE_NAME].settings;
  assert.equal(dest.sysMemWarnMb,4096);
  assert.equal(dest.sysMuteMode,'bg');
  for(const k of ['loginAccount','privacyFpSalt','privacyVirtualProfile'])assert.notEqual(dest[k],c[k]);
  assert.equal(e.p.profiles.A.updatedAt,stamp);
  assert.equal(e.p.charBindings.one,'A');
  const count=e.writes.length;
  assert.equal(e.env.__r0.__L1_sysApplyToAllProfiles().changed,0);
  assert.equal(e.writes.length,count);
});

test('failed system batch rolls back changes without scheduling a sync', () => {
  const e=setup();
  const before=JSON.stringify(e.p.profiles);
  e.blocked.add(e.key);
  e.env.__r0.L1_MOD.bgTickMs=100;
  const result=e.env.__r0.__L1_sysApplyToAllProfiles();
  assert.equal(result.ok,false);
  assert.equal(JSON.stringify(e.p.profiles),before);
  assert.equal(e.timers.size,0);
  assert.deepEqual(e.writes,[]);
});
