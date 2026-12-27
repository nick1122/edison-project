'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { compileFunction } = require('node:vm');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const html = readFileSync(join(__dirname, '..', 'monitor-web.html'), 'utf8').replace(/\r\n/g, '\n');
function section(first, last) {
  const start = html.indexOf(first), end = html.indexOf(last, start);
  assert.ok(start >= 0 && end > start, first);
  return html.slice(start, end);
}

// Execute the dashboard's actual transport and delta logic with a simulated
// clock, HTTP replies and socket events. No network or browser profile.
function dashboard() {
  let time = 100000, serial = 0;
  const timers = new Map(), handlers = new Map(), requests = [], sockets = [], badges = [], paints = [];
  function timer(fn, ms, recurring = false) {
    timers.set(++serial, { fn, at: time + ms, recurring, ms });
    return serial;
  }
  function advance(ms) {
    const until = time + ms;
    for (;;) {
      const next = [...timers].filter(([, t]) => t.at <= until).sort((a,b) => a[1].at - b[1].at)[0];
      if (!next) break;
      const [id, t] = next;
      time = t.at;
      if (t.recurring) t.at += t.ms;
      else timers.delete(id);
      t.fn();
    }
    time = until;
  }
  class Socket {
    constructor() { this.readyState = 0; this.sent = []; sockets.push(this); }
    open() { this.readyState = 1; this.onopen(); }
    send(raw) { this.sent.push(JSON.parse(raw).type); }
    receive(obj) { this.onmessage({ data: JSON.stringify(obj) }); }
    close() { this.readyState = 3; } // no onclose, to simulate a stalled close
  }
  const addEventListener = (name, fn) => handlers.set(name, fn);
  const clear = id => timers.delete(id);
  const document = { hidden: false, addEventListener };
  const bindings = {
    WebSocket: Socket, location: { protocol: 'https:', host: 'offline.invalid' },
    document, window: { addEventListener }, Date: { now: () => time },
    setTimeout: timer, setInterval: (fn,ms) => timer(fn,ms,true), clearTimeout: clear, clearInterval: clear,
    requestAnimationFrame: fn => timer(fn,16), cancelAnimationFrame: clear,
    fetch: (url, options) => new Promise(resolve => requests.push({
      url, ...options, respond: async data => {
        resolve({ok: true, json: async () => data});
        await new Promise(done => setImmediate(done));
      }
    })),
    setConn: (state, text) => badges.push({state,text}), paints
  };
  const state = compileFunction([
    'const TOKEN="offline", aiState={}, loadAiStatus=()=>{}, num=v=>Number(v)||0;',
    'let latestSnap=null, rawAllChars=[];',
    section('let ws = null;', 'let toastTimer'),
    section('let newestSnapshotNow', 'let webRuntimeErrors'),
    section('let prevCharHeavyByTab', 'function applySnapshotCore'),
    'function applySnapshot(snap){ latestSnap = snap;',
    section('rawAllChars = Array.isArray(snap.characters)', 'if (snap.accountFilter'),
    'paints.push(snap); }',
    section('let wsReconnectAttempt', '// Filter & Search'),
    section('let pendingSnap =', '// Top Actions'),
    section('  connectWs();\n  pullHttpSnapshot();', '})();'),
    'return () => ({wsOk, latestSnap, rawAllChars, httpFailStreak});'
  ].join('\n'), Object.keys(bindings))(...Object.values(bindings));
  return {
    advance, sockets, requests, badges, paints, state, timers,
    emit: name => handlers.get(name)(),
    hide(value) { document.hidden = value; handlers.get('visibilitychange')(); }
  };
}

const role = {tabId:'remote:n1:t1', remoteNodeId:'n1', charKey:'s2:1', online:true, inWorld:true};
const frame = (now, more = {}) => ({type:'snapshot', ok:true, now, bootId:'one', characters:[{...role}], ...more});

