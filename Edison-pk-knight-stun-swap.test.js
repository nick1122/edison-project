const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const SRC = fs.readFileSync(path.join(__dirname, 'Edison修改器-latest.user.js'), 'utf8');

function sliceBetween(source, startMarker, endMarker) {
  const start = source.indexOf(startMarker);
  assert.notEqual(start, -1, `Missing start marker: ${startMarker}`);
  const end = source.indexOf(endMarker, start + startMarker.length);
  assert.notEqual(end, -1, `Missing end marker: ${endMarker}`);
  return source.slice(start, end);
}

const CORE_SWAP_CODE = sliceBetween(
  SRC,
  'try{const __ksHookedConns=new WeakSet();',
  'try{const __eatExcludeTids='
);

const KNIGHT_STUN_CODE = sliceBetween(
  SRC,
  'const pkKnightStun={',
  'const pkKnightDice={'
);

const KNIGHT_SWAP_CODE = sliceBetween(
  SRC,
  'const KNIGHT_STUN_SWAP_MAX_MS=',
  'const DARKELF_BURN_WINDOW_MS='
);

const DD_WANT_LINE = sliceBetween(
  SRC,
  'const __ddWantDiceActive=()',
  'const __ddAnyDiceFeatureOn=()'
);

function makeElement(id) {
  return {
    id,
    dataset: {},
    checked: false,
    disabled: false,
    textContent: '',
    title: '',
    value: '0',
    children: [],
    replaceChildren(frag) {
      this.children = frag && Array.isArray(frag.items) ? frag.items.slice() : [];
    },
  };
}

function createHarness(opts = {}) {
  let nowPerf = 10000;
  let nowWall = 1700000000000;
  let nextTimerId = 1;
  const timers = new Map();

  const setTimeoutMock = (fn, ms = 0) => {
    const id = nextTimerId++;
    timers.set(id, { id, fn, at: nowPerf + Math.max(0, Number(ms) || 0) });
    return id;
  };
  const clearTimeoutMock = (id) => {
    timers.delete(id);
  };
  const advanceTime = (ms) => {
    const target = nowPerf + ms;
    while (true) {
      let earliest = null;
      for (const t of timers.values()) {
        if (t.at <= target && (!earliest || t.at < earliest.at)) earliest = t;
      }
      if (!earliest) break;
      nowPerf = earliest.at;
      nowWall += 0;
      timers.delete(earliest.id);
      earliest.fn();
    }
    nowPerf = target;
    nowWall += ms;
  };

  const els = new Map();
  for (const id of [
    'l1-pkf-kstun', 'l1-pkf-kstun-state',
    'l1-pk-quick-kstun-row', 's-pk-quick-kstun-on', 'l1-pk-quick-kstun-pill',
    'l1-pkf-kstunswap', 'l1-pkf-kstunswap-cb', 'l1-pkf-kstunswap-state',
    'l1-pk-quick-kstunswap-row', 's-pk-quick-kstunswap-on', 'l1-pk-quick-kstunswap-pill',
    's-pk-kstunswap-2h', 's-pk-kstunswap-shield',
    'l1-pk-float-win',
  ]) {
    els.set(id, makeElement(id));
  }

  const inv = new Map();
  const invItems = opts.inv || [
    { id: 101, tplId: 5001, name: '+9 細劍', slot: 'wpn', type: 'sword', en: 9, equipped: true },
    { id: 201, tplId: 6001, name: '+7 鋼鐵盾牌', slot: 'shield', type: 'shield', en: 7, equipped: true },
    { id: 301, tplId: 7001, name: '+9 武官雙手劍', slot: 'wpn', type: 'tohandsword', en: 9, equipped: false },
    { id: 302, tplId: 7002, name: '+7 雙手劍', slot: 'wpn', type: 'tohandsword', en: 7, equipped: false },
  ];
  for (const it of invItems) {
    inv.set(it.id, {
      id: it.id,
      name: it.name,
      equipped: !!it.equipped,
      slot: it.slot,
      en: it.en || 0,
      tpl: { id: it.tplId || it.id, type: it.type, k: it.slot === 'wpn' ? 'w' : 'a' },
    });
  }

  const me = {
    id: 1,
    x: 100,
    y: 100,
    gfx: opts.gfx ?? 61,
    isPc: true,
    act: 'idle',
    dead: false,
  };
  const enemy = {
    id: 500,
    name: '紅人甲',
    x: opts.enemyX ?? 101,
    y: opts.enemyY ?? 100,
    isPc: true,
    act: 'idle',
    dead: false,
    hp: 800,
  };
  const objs = new Map([[me.id, me], [enemy.id, enemy]]);
  if (Array.isArray(opts.extraObjs)) {
    for (const o of opts.extraObjs) objs.set(o.id, o);
  }

  const In = {
    inWorld: true,
    myId: 1,
    mapId: 4,
    me,
    dead: false,
    reconnecting: false,
    autoOn: false,
    inv,
    objs,
    atk: opts.atk !== undefined ? opts.atk : { id: enemy.id },
    lock: opts.lock !== undefined ? opts.lock : null,
    st: {
      type: opts.classType !== undefined ? opts.classType : 1,
      hp: opts.hp ?? 900,
      maxHp: 1000,
      mp: opts.mp ?? 120,
      maxMp: 200,
      int: 12,
      silenced: !!opts.silenced,
      paralysis: !!opts.cc,
      paralysis2: false,
      sleep: false,
      freeze: false,
      stun: false,
      bind: false,
    },
    skillMasks: opts.learned === false ? [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] : [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0xFFFF],
    castUntil: opts.castUntil || 0,
    castActUntil: opts.castActUntil || 0,
    actAt: 0,
    castShot: null,
  };

  const sentUseItems = [];
  const sentSkills = [];
  const logs = [];
  const floatToasts = [];
  const strictTwoStep = !!opts.strictTwoStep;

  const conn = {
    handlers: { invUpdate: [], serverMsg: [], paralysis: [] },
    emit(ev, data) {
      for (const fn of (this.handlers[ev] || [])) fn(data);
    },
    useItem(id) {
      sentUseItems.push(id);
      if (opts.manualServer) return;
      const item = inv.get(id);
      if (!item) return;
      const isWpn = item.slot === 'wpn';
      const isOff = item.slot === 'shield' || item.slot === 'guarder';
      if (item.equipped) {
        item.equipped = false;
        conn.emit('invUpdate', { id, equipped: false });
        return;
      }
      if (isWpn) {
        const curW = [...inv.values()].find(x => x.equipped && x.slot === 'wpn');
        const curOff = [...inv.values()].find(x => x.equipped && (x.slot === 'shield' || x.slot === 'guarder'));
        const is2h = item.tpl.type === 'tohandsword';
        if (strictTwoStep && (curW || (is2h && curOff))) {
          conn.emit('serverMsg', { id: 264 });
          return;
        }
        if (curW) curW.equipped = false;
        if (is2h && curOff) curOff.equipped = false;
        item.equipped = true;
        conn.emit('invUpdate', { id, equipped: true });
      } else if (isOff) {
        const cur2h = [...inv.values()].find(x => x.equipped && x.slot === 'wpn' && x.tpl.type === 'tohandsword');
        if (cur2h) {
          conn.emit('serverMsg', { id: 264 });
          return;
        }
        item.equipped = true;
        conn.emit('invUpdate', { id, equipped: true });
      }
    },
    useSkill(sid, payload) {
      sentSkills.push({ sid, payload, wpn: [...inv.values()].find(x => x.equipped && x.slot === 'wpn')?.id || 0, at: nowPerf });
    },
  };

  const __r0 = {
    G: In,
    L1_MOD: Object.assign({
      pkKnightStunOn: false,
      pkKnightDiceDaggerOn: false,
      pkKnightStunDiceOn: false,
      pkKnightStunSwapOn: true,
      pkKnightStunSwap2hId: 0,
      pkKnightStunSwap2hName: '',
      pkKnightStunSwapRestoreShieldOn: true,
      pkDarkElfDiceBurnOn: false,
    }, opts.cfg || {}),
    __L1_pkTrackTargetId: opts.pkTargetId || 0,
    __L1_lastPkMoveCastAt: 0,
    __atSet: () => {},
    __L1_syncPkFloatWin: () => {},
    __L1_isStunned: () => !!(In.st.paralysis || In.st.paralysis2 || In.st.sleep || In.st.freeze || In.st.stun),
    __L1_pkCtl: {
      isKnight: () => {
        const t = In.st.type;
        if (t === 1) return true;
        return me.gfx === 61 || me.gfx === 48;
      },
      knightStunInfo: () => {
        const isK = __r0.__L1_pkCtl.isKnight();
        const curW = [...inv.values()].find(x => x.equipped && x.slot === 'wpn');
        return {
          inWorld: true,
          isKnight: isK,
          learned: opts.learned !== false,
          wpnOk: curW?.tpl?.type === 'tohandsword',
          mp: In.st.mp,
          needMp: 20,
          mpOk: In.st.mp >= 20,
          cdLeftMs: Math.max(0, Math.ceil(Math.max(In.castUntil, In.castActUntil) - nowPerf)),
          statusBlocked: __r0.__L1_isStunned() || In.st.silenced,
          range: 2,
        };
      },
      castKnightStun: (tid) => {
        const curW = [...inv.values()].find(x => x.equipped && x.slot === 'wpn');
        if (!curW || curW.tpl.type !== 'tohandsword') return { wait: 'weapon', wpnType: curW?.tpl?.type || '' };
        conn.useSkill(87, { id: tid, x: enemy.x, y: enemy.y });
        return { cast: true, sid: 87, targetId: tid, targetName: enemy.name, mpBefore: In.st.mp, needMp: 20, range: 2, nextAt: nowPerf + 600 };
      },
    },
  };

  const pk = {
    enabled: !!opts.pkEnabled,
    targetId: opts.pkTargetId || 0,
    targetRawName: opts.pkTargetId ? enemy.name : '',
    phase: 'holding',
  };

  const skill87 = { sid: 87, name: '衝擊之暈', lv: 11, bit: 1, mp: 20, hp: 0, range: 2, cd: 0, act: 18 };
  const __lv = { En: conn, so: [skill87] };

  const parseRaw = (raw) => ({
    id: raw.id,
    full: raw.name,
    base: raw.name,
    equipped: !!raw.equipped,
    slot: raw.slot,
    en: raw.en || 0,
    tpl: raw.tpl,
    cat: raw.slot === 'wpn' ? '武器' : '防具',
  });

  const ctx = {
    console,
    Math,
    Number,
    String,
    Boolean,
    Array,
    Object,
    Set,
    Map,
    Date: { now: () => nowWall },
    performance: { now: () => nowPerf },
    setTimeout: setTimeoutMock,
    clearTimeout: clearTimeoutMock,
    document: {
      createDocumentFragment: () => ({ items: [], appendChild(x) { this.items.push(x); } }),
      createElement: (tag) => ({ tag, value: '', textContent: '' }),
    },
    __r0,
    In,
    zn: { ready: true },
    __lv,
    __edisonZo: {
      float: (msg) => { floatToasts.push(msg); },
    },
    __edScope: { disposers: [] },
    __edWrapMethod: (obj, key, build) => { obj[key] = build(obj[key]); },
    M: parseRaw,
    W: new Map(),
    S: new Set(opts.lockedIds || []),
    ms: () => {
      const w = [...inv.values()].find(x => x.equipped && x.slot === 'wpn');
      return w ? parseRaw(w) : null;
    },
    yc: () => !!(In.st.paralysis || In.st.paralysis2 || In.st.sleep || In.st.freeze || In.st.stun),
    v: () => 0,
    Ka: () => 999,
    Pa: () => 500,
    Oa: (sp) => {
      In.castUntil = nowPerf + 500;
      In.castActUntil = nowPerf + 500;
    },
    s: (x) => String(x || ''),
    __edH: (c, ev) => (c.handlers[ev] = c.handlers[ev] || []),
    __getParsedInv: () => [...inv.values()].map(raw => ({ raw, p: parseRaw(raw), tid: raw.tpl.id })),
    __pkIsKnight: () => __r0.__L1_pkCtl.isKnight(),
    __pkEquippedWpnType: () => {
      const w = [...inv.values()].find(x => x.equipped && x.slot === 'wpn');
      return w ? String(w.tpl?.type || '').toLowerCase() : '';
    },
    __pkIsDarkElf: () => false,
    __ddIsKnight: () => __r0.__L1_pkCtl.isKnight(),
    __ddIsDarkElf: () => false,
    __pkIsValidTarget: (o) => !!(o && o.id !== In.myId && o.act !== 'death' && !o.dead && !o._hidden && !o.sunk && !o.isItem),
    __pkIsOfficialBoss: () => false,
    __pkSafeBlocked: () => !!opts.safeBlocked,
    __edisonSpellGlance: () => opts.losBlocked !== true,
    __asGetVitals: () => ({ hp: In.st.hp, maxHp: In.st.maxHp, mp: In.st.mp, maxMp: In.st.maxMp }),
    __soBySid: (sid) => (Number(sid) === 87 ? skill87 : null),
    __isAutoLearnedSpell: (sp, masks) => !!(sp && ((masks[sp.lv - 1] || 0) & sp.bit)),
    __hookedCastConns: new WeakSet([conn]),
    __csPendingAck: false,
    __csLastSentAt: 0,
    patchReady: true,
    myAutoOn: false,
    pk,
    pkQuickPlayersCache: [],
    uiEl: (id) => els.get(id) || null,
    saveSettings: () => {},
    anomalyLogAdd: (cat, tag, msg) => logs.push({ cat, tag, msg }),
    pkAnyProbeRunning: () => false,
    pkMummyModeEnabled: () => false,
    pkCancelActiveFor: () => false,
    pkDecayActiveFor: () => false,
    isGamePartyMember: () => false,
    pkResolveDisplayName: (o) => o?.name || '',
    pkRenderQuickList: () => {},
    pkKnightDiceSyncControls: () => {},
    pkKnightStunDiceSyncControls: () => {},
    pkKnightDiceSetEnabled: () => {},
    pkKnightStunDiceSetEnabled: () => {},
  };

  vm.createContext(ctx);
  vm.runInContext(
    `${CORE_SWAP_CODE}
     ${DD_WANT_LINE}
     ${KNIGHT_STUN_CODE}
     ${KNIGHT_SWAP_CODE}
     this.__exports = {
       pkKnightStun,
       pkKnightStunRandState,
       pkKnightStunRandReset,
       pkKnightStunRandNoteAttack,
       pkKnightStunRandGate,
       pkKnightStunSetEnabled,
       pkKnightStunTick,
       pkKnightStunSyncControls,
       pkKnightStunSwap,
       pkKnightStunSwapEnabled,
       pkKnightStunSwapBusy,
       pkKnightStunSwapTrigger,
       pkKnightStunSwapTick,
       pkKnightStunSwapSetEnabled,
       pkKnightStunSwapSyncControls,
       pkKnightStunSwapBeginRestore,
       pkKnightStunSwapClearTimers,
       __ddWantDiceActive,
     };`,
    ctx
  );

  return {
    ctx,
    exports: ctx.__exports,
    __r0,
    In,
    inv,
    conn,
    me,
    enemy,
    els,
    sentUseItems,
    sentSkills,
    logs,
    floatToasts,
    advanceTime,
    getNow: () => nowPerf,
    equippedIds: () => [...inv.values()].filter(x => x.equipped).map(x => x.id),
  };
}

