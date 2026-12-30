'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { compileFunction } = require('node:vm');
const { once } = require('node:events');

// Compile the actual relay with a stub transport. No remote node, browser or
// credential file is required, including for the lost-response scenarios.
const source = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
test('web retry only selects eligible scoped members and separates PK and dropped followers', () => {
  const html = fs.readFileSync(path.join(__dirname,'..','monitor-web.html'),'utf8');
  const start = html.indexOf('function selectRetryTabs(');
  const end = html.indexOf('async function retryMoveAll(', start);
  assert.ok(start > 0 && end > start);
  const select = compileFunction(html.slice(start,end) + '\nreturn selectRetryTabs')();
  const chars = Array.from({length:8}, (_,i) => ({tabId:String(i),charKey:'role'+i,online:true,inWorld:true}));
  chars[2].pkEnabled=true;
  chars[5].reconnecting=true;
  const members = [
    {tabId:'0',retryable:true,status:'moving'},
    {tabId:'1',retryable:false,status:'moving'},
    {tabId:'2',retryable:true,status:'skipped',code:'pk-skipped'},
    {tabId:'3',retryable:true,status:'failed',code:'cancelled'},
    {tabId:'4',status:'failed',dropped:true},
    {tabId:'5',status:'failed',retryable:true,dropped:true},
    {tabId:'6',status:'failed',retryable:true,charKey:'moved'},
    {tabId:'7',status:'queued',retryable:true},
    {tabId:'missing',status:'failed',retryable:true}
  ];
  assert.deepEqual(select(members,chars,'retryable'),['0']);
  assert.deepEqual(select(members,chars,'pk-skipped'),['2']);
  assert.deepEqual(select(members,chars,'dropped'),['4']);
  assert.deepEqual(select(members,chars.slice(1),'retryable'),[]);
  assert.deepEqual(select(members,[],'retryable'),[]);
});
function section(from, to) {
  const start = source.indexOf(from);
  const end = source.indexOf(to, start);
  assert.ok(start >= 0 && end > start, from);
  return source.slice(start, end);
}
const relayWith = compileFunction([
  section('function controlConnectFailed(', 'function makePaths('),
  section('const forwardMonitorControlToNode =', 'const dispatchMonitorControl ='),
  'return forwardMonitorControlToNode'
].join('\n'), ['fetch']);
const relay = fn => relayWith(fn)({cfg:{ token:'test', localPort:1234 }}, {action:'hot-update'}, ['test-tab']);

test('spot compatibility writes are scoped, ordered, and only attempted on explicit 404/405',async () => {
  const send = compileFunction(section('async function deliverSpotSettings(', 'function makePaths(') +
    '\nreturn deliverSpotSettings')();
  const route='/api/monitor/char-spots/import';
  const data={merge:true, spots:{a:{charKey:'a',dispatchNow:true},b:{charKey:'b',remove:true}}};
  const calls=[];
  const post=async (api,body)=>{
    calls.push({api,body});
    return api===route ? {ok:false,status:404} : {ok:true,status:200};
  };
  assert.deepEqual(await send(post,route,data),{ok:true,legacy:true,completed:2});
  assert.deepEqual(calls.slice(1).map(c=>c.body.charKey),['a','b']);
  for(const {api,body} of calls.slice(1)) {
    assert.equal(api,'/api/monitor/char-spots/set');
    for(const key of ['remove','clear','dispatchNow','enableGuard','resetState']) assert.equal(body[key],false);
  }
  for(const payload of [{...data,config:{}},{...data,plans:[]},{...data,merge:false},
    {merge:true,spots:{a:{charKey:'b'}}}]) {
    calls.length=0;
    assert.equal((await send(post,route,payload)).ok,false);
    assert.equal(calls.length,1);
  }
  for(const status of [400,401,403,408,500]) {
    let n=0;
    await send(async()=>{n++;return {ok:false,status}},route,data);
    assert.equal(n,1);
  }
  let tries=0;
  await assert.rejects(send(async()=>{tries++;throw new Error('lost')},route,data),/lost/);
  assert.equal(tries,1);
  const partial=await send(async api=>({ok:false,status:api===route?405:404}),route,data);
  assert.equal(partial.ok,false);
  assert.equal(partial.completed,0);
});

