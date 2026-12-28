'use strict';

// Optional offline browser check. Run with Playwright and its Chromium installed.
// No saved browser context, real service, clipboard or game endpoint is used.
const { chromium } = require('playwright');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { join } = require('node:path');

async function check(page) {
  const $ = selector => page.locator(selector);
  const click = selector => $(selector).evaluate(el => el.click());
  const read = selector => $(selector).textContent();
  const setting = key => page.evaluate(k => window[Symbol.for('__w_rt_state_v1')].L1_MOD[k], key);
  const panel = $('#l1-mod-panel');
  const section = $('.l1-section[data-section="visual"]');
  const tab = $('.l1-tab[data-tab="visual"]');
  const expand = action => click('[data-section="visual"] [data-acc-act="'+action+'"]');
  const openSystem = async () => {
    await panel.waitFor({state:'attached'});
    if (await panel.evaluate(el => el.classList.contains('min'))) await click('#btn-min');
    await tab.click();
    await section.waitFor({state:'visible'});
  };
  await page.goto('https://edison.test/');
  await openSystem();

  for (const [width,height] of [[280,980],[236,720]]) {
    await page.setViewportSize({width:760,height});
    if (width === 236) await click('#l1-size');
    await expand('open');
    assert.equal(await section.locator('details[open]').count(),7);
    const pos = await panel.boundingBox();
    assert.equal(pos.width,width);
    assert.ok(pos.y+pos.height<=height);
    const overflow = await section.evaluate(sec => [sec,...sec.querySelectorAll('*')]
      .filter(el => el.clientWidth>3 && el.scrollWidth>el.clientWidth+2 && !['INPUT','SELECT'].includes(el.tagName))
      .map(el => el.id || el.className));
    assert.deepEqual(overflow,[]);
    await $('#l1-scroll-body').evaluate(el => el.scrollTo({top:el.scrollHeight,behavior:'instant'}));
    const last = await $('#l1-guard-ack').boundingBox();
    assert.ok(last.y+last.height<=height);
    await $('#l1-scroll-body').evaluate(el => el.scrollTo({top:0,behavior:'instant'}));
    console.log('Layout passed',width,height);
  }
  await page.setViewportSize({width:760,height:980});
  await click('#l1-size');
  await expand('close');
  assert.equal(await section.locator('details[open]').count(),0);
  const preset = async name => {
    const btn=$('#l1-sys-preset-'+name);
    await btn.click();
    assert.equal(await btn.getAttribute('aria-pressed'),'true');
  };
  await preset('pk');
  assert.equal(await setting('bgKeepPkOn'),true);
  await preset('cloud');
  assert.equal(await setting('bgKeepPkOn'),false);
  assert.equal(await setting('sysFreezeReloadOn'),true);
  await preset('multi');
  assert.equal(await setting('sysFreezeReloadOn'),false);
  await preset('solo');
  assert.equal(await setting('bgFgFps'),60);
  await click('#l1-sys-ov-perf');
  await click('#s-bg-boost');
  assert.match(await read('#l1-sys-mode-name'),/自訂/);
  assert.match(await read('#l1-sys-ov-perf-val'),/350ms/);
  await click('#l1-sys-ov-health');
  await $('#s-sys-mem-warn-mb').evaluate(el => {
    el.value='4100';
    el.dispatchEvent(new Event('change',{bubbles:true}));
  });
  assert.equal(await setting('sysMemWarnMb'),4096);
  await click('#l1-sys-clean-now');
  assert.match(await read('#l1-sys-health-feedback'),/已清理/);
  await click('#l1-sys-copy-report');
  await click('#l1-cam-card summary');
  await click('[data-chip-for="s-bow"][data-chip-val="14"]');
  await click('[data-chip-for="s-zoom"][data-chip-val="1.25"]');
  assert.equal(await setting('bowRange'),14);
  assert.equal(await setting('zoom'),1.25);
  await click('#l1-login-card summary');
  await click('#l1-login-pw-eye');
  assert.equal(await $('#s-login-password').getAttribute('type'),'text');
  await click('#l1-login-card summary');
  await $('#s-login-password[type=password]').waitFor({state:'attached'});
  await click('#l1-sys-ov-core');
  await click('#l1-core-copy');
  await click('#l1-sys-ov-sec');
  await click('#l1-privacy-audit-copy');
  const copies=await page.evaluate(() => window.reportCopies.map(t => JSON.parse(t)));
  assert.equal(copies.length,3);
  assert.ok(copies[0].health && copies[1].coreWatch && copies[2].privacy);
  assert.ok(!('health' in copies[1]) && !('privacy' in copies[1]) && !('server' in copies[1]));
  await click('#l1-core-scan-all');
  await $('#l1-core-scan-all:enabled').waitFor({state:'attached'});
  assert.match(await read('#l1-core-export-status'),/0\/5/);
  await click('#l1-check-history');
  assert.match(await read('#l1-recent-lines'),/全檢 0\/5/);
  await click('#l1-check-clear');
  assert.equal(await read('#l1-recent-lines'),'');
  assert.equal(await $('#l1-check-history').isDisabled(),true);
  await click('#l1-sys-apply-all-profs');
  await click('#l1-sys-apply-all-profs');
  assert.match(await read('#l1-sys-action-feedback'),/無需寫入/);

  await expand('open');
  for(const name of ['QA_A','QA_B']) {
    await $('#l1-prof-name-input').fill(name);
    await click('#l1-prof-create');
    assert.equal(await read('#l1-prof-active-name'),name);
    await preset(name==='QA_A'?'pk':'cloud');
  }
  await click('#l1-sys-apply-all-profs');
  assert.match(await read('#l1-sys-action-feedback'),/2 \/ 3/);
  await $('#l1-prof-select').selectOption('QA_A');
  assert.equal(await setting('bgTickMs'),100);
  await click('#l1-login-pw-eye');
  await $('#l1-prof-select').selectOption('QA_B');
  assert.equal(await $('#s-login-password').getAttribute('type'),'password');
  await click('#l1-sys-hot-update-now');
  assert.match(await read('#l1-sys-health-feedback'),/未就緒/);
  await click('#s-core-report-extras');
  await click('#l1-core-preview');
  const preview=await read('#l1-core-payload pre');
  assert.ok(JSON.parse(preview).privacy);
  await click('#l1-core-copy');
  assert.equal(await page.evaluate(()=>window.reportCopies.at(-1)),preview);
  const output=page.waitForEvent('download');
  await click('#l1-core-export-full-audit');
  const file=await output;
  const data=JSON.parse(fs.readFileSync(await file.path(),'utf8'));
  assert.equal(JSON.stringify(data,null,2),preview);
  assert.ok(data.health && data.guardWatch && data.privacy);
  assert.doesNotMatch(JSON.stringify(data),/QA_A|QA_B|acct|password|token|deviceId|browserTag/i);
  await click('#l1-lsync-now');
  assert.match(await read('#l1-lsync-status'),/權限/);
  await click('#l1-lsync-profiles-only');
  assert.match(await read('#l1-lsync-status'),/權限/);
  await click('#l1-lsync-cfg-toggle');
  await $('#s-lsync-token').fill('a'.repeat(64));
  await click('#l1-lsync-save-cfg');
  assert.match(await read('#l1-lsync-status'),/未將手填金鑰寫入網站/);
  assert.equal(await $('#s-lsync-token').inputValue(),'');
  assert.equal(await page.evaluate(()=>Object.values(localStorage).some(value=>value.includes('a'.repeat(64)))),false);
  await expand('close');
  await click('#l1-sys-ov-health');
  // The browser queues <details> toggle events as separate tasks.
  await page.waitForFunction(() => Object.keys(sessionStorage).some(k =>
    k.startsWith('__sc_open_') && sessionStorage[k]==='["l1-sys-health-box"]'));
  await page.reload();
  await openSystem();
  assert.equal(await section.locator('details[open]').count(),1);
  assert.ok(await $('#l1-sys-health-box').evaluate(el => el.open));
  assert.equal(await setting('sysMuteMode'),'all');

  await expand('open');
  assert.equal(await $('#s-core-report-extras').isChecked(),false);
  await click('#l1-privacy-preview');
  const privatePreview=await read('#l1-privacy-payload pre');
  assert.ok(JSON.parse(privatePreview).privacy);
  await click('#l1-privacy-audit-copy');
  assert.equal(await page.evaluate(()=>window.reportCopies.at(-1)),privatePreview);
  await click('#l1-lsync-cfg-toggle');
  await $('#s-lsync-token').fill('synthetic-unsaved');
  await click('#s-core-report-extras');
  await click('#l1-core-preview');
  assert.equal(await read('#l1-privacy-payload pre'),'');
  await click('#l1-login-pw-eye');
  assert.equal(await $('#s-login-password').getAttribute('type'),'text');
  await click('#l1-privacy-mask');
  assert.equal(await $('#s-login-password').getAttribute('type'),'password');
  const masked = async () => {
    assert.equal(await $('#l1-sys-screen-mask').getAttribute('aria-pressed'),'true');
    assert.equal(await $('#s-core-report-extras').isDisabled(),true);
    assert.equal(await $('#s-core-report-extras').isChecked(),false);
    for(const id of ['l1-prof-active-name','l1-prof-select','s-login-password','s-privacy-virtual-profile',
      'l1-core-export','l1-core-watch-bundle','l1-privacy-copy-hw','l1-diag-export','l1-guard-export',
      'l1-core-ver-live','l1-sys-copy-report','l1-privacy-audit-copy','l1-privacy-preview',
      'l1-proto-copy','l1-core-watch-copy','s-privacy-isolate-mode','s-privacy-hw-mode']){
      assert.equal(await $('#'+id).count(),1,id);
      assert.equal(await $('#'+id).isVisible(),false,id);
    }
  };
  await masked();
  assert.equal(await read('#l1-core-payload pre'),'');
  assert.equal(await $('#s-lsync-token').inputValue(),'');
  assert.equal(await $('#s-login-password').evaluate(el=>!!el.closest('[inert]')),true);
  const nBefore=await page.evaluate(()=>window.reportCopies.length);
  await click('#l1-privacy-audit-copy');
  await click('#l1-sys-copy-report');
  await click('#l1-login-pw-eye');
  assert.equal(await $('#s-login-password').getAttribute('type'),'password');
  assert.equal(await page.evaluate(()=>window.reportCopies.length),nBefore);
  await click('#l1-core-copy');
  const minimal=await page.evaluate(()=>JSON.parse(window.reportCopies.at(-1)));
  assert.ok(minimal.coreWatch && minimal.guardWatch);
  assert.doesNotMatch(JSON.stringify(minimal),/mainSizeKb|sha1|byteLen|checkedAt|uniqueIds|groupTabs/i);
  for(const key of ['health','privacy','bgClock','renderPerf','server'])assert.ok(!(key in minimal));
  await page.reload();
  await openSystem();
  await expand('open');
  await masked();
  await click('#l1-sys-screen-mask');
  assert.equal(await $('#l1-prof-select').isVisible(),true);
  assert.equal(await $('#l1-core-export').isVisible(),true);
  assert.equal(await $('#s-core-report-extras').isChecked(),false);
  await click('#s-core-report-extras');
  await click('#l1-sys-screen-mask');
  await click('#l1-sys-screen-mask');
  assert.equal(await $('#s-core-report-extras').isChecked(),true);
  await click('#s-privacy-auto-mask');
  await click('#l1-core-preview');
  await page.evaluate(()=>window.dispatchEvent(new Event('blur')));
  await masked();
  assert.equal(await read('#l1-core-payload pre'),'');
  await click('#l1-privacy-mask');
  await click('.l1-tab[data-tab="live"]');
  await tab.click();
  await masked();
  await click('#l1-privacy-mask');
  await click('#s-privacy-auto-mask');
  console.log('Manual history, preview parity, token protection and automatic masking passed');
  await page.evaluate(()=>{
    window.confirmations=0;
    window.confirm=()=>{window.confirmations++;return false;};
    const fail=()=>{throw Error('fixture-sensitive-error');};
    window[Symbol.for('__w_rt_state_v1')].__L1_patchHealthSummary=fail;
    navigator.clipboard.writeText=fail;
    document.execCommand=()=>false;
  });
  await click('#l1-core-export');
  assert.equal(await page.evaluate(()=>window.confirmations),1);
  await tab.evaluate(el=>el.click());
  assert.match(await read('#l1-core-patch-live'),/尚無完整/);
  await click('#l1-privacy-audit-copy');
  await click('#l1-core-copy');
  assert.match(await read('#l1-privacy-feedback'),/複製失敗/);
  assert.match(await read('#l1-core-feedback'),/無法複製/);
  assert.doesNotMatch(await section.textContent(),/fixture-sensitive-error/);
  console.log('Mask, limited report, reload, cancellation and failure feedback passed');
}

