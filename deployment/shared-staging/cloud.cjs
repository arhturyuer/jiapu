const { createHash, timingSafeEqual } = require('node:crypto');

function sha256(value) {
  return createHash('sha256').update(value).digest('hex');
}

function createScopedCloud(sdk, settings, env) {
  const { envId, collections, prefix, timer, taskTimer, jobName, appId } = settings;
  const names = new Set(collections);
  const bucket = env.YOUPU_TEST_STORAGE_BUCKET;
  const testerHashes = new Set((env.YOUPU_TEST_OPENID_HASHES || '').split(',').filter(Boolean));
  const storageRoot = 'cloud://' + envId + '.' + bucket + '/';
  if (!/^[a-z0-9-]+-\d+$/.test(bucket || '')) throw new Error('测试存储桶未配置');

  function collectionName(name) {
    if (!names.has(name)) throw new Error('测试集合不在白名单内');
    return 'test_' + name;
  }

  function collectionScope(scope) {
    return { collection: name => scope.collection(collectionName(name)) };
  }

  function path(relative) {
    if (typeof relative !== 'string' || relative.split('/').some(part =>
      !/^[\w.-]+$/.test(part) || part === '.' || part === '..')) {
      throw new Error('测试存储路径无效');
    }
    return relative.startsWith(prefix) ? relative : prefix + relative;
  }

  function checkFileId(id) {
    if (typeof id !== 'string' || !id.startsWith(storageRoot + prefix) ||
        path(id.slice(storageRoot.length)) !== id.slice(storageRoot.length)) {
      throw new Error('测试文件不在允许的存储范围内');
    }
  }

  function checkFileList(list) {
    for (const entry of list) checkFileId(typeof entry === 'string' ? entry : entry && entry.fileID);
  }

  function identityHash(context) {
    return context && context.APPID === appId && typeof context.OPENID === 'string' && context.OPENID
      ? sha256(context.OPENID) : '';
  }

  function isTester(context) {
    return testerHashes.has(identityHash(context));
  }

  function enrollmentFingerprint(context, token) {
    const tokenHash = env.YOUPU_TEST_ENROLLMENT_HASH || '';
    const expiresAt = Number(env.YOUPU_TEST_ENROLLMENT_EXPIRES_AT);
    const now = Date.now();
    if (testerHashes.size || !/^[a-f0-9]{64}$/.test(tokenHash) ||
        !Number.isSafeInteger(expiresAt) || expiresAt <= now || expiresAt > now + 30 * 60000 ||
        typeof token !== 'string' || !/^[a-f0-9]{64}$/.test(token) ||
        !timingSafeEqual(Buffer.from(sha256(token), 'hex'), Buffer.from(tokenHash, 'hex'))) return '';
    return identityHash(context);
  }

  function assertInvocation(functionName, context) {
    const platformName = env.SCF_FUNCTIONNAME || (context && context.function_name);
    const platformEnv = env.TCB_ENV || env.SCF_NAMESPACE || (context && context.namespace);
    if (platformEnv !== envId || platformName !== functionName) throw new Error('测试函数部署目标不匹配');
    if (functionName !== settings.opsName &&
        (env.JOB_FUNCTION_NAME !== jobName || env.JOB_FUNCTION_NAMESPACE !== envId)) {
      throw new Error('测试任务派发目标不匹配');
    }
  }

  async function callOpenApi(api, invoke) {
    try {
      return await invoke();
    } catch (error) {
      const code = String(error?.errCode ?? error?.errcode ?? error?.code ?? '');
      console.warn(JSON.stringify({ api, code: /^[-\w]{1,80}$/.test(code) ? code : 'OPENAPI_FAILED' }));
      throw error;
    }
  }

  return {
    DYNAMIC_CURRENT_ENV: envId,
    sharedTest: {
      collections, path, timer, taskTimer, isTester, enrollmentFingerprint, assertInvocation,
      ...(settings.ocrVersion && settings.functionName === settings.userName ? {
        ocrClient() {
          const identity = sdk.getWXContext();
          if (!isTester(identity)) throw new Error('未登记的测试账号');
          return require('./shared-test-ocr.cjs').createClient(env, settings, identity);
        }
      } : {})
    },
    init() { sdk.init({ env: envId }); },
    getWXContext() { return sdk.getWXContext(); },
    database() {
      const db = sdk.database({ env: envId });
      return {
        ...collectionScope(db),
        command: db.command,
        serverDate: (...args) => db.serverDate(...args),
        createCollection: name => db.createCollection(collectionName(name)),
        runTransaction: callback => db.runTransaction(tx => callback(collectionScope(tx)))
      };
    },
    async uploadFile(options) {
      const cloudPath = path(options.cloudPath);
      const result = await sdk.uploadFile({ ...options, cloudPath });
      checkFileId(result.fileID);
      if (result.fileID !== storageRoot + cloudPath) throw new Error('测试上传返回的文件路径不匹配');
      return result;
    },
    async downloadFile({ fileID }) { checkFileId(fileID); return sdk.downloadFile({ fileID }); },
    async deleteFile({ fileList }) { checkFileList(fileList); return sdk.deleteFile({ fileList }); },
    async getTempFileURL({ fileList }) { checkFileList(fileList); return sdk.getTempFileURL({ fileList }); },
    openapi: {
      security: { msgSecCheck: payload => callOpenApi('security.msgSecCheck', () => sdk.openapi.security.msgSecCheck(payload)) },
      wxacode: { getUnlimited: payload => callOpenApi('wxacode.getUnlimited', () =>
        sdk.openapi.wxacode.getUnlimited({ ...payload, envVersion: 'develop', checkPath: false })) }
    }
  };
}

module.exports = { createScopedCloud };