test('a batch retry cannot restart normal travel, a cancellation or a queued move', () => {
  const [eligible, retain] = compileFunction(section('function moveRetryAllowed(', 'function makePaths(') +
    '\nreturn [moveRetryAllowed,retainMoveBudget]')();
  assert.equal(eligible({status:'moving',retryable:false},'retryable'),false);
  assert.equal(eligible({status:'queued',retryable:true},'retryable'),false);
  assert.equal(eligible({status:'failed',code:'cancelled',retryable:true},'retryable'),false);
  assert.equal(eligible({status:'moving',retryable:true},'retryable'),true);
  assert.equal(eligible({status:'failed',code:'stuck',retryable:true},'pk-skipped'),false);
  assert.equal(eligible({status:'skipped',code:'pk-skipped'},'pk-skipped'),true);
  assert.equal(eligible({status:'failed',retryable:true},'invalid'),false);
  assert.equal(eligible({status:'moving',retryable:false},undefined),true);
  const old = {autoRetryCount:2,lastAutoRetryAt:50,autoKickCount:3,lastAutoKickAt:80,cmdId:'previous'};
  const next = retain(old,{cmdId:'manual'});
  assert.deepEqual(next,{...old,cmdId:'manual'});
  assert.deepEqual(retain(null,{cmdId:'new'}),{cmdId:'new'});
});

test('relay never repeats an uncertain POST even if the response cannot be read', async () => {
  for (const failure of [
    {name:'AbortError'}, {code:'ECONNRESET'}, {code:'EPIPE'}, {code:'ETIMEDOUT'},
    {cause:{code:'UND_ERR_SOCKET'}}, {message:'fetch failed'}, 'json'
  ]) {
    let received = 0;
    const result = await relay(async () => {
      received++;
      if (failure === 'json') return {ok:true, json:async () => {throw new SyntaxError('incomplete response')}};
      throw failure;
    });
    assert.equal(result.error, 'REMOTE_RESULT_UNKNOWN');
    assert.equal(received, 1);
  }
});

test('relay retries an explicit connect failure and preserves the single response', async () => {
  let attempts = 0;
  const result = await relay(async () => {
    if (++attempts === 1) throw {cause:{code:'ECONNREFUSED'}};
    return {ok:true, json:async () => ({ok:true, dispatchedCount:1})};
  });
  assert.equal(attempts, 2);
  assert.deepEqual(result, {ok:true, dispatchedCount:1});
});

test('PK exclusions are honored by the hub even with a legacy remote and counted once', async () => {
  const node = {cfg:{id:'x',shortLabel:'x',token:'test',localPort:1234}, characters:[
    {tabId:'remote:x:t1',charKey:'remote:x:c1',charName:'[☁x] 甲',pkEnabled:true},
    {tabId:'remote:x:t2',charKey:'remote:x:c2',charName:'[☁x] 乙',pkEnabled:false},
    {tabId:'remote:x:t3',charKey:'remote:x:c3',charName:'[☁x] 丙',pkEnabled:false}
  ]};
  const received = [];
  const forward = relayWith(async (url, request) => {
    const {targets} = JSON.parse(request.body);
    received.push(targets);
    return {ok:true, json:async () => ({ok:true, dispatchedCount:targets.length,totalMatched:targets.length})};
  });
  const action = {action:'squad-human-profile',skipPk:true};
  const first = await forward(node,action,['c1','t2']);
  assert.deepEqual(received,[['t2']]);
  assert.equal(first.skippedPk[0].tabId,'t1');
  assert.equal(first.skippedPk[0].charName,'甲');
  assert.equal(first.totalMatched,2);
  assert.equal(first.skippedPkCount,1);
  assert.equal((await forward(node,action,['t1'])).dispatchedCount,0);
  assert.equal(received.length,1);
  assert.equal((await forward(node,action,'all')).totalMatched,3);
  assert.deepEqual(received[1],['t2','t3']);
  assert.equal((await forward(node,{...action,skipPk:false},['t1'])).dispatchedCount,1);
});

