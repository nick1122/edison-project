'use strict';

const travelling = stage => ['returning', 'moving', 'boot-deploying'].includes(stage);
const active = stage => stage && !['idle', 'complete', 'error', 'cancelled', 'paused'].includes(stage);
const pathBusy = stage => active(stage) && stage !== 'armed';
const busy = c => !!c.manualTakeover || !!c.marketRunActive || !!c.newbieAutoActive || pathBusy(c.pathHuntStage) ||
  [c.tripStage, c.deathReturnStage, c.followCharStage, c.groupFindStage, c.aiExecStage, c.autoPartyStage].some(active);
const held = c => c.humanBreaking || (Array.isArray(c.debuffs) &&
  c.debuffs.some(d => /麻痺|衝暈|冰凍|沉睡|束縛|木乃伊/.test(String(d)))) ||
  (!!active(c.groupHuntStage) && /異常狀態|保命逃生/.test(c.groupHuntStatus || ''));
const autoOn = (c, mode) => mode === 'game' ? !!c.gameAutoOn : mode === 'edison'
  ? !!c.edisonAutoOn : mode === 'path' ? !!active(c.pathHuntStage) : false;

// A patrol radius is not an arrival radius. Unknown telemetry never counts
// as a zero distance. A teleport-only destination needs its own arrival report.
// After arrival (patrolling), driftMode 'free-map' / 'once' or driftRadius === 0
// allows unrestricted same-map AUTO roaming without pulling the character back to origin.
// In 'guard-free' mode, normal same-map hunting relies on the game/Edison AUTO's own
// range control (no coordinate leash pull-back). Only knockouts / teleports / off-map
// events trigger 10-min Free Hunt, and once that timer expires (freeHuntExpired),
// freeRoam turns off so the character returns strictly to the guarded spot.
function position(c, dest, track, driftRadius, driftMode = 'leash', now = Date.now()) {
  const matches = !!track.cmdId && c.groupHuntCmdId === track.cmdId;
  const arrival = matches && c.groupHuntOutcome === 'arrived';
  const target = dest.mapId ?? track.landingMap ?? (arrival ? c.mapId : null);
  const sameMap = target != null && c.mapId != null && Number(c.mapId) === target;
  const hasPoint = dest.x != null && dest.y != null;
  const distance = sameMap && hasPoint && c.x > 0 && c.y > 0
    ? Math.max(Math.abs(c.x - dest.x), Math.abs(c.y - dest.y)) : null;
  const patrolling = track.stage === 'watching' && track.everAtSpot;
  const freeHuntActive = driftMode === 'guard-free' && Number(track.freeHuntUntil) > now;
  const freeHuntExpired = driftMode === 'guard-free' && Number(track.freeHuntUntil) > 0 && now >= Number(track.freeHuntUntil);
  const guardFreeAutoRoam = patrolling && driftMode === 'guard-free' && !freeHuntExpired && c.zoneKind !== 'safe';
  // Prevent freeHuntActive from short-circuiting pos.reached while still travelling/failed/rejected
  const inFailedOrActiveTransit = travelling(track.stage) && !arrival && (
    c.groupHuntOutcome === 'failed' || c.groupHuntOutcome === 'cancelled' || !!track.rejected || hasPoint
  );
  const freeHuntReady = freeHuntActive && c.zoneKind !== 'safe' && (patrolling || arrival || !inFailedOrActiveTransit);
  const isAnchor = driftMode === 'anchor';
  const freeRoam = (patrolling && (driftMode === 'free-map' || driftMode === 'once' || (!isAnchor && Number(driftRadius) === 0)))
    || guardFreeAutoRoam
    || freeHuntReady;
  const patrolRadius = isAnchor ? dest.arriveRadius : Math.max(Number(driftRadius) || 0, dest.arriveRadius);
  const radius = patrolling ? patrolRadius : dest.arriveRadius;
  // Client's strict arrival gate already verified dist <= arriveRadius before
  // reporting outcome='arrived' and enabling AUTO. Do not reject an arrival just
  // because AUTO chased a monster a few tiles before the next telemetry poll.
  const confirmedArrival = travelling(track.stage) && arrival && !active(c.groupHuntStage) && sameMap && (
    !hasPoint ||
    ((driftMode === 'free-map' || driftMode === 'once' || driftMode === 'guard-free' || (!isAnchor && Number(driftRadius) === 0))
      ? c.zoneKind !== 'safe'
      : (distance != null && distance <= patrolRadius))
  );
  const teleportNeedsArrival = (Number(dest.teleportId) || 0) > 0 && !patrolling;
  const reached = sameMap && (freeRoam || confirmedArrival || (!hasPoint && !teleportNeedsArrival && c.zoneKind !== 'safe') || (distance != null && distance <= radius));
  return { sameMap, distance, reached, matches, arrival, radius, freeRoam, freeHuntActive };
}

