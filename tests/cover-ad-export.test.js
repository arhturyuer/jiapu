const assert = require('node:assert/strict');
const Module = require('node:module');
const test = require('node:test');
const { createDatabase } = require('./helpers/membership-db');
const { createScopedCloud } = require('../deployment/shared-staging/cloud.cjs');

test('封面广告名单按共享测试区当前个人权益导出，并限制访问和审计数据', async t => {
  const settings = await import('../deployment/shared-staging/targets.mjs');
  const db = createDatabase();
  const accessedCollections = new Set();
  const collection = db.collection;
  db.collection = name => {
    accessedCollections.add(name);
    return collection(name);
  };
  const cloud = createScopedCloud({ init() {}, database: () => db, getWXContext: () => ({}) }, settings,
    { YOUPU_TEST_STORAGE_BUCKET: 'fictional-bucket-1234567890' });
  const originalLoad = Module._load;
  t.mock.method(Module, '_load', function (name, ...args) {
    if (name === 'wx-server-sdk') return cloud;
    return originalLoad.call(this, name, ...args);
  });
  t.mock.method(global, 'fetch', async (_url, options) => ({
    ok: true,
    json: async () => ({ sub: options.headers.Authorization === 'Bearer fixture-admin' ? 'admin-uid' : 'operator-uid' })
  }));
  const logs = [];
  t.mock.method(console, 'log', value => logs.push(value));
  t.mock.method(console, 'error', value => logs.push(value));
  t.mock.timers.enable({ apis: ['Date'], now: new Date('2026-11-26T10:00:00.000Z') });
  const { main } = require('../cloudfunctions/youpuOpsApi/index');
  const run = (accessToken, requestId) => main({ action: 'commerce.coverAd.export', accessToken, requestId });
  db.put('test_operators', 'admin', { authUid: 'admin-uid', role: 'super_admin', status: 'active' });
  db.put('test_operators', 'operator', { authUid: 'operator-uid', role: 'operator', status: 'active' });
  assert.equal((await run()).code, 'UNAUTHENTICATED');
  assert.equal((await run('fixture-operator')).code, 'NO_PERMISSION');
  assert.equal(accessedCollections.has('test_users'), false);

  const future = new Date('2026-12-01T10:00:00.000Z');
  const start = new Date();
  db.now = start;
  const user = (id, fields) => db.put('test_users', id, { status: 'active', openid: 'openid-' + id, ...fields });
  user('100-paid', { personalProExpiresAt: future });
  user('101-renewed', { personalProExpiresAt: '2027-11-26T10:00:00.000Z' });
  user('102-redeemed', { personalProLifetime: true });
  user('103-expired', { personalProExpiresAt: start });
  user('104-refunded', { personalProLifetime: false });
  user('105-cancelled', { status: 'pending_delete', personalProLifetime: true });
  user('106-frozen', { status: 'frozen', personalProLifetime: true });
  user('107-deleted', { status: 'deleted', personalProLifetime: true });
  user('108-family-only');
  db.put('test_families', 'legacy', { status: 'active', proLifetime: true });
  db.put('test_family_memberships', 'legacy-member', { familyId: 'legacy', userId: '108-family-only', status: 'active' });
  db.put('users', 'production', { status: 'active', openid: 'openid-production', personalProLifetime: true });
  for (let index = 0; index < 51; index++) user('page-' + String(index).padStart(2, '0'));
  user('z-duplicate', { openid: 'openid-100-paid', personalProLifetime: true });
  user('z-last', { personalProLifetime: true });

  const expected = ['openid-100-paid', 'openid-101-renewed', 'openid-102-redeemed', 'openid-z-last'];
  const first = await run('fixture-admin', 'export-first');
  assert.deepEqual(first.data, {
    count: 4, generatedAt: start.toISOString(), csv: '\uFEFFOpenID\r\n' + expected.join('\r\n') + '\r\n'
  });
  const audits = db.all('test_audit_logs');
  assert.equal(audits.length, 1);
  assert.equal(audits[0].actorId, 'operator_admin');
  assert.equal(audits[0].createdAt.toISOString(), start.toISOString());
  assert.match(audits[0].summary, /共 4 人/);

  // A refund removed one grant, so the remaining term still qualifies.
  user('101-renewed', { personalProExpiresAt: future });
  assert.equal((await run('fixture-admin')).data.csv, first.data.csv);
  t.mock.timers.setTime(future.getTime());
  user('z-duplicate');
  const afterExpiry = await run('fixture-admin');
  assert.equal(afterExpiry.data.csv, '\uFEFFOpenID\r\nopenid-102-redeemed\r\nopenid-z-last\r\n');

  db.queryHook = async (name, where) => {
    if (name === 'test_users' && where._id) throw new Error('failed reading a later page');
  };
  assert.equal((await run('fixture-admin')).code, 'COVER_AD_EXPORT_FAILED');
  assert.equal(db.all('test_audit_logs').length, 3);
  db.queryHook = null;
  user('z-malformed', { openid: '=bad-value', personalProLifetime: true });
  assert.equal((await run('fixture-admin')).code, 'COVER_AD_INVALID_OPENID');
  user('z-malformed');
  user('z-last');
  user('102-redeemed');
  db.writeHook = async name => {
    if (name === 'test_audit_logs') throw new Error('audit unavailable');
  };
  assert.equal((await run('fixture-admin')).success, false);
  db.writeHook = null;
  assert.deepEqual((await run('fixture-admin')).data, { count: 0, generatedAt: future.toISOString(), csv: '' });
  assert.deepEqual([...accessedCollections].sort(), ['test_audit_logs', 'test_operators', 'test_users']);
  assert.doesNotMatch(JSON.stringify([db.all('test_audit_logs'), logs]), /openid-|fixture-admin|bad-value/);
});
