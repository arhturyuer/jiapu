const crypto = require('node:crypto');
const { decodeCsv, parseSpreadsheet, mapTable, suggestMapping, template, fields, text } = require('./family-import-parser');
const { recognize } = require('./family-import-ocr');
const { groupPeople, checkedFields } = require('./family-import-merge');
const { cleanFields, fillBlanks, planRelations, blank } = require('./family-import-graph');

const { reviewDraft, runProgress } = require('./family-import-review');

const COLLECTION = 'family_import_drafts';
const MAX_FILE_BYTES = 650 * 1024;
const MAX_DRAFT_BYTES = 700 * 1024;
const MAX_FILES = 12;
const MAX_PEOPLE = 500;
const MAX_RELATIONS = 2000;
const BATCH_WRITES = 24;
const OPTION_LABELS = { table: '横排成员表', vertical: '竖排世系页' };

function digest(input, length = 28) {
  return crypto.createHash('sha256').update(input).digest('hex').slice(0, length);
}

function safeFile(data, extension, assert) {
  const encoded = typeof data === 'string' ? data : '';
  assert(encoded.length > 0 && encoded.length <= Math.ceil(MAX_FILE_BYTES / 3) * 4 &&
    /^[A-Za-z0-9+/]+={0,2}$/.test(encoded), 'IMPORT_FILE_LIMIT', '请选择不超过 650 KB 的文件');
  return validateBytes(Buffer.from(encoded, 'base64'), extension, assert);
}

function validateBytes(bytes, extension, assert) {
  assert(bytes.length && bytes.length <= MAX_FILE_BYTES, 'IMPORT_FILE_LIMIT', '请选择不超过 650 KB 的文件');
  const signature = bytes.subarray(0, 8).toString('hex');
  if (extension === 'jpg' || extension === 'jpeg') assert(signature.startsWith('ffd8ff'), 'IMPORT_BAD_FILE', '请选择 JPEG 照片');
  if (extension === 'png') assert(signature === '89504e470d0a1a0a', 'IMPORT_BAD_FILE', '请选择 PNG 图片');
  if (extension === 'xlsx') assert(signature.startsWith('504b0304'), 'IMPORT_BAD_FILE', '请选择有效的 .xlsx 文件');
  return bytes;
}

