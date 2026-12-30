const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const { createHash } = require('node:crypto');
const { mkdtempSync, readFileSync, rmSync } = require('node:fs');
const Module = require('node:module');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const test = require('node:test');
const { createScopedCloud } = require('../deployment/shared-staging/cloud.cjs');
const { createDatabase } = require('./helpers/membership-db');

const targets = import('../deployment/shared-staging/targets.mjs');
const bucket = 'fictional-bucket-1234567890';
const openid = 'fictional-tester';
const testerHashes = createHash('sha256').update(openid).digest('hex');

test('部署入口拒绝生产名称、生产初始化缺少授权、旧环境及全量部署', async () => {
  const { envId, prefix, jobName, assertSharedTarget } = await targets;
  const run = (args, extra = {}) => spawnSync(process.execPath, ['deployment/deploy-shared-staging.mjs', ...args], {
    encoding: 'utf8',
    env: { ...process.env, DEPLOYMENT_TARGET: 'shared-staging', TARGET_ENV_ID: envId, TCB_BIN: '/missing-test-cli', ...extra }
  });
  assert.equal(run(['plan']).status, 0);
  for (const [args, env] of [
    [['function', 'youpuUserApi']], [['function', '--all']], [['all']], [['hosting', '/']],
    [['plan'], { TARGET_ENV_ID: 'old-staging' }],
    [['initialize'], { DEPLOYMENT_TARGET: 'production', ALLOW_PRODUCTION_CHANGE: '0' }],
    [['initialize'], { DEPLOYMENT_TARGET: 'shared-staging' }]
  ]) {
    const result = run(args, env);
    assert.notEqual(result.status, 0);
    assert.equal(result.stdout.includes('云端操作目标'), false);
  }
  const prior = process.env.DEPLOYMENT_TARGET;
  process.env.DEPLOYMENT_TARGET = 'shared-staging';
  try {
    assert.doesNotThrow(() => assertSharedTarget(envId, 'function', jobName));
    assert.doesNotThrow(() => assertSharedTarget(envId, 'hosting', '/' + prefix));
    assert.doesNotThrow(() => assertSharedTarget(envId, 'collection', 'test_users'));
    for (const [kind, resource] of [['hosting', '/'], ['collection', 'users'], ['collection', 'test_unknown'], ['function', 'youpuJobs']]) {
      assert.throws(() => assertSharedTarget(envId, kind, resource), /白名单/);
    }
  } finally {
    if (prior === undefined) delete process.env.DEPLOYMENT_TARGET;
    else process.env.DEPLOYMENT_TARGET = prior;
  }
});

test('共享规则只增量开放测试入口和测试上传路径', async () => {
  const { mergeTestFunctionRules, mergeTestStorageRule, testFunctionRules } = await import('../deployment/shared-staging/rules.mjs');
  const original = require('../deployment/security/function-rules.json');
  const merged = mergeTestFunctionRules(original);
  for (const [name, rule] of Object.entries(original)) assert.deepEqual(merged[name], rule);
  for (const [name, rule] of Object.entries(testFunctionRules)) assert.deepEqual(merged[name], rule);
  assert.deepEqual(mergeTestFunctionRules(merged), merged);
  assert.throws(() => mergeTestFunctionRules({ '*': { invoke: true } }), /默认拒绝/);
  const baseline = require('../deployment/security/storage-private-staging.json');
  const storage = mergeTestStorageRule(baseline);
  assert.equal(storage.read, baseline.read);
  assert.ok(storage.write.startsWith('(' + baseline.write + ') || '));
  assert.match(storage.write, /youpu-test/);
  assert.deepEqual(mergeTestStorageRule(storage), storage);
  assert.throws(() => mergeTestStorageRule({ read: true, write: false }), /私有基线/);
});

