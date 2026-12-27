'use strict';

// Compile only the local write coordinator. All clocks, storage revisions,
// requests and grants are simulated in memory, independently of a browser.
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const vm=require('node:vm');
const source=fs.readFileSync(path.join(__dirname,'Edison修改器-latest.user.js'),'utf8');
const start=source.indexOf('function sysWithWatchLock(');
const end=source.indexOf('function sysWatchCleanup(',start);
assert.ok(start>=0&&end>start,'private write coordinator');
const lockCode=new vm.Script("'use strict';\n"+source.slice(start,end)+'\nsysWithWatchLock');

function group(){
  const requests=[],queues=new Map(),timers=new Map(),revisions=new Map();
  let now=1700000000000,serial=0;
  const clock={
    setTimeout(fn,delay){
      const id=++serial;
      timers.set(id,{fn,at:now+delay});
      return id;
    },
    clearTimeout(id){timers.delete(id);},
    Date:class extends Date {static now(){return now;}},
    performance:{now:()=>now-1700000000000}
  };
  function advance(ms,fire=true){
    now+=ms;
    if(fire)for(const [id,timer] of [...timers]){
      if(timer.at<=now&&timers.delete(id))timer.fn();
    }
  }
  function open(scope='s1',mode='queue'){
    const key='fp:'+scope;
    const lane={disposed:false},privacy={session:0,consent:0,shared:revisions.get(key)??'0'};
    const current=()=>revisions.get(key)??'0';
    const boot={gen:1};
    const owner=()=>!lane.disposed&&boot.gen===1;
    const navigator={};
    if(mode!=='missing')navigator.locks={
      request(name,options,run){
        const job={name,options,run};
        requests.push(job);
        if(mode==='throw')throw Error('test: request threw');
        if(mode==='reject')return Promise.reject(Error('test: request rejected'));
        return new Promise((resolve,reject)=>{
          job.resolve=resolve;
          job.reject=reject;
          if(!queues.has(name))queues.set(name,[]);
          queues.get(name).push(job);
        });
      }
    };
    const context={
      ...clock,AbortController,navigator,window:{navigator,AbortController,...clock},
      __edScope:lane,__edGen:1,__bootState:boot,__serverHostKey:scope,
      FP_WATCH_STORAGE_KEY:key,sysWatchClearKey:key+'-clear',sysWatchPrivacy:privacy,
      sysWatchOwner:owner,sysReadClearRevision:current,
      sysSyncWatchClear(){
        if(!owner())return false;
        if(current()!==privacy.shared){
          privacy.session++;
          privacy.consent++;
          privacy.shared=current();
        }
        return true;
      }
    };
    return {commit:lockCode.runInNewContext(context),privacy,lane,boot,
      clearElsewhere:()=>revisions.set(key,String(Number(current())+1))};
  }
  // Even an aborted request may be delivered by this deliberately late mock.
  // Safety must also hold inside the callback, independent of queue removal.
  async function grant(index){
    const job=requests[index];
    assert.ok(job,'missing lock request '+index);
    const queue=queues.get(job.name);
    assert.equal(queue[0],job,'grant must be at the head of the same-scope queue');
    assert.equal(job.options.mode,'exclusive');
    assert.equal(typeof job.run,'function');
    try{job.resolve(await job.run({name:job.name,mode:job.options.mode}));}
    catch(error){job.reject(error);}
    finally{queue.shift();}
  }
  return {open,grant,requests,advance,timers};
}

test('missing Web Locks preserves synchronous return values and runs only once',()=>{
  const {open,requests,timers}=group(),tab=open('s1','missing');
  let calls=0;
  const value={fp:true,diag:false};
  assert.equal(tab.commit(()=>{calls++;return value;}),value);
  assert.equal(calls,1);
  assert.equal(requests.length,0);
  assert.equal(timers.size,0);
});

