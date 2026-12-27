'use strict';

// Run only the local cache lifetime and storage helpers. The clock, callbacks,
// event targets and both storage objects are isolated in memory for each test.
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
  '({ticket:sysWatchTicket,live:sysWatchLive,cache:sysWatchCache,sync:sysSyncWatchClear,'+
    'mask:sysSetWatchMask,life:sysWatchPrivacy})'
].join('\n'));
const kinds=['fp','diag'];
const marker='fp:test-clear';

function fixture({rejectListener=false}={}){
  const timers=new Map(),origin=new Map([[marker,'1']]);
  let id=0,now=1710000000000;
  class Clock extends Date {
    constructor(...args){super(...(args.length?args:[now]));}
    static now(){return now;}
  }
  function schedule(fn,ms){
    assert.equal(typeof fn,'function');
    assert.ok(Number.isFinite(ms)&&ms>=0);
    timers.set(++id,{fn,due:now+ms});
    return id;
  }
  function advance(ms){
    const end=now+ms;
    for(let n=0;n<100;n++){
      const first=[...timers].sort((a,b)=>a[1].due-b[1].due)[0];
      if(!first||first[1].due>end){now=end;return;}
      const [key,task]=first;
      timers.delete(key);
      now=Math.max(now,task.due);
      task.fn();
    }
    assert.fail('timer queue did not settle');
  }
  const cancel=key=>timers.delete(key);
  function target(){
    const listeners=new Map();
    return {
      addEventListener(name,fn){
        if(!listeners.has(name))listeners.set(name,new Set());
        listeners.get(name).add(fn);
      },
      removeEventListener(name,fn){listeners.get(name)?.delete(fn);},
      emit(name,props={}){
        for(const fn of listeners.get(name)||[])fn({target:this,type:name,...props});
      }
    };
  }
  const window=Object.assign(target(),{setTimeout:schedule,clearTimeout:cancel});
  const document=Object.assign(target(),{hidden:false,visibilityState:'visible'});
  const state=()=>({rawText:'',rawBytes:null,watch:{checked:false,checking:false,historyCount:0}});
  const fp=state(),diag=state();
  const localStorage={
    getItem:key=>origin.get(key)??null,
    setItem:(key,value)=>origin.set(key,String(value)),
    removeItem:key=>origin.delete(key)
  };
  const scope={disposed:false,disposers:[]};
  const ctx={
    window,document,localStorage,sessionStorage:{getItem:()=>null},
    Date:Clock,setTimeout:schedule,clearTimeout:cancel,
    __edGen:1,__bootState:{gen:1},__edScope:scope,__hasGmStorage:false,
    __installTag:'test',__watchScopeSuffix:':test',__serverHostKey:'test',
    __r0:{L1_MOD:{privacyShieldOn:true,diagStealthOn:true}},
    FP_WATCH_STORAGE_KEY:'fp:test',DIAG_WATCH_STORAGE_KEY:'diag:test',
    privacyShieldState:fp,diagStealthState:diag,
    __edOn:(el,name,fn)=>el.addEventListener(name,fn),
    edWatchKey(){if(rejectListener)throw Error('listener denied');},
    edStoreGet:key=>localStorage.getItem(key),
    edStoreSet(key,value){localStorage.setItem(key,value);return true;}
  };
  const api=program.runInNewContext(ctx);
  const fill=(text='local-sample')=>kinds.map(kind=>{
    const ticket=api.ticket(kind);
    assert.ok(ticket);
    assert.equal(api.cache(ticket,new Uint8Array([10,20]),text),true);
    return ticket;
  });
  function dispose(){
    scope.disposed=true;
    for(const release of scope.disposers)release();
  }
  return {api,ctx,fp,diag,fill,timers,advance,skip:ms=>{now+=ms;},window,document,origin,localStorage,dispose};
}
function assertEmpty(f){
  // Do not call a helper that might reconcile missed events before inspecting
  // the data. A timer or event under test must be sufficient on its own.
  for(const kind of kinds){
    assert.equal(f[kind].rawText,'',kind);
    assert.equal(f[kind].rawBytes,null,kind);
  }
}
function assertFresh(f,text='local-sample'){
  for(const kind of kinds){
    assert.equal(f[kind].rawText,text,kind);
    assert.deepEqual([...f[kind].rawBytes],[10,20],kind);
  }
}
function assertRevoked(f,tickets){
  for(const ticket of tickets){
    assert.equal(f.api.live(ticket),false);
    assert.equal(f.api.cache(ticket,new Uint8Array([8]),'late'),false);
  }
}

