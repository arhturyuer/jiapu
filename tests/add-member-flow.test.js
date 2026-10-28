require('./helpers/test-environment');
const test = require('node:test');
const assert = require('node:assert/strict');

function loadPage(appOverrides) {
  let definition = null;
  const previousGetApp = global.getApp;
  const previousPage = global.Page;
  global.getApp = function () { return Object.assign({ invalidateFamilyData: function () {} }, appOverrides || {}); };
  global.Page = function (value) { definition = value; };
  const modulePath = require.resolve('../miniprogram/pages/add-member/index');
  delete require.cache[modulePath];
  require(modulePath);
  global.getApp = previousGetApp;
  global.Page = previousPage;
  return definition;
}

function createPage(overrides, appOverrides) {
  const definition = loadPage(appOverrides);
  const page = Object.assign({}, definition);
  page.data = Object.assign({}, definition.data, {
    familyId: 'family', anchorId: 'anchor', anchorName: '爸爸', relationType: 'son', relationLabel: '儿子',
    loadingContext: false, selectedSharedParentIds: [], selectedSharedChildIds: []
  }, overrides || {});
  page.setData = function (patch, callback) { Object.assign(page.data, patch); if (callback) callback(); };
  page._drafts = { new: {}, existing: {} };
  return page;
}

const persons = [
  { _id: 'anchor', name: '爸爸', gender: 'male' },
  { _id: 'mother', name: '妈妈', gender: 'female' },
  { _id: 'other', name: '另一位伴侣', gender: 'female' },
  { _id: 'father', name: '爷爷', gender: 'male' },
  { _id: 'child', name: '孩子', gender: 'male' }
];

test('保存结果持续显示并阻止重复添加，用户主动返回；审批结果不误报为已生效', async function (t) {
  const previousWx = global.wx;
  let back = 0, writes = 0;
  global.wx = { showToast: function () {}, navigateBack: function () { back++; }, disableAlertBeforeUnload: function () {} };
  t.after(function () { global.wx = previousWx; });
  const page = createPage({ name: '虚构成员', gender: 'male', elderMode: true });
  page.createNewPerson = function () { writes++; return Promise.resolve({ pending: true }); };
  await page.submit();
  assert.equal(page.data.readingSaved, true);
  assert.equal(page.data.readingResultError, false);
  assert.match(page.data.readingResult, /管理员审核/);
  assert.equal(back, 0);
  await page.submit();
  assert.equal(writes, 1);
  page.readingBack();
  assert.equal(back, 1);
});

test('失败保留表单及错误反馈，重试成功；继续添加恢复空表单并保留上一项结果', async function (t) {
  const previousWx = global.wx;
  global.wx = { showToast: function () {}, disableAlertBeforeUnload: function () {} };
  t.after(function () { global.wx = previousWx; });
  const page = createPage({ name: '虚构成员', gender: 'male', elderMode: true });
  let writes = 0;
  page.createNewPerson = function () { writes++; return writes === 1 ? Promise.reject(new Error('test failure')) : Promise.resolve({ pending: false }); };
  page.loadRelationContext = function () { return Promise.resolve(); };
  await page.submit();
  assert.equal(page.data.name, '虚构成员');
  assert.equal(page.data.readingResultError, true);
  assert.equal(page.data.readingSaved, false);
  assert.equal(page.data.submitting, false);
  await page.submit({ currentTarget: { dataset: { continue: true } } });
  assert.equal(writes, 2);
  assert.equal(page.data.name, '');
  assert.equal(page.data.readingSaved, false);
  assert.equal(page.data.readingResultError, false);
  assert.equal(page.data.readingResult, '关系已保存');
});

test('添加子女时唯一伴侣默认成为另一位父母，多伴侣时不预选', function () {
  const page = createPage();
  page._graphPersons = persons;
  page._graphRelations = [{ type: 'spouse', fromPersonId: 'anchor', toPersonId: 'mother' }];
  page.refreshRelationChoices(true);
  assert.equal(page.data.coParentId, 'mother');

  page._graphRelations.push({ type: 'spouse', fromPersonId: 'anchor', toPersonId: 'other' });
  page.setData({ coParentId: '' });
  page.refreshRelationChoices(true);
  assert.equal(page.data.coParentId, '');
});