function beginTrip(track, hit, now) {
  track.cmdId = hit.cmdId || '';
  track.manualTrip = null;
  track.dueAt = now + Math.max(0, Number(hit.delayMs) || 0);
  track.returningSince = now;
  track.returnAt = 0;
  track.lastDispatchAt = now;
  track.stage = track.everAtSpot ? 'returning' : 'boot-deploying';
  track.watch = null;
  track.landingMap = null;
  track.rejected = '';
  track.ackAt = 0;
  track.idleProbe = null;
  track.autoAttempts = 0;
  track.autoConfirmed = false;
  track.autoEnsureAt = 0;
  track.lastTravelStage = '';
  track.recovering = false;
  track.diagnosis = track.consecutiveFails ? '已重新規劃路線，驗證位移中' : '';
}

function suspend(track, now) {
  track.watch = null;
  track.idleProbe = null;
  track.dueAt = Math.max(track.dueAt || 0, now);
}

// A retry owns only the route it previously dispatched. During the hand-off to
// a new command, the previous report can still be in the snapshot cache.
function otherTrip(track, c, now = Date.now()) {
  const pending = track.manualTrip;
  if (pending && pending.tabId === c.tabId && now < pending.until) {
    return pending.cmdId !== c.groupHuntCmdId || !!active(c.groupHuntStage);
  }
  if (!active(c.groupHuntStage) || (track.cmdId && c.groupHuntCmdId === track.cmdId)) return false;
  return !travelling(track.stage) || c.groupHuntUpdatedAt > track.lastDispatchAt ||
    !!(track.watch?.claimed && c.groupHuntCmdId);
}

// A stop generated by recovery can echo the previous command while the guard
// is waiting to retry. Only the current, still travelling route owns a cancel.
function tripCancellation(track, c) {
  if (!travelling(track.stage) || !track.cmdId || track.cmdId !== c.groupHuntCmdId ||
      active(c.groupHuntStage)) return null;
  if (c.groupHuntCode === 'ai-timeout' && ['cancelled', 'failed'].includes(c.groupHuntOutcome)) {
    return { code: 'ai-timeout', reason: c.groupHuntReason || 'AI 移動逾時' };
  }
  return c.groupHuntOutcome === 'cancelled'
    ? { code: 'cancelled', reason: c.groupHuntReason || '已取消前往練功點' } : null;
}

// A long route around a wall can increase straight-line distance for a while.
// Repeated laps and brief jitter must not keep renewing the grace period.
function advancingAroundObstacle(w, now) {
  const fresh = w.samples.filter(p => p.fresh && now - p.at <= 45000);
  if (fresh.length < 6) return false;
  const first = fresh[0], last = fresh[fresh.length - 1];
  return now - last.at < 15000 && Math.max(Math.abs(last.x - first.x), Math.abs(last.y - first.y)) >= 6;
}