test('Settings defaults and sanitizer include Knight 2H stun-swap fields', () => {
  assert.match(SRC, /pkKnightStunSwapOn:false,pkKnightStunSwap2hId:0,pkKnightStunSwap2hName:'',pkKnightStunSwapRestoreShieldOn:true/);
  assert.match(SRC, /pkKnightStunSwapOn:s\.pkKnightStunSwapOn===true,pkKnightStunSwap2hId:Math\.max\(0,Math\.round\(Number\(s\.pkKnightStunSwap2hId\)\|\|0\)\),pkKnightStunSwap2hName:String\(s\.pkKnightStunSwap2hName\|\|''\)\.slice\(0,80\),pkKnightStunSwapRestoreShieldOn:s\.pkKnightStunSwapRestoreShieldOn!==false/);
});

test('Core patcher wires knight-stun-castskill and knight-stun-2h-guard as optional labels', () => {
  assert.match(SRC, /replacePattern\('knight-stun-castskill'/);
  assert.match(SRC, /'privacy-hw-report-fn','knight-stun-castskill','knight-stun-2h-guard'\]\)/);
  assert.match(SRC, /__L1_pkKnightStunSwapIntercept\(/);
  assert.match(SRC, /__L1_pkKnightStunSwapCanBypass\?\.\(\)/);
});

test('Knight-only UI visibility: shown for Knight (type=1 or baseGfx 61/48), hidden for other classes', () => {
  const k = createHarness({ classType: 1, gfx: 61 });
  k.exports.pkKnightStunSwapSyncControls();
  assert.equal(k.els.get('l1-pkf-kstunswap').dataset.knight, 'true');
  assert.equal(k.els.get('l1-pkf-kstunswap-cb').checked, true);
  assert.equal(k.els.get('l1-pk-quick-kstunswap-row').dataset.knight, 'true');
  assert.match(k.els.get('l1-pkf-kstunswap-state').textContent, /開 · \+9 武官雙手劍/);

  const kOff = createHarness({ classType: 1, gfx: 61, cfg: { pkKnightStunSwapOn: false } });
  kOff.exports.pkKnightStunSwapSyncControls();
  assert.equal(kOff.els.get('l1-pkf-kstunswap-cb').checked, false);
  assert.equal(kOff.els.get('l1-pkf-kstunswap-state').textContent, '關');

  const kGfx = createHarness({ classType: 0, gfx: 48 });
  kGfx.exports.pkKnightStunSwapSyncControls();
  assert.equal(kGfx.els.get('l1-pkf-kstunswap').dataset.knight, 'true');

  const wiz = createHarness({ classType: 3, gfx: 734 });
  wiz.exports.pkKnightStunSwapSyncControls();
  assert.equal(wiz.els.get('l1-pkf-kstunswap').dataset.knight, 'false');
  assert.equal(wiz.els.get('l1-pk-quick-kstunswap-row').dataset.knight, 'false');
});