test('isolated service rejects empty scopes and maintains explicit PK and follow boundaries', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'edison-scope-'));
  const previous = process.env.EDISON_SYNC_DATA_DIR;
  process.env.EDISON_SYNC_DATA_DIR = dir;
  let instance;
  t.after(async () => {
    if (instance?.server.listening) await new Promise(resolve => instance.shutdown(resolve));
    if (previous == null) delete process.env.EDISON_SYNC_DATA_DIR;
    else process.env.EDISON_SYNC_DATA_DIR = previous;
    fs.rmSync(dir, {recursive:true,force:true});
  });
  const {startServer} = require('../server');
  t.mock.timers.enable({apis:['Date','setInterval'],now:Date.now()});
  instance = startServer({dataDir:dir,port:0,quiet:true,disableExternalIpProbe:true});
  await once(instance.server, 'listening');
  const api = async (route, body) => {
    const res = await fetch('http://127.0.0.1:' + instance.server.address().port + '/api/monitor/' + route, {
      method:body === undefined ? 'GET' : 'POST',
      headers:{'Content-Type':'application/json','X-Edison-Token':instance.keys.token},
      body:typeof body === 'string' ? body : JSON.stringify(body)
    });
    return res.json();
  };
  const report = n => api('report', {server:'s2',charId:n,tabId:'tab'+n,charName:'測試'+n,pkEnabled:n===1,
    controlCapable:true,inWorld:true,mapId:8,x:40+n,y:40,hp:100,maxHp:100});
  for (const n of [1,2,3]) assert.equal((await report(n)).ok, true);
  const before = (await api('snapshot')).humanProfile;
  const newProfile = before.profile === 'off' ? 'natural' : 'off';
  const scopeCases = [
    ['control',{action:'game-auto'}],
    ['human-profile',{profile:newProfile,syncClients:true}],
    ['auto-party',{action:'run-now'}],
    ['sustained-mode',{action:'reset'}],
    ['hit-return',{action:'anchor'}],
    ['move-all/retry',{}],
    ['follow-char/retry',{}],
    ['follow-char/stop',{}],
    ['ai/playbooks',{action:'run',id:'test'}]
  ];
  for (const [route, body] of scopeCases) {
    for (const targets of [[],['  ','',null]]) {
      const r = await api(route,{...body,targets});
      assert.equal(r.error, 'NO_TARGETS', route+' '+JSON.stringify(targets));
      assert.equal(r.ok, false);
    }
  }
  assert.equal((await api('snapshot')).humanProfile.profile, before.profile);
  assert.equal((await api('sustained-mode',{action:'start',mode:'move-all',mapId:2,targets:['gone']})).error,'NO_TARGETS');
  for (const n of [1,2,3]) assert.equal((await report(n)).commands.length,0);
  const pace = opts => api('control',{action:'squad-human-profile', targets:'all', humanStagger:false, ...opts});
  const protectedRun = await pace({skipPk:true});
  assert.equal(protectedRun.skippedPkCount,1);
  assert.equal(protectedRun.dispatchedCount,2);
  assert.equal((await pace({skipPk:true,targets:['tab1']})).dispatchedCount,0);
  assert.equal((await pace({skipPk:false,targets:['tab1']})).dispatchedCount,1);
  assert.equal((await pace({targets:['tab1']})).dispatchedCount,1);
  assert.equal((await api('control',{action:'reload',targets:'all'})).skippedPkCount,1);
  const start = await api('follow-char',{targetTabId:'tab1',targets:['tab2','tab3']});
  assert.equal(start.dispatchedCount,2);
  for (const route of ['follow-char/stop','follow-char/retry','move-all/retry']) {
    assert.equal((await api(route,'{"targets":[')).error,'INVALID_JSON');
    assert.equal((await api(route,[])).error,'INVALID_BODY');
  }
  assert.equal((await api('follow-char/stop',{targets:[]})).ok,false);
  assert.equal((await api('follow-char/stop',{targets:['gone']})).ok,false);
  const firstStop = await api('follow-char/stop',{targets:['tab2']});
  assert.equal(firstStop.stoppedCount,1);
  assert.equal(firstStop.followChar.active,true);
  const lastStop = await api('follow-char/stop',{});
  assert.equal(lastStop.stoppedCount,1);
  assert.equal(lastStop.followChar.active,false);
  assert.equal((await api('follow-char/stop',{targets:'all'})).ok,true);
  const mission = await api('move-all',{kind:'coords',targets:['tab2','tab3'],autoMode:'none',mapId:8,x:150,y:145,staggerMs:0});
  assert.equal(mission.ok,true,mission.error);
  assert.ok(mission.moveAll?.missionId);
  const stale = await api('move-all/retry',{missionId:'different-trip',targets:['tab2']});
  assert.equal(stale.error,'MISSION_CHANGED');
  const unneeded = await api('move-all/retry',{missionId:mission.moveAll.missionId,targets:['tab2'],retryMode:'retryable'});
  assert.equal(unneeded.error,'NO_RETRY_TARGETS');
  const noPk = await api('move-all/retry',{missionId:mission.moveAll.missionId,targets:['tab2'],retryMode:'pk-skipped',includePk:true});
  assert.equal(noPk.error,'NO_RETRY_TARGETS');
});