// Consume a sample only once. Wait for the actual scheduled start, then
// distinguish a failed command, a stationary actor, circling and a long detour.
function inspectTrip(track, c, pos, now) {
  if (!travelling(track.stage)) return null;
  if (track.dueAt > now + 300000) track.dueAt = now;
  if (now < track.dueAt) return null;
  const fail = (code, reason) => ({ code, reason });
  const cancellation = tripCancellation(track, c);
  if (cancellation) return cancellation;
  if (pos.matches && c.groupHuntOutcome === 'failed') {
    if (c.groupHuntCode === 'death-loop-stop') {
      return { code: 'death-loop-stop', permanent: true, reason: c.groupHuntReason || '連死熔斷，已停止送死' };
    }
    if (c.groupHuntCode === 'dead-enroute') {
      return { code: 'dead-enroute', death: true, setback: true, kind: 'death', reason: c.groupHuntReason || '前往練功點途中死亡' };
    }
    if (['lowhp-home', 'pvp-home', 'lowhp-rewarp-guard', 'lowhp-revive-stop'].includes(c.groupHuntCode)) {
      return { code: c.groupHuntCode, setback: true, kind: 'town-recall', reason: c.groupHuntReason || '前往練功點途中緊急回村' };
    }
    if (['no-gold', 'low-level', 'missing-req', 'bad-dest', 'no-warp'].includes(c.groupHuntCode)) {
      return { code: c.groupHuntCode, deterministic: true, resourceShortage: c.groupHuntCode === 'no-gold', reason: c.groupHuntReason || '資源或條件受限，無法前往目的地' };
    }
    if (c.groupHuntCode === 'portal-enter-fail') {
      return { code: 'portal-enter-fail', portalFail: true, reason: c.groupHuntReason || '跨圖傳點多次無法切圖' };
    }
    return fail('unreachable', c.groupHuntReason || '客戶端回報目的地無法抵達');
  }
  if (track.rejected) {
    if (/連死熔斷|備用路線陣亡|自動熔斷停止送死/.test(track.rejected)) {
      return { code: 'death-loop-stop', permanent: true, reason: track.rejected };
    }
    if (/途中角色死亡|途中陣亡|dead-enroute/.test(track.rejected)) {
      return { code: 'dead-enroute', death: true, setback: true, kind: 'death', reason: track.rejected };
    }
    if (/低血量危急回城|防紅緊急回城|保命回城|lowhp-home|pvp-home|lowhp-rewarp-guard/.test(track.rejected)) {
      return { code: 'town-recall-enroute', setback: true, kind: 'town-recall', reason: track.rejected };
    }
    if (/金幣不足|等級不足|缺少傳送|超出地圖範圍|找不到前往地圖/.test(track.rejected)) {
      const noGold = /金幣不足/.test(track.rejected);
      return { code: noGold ? 'no-gold' : 'bad-dest', deterministic: true, resourceShortage: noGold, reason: track.rejected };
    }
    if (/傳點未切圖|portal-enter-fail/.test(track.rejected)) {
      return { code: 'portal-enter-fail', portalFail: true, reason: track.rejected };
    }
    return fail('rejected', track.rejected);
  }
  const moving = !!active(c.groupHuntStage);
  const stamp = c.updatedAt || now;
  if (stamp === track.watch?.stamp) return null;
  const sig = c.mapId != null && c.x > 0 && c.y > 0 ? [c.mapId, c.x, c.y].join('/') : '';
  if (!track.watch) {
    track.watch = { since: now, movedAt: now, progressAt: now, map: c.mapId,
      best: Infinity, last: sig, samples: [], visited: new Set(), sawMoving: false, endedAt: 0 };
  }
  const w = track.watch;
  // Guard against backward system wall-clock jumps stalling elapsed timers
  if (w.since > now) w.since = now;
  if (w.movedAt > now) w.movedAt = now;
  if (w.progressAt > now) w.progressAt = now;
  if (w.endedAt > now) w.endedAt = now;
  w.stamp = stamp;
  if (moving) {
    if (pos.matches) w.claimed = true;
    w.sawMoving = true;
    w.endedAt = 0;
  } else if (w.sawMoving || pos.arrival) {
    if (!w.endedAt) w.endedAt = now;
    if (now - w.endedAt >= 6500) return fail('interrupted', '移動已中斷，仍未到達指定範圍');
  } else {
    const isRemote = !!(c.remoteNodeId || String(c.charKey || '').startsWith('remote:'));
    const startGraceMs = isRemote ? 35000 : 22000;
    const startDeadline = track.ackAt > 0
      ? Math.max(track.dueAt + startGraceMs, track.ackAt + 15000)
      : (track.dueAt + startGraceMs);
    if (now >= startDeadline) return fail('no-start', '派發後未收到移動或抵達回報');
  }
  if (!sig) return now - w.movedAt >= 45000 ? fail('position-missing', '持續缺少地圖或座標回報') : null;
  if (w.map !== c.mapId || (pos.distance != null && pos.distance < w.best)) {
    // Track repeated portal-bounce oscillations (Map A <-> Map B) so they cannot reset progress for 7 minutes
    if (w.map != null && c.mapId != null && w.map !== c.mapId) {
      const pairKey = `${w.map}->${c.mapId}`;
      if (!Array.isArray(w.mapTransitions)) w.mapTransitions = [];
      w.mapTransitions = w.mapTransitions.filter(tr => (now - tr.at) <= 90000);
      w.mapTransitions.push({ pair: pairKey, at: now });
      const samePairCnt = w.mapTransitions.filter(tr => tr.pair === pairKey).length;
      if (samePairCnt >= 3) {
        return { code: 'portal-loop', reason: `傳送門反覆來回跳動（圖${w.map}↔圖${c.mapId}），無法抵達目的地`, portalFail: true };
      }
    }
    w.progressAt = now;
    w.best = pos.distance ?? Infinity;
    w.map = c.mapId;
    w.samples = [];
    w.visited.clear();
    w.visited.add(sig);
    w.detouring = false;
  }
  if (sig !== w.last) {
    w.movedAt = now;
    w.last = sig;
    w.samples.push({ sig, x: c.x, y: c.y, at: now, fresh: !w.visited.has(sig) });
    w.visited.add(sig);
    if (w.visited.size > 256) w.visited.delete(w.visited.values().next().value);
    if (w.samples.length > 32) w.samples.shift();
  }
  const limit = /warp|settle|reviv/.test(c.groupHuntStage) ? 35000 : 15000;
  if (moving && now - w.movedAt >= limit) return fail('stationary', '移動中座標持續未變');
  if (now - w.progressAt >= 26000 && w.samples.length >= 6 &&
      new Set(w.samples.map(p => p.sig)).size <= Math.min(8, w.samples.length / 2)) {
    return fail('loop', '反覆經過相同座標，沒有接近目標');
  }
  if (now - w.since >= 420000) return fail('timeout', '跨圖或步行逾時');
  if (pos.distance != null && now - w.progressAt >= 90000) {
    if (!moving || !advancingAroundObstacle(w, now)) return fail('no-progress', '長時間未接近目標座標');
    w.detouring = true;
  }
  return null;
}

