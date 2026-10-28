require('./helpers/test-environment');
const test = require('node:test');
const assert = require('node:assert/strict');
function fixture(t, value = '') {
  const previous = { Page: global.Page, getApp: global.getApp, wx: global.wx };
  let definition; const listeners = {}, events = [];
  const app = { globalData: { environment: 'staging', env: 'fixture', user: { _id: 'user' } } };
  const calls = { confirm: false, fail: false, back: 0 };
  global.Page = d => definition = d; global.getApp = () => app;
  global.wx = { enableAlertBeforeUnload() {}, disableAlertBeforeUnload() {}, pageScrollTo() {},
    showModal: async () => ({ confirm: calls.confirm }), navigateBack: async () => { calls.back++; if (calls.fail) throw new Error('fixture'); } };
  const filename = require.resolve('../miniprogram/pages/person-address/index'); delete require.cache[filename]; require(filename);
  const page = { ...definition, data: structuredClone(definition.data), setData(patch, done) { Object.assign(this.data, patch); if (done) done(); },
    getOpenerEventChannel: () => ({ on: (key, fn) => listeners[key] = fn, off: key => delete listeners[key], emit: (key, data) => events.push({ key, data }) }) };
  page.onLoad(); listeners['address.init']({ label: '出生地点', value, limit: 100 }); page.onShow();
  t.after(() => { page.onUnload(); Object.assign(global, previous); });
  return { page, app, calls, events };
}
test('地点详情独立修改，超长不返回，确认只传回地点，不调用业务写接口', async t => {
  const { page, calls, events } = fixture(t, '旧地点原文');
  assert.equal(page.data.value, '旧地点原文');
  page.changeAddress({ detail: { value: '长'.repeat(101) } }); await page.confirm();
  assert.ok(page.data.error); assert.equal(calls.back, 0); assert.equal(events.length, 0);
  const value = '中国 / 浙江省 / 杭州市 / 西湖区 / 虚构村';
  page.changeAddress({ detail: { value } }); await page.confirm(); await page.confirm();
  assert.equal(calls.back, 1); assert.deepEqual(events, [{ key: 'address.confirm', data: { value } }]);
});
test('取消地点支持继续填写或放弃，返回失败撤销回填并保留可重试输入', async t => {
  const { page, calls, events } = fixture(t);
  page.changeAddress({ detail: { value: '虚构新地点' } }); await page.cancel();
  assert.equal(calls.back, 0); assert.equal(page.data.value, '虚构新地点');
  calls.fail = true; await page.confirm();
  assert.equal(events.at(-1).key, 'address.cancel'); assert.equal(page.data.leaving, false);
  assert.equal(page.data.value, '虚构新地点'); assert.ok(page.data.error);
  calls.fail = false; calls.confirm = true; await page.cancel();
  assert.equal(events.at(-1).key, 'address.cancel'); assert.equal(calls.back, 2);
});
test('地点详情账户切换清理输入，禁止向原人物回传', async t => {
  const { page, app, calls, events } = fixture(t, '旧地点');
  page.changeAddress({ detail: { value: '未确认地点' } }); app.globalData.user = { _id: 'other' };
  await page.confirm(); assert.equal(page.data.ready, false); assert.equal(page.data.value, '');
  assert.equal(calls.back, 0); assert.equal(events.length, 0);
});


test('未修改旧地点确认仍保留原文字与空格', async t => {
  const value = '  旧地名原文  ';
  const { page, events } = fixture(t, value); await page.confirm();
  assert.equal(events[0].data.value, value);
});
