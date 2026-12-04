const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { createRequire } = require('node:module');

const root = path.resolve(__dirname, '..');
const userMessage = require('../miniprogram/utils/user-message');

function read(relativePath) {
  return fs.readFileSync(path.join(root, relativePath), 'utf8');
}

function loadPage(file, wx, api) {
  const pageRequire = createRequire(path.join(root, file));
  let definition;
  vm.runInNewContext(read(file), {
    Page: value => { definition = value; },
    getApp: () => ({ globalData: {} }),
    require(name) {
      if (name === '../../utils/launch-ad') return { wrap: value => value };
      if (name === '../../utils/api') return api;
      return pageRequire(name);
    },
    wx
  });
  return Object.assign(definition, {
    setData(update) { Object.assign(this.data, update); }
  });
}

test('统一错误语言覆盖常见分类并保留问题编号', function () {
  const cases = [
    ['CLOUD_CALL_FAILED', '网络'],
    ['CLOUD_FUNCTION_TIMEOUT', '稍后'],
    ['NO_PERMISSION', '权限'],
    ['GRAPH_CHANGED', '刷新'],
    ['RATE_LIMITED', '频繁'],
    ['CONTENT_REJECTED', '安全检查'],
    ['INVALID_PERSON_DATE', '日期和闰月'],
    ['PERSON_DEATH_BEFORE_BIRTH', '离世时间不能早于出生'],
    ['LIVING_PERSON_DEATH_DATE', '健在成员'],
    ['NO_CHANGES', '没有可保存的修改'],
    ['CONTENT_NOT_ALLOWED', '安全检查'],
    ['CONTENT_PENDING_REVIEW', '人工复核'],
    ['CONTENT_REVIEW_UNAVAILABLE', '暂时不可用'],
    ['PAYMENT_RECONCILE_UNAVAILABLE', '不要重复购买']
  ];
  cases.forEach(function (item) {
    const result = userMessage.fromError({ code: item[0], requestId: 'problem-123', errMsg: 'internal platform failure' });
    assert.match(result.message, new RegExp(item[1]));
    assert.equal(result.problemId, 'problem-123');
    assert.doesNotMatch(result.message, /internal|errMsg|platform failure/);
  });
  const fallback = userMessage.fromError({ code: 'NEW_INTERNAL_CODE', requestId: 'problem-456', message: 'database exploded' }, '暂时无法保存，请稍后重试');
  assert.equal(fallback.message, '暂时无法保存，请稍后重试');
  assert.equal(fallback.problemId, 'problem-456');
  assert.doesNotMatch(fallback.message, /database exploded|NEW_INTERNAL_CODE/);
  assert.equal(userMessage.lastProblemId(), 'problem-456');
});

test('重点页面不直接展示内部名词或原始动态值', function () {
  const templates = [
    'miniprogram/pages/activity/index.wxml',
    'miniprogram/pages/family-backup/index.wxml',
    'miniprogram/pages/privacy/index.wxml',
    'miniprogram/pages/membership/index.wxml'
  ];
  templates.forEach(function (file) {
    const source = read(file);
    assert.doesNotMatch(source, /person\.update|item\.action|openid|token|manifest|\bCSV\b|\bZIP\b|\bJSON\b|服务端发货|前端支付|微信返回/iu, file);
  });
  const membership = read('miniprogram/pages/membership/index.js');
  assert.doesNotMatch(membership, /reconcileMessage\s*\|\||paymentMessage:\s*(?:order|data\.order)\.reconcileMessage/);
  assert.doesNotMatch(membership, /paymentMessage:[^\n]*(?:staging|sandbox|env=1|IAP|发货)/i);
});

test('历史筛选使用受控动作值，未知变化有用户语言兜底', function () {
  const activity = read('miniprogram/pages/activity/index.js');
  assert.match(activity, /key: 'person\.createRelated', label: '添加家庭成员'/);
  assert.match(activity, /key: 'membership\.updateRole', label: '调整访问权限'/);
  assert.match(activity, /action: option\.key/);
  assert.match(activity, /summaryText:[^\n]*'其他家谱变化'/);
});

test('变更历史仅按类型和日期查询，保留操作人、翻页与免费提示', async function () {
  const template = read('miniprogram/pages/activity/index.wxml');
  assert.doesNotMatch(template, /操作人|输入家人名字|inputActor|filter-input/);
  assert.match(template, /{{item\.actorName \|\| '家庭成员'}}/);
  assert.match(template, /免费版显示最近 20 条/);

  const requests = [];
  const page = loadPage('miniprogram/pages/activity/index.js', {
    showToast: ({ title }) => assert.fail(title)
  }, {
    async call(type, query) {
      requests.push({ type, ...query });
      return {
        items: [{ _id: query.cursor ? 'older' : 'recent', actorName: '测试录谱人', action: 'person.update', summary: '更新人物资料', createdAt: '2026-11-23T08:00:00.000Z' }],
        hasMore: Boolean(query.action && !query.cursor),
        nextCursor: query.action && !query.cursor ? 'next' : '',
        membershipRequired: !query.action
      };
    }
  });
  await page.onLoad({ familyId: 'test-family' });
  assert.equal(page.data.membershipRequired, true);
  assert.equal(page.data.items[0].actorName, '测试录谱人');
  const actionIndex = page.data.actionOptions.findIndex(option => option.key === 'person.update');
  page.changeAction({ detail: { value: String(actionIndex) } });
  page.changeFrom({ detail: { value: '2026-11-01' } });
  page.changeTo({ detail: { value: '2026-11-23' } });
  await page.applyFilters();
  assert.equal(page.data.membershipRequired, false);
  await page.loadMore();
  assert.deepEqual(Array.from(page.data.items, item => item._id), ['recent', 'older']);
  await page.clearFilters();
  assert.equal(page.data.actionLabel, '全部变化');
  assert.equal(page.data.toDate, '');
  assert.deepEqual(Array.from(page.data.items, item => item._id), ['recent']);

  const unfiltered = { type: 'family.activity.list', familyId: 'test-family', pageSize: 30, cursor: '', action: '', from: '', to: '' };
  const filtered = { ...unfiltered, action: 'person.update', from: '2026-11-01', to: '2026-11-23T23:59:59+08:00' };
  assert.deepEqual(requests, [unfiltered, filtered, { ...filtered, cursor: 'next' }, unfiltered]);
});

