#!/usr/bin/env node
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { resolve } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { assertDeploymentTarget } from './target-guard.mjs';
import { syncIndexes } from './sync-indexes.mjs';
import { assertSharedTarget, envId, prefix, appId, userName, opsName, jobName, functions, testCollections } from './shared-staging/targets.mjs';
import { functionDefinition, packageFunction } from './shared-staging/package.mjs';
import { mergeTestFunctionRules, mergeTestStorageRule, parseRule } from './shared-staging/rules.mjs';

const root = resolve(import.meta.dirname, '..');
const pnpm = process.env.PNPM_BIN || 'pnpm';
const targetEnv = process.env.TARGET_ENV_ID;
const [action, name, extra] = process.argv.slice(2);
const hostPath = '/' + prefix;
const functionNames = [jobName, opsName, userName];

function run(command, args, label, options = {}) {
  const result = spawnSync(command, args, {
    cwd: root, encoding: 'utf8', maxBuffer: 32 * 1024 * 1024, ...options
  });
  if (result.status !== 0) throw new Error(label + '失败' + (result.error?.code ? ' (' + result.error.code + ')' : ''));
  return result.stdout || '';
}

function cli(args, label, json = true, options) {
  const local = process.env.TCB_BIN;
  const output = run(local || pnpm, (local ? [] : ['--package=@cloudbase/cli@latest', 'dlx', 'tcb']).concat(
    args, json ? ['--json'] : []), label, options);
  if (!json) return;
  const start = output.indexOf('{');
  if (start < 0) throw new Error(label + '未返回 JSON');
  const data = JSON.parse(output.slice(start));
  if (data.success === false || data.Response?.Error || data.data?.Error) throw new Error(label + '返回错误');
  return data.data || data.Response || data;
}

function api(action, body) {
  const result = cli(['api', 'tcb', action, '--api-version', '2018-06-08', '--body', JSON.stringify(body)], action);
  return result.Data || result;
}

function cloudMetadata() {
  const { EnvList } = api('DescribeEnvs', { EnvId: envId });
  const actual = EnvList?.find(item => item.EnvId === envId);
  const bucket = actual?.Storages?.[0]?.Bucket;
  const instanceId = actual?.Databases?.[0]?.InstanceId;
  if (!bucket || !instanceId) throw new Error('共享环境数据库或存储元数据不完整');
  return { bucket, instanceId };
}

function deployConfig(metadata) {
  const bootstrapSecret = process.env.SHARED_STAGING_BOOTSTRAP_SECRET || '';
  const dispatchSecret = process.env.SHARED_STAGING_JOB_SECRET || '';
  const testerHashes = process.env.SHARED_STAGING_OPENID_HASHES || '';
  const operatorUid = process.env.SHARED_STAGING_OPERATOR_UID || '';
  const hash = process.env.SHARED_STAGING_ENROLLMENT_TOKEN_HASH || '';
  const expiresAt = process.env.SHARED_STAGING_ENROLLMENT_EXPIRES_AT || '';
  const enrollment = hash || expiresAt ? { hash, expiresAt } : undefined;
  if (![bootstrapSecret, dispatchSecret].every(secret => /^[a-f0-9]{64}$/.test(secret)) ||
      bootstrapSecret === dispatchSecret) {
    throw new Error('共享测试区需要两个独立的 32 字节十六进制密钥');
  }
  if (testerHashes && !/^[a-f0-9]{64}(,[a-f0-9]{64})*$/.test(testerHashes)) throw new Error('测试账号 SHA-256 名单格式无效');
  if (enrollment && (testerHashes || !/^[a-f0-9]{64}$/.test(hash) || !/^\d{13}$/.test(expiresAt) ||
      Number(expiresAt) <= Date.now() || Number(expiresAt) > Date.now() + 30 * 60000)) {
    throw new Error('首次测试账号登记凭证无效');
  }
  if (action === 'function' && name === userName && !testerHashes && !enrollment) {
    throw new Error('更新测试用户函数需要测试账号名单或限时的首次登记凭证');
  }
  if (!/^[\w-]{1,128}$/.test(operatorUid)) throw new Error('缺少独立测试运营账号 UID');
  const importSchemaReady = process.env.SHARED_STAGING_FAMILY_IMPORT_SCHEMA_READY === '1';
  const importOcrRegion = process.env.SHARED_STAGING_FAMILY_IMPORT_OCR_REGION || '';
  if (importOcrRegion && !/^[a-z]{2}-[a-z0-9-]{2,30}$/.test(importOcrRegion)) throw new Error('家谱识别测试地域无效');
  return { ...metadata, bootstrapSecret, dispatchSecret, testerHashes, operatorUid, enrollment, importSchemaReady, importOcrRegion };
}