// An idle hunter is not necessarily stuck. Only act on an explicit navigation
// fault or walking without displacement or combat progress. Standing is valid.
function inspectHunt(track, c, now) {
  const faulty = /卡點|卡死|受阻|尋路失敗|無法抵達/.test(c.autoMessage || '');
  if ((!faulty && !c.walking) || !c.x || !c.y || c.zoneKind === 'safe' || held(c)) {
    track.idleProbe = null;
    return null;
  }
  const sig = [c.mapId, c.x, c.y, c.killsSession, c.expGainSession, c.autoLootCount].join('/');
  if (track.idleProbe?.sig !== sig) track.idleProbe = { sig, at: now, stamp: c.updatedAt };
  const p = track.idleProbe;
  if (now - p.at < 30000 || (p.stamp && p.stamp === c.updatedAt)) return null;
  return { code: 'hunt-stalled', reason: '掛機尋路異常，持續原地且無戰鬥進展' };
}

const hasValidBackup = (b) => !!(b && b.enabled && (b.mapId !== null || (Number(b.teleportId) || 0) > 0));
function recovery(track, profile, failure, limit, now) {
  track.watch = null;
  track.idleProbe = null;
  track.consecutiveFails++;
  track.recoveryAttempts = (track.recoveryAttempts || 0) + 1;
  track.diagnosis = failure.reason;
  track.lastDriftReason = failure.reason;
  track.returningSince = 0;
  track.autoAttempts = 0;
  track.returnAt = 0;
  track.recovering = false;
  if (failure?.permanent) {
    track.stage = 'blocked';
    track.restedAt = now;
    track.restReason = failure.reason || '觸發安全熔斷，已停止返場';
    track.diagnosis = track.restReason;
    return 'blocked';
  }
  if (failure?.deterministic) {
    if (!failure.resourceShortage && track.activeSlot !== 'backup' && hasValidBackup(profile?.backup)) {
      track.activeSlot = 'backup';
      track.cmdId = '';
      track.switchedToBackupAt = now;
      track.freeHuntUntil = 0;
      track.freeHuntStartedAt = 0;
      track.freeHuntReason = '';
      track.landingMap = null;
      track.everAtSpot = false;
      track.failoverCount = (track.failoverCount || 0) + 1;
      track.returnTimes = [];
      track.consecutiveFails = 0;
      track.diagnosis = failure.reason + '，防虧損立即改往備用點';
      track.recovering = true;
      track.stage = 'boot-wait';
      track.returnAt = now + 3500;
      return 'fallback';
    }
    track.stage = 'blocked';
    track.restedAt = now;
    track.restReason = failure.reason + '（防虧損已立即停止重試，請補充資源或調整目的地）';
    track.diagnosis = track.restReason;
    return 'blocked';
  }
  if (track.consecutiveFails >= limit) {
    if (track.activeSlot !== 'backup' && profile.onLimitAction === 'fallback' && hasValidBackup(profile?.backup)) {
      track.activeSlot = 'backup';
      track.cmdId = '';
      track.switchedToBackupAt = now;
      track.freeHuntUntil = 0;
      track.freeHuntStartedAt = 0;
      track.freeHuntReason = '';
      track.landingMap = null;
      track.everAtSpot = false;
      track.failoverCount++;
      track.returnTimes = [];
      track.consecutiveFails = 0;
      track.diagnosis += '，改往備用點';
    } else {
      track.stage = 'blocked';
      track.restedAt = now;
      track.restReason = failure.reason + '，連續失敗達上限，請檢查目的地、資源或路徑後再啟動';
      track.diagnosis = track.restReason;
      return 'blocked';
    }
  }
  track.recovering = true;
  track.stage = track.everAtSpot ? 'waiting-return' : 'boot-wait';
  track.returnAt = now + Math.min(45000, Math.round(5000 * 1.75 ** Math.max(0, track.consecutiveFails - 1)));
  return track.consecutiveFails ? 'retry' : 'fallback';
}

