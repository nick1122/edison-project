'use strict';

// Only the private lifetime and storage projections are evaluated. Every VM
// has its own in-memory state. Shared maps and a manual event queue model
// independent tabs, including lost, duplicated and out-of-order notifications.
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
const program=new vm.Script([
  "'use strict';",
  part('// One privacy lifetime','// New and migrated local history rows'),
  part('function sysNewWatchHistory(','function readFpWatchStore('),
  part('function readFpWatchStore(', 'function extractFpSignature('),
  part('function readDiagWatchStore(', 'function scanLocalDiagRisksPassive('),
  part('function dismissDiagAlertBanner()', '__r0.__L1_diagUnknownCall='),
  '({ticket:sysWatchTicket,live:sysWatchLive,cache:sysWatchCache,fail:sysWatchFailure,dismiss:dismissDiagAlertBanner,'+
    'read:[readFpWatchStore,readDiagWatchStore],write:[writeFpWatchStore,writeDiagWatchStore],phase:sysWatchLoginPhase,'+
    'clear:()=>sysWatchCleanup(true),originClear:()=>sysWatchCleanup(true,true),commit:sysWithWatchLock,'+
    'session:sysPrivateSessionChanged,life:sysWatchPrivacy})'
].join('\n'));

const secret='ONLY_IN_TEST_TAB';
const kinds=['fp','diag'];
function group(gm=false){
  const origin=new Map(),privileged=new Map(),tabs=[],messages=[];
  const shared=gm?privileged:origin;
  let sequence=0;
  function open(scope='s1',options={}){
    const fpKey='fp:'+scope,diagKey='diag:'+scope;
    for(const key of [fpKey,diagKey]){
      if(!shared.has(key))shared.set(key,JSON.stringify({
        version:1,acked:{sha1:'123456abcdef',byteLen:1024},
        history:[{day:'2025-03-06',warning:true,count:2}]
      }));
    }
    const state=()=>({watch:{checking:false,checked:false,historyCount:1},rawText:'',rawBytes:null});
    const events=new Map(),listeners=new Map();
    const tab={fp:state(),diag:state(),listeners,invalidations:0,reject:false,
      emit(name){for(const handler of events.get(name)||[])handler({type:name,persisted:true});}};
    const local=options.origin||origin,manager=options.gm||privileged;
    const save=(store,key,value)=>{
      const text=String(value);
      if(key===fpKey+'-clear'){
        if(tab.reject)return;
        if(store.get(key)!==text)messages.push({from:tab,key,text,store});
      }
      store.set(key,text);
    };
    tab.storage=gm?manager:local;
    const ctx={
      __edGen:1,__bootState:{gen:1},__edScope:{disposed:false,disposers:[]},
      __installTag:'test',__hasGmStorage:gm,__serverHostKey:scope,__watchScopeSuffix:':'+scope,
      __r0:{L1_MOD:{privacyShieldOn:true,diagStealthOn:true}},
      __edRandHex:n=>(++sequence).toString(16).padStart(n,'0'),
      FP_WATCH_STORAGE_KEY:fpKey,DIAG_WATCH_STORAGE_KEY:diagKey,
      privacyShieldState:tab.fp,diagStealthState:tab.diag,
      window:{},document:{hidden:false},sessionStorage:{getItem:()=>null},
      setTimeout:()=>1,clearTimeout(){},
      localStorage:{getItem:key=>local.get(key)??null,
        setItem:(key,value)=>save(local,key,value),removeItem:key=>local.delete(key)},
      GM_getValue:(key,fallback)=>manager.get(key)??fallback,
      GM_setValue:(key,value)=>save(manager,key,value),
      GM_addValueChangeListener(key,handler){
        ctx.edWatchKey(key,value=>handler(key,null,value,true));
      },
      __edOn(_target,name,handler){
        if(!events.has(name))events.set(name,[]);
        events.get(name).push(handler);
      },
      edWatchKey(key,handler){
        if(!listeners.has(key))listeners.set(key,[]);
        listeners.get(key).push(handler);
      }
    };
    tab.ctx=ctx;
    tab.api=program.runInNewContext(ctx);
    tab.api.life.onInvalidate=()=>{tab.invalidations++;};
    tabs.push(tab);
    return tab;
  }
  function deliver(index){
    const event=messages[index];
    assert.ok(event,'expected a queued notification');
    for(const tab of tabs){
      if(event.from===tab||event.store!==tab.storage)continue;
      for(const listener of tab.listeners.get(event.key)||[])listener(event.text);
    }
  }
  return {open,deliver,shared,messages};
}

