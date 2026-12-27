'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

// Load only the handler in the VM. All files, UI calls and profile writes are fakes.
const source = fs.readFileSync(path.join(__dirname, 'Edison修改器-latest.user.js'), 'utf8');
const start = source.indexOf('profImportFile.onchange=');
const end = source.indexOf('checkCharacterProfileAutoSwitch();', start);
assert.ok(start >= 0 && end > start && end - start < 4000);
const handler = new vm.Script(source.slice(start, end));
const saveError = '無法寫入人物設定檔，請檢查儲存空間或存取權限';
const secret = 'TEST_PRIVATE_PROFILE';
const result = { added: 1, updated: 2, skipped: 0, bookmarksSaved: true };

function fixture({ text = async () => '{}', size = 100, save = () => result } = {}) {
  const input = { files: [{ text, size }], value: 'fake.json' };
  const messages = [], imports = [];
  let masked = false, parses = 0;
  const context = vm.createContext({
    profImportFile: input, maskEpoch: 0, systemMasked: () => masked,
    PROFILE_LIMIT: 40, PROFILE_SAVE_ERROR: saveError,
    JSON: { parse(raw) { parses++; return JSON.parse(raw); } },
    importAllProfilesBundle(data) { imports.push(data); return save(data); },
    refreshProfileUI(...args) { messages.push(args); }
  });
  handler.runInContext(context);
  return {
    input, messages, imports,
    mask(enabled) { if (enabled) context.maskEpoch++; masked = enabled; },
    assertCancelled() {
      assert.equal(parses, 0);
      assert.deepEqual(imports, []);
      assert.deepEqual(messages, []);
      assert.equal(input.value, '');
    }
  };
}

test('遮罩已開啟時不讀取檔案', async () => {
  let reads = 0;
  const f = fixture({ text() { reads++; return '{}'; } });
  f.mask(true);
  await f.input.onchange();
  f.assertCancelled();
  assert.equal(reads, 0);
});

for (const unmask of [false, true]) {
  for (const reject of [false, true]) {
    test('讀取途中開啟遮罩' + (unmask ? '再關閉' : '') + (reject ? '，忽略讀取錯誤' : '，取消解析與匯入'), async () => {
      let finish;
      const f = fixture({ text: () => new Promise((resolve, fail) => {
        finish = () => reject ? fail(new Error(secret)) : resolve('{}');
      }) });
      const pending = f.input.onchange();
      f.mask(true);
      if (unmask) f.mask(false);
      finish();
      await pending;
      f.assertCancelled();
    });
  }
}

test('舊檔讀取完成不會清除新檔或覆寫新選擇', async () => {
  let first, second;
  const f = fixture({ text: () => new Promise(resolve => { first = resolve; }) });
  const oldRead = f.input.onchange();
  f.input.files = [{ size: 20, text: () => new Promise(resolve => { second = resolve; }) }];
  f.input.value = 'next.json';
  const newRead = f.input.onchange();
  first('{"old":true}');
  await oldRead;
  assert.equal(f.input.value, 'next.json');
  assert.deepEqual(f.imports, []);
  assert.deepEqual(f.messages, []);
  second('{"new":true}');
  await newRead;
  assert.deepEqual(f.imports, [{ new: true }]);
  assert.deepEqual(f.messages, [['匯入成功：新增 1 組、更新 2 組', false]]);
  assert.equal(f.input.value, '');
});

test('容量超過 10 MB 時在讀取前提示', async () => {
  let reads = 0;
  const f = fixture({ size: 10 * 1024 * 1024 + 1, text() { reads++; return '{}'; } });
  await f.input.onchange();
  assert.equal(reads, 0);
  assert.deepEqual(f.messages, [['匯入失敗：設定檔超過 10 MB', true]]);
  assert.equal(f.input.value, '');
});

for (const [title, options, expected] of [
  ['讀取失敗', { text: async () => { throw new Error(secret); } }, '無法讀取設定檔，請重新選擇檔案'],
  ['無效 JSON', { text: async () => secret }, 'JSON 格式錯誤，請選擇 Edison 匯出的人物設定檔'],
  ['重複名稱', { save() { throw new Error('檔案含重複的人物設定檔名稱：' + secret); } }, '檔案含重複的人物設定檔名稱，請確認後重試'],
  ['寫入失敗', { save() { throw new Error(saveError); } }, saveError],
  ['超出組數', { save() { throw new Error('設定檔數量已達 40 組上限'); } }, '設定檔數量已達 40 組上限'],
  ['無有效設定檔', { save() { throw new Error('檔案中沒有有效的人物設定檔'); } }, '檔案中沒有有效的人物設定檔'],
  ['未知錯誤', { save() { throw new Error(secret); } }, '請確認檔案是 Edison 匯出的人物設定檔 JSON']
]) {
  test(title + '只顯示固定提示', async () => {
    const f = fixture(options);
    await f.input.onchange();
    assert.deepEqual(f.messages, [['匯入失敗：' + expected, true]]);
    assert.equal(f.imports.length, options.save ? 1 : 0);
    assert.equal(f.input.value, '');
  });
}

test('部分匯入時保留略過數量與書籤失敗提示', async () => {
  const f = fixture({ save: () => ({ ...result, skipped: 3, bookmarksSaved: false }) });
  await f.input.onchange();
  assert.deepEqual(f.messages, [['匯入成功：新增 1 組、更新 2 組、略過 3 組。共享書籤寫入失敗', true]]);
  assert.equal(f.input.value, '');
});
