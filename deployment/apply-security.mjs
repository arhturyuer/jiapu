#!/usr/bin/env node

import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { mergeTestFunctionRules, mergeTestStorageRule, parseRule, testFunctionRules } from './shared-staging/rules.mjs';
import { assertDeploymentTarget } from './target-guard.mjs';

const envId = process.argv[2];
const storageBucket = process.argv[3];
const functionRulesFile = process.argv[4] || 'deployment/security/function-rules.json';

if (!envId || !storageBucket) {
  console.error('用法: PNPM_BIN=pnpm node deployment/apply-security.mjs <环境ID> <存储桶> [云函数规则文件]');
  process.exit(2);
}
assertDeploymentTarget(envId, '安全规则部署');

const root = resolve(import.meta.dirname, '..');
const pnpm = process.env.PNPM_BIN || 'pnpm';
const collections = [
  'users',
  'system_config',
  'families',
  'family_memberships',
  'user_family_preferences',
  'persons',
  'relations',
  'invitations',
  'change_requests',
  'audit_logs',
  'media_assets',
  'moderation_tasks',
  'reports',
  'notifications',
  'operators',
  'account_deletion_requests',
  'idempotency_records',
  'backup_manifests',
  'profile_sync_tasks',
  'rate_limits',
  'export_tasks',
  'family_copy_tasks',
  'family_copy_chunks',
  'family_import_drafts',
  'payment_orders',
  'payment_events',
  'membership_grants',
  'membership_codes',
  'membership_redemptions',
  'commerce_metrics_daily',
  'feedback_group_settings',
  'example_templates',
  'example_template_versions',
  'analytics_activity_daily',
  'analytics_daily',
  'analytics_reports',
  'analytics_snapshots',
  'analytics_snapshot_items',
  'analytics_history',
  'growth_visitors',
  'growth_events',
  'guides',
  'guide_assets',
  'share_metrics_daily'
];

function readRule(file) {
  return JSON.parse(readFileSync(resolve(root, file), 'utf8'));
}

function callApi(action, body) {
  const result = spawnSync(pnpm, [
    '--package=@cloudbase/cli@latest', 'dlx', 'tcb',
    'api', 'tcb', action,
    '--api-version', '2018-06-08',
    '--body', JSON.stringify(body),
    '--json'
  ], {
    cwd: root,
    encoding: 'utf8',
    env: process.env,
    maxBuffer: 20 * 1024 * 1024
  });
  if (result.status !== 0) {
    throw new Error((result.stderr || result.stdout || action + ' 调用失败').trim());
  }
  const output = result.stdout || '';
  const start = output.indexOf('{');
  if (start < 0) throw new Error(action + ' 未返回 JSON');
  const response = JSON.parse(output.slice(start)).data || {};
  return response.Data || response;
}

function callCli(args) {
  const result = spawnSync(pnpm, [
    '--package=@cloudbase/cli@latest', 'dlx', 'tcb'
  ].concat(args), {
    cwd: root,
    encoding: 'utf8',
    env: process.env,
    maxBuffer: 20 * 1024 * 1024
  });
  if (result.status !== 0) {
    throw new Error(([result.stderr, result.stdout].filter(Boolean).join('\n') || args.join(' ') + ' 调用失败').trim());
  }
  const output = result.stdout || '';
  const start = output.indexOf('{');
  if (start < 0) return {};
  return JSON.parse(output.slice(start)).data || {};
}

function normalizedRule(rule) {
  if (!rule) return '';
  return JSON.stringify(typeof rule === 'string' ? JSON.parse(rule) : rule);
}

function applyPermission(body) {
  const result = callApi('ModifyResourcePermission', body);
  if (!result.Success) throw new Error(body.ResourceType + ' 权限写入失败');
}

function describe(resourceType, resources) {
  const body = { EnvId: envId, ResourceType: resourceType };
  if (resources && resources.length) body.Resources = resources;
  return callApi('DescribeResourcePermission', body).PermissionList || [];
}

for (const collection of collections) {
  applyPermission({
    EnvId: envId,
    ResourceType: 'collection',
    Resource: collection,
    Permission: 'ADMINONLY'
  });
}

const collectionPermissions = describe('collection', collections);
const collectionPermissionMap = new Map(collectionPermissions.map(function (item) {
  return [item.Resource, item.Permission];
}));
for (const collection of collections) {
  if (collectionPermissionMap.get(collection) !== 'ADMINONLY') {
    throw new Error(collection + ' 未成功设为 ADMINONLY');
  }
}
console.log('数据库权限已校验：' + collections.length + ' 个集合均为 ADMINONLY');

let functionRules = readRule(functionRulesFile);
const production = process.env.DEPLOYMENT_TARGET === 'production';
const currentFunctions = production ? parseRule(describe('function')[0]?.SecurityRule) : null;
const sharedInitialized = currentFunctions && Object.keys(testFunctionRules).some(name => Object.hasOwn(currentFunctions, name));
if (sharedInitialized) {
  mergeTestFunctionRules(currentFunctions);
  functionRules = mergeTestFunctionRules(functionRules);
}
applyPermission({
  EnvId: envId,
  ResourceType: 'function',
  Permission: 'CUSTOM',
  SecurityRule: JSON.stringify(functionRules)
});
const functionPermission = describe('function')[0];
if (!functionPermission || functionPermission.Permission !== 'CUSTOM' ||
    normalizedRule(functionPermission.SecurityRule) !== normalizedRule(functionRules)) {
  throw new Error('云函数安全规则回读校验失败');
}
console.log('云函数安全规则已校验：用户接口需登录，后台任务禁止客户端调用');

const baselineStorage = readRule('deployment/security/storage-private-staging.json');
const storageRules = sharedInitialized ? mergeTestStorageRule(baselineStorage) : baselineStorage;
let customStorageApplied = false;
try {
  callCli([
    '--verbose', 'storage', 'rules', 'update',
    '--acl', 'CUSTOM',
    '--rule', JSON.stringify(storageRules),
    '--json',
    '-e', envId
  ]);
  customStorageApplied = true;
} catch (error) {
  const storageRuleError = String(error.message || '');
  const isPersonalPlanRestriction = storageRuleError.includes('OperationDenied.FreePackageDenied') ||
    (storageRuleError.includes('ModifyStorageSafeRule') && storageRuleError.includes('rule invalid'));
  if (!isPersonalPlanRestriction || process.env.ALLOW_PERSONAL_PRIVATE_STORAGE !== '1') throw error;
}
const storagePermission = callCli(['storage', 'rules', 'get', '--json', '-e', envId]);
const storagePermissionName = storagePermission.Permission || storagePermission.permission || storagePermission.acl || storagePermission.Acl;
const storagePermissionRule = storagePermission.SecurityRule || storagePermission.securityRule || storagePermission.rule || storagePermission.Rule;
if (customStorageApplied) {
  if (storagePermissionName !== 'CUSTOM' || normalizedRule(storagePermissionRule) !== normalizedRule(storageRules)) {
    throw new Error('云存储安全规则回读校验失败');
  }
  console.log('云存储安全规则已校验（' + storageBucket + '）：仅允许登录用户写入私有 staging 图片，客户端不可直读');
} else {
  if (storagePermissionName !== 'PRIVATE') throw new Error('个人套餐的 PRIVATE 存储规则回读校验失败');
  console.warn('云存储使用个人套餐 staging 基线 PRIVATE（' + storageBucket + '）：对象创建者可访问本人上传对象，家庭展示仍仅通过服务端审核后的临时链接');
}

console.log('三层安全权限部署完成。');
