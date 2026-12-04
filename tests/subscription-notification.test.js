const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const notification = require('../cloudfunctions/youpuJobs/subscription-notification');

const root = path.resolve(__dirname, '..');
function source(file) { return fs.readFileSync(path.join(root, file), 'utf8'); }

test('两类模板缺失或字段重复时保持关闭', function () {
  assert.deepEqual(notification.templateConfig({}), { join: null, review: null });
  const config = notification.templateConfig({
    NOTIFY_JOIN_TEMPLATE_ID: 'join-template', NOTIFY_JOIN_MEMBER_KEY: 'thing1', NOTIFY_JOIN_TIME_KEY: 'time2',
    NOTIFY_REVIEW_TEMPLATE_ID: 'review-template', NOTIFY_REVIEW_SUBJECT_KEY: 'thing1', NOTIFY_REVIEW_DESCRIPTION_KEY: 'thing1'
  });
  assert.equal(config.join.templateId, 'join-template');
  assert.equal(config.review, null);
});

test('加入提醒去重分享者和管理员，待处理只发管理员', function () {
  const memberships = [
    { userId: 'sharer', role: 'admin', status: 'active' },
    { userId: 'other-admin', role: 'admin', status: 'active' },
    { userId: 'ordinary', role: 'member', status: 'active' },
    { userId: 'departed', role: 'admin', status: 'left' }
  ];
  assert.deepEqual(notification.recipients({ notificationType: 'join', inviterId: 'sharer' }, memberships), ['sharer', 'other-admin']);
  assert.deepEqual(notification.recipients({ notificationType: 'join', inviterId: 'ordinary' }, memberships), ['sharer', 'other-admin', 'ordinary']);
  assert.deepEqual(notification.recipients({ notificationType: 'review' }, memberships), ['sharer', 'other-admin']);
});

test('消息字段和跳转链接指向对应家谱及待处理页', function () {
  const family = { name: '测试家谱' };
  const joinTemplate = { templateId: 'join-template', memberKey: 'thing1', timeKey: 'time2' };
  const reviewTemplate = { templateId: 'review-template', subjectKey: 'thing1', descriptionKey: 'thing4' };
  const join = notification.messagePayload({ notificationType: 'join', familyId: 'f 1' }, family, { joinedAt: '2026-09-30T01:05:00.000Z' }, joinTemplate, { nickName: '新家人' }, 'developer');
  const review = notification.messagePayload({ notificationType: 'review', familyId: 'f 1' }, family, { title: '修改资料' }, reviewTemplate, {}, 'developer');
  assert.equal(join.page, 'pages/notification-entry/index?familyId=f%201');
  assert.equal(review.page, 'pages/change-list/index?familyId=f%201');
  assert.equal(join.miniprogramState, 'developer');
  assert.equal(join.data.thing1.value, '新家人');
  assert.equal(join.data.time2.value, '09:05');
  assert.equal(review.data.thing1.value, '测试家谱待审核');
  assert.equal(review.data.thing4.value, '修改资料');
});

test('首次只读加入记录通知，历史审核通知仍核对状态', function () {
  const api = source('cloudfunctions/youpuUserApi/index.js');
  const jobs = source('cloudfunctions/youpuJobs/index.js');
  assert.doesNotMatch(api, /recordNotificationEvent\(transaction, 'review'/);
  assert.match(api, /if \(!existing\) await recordNotificationEvent\(transaction, 'join'/);
  assert.match(api, /await sendNotificationEvent\(eventId\)/);
  assert.match(api, /cloud\.openapi\.subscribeMessage\.send\(payload\)/);
  assert.doesNotMatch(api, /dispatchJob\('task\.notification'/);
  assert.match(source('cloudfunctions/youpuUserApi/config.json'), /subscribeMessage\.send/);
  assert.match(jobs, /latestSource\.status !== 'pending'/);
  assert.match(jobs, /effectiveFamilyRole\(latestFamily, latestMembership\) !== 'admin'/);
  assert.match(jobs, /subscribeMessage\.send\(payload\)/);
});

test('新版小程序不再请求订阅，历史消息仍有跳转页', function () {
  for (const page of ['members', 'tree', 'poster-preview']) {
    assert.doesNotMatch(source('miniprogram/pages/' + page + '/index.js'), /subscribe-notifications|requestSubscribeMessage|notification\.templates/);
  }
  assert.match(source('miniprogram/app.json'), /pages\/notification-entry\/index/);
});

test('发送家谱图片保留发送记录并直接结束分享', function () {
  const calls = [];
  let definition;
  vm.runInNewContext(source('miniprogram/pages/poster-preview/index.js'), {
    Page(value) { definition = value; },
    require(name) {
      if (name === '../../utils/launch-ad') return { wrap: value => value };
      if (name === '../../utils/api') return { call(type, data) { calls.push({ type, data }); return Promise.resolve(); } };
      assert.notEqual(name, '../../utils/subscribe-notifications');
      return {};
    },
    wx: { showShareImageMenu(options) { options.success(); options.complete(); } }
  });
  const page = Object.assign({}, definition, {
    data: Object.assign({}, definition.data, { filePath: 'test-poster.png', sharePayload: { invitationId: 'test-invite' } }),
    setData(patch) { Object.assign(this.data, patch); }
  });
  page.shareImage();
  assert.equal(page.data.sharing, false);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].type, 'share.record');
  assert.equal(calls[0].data.stage, 'sent');
  assert.equal(calls[0].data.invitationId, 'test-invite');
  assert.doesNotMatch(source('miniprogram/pages/poster-preview/index.wxml'), /showNotificationPrompt|加入家谱/);
});