for(const rejectListener of [false,true]){
  test('a '+(rejectListener?'denied listener':'lost notification')+' cannot leave stale raw data after 15 seconds',()=>{
    const f=fixture({rejectListener}),tickets=f.fill();
    f.origin.set(marker,'2');
    f.advance(14999);
    assertFresh(f);
    f.advance(1);
    assertEmpty(f);
    assertRevoked(f,tickets);
    assert.equal(f.timers.size,0);
  });
}

test('unchanged storage and repeated checks do not extend the one-minute cache lifetime',()=>{
  const f=fixture(),tickets=f.fill();
  for(let n=0;n<3;n++){
    f.advance(15000);
    f.api.sync();
    assertFresh(f);
  }
  f.advance(14999);
  assertFresh(f);
  f.advance(1);
  assertEmpty(f);
  assertRevoked(f,tickets);
  assert.equal(f.timers.size,0);
  assert.deepEqual([...f.origin],[[marker,'1']]);
});

for(const event of ['sync','focus','visibilitychange']){
  test(event+' expires the cache after background timers have been suspended',()=>{
    const f=fixture(),tickets=f.fill();
    f.skip(61000);
    if(event==='sync')f.api.sync();
    else if(event==='focus')f.window.emit('focus');
    else f.document.emit('visibilitychange');
    assertEmpty(f);
    assertRevoked(f,tickets);
    assert.equal(f.timers.size,0);
  });
}

test('a backwards wall clock cannot extend an active cache',()=>{
  const f=fixture(),tickets=f.fill();
  f.skip(-1000);
  f.api.sync();
  assertEmpty(f);
  assertRevoked(f,tickets);
  assert.equal(f.timers.size,0);
});

test('a clock rollback that stays after the creation time also expires both caches',()=>{
  const f=fixture(),tickets=f.fill();
  f.advance(30000);
  f.skip(-1);
  f.api.sync();
  assertEmpty(f);
  assertRevoked(f,tickets);
  assert.equal(f.timers.size,0);
});

for(const initial of [true,false])test('a failed '+(initial?'first':'subsequent')+' timer cannot leave an unbounded raw cache',()=>{
  const f=fixture();
  const pending=initial?[f.api.ticket('fp')]:f.fill();
  f.ctx.setTimeout=()=>{throw Error('timer denied');};
  if(initial)assert.equal(f.api.cache(pending[0],[9],'sensitive'),false);
  else f.advance(15000);
  assertEmpty(f);
  assertRevoked(f,pending);
  assert.equal(f.api.life.lifetime,null);
  assert.equal(f.timers.size,0);
});

test('a storage clear event with no key forces reconciliation with current storage',()=>{
  const f=fixture(),tickets=f.fill();
  f.origin.clear();
  f.window.emit('storage',{key:null,oldValue:null,newValue:null,storageArea:f.localStorage});
  assertEmpty(f);
  assertRevoked(f,tickets);
});

for(const action of ['mask','dispose']){
  test(action+' cancels scheduled work and prevents a queued callback from rescheduling it',()=>{
    const f=fixture();
    f.fill();
    const queued=[...f.timers.values()];
    assert.ok(queued.length);
    if(action==='mask')f.api.mask(true);
    else f.dispose();
    assertEmpty(f);
    assert.equal(f.timers.size,0);
    f.skip(70000);
    for(const task of queued)task.fn();
    assertEmpty(f);
    assert.equal(f.timers.size,0);
  });
}

test('a cancelled callback released after a new cache starts cannot evict or extend its replacement',()=>{
  const f=fixture();
  f.fill('old');
  const stale=[...f.timers.values()];
  assert.ok(stale.length);
  f.api.mask(true);
  f.skip(59000);
  f.api.mask(false);
  const current=f.fill('replacement');
  f.advance(2000);
  for(const task of stale)task.fn();
  assertFresh(f,'replacement');
  for(const ticket of current)assert.equal(f.api.live(ticket),true);
  f.advance(57999);
  assertFresh(f,'replacement');
  f.advance(1);
  assertEmpty(f);
  assertRevoked(f,current);
});
