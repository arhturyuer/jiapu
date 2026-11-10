require('./helpers/test-environment');
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const profile = require('../miniprogram/utils/person-profile');
const { runtime } = require('./helpers/counting-runtime');
const { createDatabase } = require('./helpers/membership-db');
const hash = value => crypto.createHash('sha256').update(value).digest('hex').slice(0, 32);
const values = require('./helpers/person-profile-values');
function fixture(options = {}) {
  const db = createDatabase();
  const actorId = 'u_' + hash('fixture-actor');
  const membership = 'fm_' + hash('family:fixture-actor');
  db.put('users', actorId, { nickName: '虚构用户', status: 'active' });
  db.put('families', 'family', { name: '虚构家谱', status: 'active', personCount: 1, relationCount: 0 });
  db.put('persons', 'person', { familyId: 'family', name: '虚构人物', gender: 'male', lifeStatus: 'deceased', birthPlace: '原籍贯', status: 'active' });
  db.put('family_memberships', membership, { familyId: 'family', userId: actorId, role: 'admin', status: 'active' });
  const server = runtime('cloudfunctions/youpuUserApi', db, options); let id = 0;
  return { db, role(role) { db.put('family_memberships', membership, { ...db.get('family_memberships', membership), role }); },
    call: async (type, input = {}) => JSON.parse(JSON.stringify(await server.call({ type, familyId: 'family', personId: 'person', requestId: 'person-profile-' + ++id, ...input }))) };
}
async function ok(h, type, input) { const result = await h.call(type, input); assert.equal(result.success, true, result.message); return result.data; }
test('11项字段完整保存读取，旧客户端部分更新与清空保持籍贯原义', async () => {
  const h = fixture();
  await ok(h, 'person.update', { data: values });
  const detail = await ok(h, 'person.get');
  for (const key of Object.keys(values)) assert.deepEqual(detail.person[key], values[key]);
  assert.equal(detail.person.birthPlace, '原籍贯');
  await ok(h, 'person.update', { data: { bio: '旧客户端简介' } });
  assert.equal((await ok(h, 'person.get')).person.sourceCitation, values.sourceCitation);
  await ok(h, 'person.update', { data: { artNames: [], sourceNote: '' } });
  const cleared = (await ok(h, 'person.get')).person;
  assert.deepEqual(cleared.artNames, []); assert.equal(cleared.sourceNote, '');
  assert.equal(cleared.birthLocation, values.birthLocation);
  const logs = h.db.all('audit_logs').filter(row => row.contribution);
  assert.ok(logs.some(row => row.contribution.changes.some(change => change.label === '号' && change.after === '青山、南山')));
});
test('新建人物支持全部扩展，历史申请审核前后值及拒绝不提前生效', async () => {
  const h = fixture();
  const request = { familyId: 'family', type: 'update_person', status: 'pending' };
  h.db.put('change_requests', 'old-request', { ...request, payload: { personId: 'person', changes: values } });
  assert.equal((await ok(h, 'person.get')).person.courtesyName, '');
  await ok(h, 'change.review', { changeRequestId: 'old-request', decision: 'approve' });
  assert.deepEqual((await ok(h, 'person.get')).person.artNames, values.artNames);
  h.db.put('change_requests', 'reject-request', { ...request, payload: { personId: 'person', changes: { courtesyName: '不应生效' } } });
  await ok(h, 'change.review', { changeRequestId: 'reject-request', decision: 'reject' });
  assert.equal((await ok(h, 'person.get')).person.courtesyName, values.courtesyName);
  const created = await ok(h, 'person.createRelated', { anchorPersonId: 'person', relationType: 'son', person: { name: '虚构子女', gender: 'male', lifeStatus: 'deceased', ...values } });
  assert.ok(created);
  const person = h.db.all('persons').find(p => p.name === '虚构子女');
  for (const key of Object.keys(values)) assert.deepEqual(person[key], values[key]);
});
test('非法类型长度重复项不部分保存；只读及跨谱访问拒绝', async () => {
  const h = fixture();
  for (const data of [{ courtesyName: null }, { currentResidence: [] }, { currentResidence: '长'.repeat(201) }, { sourceDescription: {} }, { sourceDescription: '长'.repeat(1201) }, { sourceCitation: '长'.repeat(501) }, { artNames: '青山' }, { artNames: ['重复', '重复'] }, { aliases: Array(11).fill('项') }]) {
    assert.equal((await h.call('person.update', { data: { genealogyName: '不能部分保存', ...data } })).code, 'INVALID_PERSON_PROFILE');
    assert.equal(h.db.get('persons', 'person').genealogyName, undefined);
  }
  h.role('viewer'); assert.equal((await h.call('person.update', { data: values })).success, false);
  h.db.put('persons', 'other', { familyId: 'other', name: '其他谱', status: 'active' });
  assert.equal((await h.call('person.get', { personId: 'other' })).success, false);
});
test('来源长文末尾参与内容安全检查，失败不落库', async () => {
  const seen = []; const h = fixture({ cloud: { openapi: { security: { msgSecCheck: async ({ content }) => { seen.push(content); return { result: { suggest: content.includes('拒绝末尾') ? 'risky' : 'pass' } }; } } } } });
  assert.equal((await h.call('person.update', { data: { sourceNote: '前'.repeat(490) + '拒绝末尾', courtesyName: '不能保存' } })).success, false);
  assert.ok(seen.some(value => value.includes('拒绝末尾')));
  assert.equal(h.db.get('persons', 'person').courtesyName, undefined);
});
test('状态切换清理新地点，未知人物不能写入离世地；轻量投影不带长文', async () => {
  const h = fixture(); await ok(h, 'person.update', { data: values });
  await ok(h, 'person.update', { data: { lifeStatus: 'unknown' } });
  let person = (await ok(h, 'person.get')).person;
  assert.equal(person.deathLocation, ''); assert.equal(person.burialPlace, '');
  assert.equal((await h.call('person.update', { data: { deathLocation: '不能写入' } })).code, 'INVALID_PERSON_PROFILE');
  const source = require('../cloudfunctions/youpuUserApi/pdf-graph-source');
  person = source.familyPerson({ _id: 'p', ...values });
  assert.equal(person.sourceNote, values.sourceNote);
});

