import { cpSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { PRODUCTION_ENV_ID } from './target-guard.mjs';

const require = createRequire(import.meta.url);
const projectPath = resolve(import.meta.dirname, '..');
const [target, outputDir, ...extraArgs] = process.argv.slice(2);

function verifyRouting(project, target) {
  const { resolveRuntimeEnvironment } = require(resolve(project, 'miniprogram/config/env.js'));
  const runtimes = [
    ['develop', 'staging'],
    ['trial', 'production'],
    ['release', 'production'],
    ['future', 'staging'],
    ['', 'staging']
  ].map(([envVersion, runtimeTarget]) => [
    { getAccountInfoSync: () => ({ miniProgram: { envVersion } }) }, runtimeTarget
  ]);
  runtimes.push(
    [{}, 'staging'],
    [{ getAccountInfoSync() { throw new Error('不可用'); } }, 'staging']
  );
  for (const [runtime, runtimeTarget] of runtimes) {
    const expectedTarget = target === 'runtime' ? runtimeTarget : target;
    const expectedApi = expectedTarget === 'production' ? 'youpuUserApi' : 'youpuUserApiTest';
    const route = resolveRuntimeEnvironment(runtime);
    if (route.active !== expectedTarget || route.environment.cloudEnv !== PRODUCTION_ENV_ID ||
        route.environment.userApi !== expectedApi) {
      throw new Error(`小程序构建路由不匹配：${target}/${route.runtimeVersion} 应调用 ${expectedApi}。`);
    }
  }
}

try {
  if (!['staging', 'production'].includes(target) || !outputDir || extraArgs.length) {
    throw new Error('用法：node deployment/prepare-miniprogram.mjs {staging|production} <空临时目录>');
  }
  if (target === 'production' &&
      (process.env.TARGET_ENV_ID !== PRODUCTION_ENV_ID || process.env.ALLOW_PRODUCTION !== '1')) {
    throw new Error('生产包要求正式环境 ID 和 ALLOW_PRODUCTION=1。');
  }
  const output = resolve(outputDir);
  if (readdirSync(output).length) throw new Error('小程序构建目录必须为空。');

  verifyRouting(projectPath, 'runtime');
  const config = JSON.parse(readFileSync(resolve(projectPath, 'project.config.json'), 'utf8'));
  if (config.miniprogramRoot !== 'miniprogram/' || config.srcMiniprogramRoot !== 'miniprogram/') {
    throw new Error('小程序项目目录与打包配置不一致。');
  }
  delete config.cloudfunctionRoot;
  writeFileSync(resolve(output, 'project.config.json'), JSON.stringify(config, null, 2) + '\n');
  const localConfig = resolve(projectPath, 'miniprogram/config/env.local.js');
  cpSync(resolve(projectPath, 'miniprogram'), resolve(output, 'miniprogram'), {
    recursive: true,
    filter: source => source !== localConfig
  });
  writeFileSync(resolve(output, 'miniprogram/config/build-target.js'), `module.exports = '${target}';\n`);
  verifyRouting(output, target);
} catch (error) {
  console.error(error.message);
  process.exitCode = 2;
}
