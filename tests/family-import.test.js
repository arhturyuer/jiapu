const assert = require('node:assert/strict');
const test = require('node:test');
const ExcelJS = require('../cloudfunctions/youpuUserApi/node_modules/exceljs');
const parser = require('../cloudfunctions/youpuUserApi/family-import-parser');
const recognition = require('../cloudfunctions/youpuUserApi/family-import-ocr');
const model = require('../cloudfunctions/youpuUserApi/family-import-graph');
const { createService } = require('../cloudfunctions/youpuUserApi/family-import');
const { createDatabase } = require('./helpers/family-copy-db');
const COLLECTION = 'family_import_drafts';
function check(value, code, message) {
  if (!value) throw Object.assign(new Error(message), { code });
}

test('标准 XLSX 保留编号，CSV 自有列可映射，重名和不存在的亲属待校对', async () => {
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.load(Buffer.from(await parser.template(), 'base64'));
  workbook.getWorksheet('人物').addRows([
    ['01', '陈志明', '男'],
    ['02', '陈志明', '男'],
    ['03', '陈文远', '男', '', '02']
  ]);
  const rows = await parser.parseSpreadsheet(Buffer.from(await workbook.xlsx.writeBuffer()), 'xlsx');
  const byId = parser.mapTable('xlsx', rows);
  assert.equal(byId.people[2].key, '03');
  assert.equal(byId.links[0].from, byId.people[1].id);
  const csv = Buffer.from('编号,族人姓名,父名\r\n1,"陈,志明",\r\n2,陈志明,\r\n3,陈志明,\r\n4,陈文远,陈志明\r\n5,陈文杰,陈文远\r\n6,陈文光,陈未知\r\n');
  const csvRows = await parser.parseSpreadsheet(csv, 'csv');
  const mapped = parser.mapTable('csv', csvRows, [{ name: 1 }]);
  assert.equal(mapped.people[0].fields.name, '陈,志明');
  assert.equal(mapped.links[0].from, '');
  assert.equal(mapped.links[1].from, mapped.people[3].id);
  assert.equal(mapped.links[2].from, '');
  assert.equal(mapped.links[1].confirmed, false);
});

test('横排表格与两页竖排世系各提供原图证据，模糊文字留待校对', async () => {
  const png = Buffer.from('89504e470d0a1a0a', 'hex');
  const cell = (row, col, Text) => ({
    RowTl: row, ColTl: col, Text,
    Polygon: [{ X: col * 80, Y: row * 30 }, { X: (col + 1) * 80, Y: (row + 1) * 30 }]
  });
  const table = await recognition.recognize(png, 'table', 'table', () => ({
    RecognizeTableOCR: async payload => {
      assert.equal(payload.ImageBase64, png.toString('base64'));
      return { TableDetections: [{ Cells: [
        cell(0, 0, '姓名'), cell(0, 1, '父亲'), cell(1, 0, '陈志明'), cell(2, 0, '陈文远'), cell(2, 1, '陈志明')
      ] }] };
    }
  }));
  assert.equal(table.links[0].source.position.left, 80);
  assert.equal(table.links[0].from, table.people[0].id);
  const line = (x, DetectedText, Confidence = 98) => ({
    ItemPolygon: { X: x, Y: 4, Width: 14, Height: 180 }, DetectedText, Confidence
  });
  const first = recognition.verticalDraft('page-a', { TextDetections: [
    line(44, '陈志明，配李氏，长子陈文远，次子陈文杰。'),
    line(20, '缺字，长子甲', 68)
  ] });
  const second = recognition.verticalDraft('page-b', { TextDetections: [
    line(44, '陈文远，配朱氏，长子陈立新。')
  ] });
  assert.deepEqual(first.links.map(row => row.type), ['spouse', 'parent_child', 'parent_child']);
  assert.equal(first.links[0].source.position.left, 44);
  assert.equal(first.snippets[0].excerpt, '缺字，长子甲');
  assert.notEqual(first.people[2].id, second.people[0].id);
  assert.equal(second.people[2].fields.name, '陈立新');
});

test('校验亲子循环、未接入人物、重复配偶、精确日期与旧生年保护', () => {
  const rows = [{ id: 'a', personId: 'pa', isNew: true }, { id: 'b', personId: 'pb', isNew: true }];
  const edge = (from, to, type = 'parent_child') => ({ id: from + to, type, from, to });
  assert.throws(() => model.planRelations(rows, [edge('a', 'b'), edge('b', 'a')], [], new Set(), check), { code: 'RELATION_CYCLE' });
  assert.throws(() => model.planRelations(rows, [], [], new Set(), check), { code: 'IMPORT_DISCONNECTED' });
  assert.equal(model.planRelations(rows, [edge('a', 'b', 'spouse'), edge('b', 'a', 'spouse')], [], new Set(), check).length, 1);
  assert.throws(() => model.sanitizeDate({ birthDate: '2024-2-31' }), { code: 'INVALID_PERSON_DATE' });
  assert.equal(model.sanitizeDate({ birthDate: '2024/2/9' }).birthDate, '2024-02-09');
  const result = model.fillBlanks({ birthDate: '1932', bio: '' }, { birthDate: '1933', bio: '字文远' }, input => input, check);
  assert.deepEqual(result, { patch: { bio: '字文远' }, conflicts: ['birthDate'] });
  assert.deepEqual(model.fillBlanks({ birthDateInfo: { calendar: 'lunar' } }, { birthDate: '1933' }, input => input, check).patch, {});
});