function remoteChanges(profiles, removed) {
  const groups = new Map();
  const group = key => {
    const nodeId = /^remote:([^:]+):.+$/.exec(key)?.[1];
    if (!nodeId) return null;
    if (!groups.has(nodeId)) groups.set(nodeId, { spots: {}, removals: [] });
    return groups.get(nodeId);
  };
  for (const profile of profiles) {
    const host = group(profile.charKey);
    if (host) host.spots[profile.charKey] = profile;
  }
  for (const key of removed) group(key)?.removals.push(key);
  return groups;
}

const LAS_BACKUP_ROUTE_MAPS = new Set([
  450, 451, 452, 453, 454, 455, 456, 457,
  460, 461, 462, 463, 464, 465, 466, 467, 468,
  470, 471, 472, 473, 474, 475, 476, 477, 478,
  490, 491, 492, 493, 494, 495, 496,
  530, 531, 532, 533, 534, 536
]);

const ENROUTE_DEATH_REST_SEC = 60;
const ROUTE_POLICIES = Object.freeze(['retry-3-pause', 'retry-2-switch', 'switch-on-1']);
const normalizeRoutePolicy = (v) => ROUTE_POLICIES.includes(String(v || '').trim()) ? String(v).trim() : 'retry-2-switch';
const OUM_BACKUP_ROUTE_MAPS = new Set([309, 310, 320, 400, 401]);
const ANT_CAVE_MAPS = new Set([43, 44, 45, 46, 47, 48, 49, 50, 51]);
const isToiMap = m => Number.isInteger(m) && m >= 101 && m <= 200;

function mergeAvoidZones(prev, zone) {
  const list = Array.isArray(prev) ? prev.filter(z => z && Number.isInteger(z.mapId) && z.x > 0 && z.y > 0) : [];
  if (!zone || !Number.isInteger(zone.mapId) || !(zone.x > 0) || !(zone.y > 0)) return list.slice(-4);
  const exists = list.some(z => z.mapId === zone.mapId && Math.max(Math.abs(z.x - zone.x), Math.abs(z.y - zone.y)) <= 6);
  if (!exists) list.push({ mapId: zone.mapId, x: zone.x, y: zone.y, radius: Math.max(6, Math.min(24, Math.round(Number(zone.radius) || 14))) });
  return list.slice(-4);
}

