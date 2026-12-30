// Production-only SCF transport. The worker receives no CloudBase or job credentials.
const crypto = require('node:crypto');
const worker = 'youpuImportOcr';
const namespace = 'cloud1-d5gs5yj4l283d9c6d';

function channel(env, name) {
  if (env.SCF_FUNCTIONNAME !== name || (env.SCF_NAMESPACE || env.TCB_ENV) !== namespace ||
      !/^[0-9a-f]{64}$/.test(env.FAMILY_IMPORT_OCR_KEY || '')) throw new Error('Invalid OCR deployment');
  const key = Buffer.from(env.FAMILY_IMPORT_OCR_KEY, 'hex');
  const aad = direction => Buffer.from([namespace, worker, 'v1', direction].join('/'));
  return {
    seal(direction, body) {
      const iv = crypto.randomBytes(12);
      const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
      cipher.setAAD(aad(direction));
      const data = Buffer.concat([cipher.update(JSON.stringify(body)), cipher.final()]);
      return Buffer.concat([iv, cipher.getAuthTag(), data]).toString('base64');
    },
    open(direction, packet) {
      if (typeof packet !== 'string' || packet.length > 4 * 1024 * 1024) throw new Error('Invalid OCR packet');
      const data = Buffer.from(packet, 'base64');
      const cipher = crypto.createDecipheriv('aes-256-gcm', key, data.subarray(0, 12));
      cipher.setAAD(aad(direction));
      cipher.setAuthTag(data.subarray(12, 28));
      return JSON.parse(Buffer.concat([cipher.update(data.subarray(28)), cipher.final()]).toString());
    }
  };
}

function options(env, endpoint, reqTimeout) {
  return {
    credential: { secretId: env.TENCENTCLOUD_SECRETID, secretKey: env.TENCENTCLOUD_SECRETKEY, token: env.TENCENTCLOUD_SESSIONTOKEN },
    region: env.FAMILY_IMPORT_OCR_REGION,
    profile: { httpProfile: { endpoint, reqTimeout } }
  };
}

function client(env, invoke) {
  const wire = channel(env, 'youpuUserApi');
  if (!invoke) {
    const { Client } = require('tencentcloud-sdk-nodejs-scf').scf.v20180416;
    const scf = new Client(options(env, 'scf.tencentcloudapi.com', 11));
    invoke = request => scf.Invoke(request);
  }
  async function send(layout, image) {
    const nonce = crypto.randomUUID();
    const packet = wire.seal('request', { nonce, layout, image: image.ImageBase64, at: Date.now() });
    const { Result } = await invoke({
      Namespace: namespace, FunctionName: worker, InvocationType: 'RequestResponse',
      ClientContext: JSON.stringify({ packet })
    });
    if (Result?.InvokeResult !== 0) throw new Error('OCR invocation failed');
    const reply = wire.open('response', JSON.parse(Result.RetMsg).packet);
    if (reply.nonce !== nonce) throw new Error('OCR response mismatch');
    if (reply.code) throw Object.assign(new Error('OCR failed'), { code: reply.code, requestId: reply.requestId });
    return reply.data;
  }
  return { RecognizeTableOCR: image => send('table', image), GeneralAccurateOCR: image => send('vertical', image) };
}

async function handle(event, env, ocr) {
  const denied = { success: false, code: 'ACCESS_DENIED' };
  let wire, input;
  try {
    wire = channel(env, worker);
    input = wire.open('request', event.packet);
  } catch {
    return denied;
  }
  const { image, layout, at, nonce } = input;
  if (!Number.isFinite(at) || Math.abs(Date.now() - at) > 15000 || !nonce ||
      !['table', 'vertical'].includes(layout) || typeof image !== 'string' || !image ||
      Buffer.byteLength(image, 'base64') > 650 * 1024) return denied;
  try {
    if (!ocr) {
      const { Client } = require('tencentcloud-sdk-nodejs-ocr').ocr.v20181119;
      ocr = new Client(options(env, 'ocr.tencentcloudapi.com', 8));
    }
    const args = { ImageBase64: image };
    const data = layout === 'table'
      ? { TableDetections: (await ocr.RecognizeTableOCR(args)).TableDetections }
      : { TextDetections: (await ocr.GeneralAccurateOCR(args)).TextDetections };
    return { packet: wire.seal('response', { nonce, data }) };
  } catch (error) {
    return { packet: wire.seal('response', { nonce, code: error.code || error.type || 'Failed', requestId: error.requestId }) };
  }
}

module.exports = { client, handle, main: event => handle(event, process.env) };