test('move-all ack arrival gate waits for confirmed AUTO so post-arrival watchdog stays armed', async t => {
  const shouldMark = compileFunction(section('function shouldMarkMoveAllArrivedFromAck(', 'async function deliverSpotSettings(') +
    '\nreturn shouldMarkMoveAllArrivedFromAck')();
  assert.equal(shouldMark('none', '✓ 已抵達群體目標：地下監獄 (32830,32852)'), true);
  assert.equal(shouldMark('game', '✓ 已抵達 地下監獄 (32830,32852)，啟動遊戲 AUTO（原地0格） 中…'), false);
  assert.equal(shouldMark('game', '⏳ 已抵達 地下監獄 (32830,32852)，遊戲 AUTO 驗證重試中（等待就緒）'), false);
  assert.equal(shouldMark('game', '✓ 已抵達 地下監獄 (32830,32852) 並確認遊戲 AUTO 運行中'), true);
  assert.equal(shouldMark('edison', '⏳ 已抵達 地下監獄 (32830,32852)，啟動修改器 AUTO 驗證中…'), false);
  assert.equal(shouldMark('edison', '✓ 已抵達 地下監獄 (32830,32852) 並啟動修改器 AUTO（原地）'), true);

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'edison-inplace-'));
  const previous = process.env.EDISON_SYNC_DATA_DIR;
  process.env.EDISON_SYNC_DATA_DIR = dir;
  let instance;
  t.after(async () => {
    if (instance?.server.listening) await new Promise(resolve => instance.shutdown(resolve));
    if (previous == null) delete process.env.EDISON_SYNC_DATA_DIR;
    else process.env.EDISON_SYNC_DATA_DIR = previous;
    fs.rmSync(dir, {recursive:true,force:true});
  });
  const {startServer} = require('../server');
  instance = startServer({dataDir:dir,port:0,quiet:true,disableExternalIpProbe:true});
  await once(instance.server, 'listening');
  const api = async (route, body) => {
    const res = await fetch('http://127.0.0.1:' + instance.server.address().port + '/api/monitor/' + route, {
      method:body === undefined ? 'GET' : 'POST',
      headers:{'Content-Type':'application/json','X-Edison-Token':instance.keys.token},
      body:body === undefined ? undefined : JSON.stringify(body)
    });
    return res.json();
  };
  await api('report', {server:'s2',charId:10,tabId:'tab10',charName:'原地測',controlCapable:true,inWorld:true,mapId:496,x:32800,y:32800,hp:100,maxHp:100,gameAutoOn:false});
  const mission = await api('move-all',{kind:'coords',targets:['tab10'],autoMode:'game',inPlaceAuto:true,mapId:496,x:32830,y:32852,staggerMs:0});
  assert.equal(mission.ok,true);
  assert.equal(mission.moveAll.inPlaceAuto,true);
  const drained = await api('report', {server:'s2',charId:10,tabId:'tab10',charName:'原地測',controlCapable:true,inWorld:true,mapId:496,x:32830,y:32852,hp:100,maxHp:100,gameAutoOn:false});
  const ghCmd = (drained.commands || []).find(c => c.action === 'group-hunt');
  assert.ok(ghCmd, 'expected group-hunt command');
  assert.equal(ghCmd.payload.inPlaceAuto, true);
  // Simulate client sending interim arrival ack while gameAutoOn is still false.
  await api('ack', {cmdId:ghCmd.id,tabId:'tab10',action:'group-hunt',ok:true,detail:'✓ 已抵達 地下監獄 (32830,32852)，啟動遊戲 AUTO（原地0格） 中…'});
  const snapWait = await api('snapshot');
  const mWait = snapWait.moveAll.members.find(m => m.tabId === 'tab10');
  assert.equal(mWait.category, '⏳ 已就位待開AUTO', 'interim ack must NOT prematurely mark arrived while gameAutoOn is false');
  // Once gameAutoOn becomes true, member transitions to arrived.
  await api('report', {server:'s2',charId:10,tabId:'tab10',charName:'原地測',controlCapable:true,inWorld:true,mapId:496,x:32830,y:32852,hp:100,maxHp:100,gameAutoOn:true});
  const snapDone = await api('snapshot');
  const mDone = snapDone.moveAll.members.find(m => m.tabId === 'tab10');
  assert.equal(mDone.status, 'arrived');
});

