'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const vm=require('node:vm');
const source=fs.readFileSync(path.join(__dirname,'Edison修改器-latest.user.js'),'utf8');

test('friend snapshot preserves map fields for unadded friends and alternate map keys',()=>{
  const start=source.indexOf('const __frHookedConns');
  const end=source.indexOf('}catch(_){};try{const __findTpScrolls',start);
  assert.ok(start>0&&end>start);
  const ctx={
    __r0:{L1_MOD:{squadRole:'off'}},
    __edH:(conn,name)=>conn.handlers[name],
    __lv:{En:{friend(){return true;},handlers:{}}},
    In:{inWorld:true,me:{name:'Me'},myId:1},
    s:v=>String(v??''),
    performance:{now:()=>1000},
    setTimeout:()=>1,clearTimeout(){},Date
  };
  vm.runInNewContext(source.slice(start,end),ctx);
  const conn=ctx.__lv.En,ctl=ctx.__r0.__L1_friendCtl;
  ctl.ensureHook();
  assert.equal(typeof conn.handlers.friend[0],'function');
  const push=t=>conn.handlers.friend[0](t);
  push({kind:0,max:50,list:[
    {id:10,name:'UnaddedMap',online:true,added:0,mapId:330,map:'龍之谷'},
    {id:11,name:'AltMap',map_id:400,mapName:'AltZone'},
    {id:12,name:'NoMap',online:true,added:0}
  ]});
  let byName=Object.fromEntries(ctl.members().map(m=>[m.name,m]));
  assert.equal(byName.UnaddedMap.mapId,330);
  assert.equal(byName.UnaddedMap.mapName,'龍之谷');
  assert.equal(byName.UnaddedMap.unadded,true);
  assert.equal(byName.AltMap.mapId,400);
  assert.equal(byName.AltMap.mapName,'AltZone');
  assert.equal(byName.AltMap.unadded,false);
  assert.equal(byName.NoMap.unadded,true);
  assert.equal(byName.NoMap.mapName,'');

  push({kind:1,ok:true,info:{id:20,name:'PendingTarget',online:true,mapId:440,map:'星之湖'}});
  push({kind:0,max:50,list:[
    {id:10,name:'UnaddedMap',online:true,added:0,map:'',mapId:330},
    {id:20,name:'PendingTarget',online:true,added:0,map:'',mapId:0}
  ]});
  byName=Object.fromEntries(ctl.members().map(m=>[m.name,m]));
  assert.equal(byName.UnaddedMap.mapId,330);
  assert.equal(byName.UnaddedMap.mapName,'龍之谷');
  assert.equal(byName.UnaddedMap.mapIdLeak,true);
  assert.equal(byName.UnaddedMap.mapFromCache,true);
  assert.equal(byName.PendingTarget.mapId,440);
  assert.equal(byName.PendingTarget.mapName,'星之湖');
  assert.equal(byName.PendingTarget.mapFromCache,true);

  push({kind:0,max:50,list:[{id:10,name:'UnaddedMap',online:true,added:0,map:'',mapId:0}]});
  const retained=ctl.members().find(m=>m.name==='UnaddedMap');
  assert.equal(retained.mapId,330);
  assert.equal(retained.mapName,'龍之谷');
  assert.equal(retained.mapFromCache,true);
});

test('friend capture listens to related packets, positioned columns and JSON payloads for leaked maps',()=>{
  const start=source.indexOf('const __frHookedConns');
  const end=source.indexOf('}catch(_){};try{const __findTpScrolls',start);
  assert.ok(start>0&&end>start);
  const ctx={
    __r0:{L1_MOD:{squadRole:'off'}},
    __edH:(conn,name)=>conn.handlers[name],
    __lv:{En:{friend(){return true;},handlers:{}}},
    In:{inWorld:true,me:{name:'Me'},myId:1},
    s:v=>String(v??''),
    performance:{now:()=>1000},
    setTimeout:()=>1,clearTimeout(){},Date
  };
  vm.runInNewContext(source.slice(start,end),ctx);
  const conn=ctx.__lv.En,ctl=ctx.__r0.__L1_friendCtl;
  ctl.ensureHook();
  assert.equal(typeof conn.handlers['*'][0],'function');
  conn.handlers.friend[0]({kind:0,max:50,list:[
    {id:30,name:'SingleSide',online:true,added:0},
    {id:31,name:'OtherRole',online:true,added:0}
  ]});
  conn.handlers['*'][0]('playerInfo',{target:{id:30,name:'SingleSide'},mapId:510,map:'風之谷'});
  conn.handlers['*'][0]('chat',{target:{id:31,name:'OtherRole'},mapId:600,map:'不應擷取'});
  conn.handlers['*'][0]('roleMap',{id:30,extra:JSON.stringify({id:30,name:'SingleSide',mapId:520,map:'雲海'})});
  conn.handlers['*'][0]('onlineList',{ids:[40,41],names:['ColA','ColB'],mapIds:[610,0],maps:['谷地','']});
  let byName=Object.fromEntries(ctl.members().map(m=>[m.name,m]));
  assert.equal(byName.SingleSide.mapId,520);
  assert.equal(byName.SingleSide.mapName,'雲海');
  assert.equal(byName.SingleSide.mapFromCache,true);
  assert.equal(byName.SingleSide.mapSource,'event:roleMap');
  assert.ok(byName.SingleSide.mapSeenAt>0);
  assert.equal(byName.OtherRole.mapId,0);
  assert.equal(byName.OtherRole.mapName,'');
  conn.handlers.friend[0]({kind:0,max:50,list:[
    {id:30,name:'SingleSide',online:true,added:0},
    {id:31,name:'OtherRole',online:true,added:0},
    {id:40,name:'ColA',online:true,added:0,mapId:0,map:''},
    {id:41,name:'ColB',online:true,added:0,mapId:620,map:''}
  ]});
  byName=Object.fromEntries(ctl.members().map(m=>[m.name,m]));
  assert.equal(byName.SingleSide.mapId,520);
  assert.equal(byName.SingleSide.mapName,'雲海');
  assert.equal(byName.OtherRole.mapName,'');
  assert.equal(byName.ColA.mapId,610);
  assert.equal(byName.ColA.mapName,'谷地');
  assert.equal(byName.ColB.mapId,620);
  assert.equal(byName.ColB.mapIdLeak,true);
  assert.equal(byName.ColB.mapName,'');
});

