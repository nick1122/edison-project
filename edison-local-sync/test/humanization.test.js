'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { once } = require('node:events');
const { startServer } = require('../server');

async function startTestServer(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'edison-human-'));
  const prevDir = process.env.EDISON_SYNC_DATA_DIR;
  process.env.EDISON_SYNC_DATA_DIR = dir;
  const instance = startServer({
    host: '127.0.0.1',
    port: 0,
    dataDir: dir,
    quiet: true,
    disableExternalIpProbe: true,
    disableAutoBackup: true
  });
  await once(instance.server, 'listening');
  const addr = instance.server.address();
  const baseUrl = `http://127.0.0.1:${addr.port}`;
  t.after(async () => {
    if (instance?.server?.listening) await new Promise(resolve => instance.shutdown(resolve));
    if (prevDir == null) delete process.env.EDISON_SYNC_DATA_DIR;
    else process.env.EDISON_SYNC_DATA_DIR = prevDir;
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch (_) {}
  });
  const api = async (ep, body, method = body !== undefined ? 'POST' : 'GET') => {
    const res = await fetch(`${baseUrl}/api/monitor/${ep}`, {
      method,
      headers: { 'Content-Type': 'application/json', 'X-Edison-Token': instance.keys.token },
      body: body !== undefined ? JSON.stringify(body) : undefined
    });
    return res.json();
  };
  return { instance, api };
}

test('master humanization enforces same-IP spacing, window-switch pauses, anti-stack & patrol diversity', async t => {
  const { api } = await startTestServer(t);
  const save = await api('human-profile', {
    profile: 'natural',
    policy: {
      strictSameIp: true,
      antiStackCoords: true,
      antiStackRadius: 2,
      windowSwitchPause: true,
      behaviorDiversity: true,
      circadianDrift: true,
      humanizeAutoLoops: true,
      humanAutoBreakOn: true,
      humanThresholdDriftOn: true,
      humanPostKillJitterOn: true,
      humanCombatOn: true,
      humanFormationOn: true
    }
  });
  assert.equal(save.ok, true);
  assert.equal(save.humanProfile.policy.windowSwitchPause, true);
  assert.equal(save.humanProfile.policy.behaviorDiversity, true);
  assert.ok(save.humanProfile.ultradianMult >= 0.90 && save.humanProfile.ultradianMult <= 1.10);
  assert.ok(save.humanProfile.effectiveTempoMult >= 0.84 && save.humanProfile.effectiveTempoMult <= 1.22);

  // Register 6 characters sharing the exact same public exit IP
  for (let i = 1; i <= 6; i++) {
    const r = await api('report', {
      server: 's2', charId: 100 + i, tabId: `tab${i}`, charName: `號${i}`,
      controlCapable: true, inWorld: true, mapId: 8, x: 50 + i, y: 50, hp: 100, maxHp: 100,
      publicIp: '203.0.113.10',
      squadHumanProfile: 'natural',
      humanAutoBreakOn: true,
      humanThresholdDriftOn: true,
      humanPostKillJitterOn: true,
      squadHumanCombatOn: true,
      squadHumanFormationOn: true
    });
    assert.equal(r.ok, true);
  }

  const snap0 = await api('snapshot');
  assert.equal(snap0.humanProfile.syncedCount, 6);
  assert.equal(snap0.humanProfile.mismatchedCount, 0);

  // Dispatch group-hunt across all 6 chars on the same exit IP
  const disp = await api('control', {
    action: 'group-hunt',
    targets: 'all',
    payload: { mapId: 8, x: 120, y: 120, spotName: '測試點', autoMode: 'edison', patrolRadius: 16, arriveRadius: 2 }
  });
  assert.equal(disp.ok, true);
  assert.equal(disp.dispatchedCount, 6);
  assert.ok(disp.wavePausesCount >= 1, 'expected at least 1 window-switch/attention wave pause for 6 chars');

  // Verify strict monotonic same-IP separation (>= 850ms for natural profile)
  const sortedDelays = disp.dispatched.map(d => d.delayMs).sort((a, b) => a - b);
  for (let i = 1; i < sortedDelays.length; i++) {
    const gap = sortedDelays[i] - sortedDelays[i - 1];
    assert.ok(gap >= 800, `same-IP gap too narrow between slot ${i - 1} and ${i}: ${gap}ms (${sortedDelays.join(',')})`);
  }

  // Verify queued commands have organic anti-stack spread (not all hitting identical 120,120)
  const coords = new Set();
  for (let i = 1; i <= 6; i++) {
    const rep = await api('report', {
      server: 's2', charId: 100 + i, tabId: `tab${i}`, charName: `號${i}`,
      controlCapable: true, inWorld: true, mapId: 8, x: 50 + i, y: 50, hp: 100, maxHp: 100,
      publicIp: '203.0.113.10'
    });
    const ghCmd = (rep.commands || []).find(c => c.action === 'group-hunt');
    assert.ok(ghCmd, `tab${i} should receive group-hunt`);
    coords.add(`${ghCmd.payload.x},${ghCmd.payload.y}`);
  }
  assert.ok(coords.size >= 5, `expected anti-stack spread across >=5 unique tiles, got ${coords.size}`);

  // Verify audit recorded wavePausesApplied and antiStackApplied
  const snap1 = await api('snapshot');
  assert.ok(snap1.humanProfile.audit.wavePausesApplied >= 1);
  assert.ok(snap1.humanProfile.audit.antiStackApplied >= 4);
});

test('multi-step lead anti-correlation and 5-switch client drift detection', async t => {
  const { api } = await startTestServer(t);
  await api('human-profile', {
    profile: 'natural',
    policy: {
      strictSameIp: true,
      humanCombatOn: true,
      humanFormationOn: true,
      humanAutoBreakOn: true,
      humanThresholdDriftOn: true,
      humanPostKillJitterOn: true
    }
  });

  // 4 accounts: tab4 has combat=false (drift on 4th sub-switch!)
  for (let i = 1; i <= 4; i++) {
    await api('report', {
      server: 's2', charId: 200 + i, tabId: `lead${i}`, charName: `領${i}`,
      controlCapable: true, inWorld: true, mapId: 8, x: 40 + i, y: 40, hp: 100, maxHp: 100,
      publicIp: `198.51.100.${i}`,
      squadHumanProfile: 'natural',
      humanAutoBreakOn: true,
      humanThresholdDriftOn: true,
      humanPostKillJitterOn: true,
      squadHumanCombatOn: i !== 4,
      squadHumanFormationOn: true
    });
  }

  const snap = await api('snapshot');
  assert.equal(snap.humanProfile.syncedCount, 3, '3 chars should be fully synced');
  assert.equal(snap.humanProfile.mismatchedCount, 1, 'tab4 with squadHumanCombatOn=false must be flagged as drifted');
  assert.deepEqual(snap.humanProfile.mismatchedNames, ['領4']);

  // Consecutive dispatches should not repeat the same lead tab back-to-back
  let prevLead = '';
  for (let round = 0; round < 5; round++) {
    const r = await api('control', { action: 'squad-ping', targets: 'all', payload: { sentAt: Date.now() } });
    assert.equal(r.ok, true);
    const lead = r.dispatched[0]?.tabId;
    assert.ok(lead);
    if (prevLead) assert.notEqual(lead, prevLead, `lead tab repeated back-to-back on round ${round}: ${lead}`);
    prevLead = lead;
  }
});