function cacheBoth(tab,text=secret){
  const tickets=[];
  for(const kind of kinds){
    const ticket=tab.api.ticket(kind);
    assert.ok(ticket);
    assert.equal(tab.api.cache(ticket,new Uint8Array([9,4]),text),true);
    tickets.push(ticket);
  }
  return tickets;
}
function assertEmpty(tab){
  for(const kind of kinds){
    assert.equal(tab[kind].rawBytes,null);
    assert.equal(tab[kind].rawText,'');
  }
}
function assertRevoked(tab,tickets){
  for(const ticket of tickets){
    assert.equal(tab.api.live(ticket),false);
    assert.equal(tab.api.cache(ticket,[1],secret),false);
    assert.equal(tab.api.fail(ticket),false);
  }
}

test('shared userscript data never imports isolated origin copies, including after deletion',()=>{
  const {open,shared,deliver,messages}=group(true);
  const data=JSON.stringify({version:1,acked:{sha1:'aabbccddeeff',byteLen:444},
    history:[{day:'2026-05-04',warning:true,count:2}]});
  const first=new Map([['fp:s1',data],['diag:s1',data]]);
  const second=new Map(first);
  const a=open('s1',{origin:first}),b=open('s1',{origin:second});
  const old=cacheBoth(b);
  assert.ok(a.api.clear().notified);
  deliver(0);
  assertRevoked(b,old);
  for(const [i,key] of ['fp:s1','diag:s1'].entries()){
    shared.delete(key);
    const empty=b.api.read[i]();
    assert.equal(empty.acked,null);
    assert.equal(empty.history.length,0);
    assert.equal(second.get(key),data);
    assert.equal(first.get(key),data);
  }
  const before=[...shared];
  const result=b.api.originClear();
  assert.ok(result.fp&&result.diag&&result.notified);
  assert.deepEqual([...shared],before);
  assert.equal(messages[1].store,second);
  for(const key of ['fp:s1','diag:s1']){
    const cleaned=JSON.parse(second.get(key));
    assert.equal(cleaned.history.length,0);
    assert.equal(cleaned.acked.sha1,'aabbccddeeff');
    assert.equal(first.get(key),data);
  }
});

