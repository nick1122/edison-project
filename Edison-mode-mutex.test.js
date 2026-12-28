'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const src = fs.readFileSync(path.join(__dirname, 'Edison修改器-latest.user.js'), 'utf8');

function extractBraceBlock(marker) {
  const idx = src.indexOf(marker);
  assert.ok(idx >= 0, 'Missing marker: ' + marker);
  let scan = idx + marker.length;
  // If marker ends with '(' (function or if header), skip balanced parentheses first so default `{}` params aren't mistaken for the body.
  if (marker.endsWith('(')) {
    let pDepth = 1;
    while (scan < src.length && pDepth > 0) {
      if (src[scan] === '(') pDepth++;
      else if (src[scan] === ')') pDepth--;
      scan++;
    }
  }
  const open = src.indexOf('{', scan);
  assert.ok(open >= 0, 'Missing opening brace after: ' + marker);
  let depth = 0;
  let inStr = null;
  let escaped = false;
  for (let i = open; i < src.length; i++) {
    const ch = src[i];
    if (inStr) {
      if (escaped) { escaped = false; continue; }
      if (ch === '\\') { escaped = true; continue; }
      if (ch === inStr) inStr = null;
      continue;
    }
    if (ch === "'" || ch === '"' || ch === '`') { inStr = ch; continue; }
    if (ch === '{') depth++;
    else if (ch === '}') {
      depth--;
      if (depth === 0) return src.slice(idx, i + 1);
    }
  }
  throw new Error('Unclosed block for: ' + marker);
}