function recordDeath(track, profile, now, opts = {}) {
  const windowMs = Math.max(60000, Math.min(3600000, Number(opts?.windowMs) || 600000));
  const policy = normalizeRoutePolicy(opts?.routePolicy ?? profile?.routePolicy);
  const kind = opts?.kind === 'town-recall' ? 'town-recall' : 'death';
  const evLbl = kind === 'town-recall' ? '回村' : '陣亡';
  const destMapId = opts?.destMapId != null && Number.isFinite(Number(opts.destMapId)) ? Math.round(Number(opts.destMapId)) : null;
  const destX = opts?.destX != null && Number.isFinite(Number(opts.destX)) && Number(opts.destX) > 0 ? Math.round(Number(opts.destX)) : null;
  const destY = opts?.destY != null && Number.isFinite(Number(opts.destY)) && Number(opts.destY) > 0 ? Math.round(Number(opts.destY)) : null;
  const arriveRadius = Math.max(1, Math.min(20, Math.round(Number(opts?.arriveRadius) || 2)));
  const deathMapId = opts?.deathMapId != null && Number.isFinite(Number(opts.deathMapId)) ? Math.round(Number(opts.deathMapId)) : null;
  const deathX = opts?.deathX != null && Number.isFinite(Number(opts.deathX)) && Number(opts.deathX) > 0 ? Math.round(Number(opts.deathX)) : null;
  const deathY = opts?.deathY != null && Number.isFinite(Number(opts.deathY)) && Number(opts.deathY) > 0 ? Math.round(Number(opts.deathY)) : null;
  const lastWarpId = opts?.lastWarpId != null && Number.isFinite(Number(opts.lastWarpId)) && Number(opts.lastWarpId) > 0 ? Math.round(Number(opts.lastWarpId)) : 0;
  const sameMapFarFromDest = destMapId != null && deathMapId === destMapId && destX != null && destY != null &&
    deathX != null && deathY != null && Math.max(Math.abs(deathX - destX), Math.abs(deathY - destY)) > Math.max(3, arriveRadius);
  const enRoute = opts?.enRoute !== undefined
    ? !!opts.enRoute
    : (kind === 'town-recall' || travelling(track.stage) || (destMapId != null && deathMapId != null && deathMapId !== destMapId) || sameMapFarFromDest);
  const onBackup = track.activeSlot === 'backup' || track.onBackupRoute === true;
  track.lastDeathAt = now;
  track.rejected = '';

  // On backup/alternative route or backup spot: 1 death/recall -> immediate hard stop.
  if (onBackup) {
    track.watch = null;
    track.idleProbe = null;
    track.returningSince = 0;
    track.autoAttempts = 0;
    track.returnAt = 0;
    track.recovering = false;
    track.deathRestMode = '';
    track.stage = 'blocked';
    track.restedAt = now;
    track.restReason = `備用路線${evLbl} 1 次，已自動熔斷停止送死`;
    track.diagnosis = track.restReason;
    return { action: 'blocked', policy, kind, count: 1, enRoute, onBackup: true, reason: track.restReason };
  }

  const list = Array.isArray(track.deathTimes)
    ? track.deathTimes.filter(ts => Number.isFinite(ts) && (now - ts) < windowMs)
    : [];
  list.push(now);
  track.deathTimes = list;
  track.consecutiveDeaths = (track.consecutiveDeaths || 0) + 1;
  const count = Math.max(list.length, track.consecutiveDeaths);
  const limit = policy === 'retry-3-pause' ? 3 : (policy === 'switch-on-1' ? 1 : 2);

  // Below threshold: stay on primary route (rest 60s when en-route, or 10s when at-spot).
  if (count < limit) {
    track.watch = null;
    track.idleProbe = null;
    track.returningSince = 0;
    track.autoAttempts = 0;
    track.recovering = false;
    if (enRoute) {
      const restSec = Math.max(10, Math.min(600, Math.round(Number(opts?.restSec) || ENROUTE_DEATH_REST_SEC)));
      track.deathRestMode = 'enroute-rest';
      track.diagnosis = `前往練功點路上${evLbl}第 ${count}/${limit} 次，回城休息 ${restSec} 秒後原路重試`;
      return { action: 'revive', policy, kind, count, limit, enRoute: true, backoffSec: restSec, onBackup: false, reason: track.diagnosis };
    }
    track.deathRestMode = '';
    track.diagnosis = `主路線${evLbl}第 ${count}/${limit} 次，復活回血後再試一次`;
    return { action: 'revive', policy, kind, count, limit, enRoute: false, backoffSec: 10, onBackup: false, reason: track.diagnosis };
  }

  // Reached threshold -> clear active travel watch/timers.
  track.watch = null;
  track.idleProbe = null;
  track.returningSince = 0;
  track.autoAttempts = 0;
  track.returnAt = 0;
  track.recovering = false;

  // Policy 1 ('retry-3-pause'): retry primary up to 3 times, then pause (never switch route).
  if (policy === 'retry-3-pause') {
    track.deathRestMode = '';
    track.stage = 'blocked';
    track.restedAt = now;
    track.restReason = `原路連續死亡／回村達 ${limit} 次上限，已自動暫停練功`;
    track.diagnosis = track.restReason;
    return { action: 'blocked', policy, kind, count, limit, enRoute, onBackup: false, reason: track.restReason };
  }

  // Policy 2 ('retry-2-switch') & Policy 3 ('switch-on-1'): switch to alternative path or backup spot; otherwise stop.
  const triggerTag = policy === 'switch-on-1' ? `${evLbl} 1 次` : `連續${evLbl} ${count} 次`;
  const activateAltRoute = (routeKind, reason, extra = {}) => {
    track.onBackupRoute = true;
    track.consecutiveDeaths = 0;
    track.deathTimes = [];
    track.consecutiveFails = 0;
    track.deathRestMode = 'alt-route';
    track.diagnosis = reason;
    return { action: 'backup-route', policy, kind, routeKind, count, limit, enRoute, backoffSec: 12, ...extra, reason };
  };

  // 1) LAS cross-map alternative route
  const hasLasBackupRoute = destMapId != null && deathMapId != null && deathMapId !== destMapId &&
    LAS_BACKUP_ROUTE_MAPS.has(destMapId) && LAS_BACKUP_ROUTE_MAPS.has(deathMapId);
  if (hasLasBackupRoute) {
    const prevAvoidLas = Array.isArray(track.avoidLasMaps) ? track.avoidLasMaps : [];
    const prevAvoid = Array.isArray(track.avoidMaps) ? track.avoidMaps : [];
    track.avoidLasMaps = [...new Set([...prevAvoidLas, deathMapId])];
    track.avoidMaps = [...new Set([...prevAvoid, deathMapId])];
    return activateAltRoute(
      'las',
      `主路線${triggerTag}（圖${deathMapId}），改走替代跨圖路線（替代路線再死/回村 1 次即停止）`,
      { avoidLasMaps: track.avoidLasMaps, avoidMaps: track.avoidMaps }
    );
  }

  // 2) OUM cross-map alternative route (400/401 vs 309/320)
  const hasOumBackupRoute = destMapId === 310 && deathMapId != null && deathMapId !== 310 &&
    OUM_BACKUP_ROUTE_MAPS.has(deathMapId);
  if (hasOumBackupRoute) {
    const prevAvoid = Array.isArray(track.avoidMaps) ? track.avoidMaps : [];
    track.avoidMaps = [...new Set([...prevAvoid, deathMapId])];
    return activateAltRoute(
      'oum',
      `前往歐姆地監主路線${triggerTag}（圖${deathMapId}），改走替代路線（替代路線再死/回村 1 次即停止）`,
      { avoidMaps: track.avoidMaps }
    );
  }

  // 3) Cavern 400 cross-map alternative route (450 portal vs direct 137)
  const hasCav400BackupRoute = destMapId === 400 && deathMapId === 450;
  if (hasCav400BackupRoute) {
    const prevAvoid = Array.isArray(track.avoidMaps) ? track.avoidMaps : [];
    track.avoidMaps = [...new Set([...prevAvoid, 450])];
    return activateAltRoute(
      'cav400',
      `經拉門前往大洞穴${triggerTag}（圖450），改走隱遁者村莊替代路線（替代路線再死/回村 1 次即停止）`,
      { avoidMaps: track.avoidMaps }
    );
  }

  // 4) TOI cross-floor alternative route (skip lethal intermediate floor)
  const hasToiBackupRoute = destMapId != null && deathMapId != null && deathMapId !== destMapId &&
    isToiMap(destMapId) && isToiMap(deathMapId);
  if (hasToiBackupRoute) {
    const prevAvoid = Array.isArray(track.avoidMaps) ? track.avoidMaps : [];
    track.avoidMaps = [...new Set([...prevAvoid, deathMapId])];
    return activateAltRoute(
      'toi',
      `傲慢之塔跨層主路線${triggerTag}（${deathMapId - 100}F），改走替代樓層路線（替代路線再死/回村 1 次即停止）`,
      { avoidMaps: track.avoidMaps }
    );
  }

  // 5) Ant cave desert approach alternative route
  const hasAntBackupRoute = destMapId != null && ANT_CAVE_MAPS.has(destMapId) && deathMapId === 4;
  if (hasAntBackupRoute) {
    if (deathX != null && deathY != null) {
      track.avoidDeathZones = mergeAvoidZones(track.avoidDeathZones, { mapId: 4, x: deathX, y: deathY, radius: 14 });
    }
    if (lastWarpId > 0) {
      const prevWarps = Array.isArray(track.avoidWarpIds) ? track.avoidWarpIds : [];
      track.avoidWarpIds = [...new Set([...prevWarps, lastWarpId])];
    }
    return activateAltRoute(
      'ant',
      `前往巨蟻洞沙漠主路線${triggerTag}，改用替代傳送點與繞行路徑（替代路線再死/回村 1 次即停止）`,
      { avoidDeathZones: track.avoidDeathZones || [], avoidWarpIds: track.avoidWarpIds || [] }
    );
  }

  // 6) Same-map / general en-route alternative route (alternative warp + A* death-zone detour)
  const canSameMapDetour = enRoute && deathMapId != null && (
    (deathX != null && deathY != null && (destMapId !== deathMapId || sameMapFarFromDest)) ||
    (lastWarpId > 0 && destMapId === deathMapId && destX != null && destY != null)
  );
  if (canSameMapDetour) {
    if (deathX != null && deathY != null) {
      track.avoidDeathZones = mergeAvoidZones(track.avoidDeathZones, { mapId: deathMapId, x: deathX, y: deathY, radius: 14 });
    }
    if (lastWarpId > 0) {
      const prevWarps = Array.isArray(track.avoidWarpIds) ? track.avoidWarpIds : [];
      track.avoidWarpIds = [...new Set([...prevWarps, lastWarpId])];
    }
    const locTag = (deathX != null && deathY != null) ? `（圖${deathMapId} ${deathX},${deathY}）` : `（圖${deathMapId}）`;
    return activateAltRoute(
      'detour',
      `前往練功點主路徑${triggerTag}${locTag}，改走替代路徑繞行（替代路線再死/回村 1 次即停止）`,
      { avoidDeathZones: track.avoidDeathZones || [], avoidWarpIds: track.avoidWarpIds || [] }
    );
  }

  // 7) Backup training spot fallback
  if (track.activeSlot !== 'backup' && hasValidBackup(profile?.backup)) {
    track.activeSlot = 'backup';
    track.cmdId = '';
    track.switchedToBackupAt = now;
    track.onBackupRoute = true;
    track.freeHuntUntil = 0;
    track.freeHuntStartedAt = 0;
    track.freeHuntReason = '';
    track.landingMap = null;
    track.everAtSpot = false;
    track.failoverCount = (track.failoverCount || 0) + 1;
    track.consecutiveDeaths = 0;
    track.deathTimes = [];
    track.consecutiveFails = 0;
    track.deathRestMode = 'alt-route';
    track.diagnosis = `主路線${triggerTag}，改往備用點（備用路線再死/回村 1 次即停止）`;
    return { action: 'fallback', policy, kind, count, limit, enRoute, backoffSec: 12, reason: track.diagnosis };
  }

  track.deathRestMode = '';
  track.stage = 'blocked';
  track.restedAt = now;
  track.restReason = `主路線${triggerTag}且無備用路線，已自動熔斷停止送死`;
  track.diagnosis = track.restReason;
  return { action: 'blocked', policy, kind, count, limit, enRoute, onBackup: false, reason: track.restReason };
}

