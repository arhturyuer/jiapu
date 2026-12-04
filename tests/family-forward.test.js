require('./helpers/test-environment');
const test = require('node:test');
const assert = require('node:assert/strict');
const api = require('../miniprogram/utils/api');
const shareCard = require('../miniprogram/utils/share-card');

function pageAt(name, app) {
  const previous = { getApp: global.getApp, Page: global.Page };
  let definition;
  const modulePath = require.resolve('../miniprogram/pages/' + name + '/index');
  global.getApp = () => app;
  global.Page = value => { definition = value; };
  delete require.cache[modulePath];
  try { require(modulePath); } finally { Object.assign(global, previous); }
  return {
    ...definition,
    data: structuredClone(definition.data),
    setData(patch, callback) {
      Object.assign(this.data, patch);
      if (callback) callback();
    }
  };
}

test('真实家谱首次打开、切换和查看人物时不创建邀请，系统分享仍发产品介绍', async (t) => {
  const previousWx = global.wx;
  t.after(() => { global.wx = previousWx; });
  const tours = new Map([['youpu_new_family_tour_first', true]]);
  const modals = [];
  global.wx = {
    getStorageSync: key => tours.get(key),
    setStorageSync() {},
    removeStorageSync: key => tours.delete(key),
    showModal: options => modals.push(options),
    getWindowInfo: () => ({ windowWidth: 375, windowHeight: 667 }),
    canIUse: () => false
  };
  t.mock.timers.enable({ apis: ['setTimeout'] });

  const requests = [];
  t.mock.method(api, 'call', async (action, data) => { requests.push({ action, data }); return {}; });
  t.mock.method(shareCard, 'createAndRender', async (_, canvas, options) => shareCard.create(options));
  const families = [
    { _id: 'first', name: '测试家谱甲', currentRole: 'admin', status: 'active' },
    { _id: 'second', name: '测试家谱乙', currentRole: 'viewer', status: 'active' }
  ];
  const person = { _id: 'person', name: '测试人物', gender: 'male' };
  let currentFamily = families[0];
  const app = {
    globalData: { environment: 'staging', user: { _id: 'tester' } },
    ensureLogin: async () => {},
    isCacheFresh: (kind, id) => kind !== 'dashboard' || id === 'first',
    loadFamilies: async () => families,
    loadFamilyPages: async () => ({ families }),
    getCurrentFamily: () => currentFamily,
    setCurrentFamily: family => { currentFamily = family; },
    getGraph: async () => ({ family: currentFamily, persons: [person], relations: [], currentRole: currentFamily.currentRole }),
    getDashboard: async () => ({ family: currentFamily, stats: { personCount: 1 } })
  };
  const tree = pageAt('tree', app);
  await tree.loadPage();
  await tree.loadPage();
  t.mock.timers.tick(280);
  assert.equal(modals.length, 1);
  assert.equal(modals[0].title, '这是你的第一张家谱');
  assert.equal(modals[0].content, '拖动和缩放查看关系；点击一位家人可以查看资料、添加亲属。');
  assert.equal(tours.size, 0);

  const members = pageAt('members', app);
  await members.loadDashboard();
  assert.equal(members.data.currentFamily._id, 'first');
  members.switchFamily({ currentTarget: { dataset: { id: 'second' } } });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(members.data.currentFamily._id, 'second');
  await tree.loadPage(null, { force: true });
  assert.equal(tree.data.currentFamily._id, 'second');
  await tree.openMemberActions({ currentTarget: { dataset: { id: person._id } } });
  assert.equal(tree.data.selectedPerson._id, person._id);
  assert.equal(tree.data.showMemberSheet, true);
  assert.equal(requests.some(({ action }) => action === 'invite.create' || action === 'invite.createPoster'), false);

  for (const page of [tree, members]) {
    const card = page.onShareAppMessage({ from: 'menu' });
    assert.equal(card.path, '/pages/create-family/index?source=share_menu');
    assert.ok(card.imageUrl);
    card.success();
  }
  assert.deepEqual(requests.filter(({ action }) => action === 'share.record').map(({ data }) => data), [
    { stage: 'prepared', kind: 'discovery' },
    { stage: 'sent', kind: 'discovery' },
    { stage: 'prepared', kind: 'discovery' },
    { stage: 'sent', kind: 'discovery' }
  ]);
});
