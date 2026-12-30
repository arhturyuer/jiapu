const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { client, handle } = require('../cloudfunctions/youpuUserApi/import-ocr-channel');
const env = {
  SCF_NAMESPACE: 'cloud1-d5gs5yj4l283d9c6d', SCF_FUNCTIONNAME: 'youpuUserApi',
  FAMILY_IMPORT_OCR_KEY: crypto.randomBytes(32).toString('hex')
};
const worker = { ...env, SCF_FUNCTIONNAME: 'youpuImportOcr' };
const image = { ImageBase64: Buffer.from('fictional-image').toString('base64') };

test('生产 OCR 请求与响应仅传密文，目标隔离，两版式传递结果和错误', async () => {
  let captured;
  const ocr = {
    RecognizeTableOCR: async input => {
      assert.deepEqual(input, image);
      return { TableDetections: ['fictional-result'], other: 'ignored' };
    },
    GeneralAccurateOCR: async () => { throw Object.assign(new Error('private'), { code: 'LimitExceeded' }); }
  };
  const sdk = client(env, async request => {
    assert.equal(request.Namespace, env.SCF_NAMESPACE);
    assert.equal(request.FunctionName, worker.SCF_FUNCTIONNAME);
    assert.ok(!request.ClientContext.includes(image.ImageBase64));
    captured = JSON.parse(request.ClientContext);
    const RetMsg = JSON.stringify(await handle(captured, worker, ocr));
    assert.doesNotMatch(RetMsg, /fictional-result|private|LimitExceeded/);
    return { Result: { InvokeResult: 0, RetMsg } };
  });
  assert.deepEqual(await sdk.RecognizeTableOCR(image), { TableDetections: ['fictional-result'] });
  await assert.rejects(sdk.GeneralAccurateOCR(image), { code: 'LimitExceeded' });
  assert.throws(() => client({ ...env, SCF_FUNCTIONNAME: 'youpuUserApiTest' }));
  for (const runtime of [env, { ...worker, SCF_NAMESPACE: 'other' }, { ...worker, FAMILY_IMPORT_OCR_KEY: 'a'.repeat(64) }]) {
    assert.equal((await handle(captured, runtime, ocr)).code, 'ACCESS_DENIED');
  }
  assert.equal((await handle({ packet: 'ZZZZ' + captured.packet.slice(6) }, worker, ocr)).code, 'ACCESS_DENIED');
  assert.equal((await handle(image, worker, ocr)).code, 'ACCESS_DENIED');
});

test('生产 OCR 拒绝过期、超限及错配的应答', async t => {
  const now = Date.now();
  let time = now;
  t.mock.method(Date, 'now', () => time);
  let saved;
  const sdk = client(env, async request => {
    const event = JSON.parse(request.ClientContext);
    saved ||= JSON.stringify(await handle(event, worker, { GeneralAccurateOCR: async () => ({ TextDetections: [] }) }));
    time += 16000;
    assert.equal((await handle(event, worker)).code, 'ACCESS_DENIED');
    return { Result: { InvokeResult: 0, RetMsg: saved } };
  });
  await sdk.GeneralAccurateOCR(image);
  await assert.rejects(sdk.GeneralAccurateOCR(image), /mismatch/);
  const large = client(env, async request => {
    assert.equal((await handle(JSON.parse(request.ClientContext), worker)).code, 'ACCESS_DENIED');
    return { Result: { InvokeResult: 1 } };
  });
  await assert.rejects(large.RecognizeTableOCR({ ImageBase64: Buffer.alloc(650 * 1024 + 1).toString('base64') }), /invocation failed/);
});