test('1-step full cycle: 1H sword + shield -> swap 2H -> cast Shock Stun -> MP drop ACK -> restore 1H sword + shield', () => {
  const h = createHarness();
  assert.deepEqual(h.equippedIds(), [101, 201]);

  const intercepted = h.__r0.__L1_pkKnightStunSwapIntercept({ sid: 87 }, h.enemy, 'castSkill');
  assert.equal(intercepted, true);
  // Immediately swapped to +9 武官雙手劍 (301), unequipped 1H (101) & shield (201), and sent Shock Stun (87)
  assert.deepEqual(h.equippedIds(), [301]);
  assert.equal(h.sentSkills.length, 1);
  assert.equal(h.sentSkills[0].sid, 87);
  assert.equal(h.sentSkills[0].wpn, 301);
  assert.equal(h.exports.pkKnightStunSwap.phase, 'wait-ack');

  // Server confirms Shock Stun via MP drop -> 0ms restores +9 細劍 (101) AND +7 鋼鐵盾牌 (201)
  h.__r0.__L1_pkKnightStunSwapOnAck('mp', { mpDrop: 20, mp: 100 }, h.getNow() + 25);

  assert.equal(h.exports.pkKnightStunSwap.phase, 'idle');
  assert.equal(h.exports.pkKnightStunSwap.casts, 1);
  assert.equal(h.exports.pkKnightStunSwap.restores, 1);
  assert.deepEqual(h.equippedIds().sort((a, b) => a - b), [101, 201]);
});

test('Strict 2-step server: learns unequip-first on serverMsg 264, swaps 2H -> stuns -> restores 1H + shield', () => {
  const h = createHarness({ strictTwoStep: true });
  assert.deepEqual(h.equippedIds(), [101, 201]);

  const ok = h.__r0.__L1_pkKnightStunSwapIntercept({ sid: 87 }, h.enemy, 'castSkill');
  assert.equal(ok, true);
  // Direct useItem(301) got serverMsg 264 -> immediately unequipped shield (201), scheduled unequip 1H (101) at +16ms
  h.advanceTime(20);
  // Now 301 is equipped and Shock Stun fired!
  assert.deepEqual(h.equippedIds(), [301]);
  assert.equal(h.sentSkills.length, 1);
  assert.equal(h.sentSkills[0].sid, 87);
  assert.equal(h.exports.pkKnightStunSwap.phase, 'wait-ack');

  // Confirm via cast-gfx -> unequip 2H -> equip 1H -> equip shield
  h.__r0.__L1_pkKnightStunSwapOnAck('cast-gfx', { gfx: 4434, isSelf: true }, h.getNow() + 30);
  assert.equal(h.exports.pkKnightStunSwap.phase, 'idle');
  assert.deepEqual(h.equippedIds().sort((a, b) => a - b), [101, 201]);
  assert.equal(h.__r0.__L1_pkStunSwapCtl.info().twoStepMode, true);

  // Second cast skips direct probe because twoStepMode is already learned!
  h.advanceTime(600);
  h.sentUseItems.length = 0;
  const ok2 = h.__r0.__L1_pkKnightStunSwapIntercept({ sid: 87 }, h.enemy, 'castSkill');
  assert.equal(ok2, true);
  assert.equal(h.sentUseItems[0], 201); // directly unequips shield first!
  h.advanceTime(20);
  assert.deepEqual(h.equippedIds(), [301]);
  assert.equal(h.sentSkills.length, 2);
  h.__r0.__L1_pkKnightStunSwapOnAck('action', { action: 18 }, h.getNow() + 20);
  assert.deepEqual(h.equippedIds().sort((a, b) => a - b), [101, 201]);
});

test('Pass-through when already wielding a two-handed sword (zero weapon swaps)', () => {
  // Pass-through when already wielding a two-handed sword (zero weapon swaps AND canBypass === false)
  const h = createHarness({
    inv: [
      { id: 301, tplId: 7001, name: '+9 武官雙手劍', slot: 'wpn', type: 'tohandsword', en: 9, equipped: true },
    ],
  });
  assert.equal(h.__r0.__L1_pkKnightStunSwapCanBypass(), false);
  const intercepted = h.__r0.__L1_pkKnightStunSwapIntercept({ sid: 87 }, h.enemy, 'castSkill');
  assert.equal(intercepted, false);
  assert.equal(h.sentUseItems.length, 0);
  assert.equal(h.exports.pkKnightStunSwap.phase, 'idle');
});

test('Pre-flight guards: never swaps weapons when low MP, out of range, CCd, or no 2H sword in bag', () => {
  // Low MP
  const lowMp = createHarness({ mp: 5 });
  assert.equal(lowMp.__r0.__L1_pkKnightStunSwapIntercept({ sid: 87 }, lowMp.enemy, 'castSkill'), false);
  assert.equal(lowMp.sentUseItems.length, 0);

  // Out of range (dist 4 > 2): manual castSkill arms pending chase-stun without swapping weapons!
  const far = createHarness({ enemyX: 104, enemyY: 100 });
  assert.equal(far.__r0.__L1_pkKnightStunSwapIntercept({ sid: 87 }, far.enemy, 'castSkill'), true);
  assert.equal(far.sentUseItems.length, 0);
  assert.equal(far.exports.pkKnightStunSwap.pendingTargetId, 500);
  // Once enemy steps into 2-tile range, tick immediately swaps 2H -> casts Shock Stun -> restores!
  far.enemy.x = 102;
  assert.equal(far.exports.pkKnightStunSwapTick(), true);
  assert.deepEqual(far.equippedIds(), [301]);
  assert.equal(far.sentSkills.length, 1);
  far.__r0.__L1_pkKnightStunSwapOnAck('mp', { mpDrop: 20, mp: 100 }, far.getNow() + 20);
  assert.deepEqual(far.equippedIds().sort((a, b) => a - b), [101, 201]);

  // No 2H sword in bag
  const no2h = createHarness({
    inv: [{ id: 101, tplId: 5001, name: '+9 細劍', slot: 'wpn', type: 'sword', en: 9, equipped: true }],
  });
  assert.equal(no2h.__r0.__L1_pkKnightStunSwapIntercept({ sid: 87 }, no2h.enemy, 'castSkill'), false);
  assert.equal(no2h.sentUseItems.length, 0);

  // Silenced
  const sil = createHarness({ silenced: true });
  assert.equal(sil.__r0.__L1_pkKnightStunSwapIntercept({ sid: 87 }, sil.enemy, 'castSkill'), false);
  assert.equal(sil.sentUseItems.length, 0);
});

test('Dropped 1st useSkill(87) packet retries automatically and restores weapon upon 2nd ACK', () => {
  const h = createHarness();
  assert.equal(h.__r0.__L1_pkKnightStunSwapIntercept({ sid: 87 }, h.enemy, 'castSkill'), true);
  assert.equal(h.sentSkills.length, 1);

  // 225ms passes with no ACK -> retries Shock Stun with bypassClientCd
  h.advanceTime(225);
  assert.equal(h.sentSkills.length, 2);
  assert.equal(h.exports.pkKnightStunSwap.phase, 'wait-ack');

  // 2nd cast gets resist-msg ACK -> restores original weapon + shield immediately
  h.__r0.__L1_pkKnightStunSwapOnAck('resist-msg', { id: 280 }, h.getNow() + 20);
  assert.equal(h.exports.pkKnightStunSwap.phase, 'idle');
  assert.equal(h.exports.pkKnightStunSwap.casts, 1);
  assert.deepEqual(h.equippedIds().sort((a, b) => a - b), [101, 201]);
});

test('CC during restore defers cleanly and restores original weapon + shield at 0ms when CC ends', () => {
  const h = createHarness();
  assert.equal(h.__r0.__L1_pkKnightStunSwapIntercept({ sid: 87 }, h.enemy, 'castSkill'), true);
  assert.deepEqual(h.equippedIds(), [301]);

  // Enemy stuns us right as our Shock Stun lands!
  h.In.st.stun = true;
  h.__r0.__L1_pkKnightStunSwapOnAck('mp', { mpDrop: 20, mp: 100 }, h.getNow() + 20);
  assert.equal(h.exports.pkKnightStunSwap.phase, 'restore-wpn');
  assert.equal(h.exports.pkKnightStunSwap.job.wantRestoreAfterCc, true);

  // CC ends -> 0ms restores 1H sword + shield!
  h.In.st.stun = false;
  h.__r0.__L1_pkKnightStunSwapOnCcEnd();
  assert.equal(h.exports.pkKnightStunSwap.phase, 'idle');
  assert.deepEqual(h.equippedIds().sort((a, b) => a - b), [101, 201]);
});