for(const gm of [false,true]){
  test('a queued reminder dismissal cannot replace another tab’s newer value, GM='+gm,async()=>{
    const {open}=group(gm);
    const a=open(),b=open();
    a.diag.watch.current={sha1:'112233445566'};
    b.diag.watch.current={sha1:'abcdef000000'};
    let grant;
    a.ctx.navigator={locks:{request(name,opts,run){
      return new Promise(resolve=>{grant=()=>resolve(run({name}));});
    }}};
    const pending=a.api.dismiss();
    assert.equal(b.api.dismiss(),true);
    grant();
    assert.equal(await pending,false);
    assert.equal(a.diag.watch.dismissedSha1,undefined);
    assert.equal(a.api.read[1]().dismissedSha1,'abcdef000000');
    const retry=a.api.dismiss();
    grant();
    assert.equal(await retry,true);
    assert.equal(b.api.read[1]().dismissedSha1,'112233445566');
  });

  test('losing the marker after a rejected record cleanup cannot restore legacy history, GM='+gm,()=>{
    const {open,shared}=group(gm);
    const a=open(),b=open();
    const store=gm?a.ctx:a.ctx.localStorage,method=gm?'GM_setValue':'setItem',put=store[method];
    store[method]=(key,value)=>{if(key!=='fp:s1')put(key,value);};
    const result=a.api.clear();
    assert.equal(result.notified,true);
    assert.equal(result.fp,false);
    assert.equal(result.diag,true);
    assert.equal(JSON.parse(shared.get('fp:s1')).history.length,1);
    b.emit('focus');
    shared.delete('fp:s1-clear');
    for(const tab of [a,b]){
      const clean=tab.api.read[0]();
      assert.equal(clean.history.length,0);
      assert.equal(clean.acked.sha1,'123456abcdef');
    }
    store[method]=put;
    const fresh=a.api.read[0]();
    fresh.history.push({day:'2026-01-02',count:5,warning:true});
    assert.equal(a.api.write[0](fresh),true);
    assert.equal(b.api.read[0]().history[0].count,5);
    assert.ok(a.api.clear().fp);
    assert.equal(JSON.parse(shared.get('fp:s1')).history.length,0);
  });

  test('a recovered backend permits cleanup without focus or any other event, GM='+gm,()=>{
    const {open}=group(gm);
    const a=open();
    const store=gm?a.ctx:a.ctx.localStorage,method=gm?'GM_getValue':'getItem',read=store[method];
    store[method]=()=>{throw Error('access denied');};
    assert.equal(a.api.ticket('fp'),null);
    assert.equal(a.api.clear(),false);
    store[method]=read;
    const result=a.api.clear();
    assert.ok(result.fp&&result.diag&&result.notified);
  });

  test('separate stores do not see clear notifications or disturb unrelated tickets, GM='+gm,()=>{
    const {open,deliver}=group(gm);
    const a=open();
    const isolated=new Map(a.storage);
    const b=open('s1',gm?{gm:isolated}:{origin:isolated});
    const before=[...isolated];
    const pending=cacheBoth(b);
    assert.ok(a.api.clear().notified);
    deliver(0);
    b.emit('focus');
    for(const ticket of pending)assert.equal(b.api.live(ticket),true);
    assert.equal(b.invalidations,0);
    assert.deepEqual([...isolated],before);
    for(const read of b.api.read)assert.equal(read().history.length,1);
  });

  for(const [i,kind] of kinds.entries())test(kind+' late physical write across lock domains cannot revive cleared history, GM='+gm,()=>{
    const {open,shared}=group(gm);
    const a=open(),b=open(),key=kind+':s1';
    const stale=a.api.read[i]();
    const store=gm?a.ctx:a.ctx.localStorage,method=gm?'GM_setValue':'setItem',put=store[method];
    let crossed=false;
    store[method]=(k,value)=>{
      if(k===key&&!crossed){
        crossed=true;
        assert.ok(b.api.clear().notified);
      }
      return put(k,value);
    };
    assert.equal(a.api.write[i](stale),false);
    assert.ok(crossed);
    assert.equal(JSON.parse(shared.get(key)).history.length,1,'the stale physical write did run');
    const fresh=a.api.read[i]();
    assert.equal(fresh.acked.sha1,'123456abcdef');
    assert.equal(fresh.history.length,0);
    assert.equal(b.api.read[i]().history.length,0);
    assert.ok(a.api.clear()[kind]);
    assert.equal(JSON.parse(shared.get(key)).history.length,0);
  });

  test('clear ahead of two queued commits rejects both old snapshots without events, GM='+gm,async()=>{
    const {open,shared}=group(gm);
    const a=open(),b=open(),c=open();
    const pending=[],locks={request(name,opts,run){
      return new Promise(resolve=>pending.push(()=>resolve(run({name}))));
    }};
    for(const tab of [a,b,c])tab.ctx.navigator={locks};
    const clear=a.api.clear();
    const writes=[b,c].map((tab,i)=>{
      const stale=tab.api.read[i]();
      return tab.api.commit(()=>tab.api.write[i](stale));
    });
    assert.equal(pending.length,3);
    for(const grant of pending)grant();
    const result=await clear;
    assert.ok(result.fp&&result.diag&&result.notified);
    assert.deepEqual(await Promise.all(writes),[false,false]);
    for(const kind of kinds)assert.equal(JSON.parse(shared.get(kind+':s1')).history.length,0);
  });
}