test('friend location renderer shows maps for unadded friends and keeps unlocated rows visible',()=>{
  const start=source.indexOf("let __frLocSig=''");
  const end=source.indexOf('function refreshFriendLocations(){',start);
  assert.ok(start>0&&end>start);
  class El{
    constructor(tag){this.tagName=tag;this.children=[];this.dataset={};this.className='';this.textContent='';this.title='';}
    appendChild(child){this.children.push(child);return child;}
    append(...children){this.children.push(...children);}
  }
  const nodes=new Map();
  const $=id=>{
    if(!nodes.has(id))nodes.set(id,new El('div'));
    return nodes.get(id);
  };
  const members=[
    {id:10,name:'UnaddedMap',online:true,added:0,mapId:330,mapName:'龍之谷',unadded:true,level:50,cls:2},
    {id:12,name:'NoMap',online:true,unadded:true,mapId:0,mapName:'',level:40,cls:1}
  ];
  const ctx={
    $,__setTxt:(el,t)=>el.textContent=t,__frLocSig:'',__frLocRefreshSeq:0,
    document:{createElement:tag=>new El(tag)},
    __r0:{__L1_friendCtl:{ensureHook(){},info:()=>({inWorld:true,loaded:true,updatedAt:Date.now()}),members:()=>members.slice()}},
    __lv:{mapNameFn:id=>id===330?'龍之谷':''},
    In:{inWorld:true,mapId:999,myId:1,objs:new Map()},
    s:v=>String(v??'')
  };
  vm.runInNewContext(source.slice(start,end),ctx);
  ctx.renderFriendLocations();
  const list=$('#l1-frloc-list');
  assert.equal(list.children.length,2);
  const unadded=list.children.find(row=>row.children[0].textContent==='UnaddedMap');
  assert.ok(unadded);
  assert.equal(unadded.dataset.unadded,'true');
  assert.match(unadded.children[1].textContent,/龍之谷.*#330/);
  assert.ok(unadded.children[2].children.some(tag=>tag.textContent==='未加回'));
  const noMap=list.children.find(row=>row.children[0].textContent==='NoMap');
  assert.ok(noMap);
  assert.equal(noMap.children[1].textContent,'位置未提供');
  assert.match($('#l1-frloc-status').textContent,/已同步 2 位好友/);
  assert.match($('#l1-frloc-status').textContent,/含未加回 2 位/);
  assert.match($('#l1-frloc-count').textContent,/1 有位置/);
});

test('friend controller lookupById resolves list members, cache-only targets and rejects invalid ids',()=>{
  const start=source.indexOf('const __frHookedConns');
  const end=source.indexOf('}catch(_){};try{const __findTpScrolls',start);
  assert.ok(start>0&&end>start);
  const ctx={
    __r0:{L1_MOD:{squadRole:'off'}},
    __edH:(conn,name)=>conn.handlers[name],
    __lv:{En:{friend(){return true;},handlers:{}}},
    In:{inWorld:true,me:{name:'Me'},myId:1},
    s:v=>String(v??''),
    performance:{now:()=>1000},
    setTimeout:()=>1,clearTimeout(){},Date
  };
  vm.runInNewContext(source.slice(start,end),ctx);
  const conn=ctx.__lv.En,ctl=ctx.__r0.__L1_friendCtl;
  ctl.ensureHook();
  conn.handlers.friend[0]({kind:0,max:50,list:[
    {id:10,name:'UnaddedMap',online:true,added:0,mapId:330,map:'龍之谷'},
    {id:12,name:'OfflineRole',online:false,afk:true,added:1}
  ]});
  conn.handlers['*'][0]('roleMap',{id:20,name:'GhostTarget',mapId:770,map:'幽影谷'});
  const member=ctl.lookupById('10');
  assert.equal(member.inList,true);
  assert.equal(member.name,'UnaddedMap');
  assert.equal(member.unadded,true);
  assert.equal(member.mapId,330);
  assert.equal(member.mapName,'龍之谷');
  assert.equal(member.online,true);
  const cached=ctl.lookupById('#20');
  assert.equal(cached.inList,false);
  assert.equal(cached.name,'GhostTarget');
  assert.equal(cached.mapId,770);
  assert.equal(cached.mapName,'幽影谷');
  assert.equal(cached.mapFromCache,true);
  assert.equal(cached.mapSource,'event:roleMap');
  assert.ok(cached.mapSeenAt>0);
  assert.equal(ctl.lookupById('12').online,false);
  assert.equal(ctl.lookupById('12').afk,true);
  assert.equal(ctl.lookupById('abc'),null);
  assert.equal(ctl.lookupById('0'),null);
  assert.equal(ctl.lookupById('999'),null);
});

test('friend name lookup sends add-friend packet, intercepts reply and analyzes returned map',()=>{
  const start=source.indexOf('const __frHookedConns');
  const end=source.indexOf('}catch(_){};try{const __findTpScrolls',start);
  assert.ok(start>0&&end>start);
  const calls=[],timers=[];
  let clock=1000;
  const ctx={
    __r0:{L1_MOD:{squadRole:'off'}},
    __edH:(conn,name)=>conn.handlers[name],
    __lv:{En:{friend(...args){calls.push(args);return true;},handlers:{}}},
    In:{inWorld:true,me:{name:'Me'},myId:1},
    s:v=>String(v??''),
    performance:{now:()=>clock},
    setTimeout:(fn,ms)=>{timers.push({fn,ms});return timers.length;},clearTimeout(){},Date
  };
  vm.runInNewContext(source.slice(start,end),ctx);
  const conn=ctx.__lv.En,ctl=ctx.__r0.__L1_friendCtl;
  ctl.ensureHook();
  assert.equal(typeof ctl.lookupByName,'function');
  assert.equal(typeof ctl.requestAddFriend,'function');
  assert.equal(ctl.lookupByName('TargetName'),null);
  const invalid=ctl.requestAddFriend('');
  assert.equal(invalid.ok,false);
  assert.equal(invalid.reason,'invalid-name');

  const req=ctl.requestAddFriend('TargetName');
  assert.equal(req.ok,true);
  assert.equal(calls.length,1);
  assert.deepEqual(calls[0], [1,'TargetName']);
  const status=ctl.addFriendStatus('targetname');
  assert.equal(status.status,'sending');
  const dup=ctl.requestAddFriend('TargetName');
  assert.equal(dup.ok,true);
  assert.equal(dup.pending,true);
  assert.equal(calls.length,1);

  conn.handlers.friend[0]({kind:1,ok:true,msg:'已加入好友'});
  const done=ctl.addFriendStatus('TargetName');
  assert.equal(done.status,'ok');
  assert.equal(done.msg,'已加入好友');
  const refreshTimer=timers[timers.length-1];
  assert.ok(refreshTimer&&refreshTimer.ms>=300);
  refreshTimer.fn();
  assert.deepEqual(calls[calls.length-1], [0]);

  conn.handlers.friend[0]({kind:0,max:50,list:[
    {id:77,name:'TargetName',online:true,added:0,mapId:880,map:'天空之城'}
  ]});
  const listed=ctl.lookupByName('targetname');
  assert.ok(listed);
  assert.equal(listed.id,77);
  assert.equal(listed.name,'TargetName');
  assert.equal(listed.mapId,880);
  assert.equal(listed.mapName,'天空之城');
  assert.equal(listed.inList,true);
  assert.equal(listed.unadded,true);
  assert.equal(listed.queryKind,'name');

  conn.handlers.friend[0]({kind:0,max:50,list:[
    {id:77,name:'TargetName',online:true,added:0,mapId:0,map:''}
  ]});
  const cached=ctl.lookupByName('TargetName');
  assert.equal(cached.mapId,880);
  assert.equal(cached.mapName,'天空之城');
  assert.equal(cached.mapFromCache,true);
  assert.equal(cached.mapSource,'kind0-add-response');

  clock+=3000;
  const reqFail=ctl.requestAddFriend('NoSuchRole');
  assert.equal(reqFail.ok,true);
  const failCall=calls[calls.length-1];
  assert.deepEqual(failCall, [1,'NoSuchRole']);
  conn.handlers.friend[0]({kind:1,ok:false,msg:'沒有這個角色\u0000'});
  const failed=ctl.addFriendStatus('NoSuchRole');
  assert.equal(failed.status,'fail');
  assert.equal(failed.msg,'沒有這個角色');
  assert.equal(ctl.lookupByName('NoSuchRole'),null);
});

test('friend id lookup UI renders list, cache and current-map positions safely',()=>{
  const start=source.indexOf("let __frIdLookupLast=''");
  const end=source.indexOf("$('#l1-squad-skill-refresh').onclick=",start);
  assert.ok(start>0&&end>start);
  class El{
    constructor(tag){this.tagName=tag;this.children=[];this.dataset={};this.className='';this._text='';this.hidden=false;this.value='';this.listeners={};this.disabled=false;}
    get textContent(){return this._text;}
    set textContent(v){this._text=String(v??'');if(!this._text)this.children=[];}
    appendChild(child){this.children.push(child);return child;}
    append(...children){this.children.push(...children);}
    addEventListener(name,fn){(this.listeners[name]||(this.listeners[name]=[])).push(fn);}
  }
  const nodes=new Map();
  const $=id=>{if(!nodes.has(id))nodes.set(id,new El('div'));return nodes.get(id);};
  const hits={
    '10':{id:10,name:'UnaddedMap',online:true,afk:false,level:50,cls:2,unadded:true,mapId:330,mapName:'龍之谷',mapFromCache:true,mapIdLeak:true,mapSource:'kind0-list',mapSeenAt:Date.UTC(2026,11,29,3,4,5),inList:true},
    '20':{id:20,name:'',online:false,afk:false,level:0,cls:-1,unadded:false,mapId:770,mapName:'幽影谷',mapFromCache:true,mapIdLeak:false,mapSource:'event:roleMap',mapSeenAt:null,inList:false}
  };
  const timers=[];
  const byNameHits={DragonSlayer:{id:77,name:'DragonSlayer',online:true,afk:false,level:60,cls:3,unadded:true,mapId:440,mapName:'星之湖',mapFromCache:false,mapIdLeak:false,mapSource:'kind0-list',mapSeenAt:null,inList:true,queryKind:'name',query:'DragonSlayer'}};
  const addStatus={},addRequests=[];
  const ctx={
    $,__setTxt:(el,t)=>el.textContent=t,__r0:{__L1_friendCtl:{ensureHook(){},lookupById:id=>hits[id]||null,lookupByName:name=>byNameHits[name]||null,addFriendStatus:name=>addStatus[name]||null,requestAddFriend:name=>{addRequests.push(name);addStatus[name]={status:'sending',msg:'',at:Date.now(),doneAt:0};return{ok:true,name};},refresh:()=>({wait:2000})}},
    document:{createElement:tag=>new El(tag)},
    __lv:{mapNameFn:id=>id===900?'當前之地':''},
    In:{inWorld:true,mapId:900,myId:1,objs:new Map([[30,{id:30,isPc:true,name:'NearbyRole',act:'0',level:22}]])},
    s:v=>String(v??''),
    setTimeout:(fn)=>{timers.push(fn);return timers.length;},setInterval:()=>1,
    uiSectionActive:()=>true
  };
  vm.runInNewContext(source.slice(start,end),ctx);
  const input=$('#l1-frloc-id-input'),btn=$('#l1-frloc-id-btn'),box=$('#l1-frloc-id-result'),st=$('#l1-frloc-id-status');
  assert.equal(typeof btn.onclick,'function');
  assert.equal(typeof input.listeners.keydown?.[0],'function');

  input.value='10';
  ctx.__frIdLookupRun(false);
  assert.equal(box.hidden,false);
  assert.equal(box.dataset.hasMap,'true');
  assert.equal(box.dataset.id,'10');
  const row=box.children[0];
  assert.match(row.children[0].textContent,/UnaddedMap #10/);
  assert.match(row.children[1].textContent,/龍之谷 #330/);
  const tags10=row.children[2].children.map(t=>t.textContent);
  assert.ok(tags10.includes('未加回'));
  assert.ok(tags10.includes('mapId 殘留'));
  assert.ok(tags10.includes('在線'));
  assert.ok(tags10.includes('位置快取'));
  assert.match(st.textContent,/已找到 #10/);

  input.value='20';
  ctx.__frIdLookupRun(false);
  assert.equal(box.children[0].children[0].textContent,'未知玩家 #20');
  assert.match(box.children[0].children[1].textContent,/幽影谷 #770/);
  assert.ok(box.children[0].children[2].children.some(t=>t.textContent==='名單外快取'));

  input.value='#30';
  ctx.__frIdLookupRun(false);
  assert.equal(input.value,'30');
  assert.equal(box.children[0].children[0].textContent,'NearbyRole #30');
  assert.match(box.children[0].children[1].textContent,/當前之地 #900（目前畫面）/);
  assert.ok(box.children[0].children[2].children.some(t=>t.textContent==='目前畫面'));

  input.value='玩家：００３０';
  assert.equal(ctx.__frIdLookupRun(false),true);
  assert.equal(input.value,'30');
  input.value='id: 00010';
  assert.equal(ctx.__frIdLookupRun(false),true);
  assert.equal(input.value,'10');

  input.value='DragonSlayer';
  assert.equal(ctx.__frIdLookupRun(false),true);
  assert.equal(input.value,'DragonSlayer');
  assert.equal(box.hidden,false);
  assert.equal(box.dataset.queryKind,'name');
  assert.equal(box.children[0].children[0].textContent,'DragonSlayer #77');
  assert.match(box.children[0].children[1].textContent,/星之湖 #440/);
  const nameTags=box.children[0].children[2].children.map(t=>t.textContent);
  assert.ok(nameTags.includes('名稱查詢'));
  assert.ok(nameTags.includes('未加回'));
  assert.ok(nameTags.includes('在線'));
  assert.match(st.textContent,/已找到 「DragonSlayer」/);

  input.value='MissingRole';
  assert.equal(ctx.__frIdLookupRun(false),false);
  assert.deepEqual(addRequests,['MissingRole']);
  assert.equal(box.hidden,true);
  assert.match(st.textContent,/已送出加好友封包/);
  addStatus.MissingRole={status:'ok',msg:'',at:Date.now(),doneAt:Date.now()};
  byNameHits.MissingRole={id:88,name:'MissingRole',online:true,afk:false,level:0,cls:-1,unadded:false,mapId:990,mapName:'加好友之地',mapFromCache:true,mapIdLeak:false,mapSource:'kind0-add-response',mapSeenAt:Date.now(),inList:true,queryKind:'name',query:'MissingRole'};
  assert.equal(ctx.__frIdLookupRun(true),true);
  assert.equal(box.hidden,false);
  assert.match(box.children[0].children[1].textContent,/加好友之地 #990/);
  const addTags=box.children[0].children[2].children.map(t=>t.textContent);
  assert.ok(addTags.includes('加好友成功'));
  assert.ok(addTags.includes('加好友回傳'));

  input.value='x'.repeat(21);
  assert.equal(ctx.__frIdLookupRun(false),false);
  assert.equal(box.hidden,true);
  assert.match(st.textContent,/1-20/);
  input.value='0';
  assert.equal(ctx.__frIdLookupRun(false),false);
  assert.equal(box.hidden,true);
  assert.match(st.textContent,/需為正整數/);
  input.value='40';
  let composingPrevented=false;
  input.listeners.keydown[0]({key:'Enter',isComposing:true,preventDefault(){composingPrevented=true;}});
  assert.equal(composingPrevented,false);
  assert.equal(box.hidden,true);
  assert.match(st.textContent,/需為正整數/);
  input.listeners.keydown[0]({key:'Enter',preventDefault(){}});
  assert.equal(box.hidden,true);
  assert.match(st.textContent,/冷卻中/);
});

test('deep capture keeps full players list, party, recruit, silh and callArrow locations beyond old caps',()=>{
  const start=source.indexOf('const __frHookedConns');
  const end=source.indexOf('}catch(_){};try{const __findTpScrolls',start);
  assert.ok(start>0&&end>start);
  let clock=1000;
  const calls={friend:[],recruit:[]};
  const ctx={
    __r0:{L1_MOD:{squadRole:'off'}},
    __edH:(conn,name)=>conn.handlers[name],
    __lv:{En:{friend(...args){calls.friend.push(args);return true;},partyRecruit(...args){calls.recruit.push(args);return true;},handlers:{}}},
    In:{inWorld:true,me:{name:'Me'},myId:1},
    s:v=>String(v??''),
    performance:{now:()=>clock},
    setTimeout:()=>1,clearTimeout(){},Date
  };
  vm.runInNewContext(source.slice(start,end),ctx);
  const conn=ctx.__lv.En,ctl=ctx.__r0.__L1_friendCtl;
  ctl.ensureHook();
  assert.equal(typeof ctl.probeRecruit,'function');
  const wild=conn.handlers['*'][0];
  const rows=[];
  for(let i=0;i<750;i++)rows.push({id:1000+i,name:'P'+i,level:i%60,type:1,sex:0,map:500+(i%20),offline:i%3===0});
  wild('players',{full:true,list:rows,removed:[]});
  const first=ctl.lookupByName('P0'),mid=ctl.lookupByName('P10'),last=ctl.lookupByName('P749');
  assert.ok(first&&mid&&last);
  assert.equal(first.mapId,500);
  assert.equal(first.mapSource,'event:players');
  assert.equal(mid.mapId,510);
  assert.equal(last.mapId,509);
  assert.equal(last.mapSource,'event:players');
  assert.equal(ctl.lookupById('1749').mapId,509);
  assert.equal(ctl.lookupById('1749').mapSource,'event:players');

  const probe1=ctl.probeRecruit(false);
  assert.equal(probe1.ok,true);
  assert.deepEqual(calls.recruit,[[0]]);
  const probe2=ctl.probeRecruit(false);
  assert.equal(probe2.ok,false);
  assert.ok(probe2.wait>0);
  clock+=6000;
  assert.equal(ctl.probeRecruit(false).ok,true);
  assert.equal(calls.recruit.length,2);

  wild('partyRecruit',{open:true,list:[{id:2001,name:'RecruitA',type:1,level:50,n:1,max:5,map:700,avg:50}]});
  assert.equal(ctl.lookupByName('RecruitA').mapId,700);
  assert.equal(ctl.lookupByName('RecruitA').mapSource,'event:partyRecruit');

  wild('party',{t:'all',leader:2100,list:[{id:2100,name:'PartyA',hp:100,map:710,x:1,y:2},{id:2101,name:'PartyB',hp:100,map:711,x:3,y:4}]});
  wild('party',{t:'add',m:{id:2102,name:'PartyC',map:712,x:5,y:6}});
  assert.equal(ctl.lookupByName('PartyA').mapId,710);
  assert.equal(ctl.lookupByName('PartyC').mapId,712);
  wild('party',{t:'pos',list:[{id:2100,map:720,x:7,y:8}]});
  assert.equal(ctl.lookupById('2100').mapId,720);
  assert.equal(ctl.lookupByName('PartyA').mapId,720);
  assert.equal(ctl.lookupByName('PartyA').mapSource,'event:party');

  wild('silh',{name:'QuizStar',level:50,map:'星河'});
  const quiz=ctl.lookupByName('QuizStar');
  assert.ok(quiz);
  assert.equal(quiz.mapName,'星河');
  assert.equal(quiz.mapSource,'event:silh');
  wild('callArrow',{id:2200,kind:1,name:'Caller',map:730,sec:30});
  assert.equal(ctl.lookupById('2200').mapId,730);
  assert.equal(ctl.lookupByName('Caller').mapSource,'event:callArrow');
});

test('players packet received before world state is ready is buffered and replayed once character loads',()=>{
  const start=source.indexOf('const __frHookedConns');
  const end=source.indexOf('}catch(_){};try{const __findTpScrolls',start);
  assert.ok(start>0&&end>start);
  const ctx={
    __r0:{L1_MOD:{squadRole:'off'}},
    __edH:(conn,name)=>conn.handlers[name],
    __lv:{En:{friend(){return true;},partyRecruit(){return true;},handlers:{}}},
    In:{inWorld:false,me:null,myId:0},
    s:v=>String(v??''),
    performance:{now:()=>1000},
    setTimeout:()=>1,clearTimeout(){},Date
  };
  vm.runInNewContext(source.slice(start,end),ctx);
  const conn=ctx.__lv.En,ctl=ctx.__r0.__L1_friendCtl;
  ctl.ensureHook();
  const wild=conn.handlers['*'][0];
  wild('players',{full:true,list:[{id:3001,name:'EarlyBird',level:10,type:1,sex:0,map:800,offline:false}],removed:[]});
  assert.equal(ctl.lookupByName('EarlyBird'),null);
  ctx.In.inWorld=true;ctx.In.me={name:'Me'};ctx.In.myId=5;
  ctl.ensureHook();
  const hit=ctl.lookupByName('EarlyBird');
  assert.ok(hit);
  assert.equal(hit.mapId,800);
  assert.equal(hit.mapSource,'event:players');
});

test('friend id lookup labels leak sources and probes party recruit when auto-add is disabled',()=>{
  const start=source.indexOf("let __frIdLookupLast=''");
  const end=source.indexOf("$('#l1-squad-skill-refresh').onclick=",start);
  assert.ok(start>0&&end>start);
  class El{
    constructor(tag){this.tagName=tag;this.children=[];this.dataset={};this.className='';this._text='';this.hidden=false;this.value='';this.listeners={};this.disabled=false;}
    get textContent(){return this._text;}
    set textContent(v){this._text=String(v??'');if(!this._text)this.children=[];}
    appendChild(child){this.children.push(child);return child;}
    append(...children){this.children.push(...children);}
    addEventListener(name,fn){(this.listeners[name]||(this.listeners[name]=[])).push(fn);}
  }
  const nodes=new Map();
  const $=id=>{if(!nodes.has(id))nodes.set(id,new El('div'));return nodes.get(id);};
  const timers=[],probeCalls=[],addCalls=[];
  const hits={
    '50':{id:50,name:'P50',online:true,afk:false,level:40,cls:1,unadded:false,mapId:501,mapName:'全服之地',mapFromCache:true,mapIdLeak:false,mapSource:'event:players',mapSeenAt:Date.UTC(2026,11,29,3,4,5),inList:false}
  };
  const byNameHits={};
  const ctx={
    $,__setTxt:(el,t)=>el.textContent=t,
    __r0:{__L1_friendCtl:{ensureHook(){},lookupById:id=>hits[id]||null,lookupByName:name=>byNameHits[name]||null,addFriendStatus:()=>null,requestAddFriend:name=>{addCalls.push(name);return{ok:true,name};},probeRecruit:force=>{probeCalls.push(force);return{ok:true};},refresh:()=>{throw new Error('should not call friend refresh while auto-add if off');}}},
    document:{createElement:tag=>new El(tag)},
    __lv:{mapNameFn:id=>id===777?'招募之地':''},
    In:{inWorld:true,mapId:900,myId:1,objs:new Map()},
    s:v=>String(v??''),
    setTimeout:(fn)=>{timers.push(fn);return timers.length;},setInterval:()=>1,
    uiSectionActive:()=>true
  };
  vm.runInNewContext(source.slice(start,end),ctx);
  assert.equal(ctx.__frIdSourceText('event:players',false,true),'全服玩家名單');
  assert.equal(ctx.__frIdSourceText('hud:players',false,true),'全服玩家名單');
  assert.equal(ctx.__frIdSourceText('event:partyRecruit',false,true),'組隊招募');
  assert.equal(ctx.__frIdSourceText('event:party',false,true),'隊伍座標');
  assert.equal(ctx.__frIdSourceText('event:silh',false,true),'問答揭露');
  assert.equal(ctx.__frIdSourceText('event:callArrow',false,true),'號召箭');
  assert.equal(ctx.__frIdSourceText('event:roleMap',false,true),'封包事件');
  const input=$('#l1-frloc-id-input'),box=$('#l1-frloc-id-result'),st=$('#l1-frloc-id-status');
  input.value='50';
  assert.equal(ctx.__frIdLookupRun(false),true);
  let row=box.children[0];
  const tags50=row.children[2].children.map(t=>t.textContent);
  assert.ok(tags50.includes('全服玩家名單'));
  assert.match(row.children[1].textContent,/全服之地 #501/);

  $('#l1-frloc-auto-add').checked=false;
  input.value='ProbeTarget';
  const beforeTimers=timers.length;
  assert.equal(ctx.__frIdLookupRun(false),false);
  assert.equal(addCalls.length,0);
  assert.deepEqual(probeCalls,[false,false]);
  assert.match(st.textContent,/組隊招募名單/);
  assert.ok(timers.length>beforeTimers);
  byNameHits.ProbeTarget={id:3100,name:'ProbeTarget',online:true,afk:false,level:0,cls:-1,unadded:false,mapId:777,mapName:'招募之地',mapFromCache:true,mapIdLeak:false,mapSource:'event:partyRecruit',mapSeenAt:Date.now(),inList:false,queryKind:'name',query:'ProbeTarget'};
  assert.equal(ctx.__frIdLookupRun(true),true);
  row=box.children[0];
  const tagsProbe=row.children[2].children.map(t=>t.textContent);
  assert.ok(tagsProbe.includes('組隊招募'));
  assert.ok(tagsProbe.includes('位置'));
});

test('live game players map resolves Mystery location even when login players packet was missed',()=>{
  const start=source.indexOf('const __frHookedConns');
  const end=source.indexOf('}catch(_){};try{const __findTpScrolls',start);
  assert.ok(start>0&&end>start);
  const ctx={
    __r0:{L1_MOD:{squadRole:'off'}},
    __edH:(conn,name)=>conn.handlers[name],
    __lv:{En:{friend(){return true;},handlers:{}}},
    In:{inWorld:true,me:{name:'Me'},myId:1,players:new Map([
      [777,{id:777,name:'Mystery',level:68,type:1,sex:0,map:330,offline:false}],
      [778,{id:778,name:'OtherPlayer',level:12,type:1,sex:0,map:331,offline:false}]
    ])},
    s:v=>String(v??''),
    performance:{now:()=>1000},
    setTimeout:()=>1,clearTimeout(){},Date
  };
  vm.runInNewContext(source.slice(start,end),ctx);
  const conn=ctx.__lv.En,ctl=ctx.__r0.__L1_friendCtl;
  ctl.ensureHook();
  conn.handlers.friend[0]({kind:0,max:50,list:[{id:777,name:'Mystery',online:true,added:0,level:68,map:'',mapId:0}]});
  const hit=ctl.lookupByName('Mystery');
  assert.ok(hit);
  assert.equal(hit.mapId,330);
  assert.equal(hit.mapSource,'event:players');
  assert.equal(hit.mapFromCache,true);
  assert.ok(hit.mapSeenAt>0);
  assert.equal(hit.inList,true);
  assert.equal(hit.online,true);
  assert.equal(hit.level,68);
  const byId=ctl.lookupById('777');
  assert.ok(byId);
  assert.equal(byId.mapId,330);
  assert.equal(byId.mapSource,'event:players');
  const seen=hit.mapSeenAt;
  assert.equal(ctl.syncGamePlayers(),0);
  assert.equal(ctl.lookupByName('Mystery').mapSeenAt,seen);
  ctx.In.players.set(777,{id:777,name:'Mystery',level:68,type:1,sex:0,map:340,offline:false});
  assert.equal(ctl.syncGamePlayers(),1);
  const moved=ctl.lookupByName('Mystery');
  assert.equal(moved.mapId,340);
  assert.equal(moved.mapSource,'event:players');
  assert.equal(ctl.lookupById('777').mapId,340);
  assert.equal(ctl.lookupByName('OtherPlayer').mapId,331);
});

test('game HUD online list supplies map-name fallback and admin list maps are captured',()=>{
  const start=source.indexOf('const __frHookedConns');
  const end=source.indexOf('}catch(_){};try{const __findTpScrolls',start);
  assert.ok(start>0&&end>start);
  const row={
    getAttribute:n=>n==='data-pid'?'777':null,
    querySelector(sel){
      if(sel==='.nm')return {textContent:'Mystery'};
      if(sel==='.mp span')return {textContent:'冰雪之地'};
      return null;
    }
  };
  const ctx={
    __r0:{L1_MOD:{squadRole:'off'}},
    __edH:(conn,name)=>conn.handlers[name],
    __lv:{En:{friend(){return true;},handlers:{}}},
    In:{inWorld:true,me:{name:'Me'},myId:1,players:new Map()},
    document:{querySelectorAll(sel){return /lmui-wholist/.test(sel)?[row]:[];}},
    s:v=>String(v??''),
    performance:{now:()=>1000},
    setTimeout:()=>1,clearTimeout(){},Date
  };
  vm.runInNewContext(source.slice(start,end),ctx);
  const conn=ctx.__lv.En,ctl=ctx.__r0.__L1_friendCtl;
  ctl.ensureHook();
  const hit=ctl.lookupByName('Mystery');
  assert.ok(hit);
  assert.equal(hit.mapId,0);
  assert.equal(hit.mapName,'冰雪之地');
  assert.equal(hit.mapSource,'hud:players');
  assert.ok(hit.mapSeenAt>0);
  assert.equal(hit.inList,false);
  const byId=ctl.lookupById('777');
  assert.ok(byId);
  assert.equal(byId.mapName,'冰雪之地');
  assert.equal(byId.mapSource,'hud:players');
  conn.handlers['*'][0]('admin',{list:[{id:888,name:'AdminTarget',level:50,type:1,state:0,map:742}]});
  const adm=ctl.lookupById('888');
  assert.ok(adm);
  assert.equal(adm.mapId,742);
  assert.equal(adm.mapSource,'event:admin');
});

test('friend lookup enriches map name from HUD when game players map only has mapId',()=>{
  const start=source.indexOf('const __frHookedConns');
  const end=source.indexOf('}catch(_){};try{const __findTpScrolls',start);
  assert.ok(start>0&&end>start);
  const row={
    getAttribute:n=>n==='data-pid'?'777':null,
    querySelector(sel){
      if(sel==='.nm')return {textContent:'Mystery'};
      if(sel==='.mp span')return {textContent:'冰雪之地'};
      return null;
    }
  };
  const ctx={
    __r0:{L1_MOD:{squadRole:'off'}},
    __edH:(conn,name)=>conn.handlers[name],
    __lv:{En:{friend(){return true;},handlers:{}}},
    In:{inWorld:true,me:{name:'Me'},myId:1,players:new Map([[777,{id:777,name:'Mystery',level:68,type:1,sex:0,map:330,offline:false}]])},
    document:{querySelectorAll(sel){return /lmui-wholist/.test(sel)?[row]:[];}},
    s:v=>String(v??''),
    performance:{now:()=>1000},
    setTimeout:()=>1,clearTimeout(){},Date
  };
  vm.runInNewContext(source.slice(start,end),ctx);
  const ctl=ctx.__r0.__L1_friendCtl;
  ctl.ensureHook();
  const hit=ctl.lookupByName('Mystery');
  assert.ok(hit);
  assert.equal(hit.id,777);
  assert.equal(hit.mapId,330);
  assert.equal(hit.mapName,'冰雪之地');
  assert.equal(hit.mapSource,'hud:players');
  const seen=hit.mapSeenAt;
  const again=ctl.lookupByName('Mystery');
  assert.equal(again.mapName,'冰雪之地');
  assert.equal(again.mapSource,'hud:players');
  assert.equal(again.mapSeenAt,seen);
  assert.equal(ctl.lookupById('777').mapName,'冰雪之地');
});

test('friend map names resolve aliases and mapnames endpoint when game mapNameFn is unavailable',async()=>{
  const start=source.indexOf('const __frMapNameAlias=');
  const end=source.indexOf("let __frLocSig=''",start);
  assert.ok(start>0&&end>start);
  const ctx={
    fetch:()=>Promise.resolve({ok:true,json:()=>Promise.resolve({'473':'3樓 冥法軍訓練場','330':'龍之谷'})}),
    document:{body:{classList:{contains:c=>c==='xm-in-vil'}}},
    __lv:{mapNameFn:()=>''},
    renderFriendLocations(){}
  };
  vm.runInNewContext(source.slice(start,end),ctx);
  assert.equal(ctx.__frResolveMapName(43,''),'巨蟻洞穴 1樓');
  assert.equal(ctx.__frResolveMapName(4,''),'整個大陸');
  assert.equal(ctx.__frResolveMapName(69,''),'聖誕雪村');
  assert.equal(ctx.__frResolveMapName(473,''),'');
  await new Promise(resolve=>setTimeout(resolve,0));
  assert.equal(ctx.__frResolveMapName(473,''),'3樓 冥法軍訓練場');
  assert.equal(ctx.__frResolveMapName(330,''),'龍之谷');
  assert.equal(ctx.__frResolveMapName(999,'自訂地圖'),'自訂地圖');
});

test('friend location rows wrap map and tags instead of clipping at narrow panel widths',()=>{
  const css=source.slice(source.indexOf('#l1-mod-panel .l1-frloc-id-result{'),source.indexOf('#l1-mod-panel .l1-frloc-tag[data-kind="map"]{'));
  assert.ok(css.includes('.l1-frloc-row{display:flex;flex-wrap:wrap'));
  assert.ok(css.includes('.l1-frloc-map{flex:1 1 100%'));
  assert.ok(css.includes('.l1-frloc-tags{display:flex;gap:3px;flex:1 1 100%'));
  assert.ok(!/\.l1-frloc-map\{[^}]*text-overflow:ellipsis/.test(css));
  assert.ok(!/\.l1-frloc-map\{[^}]*white-space:nowrap/.test(css));
});

test('online friend already in list without map still sends add-friend packet and then renders returned map',()=>{
  const start=source.indexOf("let __frIdLookupLast=''");
  const end=source.indexOf("$('#l1-squad-skill-refresh').onclick=",start);
  assert.ok(start>0&&end>start);
  class El{
    constructor(tag){this.tagName=tag;this.children=[];this.dataset={};this.className='';this._text='';this.hidden=false;this.value='';this.listeners={};this.disabled=false;this.checked=false;}
    get textContent(){return this._text;}
    set textContent(v){this._text=String(v??'');if(!this._text)this.children=[];}
    appendChild(child){this.children.push(child);return child;}
    append(...children){this.children.push(...children);}
    addEventListener(name,fn){(this.listeners[name]||(this.listeners[name]=[])).push(fn);}
  }
  const nodes=new Map();
  const $=id=>{if(!nodes.has(id))nodes.set(id,new El('div'));return nodes.get(id);};
  $('#l1-frloc-auto-add').checked=true;
  const baseHit={id:269084518,name:'校花',online:true,afk:false,level:54,cls:1,unadded:true,mapId:0,mapName:'',mapFromCache:false,mapIdLeak:false,mapSource:'',mapSeenAt:null,inList:true,queryKind:'name',query:'校花'};
  const byNameHits={'校花':baseHit};
  const addStatus={},addRequests=[];
  const ctx={
    $,__setTxt:(el,t)=>el.textContent=t,
    __r0:{__L1_friendCtl:{ensureHook(){},lookupById:()=>null,lookupByName:name=>byNameHits[name]||null,addFriendStatus:name=>addStatus[name]||null,requestAddFriend:name=>{addRequests.push(name);addStatus[name]={status:'sending',msg:'',at:Date.now(),doneAt:0};return{ok:true,name};},refresh:()=>({wait:2000})}},
    document:{createElement:tag=>new El(tag)},
    __lv:{mapNameFn:()=>''},
    In:{inWorld:true,mapId:900,myId:1,objs:new Map()},
    s:v=>String(v??''),
    setTimeout:()=>1,setInterval:()=>1,
    uiSectionActive:()=>true
  };
  vm.runInNewContext(source.slice(start,end),ctx);
  const input=$('#l1-frloc-id-input'),box=$('#l1-frloc-id-result'),st=$('#l1-frloc-id-status');
  input.value='校花';
  assert.equal(ctx.__frIdLookupRun(false),false);
  assert.deepEqual(addRequests,['校花']);
  assert.match(st.textContent,/已送出加好友封包/);
  assert.equal(box.dataset.hasMap,'false');
  addStatus['校花']={status:'ok',msg:'已加入好友',at:Date.now(),doneAt:Date.now()};
  byNameHits['校花']={...baseHit,mapId:473,mapName:'3樓 冥法軍訓練場',mapFromCache:true,mapSource:'kind0-add-response',mapSeenAt:Date.now()};
  assert.equal(ctx.__frIdLookupRun(true),true);
  assert.equal(box.hidden,false);
  assert.match(box.children[0].children[1].textContent,/3樓 冥法軍訓練場 #473/);
  const tags=box.children[0].children[2].children.map(t=>t.textContent);
  assert.ok(tags.includes('加好友成功'));
  assert.ok(tags.includes('加好友回傳'));

  $('#l1-frloc-auto-add').checked=false;
  input.value='校花二號';
  byNameHits['校花二號']={...baseHit,name:'校花二號',id:269084519,query:'校花二號'};
  assert.equal(ctx.__frIdLookupRun(false),false);
  assert.deepEqual(addRequests,['校花']);
  assert.match(st.textContent,/已停用自動加好友/);
});

test('friend locations survive temporary world leave and same-character reload through session cache',()=>{
  const start=source.indexOf('const __frHookedConns');
  const end=source.indexOf('}catch(_){};try{const __findTpScrolls',start);
  assert.ok(start>0&&end>start);
  const slice=source.slice(start,end);
  const store={};
  const sessionStorage={
    getItem:k=>Object.prototype.hasOwnProperty.call(store,k)?store[k]:null,
    setItem:(k,v)=>{store[k]=String(v);},
    removeItem:k=>{delete store[k];}
  };
  const makeCtx=inObj=>({
    __r0:{L1_MOD:{squadRole:'off'}},
    __edH:(conn,name)=>conn.handlers[name],
    __lv:{En:{friend(){return true;},handlers:{}}},
    In:inObj,
    sessionStorage,
    s:v=>String(v??''),
    performance:{now:()=>1000},
    setTimeout:()=>1,clearTimeout(){},Date
  });
  const joinCtx=ctx=>{vm.runInNewContext(slice,ctx);return ctx.__r0.__L1_friendCtl;};
  const inWorld={inWorld:true,me:{name:'Me'},myId:777,curChar:{name:'Me'},mapId:1,objs:new Map(),players:new Map([
    [888,{id:888,name:'Mystery',level:68,map:473}]
  ])};
  const ctx=makeCtx(inWorld);
  const ctl=joinCtx(ctx);
  ctl.ensureHook();
  const initial=ctl.lookupByName('Mystery');
  assert.ok(initial);
  assert.equal(initial.mapId,473);
  assert.equal(initial.mapSource,'event:players');
  const seenAt=initial.mapSeenAt;
  assert.ok(seenAt>0);

  inWorld.inWorld=false;inWorld.me=null;inWorld.players.clear();
  ctl.ensureHook();
  const key='__ed_frloc_v1_777';
  assert.ok(store[key],'leaving the world should flush the location cache to sessionStorage');
  const stored=JSON.parse(store[key]);
  assert.equal(stored.list[0].name,'Mystery');
  assert.equal(stored.list[0].mapId,473);
  assert.equal(stored.list[0].seenAt,seenAt);

  inWorld.inWorld=true;inWorld.me={name:'Me'};
  ctl.ensureHook();
  const reentered=ctl.lookupByName('Mystery');
  assert.ok(reentered,'same character re-entry keeps the last known location');
  assert.equal(reentered.mapId,473);
  assert.equal(reentered.mapSeenAt,seenAt);
  assert.equal(reentered.mapFromCache,true);

  inWorld.myId=999;inWorld.me={name:'Other'};inWorld.curChar={name:'Other'};
  ctl.ensureHook();
  assert.equal(ctl.lookupByName('Mystery'),null,'switching to another character clears the old character cache');

  const reloadCtx=makeCtx({inWorld:true,me:{name:'Me'},myId:777,curChar:{name:'Me'},mapId:1,objs:new Map(),players:new Map()});
  const reloadCtl=joinCtx(reloadCtx);
  reloadCtl.ensureHook();
  const restored=reloadCtl.lookupByName('Mystery');
  assert.ok(restored,'same-character reload restores the session location cache');
  assert.equal(restored.id,888);
  assert.equal(restored.mapId,473);
  assert.equal(restored.mapSeenAt,seenAt);
  assert.equal(restored.mapSource,'event:players');
  assert.equal(restored.inList,false);
});

test('probeWho, clan/feud/object packets, numeric string maps and full HUD sync resolve unadded friends',()=>{
  const start=source.indexOf('const __frHookedConns');
  const end=source.indexOf('}catch(_){};try{const __findTpScrolls',start);
  assert.ok(start>0&&end>start);
  let clock=1000;
  const whoCalls=[];
  const hudRows=[
    {
      getAttribute:n=>n==='data-pid'?'270702522':(n==='data-map'?'473':null),
      querySelector(sel){
        if(sel==='.nm')return {textContent:'[妖精] 楊貴妃'};
        if(sel==='.mp span')return {textContent:'3樓 冥法軍訓練場'};
        return null;
      }
    },
    {
      getAttribute:n=>n==='data-pid'?'270702523':null,
      querySelector(sel){
        if(sel==='.nm')return {textContent:'PlaceholderRole'};
        if(sel==='.mp span')return {textContent:'互加好友才看得到位置'};
        return null;
      }
    }
  ];
  const ctx={
    __r0:{L1_MOD:{squadRole:'off'}},
    __edH:(conn,name)=>conn.handlers[name],
    __lv:{En:{friend(){return true;},partyRecruit(){return true;},who(...args){whoCalls.push(args);return true;},handlers:{}}},
    In:{
      inWorld:true,me:{name:'Me'},myId:1,mapId:520,
      players:new Map([[901,{name:'KeyOnlyId',map:'473'}]]),
      objs:new Map([[902,{id:902,isPc:true,name:'WalkedPast',act:'death'}]]),
      clanMembers:[{id:903,name:'ClanMate',map:'地圖 330'}]
    },
    document:{querySelectorAll(sel){return /lmui-wholist/.test(sel)?hudRows:[];}},
    s:v=>String(v??''),
    performance:{now:()=>clock},
    setTimeout:()=>1,clearTimeout(){},Date
  };
  vm.runInNewContext(source.slice(start,end),ctx);
  const conn=ctx.__lv.En,ctl=ctx.__r0.__L1_friendCtl;
  ctl.ensureHook();

  assert.equal(ctl.probeWho('楊貴妃',false).ok,true);
  assert.deepEqual(whoCalls,[['楊貴妃']]);
  assert.equal(ctl.probeWho('楊貴妃',false).ok,false);
  clock+=6000;
  assert.equal(ctl.probeWho('',false).ok,true);
  assert.deepEqual(whoCalls[1],['']);

  conn.handlers.friend[0]({kind:0,max:50,list:[
    {id:270702522,name:'楊貴妃',online:true,added:0,level:54,map:'互加好友才看得到位置',mapId:0},
    {id:270702523,name:'PlaceholderRole',online:true,added:0,level:50,map:'地圖 0',mapId:0}
  ]});

  const members=Object.fromEntries(ctl.members().map(m=>[m.name,m]));
  assert.equal(members['楊貴妃'].mapId,473);
  assert.equal(members['楊貴妃'].mapName,'3樓 冥法軍訓練場');
  assert.equal(members['楊貴妃'].mapSource,'hud:players');
  assert.equal(members['楊貴妃'].mapFromCache,true);
  assert.equal(members['PlaceholderRole'].mapId,0);
  assert.equal(members['PlaceholderRole'].mapName,'');

  const keyOnly=ctl.lookupById('901');
  assert.ok(keyOnly);
  assert.equal(keyOnly.mapId,473);
  assert.equal(keyOnly.mapName,'');

  const walked=ctl.lookupByName('WalkedPast');
  assert.ok(walked);
  assert.equal(walked.mapId,520);
  assert.equal(walked.mapSource,'nearby:objs');

  const clanHit=ctl.lookupByName('ClanMate');
  assert.ok(clanHit);
  assert.equal(clanHit.mapId,330);
  assert.equal(clanHit.mapSource,'event:clan');

  const wild=conn.handlers['*'][0];
  wild('clanInfo',{members:[{id:904,name:'ClanPacket',map:610}]});
  wild('feud',{list:[{id:905,name:'FeudEnemy',map:620}]});
  wild('who',{list:[{id:906,name:'WhoTarget',map:630}]});
  wild('object',{id:907,isPc:true,name:'SpawnedPc'});
  wild('chat',{target:{id:908,name:'ChatNoise'},mapId:640,map:'不該擷取'});

  assert.equal(ctl.lookupByName('ClanPacket').mapId,610);
  assert.equal(ctl.lookupByName('ClanPacket').mapSource,'event:clan');
  assert.equal(ctl.lookupByName('FeudEnemy').mapId,620);
  assert.equal(ctl.lookupByName('FeudEnemy').mapSource,'event:feud');
  assert.equal(ctl.lookupByName('WhoTarget').mapId,630);
  assert.equal(ctl.lookupByName('WhoTarget').mapSource,'event:who');
  assert.equal(ctl.lookupByName('SpawnedPc').mapId,520);
  assert.equal(ctl.lookupByName('SpawnedPc').mapSource,'nearby:objs');
  assert.equal(ctl.lookupByName('ChatNoise'),null);
});

test('cross-tab shared localStorage cache syncs discovered locations across characters on same host',()=>{
  const start=source.indexOf('const __frHookedConns');
  const end=source.indexOf('}catch(_){};try{const __findTpScrolls',start);
  assert.ok(start>0&&end>start);
  const slice=source.slice(start,end);
  const localBacking={};
  const localStorage={
    getItem:k=>Object.prototype.hasOwnProperty.call(localBacking,k)?localBacking[k]:null,
    setItem:(k,v)=>{localBacking[k]=String(v);},
    removeItem:k=>{delete localBacking[k];}
  };
  const timersA=[];
  const makeCtx=(inObj,timers)=>({
    __r0:{L1_MOD:{squadRole:'off'}},
    __edH:(conn,name)=>conn.handlers[name],
    __lv:{En:{friend(){return true;},handlers:{}}},
    In:inObj,
    localStorage,
    location:{host:'s3.example.test'},
    s:v=>String(v??''),
    performance:{now:()=>1000},
    setTimeout:fn=>{timers.push(fn);return timers.length;},clearTimeout(){},Date
  });

  const ctxA=makeCtx({inWorld:true,me:{name:'CharA'},myId:101,mapId:4,objs:new Map(),players:new Map([[270702522,{id:270702522,name:'楊貴妃',map:473}]])},timersA);
  vm.runInNewContext(slice,ctxA);
  ctxA.__r0.__L1_friendCtl.ensureHook();
  assert.equal(ctxA.__r0.__L1_friendCtl.lookupByName('楊貴妃').mapId,473);
  while(timersA.length)timersA.shift()();
  assert.ok(localBacking['__ed_frloc_shared_v1_s3.example.test']);

  const timersB=[];
  const ctxB=makeCtx({inWorld:true,me:{name:'CharB'},myId:202,mapId:4,objs:new Map(),players:new Map()},timersB);
  vm.runInNewContext(slice,ctxB);
  ctxB.__r0.__L1_friendCtl.ensureHook();
  const sharedHit=ctxB.__r0.__L1_friendCtl.lookupByName('楊貴妃');
  assert.ok(sharedHit);
  assert.equal(sharedHit.id,270702522);
  assert.equal(sharedHit.mapId,473);
  assert.equal(sharedHit.mapSource,'event:players');
});

test('live same-map player overrides stale cache and friend list shows source tags and click-to-lookup',()=>{
  const start=source.indexOf("let __frLocSig=''");
  const end=source.indexOf("$('#l1-squad-skill-refresh').onclick=",start);
  assert.ok(start>0&&end>start);
  class El{
    constructor(tag){this.tagName=tag;this.children=[];this.dataset={};this.className='';this._text='';this.hidden=false;this.value='';this.listeners={};this.disabled=false;this.style={};}
    get textContent(){return this._text;}
    set textContent(v){this._text=String(v??'');if(!this._text)this.children=[];}
    appendChild(child){this.children.push(child);return child;}
    append(...children){this.children.push(...children);}
    addEventListener(name,fn){(this.listeners[name]||(this.listeners[name]=[])).push(fn);}
  }
  const nodes=new Map();
  const $=id=>{if(!nodes.has(id))nodes.set(id,new El('div'));return nodes.get(id);};
  const now=Date.now();
  const members=[
    {id:10,name:'Mystery',online:true,afk:false,level:68,cls:2,mapId:473,mapName:'3樓 冥法軍訓練場',unadded:true,mapFromCache:true,mapSource:'event:players',mapSeenAt:now,mapIdLeak:false},
    {id:20,name:'StaleCached',online:true,afk:false,level:54,cls:1,mapId:473,mapName:'3樓 冥法軍訓練場',unadded:true,mapFromCache:true,mapSource:'event:players',mapSeenAt:now-60000,mapIdLeak:false}
  ];
  const probeWhoCalls=[],probeRecruitCalls=[],syncCalls=[];
  const ctx={
    $,__setTxt:(el,t)=>el.textContent=t,
    __r0:{__L1_friendCtl:{
      ensureHook(){},
      syncAllSources(f){syncCalls.push(f);return 0;},
      probeWho(nm,f){probeWhoCalls.push([nm,f]);return{ok:true};},
      probeRecruit(f){probeRecruitCalls.push(f);return{ok:true};},
      refresh:()=>({ok:true}),
      info:()=>({inWorld:true,loaded:true,updatedAt:now}),
      members:()=>members.slice(),
      lookupById:id=>members.find(m=>String(m.id)===String(id))||null,
      lookupByName:nm=>members.find(m=>m.name===nm)?{...members.find(m=>m.name===nm),inList:true,queryKind:'name',query:nm}:null,
      addFriendStatus:()=>null,
      requestAddFriend:()=>({ok:true})
    }},
    document:{createElement:tag=>new El(tag)},
    __lv:{mapNameFn:id=>id===4?'亞丁大陸':(id===473?'3樓 冥法軍訓練場':'')},
    In:{inWorld:true,mapId:4,myId:1,objs:new Map([[20,{id:20,isPc:true,name:'StaleCached',act:'0',level:54}]])},
    s:v=>String(v??''),
    setTimeout:()=>1,setInterval:()=>1,
    uiSectionActive:()=>true
  };
  vm.runInNewContext(source.slice(start,end),ctx);
  ctx.renderFriendLocations();
  const list=$('#l1-frloc-list');
  const mysteryRow=list.children.find(r=>r.children[0].textContent==='Mystery');
  assert.ok(mysteryRow);
  const mTags=mysteryRow.children[2].children.map(t=>t.textContent);
  assert.ok(mTags.includes('記憶位置'));
  assert.ok(mTags.includes('全服玩家名單'));
  assert.ok(mTags.some(t=>t.startsWith('更新 ')));

  const liveRow=list.children.find(r=>r.children[0].textContent==='StaleCached');
  assert.ok(liveRow);
  assert.match(liveRow.children[1].textContent,/亞丁大陸 #4（同圖）/);

  liveRow.onclick();
  assert.equal($('#l1-frloc-id-input').value,'StaleCached');
  const resultBox=$('#l1-frloc-id-result');
  assert.equal(resultBox.hidden,false);
  assert.match(resultBox.children[0].children[1].textContent,/亞丁大陸 #4（目前畫面）/);

  ctx.refreshFriendLocations();
  assert.ok(syncCalls.includes(true));
  assert.ok(probeRecruitCalls.length>=1);
  assert.ok(probeWhoCalls.some(c=>c[0]===''));
});

test('every non-quiet friend query triggers active capture probes and refresh even with cached map',()=>{
  const start=source.indexOf("let __frIdLookupLast=''");
  const end=source.indexOf("$('#l1-squad-skill-refresh').onclick=",start);
  assert.ok(start>0&&end>start);
  class El{
    constructor(tag='div'){this.tagName=String(tag).toUpperCase();this.children=[];this.dataset={};this.className='';this._text='';this.hidden=false;this.value='';this.disabled=false;this.checked=false;this.listeners={};}
    get textContent(){return this._text;}
    set textContent(v){this._text=String(v??'');if(this._text==='')this.children=[];}
    appendChild(c){this.children.push(c);return c;}
    append(...cs){this.children.push(...cs);}
    addEventListener(ev,fn){(this.listeners[ev]=this.listeners[ev]||[]).push(fn);}
  }
  const nodes=new Map();
  const $=sel=>{const k=String(sel).replace(/^#/,'');if(!nodes.has(k))nodes.set(k,new El());return nodes.get(k);};
  $('#l1-frloc-id-input').value='Mystery';
  const mapped={id:270751903,name:'Mystery',online:true,afk:false,level:68,unadded:false,mapId:473,mapName:'3樓 冥法軍訓練場',mapFromCache:true,mapIdLeak:false,mapSource:'kind0-list',mapSeenAt:Date.now(),nearby:false,inList:true};
  const probeCalls=[],whoCalls=[],syncCalls=[],refreshCalls=[],timers=[];
  const ctx={
    $,__setTxt:(el,t)=>{el.textContent=t;},
    __r0:{__L1_friendCtl:{
      ensureHook(){},
      lookupById:()=>null,
      lookupByName:name=>name==='Mystery'?mapped:null,
      addFriendStatus:()=>null,
      requestAddFriend:()=>{throw new Error('mapped hit must not request add friend');},
      probeRecruit:force=>{probeCalls.push(force);return{ok:true};},
      probeWho:(name,force)=>{whoCalls.push([name,force]);return{ok:true};},
      syncAllSources:force=>{syncCalls.push(force);return 0;},
      refresh:force=>{refreshCalls.push(force);return{ok:true};}
    }},
    document:{createElement:tag=>new El(tag)},
    __lv:{mapNameFn:()=>''},
    In:{inWorld:true,mapId:900,myId:1,objs:new Map()},
    s:v=>String(v??''),
    setTimeout:(fn,ms)=>{timers.push({fn,ms});return timers.length;},
    setInterval:()=>1,
    uiSectionActive:()=>true,
    Date
  };
  vm.runInNewContext(source.slice(start,end),ctx);
  assert.equal(ctx.__frIdLookupRun(false),true);
  assert.deepEqual(probeCalls,[false]);
  assert.deepEqual(whoCalls,[['Mystery',false]]);
  assert.ok(syncCalls.length>=2 && syncCalls.every(v=>v===true));
  assert.deepEqual(refreshCalls,[true]);
  assert.ok(timers.some(t=>t.ms===700));
  assert.equal($('#l1-frloc-id-result').hidden,false);
  const syncBeforeQuiet=syncCalls.length;
  assert.equal(ctx.__frIdLookupRun(true),true);
  assert.deepEqual(probeCalls,[false]);
  assert.deepEqual(whoCalls,[['Mystery',false]]);
  assert.deepEqual(refreshCalls,[true]);
  assert.equal(syncCalls.length,syncBeforeQuiet+1);
});

test('server message coordinate share and local chat coordinates are captured as map sources',()=>{
  const start=source.indexOf('const __frHookedConns');
  const end=source.indexOf('}catch(_){};try{const __findTpScrolls',start);
  assert.ok(start>0&&end>start);
  const ctx={
    __r0:{L1_MOD:{squadRole:'off'}},
    __edH:(conn,name)=>conn.handlers[name],
    __lv:{En:{friend(){return true;},handlers:{}}},
    In:{inWorld:true,me:{name:'Me'},myId:1,curChar:{name:'Me'},mapId:900,objs:new Map([[55,{name:'NearRole'}]]),players:new Map()},
    s:v=>String(v??''),
    performance:{now:()=>1000},
    setTimeout:()=>1,clearTimeout(){},Date
  };
  vm.runInNewContext(source.slice(start,end),ctx);
  const ctl=ctx.__r0.__L1_friendCtl,conn=ctx.__lv.En;
  ctl.ensureHook();
  const wild=conn.handlers['*'][0];
  wild('serverMsg',{id:1784,args:['FarRole','3樓 冥法軍訓練場']});
  const shared=ctl.lookupByName('FarRole');
  assert.ok(shared);
  assert.equal(shared.mapName,'3樓 冥法軍訓練場');
  assert.equal(shared.mapSource,'servermsg:coords');
  wild('chat',{type:2,id:55,text:'hello',x:12,y:34});
  const near=ctl.lookupByName('NearRole');
  assert.ok(near);
  assert.equal(near.mapId,900);
  assert.equal(near.mapSource,'chat:local');
});

test('already-friend response shows clear status and does not resend add-friend packet',()=>{
  const start=source.indexOf("let __frIdLookupLast=''");
  const end=source.indexOf("$('#l1-squad-skill-refresh').onclick=",start);
  assert.ok(start>0&&end>start);
  const uiSource=source.slice(start,end);
  class El{
    constructor(){this.children=[];this.dataset={};this.className='';this._text='';this.hidden=false;this.value='';this.checked=false;this.disabled=false;this.listeners={};}
    set textContent(v){this._text=String(v);if(!this._text)this.children=[];}
    get textContent(){return this._text;}
    appendChild(c){this.children.push(c);}
    append(...cs){for(const c of cs)this.children.push(c);}
    addEventListener(t,fn){(this.listeners[t]=this.listeners[t]||[]).push(fn);}
  }
  const nodes=new Map();
  const $=sel=>{const k=String(sel);if(!nodes.has(k))nodes.set(k,new El());return nodes.get(k);};
  const addRequests=[],addStatus={'校花':{status:'fail',msg:'校花 已經是好友了。',at:Date.now(),doneAt:Date.now()}};
  const hits={'校花':{id:269084518,name:'校花',online:true,inList:true,mapId:0,mapName:''}};
  const ctx={
    $,__setTxt:(el,t)=>el.textContent=t,
    __r0:{__L1_friendCtl:{ensureHook(){},syncAllSources(){},probeRecruit(){return null;},probeWho(){return null;},lookupById:()=>null,lookupByName:name=>hits[name]||null,addFriendStatus:name=>addStatus[name]||null,requestAddFriend:name=>{addRequests.push(name);return{ok:true,name};},refresh:()=>({ok:true})}},
    document:{createElement:()=>new El()},
    __lv:{mapNameFn:()=>''},
    In:{inWorld:true,mapId:900,myId:1,objs:new Map()},
    s:v=>String(v??''),
    setTimeout:()=>1,setInterval:()=>1,uiSectionActive:()=>true
  };
  vm.runInNewContext(uiSource,ctx);
  $('l1-frloc-auto-add').checked=true;
  $('#l1-frloc-auto-add').checked=true;
  $('#l1-frloc-id-input').value='校花';
  assert.equal(ctx.__frIdLookupRun(false),false);
  ctx.__frIdLookupRender();
  assert.deepEqual(addRequests,[]);
  const box=$('#l1-frloc-id-result');
  assert.equal(box.hidden,false);
  const row=box.children[0];
  const tags=row.children[2].children.map(t=>t.textContent);
  assert.ok(tags.includes('已是好友'));
  assert.ok(!tags.includes('加好友失敗'));
  assert.match($('#l1-frloc-id-status').textContent,/伺服器回覆已經是好友/);
});

test('first add friend location is saved immediately and survives transient character id loss or switch',()=>{
  const start=source.indexOf('const __frHookedConns');
  const end=source.indexOf('}catch(_){};try{const __findTpScrolls',start);
  assert.ok(start>0&&end>start);
  const slice=source.slice(start,end);
  const ss={},ls={};
  const mkStore=obj=>({getItem:k=>Object.prototype.hasOwnProperty.call(obj,k)?obj[k]:null,setItem:(k,v)=>{obj[k]=String(v);},removeItem:k=>{delete obj[k];}});
  const In={inWorld:true,me:{name:'Me'},myId:777,curChar:{name:'Me'},mapId:1,objs:new Map(),players:new Map()};
  const conn={handlers:{},friend(){return true;},who(){return true;},partyRecruit(){return true;}};
  const ctx={
    __r0:{L1_MOD:{squadRole:'off'}},
    __edH:(c,n)=>(c.handlers[n]||(c.handlers[n]=[])),
    __lv:{En:conn},
    In,
    sessionStorage:mkStore(ss),
    localStorage:mkStore(ls),
    s:v=>String(v??''),
    performance:{now:()=>1000},
    setTimeout:()=>1,clearTimeout(){},setInterval:()=>1,Date
  };
  vm.runInNewContext(slice,ctx);
  const ctl=ctx.__r0.__L1_friendCtl;
  ctl.ensureHook();
  const addRes=ctl.requestAddFriend('校花');
  assert.ok(addRes&&addRes.ok);
  conn.handlers.friend[0]({kind:1,ok:true,msg:'已加入'});
  conn.handlers.friend[0]({kind:0,max:50,list:[{id:269084518,name:'校花',online:true,afk:false,level:54,map:'3樓 冥法軍訓練場',mapId:473}]});
  assert.ok(ss['__ed_frloc_v1_777'],'add response map should be persisted immediately');
  const stored=JSON.parse(ss['__ed_frloc_v1_777']);
  assert.ok(stored.list.some(r=>r.id===269084518&&r.mapId===473));
  const hit=ctl.lookupByName('校花');
  assert.ok(hit);
  assert.equal(hit.mapId,473);
  const seen=hit.mapSeenAt;

  In.myId=0;
  ctl.ensureHook();
  const transient=ctl.lookupByName('校花');
  assert.ok(transient,'transient myId=0 must not wipe the location cache');
  assert.equal(transient.mapId,473);
  assert.equal(transient.mapSeenAt,seen);

  In.myId=777;
  ctl.ensureHook();
  In.myId=999;In.me={name:'Other'};In.curChar={name:'Other'};
  ctl.ensureHook();
  const shared=ctl.lookupByName('校花');
  assert.ok(shared,'shared character cache keeps the location across character switches');
  assert.equal(shared.mapId,473);
  assert.equal(shared.mapSeenAt,seen);
  In.myId=777;In.me={name:'Me'};In.curChar={name:'Me'};
  ctl.ensureHook();
  const restored=ctl.lookupByName('校花');
  assert.ok(restored,'switching back restores the persisted cache of the previous character');
  assert.equal(restored.mapId,473);
  assert.equal(restored.mapSeenAt,seen);
});

test('manual re-add friend deletes then re-adds target and captures returned map',()=>{
  const start=source.indexOf('const __frHookedConns');
  const end=source.indexOf('}catch(_){};try{const __findTpScrolls',start);
  assert.ok(start>0&&end>start);
  const slice=source.slice(start,end);
  const ss={},ls={},timers=[],sent=[];
  const mkStore=obj=>({getItem:k=>Object.prototype.hasOwnProperty.call(obj,k)?obj[k]:null,setItem:(k,v)=>{obj[k]=String(v);},removeItem:k=>{delete obj[k];}});
  const In={inWorld:true,me:{name:'Me'},myId:777,curChar:{name:'Me'},mapId:1,objs:new Map(),players:new Map()};
  const conn={handlers:{},friend(...a){sent.push(a);return true;},who(){return true;},partyRecruit(){return true;}};
  const ctx={
    __r0:{L1_MOD:{squadRole:'off'}},
    __edH:(c,n)=>(c.handlers[n]||(c.handlers[n]=[])),
    __lv:{En:conn},
    In,
    sessionStorage:mkStore(ss),
    localStorage:mkStore(ls),
    s:v=>String(v??''),
    performance:{now:()=>1000},
    setTimeout:(fn,ms)=>{timers.push({fn,ms});return timers.length;},
    clearTimeout(){},setInterval:()=>1,Date
  };
  vm.runInNewContext(slice,ctx);
  const ctl=ctx.__r0.__L1_friendCtl;
  ctl.ensureHook();
  conn.handlers.friend[0]({kind:0,max:50,list:[{id:269084518,name:'校花',online:true,afk:false,level:54,map:'',mapId:0}]});
  assert.equal(ctl.lookupByName('校花').mapId,0);
  const res=ctl.reAddFriend('校花');
  assert.ok(res&&res.ok);
  assert.equal(res.id,269084518);
  assert.equal(res.delay,900);
  assert.deepEqual(sent[0],[2,269084518]);
  const busy=ctl.reAddFriend('校花');
  assert.equal(busy.ok,false);
  assert.equal(busy.reason,'busy');
  const timer=timers.find(t=>t.ms===900);
  assert.ok(timer,'re-add should schedule the delayed add packet');
  timer.fn();
  assert.deepEqual(sent[1],[1,'校花']);
  conn.handlers.friend[0]({kind:1,ok:true,msg:'已加入好友'});
  conn.handlers.friend[0]({kind:0,max:50,list:[{id:269084518,name:'校花',online:true,afk:false,level:54,map:'3樓 冥法軍訓練場',mapId:473}]});
  const hit=ctl.lookupByName('校花');
  assert.ok(hit);
  assert.equal(hit.mapId,473);
  assert.equal(hit.mapName,'3樓 冥法軍訓練場');
  assert.equal(hit.inList,true);
  assert.ok(ss['__ed_frloc_v1_777']);
  assert.ok(source.includes('l1-frloc-readd')&&source.includes('重新加好友'));
});

test('manual re-add waits for delete kind2 reply before readding and does not duplicate',()=>{
  const start=source.indexOf('const __frHookedConns');
  const end=source.indexOf('}catch(_){};try{const __findTpScrolls',start);
  assert.ok(start>0&&end>start);
  const slice=source.slice(start,end);
  const ss={},ls={};
  const mkStore=obj=>({getItem:k=>Object.prototype.hasOwnProperty.call(obj,k)?obj[k]:null,setItem:(k,v)=>{obj[k]=String(v);},removeItem:k=>{delete obj[k];}});
  const sent=[],live=new Map();let tid=1;
  const In={inWorld:true,me:{name:'Me'},myId:777,curChar:{name:'Me'},mapId:1,objs:new Map(),players:new Map()};
  const conn={handlers:{},friend(...a){sent.push(a);return true;},who(){return true;},partyRecruit(){return true;}};
  const ctx={
    __r0:{L1_MOD:{squadRole:'off'}},
    __edH:(c,n)=>(c.handlers[n]||(c.handlers[n]=[])),
    __lv:{En:conn},
    In,
    sessionStorage:mkStore(ss),
    localStorage:mkStore(ls),
    s:v=>String(v??''),
    performance:{now:()=>1000},
    setTimeout:(fn,ms)=>{const id=tid++;live.set(id,{fn,ms});return id;},
    clearTimeout:id=>{live.delete(id);},
    setInterval:()=>1,Date
  };
  vm.runInNewContext(slice,ctx);
  const ctl=ctx.__r0.__L1_friendCtl;
  ctl.ensureHook();
  conn.handlers.friend[0]({kind:0,max:50,list:[{id:269084518,name:'校花',online:true,afk:false,level:54,map:'',mapId:0}]});
  const addRes=ctl.reAddFriend('校花');
  assert.ok(addRes&&addRes.ok);
  assert.equal(addRes.id,269084518);
  assert.equal(sent[0][0],2);
  assert.equal(sent[0][1],269084518);
  assert.equal(ctl.reAddBusy(),true);
  // Server confirms deletion first; re-add must be sent immediately without waiting for the fallback timer.
  conn.handlers.friend[0]({kind:2,id:269084518});
  assert.equal(sent.length,2);
  assert.deepEqual(sent[1],[1,'校花']);
  // Running any remaining live timers must not send friend(1) a second time.
  for(const t of Array.from(live.values()))try{t.fn();}catch(_){}
  assert.equal(sent.filter(a=>a[0]===1).length,1);
  conn.handlers.friend[0]({kind:1,ok:true,msg:'已重新加入'});
  assert.equal(ctl.addFriendStatus('校花').status,'ok');
  conn.handlers.friend[0]({kind:0,max:50,list:[{id:269084518,name:'校花',online:true,afk:false,level:54,map:'3樓 冥法軍訓練場',mapId:473}]});
  const hit=ctl.lookupByName('校花');
  assert.ok(hit);
  assert.equal(hit.mapId,473);
  assert.equal(hit.mapName,'3樓 冥法軍訓練場');
  assert.ok(ss['__ed_frloc_v1_777']);
});

test('re-add busy state disables button and shows progress tag and status',()=>{
  const start=source.indexOf("let __frIdLookupLast=''");
  const end=source.indexOf("$('#l1-squad-skill-refresh').onclick=",start);
  assert.ok(start>0&&end>start);
  class El{
    constructor(tag){this.tagName=tag||'div';this.children=[];this.dataset={};this.className='';this._text='';this.hidden=false;this.disabled=false;this.value='';this.checked=false;this.listeners={};this.onclick=null;}
    set textContent(v){this._text=String(v??'');if(!this._text)this.children=[];}
    get textContent(){return this._text;}
    appendChild(c){this.children.push(c);return c;}
    append(...cs){for(const c of cs)this.children.push(c);}
    addEventListener(t,fn){(this.listeners[t]=this.listeners[t]||[]).push(fn);}
  }
  const nodes=new Map();
  const $=sel=>{const k=String(sel).replace(/^#/,'');if(!nodes.has(k))nodes.set(k,new El('div'));return nodes.get(k);};
  const hit={id:269084518,name:'校花',online:true,afk:false,level:54,cls:-1,unadded:false,mapId:0,mapName:'',mapFromCache:false,mapIdLeak:false,mapSource:'',mapSeenAt:0,inList:true};
  const ctx={
    $,__setTxt:(el,t)=>el.textContent=t,
    __r0:{__L1_friendCtl:{ensureHook(){},lookupById:()=>null,lookupByName:name=>name==='校花'?Object.assign({},hit):null,addFriendStatus:()=>null,reAddBusy:()=>true,requestAddFriend:()=>({ok:true}),refresh:()=>({wait:2000})}},
    document:{createElement:t=>new El(t)},
    __lv:{mapNameFn:()=>''},
    In:{inWorld:true,mapId:900,myId:1,objs:new Map()},
    s:v=>String(v??''),
    setTimeout:()=>1,setInterval:()=>1,
    uiSectionActive:()=>true,Date
  };
  vm.runInNewContext(source.slice(start,end),ctx);
  $('#l1-frloc-id-input').value='校花';
  assert.equal(ctx.__frIdLookupRun(true),false);
  const box=$('#l1-frloc-id-result');
  assert.equal(box.hidden,false);
  const row=box.children[0];
  assert.ok(row);
  const all=nodes_arr(row);
  function nodes_arr(n,out=[]){out.push(n);for(const c of(n.children||[]))nodes_arr(c,out);return out;}
  const btn=all.find(n=>String(n.className).includes('l1-frloc-readd'));
  assert.ok(btn,'re-add button should render');
  assert.equal(btn.disabled,true);
  assert.ok(/重新加好友流程進行中/.test(btn.textContent));
  const tagTexts=box.children.map(c=>c.textContent);
  assert.ok(all.some(n=>n.className==='l1-frloc-tags'&&n.children.some(c=>c.textContent==='重新加好友中')));
  assert.ok(/重新加好友流程進行中/.test($('#l1-frloc-id-status').textContent));
});

test('server message text containing target and known map name is captured after map index loads',async()=>{
  const start=source.indexOf('const __frHookedConns');
  const end=source.indexOf('}catch(_){};try{const __findTpScrolls',start);
  assert.ok(start>0&&end>start);
  const slice=source.slice(start,end);
  const conn={handlers:{},friend(){return true;},who(){return true;},partyRecruit(){return true;}};
  const ss={},ls={};
  const mkStore=obj=>({getItem:k=>Object.prototype.hasOwnProperty.call(obj,k)?obj[k]:null,setItem:(k,v)=>{obj[k]=String(v);},removeItem:k=>{delete obj[k];}});
  const ctx={
    __r0:{L1_MOD:{squadRole:'off'}},
    __edH:(c,n)=>(c.handlers[n]||(c.handlers[n]=[])),
    __lv:{En:conn},
    In:{inWorld:true,me:{name:'Me'},myId:777,curChar:{name:'Me'},mapId:1,objs:new Map(),players:new Map()},
    sessionStorage:mkStore(ss),localStorage:mkStore(ls),
    fetch:()=>Promise.resolve({ok:true,json:()=>Promise.resolve({'473':'3樓 冥法軍訓練場','330':'龍之谷'})}),
    s:v=>String(v??''),
    performance:{now:()=>1000},
    setTimeout:()=>1,clearTimeout(){},Date
  };
  vm.runInNewContext(slice,ctx);
  const ctl=ctx.__r0.__L1_friendCtl;
  ctl.ensureHook();
  assert.equal(ctl.lookupByName('校花'),null);
  assert.equal(typeof conn.handlers['*'][0],'function');
  conn.handlers['*'][0]('servermsg',{id:999,args:['查詢結果：校花 位於 3樓 冥法軍訓練場']});
  await new Promise(resolve=>setImmediate(resolve));
  await new Promise(resolve=>setImmediate(resolve));
  const hit=ctl.lookupByName('校花');
  assert.ok(hit);
  assert.equal(hit.mapId,473);
  assert.equal(hit.mapName,'3樓 冥法軍訓練場');
  assert.equal(hit.mapSource,'servermsg:map');

  const uiStart=source.indexOf("let __frIdLookupLast=''");
  const uiEnd=source.indexOf("$('#l1-squad-skill-refresh').onclick=",uiStart);
  assert.ok(uiStart>0&&uiEnd>uiStart);
  const uiCtx={};
  vm.runInNewContext(source.slice(uiStart,uiEnd),uiCtx);
  assert.equal(uiCtx.__frIdSourceText('servermsg:map',false,false),'系統訊息');
});

test('broadened wildcard captures extra events and text map mentions',async()=>{
  const start=source.indexOf('const __frHookedConns');
  const end=source.indexOf('}catch(_){};try{const __findTpScrolls',start);
  assert.ok(start>0&&end>start);
  const ctx={
    __r0:{L1_MOD:{squadRole:'off'}},
    __edH:(conn,name)=>conn.handlers[name],
    __lv:{En:{friend(){return true;},who(){return true;},partyRecruit(){return true;},handlers:{}}},
    In:{inWorld:true,me:{name:'Me'},myId:777,curChar:{name:'Me'},mapId:1,objs:new Map(),players:new Map()},
    fetch:()=>Promise.resolve({ok:true,json:()=>Promise.resolve({'473':'3樓 冥法軍訓練場'})}),
    s:v=>String(v??''),
    performance:{now:()=>1000},
    setTimeout:()=>1,clearTimeout(){},Date
  };
  vm.runInNewContext(source.slice(start,end),ctx);
  const conn=ctx.__lv.En,ctl=ctx.__r0.__L1_friendCtl;
  ctl.ensureHook();
  const wild=conn.handlers['*'][0];
  wild('race',{id:123,name:'Racer',mapId:520});
  const race=ctl.lookupById('123');
  assert.ok(race);
  assert.equal(race.mapId,520);
  assert.equal(race.mapSource,'event:race');

  ctl.lookupByName('校花');
  wild('noticeText',{text:'公告：校花 出現在 3樓 冥法軍訓練場'});
  await new Promise(resolve=>setImmediate(resolve));
  await new Promise(resolve=>setImmediate(resolve));
  const hit=ctl.lookupByName('校花');
  assert.ok(hit);
  assert.equal(hit.mapName,'3樓 冥法軍訓練場');
  assert.equal(hit.mapSource,'event:map');
  assert.ok(source.includes("if(s==='event:map')return'訊息地圖';"));
});

test('legacy session location cache from another character is recovered and expired entries skipped',()=>{
  const start=source.indexOf('const __frHookedConns');
  const end=source.indexOf('}catch(_){};try{const __findTpScrolls',start);
  assert.ok(start>0&&end>start);
  const now=Date.now();
  const stored={
    '__ed_frloc_v1_666':JSON.stringify({v:1,at:now,list:[
      {id:269084518,name:'校花',mapId:473,mapName:'3樓 冥法軍訓練場',seenAt:now-1000,source:'kind0-list'},
      {id:999999,name:'OldPlayer',mapId:1,mapName:'舊地圖',seenAt:now-2592000001,source:'kind0-list'}
    ]})
  };
  const sessionStorage={
    getItem:k=>Object.prototype.hasOwnProperty.call(stored,k)?stored[k]:null,
    setItem:(k,v)=>{stored[k]=String(v);},
    removeItem:k=>{delete stored[k];},
    key:i=>Object.keys(stored)[i]??null,
    get length(){return Object.keys(stored).length;}
  };
  const ctx={
    __r0:{L1_MOD:{squadRole:'off'}},
    __edH:(conn,name)=>conn.handlers[name],
    __lv:{En:{friend(){return true;},who(){return true;},partyRecruit(){return true;},handlers:{}}},
    In:{inWorld:true,me:{name:'Me'},myId:777,curChar:{name:'Me'},mapId:1,objs:new Map(),players:new Map()},
    sessionStorage,
    s:v=>String(v??''),
    performance:{now:()=>1000},
    setTimeout:()=>1,clearTimeout(){},Date
  };
  vm.runInNewContext(source.slice(start,end),ctx);
  const ctl=ctx.__r0.__L1_friendCtl;
  ctl.ensureHook();
  const hit=ctl.lookupByName('校花');
  assert.ok(hit,'legacy cache from another character key should be recovered');
  assert.equal(hit.mapId,473);
  assert.equal(hit.mapName,'3樓 冥法軍訓練場');
  assert.equal(hit.mapSource,'kind0-list');
  assert.equal(hit.mapSeenAt,now-1000);
  assert.equal(ctl.lookupById('999999'),null,'expired legacy entries must be skipped');
});

test('friend-list names trigger passive text map capture and chat text source label',async()=>{
  const start=source.indexOf('const __frHookedConns');
  const end=source.indexOf('}catch(_){};try{const __findTpScrolls',start);
  assert.ok(start>0&&end>start);
  const In={inWorld:true,me:{name:'Me'},myId:777,curChar:{name:'Me'},mapId:1,objs:new Map(),players:new Map()};
  const conn={handlers:{},friend(){return true;},who(){return true;},partyRecruit(){return true;}};
  const ctx={
    __r0:{L1_MOD:{squadRole:'off'}},
    __edH:(c,n)=>(c.handlers[n]||(c.handlers[n]=[])),
    __lv:{En:conn},
    In,
    fetch:()=>Promise.resolve({ok:true,json:()=>Promise.resolve({'473':'3樓 冥法軍訓練場'})}),
    s:v=>String(v??''),
    performance:{now:()=>1000},
    setTimeout:()=>1,clearTimeout(){},Date
  };
  vm.runInNewContext(source.slice(start,end),ctx);
  const ctl=ctx.__r0.__L1_friendCtl;
  ctl.ensureHook();
  conn.handlers.friend[0]({kind:0,max:50,list:[{id:269084518,name:'校花',online:true,level:54,map:'',mapId:0}]});
  assert.equal(ctl.lookupByName('校花').mapId,0);
  conn.handlers['*'][0]('noticeText',{text:'公告：校花 出現在 3樓 冥法軍訓練場'});
  await new Promise(resolve=>setImmediate(resolve));
  await new Promise(resolve=>setImmediate(resolve));
  const captured=ctl.lookupByName('校花');
  assert.ok(captured);
  assert.equal(captured.mapId,473);
  assert.equal(captured.mapName,'3樓 冥法軍訓練場');
  assert.equal(captured.mapSource,'event:map');
  conn.handlers['*'][0]('chat',{type:0,id:0,text:'校花 在 3樓 冥法軍訓練場'});
  const chatHit=ctl.lookupByName('校花');
  assert.equal(chatHit.mapSource,'chat:map');
  const uiStart=source.indexOf("let __frIdLookupLast=''");
  const uiEnd=source.indexOf("$('#l1-squad-skill-refresh').onclick=",uiStart);
  const uiCtx={};
  vm.runInNewContext(source.slice(uiStart,uiEnd),uiCtx);
  assert.equal(uiCtx.__frIdSourceText('chat:map',false,false),'聊天訊息');
});

test('game state deep scan resolves nested target location immediately',()=>{
  const start=source.indexOf('const __frHookedConns');
  const end=source.indexOf('}catch(_){};try{const __findTpScrolls',start);
  assert.ok(start>0&&end>start);
  const ctx={
    __r0:{L1_MOD:{squadRole:'off'}},
    __edH:(conn,name)=>conn.handlers[name],
    __lv:{En:{friend(){return true;},who(){return true;},partyRecruit(){return true;},handlers:{}}},
    In:{inWorld:true,me:{name:'Me'},myId:777,curChar:{name:'Me'},mapId:1,objs:new Map(),players:new Map(),
      customRoster:{room:{target:{id:269084518,name:'StateTarget',level:54,mapId:473,mapName:'3樓 冥法軍訓練場'}}}},
    s:v=>String(v??''),
    performance:{now:()=>1000},
    setTimeout:()=>1,clearTimeout(){},Date
  };
  vm.runInNewContext(source.slice(start,end),ctx);
  const ctl=ctx.__r0.__L1_friendCtl;
  ctl.ensureHook();
  const hit=ctl.lookupByName('StateTarget');
  assert.ok(hit);
  assert.equal(hit.id,269084518);
  assert.equal(hit.mapId,473);
  assert.equal(hit.mapName,'3樓 冥法軍訓練場');
  assert.equal(hit.mapSource,'state:game');
  assert.equal(hit.mapFromCache,true);
  assert.equal(hit.inList,false);
  const byId=ctl.lookupById('269084518');
  assert.ok(byId);
  assert.equal(byId.mapId,473);
  assert.equal(byId.mapSource,'state:game');
  assert.ok(source.includes("if(s==='state:game')return'遊戲狀態';"));
});

test('deep state scan handles cross-realm Map and text scan checks later target occurrences',async()=>{
  const start=source.indexOf('const __frHookedConns');
  const end=source.indexOf('}catch(_){};try{const __findTpScrolls',start);
  assert.ok(start>0&&end>start);
  const ctx={
    __r0:{L1_MOD:{squadRole:'off'}},
    __edH:(conn,name)=>conn.handlers[name],
    __lv:{En:{friend(){return true;},who(){return true;},partyRecruit(){return true;},handlers:{}}},
    In:{inWorld:true,me:{name:'Me'},myId:777,curChar:{name:'Me'},mapId:1,objs:new Map(),players:new Map(),
      customMap:new Map([['x',{id:666777,name:'MappedState',level:60,mapId:555,mapName:'龍之谷'}]])},
    fetch:()=>Promise.resolve({ok:true,json:()=>Promise.resolve({'473':'3樓 冥法軍訓練場','330':'龍之谷'})}),
    s:v=>String(v??''),
    performance:{now:()=>1000},
    setTimeout:()=>1,clearTimeout(){},Date
  };
  vm.runInNewContext(source.slice(start,end),ctx);
  const conn=ctx.__lv.En,ctl=ctx.__r0.__L1_friendCtl;
  ctl.ensureHook();
  const mapped=ctl.lookupByName('MappedState');
  assert.ok(mapped);
  assert.equal(mapped.id,666777);
  assert.equal(mapped.mapId,555);
  assert.equal(mapped.mapName,'龍之谷');
  assert.equal(mapped.mapSource,'state:game');

  conn.handlers.friend[0]({kind:0,max:50,list:[{id:269084518,name:'校花',online:true,level:54,map:'',mapId:0}]});
  ctl.lookupByName('校花');
  const text='校花 '+'x'.repeat(160)+' 校花 出現在 3樓 冥法軍訓練場';
  conn.handlers['*'][0]('noticeText',{text});
  await new Promise(r=>setImmediate(r));
  await new Promise(r=>setImmediate(r));
  await new Promise(r=>setImmediate(r));
  const hit=ctl.lookupByName('校花');
  assert.ok(hit);
  assert.equal(hit.mapId,473);
  assert.equal(hit.mapName,'3樓 冥法軍訓練場');
  assert.equal(hit.mapSource,'event:map');
  assert.ok(source.includes("if(s==='state:game')return'遊戲狀態';"));
});

test('accuracy guards block noisy packets, false text matches, mismatched mapId/mapName, stale HUD and remote chat',async()=>{
  const start=source.indexOf('const __frHookedConns');
  const end=source.indexOf('}catch(_){};try{const __findTpScrolls',start);
  assert.ok(start>0&&end>start);
  const ss={},ls={};
  const mkStore=obj=>({
    getItem:k=>Object.prototype.hasOwnProperty.call(obj,k)?obj[k]:null,
    setItem:(k,v)=>{obj[k]=String(v);},
    removeItem:k=>{delete obj[k];},
    key:i=>Object.keys(obj)[i]??null,
    get length(){return Object.keys(obj).length;}
  });
  let hudHidden=false;
  let hudMapText='3樓 冥法軍訓練場';
  const hudRow={
    getAttribute:n=>n==='data-pid'?'777':null,
    querySelector(sel){
      if(sel==='.nm')return {textContent:'Mystery'};
      if(sel==='.mp span')return {textContent:hudMapText};
      return null;
    }
  };
  const In={
    inWorld:true,me:{name:'Me'},myId:1,curChar:{name:'Me'},mapId:4,
    objs:new Map(),
    players:new Map([[777,{id:777,name:'Mystery',level:68,map:330}]])
  };
  const ctx={
    __r0:{L1_MOD:{squadRole:'off'}},
    __edH:(conn,name)=>conn.handlers[name],
    __lv:{
      En:{friend(){return true;},who(){return true;},partyRecruit(){return true;},handlers:{}},
      mapNameFn:id=>id===330?'龍之谷':(id===473?'3樓 冥法軍訓練場':'')
    },
    In,
    document:{
      getElementById:id=>id==='lmui-wholist'?{hidden:hudHidden,style:{display:hudHidden?'none':'block'}}:null,
      querySelectorAll:sel=>/lmui-wholist/.test(sel)?[hudRow]:[]
    },
    sessionStorage:mkStore(ss),
    localStorage:mkStore(ls),
    fetch:()=>Promise.resolve({ok:true,json:()=>Promise.resolve({'330':'龍之谷','473':'3樓 冥法軍訓練場','7':'古魯丁'})}),
    s:v=>String(v??''),
    performance:{now:()=>1000},
    setTimeout:()=>1,clearTimeout(){},Date
  };
  vm.runInNewContext(source.slice(start,end),ctx);
  const conn=ctx.__lv.En,ctl=ctx.__r0.__L1_friendCtl;
  ctl.ensureHook();
  const wild=conn.handlers['*'][0];

  // 1. Stale HUD ('3樓 冥法軍訓練場') must NOT corrupt live In.players mapId 330 ('龍之谷').
  const liveMystery=ctl.lookupByName('Mystery');
  assert.ok(liveMystery);
  assert.equal(liveMystery.mapId,330);
  assert.equal(liveMystery.mapName,'');
  assert.equal(liveMystery.mapSource,'event:players');

  // 2. Noisy packets (market/mail/enhBroadcast/bookmark/ranking) and bogus fields (mid/place/loc/[num,str]/mapId>65535) must NOT poison cache.
  wild('market',{id:270702522,name:'楊貴妃',mid:473,place:'商店',loc:'拍賣場',mapId:999999});
  wild('mail',{id:270702522,name:'楊貴妃',map:473});
  wild('bookmark',{id:270702522,name:'楊貴妃',map:473});
  wild('enhBroadcast',{text:'恭喜 楊貴妃 強化 +9 古魯丁長劍 成功'});
  wild('playerInfo',{id:270702522,name:'楊貴妃',stats:[54,'妖精'],mid:473,place:'1',mapId:270702522});
  assert.equal(ctl.lookupByName('楊貴妃'),null);

  // 3. Remote chat with x/y when speaker is NOT in In.objs must NOT assign In.mapId.
  wild('chat',{type:3,id:270702522,x:32700,y:32800,text:'hello'});
  assert.equal(ctl.lookupById('270702522'),null);

  // 4. Text scan must NOT match enhancement/trade noise, name prefix collisions ('三小' vs '三小龍'), or overwrite fresh event:players.
  conn.handlers.friend[0]({kind:0,max:50,list:[
    {id:270702522,name:'楊貴妃',online:true,map:'',mapId:0},
    {id:270702599,name:'三小',online:true,map:'',mapId:0}
  ]});
  wild('serverMsg',{id:999,args:['恭喜 楊貴妃 強化 +9 古魯丁長劍 成功']});
  wild('serverMsg',{id:999,args:['三小龍 出現在 龍之谷']});
  wild('serverMsg',{id:999,args:['Mystery 出現在 古魯丁']});
  await new Promise(r=>setImmediate(r));
  await new Promise(r=>setImmediate(r));
  assert.equal(ctl.lookupByName('楊貴妃').mapId,0);
  assert.equal(ctl.lookupByName('楊貴妃').mapName,'');
  assert.equal(ctl.lookupByName('三小').mapId,0);
  assert.equal(ctl.lookupByName('三小').mapName,'');
  assert.equal(ctl.lookupByName('Mystery').mapId,330,'low-trust text scan must not overwrite live event:players');

  // 5. Moving to a different mapName (without mapId) must NOT glue the old mapId onto the new mapName.
  conn.handlers.friend[0]({kind:0,max:50,list:[
    {id:500,name:'Mover',online:true,mapId:473,map:'3樓 冥法軍訓練場'}
  ]});
  assert.equal(ctl.lookupByName('Mover').mapId,473);
  conn.handlers.friend[0]({kind:0,max:50,list:[
    {id:500,name:'Mover',online:true,mapId:0,map:'古魯丁'}
  ]});
  const moved=ctl.lookupByName('Mover');
  assert.equal(moved.mapName,'古魯丁');
  assert.equal(moved.mapId,0,'old mapId 473 must not be glued onto new mapName 古魯丁');
  assert.equal(moved.mapFromCache,false);

  // 6. clearCache wipes cached entries and keeps live In.players fresh.
  assert.equal(ctl.clearCache(),true);
  assert.equal(ctl.lookupByName('Mystery').mapId,330);
});
