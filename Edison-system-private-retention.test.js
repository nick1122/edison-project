'use strict';

// Load only the local retention helpers. No real userscript, storage, game,
// DOM or network functions are available in this isolated VM.
const test = require('node:test');
const assert = require('node:assert/strict');
const {readFileSync} = require('node:fs');
const {join} = require('node:path');
const vm = require('node:vm');
const source = readFileSync(join(__dirname, 'Edison修改器-latest.user.js'), 'utf8');
const start = source.indexOf('function sysNewWatchHistory(');
const end = source.indexOf('function readFpWatchStore(', start);
assert.ok(start >= 0 && end > start);
const helpers = new vm.Script(source.slice(start, end) +
  '\n({read:sysPrivateStoreRead,write:sysPrivateStoreWrite,minimize:sysPrivateMinimize})',
  {filename:'private-watch-retention'});

const privateText = 'sample@example.invalid';
const privateUrl = 'https://example.invalid/module.js?account=' + privateText;
const message = 'request failed for ' + privateText;
const rawHistory = [
  {day:'2024-02-29', count:2, warning:false, who:privateText, notes:message},
  {sha1:'older', timestamp:777, url:privateUrl},
  {day:'2025-02-29', count:-1, warning:'false', error:message}
];
const redactedHistory = [
  {day:'2024-02-29', count:2, warning:false},
  {day:null, count:null, warning:true},
  {day:null, count:null, warning:true}
];
function baseline() {
  return {
    sha1:'abc000000001', byteLen:731, ver:'20261208uw1908',
    url:privateUrl, account:privateText, error:message, checkedAt:999, charLen:37,
    endpoints:['/sample?account='+privateText, '/test#'+privateText, privateUrl, '/users/123456'],
    exports:['sample', privateUrl, privateText, message, '1234567890', {user:privateText}],
    importedNames:['importA'], probes:['probeA'], netHits:['itemA'],
    xorWordCount:7, xorSig:'abcd0001'
  };
}
function original() {
  return {
    version:1, history:rawHistory.slice(), acked:baseline(), user:privateText, details:message,
    lastSeen:{...baseline(), sha1:'abc000000002', byteLen:937, ver:privateText},
    dismissedSha1:'abc000000002'
  };
}
function expected(diag, clear=false) {
  const acked = {
    sha1:'abc000000001', byteLen:731, ver:'20261208uw1908',
    endpoints:['/sample','/test'], exports:['sample']
  };
  const out = {version:1, history:clear?[]:redactedHistory, acked};
  if (diag) {
    Object.assign(acked, {importedNames:['importA'], xorWordCount:7, xorSig:'abcd0001'});
    out.lastSeen = {...acked, sha1:'abc000000002', byteLen:937, ver:''};
    out.dismissedSha1 = 'abc000000002';
  } else {
    Object.assign(acked, {probes:['probeA'], netHits:['itemA']});
  }
  return out;
}

function fixture(diag, gm) {
  const key = (diag?'diag':'fp')+'-test:s3';
  const other = key.replace(':s3',':s4');
  const calls = [];
  function backend(name) {
    const data = new Map([[other,'other server']]);
    const faults = {};
    function run(action, k, update) {
      calls.push({name, action, k});
      if (faults[action] === 'throw') throw new Error(message);
      if (faults[action] !== 'ignore') return update();
    }
    return {
      data, faults,
      getItem:k=>run('get',k,()=>data.get(k)??null),
      setItem:(k,v)=>run('set',k,()=>data.set(k,v)),
      removeItem:k=>run('remove',k,()=>data.delete(k))
    };
  }
  const primary = backend('gm'), local = backend('local');
  const api = helpers.runInNewContext({
    __hasGmStorage:gm, localStorage:local, sysWatchRevisionSeen:new Set(),
    GM_getValue:primary.getItem, GM_setValue:primary.setItem
  });
  function verifyScope(target=gm) {
    const selected=target?'gm':'local';
    assert.ok(calls.every(call=>call.k===key && call.name===selected),
      'only the selected storage area and server key may be accessed');
    for (const store of [primary,local]) assert.equal(store.data.get(other),'other server');
  }
  return {
    key, primary, local, active:gm?primary:local, calls, verifyScope,
    read:()=>JSON.parse(JSON.stringify(api.read(key,diag))),
    write:record=>api.write(key,diag,record),
    minimize:(clear=false)=>api.minimize(key,diag,clear),
    clearWebsite:()=>api.minimize(key,diag,true,false)
  };
}