for(const gm of [false,true]){
  const label=gm?'userscript store':'origin storage';
  test(label+' clears peers on the same server without disclosing contents or notifying in a loop',()=>{
    const {open,deliver,messages}=group(gm);
    const a=open(),b=open(),other=open('s2');
    const local=cacheBoth(a),remote=cacheBoth(b),unrelated=cacheBoth(other);
    assert.equal(messages.length,0,'opening or filling a cache cannot notify other tabs');
    const consent=b.api.life.consent;
    const result=a.api.clear();
    assert.equal(result.fp,true);
    assert.equal(result.diag,true);
    assert.equal(result.notified,true);
    assertEmpty(a);
    assertRevoked(a,local);
    assert.equal(messages.length,1);
    assert.equal(messages[0].key,'fp:s1-clear');
    assert.doesNotMatch(messages[0].text,/ONLY_IN_TEST_TAB|123456abcdef|history|acked|rawText|rawBytes|account|https?:/i);
    deliver(0);
    assertEmpty(b);
    assert.ok(b.api.life.consent>consent);
    assert.ok(b.invalidations>0);
    assertRevoked(b,remote);
    assert.equal(other.invalidations,0);
    for(const ticket of unrelated)assert.equal(other.api.live(ticket),true);
    assert.equal(other.fp.rawText,secret);
    assert.equal(other.diag.rawText,secret);
    assert.equal(messages.length,1);
  });
  test(label+' rejects both kinds of old work at commit time when events are lost',()=>{
    const {open,messages}=group(gm);
    const a=open(),b=open(),c=open();
    const existing=cacheBoth(b),pending=cacheBoth(c);
    assert.equal(a.api.clear().notified,true);
    // No notification is delivered to either receiver.
    assert.equal(b.api.live(existing[0]),false);
    assertEmpty(b);
    assertRevoked(b,existing);
    assert.equal(c.api.cache(pending[1],[8],secret),false);
    assertEmpty(c);
    assertRevoked(c,pending);
    assert.equal(messages.length,1);
  });
}

test('account change and same-account relogin each revoke only the local consent and tickets',()=>{
  const {open,shared,messages}=group();
  const a=open(),b=open();
  const peer=cacheBoth(b);
  const original=[...shared];
  for(const transition of ['account change','relogin']){
    const previous=cacheBoth(a),consent=a.api.life.consent;
    const count=a.invalidations;
    a.api.session();
    assertEmpty(a);
    assertRevoked(a,previous);
    assert.ok(a.api.life.consent>consent,transition);
    assert.ok(a.invalidations>count,transition);
    assert.equal(b.invalidations,0);
    for(const ticket of peer)assert.equal(b.api.live(ticket),true);
  }
  assert.deepEqual([...shared],original);
  assert.equal(messages.length,0);
});

test('focus and page restoration reconcile missed clears before delayed events arrive',()=>{
  const {open,deliver,messages}=group();
  const a=open(),b=open();
  const old=cacheBoth(b);
  a.api.clear();
  b.emit('focus');
  assertEmpty(b);
  assertRevoked(b,old);
  cacheBoth(b);
  b.emit('pagehide');
  assertEmpty(b);
  a.api.clear();
  b.emit('pageshow');
  const current=cacheBoth(b,'new');
  const consent=b.api.life.consent;
  assert.equal(messages.length,2);
  assert.notEqual(messages[0].text,messages[1].text);
  deliver(1);
  deliver(0);
  deliver(1);
  assert.equal(b.api.life.consent,consent);
  for(const ticket of current)assert.equal(b.api.live(ticket),true);
  assert.equal(b.fp.rawText,'new');
  assert.equal(b.diag.rawText,'new');
  assert.equal(messages.length,2);
});

test('failure to publish cannot undo local cleanup or be reported as a successful notification',()=>{
  const {open,messages}=group();
  const a=open();
  const previous=cacheBoth(a);
  a.reject=true;
  const result=a.api.clear();
  assert.equal(result.notified,false);
  assertEmpty(a);
  assertRevoked(a,previous);
  assert.equal(messages.length,0);
});