test('move-all stall classifier never flags active walking, stagger start, map loading, reviving or warp/settle as stalled', () => {
  const classify = compileFunction(section('function classifyMoveAllMovingState(', 'function shouldMarkMoveAllArrivedFromAck(') +
    '\nreturn classifyMoveAllMovingState')();
  const now = 100000;

  // 1) Stagger delay / fresh ack must not count pre-start wait as stalled
  const freshAck = classify(
    { tabId:'remote:xty:t1', groupHuntStage:'las-walk', groupHuntStatus:'🏰 群體掛機（穿人）：地下監獄', walking:false },
    { lastMovedAt: now - 18000, ackAt: now - 3000 },
    { dueAt: now - 5000, now, curLoc:'拉斯塔巴德正門(圖450) 32744,32818', defaultCat:'🏰 拉斯塔巴德跨圖' }
  );
  assert.equal(freshAck.stalled, false);
  assert.equal(freshAck.category, '🏰 拉斯塔巴德跨圖');

  // 2) Waiting for map region load / portal confirmation reports loading badge, never stalled
  const loading = classify(
    { tabId:'remote:xty:t1', groupHuntStage:'las-walk', groupHuntStatus:'群體前往：[1/4] 拉斯塔巴德正門→1F 集會場 等待載圖', walking:false },
    { lastMovedAt: now - 20000, ackAt: now - 20000 },
    { dueAt: now - 20000, now, curLoc:'圖450', defaultCat:'🏰 拉斯塔巴德跨圖' }
  );
  assert.equal(loading.stalled, false);
  assert.equal(loading.category, '🗺 載圖同步中');
  assert.equal(loading.resetMovedAt, true);

  // 3) Actively walking character is never flagged as stalled even under snapshot lag
  const walking = classify(
    { tabId:'remote:sg:t2', groupHuntStage:'las-walk', groupHuntStatus:'群體前往：[1/2] 地下通道→地下競技場 接近中', walking:true },
    { lastMovedAt: now - 35000, ackAt: now - 35000 },
    { dueAt: now - 35000, now, curLoc:'圖491', defaultCat:'🏰 拉斯塔巴德跨圖' }
  );
  assert.equal(walking.stalled, false);
  assert.equal(walking.resetMovedAt, true);

  // 4) Reviving / waiting for HP recovery or normal warp/settle is never flagged as stalled
  const rev = classify(
    { tabId:'t3', groupHuntStage:'reviving', groupHuntStatus:'🩹 已復活（HP 55%），待血量回復至 75%', walking:false },
    { lastMovedAt: now - 26000, ackAt: now - 26000 },
    { dueAt: now - 26000, now, curLoc:'圖4', defaultCat:'💫 自動復活中' }
  );
  assert.equal(rev.stalled, false);

  const settle = classify(
    { tabId:'t3', groupHuntStage:'settle', groupHuntStatus:'📍 就位確認中', walking:false },
    { lastMovedAt: now - 26000, ackAt: now - 26000 },
    { dueAt: now - 26000, now, curLoc:'圖496', defaultCat:'📍 就位確認' }
  );
  assert.equal(settle.stalled, false);

  // 5) Genuine stationary stall past threshold (28s remote / 25s local) IS flagged as stalled + retryable
  const stuck = classify(
    { tabId:'remote:xty:t1', groupHuntStage:'las-walk', groupHuntStatus:'群體前往：等待通路', walking:false },
    { lastMovedAt: now - 30000, ackAt: now - 30000 },
    { dueAt: now - 30000, now, curLoc:'圖450 32744,32818', defaultCat:'🏰 拉斯塔巴德跨圖' }
  );
  assert.equal(stuck.stalled, true);
  assert.match(stuck.category, /⚠ 移動停滯 30s/);
});

