'use strict';

const fs = require('node:fs');
const path = require('node:path');

// Only short, scalar diagnostic fields leave the coordinator. Never serialize
// command payloads, account records, request URLs, headers or raw telemetry.
const fields = new Set(('mapId x y targetMap targetX targetY distance radius slot stage ' +
  'cmdId action clientCode mode attempt limit delayMs elapsedMs via reason eventCount ' +
  'guardEnabled autoStartOnBoot statusCode').split(' '));
const levels = ['debug', 'info', 'warn', 'error'];
function clean(value, max) {
  return String(value ?? '').replace(/[\x00-\x1f\x7f]/g, ' ')
    .replace(/(?:https?:\/\/|\bBearer\s+|\b(?:token|tk|api[_-]?key|password|secret|authorization|cookie|pwd)\b["']?\s*[:=]\s*).*$/gi, '[已隱藏]')
    .replace(/\b(?:\d{1,3}\.){3}\d{1,3}\b/g, '[IP]').slice(0, max);
}
function normalize(e) {
  const details = {};
  for (const [k, v] of Object.entries(e.details || {})) {
    if (!fields.has(k)) continue;
    if (v === null || typeof v === 'boolean' || Number.isFinite(v)) details[k] = v;
    if (typeof v === 'string') details[k] = clean(v, 160);
  }
  return {
    id: e.id, ts: e.ts, level: levels.includes(e.level) ? e.level : 'info',
    category: clean(e.category, 32), code: clean(e.code, 64),
    charKey: /:acct:/i.test(e.charKey) ? '' : clean(e.charKey, 128),
    charName: /:acct:/i.test(e.charKey) || /^🔑/.test(e.charName) ? '' : clean(e.charName, 48),
    message: clean(e.message, 280), details
  };
}

function createMonitorLog(dir, { capacity = 5000, maxBytes = 4 * 1024 * 1024 } = {}) {
  const file = path.join(dir, 'monitor-events.log');
  const previous = path.join(dir, 'monitor-events.previous.log');
  const ring = new Array(capacity);
  let next = 0, count = 0, seq = 0, pending = [], timer, writeError = '', separateRecord = false;
  // One terminal event per character and command, including paired nodes.
  // A snapshot is read many times per second. Never infer a failure from silence.
  const seenRoutes = new Set();
  function rememberRoute(key) {
    seenRoutes.add(key);
    if (seenRoutes.size > capacity) seenRoutes.delete(seenRoutes.values().next().value);
  }
  function routeKey(actor, id) {
    return JSON.stringify([actor.charKey, id]);
  }
  function recordRoute(c) {
    const state = c?.groupHuntOutcome, id = c?.groupHuntCmdId;
    if (!c?.charKey || /:acct:/i.test(c.charKey) || !id || c.stale || !c.online || c.groupHuntStage ||
        !['arrived', 'failed', 'cancelled'].includes(state)) return;
    const key = routeKey({ charKey: clean(c.charKey, 128) }, clean(id, 160));
    if (seenRoutes.has(key)) return;
    const summary = String(c.groupHuntStatus || '');
    const stats = summary.startsWith('尋路統計 · ') ? summary : '';
    // Do not turn every non-spot movement into a second successful ACK.
    if (state === 'arrived' && !stats) return;
    const title = state === 'arrived' ? '行程抵達' : state === 'cancelled' ? '行程取消' : '行程失敗';
    const level = state === 'failed' ? 'warn' : 'info';
    add(level, 'control', 'route-' + state, title + (stats ? ' · ' + stats : ''), c, {
      cmdId: id, action: 'group-hunt', clientCode: c.groupHuntCode,
      reason: state === 'arrived' ? undefined : c.groupHuntReason || '舊版或未提供原因',
      mapId: c.mapId, x: c.x, y: c.y
    });
  }
  function remember(event) {
    if (event.category === 'control' && event.code.startsWith('route-') && event.details.cmdId) {
      rememberRoute(routeKey(event, event.details.cmdId));
    }
    ring[next] = { event, search: JSON.stringify(event).toLowerCase() };
    next = (next + 1) % capacity;
    count = Math.min(count + 1, capacity);
  }
  for (const name of [previous, file]) {
    try {
      if (!fs.existsSync(name) || fs.statSync(name).size > maxBytes * 2) continue;
      const content = fs.readFileSync(name, 'utf8');
      if (name === file && content && !content.endsWith('\n')) separateRecord = true;
      for (const line of content.split('\n').slice(-capacity - 1)) {
        if (!line) continue;
        try {
          const e = JSON.parse(line);
          if (!Number.isSafeInteger(e.id) || e.id <= seq || !Number.isSafeInteger(e.ts)) continue;
          remember(normalize(e));
          seq = e.id;
        } catch (_) { /* tolerate a partial last record after power loss */ }
      }
    } catch (err) { writeError = err.code || 'LOG_READ_FAILED'; }
  }

  function flush() {
    clearTimeout(timer);
    timer = null;
    if (!pending.length) return;
    try {
      const chunk = (separateRecord ? '\n' : '') + pending.join('');
      if (fs.existsSync(file) && fs.statSync(file).size + Buffer.byteLength(chunk) > maxBytes) {
        fs.renameSync(file, previous);
      }
      fs.appendFileSync(file, chunk, { mode: 0o600 });
      separateRecord = false;
      pending = [];
      writeError = '';
    } catch (err) {
      // Degrade to the in-memory window if the data directory is unavailable.
      pending = [];
      if (!writeError) {
        writeError = err.code || 'LOG_WRITE_FAILED';
        remember(normalize({ id: ++seq, ts: Date.now(), level: 'error', category: 'system',
          code: 'log-write', message: '日誌寫入失敗，暫存於記憶體', details: { reason: writeError } }));
      }
    }
  }
  function add(level, category, code, message, character, details) {
    const ts = Date.now();
    seq = Math.max(seq + 1, ts);
    const e = normalize({ id: seq, ts, level, category, code, message,
      charKey: character?.charKey, charName: character?.charName, details });
    remember(e);
    pending.push(JSON.stringify(e) + '\n');
    if (pending.length >= 128 || level === 'error') flush();
    else if (!timer) timer = setTimeout(flush, 500).unref();
    return e;
  }
  function query(params) {
    const param = k => (params.get(k) || '').trim().slice(0, 160);
    const limit = Math.max(1, Math.min(1000, Math.floor(Number(param('limit')) || 500)));
    const before = Number(param('before')) || Infinity;
    const since = Number(param('since')) || 0, until = Number(param('until')) || Infinity;
    const level = param('level'), category = param('category'), charKey = param('charKey');
    const q = param('q').toLowerCase();
    const counts = { debug: 0, info: 0, warn: 0, error: 0 };
    const categories = new Set(), events = [];
    let total = 0, hasMore = false;
    for (let i = 1; i <= count; i++) {
      const { event: e, search } = ring[(next - i + capacity) % capacity];
      categories.add(e.category);
      if (e.ts < since || e.ts > until || (category && category !== e.category) ||
          (charKey && charKey !== e.charKey) || (q && !search.includes(q))) continue;
      counts[e.level]++;
      if (level && e.level !== level) continue;
      total++;
      if (e.id >= before) continue;
      if (events.length < limit) events.push(e);
      else hasMore = true;
    }
    return { ok: true, counts, total, hasMore, events, categories: [...categories].sort(), capacity, writeError };
  }
  return { add, flush, query, recordRoute };
}

module.exports = { createMonitorLog };
