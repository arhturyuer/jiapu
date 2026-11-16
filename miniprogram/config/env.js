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
  // Official values: develop (开发版), trial (体验版), release (正式版).
  // Unknown values deliberately stay on staging so a platform/API anomaly can
  // never redirect an unrecognized package to production.
  const active = (runtimeVersion === 'trial' || runtimeVersion === 'release')
    ? 'production'
    : 'staging';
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