test('a handshake or pong alone cannot suppress HTTP polling, including an explicit empty roster', async () => {
  const d = dashboard(), ws = d.sockets[0];
  ws.open();
  d.advance(1000);
  ws.receive({type:'pong'});
  assert.equal(d.state().wsOk,false);
  assert.equal(d.requests[0].signal.aborted,false);
  assert.equal(d.requests[0].cache,'no-store');
  await d.requests[0].respond(frame(1));
  d.advance(1500);
  assert.equal(d.state().rawAllChars.length,1);
  await d.requests[1].respond(frame(2,{characters:[]}));
  d.advance(16);
  assert.deepEqual(d.state().rawAllChars,[]);
  d.advance(6500);
  assert.equal(ws.readyState,3);
  assert.equal(d.sockets.length,2);
  assert.equal(d.requests.length,3, 'only one HTTP request outstanding');
});

test('WS recovery cancels the previous HTTP owner even when that response settles after another failure', async () => {
  const d = dashboard(), ws = d.sockets[0], oldHandler = ws.onmessage;
  ws.open();
  ws.receive(frame(10));
  assert.equal(d.requests[0].signal.aborted,true);
  ws.onerror();
  assert.equal(d.requests.length,2);
  await d.requests[0].respond(frame(999,{bootId:'older'}));
  oldHandler({data:JSON.stringify(frame(1000))});
  d.advance(16);
  assert.equal(d.state().latestSnap.now,10);
  await d.requests[1].respond(frame(11));
  d.advance(16);
  assert.equal(d.state().latestSnap.now,11);
});

test('a slow initial socket asks once for a new baseline when HTTP is newer', async () => {
  const d = dashboard(), ws = d.sockets[0];
  ws.open();
  await d.requests[0].respond(frame(10));
  ws.receive(frame(9));
  ws.receive(frame(11,{delta:true}));
  assert.deepEqual(ws.sent,['refresh']);
  assert.equal(d.state().wsOk,false);
  ws.receive(frame(12));
  d.advance(16);
  assert.equal(d.state().latestSnap.now,12);
  assert.equal(d.state().wsOk,true);
});

test('coalescing paints retains every preceding delta, including catalogs and per-character heavy fields', () => {
  const d = dashboard(), ws = d.sockets[0];
  ws.open();
  ws.receive(frame(1, {bagCatalog:['a'], petCatalog:['p'], huntTeleports:['h'],
    characters:[{...role, bagInv:'before', nativeAuto:'auto', petState:'pet', autoLootItems:['loot']}]}));
  ws.receive(frame(2, {delta:true,bagCatalog:['b'],characters:[{...role,bagInv:'after',_omit:14}]}));
  ws.receive(frame(3, {delta:true,characters:[{...role,_omit:15}]}));
  d.advance(16);
  assert.equal(d.paints.length,1);
  const s = d.paints[0];
  assert.deepEqual([s.bagCatalog,s.petCatalog,s.huntTeleports],[['b'],['p'],['h']]);
  assert.deepEqual(s.characters[0], {...role,_omit:15,bagInv:'after',nativeAuto:'auto',petState:'pet',autoLootItems:['loot']});
  ws.receive(frame(4,{delta:true,characters:[{...role,charKey:'s2:2',_omit:15}]}));
  assert.deepEqual(ws.sent,['refresh']);
  ws.receive(frame(5,{characters:[{...role,charKey:'s2:2'}]}));
  d.advance(16);
  assert.equal(d.state().rawAllChars[0].bagInv,undefined);
});

test('stale frames cannot displace a queued snapshot and a new service boot accepts an earlier clock', () => {
  const d = dashboard(), ws = d.sockets[0];
  ws.open();
  ws.receive(frame(20,{bagCatalog:['old']}));
  ws.receive(frame(10));
  d.advance(16);
  assert.equal(d.state().latestSnap.now,20);
  ws.receive(frame(1,{bootId:'two'}));
  ws.receive(frame(2,{bootId:'two',delta:true,characters:[{...role,_omit:15}]}));
  ws.receive(frame(21,{bootId:'one'}));
  d.advance(16);
  assert.equal(d.state().latestSnap.now,2);
  assert.equal(d.state().latestSnap.bagCatalog,undefined);
});