test('Target death mid-wait or toggle OFF restores original weapon immediately (never stuck on 2H)', () => {
  const h1 = createHarness();
  assert.equal(h1.__r0.__L1_pkKnightStunSwapIntercept({ sid: 87 }, h1.enemy, 'castSkill'), true);
  assert.deepEqual(h1.equippedIds(), [301]);
  h1.__r0.__L1_pkKnightStunSwapOnAck('unit-death', { targetId: 500 }, h1.getNow() + 10);
  assert.equal(h1.exports.pkKnightStunSwap.phase, 'idle');
  assert.deepEqual(h1.equippedIds().sort((a, b) => a - b), [101, 201]);

  const h2 = createHarness();
  assert.equal(h2.__r0.__L1_pkKnightStunSwapIntercept({ sid: 87 }, h2.enemy, 'castSkill'), true);
  assert.deepEqual(h2.equippedIds(), [301]);
  h2.exports.pkKnightStunSwapSetEnabled(false);
  assert.equal(h2.exports.pkKnightStunSwap.phase, 'idle');
  assert.deepEqual(h2.equippedIds().sort((a, b) => a - b), [101, 201]);
});

test('Deep cooperation with pkKnightStunOn (auto-stun) and pkKnightDiceDaggerOn (Dice Dagger pauses during swap)', () => {
  const h = createHarness({
    pkEnabled: true,
    pkTargetId: 500,
    inv: [
      { id: 401, tplId: 8001, name: '骰子匕首', slot: 'wpn', type: 'dagger', en: 0, equipped: true },
      { id: 301, tplId: 7001, name: '+9 武官雙手劍', slot: 'wpn', type: 'tohandsword', en: 9, equipped: false },
    ],
    cfg: { pkKnightStunOn: true, pkKnightDiceDaggerOn: true, pkKnightStunSwapOn: true },
  });

  // Before stun swap: Dice Dagger wants to be active
  assert.equal(h.exports.__ddWantDiceActive(), true);

  // Auto-stun tick sees non-2H weapon -> delegates to pkKnightStunSwapTrigger!
  const fired = h.exports.pkKnightStunTick(Date.now(), h.__r0.__L1_pkCtl);
  assert.equal(fired, true);
  assert.deepEqual(h.equippedIds(), [301]);
  assert.equal(h.sentSkills.length, 1);
  assert.equal(h.exports.pkKnightStunSwapBusy(), true);
  // While stun-swap is busy, Dice Dagger yields so it NEVER fights the 2H sword!
  assert.equal(h.exports.__ddWantDiceActive(), false);

  // Stun ACK -> restores Dice Dagger -> Dice Dagger control resumes cleanly
  h.__r0.__L1_pkKnightStunSwapOnAck('stun-obj', { objId: 999 }, h.getNow() + 25);
  assert.equal(h.exports.pkKnightStunSwap.phase, 'idle');
  assert.deepEqual(h.equippedIds(), [401]);
  assert.equal(h.exports.__ddWantDiceActive(), true);
  assert.equal(h.exports.pkKnightStun.casts, 1);
});

test('Respects preferred 2H sword setting and bare-handed restore (unequips 2H back to empty hand)', () => {
  // User explicitly selected +7 雙手劍 (302) instead of +9 武官雙手劍 (301)
  const hPref = createHarness({
    cfg: { pkKnightStunSwapOn: true, pkKnightStunSwap2hId: 302, pkKnightStunSwap2hName: '+7 雙手劍' },
  });
  assert.equal(hPref.__r0.__L1_pkKnightStunSwapIntercept({ sid: 87 }, hPref.enemy, 'castSkill'), true);
  assert.deepEqual(hPref.equippedIds(), [302]);
  hPref.__r0.__L1_pkKnightStunSwapOnAck('mp', { mpDrop: 20, mp: 100 }, hPref.getNow() + 15);
  assert.deepEqual(hPref.equippedIds().sort((a, b) => a - b), [101, 201]);

  // Bare-handed Knight (no weapon equipped initially) -> equips 2H -> stuns -> unequips 2H back to bare-handed!
  const hBare = createHarness({
    inv: [
      { id: 301, tplId: 7001, name: '+9 武官雙手劍', slot: 'wpn', type: 'tohandsword', en: 9, equipped: false },
    ],
  });
  assert.deepEqual(hBare.equippedIds(), []);
  assert.equal(hBare.__r0.__L1_pkKnightStunSwapIntercept({ sid: 87 }, hBare.enemy, 'castSkill'), true);
  assert.deepEqual(hBare.equippedIds(), [301]);
  hBare.__r0.__L1_pkKnightStunSwapOnAck('mp', { mpDrop: 20, mp: 100 }, hBare.getNow() + 15);
  assert.equal(hBare.exports.pkKnightStunSwap.phase, 'idle');
  assert.deepEqual(hBare.equippedIds(), []);
});