function functionRules() {
  const [current] = api('DescribeResourcePermission', { EnvId: envId, ResourceType: 'function' }).PermissionList || [];
  if (current?.Permission !== 'CUSTOM') throw new Error('共享环境需要现有 CUSTOM 云函数权限基线');
  return parseRule(current.SecurityRule);
}

function productionFunctionBaseline() {
  const baseline = {};
  for (const name of ['youpuUserApi', 'youpuOpsApi', 'youpuJobs', 'youpuPaymentNotifyV2']) {
    const detail = cli(['fn', 'detail', name, '-e', envId], name + '生产配置回读');
    baseline[name] = {
      runtime: detail.Runtime,
      timeout: detail.Timeout,
      memory: detail.MemorySize,
      role: detail.Role,
      modified: detail.ModTime,
      codeSize: detail.CodeSize,
      codeHash: detail.CodeSha256,
      variables: Object.fromEntries((detail.Environment?.Variables || []).map(item => [item.Key, item.Value])),
      triggers: Object.fromEntries((detail.Triggers || []).map(item => [item.TriggerName, item]))
    };
  }
  return baseline;
}

function storageRules() {
  const current = cli(['storage', 'rules', 'get', '-e', envId], '存储规则回读');
  const permission = current.Permission || current.permission || current.acl || current.Acl;
  if (permission === 'PRIVATE') return { permission };
  if (permission !== 'CUSTOM') throw new Error('共享环境需要现有 PRIVATE 或 CUSTOM 存储基线');
  return { permission, rule: parseRule(current.SecurityRule || current.securityRule || current.rule || current.Rule) };
}

function assertInitialized() {
  const currentFunctions = functionRules();
  const currentStorage = storageRules();
  if (!isDeepStrictEqual(currentFunctions, mergeTestFunctionRules(currentFunctions)) ||
      (currentStorage.rule && !isDeepStrictEqual(currentStorage.rule, mergeTestStorageRule(currentStorage.rule)))) {
    throw new Error('共享测试区尚未完成首次授权初始化');
  }
}

function enableTestRules(beforeFunctions, beforeStorage) {
  const nextFunctions = mergeTestFunctionRules(beforeFunctions);
  const nextStorage = beforeStorage.rule && mergeTestStorageRule(beforeStorage.rule);
  if (!isDeepStrictEqual(beforeFunctions, functionRules()) || !isDeepStrictEqual(beforeStorage, storageRules())) {
    throw new Error('共享规则在初始化期间发生变化，请重新核对');
  }
  if (nextStorage && !isDeepStrictEqual(nextStorage, beforeStorage.rule)) {
    cli(['storage', 'rules', 'update', '--acl', 'CUSTOM', '--rule', JSON.stringify(nextStorage), '-e', envId], '测试图片规则合并');
  }
  if (!isDeepStrictEqual(beforeFunctions, nextFunctions)) {
    const result = api('ModifyResourcePermission', {
      EnvId: envId, ResourceType: 'function', Permission: 'CUSTOM', SecurityRule: JSON.stringify(nextFunctions)
    });
    if (!result.Success) throw new Error('测试函数规则合并失败');
  }
  if (!isDeepStrictEqual(functionRules(), nextFunctions) ||
      !isDeepStrictEqual(storageRules(), nextStorage ? { ...beforeStorage, rule: nextStorage } : beforeStorage)) {
    throw new Error('共享权限回读与合并结果不一致');
  }
}

function withTempDirectory(callback) {
  const directory = mkdtempSync(resolve(tmpdir(), 'youpu-shared-test-'));
  try { return callback(directory); }
  finally { rmSync(directory, { recursive: true, force: true }); }
}

