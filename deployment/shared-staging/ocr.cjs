// The numbered version of the test API has only OCR permissions. Keep both
// the image and the recognized text out of SCF invocation/response logs.
const crypto = require('node:crypto');

function protect(env, settings, direction) {
  const secret = env.JOB_DISPATCH_SECRET;
  const version = settings.ocrVersion;
  if (!/^[a-f0-9]{64}$/.test(secret || '') || !/^[1-9]\d*$/.test(version) ||
      settings.functionName !== settings.userName || env.FAMILY_IMPORT_ENABLED !== '1') {
    throw new Error('Invalid test OCR configuration');
  }
  const key = crypto.createHmac('sha256', secret)
    .update(['shared-test-ocr-v1', settings.envId, settings.userName, version, direction].join('/')).digest();
  return {
    seal(data) {
      const iv = crypto.randomBytes(12);
      const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
      const encrypted = Buffer.concat([cipher.update(JSON.stringify(data)), cipher.final()]);
      return Buffer.concat([iv, cipher.getAuthTag(), encrypted]).toString('base64');
    },
    open(value) {
      if (typeof value !== 'string' || value.length > 4 * 1024 * 1024) throw new Error('Invalid test OCR packet');
      const buf = Buffer.from(value, 'base64');
      const cipher = crypto.createDecipheriv('aes-256-gcm', key, buf.subarray(0, 12));
      cipher.setAuthTag(buf.subarray(12, 28));
      return JSON.parse(Buffer.concat([cipher.update(buf.subarray(28)), cipher.final()]).toString('utf8'));
    }
  };
}

function createInvoker(env) {
  const { Client } = require('tencentcloud-sdk-nodejs-scf').scf.v20180416;
  return new Client({
    credential: { secretId: env.TENCENTCLOUD_SECRETID, secretKey: env.TENCENTCLOUD_SECRETKEY, token: env.TENCENTCLOUD_SESSIONTOKEN },
    region: env.TENCENTCLOUD_REGION,
    profile: { httpProfile: { endpoint: 'scf.tencentcloudapi.com', reqTimeout: 11 } }
  });
}

function createClient(env, settings, identity, invoke = createInvoker) {
  if (identity.APPID !== settings.appId || !identity.OPENID) throw new Error('Invalid test identity');
  const tester = crypto.createHash('sha256').update(identity.OPENID).digest('hex');
  async function send(layout, image) {
    const nonce = crypto.randomUUID();
    const packet = protect(env, settings, 'request').seal({
      nonce, tester, layout, image: image.ImageBase64, at: Date.now()
    });
    const request = {
      FunctionName: settings.userName, Namespace: settings.envId, Qualifier: settings.ocrVersion,
      InvocationType: 'RequestResponse', ClientContext: JSON.stringify({ packet })
    };
    let result;
    try {
      result = (await invoke(env).Invoke(request)).Result;
    } catch (error) {
      throw Object.assign(new Error('Test OCR invocation failed'), { code: 'Invoke.' + (error.code || error.type || 'Failed') });
    }
    if (!result || result.InvokeResult !== 0) throw Object.assign(new Error('Invocation failed'), { code: 'Invoke.Failed' });
    const reply = protect(env, settings, 'response').open(JSON.parse(result.RetMsg).packet);
    if (reply.nonce !== nonce) throw new Error('Invalid OCR response');
    if (reply.code) throw Object.assign(new Error('OCR failed'), { code: reply.code, requestId: reply.requestId });
    return reply.data;
  }
  return { RecognizeTableOCR: image => send('table', image), GeneralAccurateOCR: image => send('vertical', image) };
}

async function handle(event, env, settings, createOcr) {
  const denied = { success: false, code: 'TEST_ACCESS_DENIED' };
  if (env.SCF_FUNCTIONVERSION !== settings.ocrVersion || !event?.packet) return denied;
  let input;
  try {
    input = protect(env, settings, 'request').open(event.packet);
  } catch {
    return denied;
  }
  const { nonce, tester, layout, image, at } = input;
  if (!Number.isFinite(at) || Math.abs(Date.now() - at) > 15000 ||
      !/^[a-f0-9]{64}$/.test(tester) || !env.YOUPU_TEST_OPENID_HASHES?.split(',').includes(tester) ||
      !['table', 'vertical'].includes(layout) || typeof image !== 'string' || !image.length ||
      Buffer.byteLength(image, 'base64') > 650 * 1024) return denied;
  const response = protect(env, settings, 'response');
  try {
    const ocr = createOcr();
    const args = { ImageBase64: image };
    const data = layout === 'table'
      ? { TableDetections: (await ocr.RecognizeTableOCR(args)).TableDetections }
      : { TextDetections: (await ocr.GeneralAccurateOCR(args)).TextDetections };
    return { packet: response.seal({ nonce, data }) };
  } catch (error) {
    return { packet: response.seal({ nonce, code: error.code || error.type || 'Failed', requestId: error.requestId }) };
  }
}

module.exports = { createClient, handle };
