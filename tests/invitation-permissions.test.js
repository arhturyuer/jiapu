require('./helpers/test-environment');
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const root = path.resolve(__dirname, '..');
function source(file) { return fs.readFileSync(path.join(root, file), 'utf8'); }

function inviteCreateHarness() {
  const sourceCode = source('cloudfunctions/youpuUserApi/index.js');
  const match = sourceCode.match(/async function inviteCreate\(event\) \{[\s\S]*?\n\}\n\nasync function inviteCreatePoster/);
  assert.ok(match, '应能找到 invite.create 服务端入口');
  const created = [];
  let inviterRole = 'admin';
  const transaction = { collection: function (name) {
    assert.equal(name, 'invitations');
    return { add: async function (input) { created.push(input.data); return { _id: 'invite-1' }; } };
  } };
  const context = {
    getOpenid: function () { return 'openid-1'; },
    requireActiveUser: async function () {},
    mutate: async function (action, event, openid, callback) {
      assert.equal(action, 'invite.create');
      return callback(transaction);
    },
    requireMembership: async function (familyId, roles) {
      assert.equal(familyId, 'family-1');
      assert.ok(roles.includes(inviterRole), 'NO_PERMISSION');
      return { membership: { role: inviterRole, displayName: '测试成员' } };
    },
    getFamily: async function () { return { _id: 'family-1', name: '测试家谱' }; },
    mustGet: async function (transaction, collection, id) {
      assert.equal(collection, 'persons');
      return { _id: id, familyId: 'family-1', status: 'active', name: '测试人物' };
    },
    assert: function (condition, code) { if (!condition) throw new Error(code); },
    randomToken: function () { return 'test-token'; },
    hash: function () { return 'test-hash'; },
    userId: function () { return 'user-1'; },
    db: { serverDate: function () { return 'now'; } },
    audit: async function () {},
    ACTIVE_ROLES: ['admin', 'member', 'viewer'],
    Date: Date,
    Math: Math,
    Number: Number
  };
  vm.createContext(context);
  vm.runInContext(match[0].replace(/\n\nasync function inviteCreatePoster$/, ''), context);
  return {
    created: created,
    setRole: function (role) { inviterRole = role; },
    create: function (role, viewMode, limits) {
      return context.inviteCreate(Object.assign({ familyId: 'family-1', role: role, viewMode: viewMode || 'full', viewPersonId: 'person-1' }, limits));
    }
  };
}

test('管理者和只读家人通过旧协议创建的分享始终只读，人物视角继续有效', async function () {
  const harness = inviteCreateHarness();
  for (const inviter of ['admin', 'viewer']) {
    harness.setRole(inviter);
    for (const requestedRole of ['member', 'viewer']) {
      const result = await harness.create(requestedRole, 'perspective');
      assert.equal(result.role, 'viewer');
      assert.equal(result.viewMode, 'perspective');
      assert.equal(harness.created.at(-1).role, 'viewer');
      assert.equal(harness.created.at(-1).viewPersonId, 'person-1');
    }
    await assert.rejects(harness.create('admin'), /INVALID_ROLE/);
  }
});
test('新普通邀请无期限和人数上限，旧客户端传入限制参数也不改变结果', async function () {
  const harness = inviteCreateHarness();
  const result = await harness.create('member', 'full', { expiresInDays: 1, maxUses: 1 });
  const saved = harness.created.at(-1);
  assert.equal(saved.purpose, 'direct');
  assert.equal(saved.expiresAt, null);
  assert.equal(saved.maxUses, null);
  assert.equal(result.expiresAt, null);
  assert.equal(result.maxUses, null);
});

test('家谱操作仅保留资料、复制、退出和回收站', function () {
  const manage = source('miniprogram/pages/family-manage/index.wxml');
  assert.doesNotMatch(manage, /家谱访问管理|举报家谱描述|toggleInvites|revokeInvite|reportFamily|已加入的家人|transferOwnership/);
  for (const handler of ['openFamilyProfile', 'copyFamily', 'archiveFamily', 'restoreFamily', 'leaveFamily']) {
    assert.ok(manage.includes('bindtap="' + handler + '"'), handler);
  }
  assert.equal(JSON.parse(source('miniprogram/pages/family-manage/index.json')).navigationBarTitleText, '家谱操作');
});

test('家谱操作仍从家谱列表检查角色及回收站状态', async function () {
  let family;
  let definition;
  vm.runInNewContext(source('miniprogram/pages/family-manage/index.js'), {
    getApp: () => ({
      async loadFamilyPages(includeArchived, options) {
        assert.equal(includeArchived, true);
        assert.equal(options.force, true);
        return { families: family ? [family] : [] };
      }
    }),
    Page(value) { definition = value; },
    require(name) {
      if (name === '../../utils/launch-ad') return { wrap: value => value };
      if (name === '../../utils/api') return { userMessage: error => error.message };
      throw new Error(name);
    }
  });
  const page = Object.assign({}, definition, {
    data: Object.assign({}, definition.data),
    setData(patch) { Object.assign(this.data, patch); }
  });
  page.onLoad({ familyId: 'test-family' });
  family = { _id: 'test-family', status: 'active', currentRole: 'viewer' };
  await page.onShow();
  assert.equal(page.data.isAdmin, false);
  family = { _id: 'test-family', status: 'archived', currentRole: 'admin' };
  await page.onShow();
  assert.equal(page.data.isAdmin, true);
  assert.equal(page.data.family.status, 'archived');
  family = null;
  await page.onShow();
  assert.match(page.data.error, /无法访问/);
});