test('three tabs serialize same-scope read, update and clear in one exclusive queue',async()=>{
  const {open,grant,requests,timers}=group(),a=open(),b=open(),c=open();
  const seen=[];
  let rows=['initial'];
  const first=a.commit(()=>{seen.push([...rows]);rows.push('a');return 1;});
  const second=b.commit(()=>{seen.push([...rows]);rows=[];return 2;});
  const third=c.commit(()=>{seen.push([...rows]);rows.push('c');return 3;});
  assert.equal(requests.length,3);
  assert.equal(new Set(requests.map(job=>job.name)).size,1);
  assert.deepEqual(seen,[]);
  await grant(0);
  assert.equal(await first,1);
  assert.deepEqual(seen,[['initial']]);
  await grant(1);
  assert.equal(await second,2);
  await grant(2);
  assert.equal(await third,3);
  assert.deepEqual(seen,[['initial'],['initial','a'],[]]);
  assert.deepEqual(rows,['c']);
  assert.equal(timers.size,0);
});

test('different servers can be granted independent locks in reverse order',async()=>{
  const {open,grant,requests}=group(),seen=[];
  const first=open('s1').commit(()=>seen.push('first'));
  const second=open('s2').commit(()=>seen.push('second'));
  assert.notEqual(requests[0].name,requests[1].name);
  await grant(1);
  assert.equal(await second,1);
  assert.deepEqual(seen,['second']);
  await grant(0);
  assert.equal(await first,2);
});

for(const mode of ['reject','throw']){
  test('lock request '+mode+' never falls back to an unlocked write',async()=>{
    const {open,requests,timers}=group(),tab=open('s1',mode);
    let calls=0;
    assert.equal(await tab.commit(()=>++calls),false);
    assert.equal(calls,0);
    assert.equal(requests.length,1);
    assert.equal(timers.size,0);
  });
}

test('a callback exception never retries a partially applied mutation and releases the next writer',async()=>{
  const {open,grant,requests,timers}=group(),tab=open();
  let calls=0;
  const failed=tab.commit(()=>{calls++;throw Error('test: failed after change');});
  const next=tab.commit(()=>++calls);
  await grant(0);
  assert.equal(await failed,false);
  assert.equal(calls,1);
  await grant(1);
  assert.equal(await next,2);
  assert.equal(requests.length,2);
  assert.equal(timers.size,0);
});

for(const [event,invalidate] of [
  ['account change',tab=>tab.privacy.session++],
  ['mask cycle',tab=>tab.privacy.consent++],
  ['scope disposal',tab=>tab.lane.disposed=true],
  ['generation change',tab=>tab.boot.gen++],
  ['undelivered clear notification',tab=>tab.clearElsewhere()]
]){
  test(event+' during lock wait rejects the stale commit',async()=>{
    const {open,grant,timers}=group(),tab=open();
    let calls=0;
    const result=tab.commit(()=>++calls);
    invalidate(tab);
    await grant(0);
    assert.equal(await result,false);
    assert.equal(calls,0);
    assert.equal(timers.size,0);
  });
}

test('a timed-out writer resolves before grant and a late callback cannot mutate anything',async()=>{
  const {open,grant,advance,timers,requests}=group(),tab=open();
  let calls=0;
  const result=tab.commit(()=>++calls);
  assert.equal(requests[0].options.signal.aborted,false);
  advance(5000);
  assert.equal(await result,false);
  assert.equal(requests[0].options.signal.aborted,true);
  await grant(0);
  assert.equal(calls,0);
  assert.equal(timers.size,0);
  const next=tab.commit(()=>++calls);
  await grant(1);
  assert.equal(await next,1);
});

test('a delayed background timer cannot allow an expired grant to commit',async()=>{
  const {open,grant,advance,timers}=group(),tab=open();
  let calls=0;
  const result=tab.commit(()=>++calls);
  advance(5000,false);
  await grant(0);
  assert.equal(await result,false);
  assert.equal(calls,0);
  assert.equal(timers.size,0);
});
