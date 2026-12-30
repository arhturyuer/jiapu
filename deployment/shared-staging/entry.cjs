const settings = require('./shared-test-settings.json');

exports.main = async function (event, context) {
  try {
    const cloud = require('./shared-test-cloud');
    cloud.sharedTest.assertInvocation(settings.functionName, context);
    if (settings.functionName === settings.userName && settings.ocrVersion &&
        process.env.SCF_FUNCTIONVERSION === settings.ocrVersion) {
      return await require('./shared-test-ocr.cjs').handle(event, process.env, settings, require('./family-import-ocr').client);
    }
    if (settings.functionName === settings.userName && event?.type === 'auth.testEnrollment') {
      const fingerprint = cloud.sharedTest.enrollmentFingerprint(cloud.getWXContext(), event.token);
      return fingerprint
        ? { success: true, data: { fingerprint } }
        : { success: false, code: 'TEST_ACCESS_DENIED', message: '测试账号登记未授权' };
    }
    const application = require('./application');
    const identity = cloud.getWXContext() || {};
    if (settings.functionName === settings.userName && !cloud.sharedTest.isTester(identity)) {
      return { success: false, code: 'TEST_ACCESS_DENIED', message: '此账号尚未加入测试名单' };
    }
    if (settings.functionName === settings.jobName) {
      const trigger = event && (event.TriggerName || event.triggerName);
      if (identity.OPENID || identity.UNIONID || identity.UID || (trigger && (
        ![settings.timer, settings.taskTimer].includes(trigger) || process.env.TRIGGER_SRC !== 'timer'))) {
        return { success: false, code: 'TEST_ACCESS_DENIED', message: '测试任务调用未授权' };
      }
    }
    return application.main(event, context);
  } catch (error) {
    return { success: false, code: 'TEST_RUNTIME_UNAVAILABLE', message: '测试服务配置未就绪' };
  }
};
