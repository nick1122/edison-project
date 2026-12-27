'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');
const path = require('node:path');

const source = fs.readFileSync(path.join(__dirname, 'Edison修改器-latest.user.js'), 'utf8');
const start = source.indexOf("$('#l1-privacy-copy-hw').onclick=");
const end = source.indexOf('const _psCleanBtn=', start);
assert.ok(start >= 0 && end > start && end - start < 4000);
const handler = new vm.Script('let devicePreviewBusy=false;\n' + source.slice(start, end));
const fakePreview = 'FAKE_DEVICE_PREVIEW';

function fixture() {
  const button = { disabled: false };
  const events = [], messages = [], clipboard = [];
  const settings = { privacyShieldOn: true, privacyHwMode: 'minimal' };
  const f = {
    button, events, messages, clipboard, settings,
    masked: false, confirm: () => true, read: () => fakePreview, copy: () => true,
    mask() { f.masked = true; context.maskEpoch++; },
    unmask() { f.masked = false; },
    invalidate() { context.shareEpoch++; }
  };
  const context = vm.createContext({
    $(id) { assert.equal(id, '#l1-privacy-copy-hw'); return button; },
    __r0: { L1_MOD: settings }, maskEpoch: 0, shareEpoch: 0, sysSyncWatchClear:()=>true,
    systemMasked: () => f.masked,
    window: { confirm() { events.push('confirm'); return f.confirm(); } },
    sysDevicePreviewText() { events.push('read'); return f.read(); },
    copyShareText(text) { events.push('copy'); clipboard.push(text); return f.copy(); },
    privacyMessage(...args) { messages.push(args); }
  });
  handler.runInContext(context);
  return f;
}

for (const [name, prepare] of [
  ['遮罩中', f => f.mask()],
  ['關閉隱私防護', f => { f.settings.privacyShieldOn = false; }],
  ['省略裝置資料', f => { f.settings.privacyHwMode = 'omit'; }],
  ['按鈕停用', f => { f.button.disabled = true; }]
]) {
  test(name + '不確認、不讀取、不複製', async () => {
    const f = fixture();
    prepare(f);
    await f.button.onclick();
    assert.deepEqual(f.events, []);
    assert.deepEqual(f.messages, []);
  });
}

for (const [name, confirm] of [
  ['使用者取消確認', () => false],
  ['確認時啟用遮罩', f => { f.mask(); return true; }],
  ['確認時啟用再解除遮罩', f => { f.mask(); f.unmask(); return true; }],
  ['確認時關閉隱私防護', f => { f.settings.privacyShieldOn = false; return true; }]
]) {
  test(name + '不讀取預覽', async () => {
    const f = fixture();
    f.confirm = () => confirm(f);
    await f.button.onclick();
    assert.deepEqual(f.events, ['confirm']);
    assert.deepEqual(f.messages, []);
    assert.equal(f.button.disabled, !f.settings.privacyShieldOn);
  });
}

test('確認後才讀取，確認與剪貼簿等待期間均拒絕重入', async () => {
  const f = fixture();
  let finish, locked;
  f.confirm = () => {
    locked = f.button.disabled;
    if (f.events.length === 1) f.button.onclick();
    return true;
  };
  f.copy = () => new Promise(resolve => { finish = resolve; });
  const pending = f.button.onclick();
  assert.equal(locked, true);
  f.button.disabled = false; // Simulate a settings redraw.
  await f.button.onclick();
  finish(true);
  await pending;
  assert.deepEqual(f.events, ['confirm', 'read', 'copy']);
  assert.deepEqual(f.clipboard, [fakePreview]);
  assert.deepEqual(f.messages, [['已複製裝置預覽，請勿公開分享。', true]]);
  assert.equal(f.button.disabled, false);
});

test('讀取期間切換遮罩時，文字不送入剪貼簿', async () => {
  const f = fixture();
  f.read = () => { f.mask(); f.unmask(); return fakePreview; };
  await f.button.onclick();
  assert.deepEqual(f.events, ['confirm', 'read']);
  assert.deepEqual(f.messages, []);
});

for (const [name, prepare, notice, count] of [
  ['空預覽', f => { f.read = () => '   '; }, '尚無裝置預覽可供複製。', 0],
  ['預覽讀取失敗', f => { f.read = () => { throw new Error(fakePreview); }; }, '裝置預覽暫時無法讀取。', 0],
  ['剪貼簿拒絕', f => { f.copy = () => Promise.reject(new Error(fakePreview)); }, '裝置預覽複製失敗，請檢查剪貼簿權限。', 1]
]) {
  test(name + '只顯示固定提示且允許重試', async () => {
    const f = fixture();
    prepare(f);
    await f.button.onclick();
    assert.deepEqual(f.messages, [[notice, true]]);
    assert.equal(f.clipboard.length, count);
    assert.equal(f.button.disabled, false);
    f.confirm = () => false;
    await f.button.onclick();
    assert.equal(f.events.filter(event => event === 'confirm').length, 2);
  });
}

for (const [name, change] of [
  ['遮罩開啟再解除', f => { f.mask(); f.unmask(); }],
  ['分享內容失效', f => f.invalidate()],
  ['隱私防護關閉', f => { f.settings.privacyShieldOn = false; }]
]) {
  for (const reject of [false, true]) {
    test(name + '後忽略舊複製的' + (reject ? '失敗' : '成功') + '訊息', async () => {
      const f = fixture();
      let finish;
      f.copy = () => new Promise((resolve, fail) => {
        finish = () => reject ? fail(new Error(fakePreview)) : resolve(true);
      });
      const pending = f.button.onclick();
      change(f);
      finish();
      await pending;
      assert.deepEqual(f.events, ['confirm', 'read', 'copy']);
      assert.deepEqual(f.messages, []);
      assert.equal(f.button.disabled, !f.settings.privacyShieldOn);
    });
  }
}
