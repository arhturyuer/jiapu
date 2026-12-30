import { cpSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { verifyJobsPackage } from '../jobs-package.mjs';
import { envId, prefix, appId, functions, userName, opsName, jobName, timer, taskTimer, collections } from './targets.mjs';

const root = resolve(import.meta.dirname, '../..');
const definitions = JSON.parse(readFileSync(resolve(root, 'deployment/cloudbaserc.example.json'))).functions;
const sourceImport = "const cloud = require('wx-server-sdk');";

export function functionDefinition(functionName, config) {
  const source = definitions.find(item => item.name === functions[functionName]);
  if (!source) throw new Error('未知测试函数');
  const envVariables = { YOUPU_TEST_STORAGE_BUCKET: config.bucket };
  if (functionName !== opsName) Object.assign(envVariables, {
    JOB_FUNCTION_NAME: jobName,
    JOB_FUNCTION_NAMESPACE: envId,
    JOB_DISPATCH_SECRET: config.dispatchSecret
  });
  if (functionName === jobName) {
    envVariables.BOOTSTRAP_SECRET = config.bootstrapSecret;
    if (config.importSchemaReady) envVariables.FAMILY_IMPORT_SCHEMA_READY = '1';
  }
  if (functionName === userName) Object.assign(envVariables, {
    PAYMENT_MODE: 'mock',
    CONTENT_MODERATION_MODE: 'strict',
    ...(config.importSchemaReady ? { FAMILY_IMPORT_ENABLED: '1' } : {}),
    ...(config.importSchemaReady && config.importOcrRegion ? { FAMILY_IMPORT_OCR_REGION: config.importOcrRegion } : {}),
    ...(config.testerHashes ? { YOUPU_TEST_OPENID_HASHES: config.testerHashes } : {}),
    ...(config.enrollment ? {
      YOUPU_TEST_ENROLLMENT_HASH: config.enrollment.hash,
      YOUPU_TEST_ENROLLMENT_EXPIRES_AT: config.enrollment.expiresAt
    } : {})
  });
  return {
    name: functionName,
    handler: source.handler,
    runtime: source.runtime,
    timeout: source.timeout,
    memorySize: source.memorySize,
    installDependency: source.installDependency,
    envVariables,
    ...(functionName === jobName ? { triggers: [
      { name: timer, type: 'timer', config: '0 30 3 * * * *' },
      { name: taskTimer, type: 'timer', config: '0 * * * * * *' }
    ] } : {})
  };
}

export function packageFunction(functionName, directory, config) {
  const definition = functionDefinition(functionName, config);
  const source = functionName === jobName ? verifyJobsPackage(root) : resolve(root, 'cloudfunctions', functions[functionName]);
  const dir = resolve(directory, functionName);
  mkdirSync(dir);
  for (const entry of readdirSync(source, { withFileTypes: true })) {
    if (entry.name.startsWith('.') || ['config.json', 'index.js', 'pnpm-workspace.yaml'].includes(entry.name) ||
        (functionName !== jobName && entry.name === 'node_modules')) continue;
    cpSync(resolve(source, entry.name), resolve(dir, entry.name), { recursive: true });
  }
  const entry = readFileSync(resolve(source, 'index.js'), 'utf8');
  if (entry.split(sourceImport).length !== 2) throw new Error('函数入口的 SDK 导入不符合打包约定');
  writeFileSync(resolve(dir, 'application.js'), entry.replace(sourceImport, "const cloud = require('./shared-test-cloud');"));
  cpSync(resolve(import.meta.dirname, 'entry.cjs'), resolve(dir, 'index.js'));
  cpSync(resolve(import.meta.dirname, 'cloud.cjs'), resolve(dir, 'shared-test-runtime.cjs'));
  if (functionName !== opsName) {
    cpSync(resolve(import.meta.dirname, 'dispatcher.cjs'), resolve(dir, 'job-dispatcher.js'));
  }
  const isolatedOcr = functionName === userName && config.importSchemaReady && config.importOcrRegion;
  if (isolatedOcr) cpSync(resolve(import.meta.dirname, 'ocr.cjs'), resolve(dir, 'shared-test-ocr.cjs'));
  writeFileSync(resolve(dir, 'shared-test-settings.json'), JSON.stringify({
    envId, prefix, appId, functionName, userName, opsName, jobName, timer, taskTimer, collections,
    ...(isolatedOcr ? { ocrVersion: '1' } : {})
  }));
  writeFileSync(resolve(dir, 'shared-test-cloud.js'), [
    "const { createScopedCloud } = require('./shared-test-runtime.cjs');",
    "module.exports = createScopedCloud(require('wx-server-sdk'), require('./shared-test-settings.json'), process.env);",
    ''
  ].join('\n'));
  const openapi = functionName === userName ? ['security.msgSecCheck', 'wxacode.getUnlimited'] : [];
  writeFileSync(resolve(dir, 'config.json'), JSON.stringify({ permissions: { openapi } }));
  const manifest = resolve(directory, 'cloudbaserc.json');
  writeFileSync(manifest, JSON.stringify({ envId, functions: [{ ...definition, dir }] }), { mode: 0o600 });
  return manifest;
}
