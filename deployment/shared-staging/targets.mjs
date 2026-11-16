import { readFileSync } from 'node:fs';
import { PRODUCTION_ENV_ID } from '../target-guard.mjs';

export const envId = PRODUCTION_ENV_ID;
export const prefix = 'youpu-test/';
export const appId = 'wx29d07c0735f31600';
export const userName = 'youpuUserApiTest';
export const jobName = 'youpuJobsTest';
export const opsName = 'youpuOpsApiTest';
export const timer = 'youpu-test-retention-maintenance';
export const taskTimer = 'youpu-test-pending-tasks';
export const functions = Object.freeze({
  [userName]: 'youpuUserApi',
  [jobName]: 'youpuJobs',
  [opsName]: 'youpuOpsApi'
});
export const collections = Object.freeze(JSON.parse(readFileSync(new URL('./collections.json', import.meta.url))));
export const testCollections = Object.freeze(collections.map(name => 'test_' + name));

export function assertSharedTarget(targetEnvId, kind, resource) {
  const allowed = {
    function: Object.keys(functions),
    collection: testCollections,
    hosting: ['/' + prefix]
  };
  if (process.env.DEPLOYMENT_TARGET !== 'shared-staging' || targetEnvId !== envId ||
      !Object.hasOwn(allowed, kind) || !allowed[kind].includes(resource)) {
    throw new Error('共享测试区目标不在白名单内');
  }
}
