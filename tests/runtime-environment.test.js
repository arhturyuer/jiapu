const test = require('node:test');
const assert = require('node:assert/strict');

const { loadEnvironment } = require('./helpers/test-environment');

function runtime(version) {
  return {
    getAccountInfoSync: function () {
      return { miniProgram: { envVersion: version } };
    }
  };
}

test('仓库小程序开发版走共享测试区，直接上传的体验版和正式版走生产', function () {
  const environment = loadEnvironment();
  for (const [version, active, userApi] of [
    ['develop', 'staging', 'youpuUserApiTest'],
    ['trial', 'production', 'youpuUserApi'],
    ['release', 'production', 'youpuUserApi'],
    ['future', 'staging', 'youpuUserApiTest']
  ]) {
    const route = environment.resolveRuntimeEnvironment(runtime(version));
    assert.equal(route.active, active, version);
    assert.equal(route.environment.userApi, userApi);
    assert.equal(route.runtimeVersion, version);
  }
});

test('仓库小程序遇到账号信息缺失或异常时仍使用 staging', function () {
  const environment = loadEnvironment();
  assert.equal(environment.resolveRuntimeEnvironment(null).active, 'staging');
  assert.equal(environment.resolveRuntimeEnvironment({
    getAccountInfoSync: function () { throw new Error('unsupported'); }
  }).active, 'staging');
  assert.equal(environment.resolveRuntimeEnvironment(runtime('')).runtimeVersion, 'unknown');
});

test('两个区连接同一环境并使用不同函数', function () {
  const { environments } = loadEnvironment();
  assert.equal(environments.staging.cloudEnv, 'cloud1-d5gs5yj4l283d9c6d');
  assert.equal(environments.production.cloudEnv, environments.staging.cloudEnv);
  assert.equal(environments.staging.userApi, 'youpuUserApiTest');
  assert.equal(environments.production.userApi, 'youpuUserApi');
});