test('完整备份追加11列，多值和来源文本完整保留且旧籍贯不改义', async () => {
  const fs = require('node:fs'), vm = require('node:vm'), { createRequire } = require('node:module');
  const source = fs.readFileSync('cloudfunctions/youpuJobs/index.js', 'utf8');
  const context = { require: createRequire(require('node:path').resolve('cloudfunctions/youpuJobs/index.js')), Buffer, Date,
    maybeGet: async () => ({ name: '虚构备份', status: 'active' }),
    listAllForExport: async name => name === 'persons' ? [{ _id: 'p', name: '虚构人物', birthPlace: '籍贯值', ...values, currentResidence: '中国 / 浙江省 / 杭州市 / 西湖区 / 虚构住址', sourceDescription: '合并来源\n完整换行' }] : [] };
  vm.runInNewContext(source.slice(source.indexOf('function csvCell('), source.indexOf('function safeFileName(')) + source.slice(source.indexOf('async function familyBackupDataset('), source.indexOf('async function buildFamilyBackup(')), context);
  const data = await context.familyBackupDataset({ familyId: 'family' });
  const csv = data.baseEntries.find(row => row.name === '人物.csv').content.toString('utf8');
  for (const label of Object.values(profile.LABELS)) assert.ok(csv.includes(label));
  assert.ok(csv.includes('青山')); assert.ok(csv.includes('南山')); assert.ok(csv.includes(values.sourceCitation)); assert.ok(csv.includes('籍贯值')); assert.ok(csv.includes('虚构住址')); assert.ok(csv.includes('合并来源\n完整换行'));
});

test('个人资料staging探针在环境或凭据不匹配时不读写数据', async () => {
  const fs = require('node:fs'), vm = require('node:vm');
  for (const env of ['cloud1-d5gs5yj4l283d9c6d', 'other']) {
    let reads = 0;
    const context = { exports: {}, process: { env: { PROBE_ENV: 'fixture-staging', TCB_ENV: env, PROBE_RUN: 'fixture', PROBE_SECRET: 'secret' } }, Buffer, URL, Date, setTimeout, clearTimeout, __dirname: __dirname,
      require: name => name === 'wx-server-sdk' ? { init() {}, database: () => ({ collection() { reads++; throw new Error('unexpected'); } }), getWXContext: () => ({ ENV: env }) } : require(name) };
    vm.runInNewContext(fs.readFileSync('deployment/person-profile-staging-probe.js', 'utf8'), context);
    await assert.rejects(context.exports.main({ action: 'run', run: 'fixture', secret: 'secret' }), /PROBE_ENV/);
    assert.equal(reads, 0);
  }
});
test('现居住地独立于祖籍，来源单框迁移、清空与旧客户端兼容且保留前值', async () => {
  const h = fixture(); await ok(h, 'person.update', { data: values });
  const original = (await ok(h, 'person.get')).person;
  assert.equal(profile.sourceText(original), values.sourceNote + '\n\n' + values.sourceCitation);
  await ok(h, 'person.update', { data: { currentResidence: '中国 / 浙江省 / 杭州市 / 西湖区 / 虚构地址', sourceDescription: '合并后的来源' } });
  let person = (await ok(h, 'person.get')).person;
  assert.equal(person.ancestralPlace, values.ancestralPlace); assert.equal(person.currentResidence.includes('虚构地址'), true);
  assert.equal(profile.sourceText(person), '合并后的来源'); assert.equal(person.sourceCitation, '');
  await ok(h, 'person.update', { data: { bio: '旧客户端更新其他字段' } });
  assert.equal(profile.sourceText((await ok(h, 'person.get')).person), '合并后的来源');
  await ok(h, 'person.update', { data: { sourceDescription: '' } });
  assert.equal(profile.sourceText((await ok(h, 'person.get')).person), '');
  await ok(h, 'person.update', { data: { sourceDescription: '长'.repeat(1002) } });
  person = (await ok(h, 'person.get')).person;
  assert.equal(person.sourceNote, ''); assert.equal(person.sourceDescription.length, 1002);
  await ok(h, 'person.update', { data: { sourceNote: '旧客户端明确修改来源' } });
  assert.equal(profile.sourceText((await ok(h, 'person.get')).person), '旧客户端明确修改来源');
  const logs = h.db.all('audit_logs').filter(row => row.contribution);
  assert.ok(logs.some(row => row.contribution.changes.some(change => change.field === 'sourceDescription' && change.before.includes(values.sourceCitation))));
});
