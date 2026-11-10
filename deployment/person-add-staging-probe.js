// Disposable staging fixtures; execute downloaded user source and deployed jobs.
const cloud = require('wx-server-sdk');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const crypto = require('crypto');
const zlib = require('zlib');
const { createRequire } = require('module');
cloud.init({ env: cloud.DYNAMIC_CURRENT_ENV });
const db = cloud.database();
const prefix = 'person_add_probe_' + process.env.PROBE_RUN;
const actor = prefix + '_actor';
const hash = value => crypto.createHash('sha256').update(value).digest('hex').slice(0, 32);
const actorId = 'u_' + hash(actor), familyId = prefix + '_family', membershipId = 'fm_' + hash(familyId + ':' + actor);
function check(ok, code) { if (!ok) throw Object.assign(new Error(code), { code }); }
async function get(name, id) {
  try { return (await db.collection(name).doc(id).get()).data; }
  catch (error) { if (/does not exist|not found/i.test(error.message || error.errMsg || '')) return null; throw error; }
}
async function rows(name, where) {
  const result = (await db.collection(name).where(where).limit(100).get()).data || [];
  check(result.length < 100, 'PROBE_CLEANUP_LIMIT'); return result;
}
function runtime(seen) {
  const file = path.join(__dirname, 'user/index.js'), localRequire = createRequire(file);
  const mockedCloud = { init() {}, DYNAMIC_CURRENT_ENV: cloud.DYNAMIC_CURRENT_ENV, database: () => db,
    getWXContext: () => ({ OPENID: actor, ENV: process.env.PROBE_ENV }),
    openapi: { security: { msgSecCheck: async ({ content }) => { seen.push(content); return { result: { suggest: content.includes('尾部拒绝') ? 'risky' : 'pass' } }; } } } };
  const sandbox = { exports: {}, module: { exports: {} }, __dirname: path.dirname(file), __filename: file,
    require: name => name === 'wx-server-sdk' ? mockedCloud : name === './job-dispatcher' ? { dispatchJob: async () => ({ requestId: prefix }) } : localRequire(name),
    process, Buffer, URL, Date, setTimeout, clearTimeout, console: { log() {}, warn() {}, error() {} } };
  vm.runInNewContext(fs.readFileSync(file, 'utf8'), sandbox, { filename: file }); return sandbox.exports.main;
}
function zipEntry(buffer, name) {
  let end = buffer.length - 22;
  while (end >= 0 && buffer.readUInt32LE(end) !== 0x06054b50) end--;
  check(end >= 0, 'PROBE_ZIP_END');
  let offset = buffer.readUInt32LE(end + 16);
  for (let i = 0; i < buffer.readUInt16LE(end + 10); i++) {
    check(buffer.readUInt32LE(offset) === 0x02014b50, 'PROBE_ZIP_DIRECTORY');
    const length = buffer.readUInt16LE(offset + 28), extra = buffer.readUInt16LE(offset + 30), comment = buffer.readUInt16LE(offset + 32);
    if (buffer.subarray(offset + 46, offset + 46 + length).toString('utf8') === name) {
      const local = buffer.readUInt32LE(offset + 42), size = buffer.readUInt32LE(offset + 20);
      const start = local + 30 + buffer.readUInt16LE(local + 26) + buffer.readUInt16LE(local + 28);
      const bytes = buffer.subarray(start, start + size);
      const text = (buffer.readUInt16LE(offset + 10) === 8 ? zlib.inflateRawSync(bytes) : bytes).toString('utf8');
      return name.endsWith('.json') ? JSON.parse(text) : text;
    }
    offset += 46 + length + extra + comment;
  }
  throw new Error('PROBE_ZIP_ENTRY_MISSING');
}
async function job(action, taskId) {
  const response = await cloud.callFunction({ name: 'youpuJobs', data: { action, taskId, internalSecret: process.env.PROBE_JOBS_SECRET } });
  check(response.result && response.result.success, 'PROBE_DEPLOYED_JOB_FAILED'); return response.result.data;
}
async function run() {
  const seen = [], api = runtime(seen), outcomes = []; let sequence = 0;
  await db.collection('users').doc(actorId).set({ data: { status: 'active', nickName: '虚构新增验收者', firstEnteredFamilyAt: db.serverDate(), firstExampleViewedAt: db.serverDate() } });
  await db.collection('families').doc(familyId).set({ data: { name: '新增资料虚构验收', status: 'active', creatorId: actorId, personCount: 1, relationCount: 0, adminCount: 1, contentRevision: 0, relationRevision: 0 } });
  await db.collection('family_memberships').doc(membershipId).set({ data: { familyId, userId: actorId, role: 'admin', status: 'active', displayName: '虚构新增验收者' } });
  const anchorId = prefix + '_anchor';
  await db.collection('persons').doc(anchorId).set({ data: { familyId, name: '虚构中心人物', status: 'active', gender: 'male', lifeStatus: 'deceased' } });
  async function call(type, fields = {}, code) {
    const result = await api({ type, familyId, requestId: prefix + '_' + ++sequence, ...fields });
    if (code) { check(!result.success && result.code === code, 'PROBE_EXPECTED_' + code + '_GOT_' + result.code); return; }
    check(result.success, result.code || 'PROBE_API'); return result.data;
  }
  const fields = { courtesyName: '子明', artNames: ['青山', '南山'], genealogyName: '谱中名', aliases: ['幼名', '旧名'], generationCharacter: '承', birthLocation: '中国 / 浙江省 / 杭州市 / 西湖区 / 虚构村', currentResidence: '加拿大 / Ontario / Toronto / — / 虚构街道', deathLocation: '虚构离世地', burialPlace: '虚构安葬地', sourceDescription: '虚构旧谱说明\n第二卷第八页' };
  const dates = require('./user/pdf-shared/person-date');
  const person = { name: '虚构完整新增人物', gender: 'male', lifeStatus: 'deceased', birthPlace: '旧义籍贯', bio: '虚构人物简介\n第二段', birthDateInfo: dates.toInfo({ calendar: 'lunar', precision: 'year', year: '1900', month: '', day: '' }).info, deathDateInfo: dates.toInfo({ calendar: 'solar', precision: 'year', year: '1980', month: '', day: '' }).info, ...fields };
  const create = (data, code) => call('person.createRelated', { anchorPersonId: anchorId, relationType: data.gender === 'female' ? 'daughter' : 'son', person: data }, code);
  const first = await create(person); check(!first.pending && first.person && first.person._id, 'PROBE_CREATE_ADMIN');
  const stored = (await call('person.get', { personId: first.person._id })).person;
  for (const key of Object.keys(fields)) check(JSON.stringify(stored[key]) === JSON.stringify(fields[key]), 'PROBE_CREATED_' + key);
  check(stored.birthPlace === person.birthPlace && stored.bio === person.bio && stored.birthDateInfo.calendar === 'lunar' && stored.birthDateInfo.year === 1900 && stored.deathDateInfo.year === 1980, 'PROBE_CREATED_BASE_DATES');
  outcomes.push('admin_create_full_fields_lunar_precision_and_independent_places_readback');
  await call('person.update', { personId: first.person._id, data: { bio: '旧客户端仅改简介' } });
  check((await call('person.get', { personId: first.person._id })).person.sourceDescription === fields.sourceDescription, 'PROBE_OLD_CLIENT_PRESERVES_CREATE_FIELDS');
  await create({ ...person, artNames: ['重复', '重复'] }, 'INVALID_PERSON_PROFILE');
  await create({ ...person, currentResidence: '长'.repeat(201) }, 'INVALID_PERSON_PROFILE');
  await create({ ...person, sourceDescription: '前'.repeat(1100) + '尾部拒绝' }, 'CONTENT_NOT_ALLOWED');
  check((await rows('persons', { familyId })).length === 2, 'PROBE_CREATE_REJECTED_ATOMIC');
  outcomes.push('created_fields_survive_old_client_update_invalid_and_moderated_create_atomic');
  await db.collection('family_memberships').doc(membershipId).update({ data: { role: 'member' } });
  const submitted = { ...person, name: '虚构成员申请人物', gender: 'female' };
  await create(submitted, 'NO_PERMISSION');
  check((await rows('persons', { familyId })).length === 2, 'PROBE_CREATE_PENDING_NOT_EFFECTIVE');
  async function legacyRequest(id, person) {
    await db.collection('change_requests').doc(id).set({ data: {
      familyId, type: 'create_related', status: 'pending',
      payload: { anchorPersonId: anchorId, relationType: person.gender === 'female' ? 'daughter' : 'son', person }
    } });
  }
  const pendingId = prefix + '_legacy_create';
  await legacyRequest(pendingId, submitted);
  await db.collection('family_memberships').doc(membershipId).update({ data: { role: 'admin' } });
  await call('change.review', { changeRequestId: pendingId, decision: 'approve' });
  const approved = (await rows('persons', { familyId })).find(p => p.name === '虚构成员申请人物'); check(approved, 'PROBE_CREATE_APPROVED');
  for (const key of Object.keys(fields)) check(JSON.stringify(approved[key]) === JSON.stringify(fields[key]), 'PROBE_APPROVED_' + key);
  outcomes.push('member_full_create_not_effective_until_review_and_all_fields_approved');
  const rejectedId = prefix + '_legacy_reject';
  await legacyRequest(rejectedId, { ...person, name: '虚构被拒人物' });
  await call('change.review', { changeRequestId: rejectedId, decision: 'reject' });
  check(!(await rows('persons', { familyId })).some(p => p.name === '虚构被拒人物'), 'PROBE_CREATE_REJECTED_REVIEW');
  await db.collection('family_memberships').doc(membershipId).update({ data: { role: 'viewer' } });
  await create({ ...person, name: '虚构只读拒绝' }, 'NO_PERMISSION');
  check((await rows('persons', { familyId })).length === 3, 'PROBE_CREATE_VIEWER_ATOMIC');
  outcomes.push('create_review_rejection_and_viewer_denial_without_extra_person');
  return { success: true, outcomes };
}
async function cleanup() {
  const copies = await rows('family_copy_tasks', { userId: actorId });
  check(copies.every(task => task.sourceFamilyId === familyId && task.status !== 'processing'), 'PROBE_ACTIVE_COPY_OR_SCOPE');
  const familyIds = [familyId, ...copies.map(task => task.targetFamilyId)];
  for (const id of familyIds) {
    const family = await get('families', id); if (family) check(family.creatorId === actorId, 'PROBE_FIXTURE_OWNER');
    const exports = await rows('export_tasks', { familyId: id });
    check(exports.every(task => task.userId === actorId && task.status !== 'processing'), 'PROBE_ACTIVE_BACKUP_OR_SCOPE');
    for (const task of exports) {
      const files = (task.parts || []).map(part => part.fileId);
      if (files.length) { const deleted = await cloud.deleteFile({ fileList: files }); check(deleted.fileList && deleted.fileList.every(file => Number(file.status || 0) === 0), 'PROBE_FILE_CLEANUP'); }
    }
    for (const name of ['persons', 'relations', 'family_memberships', 'audit_logs', 'change_requests', 'notifications', 'export_tasks']) {
      for (const row of await rows(name, { familyId: id })) await db.collection(name).doc(row._id).remove();
      check((await rows(name, { familyId: id })).length === 0, 'PROBE_CLEANUP_REMAINING');
    }
    for (const row of await rows('analytics_activity_daily', { entityId: id })) await db.collection('analytics_activity_daily').doc(row._id).remove();
    if (family) await db.collection('families').doc(id).remove();
  }
  for (const task of copies) {
    for (const chunk of await rows('family_copy_chunks', { taskId: task._id })) await db.collection('family_copy_chunks').doc(chunk._id).remove();
    await db.collection('family_copy_tasks').doc(task._id).remove();
  }
  for (const [name, where] of [['idempotency_records', { actorId }], ['rate_limits', { actorId }], ['moderation_tasks', { requestedBy: actorId }], ['analytics_activity_daily', { entityId: actorId }]]) {
    for (const row of await rows(name, where)) await db.collection(name).doc(row._id).remove();
    check((await rows(name, where)).length === 0, 'PROBE_ACTOR_CLEANUP_REMAINING');
  }
  if (await get('users', actorId)) await db.collection('users').doc(actorId).remove();
  return { success: true, cleaned: true };
}
exports.main = async event => {
  const actual = cloud.getWXContext() || {}, env = process.env.TCB_ENV || process.env.SCF_NAMESPACE || actual.ENV;
  check(process.env.PROBE_ENV && process.env.PROBE_ENV !== 'cloud1-d5gs5yj4l283d9c6d' && env === process.env.PROBE_ENV && (!actual.ENV || actual.ENV === process.env.PROBE_ENV), 'PROBE_ENV');
  check(event && event.secret === process.env.PROBE_SECRET && event.run === process.env.PROBE_RUN, 'PROBE_AUTH');
  if (event.action === 'cleanup') return cleanup();
  check(event.action === 'run', 'PROBE_ACTION'); return run();
};