test('repeated timestamps do not renew the roster indefinitely', () => {
  const d = dashboard(), ws = d.sockets[0];
  ws.open();
  for (let i=0; i<6; i++) {
    ws.receive(frame(4));
    d.advance(2000);
  }
  d.advance(500);
  assert.equal(d.state().rawAllChars[0].online,false);
});

test('background gaps require a full refresh and page cache restore starts one new connection', () => {
  const d = dashboard(), ws = d.sockets[0];
  ws.open();
  ws.receive(frame(1,{bootId:undefined}));
  d.advance(16);
  d.hide(true);
  ws.receive(frame(2,{bootId:undefined,delta:true}));
  d.hide(false);
  ws.receive(frame(3,{bootId:undefined,delta:true}));
  d.advance(16);
  assert.equal(d.paints.length,1);
  assert.deepEqual(ws.sent,['refresh']);
  ws.receive(frame(4,{bootId:undefined}));
  d.advance(16);
  assert.equal(d.state().latestSnap.now,4);
  d.emit('pagehide');
  d.advance(30000);
  assert.equal(d.timers.size,0);
  d.emit('pageshow');
  d.emit('pageshow');
  assert.equal(d.sockets.length,2);
  assert.equal(d.state().rawAllChars[0].online,false);
});

test('pong-only stream expires roles and nodes, then restores them from HTTP', async () => {
  const d = dashboard(), ws = d.sockets[0];
  ws.open();
  ws.receive(frame(1,{serverStats:{remoteNodes:[{id:'n1',connected:true}]}}));
  d.advance(11000);
  ws.receive({type:'pong'});
  d.advance(1500);
  assert.equal(d.state().wsOk,false);
  assert.equal(d.state().rawAllChars[0].stale,true);
  assert.equal(d.state().latestSnap.serverStats.remoteNodes[0].connected,false);
  await d.requests[1].respond(frame(2));
  d.advance(16);
  assert.equal(d.state().rawAllChars[0].online,true);
  assert.equal(d.state().latestSnap.monitorExpired,undefined);
});

test('timed out polls release their slot, back off and recover immediately on network return', async () => {
  const d = dashboard();
  d.advance(8000);
  assert.equal(d.requests[0].signal.aborted,true);
  assert.equal(d.state().httpFailStreak,1);
  d.advance(2000);
  assert.equal(d.requests.length,1);
  d.emit('online');
  await d.requests[1].respond({ok:true});
  assert.equal(d.badges.at(-1).state,'err');
  d.advance(2500);
  assert.equal(d.requests.length,2);
  d.emit('online');
  await d.requests[2].respond(frame(10));
  assert.equal(d.state().httpFailStreak,0);
});

test('host selector does not silently broaden when a remote host disappears', () => {
  const select = {dataset:{}, replaceChildren(f){ this.options = f.options; }};
  const document = {
    createDocumentFragment: () => ({options:[],appendChild(o){this.options.push(o);}}),
    createElement: () => ({})
  };
  const filter = compileFunction([
    'let hostFilterVal="node:n1", latestSnap=null, allChars=[];',
    section('function syncHostFilterSelect()', "if ($('host-flt-sel'))"),
    'return list => { allChars=list; syncHostFilterSelect(); return hostFilterVal; };'
  ].join('\n'), ['$','document'])(() => select,document);
  for (const chars of [[role], [{tabId:'local'}], [], [role]]) {
    assert.equal(filter(chars),'node:n1');
    assert.equal(select.value,'node:n1');
    assert.ok(select.options.some(o => o.value === 'node:n1'));
  }
});