function createService(deps) {
  const { db, cloud, assert, getOpenid, requireActiveUser, requireMembership, mustGet, mutate,
    listAll, listPage, moderateText, normalizePersonChanges, assertPersonDates, personUpdateData,
    createPersonTx, createRelationTx, createFamilyTx, updateFamilyContent, audit, deleteFilesStrict, personId,
    recognizePhoto = (bytes, id, layout) => recognize(bytes, id, layout, cloud.sharedTest?.ocrClient),
    expectedUploadId = () => '' } = deps;

  async function actor() {
    const openid = getOpenid();
    return { openid, user: await requireActiveUser(openid) };
  }

  async function draftFor(event, identity, scope = db) {
    const draft = await mustGet(scope, COLLECTION, text(event.draftId, 80), 'IMPORT_NOT_FOUND', '导入草稿不存在');
    assert(draft.ownerId === identity.user._id, 'NO_PERMISSION', '不能查看其他用户的导入草稿');
    assert(draft.status === 'draft', 'IMPORT_CLOSED', '这份草稿已经结束');
    if (draft.familyId) await requireMembership(draft.familyId, ['admin'], scope, identity.openid);
    return draft;
  }

  function version(draft, event) {
    assert(draft.version === event.version, 'IMPORT_CHANGED', '草稿刚刚发生变化，请重新打开');
  }

  function validateSize(draft) {
    assert(draft.people.length <= MAX_PEOPLE && draft.links.length <= MAX_RELATIONS &&
      Buffer.byteLength(JSON.stringify(draft), 'utf8') <= MAX_DRAFT_BYTES, 'IMPORT_DRAFT_LIMIT', '草稿内容过多，请分成多次导入');
  }

  function publicDraft(draft) {
    return {
      id: draft._id, version: draft.version, familyId: draft.familyId, familyName: draft.familyName,
      lastCommit: draft.lastCommit || null, people: draft.people, links: draft.links, expiresAt: draft.expiresAt, pendingFields: draft.pendingFields || [],
      files: draft.files.filter(file => file.status !== 'discarded').map(file => ({
        id: file.id, name: file.name, layout: file.layout, state: file.status, error: file.error || '', errorCode: file.errorCode || '',
        sheets: (file.sheets || []).map((sheet, i) => ({
          name: sheet.name, header: sheet.header, sample: sheet.rows.slice(0, 2), suggested: suggestMapping(sheet.header),
          mapping: (file.mappings || [])[i] || {}
        })), snippets: file.snippets || []
      }))
    };
  }

  function update(scope, draft, changes, bump = true) {
    return scope.collection(COLLECTION).doc(draft._id).update({
      data: {
        ...changes,
        ...(bump ? { version: draft.version + 1 } : {}),
        updatedAt: db.serverDate(), expiresAt: new Date(Date.now() + 14 * 86400000)
      }
    });
  }

  async function start(event) {
    const identity = await actor();
    const familyId = text(event.familyId, 80);
    const access = familyId ? await requireMembership(familyId, ['admin'], db, identity.openid) : null;
    const deferred = !familyId && event.deferName === true;
    const familyName = access ? access.family.name : deferred ? '' : text(event.familyName, 40);
    assert(deferred || familyName, 'FAMILY_NAME_REQUIRED', '请填写新家谱名称');
    if (!access && !deferred) await moderateText(identity.openid, [familyName]);
    return mutate('familyImport.start', event, identity.openid, async tx => {
      if (familyId) await requireMembership(familyId, ['admin'], tx, identity.openid);
      const draft = {
        // Older clients cannot name a draft at commit. Hide it from their new-family list until saved.
        ownerId: identity.user._id, familyId, initialFamilyId: deferred ? null : familyId, familyName,
        status: 'draft', version: 1, people: [], links: [], files: [], createdAt: db.serverDate(),
        updatedAt: db.serverDate(), expiresAt: new Date(Date.now() + 14 * 86400000)
      };
      const created = await tx.collection(COLLECTION).add({ data: draft });
      return { draftId: created._id };
    });
  }

  async function list(event) {
    const identity = await actor();
    const familyId = text(event.familyId, 80);
    const access = familyId ? await requireMembership(familyId, ['admin'], db, identity.openid) : null;
    const current = event.scope === 'current';
    const where = { ownerId: identity.user._id, status: 'draft', [current ? 'familyId' : 'initialFamilyId']: familyId };
    const page = await listPage(COLLECTION, where, event);
    const drafts = page.items.map(draft => {
      const item = { id: draft._id, name: draft.familyName, updatedAt: draft.updatedAt };
      if (current) {
        const sources = new Set(draft.files.filter(file => file.status !== 'discarded')
          .map(file => file.layout === 'sheet' ? '电子表格' : '纸谱照片'));
        item.source = [...sources].join('和') || '导入草稿';
        item.peopleCount = draft.people.filter(row => !row.discarded).length;
      }
      return item;
    });
    return { drafts, nextCursor: page.nextCursor, ...(current ? { familyName: access?.family.name || '' } : {}) };
  }

  async function reviewFor(draft) {
    if (!draft.familyId) return reviewDraft(draft);
    const where = { familyId: draft.familyId, status: 'active' };
    const [members, relations] = await Promise.all([
      listAll('persons', where, MAX_PEOPLE), listAll('relations', where, MAX_RELATIONS)
    ]);
    return reviewDraft(draft, members, relations);
  }

  async function get(event) {
    const draft = await draftFor(event, await actor());
    const result = publicDraft(draft);
    if (event.review === true) {
      result.review = await reviewFor(draft);
      if (draft.run?.version === draft.version) {
        const { indices, ...progress } = draft.run;
        const rows = [...draft.people, ...draft.links];
        result.run = { ...progress, ids: indices.map(i => rows[i].id) };
      }
    }
    if (result.pendingFields.length) {
      const people = await listAll('persons', { familyId: draft.familyId, status: 'active' }, MAX_PEOPLE);
      const byId = new Map(people.map(person => [person._id, person]));
      result.pendingFields = result.pendingFields.map(item => {
        const target = byId.get(item.personId);
        return { ...item, missing: !target, current: target && !blank(target, item.field) ? target[item.field] || '已有资料' : '' };
      });
    }
    return result;
  }

  async function preparePhoto(event) {
    const identity = await actor();
    const extension = text(event.extension, 5).toLowerCase();
    const layout = text(event.layout, 10);
    assert(Object.hasOwn(OPTION_LABELS, layout) && ['jpg', 'jpeg', 'png'].includes(extension),
      'IMPORT_BAD_FILE', '请选择 JPEG 或 PNG 照片');
    return db.runTransaction(async tx => {
      const draft = await draftFor(event, identity, tx);
      const id = 'ip_' + digest(draft._id + ':' + event.requestId, 24);
      const existing = draft.files.find(file => file.id === id);
      if (existing) {
        assert(existing.layout === layout && existing.extension === extension && existing.status !== 'discarded',
          'IMPORT_CHANGED', '文件已变化，请重新选择');
        if (existing.fileId) return { sourceId: id, uploaded: true };
        assert(!existing.fingerprint && new Date(existing.uploadUntil) > new Date(), 'IMPORT_CHANGED', '请刷新草稿');
        return { sourceId: id, cloudPath: existing.uploadPath };
      }
      assert(draft.files.filter(file => file.status !== 'discarded').length < MAX_FILES,
        'IMPORT_FILE_LIMIT', '每份草稿最多添加 12 个文件');
      const path = 'staging/' + identity.user._id + '/import-' + crypto.randomUUID() + '.' + extension;
      const cloudPath = cloud.sharedTest ? cloud.sharedTest.path(path) : path;
      const expectedFileId = expectedUploadId(path);
      assert(expectedFileId, 'IMPORT_UPLOAD_FAILED', '暂时无法上传照片');
      const file = {
        id, extension, layout, name: text(event.name, 100) || OPTION_LABELS[layout] + '.' + extension,
        status: 'uploading', uploadPath: cloudPath, expectedFileId, uploadUntil: new Date(Date.now() + 120000)
      };
      await update(tx, draft, { files: draft.files.concat(file) });
      return { sourceId: id, cloudPath };
    });
  }

  async function attach(event) {
    const identity = await actor();
    let photo;
    if (event.sourceId) {
      const draft = await draftFor(event, identity);
      photo = selectFile(draft, event).file;
      assert(photo.uploadPath && event.fileId === expectedUploadId(photo.uploadPath),
        'IMPORT_UPLOAD_FAILED', '上传的照片与草稿不匹配');
      if (photo.fileId) return { sourceId: photo.id };
      assert(new Date(photo.uploadUntil) > new Date(), 'IMPORT_UPLOAD_EXPIRED', '上传已过期');
    }
    const extension = photo ? photo.extension : text(event.extension, 5).toLowerCase();
    const layout = photo ? photo.layout : text(event.layout, 10);
    assert(layout === 'sheet' ? ['xlsx', 'csv'].includes(extension) :
      Object.hasOwn(OPTION_LABELS, layout) && ['jpg', 'jpeg', 'png'].includes(extension), 'IMPORT_BAD_FILE', '请选择支持的文件格式');
    const bytes = photo
      ? validateBytes(Buffer.from((await cloud.downloadFile({ fileID: event.fileId })).fileContent), extension, assert)
      : safeFile(event.base64, extension, assert);
    const fingerprint = digest(bytes, 64);
    const id = photo ? photo.id : 'if_' + digest(text(event.draftId, 80) + ':' + event.requestId, 20);
    const path = ['family-import', identity.user._id, text(event.draftId, 80), id + '-' + fingerprint.slice(0, 16) + '.' + extension].join('/');
    const expectedFileId = expectedUploadId(path);
    const previous = await db.runTransaction(async tx => {
      const draft = await draftFor(event, identity, tx);
      const existing = draft.files.find(file => file.id === id);
      if (photo) {
        assert(existing && existing.status !== 'discarded' && existing.uploadPath === photo.uploadPath,
          'IMPORT_CHANGED', '照片已移除');
        if (!existing.fingerprint) {
          // Pin the bytes before copying. Only the server can write the permanent path.
          const file = { ...existing, fingerprint, expectedFileId, uploadUntil: new Date(Date.now() + 45000) };
          const files = draft.files.map(item => item.id === id ? file : item);
          files.push({ id: 'tmp_' + id, expectedFileId: existing.expectedFileId, status: 'discarded', name: '', extension });
          await update(tx, draft, { files, needsCleanup: true });
          return file;
        }
      }
      assert(!existing || (existing.fingerprint === fingerprint && existing.status !== 'discarded'),
        'IMPORT_CHANGED', '文件已变化，请重新选择');
      if (existing) return existing;
      assert(draft.files.filter(file => file.status !== 'discarded').length < MAX_FILES,
        'IMPORT_FILE_LIMIT', '每份草稿最多添加 12 个文件');
      const file = {
        id, fingerprint, extension, layout, status: 'uploading', expectedFileId, uploadUntil: new Date(Date.now() + 45000),
        name: text(event.name, 100) || OPTION_LABELS[layout] || '家谱表格'
      };
      await update(tx, draft, { files: draft.files.concat(file) });
      return file;
    });
    if (previous.fileId) return { sourceId: id };
    const stored = await cloud.uploadFile({ cloudPath: path, fileContent: bytes });
    assert(stored && stored.fileID, 'IMPORT_UPLOAD_FAILED', '文件保存失败，请重试');
    assert(!expectedFileId || stored.fileID === expectedFileId, 'IMPORT_UPLOAD_FAILED', '文件保存位置无法确认，请联系管理员');
    try {
      return await db.runTransaction(async tx => {
        const draft = await draftFor(event, identity, tx);
        const { index, file } = selectFile(draft, { sourceId: id });
        if (file.fileId) return { sourceId: id };
        const files = draft.files.slice();
        files[index] = { ...file, status: 'uploaded', fileId: stored.fileID, uploadUntil: null };
        await update(tx, draft, { files });
        return { sourceId: id };
      });
    } catch (error) {
      const saved = await draftFor(event, identity).catch(() => null);
      if (!saved || saved.files.some(file => file.id === id && file.status === 'discarded')) {
        if (['IMPORT_CLOSED', 'NO_PERMISSION', 'IMPORT_SOURCE_NOT_FOUND', 'IMPORT_NOT_FOUND'].includes(error.code)) {
          await deleteFilesStrict([stored.fileID]).catch(() => {});
        }
      }
      throw error;
    }
  }

  function selectFile(draft, event) {
    const index = draft.files.findIndex(file => file.id === event.sourceId && file.status !== 'discarded');
    assert(index >= 0, 'IMPORT_SOURCE_NOT_FOUND', '文件不存在');
    return { index, file: draft.files[index] };
  }

  async function parse(event) {
    const identity = await actor();
    const lease = crypto.randomUUID();
    const task = await db.runTransaction(async tx => {
      const draft = await draftFor(event, identity, tx);
      const { index, file } = selectFile(draft, event);
      assert(file.fileId, 'IMPORT_UPLOAD_FAILED', '文件未上传完成，请移除后重新添加');
      if (file.status === 'ready' || (file.status === 'reading' && new Date(file.leaseUntil) > new Date())) return { done: true };
      const files = draft.files.slice();
      files[index] = { ...file, status: 'reading', lease, leaseUntil: new Date(Date.now() + 35000), error: '', errorCode: '' };
      await update(tx, draft, { files });
      return { file };
    });
    if (task.done) return get(event);
    const completed = await (async () => {
      const result = await cloud.downloadFile({ fileID: task.file.fileId });
      const bytes = Buffer.from(result.fileContent);
      if (task.file.layout !== 'sheet') return recognizePhoto(bytes, task.file.id, task.file.layout);
      const sheets = await parseSpreadsheet(bytes, task.file.extension);
      return { sheets, ...mapTable(task.file.id, sheets) };
    })().catch(error => {
      const errorCode = /^IMPORT_[A-Z_]+$/.test(error.code) ? error.code : 'IMPORT_READ_FAILED';
      if (task.file.layout !== 'sheet') console.warn(JSON.stringify({
        action: 'familyImport.parse', requestId: /^[a-z0-9-]{1,80}$/i.test(event.requestId) ? event.requestId : '',
        layout: task.file.layout, errorCode, vendorCode: error.vendorCode, vendorRequest: error.vendorRequest
      }));
      return { errorCode, error: errorCode === 'IMPORT_READ_FAILED' ? '文件读取失败，请重试' : error.message };
    });
    await db.runTransaction(async tx => {
      const draft = await draftFor(event, identity, tx);
      const index = draft.files.findIndex(file => file.id === event.sourceId && file.lease === lease && file.status === 'reading');
      if (index < 0) return;
      const file = draft.files[index];
      const files = draft.files.slice();
      const failed = message => ({ ...file, lease: '', leaseUntil: null, status: 'failed', error: message });
      if (completed.error) {
        files[index] = { ...failed(completed.error), errorCode: completed.errorCode };
        await update(tx, draft, { files });
        return;
      }
      const guidance = completed.people?.length ? '' : completed.sheets?.length
        ? '未找到姓名列，请对应表格列或拍全表头' : '只读到文字片段，请对照原件补录或重拍';
      files[index] = { ...file, sheets: completed.sheets || [], snippets: completed.snippets || [], lease: '', leaseUntil: null,
        status: 'ready', error: guidance, errorCode: guidance ? 'IMPORT_REVIEW_REQUIRED' : '' };
      const people = draft.people.concat(completed.people || []);
      const links = draft.links.concat(completed.links || []);
      try {
        validateSize({ ...draft, files, people, links });
      } catch (error) {
        files[index] = { ...failed(error.message), errorCode: error.code };
        await update(tx, draft, { files });
        return;
      }
      await update(tx, draft, { files, people, links });
    });
    return get(event);
  }

  async function map(event) {
    const identity = await actor();
    return mutate('familyImport.map', event, identity.openid, async tx => {
      const draft = await draftFor(event, identity, tx);
      version(draft, event);
      const { index, file } = selectFile(draft, event);
      assert(file.status === 'ready' && file.sheets?.length, 'IMPORT_SOURCE_NOT_FOUND', '没有可对应的表格列');
      const filePeople = draft.people.filter(person => person.source?.sourceId === file.id);
      assert(!filePeople.some(person => person.personId || person.confirmed) &&
        !draft.links.some(link => link.source?.sourceId === file.id && (link.submitted || link.confirmed)),
      'IMPORT_ALREADY_REVIEWED', '该表格已有确认内容，不能重新对应列');
      const mappings = file.sheets.map((sheet, i) => Object.fromEntries(Object.entries(event.mappings?.[i] || {}).filter(
        ([field, index]) => ['key', ...fields, 'father', 'mother', 'spouse'].includes(field) &&
          Number.isInteger(index) && index >= -1 && index < sheet.header.length
      )));
      const result = mapTable(file.id, file.sheets, mappings);
      const files = draft.files.slice();
      files[index] = { ...file, mappings, error: result.people.length ? '' : '请对应姓名列',
        errorCode: result.people.length ? '' : 'IMPORT_REVIEW_REQUIRED' };
      const people = draft.people.filter(person => person.source?.sourceId !== file.id).concat(result.people);
      const links = draft.links.filter(link => link.source?.sourceId !== file.id).concat(result.links);
      validateSize({ ...draft, files, people, links });
      await update(tx, draft, { files, people, links });
      return { version: draft.version + 1 };
    });
  }

  async function save(event) {
    const identity = await actor();
    const reviewing = event.reviewed === true || Array.isArray(event.confirmIds);
    const before = reviewing ? await draftFor(event, identity) : null;
    const review = before && await reviewFor(before);
    return mutate('familyImport.save', event, identity.openid, async tx => {
      const draft = await draftFor(event, identity, tx);
      version(draft, event);
      if (review) assert(before.version === draft.version, 'IMPORT_CHANGED', '请重新核对草稿');
      if (Array.isArray(event.confirmIds)) {
        const ids = new Set(event.confirmIds);
        assert(ids.size > 0 && ids.size <= 80, 'IMPORT_SAVE_LIMIT', '请分次确认');
        const confirmed = row => {
          if (!ids.has(row.id)) return row;
          assert(!row.discarded && !row.personId && !row.submitted && !review.blocked[row.id],
            'IMPORT_UNCONFIRMED', '请先核对异常记录', { rowId: row.id });
          ids.delete(row.id);
          if (row.fields) checkedFields(row, assert);
          return { ...row, confirmed: true };
        };
        const changes = { people: draft.people.map(confirmed), links: draft.links.map(confirmed) };
        assert(!ids.size, 'IMPORT_CHANGED', '请重新核对草稿');
        validateSize({ ...draft, ...changes });
        await update(tx, draft, changes);
        return { version: draft.version + 1 };
      }
      if (event.moveSourceId) {
        const { index } = selectFile(draft, { sourceId: event.moveSourceId });
        const earlier = draft.files.findLastIndex((file, i) => i < index && file.status !== 'discarded');
        if (earlier >= 0) {
          const files = draft.files.slice();
          [files[earlier], files[index]] = [files[index], files[earlier]];
          await update(tx, draft, { files });
        }
        return { saved: true };
      }
      const people = draft.people.slice();
      const links = draft.links.slice();
      assert(Array.isArray(event.people) && Array.isArray(event.links) && event.people.length + event.links.length <= 80,
        'IMPORT_SAVE_LIMIT', '请分次保存校对结果');
      for (const row of event.people) {
        const index = people.findIndex(person => person.id === row.id);
        const previous = people[index];
        if (previous?.personId) continue;
        const fields = cleanFields(row.fields);
        const source = previous?.source || null;
        const id = previous?.id || ('manual:' + digest(draft._id + ':' + text(row.id, 70), 24));
        const updated = { id, fields, source, matchId: text(row.matchId, 80), aliasId: text(row.aliasId, 90), confirmed: row.confirmed === true };
        if (updated.confirmed && !row.discarded) {
          if (!updated.matchId && !updated.aliasId) {
            assert(fields.name, 'PERSON_NAME_REQUIRED', '请填写姓名', { rowId: id });
            assert(['male', 'female'].includes(fields.gender), 'IMPORT_PERSON_GENDER', '请补齐性别', { rowId: id });
          }
          checkedFields(updated, assert);
          if (event.reviewed === true && event.people.length === 1 && review.decisions[id] &&
              review.decisions[id] === event.decision && fields.name === previous.fields.name) {
            updated.reviewKey = review.decisions[id];
          }
        }
        if (row.discarded && !previous) continue;
        if (row.discarded) people[index] = { ...updated, discarded: true, confirmed: false };
        else if (index < 0) people.push(updated);
        else people[index] = updated;
      }
      for (const row of event.links) {
        const index = links.findIndex(link => link.id === row.id);
        const previous = links[index];
        if (previous?.submitted) continue;
        if (row.discarded && !previous) continue;
        if (row.discarded) {
          links[index] = { ...previous, discarded: true, confirmed: false };
          continue;
        }
        assert(['parent_child', 'spouse'].includes(row.type), 'INVALID_RELATION', '请选择父母子女或配偶关系');
        const id = previous?.id || ('manual:r:' + digest(draft._id + ':' + text(row.id, 70), 24));
        const updated = {
          id, source: previous?.source || null, label: previous?.label || '',
          from: text(row.from, 90), to: text(row.to, 90), type: row.type, confirmed: row.confirmed === true
        };
        if (index < 0) links.push(updated);
        else links[index] = updated;
      }
      validateSize({ ...draft, people, links });
      await update(tx, draft, { people, links });
      return { version: draft.version + 1 };
    });
  }

  function selectBatch(draft, event) {
    const personIds = new Set(Array.isArray(event.personIds) ? event.personIds : []);
    const linkIds = new Set(Array.isArray(event.linkIds) ? event.linkIds : []);
    assert(personIds.size + linkIds.size > 0 && personIds.size + linkIds.size <= BATCH_WRITES,
      'IMPORT_BATCH_LIMIT', '每次可提交 1 至 24 项已校对的人物和关系');
    const selected = draft.people.filter(person => personIds.has(person.id) && !person.discarded && person.confirmed);
    const links = draft.links.filter(link => linkIds.has(link.id) && !link.discarded && link.confirmed);
    assert(selected.length === personIds.size && links.length === linkIds.size, 'IMPORT_UNCONFIRMED', '请先校对选中的人物和关系');
    return { people: selected.filter(person => !person.personId), links: links.filter(link => !link.submitted) };
  }

  async function resolveField(event, identity, before) {
    const choice = event.resolve;
    const pending = before.pendingFields?.find(item => item.id === choice.id);
    const row = before.people.find(item => item.id === choice.rowId);
    const value = pending && !choice.keep && row && pending.rowIds.includes(row.id)
      ? checkedFields(row, assert)[pending.field] : '';
    if (value) await moderateText(identity.openid, [value]);
    return mutate('familyImport.commit', event, identity.openid, async tx => {
      const draft = await draftFor(event, identity, tx);
      version(draft, event);
      assert(before.version === draft.version && pending && fields.includes(pending.field),
        'IMPORT_CHANGED', '请刷新后重新核对');
      const { field, personId } = pending;
      const person = await mustGet(tx, 'persons', personId, 'IMPORT_PERSON_NOT_FOUND', '成员已不可用');
      assert(person.familyId === draft.familyId && person.status === 'active', 'IMPORT_PERSON_NOT_FOUND', '成员已不可用');
      const current = blank(person, field) ? '' : person[field] || '已有资料';
      assert(choice.current === current, 'GRAPH_CHANGED', '资料已更新，请重新核对');
      if (choice.keep === true) {
        assert(current, 'IMPORT_INVALID_PERSON', '请先选择待补资料');
      } else {
        assert(!current && value && row.personId === personId, 'IMPORT_INVALID_PERSON', '只能补录仍为空的资料');
        const { patch } = fillBlanks(person, { [field]: value }, normalizePersonChanges, assert);
        assertPersonDates({ ...person, ...patch });
        await tx.collection('persons').doc(personId).update({ data: personUpdateData(patch) });
        await updateFamilyContent(tx, draft.familyId, { data: { updatedAt: db.serverDate() } });
        await audit(tx, { familyId: draft.familyId, openid: identity.openid, actorName: identity.user.nickName,
          action: 'family.import', objectType: 'family', objectId: draft.familyId,
          summary: '补录待核资料', requestId: event.requestId });
      }
      await update(tx, draft, { pendingFields: draft.pendingFields.filter(item => item.id !== pending.id) });
      return { familyId: draft.familyId, personsAdded: 0, relationsAdded: 0, conflicts: [] };
    });
  }

  async function commit(event) {
    const identity = await actor();
    const before = await draftFor(event, identity);
    if (event.resolve) return resolveField(event, identity, before);
    let familyName = before.familyName;
    if (!before.familyId && !familyName) {
      familyName = typeof event.familyName === 'string' ? text(event.familyName, 41) : '';
      assert(familyName && familyName.length <= 40, 'FAMILY_NAME_REQUIRED', '请填写 1 至 40 字的家谱名称');
      await moderateText(identity.openid, [familyName]);
    }
    const batch = selectBatch(before, event);
    const strings = batch.people.flatMap(row => Object.entries(row.fields).filter(([field]) => field !== 'gender').map(([, value]) => value));
    await moderateText(identity.openid, strings);
    const snapshot = before.familyId ? await requireMembership(before.familyId, ['admin'], db, identity.openid) : null;
    const existing = snapshot ? await listAll('persons', { familyId: before.familyId, status: 'active' }, MAX_PEOPLE) : [];
    const currentLinks = snapshot ? await listAll('relations', { familyId: before.familyId, status: 'active' }, MAX_RELATIONS) : [];
    const existingById = new Map(existing.map(p => [p._id, p]));
    return mutate('familyImport.commit', event, identity.openid, async tx => {
      const draft = await draftFor(event, identity, tx);
      version(draft, event);
      const selected = selectBatch(draft, event);
      assert(selected.people.length || selected.links.length, 'IMPORT_NO_NEW_CHANGES', '所选内容已导入');
      let familyId = draft.familyId;
      let existingFamily;
      const openid = identity.openid;
      if (familyId) {
        const access = await requireMembership(familyId, ['admin'], tx, openid);
        existingFamily = access.family;
        assert(snapshot && snapshot.family._id === familyId &&
          Number(existingFamily.relationRevision || 0) === Number(snapshot.family.relationRevision || 0) &&
          Number(existingFamily.contentRevision || 0) === Number(snapshot.family.contentRevision || 0),
        'GRAPH_CHANGED', '家谱刚发生变化，请刷新后再提交');
      }
      const remembered = new Map(draft.people.filter(row => row.personId).map(row => [row.id, row.personId]));
      const { planned, writes, pendingFields, conflicts } = groupPeople(draft, selected.people, existingById, personId, assert);
      const relationPeople = [...planned, ...[...remembered].filter(([, id]) => existingById.has(id)).map(([id, personId]) => ({ id, personId }))];
      const edges = planRelations(relationPeople, selected.links, currentLinks, new Set(existingById.keys()), assert);
      const newPeople = writes.filter(row => row.isNew);
      const run = event.run && runProgress(draft, event, selected, reviewDraft(draft, existing, currentLinks),
        newPeople.length, edges.length, assert);
      assert(existing.length + newPeople.length <= MAX_PEOPLE && currentLinks.length + edges.length <= MAX_RELATIONS,
        'IMPORT_GRAPH_LIMIT', '导入结果将超过家谱容量，请减少本次选中的记录');
      if (!familyId) {
        assert(newPeople.length, 'IMPORT_NEW_FAMILY_EMPTY', '请确认至少一位新成员');
        assert(before.version === draft.version && familyName, 'IMPORT_CHANGED', '请刷新草稿后再试');
        familyId = await createFamilyTx(tx, identity.user, openid, familyName);
      }
      const byId = Object.fromEntries(existingById);
      for (const row of writes) {
        if (row.isNew) byId[row.personId] = await createPersonTx(tx, familyId, row.input, openid, row.personId);
        else {
          const current = byId[row.personId];
          const { patch } = fillBlanks(current, row.input, normalizePersonChanges, assert);
          if (Object.keys(patch).length) {
            const merged = { ...current, ...patch };
            assertPersonDates(merged);
            await tx.collection('persons').doc(row.personId).update({ data: personUpdateData(patch) });
            byId[row.personId] = merged;
          }
        }
      }
      for (const edge of edges) await createRelationTx(tx, familyId, edge.type, edge.fromPersonId, edge.toPersonId, openid,
        { personsById: byId });
      const dbCommand = db.command;
      await updateFamilyContent(tx, familyId, { data: {
        personCount: dbCommand.inc(newPeople.length), relationCount: dbCommand.inc(edges.length),
        relationRevision: dbCommand.inc(1), updatedAt: db.serverDate()
      } });
      await audit(tx, { familyId, openid, actorName: identity.user.nickName, action: 'family.import', objectType: 'family',
        objectId: familyId, summary: '导入家谱人物和亲属关系', requestId: event.requestId });
      const selectedLinks = new Set(selected.links.map(row => row.id));
      const updated = new Map(planned.map(row => [row.id, row.personId]));
      const changes = {
        familyId, pendingFields, ...(run ? { run } : {}),
        ...(!draft.familyId && !draft.familyName ? { familyName, initialFamilyId: familyId } : {}),
        lastCommit: { requestId: event.requestId, personsAdded: newPeople.length, relationsAdded: edges.length },
        people: draft.people.map(row => updated.has(row.id) ? { ...row, personId: updated.get(row.id) } : row),
        links: draft.links.map(row => selectedLinks.has(row.id) ? { ...row, submitted: true } : row)
      };
      validateSize({ ...draft, ...changes });
      await update(tx, draft, changes);
      return { familyId, personsAdded: newPeople.length, relationsAdded: edges.length, conflicts };
    });
  }

  async function fileUrl(event) {
    const identity = await actor();
    let draft;
    if (event.archived === true) {
      draft = await mustGet(db, COLLECTION, text(event.draftId, 80), 'IMPORT_NOT_FOUND', '原件不存在');
      assert(draft.status === 'archived' && draft.familyId, 'IMPORT_NOT_FOUND', '原件不存在');
      await requireMembership(draft.familyId, ['admin'], db, identity.openid);
    } else draft = await draftFor(event, identity);
    const { file } = selectFile(draft, event);
    assert(file.fileId, 'IMPORT_SOURCE_NOT_FOUND', '原件不存在');
    if (file.extension === 'csv' && event.csvText === true) {
      const original = await cloud.downloadFile({ fileID: file.fileId });
      try {
        return { csvText: decodeCsv(Buffer.from(original.fileContent)) };
      } catch {
        assert(false, 'IMPORT_BAD_FILE', '无法读取原件编码');
      }
    }
    const result = await cloud.getTempFileURL({ fileList: [{ fileID: file.fileId, maxAge: 60 }] });
    const url = result.fileList?.[0]?.tempFileURL;
    assert(url, 'IMPORT_SOURCE_NOT_FOUND', '暂时无法查看原件，请重试');
    return { url, name: file.name };
  }

  async function finish(event) {
    const identity = await actor();
    return mutate('familyImport.finish', event, identity.openid, async tx => {
      const draft = await draftFor(event, identity, tx);
      version(draft, event);
      const keep = event.keep === true;
      assert(!keep || draft.familyId, 'IMPORT_NEW_FAMILY_EMPTY', '请先提交人物创建家谱');
      assert(!draft.pendingFields?.length || event.discardPendingFields === true,
        'IMPORT_PENDING_FIELDS', '还有待核资料，请先处理或明确放弃');
      const unfinished = draft.people.some(row => !row.discarded && !row.personId) || draft.links.some(row => !row.discarded && !row.submitted);
      assert(event.discardUnfinished === true || !unfinished, 'IMPORT_UNFINISHED', '仍有待确认的记录，请继续校对或确认结束');
      assert(!draft.files.some(file => (file.status === 'reading' && new Date(file.leaseUntil) > new Date()) ||
        (file.status === 'uploading' && new Date(file.uploadUntil) > new Date())),
        'IMPORT_READING', '还有文件正在识别，请稍后再试');
      const files = draft.files.map(file => ({
        id: file.id, fileId: file.fileId || '', expectedFileId: file.expectedFileId || '', name: file.name, extension: file.extension,
        status: file.status === 'discarded' || !keep || !file.fileId ? 'discarded' : 'archived'
      }));
      await tx.collection(COLLECTION).doc(draft._id).update({ data: {
        status: keep ? 'archived' : 'cleanup', updatedAt: db.serverDate(), expiresAt: new Date(),
        needsCleanup: files.some(file => file.status === 'discarded'),
        files, people: [], links: [], pendingFields: [], run: null
      } });
      return { familyId: draft.familyId, kept: keep };
    });
  }

  async function archiveList(event) {
    const identity = await actor();
    const familyId = text(event.familyId, 80);
    await requireMembership(familyId, ['admin'], db, identity.openid);
    const page = await listPage(COLLECTION, { familyId, status: 'archived' }, event);
    return { archives: page.items.map(draft => ({
      id: draft._id, files: draft.files.filter(file => file.status === 'archived').map(file => ({ id: file.id, name: file.name }))
    })), nextCursor: page.nextCursor };
  }

  async function removeFile(event) {
    const identity = await actor();
    return mutate('familyImport.removeFile', event, identity.openid, async tx => {
      let draft;
      if (event.archived === true) {
        draft = await mustGet(tx, COLLECTION, text(event.draftId, 80), 'IMPORT_NOT_FOUND', '原件不存在');
        assert(draft.status === 'archived' && draft.familyId, 'IMPORT_NOT_FOUND', '原件不存在');
        await requireMembership(draft.familyId, ['admin'], tx, identity.openid);
      } else draft = await draftFor(event, identity, tx);
      const { file, index } = selectFile(draft, event);
      if (event.cancelUpload === true) {
        assert(file.status === 'uploading' && file.uploadPath && !file.fingerprint, 'IMPORT_CHANGED', '请刷新草稿');
      } else {
        assert(file.status !== 'uploading' || new Date(file.uploadUntil) <= new Date(), 'IMPORT_READING', '文件仍在上传，请稍后再试');
      }
      assert(file.status !== 'reading' || new Date(file.leaseUntil) <= new Date(), 'IMPORT_READING', '文件正在识别，请稍后再试');
      const protectedRows = new Set((draft.pendingFields || []).flatMap(item => item.rowIds));
      assert(!draft.people.some(row => protectedRows.has(row.id) && row.source?.sourceId === file.id),
        'IMPORT_PENDING_FIELDS', '原件仍有关联的待核资料，请先处理');
      const files = draft.files.slice();
      files[index] = { ...file, status: 'discarded', sheets: [], snippets: [] };
      const people = draft.people.filter(row => row.personId || row.source?.sourceId !== file.id);
      const personIds = new Set(people.map(row => row.id));
      const links = draft.links.filter(row => row.submitted || (row.source?.sourceId !== file.id &&
        (!draft.people.some(person => person.id === row.from) || personIds.has(row.from)) &&
        (!draft.people.some(person => person.id === row.to) || personIds.has(row.to))));
      await update(tx, draft, { files, people, links, needsCleanup: true });
      return { removed: true };
    });
  }

  async function candidates(event) {
    const identity = await actor();
    const draft = await draftFor(event, identity);
    if (!draft.familyId) return { people: [] };
    const people = await listAll('persons', { familyId: draft.familyId, status: 'active' }, MAX_PEOPLE);
    const query = text(event.query, 30);
    return { people: people.filter(person => !query || person.name.includes(query)).slice(0, 40).map(person => ({
      id: person._id, name: person.name, gender: person.gender, birthDate: person.birthDate || '',
      genealogyName: person.genealogyName || '', generationCharacter: person.generationCharacter || '', bio: person.bio || ''
    })) };
  }

  return { start, list, get, preparePhoto, attach, parse, map, save, commit, fileUrl, finish, archiveList, removeFile, candidates,
    template: async () => { await actor(); return { base64: await template() }; } };
}

module.exports = { createService };