test('数据库和文件统一映射到测试区，非法文件列表在访问云 SDK 前拒绝', async () => {
  const settings = await targets;
  const { envId } = settings;
  const calls = [];
  const root = 'cloud://' + envId + '.' + bucket + '/';
  const db = {
    collection: name => calls.push(['query', name]),
    createCollection: name => calls.push(['create', name]),
    runTransaction: callback => callback({ collection: name => calls.push(['transaction', name]) })
  };
  const cloud = createScopedCloud({
    database: () => db,
    uploadFile: async ({ cloudPath }) => ({ fileID: root + cloudPath }),
    getTempFileURL: async () => calls.push(['sign']),
    downloadFile: async () => calls.push(['download']),
    deleteFile: async () => calls.push(['delete']),
    openapi: { wxacode: { getUnlimited: payload => calls.push(['code', payload]) } }
  }, settings, { YOUPU_TEST_STORAGE_BUCKET: bucket });
  const scoped = cloud.database();
  scoped.collection('users');
  scoped.createCollection('users');
  scoped.runTransaction(tx => tx.collection('users'));
  assert.throws(() => scoped.collection('test_users'), /白名单/);
  assert.throws(() => scoped.runTransaction(tx => tx.collection('missing')), /白名单/);
  assert.deepEqual(calls, [['query', 'test_users'], ['create', 'test_users'], ['transaction', 'test_users']]);
  assert.deepEqual((await cloud.uploadFile({ cloudPath: 'exports/test.pdf' })).fileID, root + 'youpu-test/exports/test.pdf');
  await assert.rejects(cloud.uploadFile({ cloudPath: 'exports/../staging/test.pdf' }));
  for (const fileID of [root + 'staging/real.jpg', root + 'youpu-test/../real.jpg',
    root + 'youpu-test/%2e%2e/real.jpg', 'cloud://other.' + bucket + '/youpu-test/real.jpg']) {
    await assert.rejects(cloud.getTempFileURL({ fileList: [{ fileID }] }));
    await assert.rejects(cloud.downloadFile({ fileID }));
    await assert.rejects(cloud.deleteFile({ fileList: [fileID] }));
  }
  assert.equal(calls.length, 3);
  assert.equal(cloud.callFunction, undefined);
  assert.equal(cloud.openapi.security.mediaCheckAsync, undefined);
  cloud.openapi.wxacode.getUnlimited({ envVersion: 'release', checkPath: true });
  assert.deepEqual(calls.at(-1), ['code', { envVersion: 'develop', checkPath: false }]);
});