function verifyFunction(functionName, config) {
  assertSharedTarget(targetEnv, 'function', functionName);
  const expected = functionDefinition(functionName, config);
  const actual = cli(['fn', 'detail', functionName, '-e', envId], functionName + '配置回读');
  const variables = Object.fromEntries((actual.Environment?.Variables || []).map(item => [item.Key, item.Value]));
  const triggers = (actual.Triggers || []).map(trigger => ({
    name: trigger.TriggerName, type: trigger.Type, config: JSON.parse(trigger.TriggerDesc || '{}').cron
  })).sort((a, b) => a.name.localeCompare(b.name));
  const expectedTriggers = (expected.triggers || []).sort((a, b) => a.name.localeCompare(b.name));
  if (actual.Runtime !== expected.runtime || actual.Status !== 'Active' || actual.AvailableStatus !== 'Available' ||
      Number(actual.Timeout) !== expected.timeout || Number(actual.MemorySize) !== expected.memorySize ||
      !isDeepStrictEqual(variables, expected.envVariables) || !isDeepStrictEqual(triggers, expectedTriggers) ||
      (functionName === jobName && ![false, 'FALSE'].includes(actual.InstallDependency))) {
    throw new Error(functionName + '运行配置与测试部署清单不一致');
  }
  console.log(functionName + ' 配置回读通过');
}

function deployFunction(functionName, config) {
  assertSharedTarget(targetEnv, 'function', functionName);
  if (functionName === jobName) {
    run(process.execPath, ['deployment/build-jobs.mjs'], '构建 Linux 任务依赖', { stdio: 'inherit' });
  }
  withTempDirectory(directory => {
    const manifest = packageFunction(functionName, directory, config);
    cli(['--config-file', manifest, 'fn', 'deploy', functionName, '--force', '--yes', '-e', envId],
      functionName + '部署', false);
  });
  verifyFunction(functionName, config);
}

function applyWechatOpenApi(config) {
  assertSharedTarget(targetEnv, 'function', userName);
  if (!config.testerHashes) throw new Error('应用测试微信云调用权限前需要测试账号名单');
  const directory = mkdtempSync(resolve(tmpdir(), 'youpu-test-openapi-'));
  let pending = false;
  try {
    const manifest = packageFunction(userName, directory, config);
    rmSync(manifest);
    const result = run(process.env.WECHAT_IDE_BIN || 'wechatide', [
      '-c', 'Codex', 'cloud_fn_deploy', '--appid', appId, '--env', envId,
      '--path', resolve(directory, userName), '--remote-npm-install'
    ], '应用测试微信云调用权限');
    const response = JSON.parse(result.slice(result.indexOf('{')));
    const data = response.result || response.data || response;
    const taskId = data.taskId || response.taskId;
    if (taskId) {
      pending = true;
      console.log('待开发者工具确认任务 ' + taskId + '，临时包 ' + directory);
      return false;
    }
    if (response.ok === false || data.success === false) throw new Error('开发者工具未应用测试微信云调用权限');
    verifyFunction(userName, config);
    return true;
  } finally {
    if (!pending) rmSync(directory, { recursive: true, force: true });
  }
}

function bootstrap(config, collectionsOnly) {
  assertSharedTarget(targetEnv, 'function', jobName);
  const output = withTempDirectory(directory => {
    const file = resolve(directory, 'bootstrap.json');
    writeFileSync(file, JSON.stringify({
      action: 'system.bootstrap', secret: config.bootstrapSecret, collectionsOnly,
      initialOperatorAuthUid: config.operatorUid, initialOperatorName: '共享测试区超级管理员'
    }), { mode: 0o600 });
    return cli(['fn', 'invoke', jobName, '-d', '@' + file, '-e', envId], '测试集合初始化');
  });
  const result = output.RetMsg || output.retMsg || output;
  if (parseRule(result)?.success !== true) throw new Error('测试集合初始化未返回成功');
}

function collectionRules(write) {
  for (const collection of testCollections) {
    assertSharedTarget(targetEnv, 'collection', collection);
    if (!write) continue;
    const result = api('ModifyResourcePermission', {
      EnvId: envId, ResourceType: 'collection', Resource: collection, Permission: 'ADMINONLY'
    });
    if (!result.Success) throw new Error(collection + ' 权限写入失败');
  }
  const current = api('DescribeResourcePermission', { EnvId: envId, ResourceType: 'collection', Resources: testCollections });
  const byName = new Map((current.PermissionList || []).map(item => [item.Resource, item.Permission]));
  if (testCollections.some(collection => byName.get(collection) !== 'ADMINONLY')) throw new Error('测试集合权限回读失败');
}