function fixture(recognizePhoto, moderateText = async () => {}) {
  const db = createDatabase();
  const files = new Map();
  let id = 0;
  let user = 'admin';
  const actor = value => { user = value; };
  const put = (scope, name, key, data) => scope.collection(name).doc(key).set({ data });
  const mustGet = async (scope, collection, key) => {
    const { data } = await scope.collection(collection).doc(key).get();
    check(data, 'NOT_FOUND', '不存在');
    return data;
  };
  const requireMembership = async (id, roles, scope, who) => {
    const family = await mustGet(scope, 'families', id);
    check(family.owner === who, 'NO_PERMISSION', '需要管理员');
    return { family };
  };
  const service = createService({
    db, recognizePhoto, assert: check, getOpenid: () => user, requireActiveUser: async who => ({ _id: who }), requireMembership, mustGet,
    expectedUploadId: path => path,
    mutate: (type, event, actor, handler) => db.runTransaction(async tx => {
      const key = [actor, type, event.requestId].join(':');
      const stored = await tx.collection('idempotency_records').doc(key).get();
      if (stored.data) return stored.data.result;
      const result = await handler(tx);
      await put(tx, 'idempotency_records', key, { result });
      return result;
    }),
    cloud: {
      uploadFile: async ({ cloudPath, fileContent }) => {
        files.set(cloudPath, fileContent);
        return { fileID: cloudPath };
      },
      downloadFile: async ({ fileID }) => ({ fileContent: files.get(fileID) }),
      getTempFileURL: async ({ fileList }) => ({ fileList: fileList.map(file => ({ tempFileURL: 'https://example.test/' + file.fileID })) })
    },
    normalizePerson: fields => fields,
    normalizePersonChanges: fields => fields,
    assertPersonDates: () => {},
    personUpdateData: patch => patch,
    createFamilyTx: async (scope, { _id }, openid, name) => {
      const key = 'f' + ++id;
      await put(scope, 'families', key, { owner: _id, name, relationRevision: 0, contentRevision: 0 });
      return key;
    },
    createPersonTx: async (scope, familyId, fields, openid, personId) => {
      const person = { ...fields, familyId, status: 'active' };
      await put(scope, 'persons', personId, person);
      return person;
    },
    createRelationTx: (scope, familyId, type, fromPersonId, toPersonId) =>
      put(scope, 'relations', 'r' + ++id, { familyId, type, fromPersonId, toPersonId, status: 'active' }),
    updateFamilyContent: (scope, familyId, patch) => scope.collection('families').doc(familyId).update(patch),
    audit: async () => {},
    moderateText,
    listPage: async (name, where, { cursor, pageSize = 20 }) => {
      const conditions = cursor ? { ...where, _id: db.command.gt(cursor) } : where;
      const { data } = await db.collection(name).where(conditions).orderBy('_id', 'asc').limit(pageSize + 1).get();
      return { items: data.slice(0, pageSize), nextCursor: data.length > pageSize ? data[pageSize - 1]._id : '' };
    },
    deleteFilesStrict: async keys => keys.forEach(key => files.delete(key)),
    personId: () => 'p' + ++id,
    listAll: async (collection, where) => (await db.collection(collection).where(where).get()).data
  });
  return { service, db, actor, files };
}