// Detect rapid repeated loss setbacks (e.g., low-HP emergency recalls / town-flees
// within 10 minutes) so characters auto-failover or rest instead of burning gold/EXP/scrolls.
function recordLossSpiral(track, profile, now, opts = {}) {
  const windowMs = Math.max(60000, Math.min(3600000, Number(opts?.windowMs) || 600000));
  const threshold = Math.max(2, Math.min(10, Math.round(Number(opts?.threshold) || 3)));
  const reasonTag = String(opts?.reason || '快速失利回城').slice(0, 64);
  const list = Array.isArray(track.lossSpiralTimes)
    ? track.lossSpiralTimes.filter(ts => Number.isFinite(ts) && (now - ts) < windowMs)
    : [];
  list.push(now);
  track.lossSpiralTimes = list;
  if (list.length < threshold) return { triggered: false, count: list.length, threshold };
  track.lossSpiralTimes = [];
  if (track.activeSlot !== 'backup' && hasValidBackup(profile?.backup)) {
    track.activeSlot = 'backup';
    track.cmdId = '';
    track.switchedToBackupAt = now;
    track.freeHuntUntil = 0;
    track.freeHuntStartedAt = 0;
    track.freeHuntReason = '';
    track.landingMap = null;
    track.everAtSpot = false;
    track.returnTimes = [];
    track.consecutiveFails = 0;
    track.failoverCount = (track.failoverCount || 0) + 1;
    track.lastDriftReason = `🛡 防虧損熔斷：10分鐘內連續失利 ${threshold} 次（${reasonTag}），自動切往備用點「${profile.backup.spotName || '備用點'}」`;
    track.diagnosis = track.lastDriftReason;
    track.stage = 'boot-wait';
    track.returnAt = now + 4000;
    return { triggered: true, action: 'fallback', count: threshold, reason: track.lastDriftReason };
  }
  track.stage = 'resting';
  track.restedAt = now;
  track.restReason = `🛡 防虧損休整：10分鐘內連續失利 ${threshold} 次（${reasonTag}），已暫停返場避免持續耗水／耗金／掉經`;
  track.diagnosis = track.restReason;
  return { triggered: true, action: 'rest', count: threshold, reason: track.restReason };
}

module.exports = {
  travelling, active, busy, held, autoOn, position, beginTrip, suspend, otherTrip,
  tripCancellation, inspectTrip, inspectHunt, recovery, recordDeath, recordRouteSetback: recordDeath,
  recordLossSpiral,
  ENROUTE_DEATH_REST_SEC, ROUTE_POLICIES, normalizeRoutePolicy,
  LAS_BACKUP_ROUTE_MAPS, OUM_BACKUP_ROUTE_MAPS, ANT_CAVE_MAPS, isToiMap,
  remoteChanges
};