function indexes({ instanceId }, verifyOnly) {
  const manifest = JSON.parse(readFileSync(resolve(root, 'deployment/database-indexes.json')));
  const entries = Object.entries(manifest.indexes).map(([logicalName, definitions]) => {
    const collection = 'test_' + logicalName;
    assertSharedTarget(targetEnv, 'collection', collection);
    return [collection, definitions];
  });
  syncIndexes({ envId, instanceId, entries, callApi: api, verifyOnly });
}

function deployHosting() {
  assertSharedTarget(targetEnv, 'hosting', hostPath);
  withTempDirectory(directory => {
    const dist = resolve(directory, 'admin');
    run(pnpm, ['--dir', 'admin', 'run', 'build', '--outDir', dist], '测试后台构建', {
      stdio: 'inherit', env: { ...process.env, VITE_CLOUDBASE_ENV: envId, VITE_OPS_FUNCTION: opsName }
    });
    const entry = readFileSync(resolve(dist, 'index.html'), 'utf8');
    if (!entry.includes('src="' + hostPath + 'assets/')) throw new Error('测试后台构建路径不匹配');
    cli(['hosting', 'deploy', dist, prefix, '--verify', '-e', envId], '测试后台托管部署', false, { stdio: 'inherit' });
  });
  console.log('测试后台验收路径 ' + hostPath);
}

function main() {
  if (extra || (action === 'function' ? !Object.hasOwn(functions, name || '') : name !== undefined) ||
      !['plan', 'initialize', 'function', 'wechat-openapi', 'indexes', 'hosting', 'verify'].includes(action)) {
    throw new Error('用法: node deployment/deploy-shared-staging.mjs {plan|initialize|function <测试函数名>|wechat-openapi|indexes|hosting|verify}');
  }
  if (targetEnv !== envId) throw new Error('必须显式指定共享环境 TARGET_ENV_ID');
  if (action === 'initialize') {
    assertDeploymentTarget(targetEnv, '共享环境首次初始化');
    if (process.env.DEPLOYMENT_TARGET !== 'production') throw new Error('首次初始化需要 production 授权');
    deployConfig({});
    run('bash', ['deployment/preflight.sh'], '现有生产预检', {
      stdio: 'inherit', env: { ...process.env, PREFLIGHT_MODE: 'production' }
    });
    // The production gate above authorizes shared rule changes. Resource writes
    // below still pass the test-only allowlists.
    process.env.DEPLOYMENT_TARGET = 'shared-staging';
  }
  assertSharedTarget(targetEnv, 'hosting', hostPath);
  if (action === 'plan') {
    console.log(JSON.stringify({ target: 'shared-staging', envId, functions: functionNames, collections: testCollections, hostPath }, null, 2));
    return;
  }

  console.log('云端操作目标 shared-staging / ' + envId);
  if (action !== 'initialize') assertInitialized();
  const metadata = cloudMetadata();
  if (action === 'initialize') {
    const config = deployConfig(metadata);
    if (!config.testerHashes) console.log('测试账号名单为空，测试用户入口保持关闭');
    const baseline = productionFunctionBaseline();
    const beforeFunctions = functionRules();
    const beforeStorage = storageRules();
    mergeTestFunctionRules(beforeFunctions);
    if (beforeStorage.rule) mergeTestStorageRule(beforeStorage.rule);
    for (const fn of functionNames) deployFunction(fn, config);
    bootstrap(config, true);
    collectionRules(true);
    indexes(metadata, false);
    bootstrap(config, false);
    enableTestRules(beforeFunctions, beforeStorage);
    if (!isDeepStrictEqual(baseline, productionFunctionBaseline())) throw new Error('生产函数配置在初始化期间发生变化');
    console.log('生产函数配置前后回读一致');
    deployHosting();
  } else if (action === 'function') {
    deployFunction(name, deployConfig(metadata));
  } else if (action === 'wechat-openapi') {
    if (!applyWechatOpenApi(deployConfig(metadata))) {
      process.exitCode = 2;
      return;
    }
  } else if (action === 'indexes') {
    collectionRules(false);
    indexes(metadata, false);
  } else if (action === 'hosting') {
    deployHosting();
  } else if (action === 'verify') {
    const config = deployConfig(metadata);
    for (const fn of functionNames) verifyFunction(fn, config);
    collectionRules(false);
    indexes(metadata, true);
  }
  console.log('实际目标 shared-staging / ' + envId + '，后台验收路径 ' + hostPath);
}

try { main(); }
catch (error) { console.error(error.message); process.exitCode = 1; }