test('master-control humanization profiles scale delays upward, separate per-action curves, enforce same-IP gap and per-tab cooldown', async t => {
  // 1) Verify profile definitions and per-action curves in server.js
  assert.match(source, /fast:\s*\{[^}]*lo:\s*220,\s*hi:\s*560,[^}]*sameIpGapMs:\s*360/);
  assert.match(source, /natural:\s*\{[^}]*lo:\s*450,\s*hi:\s*1200,[^}]*sameIpGapMs:\s*850/);
  assert.match(source, /relaxed:\s*\{[^}]*lo:\s*680,\s*hi:\s*1750,[^}]*sameIpGapMs:\s*1250/);
  assert.match(source, /stealth:\s*\{[^}]*lo:\s*950,\s*hi:\s*2400,[^}]*sameIpGapMs:\s*1800/);
  assert.match(source, /const MENU_CONFIG_STAGGER_ACTS = new Set\(/);

  const userJs = fs.readFileSync(path.join(__dirname, '..', '..', 'Edison修改器-latest.user.js'), 'utf8');
  assert.match(userJs, /Math\.min\(95000,Math\.round\(Number\(cmd\.delayMs\)\|\|0\)\)/);

  // 2) Live isolated server dispatch check: same-IP gap + rapid per-tab cooldown padding + action spread
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'edison-human-'));
  const previous = process.env.EDISON_SYNC_DATA_DIR;
  process.env.EDISON_SYNC_DATA_DIR = dir;
  let instance;
  t.after(async () => {
    if (instance?.server.listening) await new Promise(resolve => instance.shutdown(resolve));
    if (previous == null) delete process.env.EDISON_SYNC_DATA_DIR;
    else process.env.EDISON_SYNC_DATA_DIR = previous;
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const { startServer } = require('../server');
  instance = startServer({ dataDir: dir, port: 0, quiet: true, disableExternalIpProbe: true });
  await once(instance.server, 'listening');
  const api = async (route, body) => {
    const res = await fetch('http://127.0.0.1:' + instance.server.address().port + '/api/monitor/' + route, {
      method: body === undefined ? 'GET' : 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Edison-Token': instance.keys.token },
      body: body === undefined ? undefined : JSON.stringify(body)
    });
    return res.json();
  };

  for (const n of [1, 2, 3, 4]) {
    await api('report', {
      server: 's2', charId: 50 + n, tabId: 'htab' + n, charName: '擬人' + n,
      controlCapable: true, inWorld: true, mapId: 4, x: 33000 + n, y: 33000, hp: 100, maxHp: 100,
      publicIp: '203.0.113.10'
    });
  }

  // Natural profile batch dispatch on 4 chars sharing same IP -> every consecutive pair must be separated by >= 850ms
  const r1 = await api('control', { action: 'bag-auto-sell', targets: ['htab1', 'htab2', 'htab3', 'htab4'], payload: {} });
  assert.equal(r1.ok, true);
  assert.equal(r1.dispatchedCount, 4);
  const delays = r1.dispatched.map(d => Number(d.delayMs) || 0).sort((a, b) => a - b);
  assert.ok(delays[0] >= 120, `first actor should have human reaction offset, got ${delays[0]}`);
  for (let i = 1; i < delays.length; i++) {
    assert.ok(delays[i] - delays[i - 1] >= 800, `same-IP gap too narrow: ${delays[i - 1]} -> ${delays[i]}`);
  }

  // Immediate follow-up command on htab1 must get padded after previous scheduled execution (per-tab cooldown)
  const firstDelayForTab1 = Number(r1.dispatched.find(d => d.tabId === 'htab1').delayMs) || 0;
  const r2 = await api('control', { action: 'game-auto', targets: ['htab1'], payload: { on: true } });
  assert.equal(r2.ok, true);
  const secondDelayForTab1 = Number(r2.dispatched[0].delayMs) || 0;
  assert.ok(secondDelayForTab1 >= firstDelayForTab1 + 350, `expected tab cooldown pad: first=${firstDelayForTab1}, second=${secondDelayForTab1}`);
});
