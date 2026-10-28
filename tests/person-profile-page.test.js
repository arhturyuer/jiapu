require('./helpers/test-environment');
const test = require('node:test');
const assert = require('node:assert/strict');
const api = require('../miniprogram/utils/api');
function fixture(t, role = 'admin') {
  const previous = { Page: global.Page, getApp: global.getApp, wx: global.wx };
  let definition;
  const stored = { _id: 'person', familyId: 'family', name: '虚构人物', gender: 'male', lifeStatus: 'deceased', birthPlace: '籍贯', bio: '原简介', avatarAssetId: 'avatar' };
  const calls = { writes: [], scroll: [], confirms: true, stop: 0, cache: 0 };
  const app = { globalData: { environment: 'staging', env: 'fixture', user: { _id: 'user' } },
    getPersonDetail: async () => ({ person: structuredClone(stored), relatives: [], currentRole: role }),
    getContributionSummary: async () => ({ authors: [] }), applyPersonUpdate: () => calls.cache++, refreshPendingBadge: async () => {} };
  global.wx = { showModal: async () => ({ confirm: calls.confirms }), showToast() {}, pageScrollTo: x => calls.scroll.push(x), stopPullDownRefresh: () => calls.stop++, enableAlertBeforeUnload() {}, disableAlertBeforeUnload() {}, navigateTo: async options => { calls.navigation = options; options.success({ eventChannel: { emit: (type, data) => calls.init = { type, data } } }); } };
  global.getApp = () => app; global.Page = value => definition = value;
  const filename = require.resolve('../miniprogram/pages/member-detail/index'); delete require.cache[filename]; require(filename);
  const page = { ...definition, data: structuredClone(definition.data) };
  page.setData = function (patch, done) { Object.assign(this.data, patch); if (done) done(); };
  page.data.personId = 'person'; page._session = page.sessionKey();
  t.mock.method(api, 'getMediaUrls', async () => ({ avatar: 'fake://portrait' }));
  t.mock.method(api, 'getMediaStates', async () => ({}));
  t.mock.method(api, 'call', async (type, payload) => {
    calls.writes.push(payload);
    if (role === 'admin') Object.assign(stored, payload.data);
    return { pending: role === 'member', person: structuredClone(stored) };
  });
  t.after(() => { page.onUnload(); Object.assign(global, previous); });
  return { page, app, stored, calls, role(value) { role = value; } };
}
test('同页保存全部字段，阅读与草稿分离，保存结果持续显示', async t => {
  const { page, calls } = fixture(t); await page.loadPerson(); await page.editPerson();
  assert.equal(page.data.editing, true);
  page.setFormData({ courtesyName: '子明', artNames: ['青山', '南山'], sourceNote: '旧谱\n口述', bio: '新简介' });
  assert.equal(page.data.person.bio, '原简介');
  await page.submit();
  assert.equal(page.data.editing, false); assert.equal(page.data.person.bio, '新简介');
  assert.deepEqual(calls.writes[0].data.artNames, ['青山', '南山']);
  assert.equal(page.data.resultText, '资料已保存'); assert.equal(page.data.hasFormChanges, false);
  assert.ok(page.data.nameRows.some(row => row.key === 'artNames' && row.value === '青山\n南山'));
});
test('普通成员提交后继续显示生效资料，头像提交不会覆盖文字草稿', async t => {
  const { page, calls } = fixture(t, 'member'); await page.loadPerson(); await page.editPerson();
  page.setFormData({ bio: '申请中的简介' });
  await page.saveUploadedAvatar({ assetId: 'new-avatar', ready: true, moderationStatus: 'approved' });
  assert.equal(page.data.bio, '申请中的简介'); assert.equal(page.data.person.avatarAssetId, 'avatar');
  await page.submit();
  assert.equal(page.data.person.bio, '原简介'); assert.equal(page.data.editing, false);
  assert.match(page.data.resultText, /审核通过后生效/); assert.equal(calls.cache, 0);
});
test('取消保留或放弃草稿，恢复原阅读位置；编辑下拉不覆盖输入', async t => {
  const { page, calls } = fixture(t); await page.loadPerson(); page._readScroll = 240; await page.editPerson();
  page.setFormData({ courtesyName: '草稿' });
  await page.onPullDownRefresh(); assert.equal(page.data.courtesyName, '草稿'); assert.equal(calls.stop, 1);
  calls.confirms = false; await page.cancelEditing(); assert.equal(page.data.editing, true);
  calls.confirms = true; await page.cancelEditing(); assert.equal(page.data.editing, false);
  assert.equal(page.data.person.courtesyName, ''); assert.equal(calls.scroll.at(-1).scrollTop, 240);
});
test('头像读取失败、图片失败不隐藏文字，编辑失败保留可重试草稿', async t => {
  const { page } = fixture(t);
  api.getMediaUrls.mock.mockImplementation(async () => { throw new Error('fake network'); });
  await page.loadPerson(); assert.equal(page.data.error, ''); assert.ok(page.data.person);
  await page.editPerson(); assert.equal(page.data.editing, true); assert.equal(page.data.error, '');
  page.setFormData({ sourceCitation: '虚构出处' });
  api.call.mock.mockImplementationOnce(async () => { throw new Error('fake save failure'); });
  await page.submit(); assert.equal(page.data.sourceCitation, '虚构出处'); assert.ok(page.data.saveError); assert.equal(page.data.submitting, false);
  await page.submit(); assert.equal(page.data.editing, false);
});
test('多值添加移除、重复项与字段错误定位、死亡地点清空确认', async t => {
  const { page, calls } = fixture(t); await page.loadPerson(); await page.editPerson();
  page.addMultiple({ currentTarget: { dataset: { field: 'artNames' } } });
  page.inputMultiple({ currentTarget: { dataset: { field: 'artNames', index: 0 } }, detail: { value: '同号' } });
  page.setFormData({ artNames: ['同号', '同号'] }); await page.submit(); assert.ok(page.data.fieldErrors.artNames);
  assert.equal(calls.scroll.at(-1).selector, '#field-artNames');
  page.removeMultiple({ currentTarget: { dataset: { field: 'artNames', index: 1 } } });
  page.setFormData({ deathLocation: '离世地', burialPlace: '安葬地' });
  calls.confirms = false; await page.chooseLifeStatus({ currentTarget: { dataset: { status: 'living' } } }); assert.equal(page.data.lifeStatus, 'deceased');
  calls.confirms = true; await page.chooseLifeStatus({ currentTarget: { dataset: { status: 'living' } } }); assert.equal(page.data.deathLocation, ''); assert.equal(page.data.burialPlace, '');
});
test('失去编辑权限清理草稿，账户变化及卸载不接收迟到结果', async t => {
  const h = fixture(t); await h.page.loadPerson(); await h.page.editPerson(); h.page.setFormData({ bio: '草稿' });
  h.role('viewer'); await h.page.revalidateEditor(); assert.equal(h.page.data.editing, false); assert.equal(h.page.data.bio, '');
  h.role('admin'); h.page.setData({ error: '', canEdit: true }); await h.page.loadPerson(); await h.page.editPerson();
  let resolve; api.call.mock.mockImplementationOnce(() => new Promise(done => resolve = done));
  h.page.setFormData({ bio: '未返回写入' }); const pending = h.page.submit();
  h.app.globalData.user = { _id: 'different-user' }; resolve({ person: { ...h.stored, bio: '迟到' }, pending: false }); await pending;
  assert.equal(h.page.data.person, null); assert.equal(h.page.data.editing, false);
});
test('旧编辑路由兼容进入统一人物编辑，成功后无需返回旧页', async t => {
  const previous = { Page: global.Page, getApp: global.getApp, wx: global.wx }; let definition; let url;
  global.Page = value => definition = value; global.getApp = () => ({}); global.wx = { redirectTo: value => { url = value.url; } };
  const file = require.resolve('../miniprogram/pages/edit-member/index'); delete require.cache[file]; require(file);
  t.after(() => { if (definition.onUnload) definition.onUnload(); Object.assign(global, previous); });
  definition.data = {}; definition.setData = patch => Object.assign(definition.data, patch);
  definition.onLoad({ id: 'fake person' }); assert.equal(url, '/pages/member-detail/index?id=fake%20person&edit=1');
  Object.assign(global, previous);
});

