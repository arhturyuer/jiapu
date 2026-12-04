const test = require('node:test');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { join, resolve } = require('node:path');

const root = resolve(__dirname, '..');
const prepare = join(root, 'deployment/prepare-miniprogram.mjs');

function packageDir(t) {
  const dir = mkdtempSync(join(tmpdir(), 'youpu package '));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function build(target, dir, env) {
  return spawnSync(process.execPath, [prepare, target, dir], {
    encoding: 'utf8',
    env: { ...process.env, ALLOW_PRODUCTION: '', TARGET_ENV_ID: '', ...env }
  });
}

test('生产构建缺少确认或正式环境 ID 时拒绝生成', t => {
  const dir = packageDir(t);
  assert.equal(build('production', dir, { TARGET_ENV_ID: 'cloud1-d5gs5yj4l283d9c6d' }).status, 2);
  assert.equal(build('production', dir, { ALLOW_PRODUCTION: '1', TARGET_ENV_ID: 'fixture-staging' }).status, 2);
  assert.deepEqual(readdirSync(dir), []);
});

test('送审包和共享测试包的实际登录请求与版本信息无关', async t => {
  const stagingDir = packageDir(t);
  const productionDir = packageDir(t);
  const sourceTarget = join(root, 'miniprogram/config/build-target.js');
  const originalTarget = readFileSync(sourceTarget, 'utf8');
  const staging = build('staging', stagingDir);
  assert.equal(staging.status, 0, staging.stderr);
  const production = build('production', productionDir, {
    ALLOW_PRODUCTION: '1',
    TARGET_ENV_ID: 'cloud1-d5gs5yj4l283d9c6d'
  });
  assert.equal(production.status, 0, production.stderr);
  assert.equal(readFileSync(sourceTarget, 'utf8'), originalTarget);

  const previousWx = global.wx;
  t.after(() => { global.wx = previousWx; });
  const versions = ['develop', 'trial', 'release', 'future', '', null];
  for (const [dir, userApi] of [[stagingDir, 'youpuUserApiTest'], [productionDir, 'youpuUserApi']]) {
    assert.ok(existsSync(join(dir, 'miniprogram/app.json')));
    assert.ok(!existsSync(join(dir, 'miniprogram/config/env.local.js')));
    assert.ok(!existsSync(join(dir, 'project.private.config.json')));
    const api = require(join(dir, 'miniprogram/utils/api.js'));
    const codeFile = require(join(dir, 'miniprogram/utils/poster-code-file.js'));
    for (const version of versions) {
      const calls = [];
      global.wx = {
        cloud: { callFunction: async ({ name, data }) => {
          calls.push({ name, type: data.type });
          return name === 'youpuUserApiTest'
            ? { result: { success: false, code: 'TEST_ACCESS_DENIED' } }
            : { result: { success: true, data: { user: { _id: 'fixture-new-user' } } } };
        } }
      };
      if (version !== null) {
        global.wx.getAccountInfoSync = () => ({ miniProgram: { envVersion: version } });
      }
      if (dir === stagingDir) {
        await assert.rejects(api.call('auth.login'), { code: 'TEST_ACCESS_DENIED' });
        assert.equal(codeFile.environmentVersion(), 'develop');
      } else {
        assert.equal((await api.call('auth.login')).user._id, 'fixture-new-user');
        assert.equal(codeFile.environmentVersion(), version === 'trial' ? 'trial' : 'release');
      }
      assert.deepEqual(calls, [{ name: userApi, type: 'auth.login' }]);
    }
  }
});
