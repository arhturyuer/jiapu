const buildTarget = require('./build-target');
const cloudEnv = 'cloud1-d5gs5yj4l283d9c6d';
const environments = {
  production: { cloudEnv, userApi: 'youpuUserApi', moderationMode: 'strict' },
  staging: { cloudEnv, userApi: 'youpuUserApiTest', moderationMode: 'strict' }
};

function getRuntimeVersion(wxApi) {
  try {
    const account = wxApi && wxApi.getAccountInfoSync && wxApi.getAccountInfoSync();
    return account && account.miniProgram && account.miniProgram.envVersion || '';
  } catch (error) {
    return '';
  }
}

function resolveRuntimeEnvironment(wxApi) {
  const runtimeVersion = getRuntimeVersion(wxApi);
  // Explicit uploads keep their target. Direct DevTools uploads use WeChat's version.
  const useProduction = buildTarget === 'production' ||
    (buildTarget === 'runtime' && (runtimeVersion === 'trial' || runtimeVersion === 'release'));
  const active = useProduction ? 'production' : 'staging';
  return {
    active: active,
    runtimeVersion: runtimeVersion || 'unknown',
    environment: environments[active]
  };
}

const resolved = resolveRuntimeEnvironment(typeof wx === 'undefined' ? null : wx);

function storageKey(key, area) {
  return area === 'staging' ? 'youpu_test_' + key.slice(6) : key;
}

module.exports = {
  storageKey,
  active: resolved.active,
  runtimeVersion: resolved.runtimeVersion,
  environments: environments,
  resolveRuntimeEnvironment: resolveRuntimeEnvironment
};