(async () => {
  const browser=await chromium.launch({
    headless:true,executablePath:process.env.CHROMIUM_PATH || undefined,
    args:['--disable-background-networking','--disable-component-update']
  });
  try {
    const context=await browser.newContext({viewport:{width:760,height:980},serviceWorkers:'block'});
    await context.route('**/*',route => route.request().isNavigationRequest()
      ? route.fulfill({contentType:'text/html',body:'<!doctype html><html><body></body></html>'})
      : route.abort());
    await context.routeWebSocket('**/*',socket => socket.close());
    const page=await context.newPage();
    const errors=[];
    page.on('pageerror',e=>errors.push(e.message));
    page.setDefaultTimeout(15000);
    // Make only the test page's panel inspectable before the userscript starts.
    const mock=()=>{
      const attach=Element.prototype.attachShadow;
      Element.prototype.attachShadow=function(init){return attach.call(this,{...init,mode:'open'});};
      window.confirm=()=>true;
      window.reportCopies=[];
      Object.defineProperty(navigator,'clipboard',{value:{writeText:async txt=>window.reportCopies.push(txt)}});
    };
    const script=fs.readFileSync(join(__dirname,'Edison修改器-latest.user.js'),'utf8');
    await page.addInitScript({content:'('+mock.toString()+')();\n'+script});
    await check(page);
    assert.deepEqual(errors,[]);
    console.log('System panel interaction checks passed');
  } finally {
    await browser.close();
  }
})().catch(error => {console.error(error);process.exitCode=1;});