test('兄弟姐妹必须选择中心成员已有的共同父母', function () {
  const page = createPage({ relationType: 'sibling', relationLabel: '兄弟姐妹', name: '叔叔' });
  page._graphPersons = persons;
  page._graphRelations = [];
  page.refreshRelationChoices(true);
  assert.equal(page.data.siblingBlocked, true);
  assert.equal(page.canSubmit(), false);

  page._graphRelations = [{ type: 'parent_child', fromPersonId: 'father', toPersonId: 'anchor' }];
  page.refreshRelationChoices(true);
  assert.equal(page.data.siblingBlocked, false);
  page.toggleMulti({ currentTarget: { dataset: { field: 'selectedSharedParentIds', id: 'father' } } });
  page.chooseGender({ currentTarget: { dataset: { gender: 'male' } } });
  assert.equal(page.canSubmit(), true);
  assert.deepEqual(page.requestPayload().sharedParentIds, ['father']);
});

test('伴侣默认为中心成员的相反性别且允许手动覆盖', function () {
  const page = createPage({ anchorGender: 'male' });
  page._graphPersons = persons;
  page._graphRelations = [];
  page.chooseRelation({ currentTarget: { dataset: { type: 'spouse' } } });
  assert.equal(page.data.gender, 'female');
  page.chooseGender({ currentTarget: { dataset: { gender: 'male' } } });
  assert.equal(page.data.gender, 'male');
  page.chooseRelation({ currentTarget: { dataset: { type: 'sibling' } } });
  assert.equal(page.data.gender, '');
  assert.equal(page.canSubmit(), false);
});

test('添加关系请求携带附带关系且固定称谓锁定性别', function () {
  const page = createPage({ coParentId: 'mother', name: '孩子', gender: 'male' });
  assert.equal(page.requestPayload().coParentId, 'mother');
  page.chooseGender({ currentTarget: { dataset: { gender: 'female' } } });
  assert.equal(page.data.gender, 'male');
  page.chooseRelation({ currentTarget: { dataset: { type: 'daughter' } } });
  assert.equal(page.data.gender, 'female');
});

test('搜索和新建已有模式切换不会制造未保存提醒，并保留草稿', function () {
  const page = createPage({ name: '小明', hasUnsavedChanges: false });
  page._graphPersons = persons;
  page._graphRelations = [];
  page._existingCandidates = persons;
  page.filterExisting({ detail: { value: '妈' } });
  assert.equal(page.data.hasUnsavedChanges, false);
  page.chooseEntryMode({ currentTarget: { dataset: { mode: 'existing' } } });
  page.chooseEntryMode({ currentTarget: { dataset: { mode: 'new' } } });
  assert.equal(page.data.name, '小明');
  assert.equal(page.data.hasUnsavedChanges, false);
});

function completeFixture(t) {
  const previous = global.wx, calls = { writes: [], back: 0, confirm: false, network: false, role: 'admin' };
  const app = { globalData: { environment: 'staging', env: 'fixture', user: { _id: 'user' } }, getGraph: async () => {
    if (calls.network) throw new Error('fixture offline');
    return { currentRole: calls.role, persons, relations: [] };
  } };
  global.wx = { showToast() {}, enableAlertBeforeUnload() {}, disableAlertBeforeUnload() {}, pageScrollTo() {},
    showModal: async () => ({ confirm: calls.confirm }), navigateBack: () => calls.back++,
    navigateTo: async options => { calls.navigation = options; options.success({ eventChannel: { emit: (key, data) => calls.init = { key, data } } }); } };
  const page = createPage({ name: '虚构新成员', gender: 'male', elderMode: true }, app);
  page._editorRevision = 1; page._session = page.sessionKey();
  const api = require('../miniprogram/utils/api');
  t.mock.method(api, 'call', async (type, payload) => { calls.writes.push({ type, payload }); return { pending: calls.role === 'member' }; });
  t.after(() => { page.onUnload(); global.wx = previous; });
  return { page, calls, app, api };
}
const expanded = { courtesyName: '子明', artNames: ['青山', '南山'], genealogyName: '谱中名', aliases: ['幼名', '旧名'], generationCharacter: '承', birthLocation: '中国 / 浙江省 / 杭州市 / 西湖区 / 虚构村', currentResidence: '加拿大 / Ontario / Toronto / — / 虚构街道', deathLocation: '虚构离世地', burialPlace: '虚构安葬地', sourceDescription: '旧谱说明\n虚构页码' };