for(const gm of [false,true]){
  test('an old read cannot reconstruct cleared histories even without notification, GM='+gm,()=>{
    const {open,shared}=group(gm);
    const a=open(),b=open();
    const old=b.api.read.map(read=>read());
    a.api.clear();
    for(const i of [0,1]){
      assert.equal(old[i].history.length,1);
      assert.equal(b.api.write[i](old[i]),false);
      assert.equal(JSON.parse(shared.get(kinds[i]+':s1')).history.length,0);
      const fresh=b.api.read[i]();
      fresh.history.push({day:'2026-01-01',count:4,warning:true});
      assert.equal(b.api.write[i](fresh),true);
    }
  });
  test('interleaved writes cannot replace an updated baseline with a prior copy, GM='+gm,()=>{
    const {open}=group(gm);
    const a=open(),b=open();
    for(const i of [0,1]){
      const previous=b.api.read[i]();
      const changed=a.api.read[i]();
      changed.acked.sha1='112233445566';
      assert.equal(a.api.write[i](changed),true);
      assert.equal(b.api.write[i](previous),false);
      assert.equal(b.api.read[i]().acked.sha1,'112233445566');
      const pending=b.api.read[i]();
      b.api.session();
      assert.equal(b.api.write[i](pending),false);
    }
  });
}

test('world transitions and same-account reconnect revoke old work without repeated resets on steady ticks',()=>{
  const {open,messages}=group();
  const a=open();
  a.api.phase(true,false);
  const old=cacheBoth(a);
  a.api.phase(true,false);
  assert.equal(a.invalidations,0);
  a.api.phase(true,true);
  assertRevoked(a,old);
  assert.equal(a.invalidations,1);
  a.api.phase(true,true);
  assert.equal(a.invalidations,1);
  a.api.phase(false,false);
  const waiting=cacheBoth(a);
  a.api.phase(true,false);
  assertRevoked(a,waiting);
  assert.equal(a.invalidations,3);
  assert.equal(messages.length,0);
});

test('a blocked shared store invalidates old work and refuses new data until access returns',()=>{
  const {open}=group();
  const a=open();
  const old=cacheBoth(a);
  const read=a.ctx.localStorage.getItem;
  a.ctx.localStorage.getItem=()=>{throw Error(secret);};
  assertRevoked(a,old);
  assertEmpty(a);
  assert.equal(a.api.ticket('fp'),null);
  a.ctx.localStorage.getItem=read;
  cacheBoth(a,'new');
  assertRevoked(a,old);
  assert.equal(a.diag.rawText,'new');
});

test('disposal clears local payloads, and old listeners do not touch data owned by a newer script',()=>{
  const {open,deliver}=group();
  const first=open(),old=open();
  const pending=cacheBoth(old);
  old.ctx.__edScope.disposed=true;
  for(const dispose of old.ctx.__edScope.disposers)dispose();
  assertEmpty(old);
  old.ctx.__bootState.gen++;
  old.fp.rawText='new-generation';
  first.api.clear();
  deliver(0);
  old.emit('focus');
  assertRevoked(old,pending);
  assert.equal(old.fp.rawText,'new-generation');
});

for(const name of kinds)test(name+' read-only residue cannot interrupt a login or preserve the other cache',()=>{
  const {open}=group();
  const a=open(),other=name==='fp'?'diag':'fp';
  const tickets=cacheBoth(a);
  Object.defineProperty(a[name],'rawText',{configurable:true,writable:false,value:secret});
  assert.doesNotThrow(()=>a.api.session());
  assertRevoked(a,tickets);
  assert.equal(a[other].rawText,'');
  assert.equal(a[other].rawBytes,null);
  assert.equal(a[name].rawBytes,null);
  assert.equal(a.api.ticket(name),null);
  assert.equal(a.api.clear().memory,false);
  Object.defineProperty(a[name],'rawText',{writable:true});
  assert.equal(a.api.clear().memory,true);
  assertEmpty(a);
  assert.ok(a.api.ticket(name));
});

test('a broken panel callback cannot keep an old session active or send account data to peers',()=>{
  const {open,messages}=group();
  const a=open();
  const tickets=cacheBoth(a);
  a.api.life.onInvalidate=()=>{throw Error(secret);};
  assert.doesNotThrow(()=>a.api.session());
  assertEmpty(a);
  assertRevoked(a,tickets);
  assert.equal(messages.length,0);
});
