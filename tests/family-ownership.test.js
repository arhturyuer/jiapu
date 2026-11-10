require('./helpers/test-environment');
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { runtime } = require('./helpers/counting-runtime');
const { createDatabase } = require('./helpers/membership-db');
const migration = require('../cloudfunctions/youpuJobs/family-ownership');
const { effectiveFamilyRole } = require('../cloudfunctions/youpuUserApi/domain');

const hash = value => crypto.createHash('sha256').update(value).digest('hex');
const userId = actor => 'u_' + hash(actor).slice(0, 32);
const memberId = (familyId, actor) => 'fm_' + hash(familyId + ':' + actor).slice(0, 32);

function fixture() {
  const db = createDatabase();
  const familyId = 'fixture-family';
  db.put('families', familyId, { name: '虚构家谱', creatorId: userId('creator'), status: 'active', adminCount: 2 });
  for (const [actor, role, joinedAt] of [['creator', 'admin', '2025-01-01'], ['early-admin', 'admin', '2024-01-01'], ['editor', 'member', '2025-02-01']]) {
    db.put('users', userId(actor), { status: 'active', nickName: actor });
    db.put('family_memberships', memberId(familyId, actor), { familyId, userId: userId(actor), status: 'active', role, joinedAt });
  }
  db.put('persons', 'person', { familyId, name: '虚构人物', status: 'active', gender: 'female' });
  const call = (actor, type, input) => runtime('cloudfunctions/youpuUserApi', db, { actor }).call({
    familyId, type, requestId: crypto.randomUUID(), ...input
  });
  const migrate = (dryRun, options = {}) => migration.createService(db).run({
    target: 'staging', envId: 'fixture-staging', dryRun, ...options
  }, 'fixture-staging');
  return { db, familyId, call, migrate };
}

test('迁移预演不写，创建者优先，重跑保留管理权及人物和历史', async () => {
  const { db, familyId, migrate, call } = fixture();
  db.put('change_requests', 'legacy-request', {
    familyId, type: 'update_person', status: 'pending', createdBy: userId('editor'),
    payload: { personId: 'person', changes: { bio: '历史申请' } }
  });
  assert.equal((await call('editor', 'person.update', { personId: 'person', data: { bio: '禁止写入' } })).code, 'NO_PERMISSION');
  assert.equal((await migrate(true)).resolved, 1);
  assert.equal(db.get('families', familyId).ownerUserId, undefined);
  assert.equal((await migrate(false)).downgraded, 2);
  assert.equal(db.get('families', familyId).ownerUserId, userId('creator'));
  assert.equal(db.get('families', familyId).adminCount, 1);
  assert.equal(db.get('family_memberships', memberId(familyId, 'early-admin')).role, 'viewer');
  assert.equal(db.get('family_memberships', memberId(familyId, 'editor')).role, 'viewer');
  assert.equal((await migrate(false)).downgraded, 0);
  assert.equal((await call('early-admin', 'change.review', { changeRequestId: 'legacy-request', decision: 'approve' })).code, 'NO_PERMISSION');
  assert.equal((await call('creator', 'change.review', { changeRequestId: 'legacy-request', decision: 'approve' })).success, true);
  assert.equal(db.get('persons', 'person').bio, '历史申请');
});

test('迁移按入谱时间及 ID 排序，零候选隔离，错误环境拒绝', async () => {
  const { db, familyId, migrate } = fixture();
  db.put('users', userId('creator'), { status: 'frozen' });
  db.put('families', 'no-owner', { status: 'active', adminCount: 0 });
  const sorted = migration.orderedAdmins({ creatorId: '' }, [
    { _id: 'b', userId: 'b', joinedAt: '2024-01-01', role: 'admin', status: 'active' },
    { _id: 'a', userId: 'a', joinedAt: '2024-01-01', role: 'admin', status: 'active' },
    { _id: 'c', userId: 'c', role: 'admin', status: 'active' }
  ]);
  assert.deepEqual(sorted.map(item => item._id), ['a', 'b', 'c']);
  await assert.rejects(migrate(false, { envId: 'wrong-environment' }), /迁移目标/);
  assert.deepEqual((await migrate(false)).exceptions, ['no-owner']);
  assert.equal(db.get('families', familyId).ownerUserId, userId('early-admin'));
  assert.equal(effectiveFamilyRole(db.get('families', 'no-owner'), { role: 'admin', userId: 'other' }), 'viewer');
});

test('旧卡片只能重新加入为查看者，旧提权和保留管理权请求被拒绝', async () => {
  const { db, familyId, call, migrate } = fixture();
  await migrate(false);
  const id = memberId(familyId, 'editor');
  db.put('family_memberships', id, { ...db.get('family_memberships', id), role: 'admin', status: 'left' });
  db.put('invitations', 'legacy', { familyId, status: 'active', role: 'member', tokenHash: hash('legacy-token'),
    useCount: 0, maxUses: 1, viewMode: 'perspective', viewPersonId: 'person' });
  assert.equal((await call('editor', 'invite.preview', { token: 'legacy-token' })).data.role, 'viewer');
  const joined = await call('editor', 'invite.accept', { token: 'legacy-token' });
  assert.equal(joined.success, true, joined.message);
  assert.equal(joined.data.role, 'viewer');
  assert.equal(joined.data.viewPersonId, 'person');
  assert.equal(db.get('family_memberships', id).role, 'viewer');
  assert.equal((await call('new-viewer', 'invite.accept', { token: 'legacy-token' })).code, 'INVITE_EXHAUSTED');
  assert.equal((await call('creator', 'membership.updateRole', { membershipId: id, role: 'admin' })).code, 'ROLE_MANAGEMENT_DISABLED');
  assert.equal((await call('creator', 'membership.transferAdmin', { membershipId: id, keepAdmin: true })).code, 'SINGLE_MANAGER_REQUIRED');
});

test('两个并发转让只有一个成功，原管理者随即只能读取', async () => {
  const { db, familyId, call, migrate } = fixture();
  assert.equal((await call('creator', 'membership.transferAdmin', { membershipId: memberId(familyId, 'editor') })).code, 'OWNERSHIP_PENDING');
  await migrate(false);
  const [left, right] = await Promise.all(['editor', 'early-admin'].map(actor =>
    call('creator', 'membership.transferAdmin', { membershipId: memberId(familyId, actor), keepAdmin: false })));
  assert.equal([left, right].filter(result => result.success).length, 1);
  assert.equal([left, right].filter(result => result.code === 'NO_PERMISSION').length, 1);
  const owner = db.get('families', familyId).ownerUserId;
  const activeAdmins = db.all('family_memberships').filter(row => row.status === 'active' && row.role === 'admin');
  assert.deepEqual(activeAdmins.map(row => row.userId), [owner]);
  assert.equal((await call('creator', 'family.list')).data.families[0].currentRole, 'viewer');
  assert.equal((await call('creator', 'person.update', { personId: 'person', data: { bio: '过期界面' } })).code, 'NO_PERMISSION');
});