test('添加完整资料经模式切换保留，创建携带全部新字段，继续添加清空上一人的扩展资料', async t => {
  const { page, calls } = completeFixture(t); await page.loadRelationContext();
  page.setFormData({ lifeStatus: 'deceased', bio: '虚构简介\n第二行', birthPlace: '原义籍贯', ...expanded });
  page.chooseEntryMode({ currentTarget: { dataset: { mode: 'existing' } } });
  page.chooseEntryMode({ currentTarget: { dataset: { mode: 'new' } } });
  for (const key of Object.keys(expanded)) assert.deepEqual(page.data[key], expanded[key]);
  assert.equal(page.data.addressSummaries.currentResidence, '加拿大 Ontario Toronto 虚构街道');
  await page.submit({ currentTarget: { dataset: { continue: true } } });
  const request = calls.writes[0]; assert.equal(request.type, 'person.createRelated');
  for (const key of Object.keys(expanded)) assert.deepEqual(request.payload.person[key], expanded[key]);
  assert.equal(request.payload.person.birthPlace, '原义籍贯'); assert.equal(request.payload.person.bio, '虚构简介\n第二行');
  for (const key of Object.keys(expanded)) assert.deepEqual(page.data[key], Array.isArray(expanded[key]) ? [] : '');
  assert.equal(page.data.name, ''); assert.equal(page.data.submitting, false);
});
test('新增扩展资料重复或超长定位字段不提交，改为健在先确认清空离世及安葬地点', async t => {
  const { page, calls } = completeFixture(t); await page.loadRelationContext();
  page.setFormData({ artNames: ['重复', '重复'] }); await page.submit();
  assert.ok(page.data.fieldErrors.artNames); assert.equal(calls.writes.length, 0);
  page.setFormData({ artNames: [], sourceDescription: '长'.repeat(1201) }); await page.submit();
  assert.ok(page.data.fieldErrors.sourceDescription); assert.equal(calls.writes.length, 0);
  page.setFormData({ sourceDescription: '', lifeStatus: 'deceased', deathLocation: '离世地点', burialPlace: '安葬地点' });
  await page.chooseLifeStatus({ currentTarget: { dataset: { status: 'living' } } });
  assert.equal(page.data.lifeStatus, 'deceased'); assert.equal(page.data.burialPlace, '安葬地点');
  calls.confirm = true; await page.chooseLifeStatus({ currentTarget: { dataset: { status: 'living' } } });
  assert.equal(page.data.lifeStatus, 'living'); assert.equal(page.data.deathLocation, ''); assert.equal(page.data.burialPlace, '');
});
test('添加地点返回核验权限，弱网保留待回填资料；模式变化后迟到回传不覆盖草稿', async t => {
  const { page, calls } = completeFixture(t); await page.loadRelationContext();
  await page.openAddress({ currentTarget: { dataset: { field: 'currentResidence' } } });
  const events = calls.navigation.events; events['address.confirm']({ value: expanded.currentResidence });
  calls.network = true; await page.onShow(); assert.equal(page.data.currentResidence, ''); assert.equal(page.data.permissionError, true);
  calls.network = false; await page.loadRelationContext(); assert.equal(page.data.currentResidence, expanded.currentResidence);
  assert.equal(page.data.name, '虚构新成员'); assert.equal(calls.writes.length, 0);
  await page.openAddress({ currentTarget: { dataset: { field: 'birthLocation' } } }); const late = calls.navigation.events;
  page.chooseEntryMode({ currentTarget: { dataset: { mode: 'existing' } } }); late['address.confirm']({ value: '迟到地点' });
  page.chooseEntryMode({ currentTarget: { dataset: { mode: 'new' } } }); await page.onShow(); assert.equal(page.data.birthLocation, '');
  calls.role = 'viewer'; await page.onShow(); assert.equal(page.data.currentResidence, ''); assert.equal(page.data.permissionError, true);
});
test('新成员提交后账户切换清理草稿，迟到响应不回写', async t => {
  const { page, calls, api, app } = completeFixture(t); await page.loadRelationContext();
  page.setFormData({ ...expanded, lifeStatus: 'deceased' });
  let resolve; api.call.mock.mockImplementationOnce(() => new Promise(done => resolve = done));
  const pending = page.submit(); await new Promise(setImmediate);
  app.globalData.user = { _id: 'other-user' }; resolve({ pending: false }); await pending;
  assert.equal(page.data.name, ''); assert.deepEqual(page.data.artNames, []); assert.equal(page.data.sourceDescription, ''); assert.equal(calls.back, 0);
});

test('普通成员关联已有成员只提交关系，保留新建草稿且明确显示待审核', async t => {
  const { page, calls } = completeFixture(t); calls.role = 'member'; await page.loadRelationContext();
  page.setFormData({ ...expanded, lifeStatus: 'deceased' });
  page.chooseEntryMode({ currentTarget: { dataset: { mode: 'existing' } } });
  page.selectExisting({ currentTarget: { dataset: { id: 'child' } } });
  await page.submit();
  assert.equal(calls.writes[0].type, 'relation.linkExisting'); assert.equal(calls.writes[0].payload.person, undefined);
  assert.equal(calls.writes[0].payload.relatedPersonId, 'child');
  assert.match(page.data.readingResult, /管理员审核/); assert.equal(page.data.sourceDescription, expanded.sourceDescription);
});
