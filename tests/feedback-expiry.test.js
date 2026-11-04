require('./helpers/test-environment');
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { createDatabase } = require('./helpers/membership-db');
const { runtime } = require('./helpers/counting-runtime');
function fixture() {
  const db = createDatabase();
  db.put('operators', 'op', { authUid: 'fixture-actor', role: 'operator', status: 'active' });
  const signed = [];
  const cloud = { getTempFileURL: async ({ fileList }) => { signed.push(...fileList); return { fileList: fileList.map(fileID => ({ tempFileURL: 'https://fixture.test/' + fileID })) }; }, uploadFile: async ({ cloudPath }) => ({ fileID: 'cloud://fixture/' + cloudPath }), deleteFile: async () => ({}) };
  return { db, signed, ops: runtime(path.resolve('cloudfunctions/youpuOpsApi'), db, { cloud }), user: runtime(path.resolve('cloudfunctions/youpuUserApi'), db, { cloud }) };
}
const png = 'data:image/png;base64,iVBORw0KGgo=';
test('反馈群配置支持双码、秒级有效期、独立更新时间并保留旧更新协议', async () => {
  const f = fixture();
  let result = await f.ops.call({ action: 'feedbackGroup.update', requestId: 'first', imageData: png, fallbackImageData: png, expiresAt: '2099-01-02T03:04:05Z' });
  assert.equal(result.success, true, JSON.stringify(result));
  const previous = f.db.get('feedback_group_settings', 'active');
  result = await f.ops.call({ action: 'feedbackGroup.update', requestId: 'second', expiresAt: '2099-01-03T03:04:05Z' });
  assert.equal(result.success, true, JSON.stringify(result));
  assert.equal(f.db.get('feedback_group_settings', 'active').fileId, previous.fileId);
  result = await f.ops.call({ action: 'feedbackGroup.update', requestId: 'old-client', imageData: png });
  assert.equal(result.success, true, JSON.stringify(result));
  assert.equal(f.db.get('feedback_group_settings', 'active').expiresAt, '2099-01-03T03:04:05Z');
});
test('非法日期及无兜底配置拒绝保存', async () => {
  const f = fixture();
  for (const expiresAt of ['2099-02-30T03:04:05Z', 'nonsense', 123]) {
    const result = await f.ops.call({ action: 'feedbackGroup.update', requestId: String(expiresAt), imageData: png, expiresAt });
    assert.equal(result.code, 'INVALID_FEEDBACK_EXPIRY');
  }
  const result = await f.ops.call({ action: 'feedbackGroup.update', requestId: 'no-fallback', imageData: png, expiresAt: '2099-01-02T03:04:05Z' });
  assert.equal(result.code, 'FEEDBACK_FALLBACK_REQUIRED');
});
test('服务端到期后仅签发兜底码，旧配置继续返回群码', async () => {
  const f = fixture();
  for (const [expiresAt, expected] of [[null, 'group'], ['2099-01-01T00:00:00Z', 'group'], ['2000-01-01T00:00:00Z', 'fallback']]) {
    f.db.put('feedback_group_settings', 'active', { fileId: 'group', fallbackFileId: 'fallback', expiresAt });
    const result = await f.user.call({ type: 'feedbackGroup.get' });
    assert.equal(result.success, true, JSON.stringify(result));
    assert.equal(result.data.qrCodeUrl, 'https://fixture.test/' + expected);
    assert.equal(f.signed.at(-1), expected);
  }
});
