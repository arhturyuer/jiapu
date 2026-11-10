#!/usr/bin/env node
import { spawnSync } from 'node:child_process';
import { assertDeploymentTarget } from './target-guard.mjs';

const args = process.argv.slice(2);
const envId = args.shift();
if (!envId || args.length > 1 || (args.length && !['--dry-run', '--apply'].includes(args[0]))) {
  throw new Error('用法: node deployment/migrate-family-ownership.mjs <环境ID> [--dry-run|--apply]');
}
assertDeploymentTarget(envId, '家谱管理权迁移');
const target = process.env.DEPLOYMENT_TARGET;
const dryRun = !args.includes('--apply');
const secret = process.env.STAGING_BOOTSTRAP_SECRET || '';
if (target !== 'staging') throw new Error('本脚本仅用于独立 staging，生产迁移需按正式发布运行手册单独审批和准备');
if (secret.length < 32) throw new Error('缺少 staging 任务调用凭据');
let cursor = '';
let scanned = 0;
let resolved = 0;
let downgraded = 0;
const exceptions = [];
do {
  const event = { action: 'maintenance.family-ownership', target, envId, dryRun, cursor, secret };
  const result = spawnSync(process.env.TCB_BIN || 'tcb', [
    '-e', envId, 'fn', 'invoke', 'youpuJobs', '-d', JSON.stringify(event), '--json'
  ], { encoding: 'utf8', timeout: 930000, maxBuffer: 1024 * 1024 });
  // CLI diagnostics can echo invocation arguments, so print only stable codes.
  const jsonLine = String(result.stdout || '').split(/\r?\n/).find(line => line.startsWith('{'));
  const reply = jsonLine && JSON.parse(jsonLine);
  if (result.status !== 0 || !reply) throw new Error('staging 迁移调用失败 ' + (reply?.error?.code || result.error?.code || 'CLI_FAILED'));
  const payload = reply.data?.RetMsg || reply.data?.retMsg || reply.data;
  const invocation = typeof payload === 'string' ? JSON.parse(payload) : payload;
  if (!invocation?.success) throw new Error('staging 迁移执行失败 ' + (invocation?.code || 'INVOCATION_FAILED'));
  const page = invocation.data;
  if (!page || page.dryRun !== dryRun || page.nextCursor && page.nextCursor <= cursor) throw new Error('staging 迁移分页结果无效');
  scanned += page.scanned;
  resolved += page.resolved;
  downgraded += page.downgraded;
  exceptions.push(...page.exceptions);
  cursor = page.nextCursor;
} while (cursor);
console.log(JSON.stringify({ target, dryRun, scanned, resolved, downgraded, exceptions }));
if (exceptions.length) process.exitCode = 2;