for (const diag of [false,true]) {
  const name = diag?'diag':'fp';
  for (const gm of [false,true]) {
    const label = name+' '+(gm?'GM':'local');

    test(label+' projections preserve required fields and replace old history without retaining free text',()=>{
      const f = fixture(diag,gm);
      const legacy = JSON.stringify(original());
      f.active.data.set(f.key, legacy);
      assert.deepEqual(f.read(),expected(diag));
      assert.equal(f.active.data.get(f.key),legacy,'reading must not silently write');
      assert.equal(f.minimize(),true);
      const stored = f.active.data.get(f.key);
      assert.deepEqual(JSON.parse(stored),expected(diag));
      assert.doesNotMatch(stored,/example\.invalid|request failed|https:|account|checkedAt|charLen/);
      assert.equal(f.minimize(true),true);
      assert.deepEqual(JSON.parse(f.active.data.get(f.key)),expected(diag,true));
      f.calls.length=0;
      assert.equal(f.minimize(true),true);
      assert.ok(f.calls.every(c=>c.action==='get'));
      f.verifyScope();
    });

    test(label+' writes filter untrusted fields before persistence and enforce history limits',()=>{
      const f = fixture(diag,gm);
      const input = original();
      assert.equal(f.write(input),true);
      assert.deepEqual(JSON.parse(f.active.data.get(f.key)),expected(diag));
      assert.equal(input.acked.url,privateUrl);
      input.history = Array.from({length:42},(_,i)=>({count:i,warning:false}));
      input.acked.ver = 'v1.2.3';
      input.dismissedSha1 = message;
      assert.equal(f.write(input),true);
      const data = f.read();
      assert.equal(data.acked.ver,'v1.2.3');
      assert.deepEqual(data.history.map(h=>h.count),Array.from({length:diag?20:15},(_,i)=>i));
      if (diag) assert.equal(data.dismissedSha1,'');
      f.verifyScope();
    });

    test(label+' an absent key stays absent even after repeated clearing',()=>{
      const f = fixture(diag,gm);
      assert.equal(f.minimize(),true);
      assert.equal(f.minimize(true),true);
      assert.equal(f.minimize(true),true);
      assert.ok(f.calls.every(c=>c.action==='get'));
      assert.equal(f.primary.data.has(f.key)||f.local.data.has(f.key),false);
      f.verifyScope();
    });

    test(label+' unreadable and unsupported baselines cannot become empty successful records',()=>{
      const f = fixture(diag,gm);
      const bad = [
        '{malformed','null','[]','{}',JSON.stringify({...original(),version:2}),
        JSON.stringify({...original(),acked:{sha1:'invalid',byteLen:5}}),
        JSON.stringify({...original(),acked:{...baseline(),byteLen:0}}),
        JSON.stringify({...original(),acked:{...baseline(),exports:'invalid'}})
      ];
      if (diag) bad.push(JSON.stringify({...original(),lastSeen:{...baseline(),byteLen:1.5}}));
      for (const text of bad) {
        f.active.data.set(f.key,text);
        const state = f.read();
        assert.equal(state.unavailable,true);
        assert.equal(f.write(state),false);
        assert.equal(f.minimize(true),false);
        assert.equal(f.active.data.get(f.key),text);
      }
      f.active.data.set(f.key,JSON.stringify(original()));
      f.active.faults.get='throw';
      const blocked = f.read();
      assert.equal(blocked.unavailable,true);
      assert.doesNotMatch(JSON.stringify(blocked),/example\.invalid|request failed/);
      assert.equal(f.write(blocked),false);
      assert.equal(f.minimize(),false);
      assert.ok(f.calls.every(c=>c.action==='get'));
      delete f.active.faults.get;
      assert.equal(f.minimize(),true);
      assert.deepEqual(f.read(),expected(diag));
      f.verifyScope();
    });

    test(label+' thrown or silently discarded writes do not report cleanup success',()=>{
      const f = fixture(diag,gm);
      const before = JSON.stringify(original());
      f.active.data.set(f.key,before);
      for (const mode of ['throw','ignore']) {
        f.active.faults.set=mode;
        assert.equal(f.minimize(true),false);
        assert.equal(f.write(original()),false);
        assert.equal(f.active.data.get(f.key),before);
      }
      delete f.active.faults.set;
      assert.equal(f.minimize(true),true);
      assert.deepEqual(f.read(),expected(diag,true));
      f.verifyScope();
    });
  }

  test(name+' an empty or reset GM area cannot resurrect website history or a website baseline',()=>{
    const f = fixture(diag,true);
    const website=original();
    website.acked.sha1='123456789abc';
    const untouched=JSON.stringify(website);
    f.local.data.set(f.key,untouched);
    const expectNoMigration=()=>{
      const record=f.read();
      assert.equal(record.acked,null);
      assert.deepEqual(record.history,[]);
      if(diag)assert.equal(record.lastSeen,null);
      assert.equal(f.minimize(),true);
      assert.equal(f.minimize(true),true);
      assert.equal(f.primary.data.has(f.key),false);
      assert.equal(f.local.data.get(f.key),untouched);
      assert.ok(f.calls.every(c=>c.action==='get'));
      f.verifyScope();
    };
    expectNoMigration();
    assert.equal(f.write(original()),true);
    assert.deepEqual(f.read(),expected(diag));
    assert.equal(f.local.data.get(f.key),untouched);
    f.verifyScope();
    f.primary.data.delete(f.key);
    f.calls.length=0;
    expectNoMigration();
  });

  test(name+' malformed or denied GM reads never fall back to a valid website record',()=>{
    for(const mode of ['invalid','denied']){
      const f=fixture(diag,true);
      const website=JSON.stringify(original());
      const before=mode==='invalid'?'{broken':JSON.stringify(expected(diag,true));
      f.primary.data.set(f.key,before);
      f.local.data.set(f.key,website);
      if(mode==='denied')f.primary.faults.get='throw';
      const record=f.read();
      assert.equal(record.unavailable,true);
      assert.equal(f.write(record),false);
      assert.equal(f.minimize(true),false);
      assert.equal(f.primary.data.get(f.key),before);
      assert.equal(f.local.data.get(f.key),website);
      assert.ok(f.calls.every(c=>c.action==='get'));
      delete f.primary.faults.get;
      f.primary.data.set(f.key,JSON.stringify(expected(diag,true)));
      assert.deepEqual(f.read(),expected(diag,true));
      f.verifyScope();
    }
  });

  test(name+' blocked website storage cannot interfere with GM reads, writes or clearing',()=>{
    const f=fixture(diag,true);
    const untouched=JSON.stringify(original());
    f.local.data.set(f.key,untouched);
    Object.assign(f.local.faults,{get:'throw',set:'throw',remove:'throw'});
    assert.equal(f.write(original()),true);
    assert.deepEqual(f.read(),expected(diag));
    assert.equal(f.minimize(true),true);
    assert.deepEqual(f.read(),expected(diag,true));
    assert.equal(f.local.data.get(f.key),untouched);
    f.verifyScope();
  });

  test(name+' explicitly clearing website history preserves its own baseline even when GM is denied',()=>{
    const f=fixture(diag,true);
    const untouched=JSON.stringify(original());
    f.primary.data.set(f.key,untouched);
    Object.assign(f.primary.faults,{get:'throw',set:'throw',remove:'throw'});
    assert.equal(f.clearWebsite(),true);
    assert.equal(f.local.data.has(f.key),false,'an empty website area stays empty');
    const website=original(),clean=expected(diag,true);
    website.acked.sha1=clean.acked.sha1='123456789abc';
    f.local.data.set(f.key,JSON.stringify(website));
    assert.equal(f.clearWebsite(),true);
    assert.deepEqual(JSON.parse(f.local.data.get(f.key)),clean);
    assert.equal(f.primary.data.get(f.key),untouched);
    assert.ok(f.calls.every(c=>c.action!=='remove'));
    f.verifyScope(false);
    f.calls.length=0;
    assert.equal(f.clearWebsite(),true);
    assert.ok(f.calls.every(c=>c.action==='get'));
    f.verifyScope(false);
  });

  test(name+' explicit website cleanup reports failures and retries without undoing a completed GM clear',()=>{
    for(const [operation,mode] of [['get','throw'],['set','ignore'],['set','throw']]){
      const f = fixture(diag,true);
      const website=JSON.stringify(original());
      f.primary.data.set(f.key,JSON.stringify(original()));
      f.local.data.set(f.key,website);
      f.local.faults[operation]=mode;
      assert.equal(f.minimize(true),true);
      assert.deepEqual(f.read(),expected(diag,true));
      f.verifyScope();
      const saved=f.primary.data.get(f.key);
      f.calls.length=0;
      assert.equal(f.clearWebsite(),false);
      assert.equal(f.local.data.get(f.key),website);
      assert.equal(f.primary.data.get(f.key),saved);
      delete f.local.faults[operation];
      assert.equal(f.clearWebsite(),true);
      assert.deepEqual(JSON.parse(f.local.data.get(f.key)),expected(diag,true));
      assert.equal(f.primary.data.get(f.key),saved);
      f.verifyScope(false);
    }
  });

  test(name+' website-only mode ignores existing GM records and cannot replace a corrupt website record',()=>{
    const f=fixture(diag,false);
    const untouched=JSON.stringify(original());
    f.primary.data.set(f.key,untouched);
    assert.equal(f.read().acked,null);
    f.local.data.set(f.key,'{broken');
    assert.equal(f.read().unavailable,true);
    assert.equal(f.clearWebsite(),false);
    assert.equal(f.local.data.get(f.key),'{broken');
    f.local.data.set(f.key,JSON.stringify(original()));
    assert.equal(f.clearWebsite(),true);
    assert.deepEqual(f.read(),expected(diag,true));
    assert.equal(f.primary.data.get(f.key),untouched);
    f.verifyScope();
  });

  test(name+' accessors in persisted objects, nested fields or array items are never evaluated',()=>{
    const f = fixture(diag,true);
    let reads=0;
    const getter={enumerable:true,get(){reads++;throw Error(message);}};
    for(const mutate of [
      input=>Object.defineProperty(input,'acked',getter),
      input=>Object.defineProperty(input.acked,'sha1',getter),
      input=>Object.defineProperty(input.acked.exports,'0',getter),
      input=>Object.defineProperty(input.history,'0',getter)
    ]){
      const input=original();
      mutate(input);
      f.primary.data.set(f.key,input);
      assert.equal(f.read().unavailable,true);
      assert.equal(f.minimize(),false);
      assert.equal(f.write(input),false);
    }
    const input=original();
    Object.defineProperty(input.acked,'url',getter);
    Object.defineProperty(input,'toJSON',getter);
    assert.equal(f.write(input),true);
    assert.deepEqual(f.read(),expected(diag));
    assert.equal(reads,0);
    f.verifyScope();
  });
}