test('原生上传绑定草稿和临时路径，保存后替换临时图不影响原件，重复确认不重新保存', async () => {
  const { service, actor, files, db } = fixture();
  const draftId = 'native-photo';
  db.put(COLLECTION, draftId, { ownerId: 'admin', status: 'draft', version: 1, files: [], people: [], links: [] });
  const input = { draftId, layout: 'table', extension: 'jpg', requestId: 'prepare' };
  const task = await service.preparePhoto(input);
  assert.deepEqual(await service.preparePhoto(input), task);
  assert.match(task.cloudPath, /^staging\/admin\/import-/);
  const request = { draftId, sourceId: task.sourceId, fileId: task.cloudPath, requestId: 'save' };
  actor('reader');
  await assert.rejects(service.attach(request), { code: 'NO_PERMISSION' });
  actor('admin');
  await assert.rejects(service.attach({ ...request, fileId: 'other/' + task.cloudPath }), { code: 'IMPORT_UPLOAD_FAILED' });
  files.set(task.cloudPath, Buffer.alloc(650 * 1024 + 1));
  await assert.rejects(service.attach(request), { code: 'IMPORT_FILE_LIMIT' });
  files.set(task.cloudPath, Buffer.from('wrong'));
  await assert.rejects(service.attach(request), { code: 'IMPORT_BAD_FILE' });
  const photo = Buffer.from('ffd8ff010203', 'hex');
  files.set(task.cloudPath, photo);
  assert.deepEqual(await service.attach(request), { sourceId: task.sourceId });
  files.set(task.cloudPath, Buffer.from('different'));
  assert.deepEqual(await service.attach(request), { sourceId: task.sourceId });
  await assert.rejects(service.removeFile({ ...request, cancelUpload: true }), { code: 'IMPORT_CHANGED' });
  const draft = await service.get({ draftId });
  assert.equal(draft.files.length, 1);
  assert.equal(draft.files[0].state, 'uploaded');
  assert.ok(!JSON.stringify(draft).includes(task.cloudPath));
  const stored = (await db.collection(COLLECTION).doc(draftId).get()).data;
  assert.equal(stored.needsCleanup, true);
  assert.ok(stored.files.some(f => f.status === 'discarded' && f.expectedFileId === task.cloudPath));
  assert.match(stored.files[0].fileId, /^family-import\//);
  assert.deepEqual(files.get(stored.files[0].fileId), photo);
});

test('手机上传中断可立即取消，取消后的路径不能复用', async () => {
  const { service, db } = fixture();
  const draftId = 'cancel-photo';
  db.put(COLLECTION, draftId, { ownerId: 'admin', status: 'draft', version: 1, files: [], people: [], links: [] });
  const task = await service.preparePhoto({ draftId, layout: 'vertical', extension: 'png', requestId: 'prepare' });
  await service.removeFile({ draftId, sourceId: task.sourceId, cancelUpload: true, requestId: 'cancel' });
  assert.equal((await service.get({ draftId })).files.length, 0);
  await assert.rejects(service.attach({ draftId, sourceId: task.sourceId, fileId: task.cloudPath }), { code: 'IMPORT_SOURCE_NOT_FOUND' });
});

test('同一草稿分次新建和补录，重试不重复写入，原件仅当前管理员可取', async () => {
  const { service, db, actor } = fixture();
  const draftId = 'example-draft';
  db.put(COLLECTION, draftId, {
    ownerId: 'admin', familyId: '', familyName: '虚构陈氏家谱', status: 'draft', version: 1, people: [], links: [], files: []
  });
  const attach = {
    draftId, extension: 'csv', layout: 'sheet', requestId: 'upload',
    base64: Buffer.from('人物编号,姓名,性别,父亲编号,出生年,字辈\n1,陈志明,男,,1932,\n2,陈文远,男,1,,\n3,陈立新,男,2,,\n').toString('base64')
  };
  const source = await service.attach(attach);
  assert.deepEqual(await service.attach(attach), source);
  await assert.rejects(service.attach({ ...attach, base64: Buffer.from('姓名\n陈文远').toString('base64') }), { code: 'IMPORT_CHANGED' });

  let draft = await service.parse({ draftId, sourceId: source.sourceId });
  assert.equal(draft.people.length, 3);
  const people = draft.people.map(row => ({ ...row, confirmed: true }));
  const links = draft.links.map(row => ({ ...row, confirmed: true }));
  let version = (await service.save({ draftId, requestId: 'save', version: draft.version, people, links })).version;
  const firstBatch = { draftId, requestId: 'first', version, personIds: people.slice(0, 2).map(row => row.id), linkIds: [links[0].id] };
  const first = await service.commit(firstBatch);
  assert.equal(first.personsAdded, 2);
  assert.equal(first.relationsAdded, 1);
  assert.deepEqual(await service.commit(firstBatch), first);
  draft = await service.get({ draftId });

  const existingId = draft.people[0].personId;
  version = (await service.save({ draftId, requestId: 'fill', version: draft.version, links: [], people: [
    { id: 'matched', matchId: existingId, fields: { name: '陈志明', birthDate: '1933', generationCharacter: '志' }, confirmed: true }
  ] })).version;
  const match = (await service.get({ draftId })).people[3];
  const second = await service.commit({
    draftId, requestId: 'second', version, personIds: [people[2].id, match.id], linkIds: [links[1].id]
  });
  assert.equal(second.personsAdded, 1);
  assert.deepEqual(second.conflicts, [{ id: match.id, fields: ['birthDate'] }]);
  assert.equal(db.get('persons', existingId).birthDate, '1932');
  assert.equal(db.get('persons', existingId).generationCharacter, '志');

  draft = await service.get({ draftId });
  assert.equal(draft.pendingFields[0].current, '1932');
  await service.commit({ draftId, version: draft.version, requestId: 'keep-existing',
    resolve: { id: draft.pendingFields[0].id, keep: true, current: '1932' } });
  draft = await service.get({ draftId });
  await service.finish({ draftId, requestId: 'finish', version: draft.version, keep: true });
  const request = { draftId, sourceId: source.sourceId, archived: true };
  assert.ok((await service.fileUrl(request)).url);
  actor('viewer');
  await assert.rejects(service.fileUrl(request), { code: 'NO_PERMISSION' });
  db.put('families', first.familyId, { ...db.get('families', first.familyId), owner: 'viewer' });
  assert.ok((await service.fileUrl(request)).url);
  actor('admin');
  await assert.rejects(service.fileUrl(request), { code: 'NO_PERMISSION' });
});

test('后台清理过期草稿与上传中断的预留对象，保留仍在校对和管理员已归档的原件', async () => {
  const db = createDatabase();
  const clean = require('../cloudfunctions/youpuJobs/family-import-cleanup').createCleaner({
    db, deleteFiles: async items => deleted.push(...items)
  });
  const deleted = [];
  db.put(COLLECTION, 'expired', {
    status: 'draft', version: 1, expiresAt: new Date(1), links: [], people: [],
    files: [{ id: 'a', status: 'uploaded', fileId: 'photo' },
      { id: 'b', status: 'uploading', expectedFileId: 'interrupted' }]
  });
  db.put(COLLECTION, 'active', {
    status: 'draft', version: 1, expiresAt: new Date(5000),
    files: [{ id: 'a', status: 'ready', fileId: 'in-review' }]
  });
  db.put(COLLECTION, 'archive', {
    status: 'archived', version: 1, needsCleanup: true, files: [
      { id: 'a', status: 'discarded', fileId: 'removed' },
      { id: 'b', status: 'archived', fileId: 'keep' }
    ]
  });
  assert.equal(await clean.cleanup(new Date(1000)), 2);
  assert.deepEqual(deleted.sort(), ['interrupted', 'photo', 'removed']);
  assert.equal(db.get(COLLECTION, 'expired'), undefined);
  assert.equal(db.get(COLLECTION, 'active').files[0].fileId, 'in-review');
  assert.deepEqual(db.get(COLLECTION, 'archive').files.map(file => file.fileId), ['keep']);
  assert.equal(await clean.cleanup(new Date(1000)), 0);
});

test('真实锁定 SDK 支持两条识别接口，权限和超时分别提示且不泄露异常', async () => {
  const { Client } = require('../cloudfunctions/youpuUserApi/node_modules/tencentcloud-sdk-nodejs-ocr').ocr.v20181119;
  const sdk = new Client({ credential: {}, region: 'ap-shanghai' });
  for (const key of ['RecognizeTableOCR', 'GeneralAccurateOCR']) assert.equal(typeof sdk[key], 'function');
  for (const [code, expected] of [
    ['AuthFailure.UnauthorizedOperation', 'IMPORT_OCR_DENIED'],
    ['FailedOperation.UnOpenError', 'IMPORT_OCR_NOT_OPEN'],
    ['ETIMEDOUT', 'IMPORT_OCR_TIMEOUT']
  ]) {
    sdk.request = async () => { throw Object.assign(new Error('private-address'), { code }); };
    for (const layout of ['table', 'vertical']) {
      await assert.rejects(recognition.recognize(Buffer.from('fake'), 's', layout, () => sdk),
        error => error.code === expected && !error.message.includes('private-address') &&
          (expected !== 'IMPORT_OCR_NOT_OPEN' || error.message.includes('尚未开通')));
    }
  }
});

function seededDraft(rows, links = []) {
  const scope = fixture();
  const files = rows.map(({ id }) => ({ id, name: id + '.csv', fileId: id, extension: 'csv', status: 'ready' }));
  scope.db.put(COLLECTION, 'merge', {
    ownerId: 'admin', familyId: '', familyName: '虚构草稿', version: 1, status: 'draft', files, links,
    people: rows.map(row => ({ confirmed: true, source: { sourceId: row.id, row: 2 }, ...row }))
  });
  return scope;
}

for (const split of [false, true]) {
  test('同人合并补空并保护待核字段，' + (split ? '先提交主行' : '同批新建'), async () => {
    const { service, db, actor } = seededDraft([
      { id: 'a', fields: { name: '虚构甲', birthDate: '1932', gender: 'male' } },
      { id: 'b', aliasId: 'a', fields: { name: '虚构甲', birthDate: '1933', bio: '第二页简介' } },
      { id: 'c', fields: { name: '虚构乙', gender: 'male' } }
    ], ['a', 'b'].map(id => ({ id: 'l' + id, type: 'parent_child', from: id, to: 'c', confirmed: true })));
    const draftId = 'merge';
    if (split) await service.commit({ draftId, requestId: 'one', personIds: ['a'], version: 1 });
    const batch = { draftId, requestId: 'two', version: split ? 2 : 1, personIds: split ? ['b', 'c'] : ['a', 'b', 'c'], linkIds: ['la', 'lb'] };
    const result = await service.commit(batch);
    assert.deepEqual(await service.commit(batch), result);
    assert.equal(db.all('persons').length, 2);
    assert.equal(db.all('relations').length, 1);
    const d = await service.get({ draftId });
    const id = d.people[0].personId;
    assert.equal(id, d.people[1].personId);
    assert.equal(db.get('persons', id).bio, '第二页简介');
    assert.equal(db.get('persons', id).birthDate || '', split ? '1932' : '');
    assert.equal(d.pendingFields.length, 1);
    const field = d.pendingFields[0];
    assert.equal(field.field, 'birthDate');
    assert.deepEqual(field.rowIds, ['a', 'b']);
    const base = { draftId, version: d.version };
    await assert.rejects(service.finish({ ...base, requestId: 'old', discardUnfinished: true }), { code: 'IMPORT_PENDING_FIELDS' });
    await assert.rejects(service.removeFile({ ...base, requestId: 'remove', sourceId: 'b' }), { code: 'IMPORT_PENDING_FIELDS' });
    const resolve = { ...base, requestId: 'fix', resolve: { id: field.id, rowId: 'b', current: field.current, keep: split } };
    actor('viewer');
    await assert.rejects(service.commit(resolve), { code: 'NO_PERMISSION' });
    actor('admin');
    if (!split) {
      db.put('persons', id, { ...db.get('persons', id), birthDate: '1940' });
      await assert.rejects(service.commit(resolve), { code: 'GRAPH_CHANGED' });
      db.put('persons', id, { ...db.get('persons', id), birthDate: '' });
    }
    const saved = await service.commit(resolve);
    assert.deepEqual(await service.commit(resolve), saved);
    assert.equal(db.get('persons', id).birthDate, split ? '1932' : '1933');
    assert.equal((await service.get({ draftId })).pendingFields.length, 0);
    assert.equal(db.all('persons').length, 2);
  });
}

test('草稿和归档 CSV 的 GB18030 预览与实际解析一致，撤销权限后不可读', async () => {
  const { service, actor } = seededDraft([]);
  const draftId = 'merge';
  const base64 = Buffer.from('d0d5c3fb2cd0d4b1f00ad5c5bcd72cc4d00a', 'hex').toString('base64');
  const { sourceId } = await service.attach({ draftId, requestId: 'gb', extension: 'csv', layout: 'sheet', base64 });
  const d = await service.parse({ draftId, sourceId });
  assert.equal(d.people[0].fields.name, '张甲');
  const request = { draftId, sourceId, csvText: true };
  assert.equal((await service.fileUrl(request)).csvText, '姓名,性别\n张甲,男\n');
  actor('viewer');
  await assert.rejects(service.fileUrl(request), { code: 'NO_PERMISSION' });
  actor('admin');
  const person = { ...d.people[0], confirmed: true };
  const { version } = await service.save({ draftId, version: d.version, requestId: 'ok', people: [person], links: [] });
  await service.commit({ draftId, version, personIds: [person.id], requestId: 'commit' });
  await service.finish({ draftId, version: version + 1, requestId: 'finish', keep: true });
  request.archived = true;
  assert.match((await service.fileUrl(request)).csvText, /张甲/);
  actor('viewer');
  await assert.rejects(service.fileUrl(request), { code: 'NO_PERMISSION' });
});

test('姓名、性别或日期有疑点可暂存，过期版本和无效确认由服务端拒绝', async () => {
  const { service } = seededDraft([]);
  const save = (fields, confirmed, version = 1) => service.save({
    draftId: 'merge', requestId: 'save', people: [{ id: 'a', confirmed, fields }], links: [], version
  });
  await assert.rejects(save({}, true), { code: 'PERSON_NAME_REQUIRED' });
  await assert.rejects(save({ name: '陈甲' }, true), { code: 'IMPORT_PERSON_GENDER' });
  await assert.rejects(save({ name: '陈甲', gender: 'male', birthDate: '1932-13' }, true), { code: 'INVALID_PERSON_DATE' });
  await assert.rejects(save({}, false, 0), { code: 'IMPORT_CHANGED' });
  assert.equal((await save({ name: '陈甲' }, false)).version, 2);
});

test('横表跳过标题与非表格块，稀疏列保留坐标，重复编号和无效引用不猜关系', () => {
  const cell = (RowTl, ColTl, Text) => ({ RowTl, ColTl, Text, Polygon: [{ X: 1, Y: 1 }, { X: 5, Y: 8 }] });
  const sheets = recognition.tableSheets({ TableDetections: [{ Type: 0, Cells: [cell(0, 0, '旁注')] }, {
    Type: 1, Cells: [cell(0, 0, '示例'), cell(1, 0, '编号'), cell(1, 2, '姓名'), cell(1, 3, '父亲编号'),
      cell(2, 0, '1'), cell(2, 2, '同名'), cell(3, 0, '1'), cell(3, 2, '同名'),
      cell(4, 2, '子甲'), cell(4, 3, '1'), cell(5, 2, '子乙'), cell(5, 3, '9')]
  }] });
  assert.deepEqual(sheets.map(s => s.header), [['编号', '', '姓名', '父亲编号']]);
  const result = parser.mapTable('photo', sheets);
  assert.equal(result.people.length, 4);
  assert.equal(result.people[0].source.row, 3);
  assert.equal(result.people[0].source.position.bottom, 8);
  assert.deepEqual(result.links.map(link => link.from), ['', '']);
});

test('竖排两页按校对结果入谱，同页同人及跨页补录逐条核对端点，保留待考旁注', async () => {
  const expected = require('./fixtures/family-import/expected.json');
  const line = (x, DetectedText) => ({ DetectedText, ItemPolygon: { X: x, Y: 2, Width: 16, Height: 120 } });
  const pages = [
    [line(25, '陈文杰，配周玉兰。'), line(75, '陈 志 明，配李素云，长子陈文远，次子陈文杰。'), line(125, '上页')],
    [line(25, '陈立新，生辰待考。'), line(75, '陈文远，配赵芳，长子陈立新。'), line(125, '下页')]
  ];
  const { service, db } = fixture(async (_, id) => recognition.verticalDraft(id, { TextDetections: pages.shift() }));
  let familyId = '';
  for (const n of [1, 2]) {
    const draftId = 'v' + n;
    db.put(COLLECTION, draftId, { ownerId: 'admin', familyId, familyName: '虚构世系', status: 'draft', version: 1, files: [], people: [], links: [] });
    const name = 'vertical-page-' + n + '.png';
    const base64 = require('node:fs').readFileSync(require.resolve('./fixtures/family-import/' + name)).toString('base64');
    const { sourceId } = await service.attach({ draftId, requestId: draftId, layout: 'vertical', extension: 'png', name, base64 });
    const d = await service.parse({ draftId, sourceId });
    assert.equal(d.people.length, n === 1 ? 6 : 3);
    assert.equal(d.links.length, n === 1 ? 4 : 2);
    assert.equal(d.people[0].source.position.left, 75);
    if (n === 2) assert.deepEqual(d.files[0].snippets.map(item => item.excerpt), ['下页', ...expected[name].unresolved]);
    const people = d.people.map(row => ({ ...row, confirmed: true, fields: { ...row.fields,
      gender: ['李素云', '周玉兰', '赵芳'].includes(row.fields.name) ? 'female' : 'male' } }));
    if (n === 1) people[4].aliasId = people[3].id;
    else people[0].matchId = (await service.candidates({ draftId, query: expected.crossPage.name })).people[0].id;
    const links = d.links.map(row => ({ ...row, confirmed: true }));
    const { version } = await service.save({ draftId, version: d.version, people, links, requestId: 'save' + n });
    const result = await service.commit({ draftId, version, requestId: 'write' + n,
      personIds: people.map(r => r.id), linkIds: links.map(r => r.id) });
    familyId = result.familyId;
    assert.equal(db.all('persons').length, n === 1 ? 5 : 7);
  }
  const names = new Map(db.all('persons').map(p => [p._id, p.name]));
  for (const [type, key] of [['parent_child', 'parentChild'], ['spouse', 'spouse']]) {
    const pair = row => (type === 'spouse' ? row.slice().sort() : row).join('/');
    const actual = db.all('relations').filter(r => r.type === type).map(r => pair([names.get(r.fromPersonId), names.get(r.toPersonId)]));
    const wanted = [1, 2].flatMap(n => expected['vertical-page-' + n + '.png'][key]).map(pair);
    assert.deepEqual(actual.sort(), wanted.sort());
  }
});

test('真实 SDK 横表方法经请求边界返回单元格后，入谱端点逐条符合虚构样张', async () => {
  const { Client } = require('../cloudfunctions/youpuUserApi/node_modules/tencentcloud-sdk-nodejs-ocr').ocr.v20181119;
  const sdk = new Client({ credential: {}, region: 'ap-shanghai' });
  const name = 'printed-table.png';
  const expected = require('./fixtures/family-import/expected.json')[name];
  const base64 = require('node:fs').readFileSync(require.resolve('./fixtures/family-import/' + name)).toString('base64');
  sdk.request = async (action, params) => {
    assert.equal(action, 'RecognizeTableOCR');
    assert.equal(params.ImageBase64, base64);
    const rows = [
      ['姓名', '性别', '父亲', '母亲', '配偶'],
      ['陈志明', '男', '', '', '李素云'], ['李素云', '女', '', '', '陈志明'],
      ['陈文远', '男', '陈志明', '李素云'], ['陈文杰', '男', '陈志明', '李素云']
    ];
    return { TableDetections: [{ Cells: rows.flatMap((row, RowTl) => row.map((Text, ColTl) => ({ Text, RowTl, ColTl }))) }] };
  };
  const { service, db } = fixture((...args) => recognition.recognize(...args, () => sdk));
  const draftId = 'printed';
  db.put(COLLECTION, draftId, { ownerId: 'admin', familyId: '', familyName: '虚构横表', status: 'draft', version: 1, files: [], people: [], links: [] });
  const { sourceId } = await service.attach({ draftId, requestId: draftId, layout: 'table', extension: 'png', name, base64 });
  const d = await service.parse({ draftId, sourceId });
  assert.deepEqual(d.people.map(row => row.fields.name), expected.people);
  assert.equal(d.links.length, 6); // Both spouse cells are confirmed, then deduplicated.
  const confirm = row => ({ ...row, confirmed: true });
  const { version } = await service.save({ draftId, requestId: 'save', version: d.version,
    people: d.people.map(confirm), links: d.links.map(confirm) });
  await service.commit({ draftId, requestId: 'commit', version,
    personIds: d.people.map(r => r.id), linkIds: d.links.map(r => r.id) });
  const names = new Map(db.all('persons').map(p => [p._id, p.name]));
  for (const [type, key] of [['parent_child', 'parentChild'], ['spouse', 'spouse']]) {
    const pairs = db.all('relations').filter(r => r.type === type).map(r => [names.get(r.fromPersonId), names.get(r.toPersonId)]);
    assert.deepEqual(pairs, expected[key]);
  }
});

test('空白页返回识别失败或没有可用结果时按版式提示重拍，保留脱敏诊断', async () => {
  const code = 'FailedOperation.OcrFailed';
  const requestId = '00000000-0000-0000-0000-000000000001';
  for (const [layout, hint] of [['table', '拍全表头'], ['vertical', '确保文字清晰']]) {
    for (const failed of [false, true]) {
      const read = async () => {
        if (failed) throw Object.assign(new Error('private-detail'), { code, requestId });
        return { TableDetections: [], TextDetections: [] };
      };
      await assert.rejects(recognition.recognize(Buffer.from('blank'), 's', layout,
        () => ({ RecognizeTableOCR: read, GeneralAccurateOCR: read })), error =>
        error.code === 'IMPORT_RETAKE' && error.message.includes(hint) && !error.message.includes('private-detail') &&
        (!failed || (error.vendorCode === code && error.vendorRequest === requestId)));
    }
  }
});

test('单页失败可重试，识别中与已完成页不重复请求，片段不伪装成人物', async () => {
  let attempts = 0;
  let release;
  let signal;
  const started = new Promise(resolve => { signal = resolve; });
  const { service, db } = fixture(async () => {
    attempts++;
    if (attempts === 1) throw parser.importError('IMPORT_RETAKE', '请重拍');
    signal();
    await new Promise(resolve => { release = resolve; });
    return { people: [], links: [], snippets: [{ row: 1, excerpt: '生辰待考' }] };
  });
  const draftId = 'retry';
  db.put(COLLECTION, draftId, { ownerId: 'admin', familyId: '', familyName: '虚构竖排', status: 'draft', version: 1,
    files: [], links: [], people: [{ id: 'manual', fields: { name: '已校对' }, confirmed: true }] });
  const { sourceId } = await service.attach({ draftId, requestId: draftId, layout: 'vertical', extension: 'png',
    base64: Buffer.from('89504e470d0a1a0a', 'hex').toString('base64') });
  const read = () => service.parse({ draftId, sourceId, requestId: 'read' });
  assert.equal((await read()).files[0].errorCode, 'IMPORT_RETAKE');
  const retry = read();
  await started;
  assert.equal((await read()).files[0].state, 'reading');
  release();
  assert.equal((await retry).files[0].errorCode, 'IMPORT_REVIEW_REQUIRED');
  const d = await read();
  assert.equal(attempts, 2);
  assert.deepEqual(d.people.map(p => p.fields.name), ['已校对']);
  assert.equal(d.files[0].snippets.length, 1);
});

test('导入页使用实际导入服务分批入谱，重开草稿后继续确认剩余一人和一条关系', async () => {
  const { loadPage } = require('./helpers/family-import-page');
  const { service, db } = fixture();
  const draftId = 'review-draft';
  db.put(COLLECTION, draftId, { ownerId: 'admin', familyId: '', familyName: '虚构家谱', status: 'draft',
    version: 1, people: [], links: [], files: [] });
  const { sourceId } = await service.attach({
    draftId, extension: 'csv', layout: 'sheet', requestId: 'upload',
    base64: Buffer.from('人物编号,姓名,性别,父亲编号\n1,陈甲,男,\n2,陈乙,男,1\n3,陈丙,女,2\n').toString('base64')
  });
  let sequence = 0;
  const openPage = () => loadPage(null, { showModal: async () => ({ confirm: true }) }, (action, data) =>
    service[action.split('.')[1]]({ ...data, requestId: data.idempotencyKey || 'review-' + ++sequence }),
  { invalidateFamilyData() {} }).page;
  const confirm = async (page, kind, row) => {
    await page.saveRow({ currentTarget: { dataset: { kind, id: row.id, mode: 'confirm' } } });
    assert.equal(page.data.error, '');
  };
  const first = openPage();
  await first.open(draftId);
  await first.readFile(sourceId);
  const { people, links } = first.data.draft;
  await confirm(first, 'person', people[0]);
  await confirm(first, 'person', people[1]);
  await confirm(first, 'link', links[0]);
  first.switchReview({ currentTarget: { dataset: { tab: 'confirmed' } } });
  assert.equal(first.data.selectedCount, 3);
  await first.commit();
  assert.equal(first.data.error, '');
  assert.deepEqual(Array.from(first.data.tabs, item => item.count), [2, 0, 3]);
  first.onUnload();
  const second = openPage();
  await second.open(draftId);
  await confirm(second, 'person', people[2]);
  await confirm(second, 'link', links[1]);
  assert.equal(second.data.reviewTab, 'confirmed');
  assert.equal(second.data.selectedCount, 2);
  await second.commit();
  assert.equal(second.data.error, '');
  assert.deepEqual(Array.from(second.data.tabs, item => item.count), [0, 0, 5]);
  assert.equal((await db.collection('persons').get()).data.length, 3);
  assert.equal((await db.collection('relations').get()).data.length, 2);
});

test('首次保存时命名，取消和审核失败不建谱，丢失回包后可从当前家谱列表续做', async () => {
  const { loadPage } = require('./helpers/family-import-page');
  const { service, db, actor } = fixture(null, async (_, values) => {
    check(!values.includes('拒绝命名'), 'MODERATION_FAILED');
  });
  let seq = 0;
  let graph;
  let lost = true;
  const app = {
    invalidateFamilyData() {},
    getGraph: async id => { assert.equal(db.get('families', id).name, '陈氏家谱'); },
    loadFamilyPages: async () => ({ families: db.all('families').map(f => ({ ...f, status: 'active' })) }),
    openFullGraph: family => { graph = family; }
  };
  const fresh = () => {
    const { page, realUpload } = loadPage(async () => ({ tempFiles: [{ path: 'sheet', name: '虚构.csv' }] }), {
      showModal: async () => ({ confirm: true }),
      switchTab: async ({ url }) => assert.equal(url, '/pages/tree/index'),
      getFileSystemManager: () => ({
        readFile: opts => opts.success({ data: Buffer.from('人物编号,姓名,性别,父亲编号\n1,陈甲,男,\n2,陈乙,男,1\n3,陈丙,女,2\n').toString('base64') })
      })
    }, async (type, payload) => {
      const action = type.split('.')[1];
      const result = await service[action]({ ...payload, requestId: payload.idempotencyKey || 'call-' + ++seq });
      if (action === 'commit' && lost) {
        lost = false;
        throw { code: 'CLOUD_FUNCTION_TIMEOUT' };
      }
      return result;
    }, app);
    page.upload = realUpload;
    return page;
  };
  const tap = (page, id) => page.openDraft({ currentTarget: { dataset: { id } } });
  const confirm = async (page, kind, row) => {
    await page.saveRow({ currentTarget: { dataset: { kind, id: row.id, mode: 'confirm' } } });
    assert.equal(page.data.error, '');
  };
  const first = fresh();
  await first.onLoad({});
  await first.chooseSpreadsheet();
  assert.equal(first.data.error, '');
  const draftId = first.data.draft.id;
  assert.equal(first.data.draft.familyName, '');
  assert.equal((await service.list({})).drafts.length, 0);
  first.onUnload();
  const page = fresh();
  await page.onLoad({});
  assert.match(page.data.drafts[0].name, /电子表格 · 3 人/);
  await tap(page, page.data.drafts[0].id);
  const { people, links } = page.data.draft;
  await confirm(page, 'person', people[0]);
  await confirm(page, 'person', people[1]);
  await confirm(page, 'link', links[0]);
  await page.commit();
  assert.ok(page.data.naming);
  page.cancelName();
  assert.equal(page.data.selectedCount, 3);
  await page.commit();
  await page.commit();
  assert.match(page.data.error, /名称/);
  page.changeFamilyName({ detail: { value: '拒绝命名' } });
  await page.commit();
  assert.ok(page.data.error);
  assert.equal(db.all('families').length, 0);
  page.changeFamilyName({ detail: { value: ' 陈氏家谱 ' } });
  await page.commit();
  assert.equal(page.data.error, '');
  assert.equal(page.data.outcome.name, '陈氏家谱');
  assert.match(page.data.outcome.left, /1 条人物记录、1 条关系/);
  await page.viewFamily();
  assert.equal(graph.name, '陈氏家谱');
  const familyId = graph._id;
  assert.equal((await service.list({ scope: 'current' })).drafts.length, 0);
  const next = fresh();
  await next.onLoad({ familyId });
  assert.equal(next.data.target, '陈氏家谱');
  assert.equal(next.data.drafts[0].id, draftId);
  await tap(next, next.data.drafts[0].id);
  await confirm(next, 'person', people[2]);
  await confirm(next, 'link', links[1]);
  await next.commit();
  assert.equal(next.data.outcome.left, '');
  assert.equal(db.all('families').length, 1);
  assert.equal(db.all('persons').length, 3);
  await next.finish();
  assert.equal(next.data.outcome.closed, true);
  assert.equal((await service.archiveList({ familyId })).archives.length, 1);
  actor('viewer');
  await assert.rejects(service.list({ familyId, scope: 'current' }), { code: 'NO_PERMISSION' });
});

test('旧请求仍需名称，当前列表按创建人、目标家谱及游标隔离，未命名不可空名入谱', async () => {
  const { service, db, actor } = fixture();
  await assert.rejects(service.start({}), { code: 'FAMILY_NAME_REQUIRED' });
  const old = await service.start({ familyName: '已命名', requestId: 'legacy' });
  const modern = await service.start({ deferName: true, requestId: 'new' });
  assert.deepEqual((await service.list({})).drafts.map(d => d.id), [old.draftId]);
  const first = await service.list({ scope: 'current', pageSize: 1 });
  const second = await service.list({ scope: 'current', pageSize: 1, cursor: first.nextCursor });
  assert.equal(second.drafts[0].id, modern.draftId);
  const initial = { draftId: modern.draftId, version: 1, requestId: 'start' };
  await assert.rejects(service.commit(initial), { code: 'FAMILY_NAME_REQUIRED' });
  await assert.rejects(service.commit({ ...initial, familyName: '陈'.repeat(41) }), { code: 'FAMILY_NAME_REQUIRED' });
  assert.equal(db.all('families').length, 0);
  actor('other');
  assert.equal((await service.list({ scope: 'current' })).drafts.length, 0);
  await assert.rejects(service.get(modern), { code: 'NO_PERMISSION' });
});

function bulkFixture(count, intercept) {
  const { service, db } = fixture();
  const { loadPage } = require('./helpers/family-import-page');
  const draftId = 'continuous';
  const people = Array.from({ length: count }, (_, i) => ({
    id: 'p' + i, fields: { name: '陈家' + i, gender: 'male' }, confirmed: false
  }));
  const links = people.slice(1).map((row, i) => ({
    id: 'r' + i, from: 'p' + Math.floor(i / 2), to: row.id, type: 'parent_child', confirmed: false
  }));
  const initial = { ownerId: 'admin', familyId: '', familyName: '', status: 'draft', version: 1, people, links, files: [] };
  const reset = () => db.put(COLLECTION, draftId, initial);
  reset();
  const calls = [];
  const open = async () => {
    const { page } = loadPage(null, { showModal: async () => ({ confirm: true }) }, async (type, data) => {
      const action = type.split('.')[1];
      calls.push({ action, data });
      const request = () => service[action]({ ...data, requestId: data.idempotencyKey || 'call-' + calls.length });
      return intercept ? intercept({ action, request, page, db }) : request();
    }, { invalidateFamilyData() {} });
    await page.open(draftId);
    return page;
  };
  const save = async page => {
    await page.commit();
    assert.ok(page.data.naming, page.data.error);
    page.changeFamilyName({ detail: { value: '虚构连续导入' } });
    await page.commit();
    assert.equal(page.data.error, '');
  };
  return { db, open, calls, save, initial, reset, service, draftId };
}

test('批量确认分组不超过 80，首批后暂停重开，保留本轮范围、累计新增和手动排除', async () => {
  let pause = true;
  const f = bulkFixture(60, async ({ action, request, page }) => {
    const value = await request();
    if (action === 'commit' && pause) {
      pause = false;
      page.onHide();
      throw { code: 'CLOUD_FUNCTION_TIMEOUT' };
    }
    return value;
  });
  const first = await f.open();
  await first.confirmAll();
  assert.deepEqual(f.calls.filter(x => x.action === 'save').map(x => x.data.confirmIds.length), [80, 39]);
  first.toggleSelected({ currentTarget: { dataset: { id: 'p59' } } });
  assert.equal(first.data.eligibleCount, 117);
  await f.save(first);
  assert.equal(first.data.paused.total, 117);
  assert.equal(f.calls.filter(x => x.action === 'commit').length, 1);
  first.onUnload();
  const second = await f.open();
  assert.equal(second.data.selected.p59, undefined);
  assert.equal(second.data.selected.r58, undefined);
  await second.commit();
  assert.equal(second.data.error, '');
  assert.equal(second.data.progress.done, 117);
  assert.match(second.data.outcome.summary, /59 位成员、58 条关系/);
  assert.match(second.data.outcome.left, /1 条人物记录、1 条关系/);
  assert.ok(f.calls.filter(x => x.action === 'commit').every(x => x.data.personIds.length + x.data.linkIds.length <= 24));
  assert.equal(f.db.all('families').length, 1);
  assert.equal(f.db.all('persons').length, 59);
});

test('确认保留异常和依赖分支，正常部分先入谱，补齐后继续', async () => {
  const f = bulkFixture(12);
  f.initial.people[1].fields.gender = '';
  f.initial.people[2].fields.name = f.initial.people[5].fields.name;
  f.reset();
  const page = await f.open();
  const risk = page.data.draft.review.blocked;
  assert.match(risk.p2, /同名/);
  assert.match(risk.p5, /同名/);
  assert.match(risk.r0, /关联人物/);
  await assert.rejects(f.service.save({ draftId: f.draftId, requestId: 'bad', version: 1, confirmIds: ['p1'] }),
    { code: 'IMPORT_UNCONFIRMED' });
  page.toggleSkip({ currentTarget: { dataset: { id: 'p8' } } });
  await page.confirmAll();
  assert.equal(page.data.draft.people[8].confirmed, false);
  assert.equal(page.data.draft.links[7].confirmed, false);
  page.chooseBranch({ currentTarget: { dataset: { id: 'p0' } } });
  await f.save(page);
  assert.equal(f.db.all('persons').length, 1);
  assert.ok(page.data.outcome.left);
  const next = await f.open();
  for (const [id, patch] of [['p1', { gender: 'male' }], ['p2', { name: '陈家乙' }]]) {
    next.editPerson({ currentTarget: { dataset: { id } } });
    Object.assign(next.data.editing.row.fields, patch);
    await next.saveRow({ currentTarget: { dataset: { mode: 'confirm' } } });
    assert.equal(next.data.error, '');
  }
  await next.confirmAll();
  await next.commit();
  assert.equal(next.data.error, '');
  assert.equal(next.data.outcome.left, '');
  assert.equal(f.db.all('persons').length, 12);
});

test('同名风险覆盖完整谱内名单、亲属和同年，普通重名只提示，人工核实后不再拦截', async () => {
  const { reviewDraft } = require('../cloudfunctions/youpuUserApi/family-import-review');
  const f = bulkFixture(6);
  const { people } = f.initial;
  people[1].fields.name = people[2].fields.name;
  people[5].fields.birthDate = '1930';
  const existing = Array.from({ length: 100 }, (_, i) => ({ _id: 'm' + i, name: '赵' + i }));
  existing[99].name = people[5].fields.name;
  existing[99].birthDate = '1930-05-01';
  existing[80].name = people[4].fields.name;
  const { blocked, notes } = reviewDraft(f.initial, existing);
  assert.match(blocked.p1, /亲属/);
  assert.match(blocked.p5, /年份/);
  assert.match(notes.p4, /同名/);
  assert.equal(blocked.p4, undefined);
  f.reset();
  const page = await f.open();
  for (const id of ['p1', 'p2']) {
    page.editPerson({ currentTarget: { dataset: { id } } });
    await page.saveRow({ currentTarget: { dataset: { mode: 'confirm' } } });
    assert.equal(page.data.draft.review.blocked[id], undefined);
  }
  await page.confirmAll();
  await f.save(page);
  assert.equal(f.db.all('persons').length, 6);
});

test('保存时另一设备修改草稿即停，禁止使用旧版本恢复或扩大范围', async () => {
  let changes = 0;
  const f = bulkFixture(32, async ({ action, request, db }) => {
    const value = await request();
    if (action === 'commit' && !changes++) {
      const d = db.get(COLLECTION, 'continuous');
      db.put(COLLECTION, 'continuous', { ...d, version: d.version + 1 });
    }
    return value;
  });
  const page = await f.open();
  await page.confirmAll();
  await page.commit();
  page.changeFamilyName({ detail: { value: '虚构连续导入' } });
  await page.commit();
  assert.match(page.data.error, /草稿已更新/);
  assert.equal(changes, 1);
  assert.equal(page.data.draft.run, undefined);
});

test('结束回执丢失时沿用请求号及原件决定，不重复建档或关闭', async () => {
  let attempts = 0;
  const f = bulkFixture(1, async ({ action, request }) => {
    const value = await request();
    if (action === 'finish' && !attempts++) throw { code: 'CLOUD_FUNCTION_TIMEOUT' };
    return value;
  });
  f.initial.files.push({ id: 's', status: 'ready', fileId: 'sample', name: '表格', extension: 'csv' });
  f.reset();
  const page = await f.open();
  await page.confirmAll();
  await f.save(page);
  page.showGraph = async () => {};
  await page.finish();
  assert.ok(page.data.finishUnknown);
  await page.finish();
  assert.equal(page.data.outcome.closed, true);
  assert.match(page.data.outcome.summary, /已保留/);
  const finishes = f.calls.filter(x => x.action === 'finish');
  assert.equal(finishes.length, 2);
  assert.deepEqual(finishes[0].data, finishes[1].data);
  assert.equal(f.db.get(COLLECTION, f.draftId).status, 'archived');
});

test('同名父子不可关联为同一人，搜索确认不影响范围外及手动排除项', async () => {
  const f = bulkFixture(5);
  f.initial.people[1].fields.name = f.initial.people[0].fields.name;
  f.reset();
  const page = await f.open();
  const tap = dataset => ({ currentTarget: { dataset } });
  page.editPerson(tap({ id: 'p1' }));
  page.chooseAlias({ detail: { value: 1 } });
  await page.saveRow(tap({ mode: 'confirm' }));
  assert.match(page.data.error, /不能合并/);
  assert.equal(f.calls.filter(c => c.action === 'save').length, 0);
  page.closeEditor();
  page.searchRows({ detail: { value: '陈家3' } });
  await page.confirmAll();
  assert.deepEqual(Array.from(page.data.draft.people.filter(x => x.confirmed), x => x.id), ['p3']);
  page.toggleSelected(tap({ id: 'p3' }));
  page.switchReview(tap({ tab: 'pending' }));
  await page.confirmAll();
  assert.equal(page.data.selected.p3, undefined);
  assert.equal(page.data.selected.p4, true);
});

test('首批已写入但连回读也失败，原样重试保留同一轮次，重放不重复入谱', async () => {
  let lost = false;
  let failedRead = false;
  const f = bulkFixture(26, async ({ action, request }) => {
    if (action === 'get' && lost && !failedRead) {
      failedRead = true;
      throw { code: 'CLOUD_FUNCTION_TIMEOUT' };
    }
    const value = await request();
    if (action === 'commit' && !lost) {
      lost = true;
      throw { code: 'CLOUD_FUNCTION_TIMEOUT' };
    }
    return value;
  });
  const page = await f.open();
  await page.confirmAll();
  await page.commit();
  page.changeFamilyName({ detail: { value: '重试样张' } });
  await page.commit();
  assert.ok(page.data.error);
  await page.commit();
  const commits = f.calls.filter(c => c.action === 'commit');
  assert.deepEqual(commits[0].data, commits[1].data);
  assert.equal(page.data.error, '');
  assert.equal(page.data.progress.done, 51);
  assert.equal(f.db.all('families').length, 1);
  assert.equal(f.db.all('persons').length, 26);
});