test('manual takeover quick-pause system, hotkeys, trade hook, HUD controls and coordinator yield are wired', () => {
  assert.match(src, /manualKeyPauseOn:\s*true/);
  assert.match(src, /manualTradePauseOn:\s*true/);
  assert.match(src, /function stopAllAutomation\s*\(/);
  assert.match(src, /function manualTakeoverSet\s*\(/);
  assert.match(src, /function manualTakeoverResume\s*\(/);
  assert.match(src, /function manualTakeoverToggle\s*\(/);
  assert.match(src, /__r0\.__L1_onManualTradeOpen\s*=/);
  assert.match(src, /__r0\.__L1_manualTakeoverCtl\s*=/);

  // Trade window hook triggers manual takeover
  assert.match(src, /__edH\(conn,'tradeOpen'\)\.unshift\([\s\S]{0,180}__L1_onManualTradeOpen/);

  // Keyboard hotkeys: Pause, Alt+X, double-Esc, trusted WASD/Arrow without preventDefault on movement
  assert.match(src, /ev\.key==='Pause'/);
  assert.match(src, /else if\(k==='x'\)manualTakeoverToggle\('Alt\+X'\)/);
  assert.match(src, /ev\.key==='Escape'/);
  assert.match(src, /ev\.isTrusted&&!ev\.repeat&&__edMoveKeyCodes\.has\(ev\.code\)/);

  // HUD + Dock + System Settings Card controls + amber state
  assert.match(src, /id="l1-hud-takeover"/);
  assert.match(src, /id="l1-dock-pause-btn"/);
  assert.match(src, /id="l1-manual-takeover-card"/);
  assert.match(src, /id="s-manual-key-pause"/);
  assert.match(src, /id="s-manual-trade-pause"/);
  assert.match(src, /id="l1-mt-toggle-btn"/);
  assert.match(src, /'s-manual-key-pause':'manualKeyPauseOn','s-manual-trade-pause':'manualTradePauseOn'/);
  assert.match(src, /data-hud-mode="manual"/);

  // Manual AUTO re-enable auto-clears manualTakeover with grace window
  const setMyAutoFn = extractBraceBlock('function setMyAuto(');
  assert.match(setMyAutoFn, /manualTakeover\?\.active&&\(Date\.now\(\)-\(manualTakeover\.since\|\|0\)\)>=600/);
  const squadHookForMt = extractBraceBlock('__r0.__L1_squadOnGameAutoChange=');
  assert.match(squadHookForMt, /isOn&&typeof manualTakeover==='object'&&manualTakeover\?\.active&&\(Date\.now\(\)-\(manualTakeover\.since\|\|0\)\)>=600/);

  // Telemetry & remote control
  assert.match(src, /manualTakeover:\s*!!\(typeof manualTakeover==='object'&&manualTakeover\?\.active\)/);
  assert.match(src, /marketRunActive:\s*!!\(typeof marketRunActive==='function'&&marketRunActive\(\)\)/);
  assert.match(src, /newbieAutoActive:\s*!!\(typeof newbieAuto==='object'&&newbieAuto\?\.active\)/);
  assert.match(src, /if\(act==='manual-takeover'\)/);
  assert.match(src, /if\(manualTakeover\.active&&__isCoordDispatch&&__isAutoOrMoveAct\)/);
});

test('client mode transitions no longer leave zombie pkPause and enforce mutual exclusion', () => {
  const groupHuntStartFn = extractBraceBlock('function groupHuntStart(');
  assert.doesNotMatch(groupHuntStartFn, /\bpkPause\s*\(/);
  assert.match(groupHuntStartFn, /pkToggle\s*\(\s*false,\s*\{\s*manualStop:\s*true\s*\}\s*\)/);

  const groupFindStartFn = extractBraceBlock('function groupFindStart(');
  assert.doesNotMatch(groupFindStartFn, /\bpkPause\s*\(/);
  assert.match(groupFindStartFn, /pkToggle\s*\(\s*false,\s*\{\s*manualStop:\s*true\s*\}\s*\)/);

  const edisonAutoCmd = extractBraceBlock("if(act==='edison-auto')");
  assert.doesNotMatch(edisonAutoCmd, /\bpkPause\s*\(/);
  assert.match(edisonAutoCmd, /pkToggle\s*\(\s*false,\s*\{\s*manualStop:\s*true\s*\}\s*\)/);

  const townRecallCmd = extractBraceBlock("if(act==='town-recall')");
  assert.doesNotMatch(townRecallCmd, /\bpkPause\s*\(/);
  assert.match(townRecallCmd, /pkToggle\s*\(\s*false,\s*\{\s*manualStop:\s*true\s*\}\s*\)/);

  // Squad auto hook always stops Edison AUTO even when squad.active is false
  const squadHook = extractBraceBlock('__r0.__L1_squadOnGameAutoChange=');
  assert.match(squadHook, /if\(isOn&&myAutoOn\)/);

  // pathHuntArmOnManualAuto yields to active travel/takeover modes
  const armFn = extractBraceBlock('function pathHuntArmOnManualAuto(');
  assert.match(armFn, /manualTakeover\?\.active/);
  assert.match(armFn, /groupHunt\?\.active/);
  assert.match(armFn, /followChar\?\.active/);
  assert.match(armFn, /groupFind\?\.active/);
  assert.match(armFn, /autoParty\?\.active/);

  // pkToggle(true) stops conflicting modes
  const pkToggleFn = extractBraceBlock('function pkToggle(');
  assert.match(pkToggleFn, /followChar\?\.active/);
  assert.match(pkToggleFn, /groupFind\?\.active/);
  assert.match(pkToggleFn, /newbieAuto\?\.active/);

  // newbieAutoSetEnabled(true) stops conflicting modes
  const newbieEnableFn = extractBraceBlock('function newbieAutoSetEnabled(');
  assert.match(newbieEnableFn, /groupHunt\?\.active/);
  assert.match(newbieEnableFn, /followChar\?\.active/);
  assert.match(newbieEnableFn, /groupFind\?\.active/);
  assert.match(newbieEnableFn, /autoParty\?\.active/);

  // Confirmed PvP / Low-HP town escape clears active travel loops
  const pvpEscape = extractBraceBlock('function autoPvpEscapeOnConfirmedTp(');
  assert.match(pvpEscape, /groupHuntCancel/);
  assert.match(pvpEscape, /followCharCancel/);
  assert.match(pvpEscape, /groupFindCancel/);
  assert.match(pvpEscape, /autoPartyCancel/);

  const lowHpEscape = extractBraceBlock('function autoLowHpOnConfirmedTp(');
  assert.match(lowHpEscape, /groupHuntCancel/);
  assert.match(lowHpEscape, /followCharCancel/);
  assert.match(lowHpEscape, /groupFindCancel/);
  assert.match(lowHpEscape, /autoPartyCancel/);
});
