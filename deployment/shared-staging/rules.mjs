import { jobName, opsName, userName } from './targets.mjs';

const authenticated = { invoke: "auth.loginType != 'ANONYMOUS' && auth != null" };
export const testFunctionRules = Object.freeze({
  [userName]: authenticated,
  [opsName]: authenticated,
  [jobName]: { invoke: false }
});

const testUpload = String.raw`auth != null && auth.loginType != 'ANONYMOUS' && (resource.openid == auth.openid || resource.openid == auth.uid) && /^youpu-test\/staging\//.test(resource.path) == true && resource.size <= 5242880 && (/\.jpg$/.test(resource.path) == true || /\.jpeg$/.test(resource.path) == true || /\.png$/.test(resource.path) == true || /\.webp$/.test(resource.path) == true)`;

export function parseRule(rule) {
  return typeof rule === 'string' ? JSON.parse(rule) : rule;
}

export function mergeTestFunctionRules(base) {
  if (!base || base['*']?.invoke !== false) throw new Error('共享环境云函数规则缺少默认拒绝基线');
  for (const [name, rule] of Object.entries(testFunctionRules)) {
    if (Object.hasOwn(base, name) && base[name]?.invoke !== rule.invoke) {
      throw new Error(name + ' 已存在不同的访问规则');
    }
  }
  return { ...base, ...testFunctionRules };
}

export function mergeTestStorageRule(base) {
  if (!base || ![false, 'false'].includes(base.read) ||
      (typeof base.write !== 'string' && base.write !== false) || base.write === 'true') {
    throw new Error('共享环境存储规则缺少私有基线');
  }
  const branch = '(' + testUpload + ')';
  if (String(base.write).endsWith(' || ' + branch)) return base;
  return { ...base, write: '(' + base.write + ') || ' + branch };
}
