const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

test('原生转发隔离家谱和人物视角，卡片生成失败可重试', async () => {
  const calls = [];
  const pending = [];
  const stored = new Map();
  const key = options => JSON.stringify(options);
  const module = { exports: {} };
  const helpers = {
    './api': { call(type, input) {
      calls.push({ type, input });
      if (type !== 'invite.create') return Promise.resolve({});
      return new Promise((resolve, reject) => pending.push({ resolve, reject }));
    } },
    './share-card': { fingerprint: JSON.stringify, create: options => ({ ...options }),
      createAndRender: async (page, canvas, options) => ({ ...options }) },
    './share-invite': { cacheKey: key, get: options => stored.get(key(options)), set: (options, card) => stored.set(key(options), card) }
  };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../miniprogram/utils/family-forward.js'), 'utf8'), {
    module, require: name => helpers[name]
  });
  const forward = module.exports;
  const invalidatedFamilies = [];
  const app = { globalData: { user: { _id: 'reader' } }, invalidateInvites() {},
    invalidateFamilyData: familyId => invalidatedFamilies.push(familyId) };
  const first = { _id: 'first', name: '第一份虚构家谱' };
  const second = { _id: 'second', name: '第二份虚构家谱' };
  const page = { data: { currentFamily: first, currentRole: 'viewer', viewMode: 'perspective', viewpointId: 'person-a' },
    setData(data) { Object.assign(this.data, data); } };
  const share = view => forward.forward(page, app, { from: 'button', target: { dataset: { forwardView: view } } });
  const old = forward.prepare(page, app, 'canvas');
  page.data.currentFamily = second;
  const fresh = forward.prepare(page, app, 'canvas');
  pending[0].resolve({ token: 'first-token', invitationId: 'first-card' });
  await old;
  assert.equal(share('full'), null);
  pending[1].reject(new Error('mock failure'));
  await fresh;
  assert.equal(page.data.familyForward.status, 'error');
  const retry = forward.prepare(page, app, 'canvas');
  pending[2].resolve({ token: 'second-token', invitationId: 'second-card' });
  await retry;
  assert.match(share('full').path, /second-token/);
  assert.equal(page.data.viewMode, 'perspective');
  assert.equal(page.data.viewpointId, 'person-a');
  page.data.selectedPerson = { _id: 'person-b', name: '虚构人物' };
  const perspective = forward.prepare(page, app, 'canvas', page.data.selectedPerson);
  pending[3].resolve({ token: 'person-token', invitationId: 'person-card' });
  await perspective;
  assert.match(share('perspective').path, /person-token/);
  assert.match(share('full').path, /second-token/);
  assert.equal(calls.filter(item => item.type === 'invite.create').every(item => item.input.role === 'viewer'), true);
  assert.equal(calls[3].type, 'share.record');
  assert.equal(calls.find(item => item.input.viewMode === 'perspective').input.viewPersonId, 'person-b');
  forward.prepare(page, app, 'canvas');
  assert.equal(pending.length, 4);

  share('full').success();
  assert.equal(calls.at(-1).type, 'share.record');
  assert.equal(calls.at(-1).input.stage, 'sent');
  page.data.currentRole = 'admin';
  share('full').success();
  await Promise.resolve();
  assert.equal(calls.at(-1).type, 'family.markOnboardingShared');
  assert.equal(calls.at(-1).input.invitationId, 'second-card');
  assert.deepEqual(invalidatedFamilies, [second._id]);

  app.globalData.user = { _id: 'other-reader' };
  assert.equal(share('full'), null);
});