test('隐私中心、协议和关于页统一说明家谱由一位管理者编辑和管理', function () {
  const wording = /每份家谱由一位管理者编辑和管理。/;
  const formerCollaboration = /共同|协作|修改申请|管理员审核|管理角色|最后一名管理员/;
  const titles = [];
  const legalPage = loadPage('miniprogram/pages/legal/index.js', {
    setNavigationBarTitle: ({ title }) => titles.push(title)
  });
  for (const type of ['privacy', 'terms']) {
    legalPage.onLoad({ type });
    assert.match(JSON.stringify(legalPage.data.content), wording);
    assert.doesNotMatch(JSON.stringify(legalPage.data.content), formerCollaboration);
  }
  assert.deepEqual(titles, ['有谱隐私政策', '有谱服务协议']);
  legalPage.onLoad({ type: 'privacy' });
  assert.match(JSON.stringify(legalPage.data.content), /建谱后 7 天内是否有家人加入/);
  legalPage.onLoad({ type: 'membership' });
  assert.match(JSON.stringify(legalPage.data.content), /原家庭会员继续按原期限在原家谱共享/);

  for (const file of ['privacy', 'about']) {
    const template = read('miniprogram/pages/' + file + '/index.wxml');
    assert.match(template, wording);
    assert.doesNotMatch(template, formerCollaboration);
  }
});

test('隐私中心说明注销与家谱资料留存，受限时打开对应家谱操作页', async function () {
  const dialogs = [];
  const routes = [];
  const page = loadPage('miniprogram/pages/privacy/index.js', {
    async showModal(options) { dialogs.push(options); return { confirm: true }; },
    async navigateTo({ url }) { routes.push(url); },
    showToast: ({ title }) => assert.fail(title)
  }, {
    async call(type) {
      assert.equal(type, 'account.requestDeletion');
      throw Object.assign(new Error('仍在管理家谱'), {
        code: 'LAST_ADMIN',
        details: { familyId: 'family&1', familyName: '测试家谱' }
      });
    }
  });
  await page.requestDeletion();
  assert.equal(dialogs.length, 2);
  assert.match(dialogs[0].content, /7 天冷静期.*清除你的账户资料.*人物资料按家谱的保存规则处理/);
  assert.match(dialogs[1].content, /你是“测试家谱”的管理者。请先将这份家谱移入回收站/);
  assert.doesNotMatch(dialogs[1].content, /转让|最后一名/);
  assert.deepEqual(routes, ['/pages/family-manage/index?familyId=family%261']);
  assert.equal(page.data.deleting, false);
});

test('举报类型和备份失败信息均使用安全映射', function () {
  const privacy = read('miniprogram/pages/privacy/index.js');
  const privacyTemplate = read('miniprogram/pages/privacy/index.wxml');
  const userApi = read('cloudfunctions/youpuUserApi/index.js');
  assert.match(privacy, /person: '人物资料'/);
  assert.match(privacy, /media: '人物头像'/);
  assert.match(privacy, /family: '家谱资料'/);
  assert.match(privacy, /targetLabels\[item\.targetType\] \|\| '相关资料'/);
  assert.match(privacyTemplate, /item\.targetTypeText/);
  assert.match(privacyTemplate, /联系微信客服[\s\S]*问题编号/);
  assert.doesNotMatch(privacyTemplate, /item\.targetType}}/);
  assert.match(userApi, /failureMessage: task\.status === 'failed' \? '备份生成失败，请重新尝试' : ''/);
});

test('用户页面不再把 error.message 或 errMsg 直接作为展示文案', function () {
  const pagesRoot = path.join(root, 'miniprogram/pages');
  const files = [];
  fs.readdirSync(pagesRoot).forEach(function (directory) {
    const file = path.join(pagesRoot, directory, 'index.js');
    if (fs.existsSync(file)) files.push(file);
  });
  files.forEach(function (file) {
    const source = fs.readFileSync(file, 'utf8');
    assert.doesNotMatch(source, /title:\s*(?:error|modalError)\.message\s*\|\||paymentMessage:\s*(?:error\.message|error\.errMsg)/, path.relative(root, file));
  });
});