test('Core patcher bypasses client-side "衝擊之暈要裝備雙手劍" guard in all JS forms and strips default params in castSkill', () => {
  const patchSlice = sliceBetween(
    SRC,
    'if(S.castSkill){const __ksArgClean=',
    'patchReport.optionalChanges=[];'
  );
  const runPatch = (rawCode, castSkillSym = 'Xa') => {
    const fn = new Function('rawCode', 'castSkillSym', `
      const changes = [];
      const ID = '[a-zA-Z_$][a-zA-Z0-9_$]*';
      const esc = s => String(s || '').replace(/[.*+?^\${}()|[\\]\\\\]/g, '\\\\$&');
      const S = { castSkill: castSkillSym };
      let code = rawCode;
      const replacePattern = (label, pattern, buildReplacement) => {
        const re = new RegExp(pattern, 'g');
        const matches = [];
        let m;
        while ((m = re.exec(code)) !== null) matches.push(m);
        changes.push({ label, count: matches.length });
        if (matches.length === 1) {
          const hit = matches[0];
          const repl = buildReplacement(hit);
          code = code.slice(0, hit.index) + repl + code.slice(hit.index + hit[0].length);
          return hit;
        }
        return null;
      };
      ${patchSlice}
      return { out: code, changes };
    `);
    return fn(rawCode, castSkillSym);
  };

  // Form 1: function Xa with default param + inline if(87===e.sid&&...) return void Zo.float("衝擊之暈要裝備雙手劍")
  const sample1 = `function Xa(e,t=null,n=!1){if(87===e.sid&&"tohandsword"!==ms()?.tpl?.type)return void Zo.float("衝擊之暈要裝備雙手劍");if(!t)return G.castPick=e;return "cast:"+t.id;}`;
  const r1 = runPatch(sample1);
  assert.doesNotMatch(r1.out, /__L1_pkKnightStunSwapIntercept\(e,t=null/);
  assert.match(r1.out, /__L1_pkKnightStunSwapIntercept\(e,t,"castSkill"\)/);
  assert.match(r1.out, /if\(!\(__r0\.__L1_pkKnightStunSwapCanBypass\?\.\(\)\)&&\(87===e\.sid&&"tohandsword"!==ms\(\)\?\.tpl\?\.type\)\)return void Zo\.float\("衝擊之暈要裝備雙手劍"\)/);

  // Execute patched sample1 when Knight has 2H in bag & no target yet -> enters castPick WITHOUT toast!
  const toasts = [];
  const G = { castPick: null };
  const exec1 = new Function('__r0', 'ms', 'Zo', 'G', `${r1.out}; return Xa;`)(
    { __L1_pkKnightStunSwapIntercept: () => false, __L1_pkKnightStunSwapCanBypass: () => true },
    () => ({ tpl: { type: 'sword' } }),
    { float: (m) => toasts.push(m) },
    G
  );
  exec1({ sid: 87 });
  assert.equal(toasts.length, 0);
  assert.equal(G.castPick.sid, 87);

  // When bypass is false (e.g., no 2H sword or toggle OFF) -> native toast still shows!
  const toastsOff = [];
  const exec1Off = new Function('__r0', 'ms', 'Zo', 'G', `${r1.out}; return Xa;`)(
    { __L1_pkKnightStunSwapIntercept: () => false, __L1_pkKnightStunSwapCanBypass: () => false },
    () => ({ tpl: { type: 'sword' } }),
    { float: (m) => toastsOff.push(m) },
    { castPick: null }
  );
  exec1Off({ sid: 87 });
  assert.deepEqual(toastsOff, ['衝擊之暈要裝備雙手劍']);

  // Form 2: nested if(87===e.sid){const w=ms();if(!w||"tohandsword"!==w.tpl?.type)return void Zo.float("衝擊之暈要裝備雙手劍")}
  const sample2 = `const Xa=(e,t)=>{if(87===e.sid){const w=ms();if(!w||"tohandsword"!==w.tpl?.type)return void Zo.float("衝擊之暈要裝備雙手劍")}return "ok";};`;
  const r2 = runPatch(sample2);
  assert.match(r2.out, /__L1_pkKnightStunSwapIntercept\(e,t,"castSkill"\)/);
  assert.match(r2.out, /if\(!\(__r0\.__L1_pkKnightStunSwapCanBypass\?\.\(\)\)&&\(!w\|\|"tohandsword"!==w\.tpl\?\.type\)\)return void Zo\.float\("衝擊之暈要裝備雙手劍"\)/);
  const toasts2 = [];
  const exec2 = new Function('__r0', 'ms', 'Zo', `${r2.out}; return Xa;`)(
    { __L1_pkKnightStunSwapIntercept: () => false, __L1_pkKnightStunSwapCanBypass: () => true },
    () => ({ tpl: { type: 'sword' } }),
    { float: (m) => toasts2.push(m) }
  );
  assert.equal(exec2({ sid: 87 }, null), 'ok');
  assert.equal(toasts2.length, 0);

  // Form 3: positive === "tohandsword" with else MUST NEVER be rewritten (protects original 2H Shock Stun!)
  const sample3 = `function Xa(e,t){if(87===e.sid){const w=ms();if(w&&"tohandsword"===w.tpl?.type)return "cast2h";else return Zo.float("衝擊之暈要裝備雙手劍");}}`;
  const r3 = runPatch(sample3);
  assert.doesNotMatch(r3.out, /__L1_pkKnightStunSwapCanBypass/);
  const exec3 = new Function('__r0', 'ms', 'Zo', `${r3.out}; return Xa;`)(
    { __L1_pkKnightStunSwapIntercept: () => false, __L1_pkKnightStunSwapCanBypass: () => false },
    () => ({ tpl: { type: 'tohandsword' } }),
    { float: () => 'toast' }
  );
  assert.equal(exec3({ sid: 87 }, { id: 500 }), 'cast2h');

  // Form 4: single-arg arrow function `const Xa=e=>{...}`
  const sample4 = `const Xa=e=>{if(87===e.sid&&"tohandsword"!==ms()?.tpl?.type)return void Zo.float("衝擊之暈要裝備雙手劍");return "ok";};`;
  const r4 = runPatch(sample4);
  assert.match(r4.out, /__L1_pkKnightStunSwapIntercept\(e,null,"castSkill"\)/);
  assert.match(r4.out, /__L1_pkKnightStunSwapCanBypass/);

  // Form 5: braced `{Zo.float("衝擊之暈要裝備雙手劍");return!1}` and comma `return Zo.float("..."),!1`
  const sample5 = `function Xa(e,t){if(87===e.sid&&ms()?.tpl?.type!=="tohandsword"){Zo.float("衝擊之暈要裝備雙手劍");return!1}return "ok";}`;
  const r5 = runPatch(sample5);
  assert.match(r5.out, /__L1_pkKnightStunSwapCanBypass/);
  const exec5 = new Function('__r0', 'ms', 'Zo', `${r5.out}; return Xa;`)(
    { __L1_pkKnightStunSwapIntercept: () => false, __L1_pkKnightStunSwapCanBypass: () => true },
    () => ({ tpl: { type: 'sword' } }),
    { float: () => { throw new Error('should not float'); } }
  );
  assert.equal(exec5({ sid: 87 }, null), 'ok');

  const sample6 = `function Xa(e,t){if(87===e.sid&&"tohandsword"!==ms()?.tpl?.type)return Zo.float("衝擊之暈要裝備雙手劍"),!1;return "ok";}`;
  const r6 = runPatch(sample6);
  assert.match(r6.out, /__L1_pkKnightStunSwapCanBypass/);
  const exec6 = new Function('__r0', 'ms', 'Zo', `${r6.out}; return Xa;`)(
    { __L1_pkKnightStunSwapIntercept: () => false, __L1_pkKnightStunSwapCanBypass: () => true },
    () => ({ tpl: { type: 'sword' } }),
    { float: () => { throw new Error('should not float'); } }
  );
  assert.equal(exec6({ sid: 87 }, null), 'ok');
});

test('__edisonZo.float fallback suppresses "衝擊之暈要裝備雙手劍" and triggers 2H swap-stun-restore immediately', () => {
  const h = createHarness();
  assert.equal(h.__r0.__L1_pkKnightStunSwapCanBypass(), true);
  h.ctx.__edisonZo.float('衝擊之暈要裝備雙手劍');
  // Toast suppressed and swap->stun executed immediately!
  assert.equal(h.floatToasts.length, 0);
  assert.deepEqual(h.equippedIds(), [301]);
  assert.equal(h.sentSkills.length, 1);
  assert.equal(h.sentSkills[0].sid, 87);
  h.__r0.__L1_pkKnightStunSwapOnAck('mp', { mpDrop: 20, mp: 100 }, h.getNow() + 20);
  assert.deepEqual(h.equippedIds().sort((a, b) => a - b), [101, 201]);

  // Unrelated float messages pass through untouched
  h.ctx.__edisonZo.float('魔力不足');
  assert.deepEqual(h.floatToasts, ['魔力不足']);
});

test('forceSafe & bypassLos propagate from trigger into castStunRaw so safe-zone unlock casts cleanly', () => {
  const h = createHarness({ safeBlocked: true, losBlocked: true });
  h.__r0.L1_MOD.enabled = true;
  h.__r0.L1_MOD.localUnlockOn = true;
  h.__r0.L1_MOD.pkSafeZoneOn = true;

  // useSkill intercept sets forceSafe + bypassLos -> must swap, cast, and restore!
  const handled = h.__r0.__L1_pkKnightStunSwapIntercept(87, { id: 500, x: 102, y: 100 }, 'useSkill');
  assert.equal(handled, true);
  assert.deepEqual(h.equippedIds(), [301]);
  assert.equal(h.sentSkills.length, 1);
  assert.equal(h.sentSkills[0].sid, 87);
  h.__r0.__L1_pkKnightStunSwapOnAck('mp', { mpDrop: 20, mp: 100 }, h.getNow() + 20);
  assert.deepEqual(h.equippedIds().sort((a, b) => a - b), [101, 201]);
});

test('float-fallback resolves nearest safe-zone target when localUnlockOn && pkSafeZoneOn and chases target within 10 tiles', () => {
  const h = createHarness({ safeBlocked: true, enemyX: 104, pkTargetId: 0, atk: null, lock: null });
  h.In.atk = null;
  h.In.lock = null;
  h.__r0.L1_MOD.enabled = true;
  h.__r0.L1_MOD.localUnlockOn = true;
  h.__r0.L1_MOD.pkSafeZoneOn = true;
  let chasedTo = null;
  h.__r0.goNear = (x, y) => { chasedTo = [x, y]; };

  h.ctx.__edisonZo.float('衝擊之暈要裝備雙手劍');
  assert.equal(h.floatToasts.length, 0);
  assert.equal(h.exports.pkKnightStunSwap.pendingTargetId, 500);
  assert.deepEqual(chasedTo, [104, 100]);

  // Step within 2 tiles -> chase-queued fires swap + stun!
  h.enemy.x = 102;
  h.exports.pkKnightStunSwapTick(h.ctx.Date.now());
  assert.deepEqual(h.equippedIds(), [301]);
  assert.equal(h.sentSkills.length, 1);
});

test('pkKnightStunSwapSyncControls still shows #l1-pkf-kstunswap for Knight even if __L1_pkStunSwapCtl.info throws', () => {
  const h = createHarness();
  h.__r0.__L1_pkStunSwapCtl.info = () => { throw new Error('boom'); };
  assert.doesNotThrow(() => h.exports.pkKnightStunSwapSyncControls());
  assert.equal(h.els.get('l1-pkf-kstunswap').dataset.knight, 'true');
  assert.equal(h.els.get('l1-pk-quick-kstunswap-row').dataset.knight, 'true');
});

test('Full __edCoreBridgeImpl lexical scope: __pkIsKnight/__pkIsWizard/__pkEquippedWpnType never throw ReferenceError in useSkill or __L1_pkStunSwapCtl', () => {
  const bStart = SRC.indexOf('const __edCoreBridgeImpl=(');
  const bEnd = SRC.indexOf('\nfunction __edMountCoreBridge(', bStart);
  assert.ok(bStart > 0 && bEnd > bStart, 'must locate __edCoreBridgeImpl');
  const bridgeSrc = SRC.slice(bStart, bEnd);

  // Build minimal host environment for mounting the REAL __edCoreBridgeImpl end-to-end
  const sentSkills = [];
  const conn = {
    handlers: {},
    emit(ev, d) { for (const fn of (this.handlers[ev] || [])) fn(d); },
    useSkill(sid, opts) { sentSkills.push({ sid, opts }); },
    useItem() {},
    attack() {},
    move() {},
    restart() {},
    autoPing() {},
    inviteHello(t) { return t; },
  };
  const inv = new Map([
    [101, { id: 101, equipped: true, slot: 'wpn', full: '+9 瑟魯基之劍', base: '瑟魯基之劍', en: 9, tpl: { id: 11, type: 'sword', k: 'w' } }],
    [301, { id: 301, equipped: false, slot: 'wpn', full: '+9 雙手劍', base: '雙手劍', en: 9, tpl: { id: 31, type: 'tohandsword', k: 'w' } }],
  ]);
  const me = { id: 1, x: 100, y: 100, gfx: 61, weapon: 4, isPc: true, act: 'idle', dead: false };
  const enemy = { id: 500, name: '敵人', x: 101, y: 100, isPc: true, act: 'idle', dead: false, hp: 500 };
  const In = {
    inWorld: true, myId: 1, mapId: 4, me, dead: false, reconnecting: false, autoOn: false,
    inv, objs: new Map([[1, me], [500, enemy]]),
    skillMasks: Array(22).fill(0xFFFF),
    st: { type: 1, hp: 900, maxHp: 1000, mp: 120, maxMp: 200, int: 12 },
    castUntil: 0, castActUntil: 0, actAt: 0,
  };
  const __r0 = {
    G: In,
    L1_MOD: { enabled: true, pkKnightStunSwapOn: false, pkKnightStunSwapRestoreShieldOn: true },
    __atGet: () => 0,
    __atSet: () => {},
  };
  const __bootState = { globalHooks: { safeEmitConns: new WeakSet() } };
  const __edScope = { disposed: false, disposers: [] };
  const __edWrapMethod = (obj, prop, make) => {
    if (!obj || typeof obj[prop] !== 'function') return false;
    obj[prop] = make(obj[prop]);
    return true;
  };
  const __edH = (c, ev) => ({
    push(fn) { (c.handlers[ev] ||= []).push(fn); },
    unshift(fn) { (c.handlers[ev] ||= []).unshift(fn); },
  });
  const __edOn = () => {};
  const ctx = {
    console, Math, Number, String, Boolean, Array, Object, Set, Map, WeakSet, WeakMap,
    Int8Array, Int32Array, Float64Array, Uint8Array, Promise, Date, RegExp, Error,
    performance: { now: () => 10000 },
    setTimeout: () => 1, clearTimeout: () => {}, setInterval: () => 1, clearInterval: () => {},
    requestAnimationFrame: () => 1, cancelAnimationFrame: () => {},
    queueMicrotask: (fn) => fn(),
    document: { hidden: false },
    window: { addEventListener() {}, removeEventListener() {} },
    location: { origin: 'https://s2.webl1.com', href: 'https://s2.webl1.com/' },
    fetch: () => Promise.resolve({ ok: false, json: () => Promise.resolve(null), text: () => Promise.resolve('') }),
    __r0, __bootState, __edScope, __edWrapMethod, __edH, __edOn,
    EDISON_VERSION: '7.2.77-gemini', EDISON_CORE_ABI: 'core-abi-v1',
    __edIsHotAttach: false, __edGen: 1,
    __edCoreSrc: '', __edCoreAbi: 'core-abi-v1',
    edStoreGet: () => null, edStoreSet: () => {},
  };
  vm.createContext(ctx);
  vm.runInContext(`${bridgeSrc}; this.__bridge = __edCoreBridgeImpl;`, ctx);

  const skill87 = { sid: 87, name: '衝擊之暈', lv: 11, bit: 1, mp: 20, hp: 0, range: 2, cd: 0, act: 18 };
  const skill39 = { sid: 39, name: '魔力奪取', lv: 5, bit: 1, mp: 10, hp: 0, range: 10, cd: 0, act: 18 };
  const zn = { ready: true, safeZone: () => false, arrowStep: () => true, canStep: () => true };
  const ms = () => [...inv.values()].find(x => x.equipped && x.slot === 'wpn') || null;
  const __lv = { En: conn, Ln: null, so: [skill87, skill39], polys: [], bosses: null, vo: {}, sprWalk: {}, ft: { a: {}, s: {}, m: {} }, baseGfxMap: {} };
  const coreArgs = [
    () => 1, zn, In, [0,1,1,1,0,-1,-1,-1], [-1,-1,0,1,1,1,0,-1],
    () => {}, () => {}, () => {}, () => {}, null, null, null, () => {},
    (raw) => raw, new Map(), new Set(), new Set(), () => {}, () => null, () => '',
    () => false, (x) => String(x || ''), () => false, () => 1, () => {}, {}, () => 480, () => 1,
    () => 500, () => {}, new Set(), new Set([5, 69]), () => 99, () => false, () => {}, () => {},
    ms, () => 10500, () => false, () => false, () => {}, () => false, () => false, () => false,
    () => {}, 0, {}, () => 0, () => null, { float() {} }, null, null, null, null, null, __lv,
  ];
  ctx.__bridge(...coreArgs);

  // Trigger connection hooks (move/ws hook + cast hook + stun-swap hook)
  assert.ok(__r0.__L1_pkStunSwapCtl, '__L1_pkStunSwapCtl must mount');
  assert.doesNotThrow(() => __r0.__L1_castCtl?.ensureHook?.());
  assert.doesNotThrow(() => __r0.__L1_moveCtl?.ensureHook?.());
  assert.doesNotThrow(() => __r0.__L1_pkStunSwapCtl.tickConn());

  // 1. __L1_pkStunSwapCtl.info() must NOT throw ReferenceError: __pkIsKnight is not defined!
  const info = __r0.__L1_pkStunSwapCtl.info();
  assert.equal(info.isKnight, true);
  assert.equal(info.twoHandCount, 1);
  assert.equal(info.already2h, false);

  // 2. Casting Shock Stun (87) or Mana Drain (39) via conn.useSkill MUST NOT throw ReferenceError: __pkIsWizard is not defined!
  assert.doesNotThrow(() => conn.useSkill(87, { id: 500, x: 101, y: 100 }));
  assert.doesNotThrow(() => conn.useSkill(39, { id: 500, x: 101, y: 100 }));
  assert.equal(sentSkills.length, 2);

  // 3. __L1_pkKnightStunSwapCanBypass works cleanly when OFF vs ON vs holding 2H
  assert.equal(__r0.__L1_pkKnightStunSwapCanBypass(), false);
  __r0.L1_MOD.pkKnightStunSwapOn = true;
  assert.equal(__r0.__L1_pkKnightStunSwapCanBypass(), true);
  inv.get(101).equipped = false;
  inv.get(301).equipped = true;
  assert.equal(__r0.__L1_pkKnightStunSwapCanBypass(), false);
});

test('Random PK + Knight auto-stun waits until slashing a single target for >3s before casting, and resets on target switch', () => {
  const h = createHarness({
    inv: [
      { id: 301, tplId: 31, name: '+9 雙手劍', slot: 'wpn', type: 'tohandsword', en: 9, equipped: true },
    ],
    pkEnabled: true,
    pkTargetId: 500,
    cfg: { pkKnightStunOn: true, pkKnightStunSwapOn: false, pkKnightStunRandDelaySecs: 3 },
  });
  h.ctx.pk.fromRandom = true;
  h.ctx.pkRandomLock = { active: true };

  // 1. Before any melee hit lands on target 500 -> blocked (chasing)
  const t0 = h.ctx.Date.now();
  assert.equal(h.exports.pkKnightStunTick(t0), false);
  assert.equal(h.sentSkills.length, 0);
  assert.equal(h.exports.pkKnightStun.lastWait, 'rand-delay');
  assert.match(h.els.get('l1-pkf-kstun-state').textContent, /待開砍·3s/);

  // 2. First melee slash lands at t0 -> still blocked at +0s, +1.5s, +2.9s
  h.exports.pkKnightStunRandNoteAttack(500, t0);
  assert.equal(h.sentSkills.length, 0);
  h.advanceTime(1500);
  assert.equal(h.exports.pkKnightStunTick(t0 + 1500), false);
  assert.equal(h.sentSkills.length, 0);
  assert.match(h.els.get('l1-pkf-kstun-state').textContent, /砍1\.5\/3s/);

  h.advanceTime(1400);
  assert.equal(h.exports.pkKnightStunTick(t0 + 2900), false);
  assert.equal(h.sentSkills.length, 0);

  // 3. At +3.0s on the same target -> fires Shock Stun immediately!
  h.advanceTime(100);
  assert.equal(h.exports.pkKnightStunTick(t0 + 3000), true);
  assert.equal(h.sentSkills.length, 1);
  assert.equal(h.sentSkills[0].sid, 87);

  // 4. Target switches to 501 -> timer resets and blocks until 3s on 501
  h.exports.pkKnightStunRandReset(501);
  const gNew = h.exports.pkKnightStunRandGate(501, t0 + 3100);
  assert.equal(gNew.blocked, true);
  assert.equal(gNew.started, false);

  // 5. Normal (non-Random) PK mode -> never gated, fires at 0ms!
  h.ctx.pk.fromRandom = false;
  h.ctx.pkRandomLock.active = false;
  const gNormal = h.exports.pkKnightStunRandGate(501, t0 + 3100);
  assert.equal(gNormal.blocked, false);

  // 6. Random PK with pkKnightStunRandDelaySecs = 0 -> immediate (no delay)
  h.ctx.pk.fromRandom = true;
  h.ctx.pkRandomLock.active = true;
  h.__r0.L1_MOD.pkKnightStunRandDelaySecs = 0;
  assert.equal(h.exports.pkKnightStunRandGate(501, t0 + 3100).blocked, false);
});

function attachAsyncFifoServer(h, { rttMs = 30, strictTwoStep = false } = {}) {
  const txLog = [];
  const origUseItem = h.conn.useItem.bind(h.conn);
  const origUseSkill = h.conn.useSkill.bind(h.conn);
  h.conn.rtt = rttMs;
  const applyUseItemOnServer = (id) => {
    const item = h.inv.get(id);
    if (!item) return;
    const isWpn = item.slot === 'wpn';
    const isOff = item.slot === 'shield' || item.slot === 'guarder';
    if (item.equipped) {
      item.equipped = false;
      h.conn.emit('invUpdate', { id, equipped: false });
      return;
    }
    if (isWpn) {
      const curW = [...h.inv.values()].find(x => x.equipped && x.slot === 'wpn');
      const curOff = [...h.inv.values()].find(x => x.equipped && (x.slot === 'shield' || x.slot === 'guarder'));
      const is2h = item.tpl.type === 'tohandsword';
      if (strictTwoStep && (curW || (is2h && curOff))) {
        h.conn.emit('serverMsg', { id: 264 });
        return;
      }
      if (curW) curW.equipped = false;
      if (is2h && curOff) curOff.equipped = false;
      item.equipped = true;
      h.conn.emit('invUpdate', { id, equipped: true });
    } else if (isOff) {
      const cur2h = [...h.inv.values()].find(x => x.equipped && x.slot === 'wpn' && x.tpl.type === 'tohandsword');
      if (cur2h) {
        h.conn.emit('serverMsg', { id: 264 });
        return;
      }
      item.equipped = true;
      h.conn.emit('invUpdate', { id, equipped: true });
    }
  };
  h.conn.useItem = (id) => {
    txLog.push({ kind: 'item', id, at: h.getNow() });
    origUseItem(id);
    h.ctx.setTimeout(() => applyUseItemOnServer(id), rttMs);
  };
  h.conn.useSkill = (sid, payload) => {
    txLog.push({ kind: 'skill', sid, at: h.getNow() });
    origUseSkill(sid, payload);
    h.ctx.setTimeout(() => {
      const curW = [...h.inv.values()].find(x => x.equipped && x.slot === 'wpn');
      if (sid === 87 && curW && curW.tpl.type === 'tohandsword') {
        h.In.st.mp -= 20;
        h.__r0.__L1_pkKnightStunSwapOnAck('mp', { mpDrop: 20, mp: h.In.st.mp }, h.getNow());
      }
    }, rttMs);
  };
  return txLog;
}

test('Turbo 0ms FIFO pipelining on async 1-step server: 0ms equip+stun burst and 0ms weapon+shield restore burst (2 RTTs total)', () => {
  const h = createHarness({ manualServer: true });
  const txLog = attachAsyncFifoServer(h, { rttMs: 30, strictTwoStep: false });
  const t0 = h.getNow();

  assert.equal(h.__r0.__L1_pkKnightStunSwapIntercept({ sid: 87 }, h.enemy, 'castSkill'), true);

  // At t=0ms: BOTH useItem(301) AND useSkill(87) are already in flight with 0ms gap!
  assert.deepEqual(txLog, [
    { kind: 'item', id: 301, at: t0 },
    { kind: 'skill', sid: 87, at: t0 },
  ]);
  assert.equal(h.exports.pkKnightStunSwap.phase, 'wait-ack');

  // At t+30ms (1 RTT): server processes 301 -> 87 -> ACK -> client immediately fires 0ms [101, 201] restore burst!
  h.advanceTime(30);
  assert.equal(h.sentSkills.length, 1); // NO duplicate Shock Stun!
  assert.deepEqual(txLog.slice(2), [
    { kind: 'item', id: 101, at: t0 + 30 },
    { kind: 'item', id: 201, at: t0 + 30 },
  ]);

  // At t+60ms (2 RTTs total!): both 1H sword and shield confirmed restored!
  h.advanceTime(30);
  assert.equal(h.exports.pkKnightStunSwap.phase, 'idle');
  assert.equal(h.exports.pkKnightStunSwap.casts, 1);
  assert.equal(h.exports.pkKnightStunSwap.restores, 1);
  assert.equal(h.exports.pkKnightStunSwap.lastTotalMs, 60);
  assert.deepEqual(h.equippedIds().sort((a, b) => a - b), [101, 201]);
});

test('Turbo 0ms FIFO pipelining on async strict 2-step server: learns on 1st cast, then executes entire 2-step swap+stun+restore in 2 RTTs', () => {
  const h = createHarness({ manualServer: true });
  const txLog = attachAsyncFifoServer(h, { rttMs: 30, strictTwoStep: true });
  const t0 = h.getNow();

  // 1st cast (before learning): speculative [301, 87] -> serverMsg 264 at +30ms -> 0ms [201, 101, 301] -> recast 87 at +60ms -> 0ms [301, 101, 201] at +90ms -> done at +120ms!
  assert.equal(h.__r0.__L1_pkKnightStunSwapIntercept({ sid: 87 }, h.enemy, 'castSkill'), true);
  assert.deepEqual(txLog, [
    { kind: 'item', id: 301, at: t0 },
    { kind: 'skill', sid: 87, at: t0 },
  ]);

  h.advanceTime(30);
  // Immediately upon serverMsg 264, fires [201, 101, 301] all at t0+30ms with 0ms gap (no 16ms delay!)
  assert.deepEqual(txLog.slice(2), [
    { kind: 'item', id: 201, at: t0 + 30 },
    { kind: 'item', id: 101, at: t0 + 30 },
    { kind: 'item', id: 301, at: t0 + 30 },
  ]);

  h.advanceTime(30); // t0+60ms: invUpdate(301) -> recasts Shock Stun with bypassClientCd!
  assert.deepEqual(txLog.slice(5), [{ kind: 'skill', sid: 87, at: t0 + 60 }]);

  h.advanceTime(30); // t0+90ms: MP drop ACK -> fires 0ms [301, 101, 201] restore burst!
  assert.deepEqual(txLog.slice(6), [
    { kind: 'item', id: 301, at: t0 + 90 },
    { kind: 'item', id: 101, at: t0 + 90 },
    { kind: 'item', id: 201, at: t0 + 90 },
  ]);

  h.advanceTime(30); // t0+120ms: complete!
  assert.equal(h.exports.pkKnightStunSwap.phase, 'idle');
  assert.equal(h.exports.pkKnightStunSwap.casts, 1);
  assert.deepEqual(h.equippedIds().sort((a, b) => a - b), [101, 201]);
  assert.equal(h.__r0.__L1_pkStunSwapCtl.info().twoStepMode, true);

  // 2nd cast (learned twoStepMode=true): ALL 4 packets [201, 101, 301, 87] fire at 0ms -> 2 RTTs (60ms) total!
  h.advanceTime(600);
  txLog.length = 0;
  const t2 = h.getNow();
  assert.equal(h.__r0.__L1_pkKnightStunSwapIntercept({ sid: 87 }, h.enemy, 'castSkill'), true);
  assert.deepEqual(txLog, [
    { kind: 'item', id: 201, at: t2 },
    { kind: 'item', id: 101, at: t2 },
    { kind: 'item', id: 301, at: t2 },
    { kind: 'skill', sid: 87, at: t2 },
  ]);

  h.advanceTime(30); // t2+30ms: invUpdate(201,101,301) + MP drop -> 0ms [301, 101, 201] restore burst!
  assert.deepEqual(txLog.slice(4), [
    { kind: 'item', id: 301, at: t2 + 30 },
    { kind: 'item', id: 101, at: t2 + 30 },
    { kind: 'item', id: 201, at: t2 + 30 },
  ]);

  h.advanceTime(30); // t2+60ms: complete in 60ms!
  assert.equal(h.exports.pkKnightStunSwap.phase, 'idle');
  assert.equal(h.exports.pkKnightStunSwap.casts, 2);
  assert.equal(h.exports.pkKnightStunSwap.lastTotalMs, 60);
  assert.deepEqual(h.equippedIds().sort((a, b) => a - b), [101, 201]);
});

test('High-latency async 1-step server (150ms RTT) never prematurely escalates or aborts pipelined cast', () => {
  const h = createHarness({ manualServer: true });
  const txLog = attachAsyncFifoServer(h, { rttMs: 150, strictTwoStep: false });
  const t0 = h.getNow();

  assert.equal(h.__r0.__L1_pkKnightStunSwapIntercept({ sid: 87 }, h.enemy, 'castSkill'), true);
  assert.deepEqual(txLog, [
    { kind: 'item', id: 301, at: t0 },
    { kind: 'skill', sid: 87, at: t0 },
  ]);

  // At +130ms (past 120ms ackTimer, before 150ms RTT reply): still waiting cleanly, no premature unequip or double-cast!
  h.advanceTime(130);
  assert.equal(txLog.length, 2);
  assert.equal(h.exports.pkKnightStunSwap.phase, 'wait-ack');

  // At +150ms: invUpdate(301) + MP drop -> 0ms [101, 201] restore burst!
  h.advanceTime(20);
  assert.equal(h.sentSkills.length, 1);
  assert.deepEqual(txLog.slice(2), [
    { kind: 'item', id: 101, at: t0 + 150 },
    { kind: 'item', id: 201, at: t0 + 150 },
  ]);

  // At +300ms (2 RTTs): completely restored!
  h.advanceTime(150);
  assert.equal(h.exports.pkKnightStunSwap.phase, 'idle');
  assert.equal(h.exports.pkKnightStunSwap.casts, 1);
  assert.equal(h.exports.pkKnightStunSwap.lastTotalMs, 300);
  assert.deepEqual(h.equippedIds().sort((a, b) => a - b), [101, 201]);
});

test('Anti-bare-hand #1: false early action-18 ACK before invUpdate(2H) is ignored and never toggles 1H sword OFF', () => {
  const h = createHarness({ manualServer: true });
  const txLog = attachAsyncFifoServer(h, { rttMs: 30, strictTwoStep: false });

  assert.equal(h.__r0.__L1_pkKnightStunSwapIntercept({ sid: 87 }, h.enemy, 'castSkill'), true);
  assert.equal(txLog.length, 2); // [useItem(301), useSkill(87)]

  // At +5ms (BEFORE invUpdate(301) arrives at +30ms!), a stale action 18 from an earlier buff/spell arrives!
  h.advanceTime(5);
  h.__r0.__L1_pkKnightStunSwapOnAck('action', { action: 18 }, h.getNow());
  // MUST be ignored -> no premature useItem(101) sent!
  assert.equal(txLog.length, 2);
  assert.equal(h.exports.pkKnightStunSwap.phase, 'wait-ack');

  // At +30ms: real invUpdate(301) + real mpDrop arrive -> cleanly restores 101 + 201!
  h.advanceTime(25);
  assert.equal(txLog.length, 4);
  h.advanceTime(30);
  assert.equal(h.exports.pkKnightStunSwap.phase, 'idle');
  assert.deepEqual(h.equippedIds().sort((a, b) => a - b), [101, 201]);
});

test('Anti-bare-hand #2: 110ms lag spike on 1-step server never falsely learns twoStepMode or double-toggles weapon OFF', () => {
  const h = createHarness({ manualServer: true });
  const txLog = attachAsyncFifoServer(h, { rttMs: 110, strictTwoStep: false });
  h.conn.rtt = 35; // Normally 35ms ping, then suddenly experiences a 110ms spike!

  assert.equal(h.__r0.__L1_pkKnightStunSwapIntercept({ sid: 87 }, h.enemy, 'castSkill'), true);
  // Advance 105ms: old 90ms timer would have falsely escalated and sent a duplicate toggle!
  h.advanceTime(105);
  assert.equal(txLog.length, 2); // Still ONLY [useItem(301), useSkill(87)]
  assert.equal(h.__r0.__L1_pkStunSwapCtl.info().twoStepMode, false);

  // At +110ms: server finishes equip+stun -> client restores [101, 201] once
  h.advanceTime(5);
  assert.equal(txLog.length, 4);
  h.advanceTime(110);
  assert.equal(h.exports.pkKnightStunSwap.phase, 'idle');
  assert.equal(h.__r0.__L1_pkStunSwapCtl.info().twoStepMode, false);
  assert.deepEqual(h.equippedIds().sort((a, b) => a - b), [101, 201]);
});

test('Anti-bare-hand #3: post-swap bare-hand recovery watchdog automatically re-equips weapon+shield if a late packet strips hands empty', () => {
  const h = createHarness();
  assert.equal(h.__r0.__L1_pkKnightStunSwapIntercept({ sid: 87 }, h.enemy, 'castSkill'), true);
  h.__r0.__L1_pkKnightStunSwapOnAck('mp', { mpDrop: 20, mp: 100 }, h.getNow() + 20);
  assert.equal(h.exports.pkKnightStunSwap.phase, 'idle');
  assert.deepEqual(h.equippedIds().sort((a, b) => a - b), [101, 201]);

  // Simulate a stray/late server packet unequipping 101 and 201 right after swap finished!
  h.inv.get(101).equipped = false;
  h.inv.get(201).equipped = false;
  h.conn.emit('invUpdate', { id: 101, equipped: false });
  assert.deepEqual(h.equippedIds(), []);

  // After 65ms settle window, bare-hand watchdog automatically re-equips 101 (and then 201)!
  h.advanceTime(70);
  assert.ok(h.equippedIds().includes(101), 'must automatically recover main weapon 101');
  h.advanceTime(200);
  assert.deepEqual(h.equippedIds().sort((a, b) => a - b), [101, 201]);
});

test('Anti-bare-hand #4: shattered Dice Dagger mid-swap restores spare Dice Dagger or keeps 2H sword (never strips bare-handed)', () => {
  const h = createHarness({
    inv: [
      { id: 401, tplId: 8001, name: '骰子匕首', slot: 'wpn', type: 'dagger', en: 0, equipped: true },
      { id: 402, tplId: 8001, name: '骰子匕首', slot: 'wpn', type: 'dagger', en: 0, equipped: false },
      { id: 301, tplId: 7001, name: '+9 武官雙手劍', slot: 'wpn', type: 'tohandsword', en: 9, equipped: false },
    ],
  });
  assert.equal(h.__r0.__L1_pkKnightStunSwapIntercept({ sid: 87 }, h.enemy, 'castSkill'), true);
  assert.deepEqual(h.equippedIds(), [301]);

  // Original Dice Dagger 401 vanished from inventory mid-swap!
  h.inv.delete(401);
  h.__r0.__L1_pkKnightStunSwapOnAck('mp', { mpDrop: 20, mp: 100 }, h.getNow() + 20);
  assert.equal(h.exports.pkKnightStunSwap.phase, 'idle');
  assert.deepEqual(h.equippedIds(), [402]); // Equips spare Dice Dagger 402 instead of bare-handed!

  // Now delete 402 too so NO non-2H weapon exists -> keeps 2H sword instead of unequipping to bare-handed!
  const h2 = createHarness({
    inv: [
      { id: 401, tplId: 8001, name: '骰子匕首', slot: 'wpn', type: 'dagger', en: 0, equipped: true },
      { id: 301, tplId: 7001, name: '+9 武官雙手劍', slot: 'wpn', type: 'tohandsword', en: 9, equipped: false },
    ],
  });
  assert.equal(h2.__r0.__L1_pkKnightStunSwapIntercept({ sid: 87 }, h2.enemy, 'castSkill'), true);
  h2.inv.delete(401);
  h2.__r0.__L1_pkKnightStunSwapOnAck('mp', { mpDrop: 20, mp: 100 }, h2.getNow() + 20);
  assert.equal(h2.exports.pkKnightStunSwap.phase, 'idle');
  assert.deepEqual(h2.equippedIds(), [301]); // Never bare-handed!
});

test('Anti-bare-hand #5: transient empty-hand frame during consecutive swap still restores remembered main weapon', () => {
  const h = createHarness();
  // First touch remembers +9 細劍 (101) + 盾牌 (201)
  h.__r0.__L1_pkStunSwapCtl.tickConn();
  // Simulate transient 1ms gap between invUpdate(old, false) and invUpdate(new, true)
  h.inv.get(101).equipped = false;
  h.inv.get(201).equipped = false;

  assert.equal(h.__r0.__L1_pkKnightStunSwapIntercept({ sid: 87 }, h.enemy, 'castSkill'), true);
  assert.deepEqual(h.equippedIds(), [301]);
  h.__r0.__L1_pkKnightStunSwapOnAck('mp', { mpDrop: 20, mp: 100 }, h.getNow() + 20);
  assert.equal(h.exports.pkKnightStunSwap.phase, 'idle');
  assert.deepEqual(h.equippedIds().sort((a, b) => a - b), [101, 201]);
});