test('提交时权限被撤销立即清理草稿，避免停留在可再次提交状态', async t => {
  const { page } = fixture(t); await page.loadPerson(); await page.editPerson(); page.setFormData({ bio: '失权草稿' });
  api.call.mock.mockImplementationOnce(async () => { throw Object.assign(new Error(), { code: 'NO_FAMILY_ACCESS' }); });
  await page.submit(); assert.equal(page.data.editing, false); assert.equal(page.data.person, null); assert.equal(page.data.bio, ''); assert.equal(page.data.submitting, false);
});


test('地点新页确认后仅回填草稿，返回重新确认权限，不覆盖其他输入', async t => {
  const { page, calls, app } = fixture(t); await page.loadPerson(); await page.editPerson();
  page.setFormData({ bio: '保留的简介草稿' });
  await page.openAddress({ currentTarget: { dataset: { field: 'currentResidence' } } });
  assert.equal(calls.navigation.url, '/pages/person-address/index');
  assert.equal(calls.init.data.limit, 200);
  calls.navigation.events['address.confirm']({ value: '加拿大 / Ontario / Toronto / — / 虚构街道' });
  assert.equal(page.data.currentResidence, '');
  const originalRead = app.getPersonDetail;
  app.getPersonDetail = async () => { throw new Error('fixture network'); };
  await page.onShow(); assert.equal(page.data.permissionError, true); assert.equal(page.data.currentResidence, '');
  app.getPersonDetail = originalRead; await page.retryPermission();
  assert.equal(page.data.currentResidence, '加拿大 / Ontario / Toronto / — / 虚构街道');
  assert.equal(page.data.addressSummaries.currentResidence, '加拿大 Ontario Toronto 虚构街道');
  assert.equal(page.data.person.currentResidence, '');
  assert.equal(page.data.bio, '保留的简介草稿');
  assert.equal(page.data.hasFormChanges, true); assert.equal(calls.writes.length, 0);
});
test('地点取消、失权与旧编辑会话迟到确认均不覆盖原草稿', async t => {
  const h = fixture(t), page = h.page; await page.loadPerson(); await page.editPerson();
  page.setFormData({ birthLocation: '原地点草稿' });
  await page.openAddress({ currentTarget: { dataset: { field: 'birthLocation' } } });
  const first = h.calls.navigation.events;
  first['address.confirm']({ value: '不应回填' }); first['address.cancel'](); await page.onShow();
  assert.equal(page.data.birthLocation, '原地点草稿');
  page.discardEditor(); await page.editPerson(); first['address.confirm']({ value: '迟到地点' }); await page.onShow();
  assert.equal(page.data.birthLocation, '');
  await page.openAddress({ currentTarget: { dataset: { field: 'birthLocation' } } });
  h.calls.navigation.events['address.confirm']({ value: '失权地点' }); h.role('viewer'); await page.onShow();
  assert.equal(page.data.editing, false); assert.equal(page.data.birthLocation, '');
});