test('实包用户函数在接触生产数据之前拒绝错配和伪造身份，授权账号只读写测试集合', async t => {
  const settings = await targets;
  const { packageFunction } = await import('../deployment/shared-staging/package.mjs');
  const directory = mkdtempSync(join(tmpdir(), 'youpu-shared-unit-'));
  t.after(() => rmSync(directory, { force: true, recursive: true }));
  const otherOpenid = 'fictional-second-tester';
  const otherHash = createHash('sha256').update(otherOpenid).digest('hex');
  const config = { bucket, testerHashes: testerHashes + ',' + otherHash, bootstrapSecret: 'a'.repeat(64), dispatchSecret: 'b'.repeat(64) };
  const manifest = JSON.parse(readFileSync(packageFunction(settings.userName, directory, config)));
  assert.equal(manifest.functions[0].name, settings.userName);
  assert.equal(manifest.functions[0].envVariables.PAYMENT_MODE, 'mock');
  const { functionDefinition } = await import('../deployment/shared-staging/package.mjs');
  const job = functionDefinition(settings.jobName, config);
  assert.equal(job.role, undefined);
  assert.ok(job.triggers.some(trigger => trigger.name === settings.taskTimer && trigger.config === '0 * * * * * *'));
  const dispatcher = require(join(directory, settings.userName, 'job-dispatcher.js'));
  await dispatcher.dispatchJob('task.family-copy', 'fixture-copy');
  await assert.rejects(dispatcher.dispatchJob('task.notification', 'fixture-copy'), { code: 'JOB_DISPATCH_INVALID' });
  const db = createDatabase();
  const visited = [];
  const rawCollection = db.collection;
  db.collection = name => { visited.push(name); return rawCollection(name); };
  let context = { APPID: settings.appId, OPENID: openid };
  let initialized = 0;
  const sdk = {
    init: options => { assert.equal(options.env, settings.envId); initialized++; },
    database: () => db,
    getWXContext: () => context,
    getTempFileURL: async () => ({ fileList: [{ tempFileURL: 'https://fixture.invalid/test' }] }),
    openapi: { security: { msgSecCheck: async () => ({ result: { suggest: 'pass' } }) } }
  };
  const originalLoad = Module._load;
  const sourceRequire = Module.createRequire(require.resolve('../cloudfunctions/youpuUserApi/index.js'));
  t.mock.method(Module, '_load', function (name, ...args) {
    if (name === 'wx-server-sdk') return sdk;
    if (name === 'lunar-javascript') return originalLoad.call(this, sourceRequire.resolve(name), ...args);
    return originalLoad.call(this, name, ...args);
  });
  t.mock.method(console, 'log', () => {});
  t.mock.method(console, 'error', () => {});
  const originalEnv = process.env;
  process.env = { ...originalEnv, ...manifest.functions[0].envVariables, SCF_FUNCTIONNAME: 'youpuUserApi', TCB_ENV: settings.envId };
  t.after(() => { process.env = originalEnv; });
  const { main } = require(join(directory, settings.userName, 'index.js'));
  assert.equal((await main({ type: 'auth.login', OPENID: openid })).code, 'TEST_RUNTIME_UNAVAILABLE');
  assert.equal(initialized, 0);
  process.env.SCF_FUNCTIONNAME = settings.userName;
  process.env.JOB_FUNCTION_NAME = 'youpuJobs';
  assert.equal((await main({ type: 'auth.login' })).code, 'TEST_RUNTIME_UNAVAILABLE');
  process.env.JOB_FUNCTION_NAME = settings.jobName;
  context = { APPID: settings.appId, OPENID: 'not-on-the-list' };
  assert.equal((await main({ type: 'auth.login', OPENID: openid })).code, 'TEST_ACCESS_DENIED');
  assert.deepEqual(visited, []);
  context = { APPID: settings.appId, OPENID: openid };
  const closedCloud = createScopedCloud(sdk, settings, { YOUPU_TEST_STORAGE_BUCKET: bucket });
  assert.equal(closedCloud.sharedTest.isTester(context), false);
  const enrollmentToken = 'e'.repeat(64);
  const enrollmentHash = createHash('sha256').update(enrollmentToken).digest('hex');
  const enrollmentEnv = {
    YOUPU_TEST_STORAGE_BUCKET: bucket,
    YOUPU_TEST_ENROLLMENT_HASH: enrollmentHash,
    YOUPU_TEST_ENROLLMENT_EXPIRES_AT: String(Date.now() + 60000)
  };
  const enrollment = createScopedCloud(sdk, settings, enrollmentEnv).sharedTest;
  assert.equal(enrollment.enrollmentFingerprint(context, enrollmentToken), testerHashes);
  assert.equal(enrollment.enrollmentFingerprint({ ...context, APPID: 'other-app' }, enrollmentToken), '');
  assert.equal(enrollment.enrollmentFingerprint(context, 'f'.repeat(64)), '');
  const expired = createScopedCloud(sdk, settings, { ...enrollmentEnv, YOUPU_TEST_ENROLLMENT_EXPIRES_AT: '0' }).sharedTest;
  assert.equal(expired.enrollmentFingerprint(context, enrollmentToken), '');
  const alreadyEnrolled = createScopedCloud(sdk, settings, { ...enrollmentEnv, YOUPU_TEST_OPENID_HASHES: testerHashes }).sharedTest;
  assert.equal(alreadyEnrolled.enrollmentFingerprint(context, enrollmentToken), '');
  const login = await main({ type: 'auth.login', envVersion: 'release' });
  assert.equal(login.success, true);
  assert.equal((await rawCollection('users').count()).total, 0);
  assert.equal((await rawCollection('test_users').count()).total, 1);
  assert.ok(visited.length && visited.every(name => name.startsWith('test_')));
  const purchase = { scope: 'personal', productId: 'youpu_vip_30d', requestId: 'fixture-order' };
  const order = await main({ type: 'payment.createOrder', ...purchase });
  assert.equal(order.success, true, JSON.stringify(order));
  assert.equal(order.data.mock, true);
  assert.equal(order.data.order.familyId, '');
  const orderId = order.data.order.orderId;
  assert.equal((await main({ type: 'payment.createOrder', ...purchase })).data.order.orderId, orderId);
  const paid = await main({ type: 'payment.mockComplete', orderId, requestId: 'fixture-paid' });
  assert.equal(paid.data?.order.status, 'fulfilled', JSON.stringify(paid));
  await main({ type: 'payment.mockComplete', orderId, requestId: 'fixture-paid-2' });
  assert.equal(db.all('test_membership_grants').length, 1);
  assert.equal((await main({ type: 'membership.status', scope: 'personal' })).data.membership.active, true);

  const family = await main({ type: 'family.create', name: '虚构家谱', startPerson: { name: '虚构人物', gender: 'male' }, requestId: 'fixture-family' });
  assert.equal(family.success, true, JSON.stringify(family));
  const familyId = family.data.family._id;
  const familyTwo = await main({ type: 'family.create', name: '虚构家谱乙', startPerson: { name: '虚构人物乙', gender: 'female' }, requestId: 'fixture-family-2' });
  assert.equal(familyTwo.success, true, JSON.stringify(familyTwo));
  const familyIdTwo = familyTwo.data.family._id;
  const oldStart = await main({ type: 'payment.createOrder', familyId, productId: 'youpu_vip_30d', requestId: 'fixture-old-start' });
  assert.equal(oldStart.code, 'MEMBERSHIP_UPDATE_REQUIRED');
  const status = id => main({ type: 'membership.status', scope: 'personal', familyId: id });
  assert.equal((await status(familyId)).data.membership.active, true);
  assert.equal((await status(familyIdTwo)).data.membership.active, true);
  for (let n = 0; n < 25; n += 1) {
    db.put('test_audit_logs', 'fixture-log-' + n, { familyId, createdAt: new Date(Date.now() - n * 3600000) });
  }
  assert.equal((await main({ type: 'family.activity.list', familyId, pageSize: 30 })).data.membershipRequired, false);
  assert.equal((await main({ type: 'family.backup.create', familyId, requestId: 'fixture-admin-backup' })).success, true);

  context = { APPID: settings.appId, OPENID: otherOpenid };
  const other = await main({ type: 'auth.login' });
  assert.equal(other.success, true);
  const otherId = other.data.user._id;
  assert.equal((await status(familyId)).code, 'NO_FAMILY_ACCESS');
  const viewerId = 'fm_' + createHash('sha256').update(familyId + ':' + otherOpenid).digest('hex').slice(0, 32);
  db.put('test_family_memberships', viewerId, { familyId, userId: otherId, role: 'viewer', status: 'active' });
  assert.equal((await status(familyId)).data.membership.active, false);
  const free = await main({ type: 'family.activity.list', familyId, pageSize: 30 });
  assert.equal(free.data.membershipRequired, true);
  assert.equal(free.data.items.length, 20);
  assert.equal((await main({ type: 'membership.listRecords', scope: 'personal' })).data.items.length, 0);
  assert.equal((await main({ type: 'payment.getOrder', orderId })).code, 'NO_PERMISSION');
  db.put('test_users', otherId, { ...db.get('test_users', otherId), personalProLifetime: true });
  assert.equal((await main({ type: 'family.backup.create', familyId, requestId: 'fixture-viewer-backup' })).code, 'NO_PERMISSION');

  context = { APPID: settings.appId, OPENID: openid };
  const refund = await main({ type: 'payment.mockRefund', orderId, requestId: 'fixture-refund' });
  assert.equal(refund.data?.order.status, 'refunded', JSON.stringify(refund));
  assert.equal((await main({ type: 'payment.mockRefund', orderId, requestId: 'fixture-refund-retry' })).data.order.status, 'refunded');
  assert.equal((await status(familyId)).data.membership.active, false);
  assert.equal(db.all('payment_orders').length, 0);

  db.put('test_families', familyId, { ...db.get('test_families', familyId), proLifetime: true });
  const inherited = await status(familyId);
  assert.equal(inherited.data.membership.active, true);
  assert.equal(inherited.data.personalMembership.active, false);
  assert.equal((await status(familyIdTwo)).data.membership.active, false);

  const upload = await main({ type: 'media.prepare', kind: 'user_avatar', requestId: 'fixture-media' });
  assert.match(upload.data?.cloudPath, /^youpu-test\/staging\//);
  t.mock.method(global, 'fetch', async url => {
    assert.equal(url, 'https://fixture.invalid/test');
    return new Response(null, { headers: { 'content-length': '1024' } });
  });
  const review = await main({
    type: 'media.complete', assetId: upload.data.assetId,
    fileId: 'cloud://' + settings.envId + '.' + bucket + '/' + upload.data.cloudPath,
    requestId: 'fixture-complete'
  });
  assert.equal(review.data?.moderationStatus, 'review', JSON.stringify(review));
  assert.equal(db.all('test_moderation_tasks').length, 1);
  assert.equal(db.all('moderation_tasks').length, 0);
  const reset = await main({ type: 'account.resetTest', envVersion: 'develop', expectedUserId: login.data.user._id, requestId: 'fixture-reset' });
  assert.equal(reset.success, true);
  assert.notEqual(reset.data.userId, login.data.user._id);
});

test('仓库小程序 API 按微信版本选定函数，测试失败时禁止回退', async t => {
  const oldWx = global.wx;
  const oldApp = global.getApp;
  t.after(() => { global.wx = oldWx; global.getApp = oldApp; });
  let version = 'develop';
  const calls = [];
  global.getApp = undefined;
  global.wx = {
    getAccountInfoSync: () => ({ miniProgram: { envVersion: version } }),
    cloud: { callFunction: async input => {
      calls.push(input.name);
      return { result: { success: false, code: 'FUNCTION_NOT_FOUND', message: '测试服务不可用' } };
    } }
  };
  const api = require('../miniprogram/utils/api');
  for (const [value, code] of [
    ['develop', 'TEST_RUNTIME_UNAVAILABLE'],
    ['future', 'TEST_RUNTIME_UNAVAILABLE'],
    ['trial', 'FUNCTION_NOT_FOUND'],
    ['release', 'FUNCTION_NOT_FOUND']
  ]) {
    version = value;
    await assert.rejects(api.call('auth.login'), { code });
  }
  assert.deepEqual(calls, ['youpuUserApiTest', 'youpuUserApiTest', 'youpuUserApi', 'youpuUserApi']);
  version = 'future';
  calls.length = 0;
  global.wx.cloud.callFunction = async ({ name }) => {
    calls.push(name);
    version = 'release';
    throw new Error('网络超时');
  };
  await assert.rejects(api.call('auth.login'));
  assert.deepEqual(calls, ['youpuUserApiTest', 'youpuUserApiTest']);

});

test('测试用户函数独立识别版本只接受已登记身份的加密请求，拒绝伪造、失效和错投', async t => {
  const { createClient, handle } = require('../deployment/shared-staging/ocr.cjs');
  const { envId, appId, userName } = await targets;
  const settings = { envId, appId, userName, functionName: userName, ocrVersion: '1' };
  const env = { JOB_DISPATCH_SECRET: 'a'.repeat(64), YOUPU_TEST_OPENID_HASHES: testerHashes,
    FAMILY_IMPORT_ENABLED: '1', SCF_FUNCTIONVERSION: '1' };
  const image = { ImageBase64: Buffer.from('fictional-photo').toString('base64') };
  let last, failure;
  const invoke = () => ({
    Invoke: async request => {
      assert.equal(request.FunctionName, userName);
      assert.equal(request.Namespace, envId);
      assert.equal(request.Qualifier, '1');
      assert.ok(!request.ClientContext.includes(image.ImageBase64));
      assert.ok(!request.ClientContext.includes(openid));
      last = JSON.parse(request.ClientContext);
      const reply = await handle(last, env, settings, () => ({
        RecognizeTableOCR: async data => {
          assert.deepEqual(data, image);
          return { TableDetections: ['fictional cells'], Data: 'unused' };
        },
        GeneralAccurateOCR: async () => {
          if (failure) throw failure;
          return { TextDetections: ['fictional text'] };
        }
      }));
      assert.equal(JSON.stringify(reply).includes('fictional'), false);
      return { Result: { InvokeResult: 0, RetMsg: JSON.stringify(reply) } };
    }
  });
  const client = createClient(env, settings, { APPID: appId, OPENID: openid }, invoke);
  assert.deepEqual(await client.RecognizeTableOCR(image), { TableDetections: ['fictional cells'] });
  assert.deepEqual(await client.GeneralAccurateOCR(image), { TextDetections: ['fictional text'] });
  failure = Object.assign(new Error('fictional private detail'), {
    code: 'FailedOperation.UnOpenError', requestId: '00000000-0000-0000-0000-000000000000'
  });
  await assert.rejects(client.GeneralAccurateOCR(image), error =>
    error.code === failure.code && error.requestId === failure.requestId && !error.message.includes('private'));
  const denied = async (event, changes = {}) => {
    const result = await handle(event, { ...env, ...changes }, settings, () => assert.fail('不应调用服务'));
    assert.equal(result.code, 'TEST_ACCESS_DENIED');
  };
  await denied({});
  await denied({ packet: last.packet.slice(4) });
  await denied(last, { JOB_DISPATCH_SECRET: 'b'.repeat(64) });
  await denied(last, { YOUPU_TEST_OPENID_HASHES: '' });
  await denied(last, { SCF_FUNCTIONVERSION: '$LATEST' });
  const expired = Date.now() + 15001;
  t.mock.method(Date, 'now', () => expired);
  await denied(last);
  assert.throws(() => createClient(env, settings, { APPID: 'wrong', OPENID: openid }, invoke));
});

test('独立识别代码仅进入已配置 OCR 的测试用户包', async t => {
  const { packageFunction } = await import('../deployment/shared-staging/package.mjs');
  const { userName, opsName } = await targets;
  for (const [name, enabled] of [[userName, true], [userName, false], [opsName, true]]) {
    const directory = mkdtempSync(join(tmpdir(), 'youpu-ocr-'));
    t.after(() => rmSync(directory, { force: true, recursive: true }));
    packageFunction(name, directory, { bucket, testerHashes, importSchemaReady: enabled, importOcrRegion: 'ap-shanghai' });
    const settings = JSON.parse(readFileSync(join(directory, name, 'shared-test-settings.json')));
    assert.equal(settings.ocrVersion, enabled && name === userName ? '1' : undefined);
    if (settings.ocrVersion) assert.ok(readFileSync(join(directory, name, 'shared-test-ocr.cjs')).length);
  }
});
