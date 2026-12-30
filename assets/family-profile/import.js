const api = require('../../utils/api');
const launchAd = require('../../utils/launch-ad');
const request = (action, data) => api.call('familyImport.' + action, ['get', 'parse'].includes(action) ? { ...data, review: true } : data);

const FORM_FIELDS = [
  { key: 'name', label: '姓名', max: 30 },
  { key: 'birthDate', label: '出生日期', max: 10, placeholder: 'YYYY、YYYY-MM 或 YYYY-MM-DD' },
  { key: 'genealogyName', label: '谱名', max: 40 },
  { key: 'generationCharacter', label: '字辈', max: 20 },
  { key: 'bio', label: '简介', max: 500 }
];
const MAPPINGS = [
  ['key', '人物编号'], ['name', '姓名'], ['gender', '性别'], ['birthDate', '出生日期'],
  ['father', '父亲'], ['mother', '母亲'], ['spouse', '配偶'], ['genealogyName', '谱名'],
  ['generationCharacter', '字辈'], ['bio', '简介']
];
const LABELS = {
  name: '姓名', gender: '性别', birthDate: '出生日期', genealogyName: '谱名',
  generationCharacter: '字辈', bio: '简介'
};
const FILE_STATES = { uploading: '上传未完成', uploaded: '待识别', ready: '已读取', reading: '识别中', failed: '识别失败' };
const PAGE_SIZE = 25;
const PHOTO_LAYOUTS = [
  { layout: 'table', title: '横排成员表' },
  { layout: 'vertical', title: '竖排世系页' }
];

const ERRORS = {
  GRAPH_CHANGED: '家谱已更新，请刷新草稿后重新核对',
  INVALID_PERSON_DATE: '请检查出生日期，填写年份、年月或完整日期',
  NO_PERMISSION: '当前账号没有操作权限，请检查家谱管理权',
  NO_FAMILY_ACCESS: '已无法访问这份家谱，请检查管理权',
  IMPORT_PERSON_GENDER: '请补齐性别，暂时不确定可保存待校对',
  PERSON_NAME_REQUIRED: '请填写姓名或关联已有成员',
  IMPORT_RELATION_UNRESOLVED: '请选好关系两端的人物，并将未入谱的人物一起保存',
  IMPORT_ALIAS_UNCONFIRMED: '请检查同一人关联，并一起保存对应人物',
  IMPORT_IDENTITY_CONFLICT: '同一人的姓名或性别不一致，请先校对',
  IMPORT_DISCONNECTED: '部分人物无法接入家谱，请补齐亲属关系或暂缓提交',
  IMPORT_PENDING_FIELDS: '还有待核资料，请先核对后再移除原件或结束导入',
  IMPORT_FINISH_UNKNOWN: '尚未确认结束结果，请重试核实原件去向',
  IMPORT_CLOSED: '草稿已关闭，原件状态请在家谱管理中查看',
  IMPORT_CHANGED: '草稿已更新，请刷新后重试',
  IMPORT_PERSON_NOT_FOUND: '关联成员已不可用，请重新选择',
  IMPORT_SOURCE_NOT_FOUND: '原件不可用，请刷新后重试',
  IMPORT_DOWNLOAD: '原件下载失败，请重新打开',
  IMPORT_PHOTO_PRIVACY: '微信隐私指引缺少「选中的照片或视频信息」声明',
  IMPORT_PHOTO_READ: '照片读取失败，请重新拍照或从相册选择',
  IMPORT_PHOTO_COMPRESS: '照片处理失败，请换用 JPG 或 PNG 照片',
  IMPORT_PHOTO_PREPARE: '未能准备上传，请刷新草稿后重试',
  IMPORT_PHOTO_TRANSFER: '照片上传失败，请检查网络后重新选择照片',
  IMPORT_UPLOAD_FAILED: '照片未能保存，请刷新草稿查看上传结果',
  IMPORT_UPLOAD_EXPIRED: '上传已过期，请移除未完成的照片后重新添加',
  IMPORT_PHOTO_REFRESH: '照片已上传，请刷新草稿查看识别结果',
  IMPORT_FILE_LIMIT: '每份草稿最多 12 个文件，单个文件不能超过 650 KB',
  IMPORT_DRAFT_LIMIT: '草稿内容过多，请拆分后导入',
  IMPORT_GRAPH_LIMIT: '超过家谱容量，请减少本次提交的记录',
  IMPORT_BAD_FILE: '文件格式或编码不支持，请另存后重新选择',
  IMPORT_READING: '文件仍在处理中，请稍后重试',
  IMPORT_ALREADY_REVIEWED: '已有确认内容，不能重新对应列',
  IMPORT_UNCONFIRMED: '请先校对选中的人物和关系',
  IMPORT_BATCH_LIMIT: '请勾选 1 至 24 项已校对的人物和关系',
  IMPORT_SELF_MERGE: '两人已有亲属关系，不能合并为同一人。请先核对关系',
  INVALID_RELATION: '成员不能与自己建立关系',
  RELATION_CYCLE: '亲子关系出现循环，请检查父母和子女方向',
  FAMILY_NAME_REQUIRED: '请填写新家谱名称'
};

const BATCH_SIZE = 24;
const REVIEW_TABS = [
  { key: 'pending', label: '待确认' },
  { key: 'confirmed', label: '已确认' },
  { key: 'saved', label: '已入谱' }
];

function reviewState(row) {
  if (row.discarded) return '';
  if (row.personId || row.submitted) return 'saved';
  return row.confirmed && !row.needsReview ? 'confirmed' : 'pending';
}

// Start with known members, then add a relationship and any new endpoint together.
// The server still checks membership, connectivity, conflicts and graph limits.
function suggestBatch(draft, scope, limit = BATCH_SIZE, start) {
  const selected = {};
  const ready = new Set(draft.people.filter(row => reviewState(row) === 'saved').map(row => row.id));
  const allowed = row => reviewState(row) === 'confirmed' && (!scope || scope[row.id]);
  const people = draft.people.filter(allowed);
  const links = draft.links.filter(allowed);
  const independent = new Set(people.filter(row => !row.aliasId).map(row => row.id));
  let remaining = Math.min(limit, people.length + links.length);
  function addPerson(id) {
    selected[id] = true;
    remaining--;
    ready.add(id);
  }
  for (const row of people) {
    if (remaining && row.matchId && !row.aliasId) addPerson(row.id);
  }
  if (!draft.familyId && !ready.size && independent.size) {
    const pair = links.find(row => independent.has(row.from) && independent.has(row.to));
    addPerson(independent.has(start) ? start : pair?.from || independent.values().next().value);
  }
  let before;
  do {
    before = remaining;
    for (const row of people) {
      if (remaining && row.aliasId && ready.has(row.aliasId) && !ready.has(row.id)) addPerson(row.id);
    }
    for (const link of links) {
      if (!remaining || selected[link.id]) continue;
      const other = ready.has(link.from) ? link.to : ready.has(link.to) ? link.from : '';
      if (!other) continue;
      if (!ready.has(other)) {
        if (remaining < 2 || !independent.has(other)) continue;
        addPerson(other);
      }
      selected[link.id] = true;
      remaining--;
    }
  } while (remaining && before !== remaining);
  return selected;
}

function scopeFor(draft, start) {
  if (!draft.review) return suggestBatch(draft);
  const saved = draft.run?.ids;
  const scope = saved?.length && !start ? Object.fromEntries(saved.map(id => [id, true])) : null;
  return suggestBatch(draft, scope, Infinity, start);
}

function confirmable(draft, skipped, matches) {
  const can = row => reviewState(row) === 'pending' && !row.needsReview && !skipped.has(row.id) && matches(row);
  const ready = new Set(draft.people.filter(row => ['saved', 'confirmed'].includes(reviewState(row))).map(row => row.id));
  const people = draft.people.filter(can);
  for (const row of people) if (!row.aliasId) ready.add(row.id);
  for (const row of people) if (ready.has(row.aliasId)) ready.add(row.id);
  return [...people.filter(row => ready.has(row.id)), ...draft.links.filter(row => can(row) && ready.has(row.from) && ready.has(row.to))];
}

function joinsRelatives(draft, changed) {
  const people = new Map(draft.people.filter(row => !row.discarded).map(row => [row.id, row]));
  people.set(changed.id, changed);
  const identity = row => {
    const target = row?.aliasId ? people.get(row.aliasId) : row;
    return target?.personId || target?.matchId || target?.id;
  };
  const id = identity(changed);
  return id && draft.links.some(link => !link.discarded && !link.submitted &&
    identity(people.get(link.from)) === id && identity(people.get(link.to)) === id);
}

function progressOf(run) {
  return run && {
    done: run.total - run.ids.length, total: run.total,
    percent: Math.floor(100 * (run.total - run.ids.length) / run.total),
    summary: '本次新增 ' + run.persons + ' 位成员、' + run.relations + ' 条关系'
  };
}

function locationText(row, files) {
  const source = row?.source;
  const file = files.find(item => item.id === source?.sourceId);
  return [file?.name, source?.sheet, source?.row && '第' + source.row + '行', row?.fields?.name].filter(Boolean).join(' · ');
}

function displayValue(value) {
  return value === 'male' ? '男' : value === 'female' ? '女' : value;
}

function downloadOriginal(url) {
  return new Promise((resolve, reject) => {
    const fail = () => reject({ code: 'IMPORT_DOWNLOAD' });
    wx.downloadFile({
      url, fail, success(file) {
        if (file.statusCode === 200 && file.tempFilePath) resolve(file.tempFilePath);
        else fail();
      }
    });
  });
}

function personLabel(person, files) {
  const source = person.source;
  const file = files.findIndex(item => item.id === source?.sourceId) + 1;
  return [person.fields.name || '待补姓名', person.fields.birthDate,
    file && '文件' + file + ' · ' + source.row].filter(Boolean).join(' · ');
}

function draftLabels(items) {
  return items.map(item => {
    const date = new Date(item.updatedAt);
    const time = isNaN(date.getTime()) ? '' : [date.getMonth() + 1, date.getDate()].join('/') + ' ' +
      [date.getHours(), date.getMinutes()].map(n => String(n).padStart(2, '0')).join(':');
    return { id: item.id, name: [item.name, item.source, Number.isInteger(item.peopleCount) && item.peopleCount + ' 人', time].filter(Boolean).join(' · ') };
  });
}

function remaining(draft) {
  const count = rows => rows.filter(row => ['pending', 'confirmed'].includes(reviewState(row))).length;
  const people = count(draft.people);
  const links = count(draft.links);
  const fields = draft.pendingFields?.length || 0;
  const files = draft.files.filter(file => file.state !== 'ready' || file.error).length;
  return [
    people && people + ' 条人物记录', links && links + ' 条关系',
    fields && fields + ' 项待核资料', files && files + ' 份待处理文件'
  ].filter(Boolean).join('、');
}

function scroll(selector) {
  wx.pageScrollTo?.(selector ? { selector, duration: 150 } : { scrollTop: 0, duration: 0 });
}

function uniqueKey() {
  return Date.now().toString(36) + Math.random().toString(36).slice(2, 10);
}

function fileExtension(name) {
  const matched = /\.([a-z0-9]+)$/i.exec(name || '');
  return matched ? matched[1].toLowerCase() : '';
}

function fileBase64(filePath) {
  return new Promise((resolve, reject) => wx.getFileSystemManager().readFile({
    filePath, encoding: 'base64', success: result => resolve(result.data), fail: reject
  }));
}

function fileBytes(base64) {
  const padding = base64.endsWith('==') ? 2 : base64.endsWith('=') ? 1 : 0;
  return base64.length / 4 * 3 - padding;
}

async function photoInfo(path) {
  const fs = wx.getFileSystemManager();
  const size = await new Promise((resolve, reject) => fs.getFileInfo({
    filePath: path, success: result => resolve(result.size), fail: reject
  }));
  if (!size) throw { code: 'IMPORT_PHOTO_READ' };
  if (size > 650 * 1024) return { size };
  // Temporary names may omit the extension or retain it after conversion.
  const header = await new Promise((resolve, reject) => fs.readFile({
    filePath: path, position: 0, length: 8, encoding: 'base64', success: result => resolve(result.data), fail: reject
  }));
  const extension = header.startsWith('/9j/') ? 'jpg' : header.startsWith('iVBORw0KGgo') ? 'png' : '';
  return { size, extension };
}

async function preparePhoto(path) {
  let info;
  try { info = await photoInfo(path); }
  catch { throw { code: 'IMPORT_PHOTO_READ' }; }
  if (info.extension) return { path, extension: info.extension };
  try {
    for (const quality of [72, 50, 30]) {
      const { tempFilePath } = await wx.compressImage({ src: path, quality });
      info = await photoInfo(tempFilePath);
      if (info.extension) return { path: tempFilePath, extension: info.extension };
    }
  } catch { throw { code: 'IMPORT_PHOTO_COMPRESS' }; }
  throw { code: info.size > 650 * 1024 ? 'IMPORT_FILE_LIMIT' : 'IMPORT_BAD_FILE' };
}

Page(launchAd.wrap({
  data: {
    entryFamilyId: '', familyName: '', ready: false, naming: null, outcome: null, draft: null, drafts: [], archives: [],
    editing: null, csvText: '', pending: [], selected: {}, error: '', busy: '', formFields: FORM_FIELDS,
    groups: [], tabs: [], reviewTab: '', sourceFiles: [], personOptions: [], existingOptions: [],
    search: '', peopleLimit: PAGE_SIZE, linksLimit: PAGE_SIZE, selectedCount: 0
  },

  onLoad(options) {
    this.setData({ entryFamilyId: options.familyId || '' });
    this._active = true;
    return this.initialLoad();
  },

  onHide() {
    this._pause = true;
  },

  onUnload() {
    this._pause = true;
    this._active = false;
  },

  action(label, work) {
    if (this.data.busy) return;
    this.setData({ busy: label, error: '' });
    return Promise.resolve().then(work).catch(error => {
      if (!this._active || /cancel/i.test(error.errMsg || '')) return;
      const draft = this.data.draft;
      const row = (error.details?.rowId && draft
        ? [...draft.people, ...draft.links].find(item => item.id === error.details.rowId)
        : null) || this.data.editing?.row;
      const reason = ERRORS[error.code] || api.userMessage(error, '操作失败，请重试');
      this.setData({ error: [locationText(row, this.data.sourceFiles), reason].filter(Boolean).join('：') });
      if (wx.pageScrollTo) wx.pageScrollTo({ scrollTop: 0, duration: 150 });
    }).finally(() => {
      if (this._active) this.setData({ busy: '' });
    });
  },

  async initialLoad() {
    return this.action('正在加载', async () => {
      const familyId = this.data.entryFamilyId;
      const results = await Promise.all([
        request('list', { familyId, scope: 'current' }),
        familyId ? request('archiveList', { familyId }) : Promise.resolve({ archives: [] })
      ]);
      if (this._active) this.setData({ ready: true, target: results[0].familyName || '当前家谱', drafts: draftLabels(results[0].drafts), draftCursor: results[0].nextCursor, archives: results[1].archives, archiveCursor: results[1].nextCursor });
    });
  },

  loadMore(e) {
    const archives = e.currentTarget.dataset.kind === 'archives';
    const list = archives ? 'archives' : 'drafts';
    const cursor = archives ? 'archiveCursor' : 'draftCursor';
    this.action('正在加载', async () => {
      const result = await request(archives ? 'archiveList' : 'list', {
        familyId: this.data.entryFamilyId, scope: 'current', cursor: this.data[cursor]
      });
      if (this._active) this.setData({ [list]: this.data[list].concat(archives ? result.archives : draftLabels(result.drafts)), [cursor]: result.nextCursor });
    });
  },

  changeFamilyName(e) {
    this.setData({ familyName: e.detail.value });
  },

  async ensureDraft() {
    if (!this.data.draft) {
      this.setData({ busy: '正在创建草稿' });
      const result = await request('start', {
        familyId: this.data.entryFamilyId, deferName: true, idempotencyKey: this._startKey ||= uniqueKey()
      });
      if (!this._active) return;
      await this.open(result.draftId);
      this._startKey = '';
    }
    return this.data.draft?.id;
  },

  openDraft(e) {
    return this.action('正在打开草稿', () => this.open(e.currentTarget.dataset.id));
  },

  async open(id) {
    this._manualSelection = false;
    this._skipped = new Set();
    this._start = '';
    this.setData({ selected: {}, editing: null, reviewTab: '', search: '', peopleLimit: PAGE_SIZE, linksLimit: PAGE_SIZE });
    this.applyDraft(await request('get', { draftId: id }));
    if (this._active) scroll();
  },

  applyDraft(draft, focusPending = false) {
    if (!this._active) return;
    this._skipped ||= new Set();
    for (const row of [...draft.people, ...draft.links]) row.needsReview = draft.review?.blocked[row.id] || '';
    const selected = this._manualSelection ? {} : scopeFor(draft, this._start);
    const counts = { pending: 0, confirmed: 0, saved: 0 };
    for (const row of [...draft.people, ...draft.links]) {
      const state = reviewState(row);
      if (state) counts[state]++;
      if (this._manualSelection && state === 'confirmed' && this.data.selected[row.id]) selected[row.id] = true;
    }
    const tabs = REVIEW_TABS.map(tab => ({ ...tab, count: counts[tab.key] }));
    const current = focusPending ? 'pending' : draft.run?.ids.length ? 'confirmed' : this.data.reviewTab;
    const reviewTab = counts[current] ? current : tabs.find(tab => tab.count)?.key || 'pending';
    const reset = focusPending || reviewTab !== this.data.reviewTab;
    const byId = new Map(draft.people.map(row => [row.id, row]));
    const pending = (draft.pendingFields || []).map(field => {
      const rows = field.rowIds.map(id => byId.get(id)).filter(Boolean);
      return {
        id: field.id, current: displayValue(field.current), missing: field.missing,
        name: rows[0]?.fields.name || '待核成员', label: LABELS[field.field],
        options: rows.map(row => ({
          id: row.id, source: locationText(row, draft.files), file: row.source?.sourceId || '',
          value: displayValue(row.fields[field.field])
        }))
      };
    });
    const expires = new Date(draft.expiresAt);
    const expiry = isNaN(expires.getTime()) ? '' : [expires.getFullYear(), expires.getMonth() + 1, expires.getDate()].join('-');
    const sourceFiles = draft.files.map(file => ({ ...file, label: FILE_STATES[file.state] }));
    this.setData({ draft, selected, pending, expiry, tabs, reviewTab, sourceFiles, confirmedCount: counts.confirmed,
      ...(reset ? { search: '', peopleLimit: PAGE_SIZE, linksLimit: PAGE_SIZE } : {}) });
    this.renderDraft();
  },

  renderDraft() {
    const { draft, selected, peopleLimit, linksLimit, search, reviewTab } = this.data;
    if (!draft) return;
    const people = new Map(draft.people.filter(row => !row.discarded).map(row => [row.id, row]));
    const name = id => people.has(id) ? people.get(id).fields.name || '待补姓名' : '待选人物';
    const query = search.trim();
    const matchesQuery = row => !query || (row.fields ? row.fields.name?.includes(query)
      : [name(row.from), name(row.to), row.label].some(value => value?.includes(query)));
    const all = [...draft.people, ...draft.links];
    const bulk = draft.review ? confirmable(draft, this._skipped, matchesQuery) : [];
    this._confirmIds = bulk.map(row => row.id);
    const bulkPeople = bulk.filter(row => row.fields).length;
    const group = (kind, label, rows, limit) => {
      const matches = rows.filter(row => reviewState(row) === reviewTab && matchesQuery(row));
      if (reviewTab === 'pending') matches.sort((a, b) => Number(!!b.needsReview) - Number(!!a.needsReview));
      return {
        kind, label, count: matches.length, more: matches.length > limit,
        rows: matches.slice(0, limit).map(row => {
          const f = row.fields;
          const title = f ? [f.name || '待补姓名', displayValue(f.gender) || '待补性别', f.birthDate].filter(Boolean).join(' · ')
            : row.type === 'spouse' ? name(row.from) + '与' + name(row.to) + '是配偶'
              : name(row.from) + '的子女是' + name(row.to);
          const detail = f ? [f.genealogyName && '谱名 ' + f.genealogyName, f.generationCharacter && '字辈 ' + f.generationCharacter,
            f.bio, row.matchId && '关联已有成员', row.aliasId && '同一人 · ' + name(row.aliasId)].filter(Boolean).join(' · ')
            : row.label || '';
          const note = draft.review?.notes[row.id];
          const warning = [row.needsReview, note && (!row.needsReview || !note.includes(row.needsReview)) && note].filter(Boolean).join(' · ');
          return { id: row.id, title, detail, selected: !!selected[row.id], warning, blocked: !!row.needsReview,
            skipped: this._skipped.has(row.id), source: warning && locationText(row, draft.files),
            canStart: !draft.familyId && f && !row.aliasId && !selected[row.id] };
        })
      };
    };
    const groups = [group('person', '人物', draft.people, peopleLimit), group('link', '亲属关系', draft.links, linksLimit)];
    const hasPhotos = draft.files.some(file => file.layout === 'table' || file.layout === 'vertical');
    const eligible = suggestBatch(draft, selected, Infinity, this._start);
    const picked = draft.people.filter(row => eligible[row.id]).length;
    const eligibleCount = Object.keys(eligible).length;
    const paused = !this._manualSelection && draft.run?.ids.length ? progressOf(draft.run) : null;
    this.setData({ groups, paused, hasPhotos, bulkCount: bulk.length, bulkPeople, bulkLinks: bulk.length - bulkPeople,
      skippedCount: all.filter(row => reviewState(row) === 'pending' && this._skipped.has(row.id)).length,
      riskCount: all.filter(row => reviewState(row) === 'pending' && row.needsReview).length,
      picked, pickedLinks: eligibleCount - picked, eligibleCount,
      held: draft.people.filter(row => reviewState(row) === 'confirmed' && !eligible[row.id]).length,
      selectedCount: Object.keys(selected).length, manualSelection: !!this._manualSelection,
      noResults: !groups.some(item => item.count) });
  },

  switchReview(e) {
    const reviewTab = e.currentTarget.dataset.tab;
    this.setData({ reviewTab, peopleLimit: PAGE_SIZE, linksLimit: PAGE_SIZE, search: '' });
    this.renderDraft();
  },

  searchRows(e) {
    this.setData({ search: e.detail.value, peopleLimit: PAGE_SIZE, linksLimit: PAGE_SIZE });
    this.renderDraft();
  },

  showMore(e) {
    const field = e.currentTarget.dataset.kind === 'link' ? 'linksLimit' : 'peopleLimit';
    this.setData({ [field]: this.data[field] + PAGE_SIZE });
    this.renderDraft();
  },

  toggleSkip(e) {
    if (this.data.busy) return;
    const id = e.currentTarget.dataset.id;
    if (this._skipped.has(id)) this._skipped.delete(id);
    else this._skipped.add(id);
    this.renderDraft();
  },

  confirmAll() {
    return this.action('正在批量确认', async () => {
      const ids = this._confirmIds.slice();
      if (!ids.length) return;
      const draftId = this.data.draft.id;
      let version = this.data.draft.version;
      this._pause = false;
      try {
        for (let i = 0; i < ids.length && this._active && !this._pause; i += 80) {
          this.setData({ busy: '正在确认 ' + Math.min(i + 80, ids.length) + ' / ' + ids.length + ' 项' });
          const saved = await request('save', { draftId, version, confirmIds: ids.slice(i, i + 80), idempotencyKey: uniqueKey() });
          version = saved.version;
        }
      } finally {
        if (this._active && this.data.draft?.id === draftId) {
          if (this._manualSelection) {
            const selected = { ...this.data.selected };
            for (const id of ids) selected[id] = true;
            this.setData({ selected });
          }
          this.setData({ reviewTab: 'confirmed', search: '' });
          await this.refresh();
          scroll('#review');
        }
      }
    });
  },

  chooseSpreadsheet() {
    return this.action('正在读取表格', async () => {
      let result;
      try {
        result = await wx.chooseMessageFile({ count: 1, type: 'file', extension: ['xlsx', 'csv'] });
      } catch (error) {
        if (Number(error?.errno) !== 112 && !/api scope is not declared/i.test(error?.errMsg || '')) throw error;
        if (this._active) this.setData({ error: '微信隐私指引缺少「选中的文件」声明' });
        return;
      }
      if (!result?.tempFiles?.length) return;
      if (!this._active) return;
      const file = result.tempFiles[0];
      await this.upload(file.path, file.name, fileExtension(file.name), 'sheet');
    });
  },

  choosePhoto() {
    return this.action('正在添加照片', async () => {
      let draftId = this.data.draft?.id;
      let result;
      try {
        result = await wx.chooseMedia({
          count: Math.min(6, 12 - this.data.sourceFiles.length), mediaType: ['image'], sourceType: ['camera', 'album'], sizeType: ['compressed']
        });
      } catch (error) {
        if (Number(error?.errno) === 112 || /api scope is not declared/i.test(error?.errMsg || '')) {
          throw { code: 'IMPORT_PHOTO_PRIVACY' };
        }
        throw error;
      }
      if (!this._active || this.data.draft?.id !== draftId || !result?.tempFiles?.length) return;
      const { tapIndex } = await wx.showActionSheet({
        alertText: '请选择这 ' + result.tempFiles.length + ' 张照片的版式',
        itemList: PHOTO_LAYOUTS.map(item => item.title)
      });
      if (!PHOTO_LAYOUTS[tapIndex]) return;
      const { layout, title } = PHOTO_LAYOUTS[tapIndex];
      for (const file of result.tempFiles) {
        if (!this._active || this.data.draft?.id !== draftId) return;
        this.setData({ busy: '正在处理照片' });
        const { path, extension } = await preparePhoto(file.tempFilePath);
        if (!this._active || this.data.draft?.id !== draftId) return;
        draftId = await this.ensureDraft();
        if (!this._active || !draftId) return;
        await this.upload(path, title + ' ' + (this.data.draft.files.length + 1) + '.' + extension, extension, layout);
      }
    });
  },

  async upload(path, name, extension, layout) {
    if (layout !== 'sheet') {
      const draftId = this.data.draft.id;
      let stage = 'IMPORT_PHOTO_PREPARE';
      let sourceId;
      try {
        const task = await request('preparePhoto', { draftId, name, extension, layout, idempotencyKey: uniqueKey() });
        sourceId = task.sourceId;
        if (!task.uploaded) {
          stage = 'IMPORT_PHOTO_TRANSFER';
          if (!this._active) throw { code: stage };
          this.setData({ busy: '正在上传照片' });
          const result = await wx.cloud.uploadFile({ cloudPath: task.cloudPath, filePath: path });
          if (!result?.fileID) throw { code: stage };
          stage = 'IMPORT_UPLOAD_FAILED';
          if (this._active) this.setData({ busy: '正在保存照片' });
          await request('attach', { draftId, sourceId, fileId: result.fileID, idempotencyKey: uniqueKey() });
        }
        if (!this._active) return;
        stage = 'IMPORT_PHOTO_REFRESH';
        this.setData({ busy: '正在识别照片' });
        await this.readFile(sourceId);
      } catch (error) {
        if (sourceId && stage === 'IMPORT_PHOTO_TRANSFER') {
          await request('removeFile', { draftId, sourceId, cancelUpload: true }).catch(() => {});
        }
        if (this._active && stage !== 'IMPORT_PHOTO_REFRESH') await this.refresh().catch(() => {});
        if (error?.isBusinessError || ERRORS[error?.code]) throw error;
        throw { code: stage };
      }
      return;
    }
    const base64 = await fileBase64(path);
    if (fileBytes(base64) > 650 * 1024) throw { code: 'IMPORT_FILE_LIMIT' };
    if (!this._active || !fileBytes(base64)) throw { code: 'IMPORT_BAD_FILE' };
    const draftId = await this.ensureDraft();
    if (!this._active || !draftId) return;
    const result = await request('attach', { draftId, base64, name, extension, layout, idempotencyKey: uniqueKey() });
    await this.readFile(result.sourceId);
  },

  async readFile(sourceId) {
    const draftId = this.data.draft.id;
    this.applyDraft(await request('get', { draftId }));
    try {
      this.applyDraft(await request('parse', { draftId, sourceId }), true);
    } catch (error) {
      if (error.code !== 'CLOUD_FUNCTION_TIMEOUT') throw error;
      const latest = await request('get', { draftId });
      this.applyDraft(latest, true);
      if (!['ready', 'failed'].includes(latest.files.find(file => file.id === sourceId)?.state)) throw error;
    }
  },

  moveFile(e) {
    this.action('正在调整页序', async () => {
      const { id: draftId, version } = this.data.draft;
      await request('save', { draftId, version, moveSourceId: e.currentTarget.dataset.file });
      await this.refresh();
    });
  },

  retryFile(e) {
    this.action('正在重新识别', () => this.readFile(e.currentTarget.dataset.id));
  },

  openMapping(e) {
    const file = this.data.sourceFiles.find(file => file.id === e.currentTarget.dataset.id);
    if (!file) return;
    this.setData({
      editing: {
        kind: 'mapping', id: file.id,
        sheets: file.sheets.map(sheet => ({
          name: sheet.name, options: ['不导入', ...sheet.header.map((label, index) => label || '第 ' + (index + 1) + ' 列')],
          rows: MAPPINGS.map(([key, label]) => ({ key, label, index: (sheet.mapping[key] ?? sheet.suggested[key] ?? -1) + 1 }))
        }))
      }
    });
  },

  chooseColumn(e) {
    const { sheet, row } = e.currentTarget.dataset;
    this.setData({ ['editing.sheets[' + sheet + '].rows[' + row + '].index']: Number(e.detail.value) });
  },

  saveMapping() {
    this.action('正在对应列', async () => {
      const { editing, draft } = this.data;
      const mappings = editing.sheets.map(sheet => Object.fromEntries(sheet.rows.map(row => [row.key, row.index - 1])));
      await request('map', { draftId: draft.id, version: draft.version, sourceId: editing.id, mappings });
      this.setData({ editing: null });
      await this.refresh(true);
    });
  },

  editResult(e) {
    if (this.data.busy) return;
    if (e.currentTarget.dataset.kind === 'person') this.editPerson(e);
    else this.editLink(e);
  },

  editPerson(e) {
    const id = e.currentTarget.dataset.id;
    const person = this.data.draft.people.find(row => row.id === id);
    if (person && person.personId) return;
    const sourceId = e.currentTarget.dataset.file;
    const row = person ? { ...person, fields: { ...person.fields } }
      : { id: uniqueKey(), fields: {}, matchId: '', aliasId: '', confirmed: false };
    const related = this.data.draft.links.filter(link => !link.discarded && !link.submitted &&
      (link.from === row.id || link.to === row.id)).length;
    const alias = this.data.draft.people.filter(other => !other.discarded && other.id !== row.id && !other.aliasId);
    this._alias = alias;
    this._matches = [];
    this.setData({
      editing: { kind: 'person', row, related, sourceId, warning: this.data.draft.review?.notes[id] || person?.needsReview,
        relatives: this.data.draft.links.filter(link => !link.discarded && (link.from === id || link.to === id)).map(link => {
          const other = this.data.draft.people.find(item => item.id === (link.from === id ? link.to : link.from));
          return (link.type === 'spouse' ? '配偶' : link.from === id ? '子女' : '父母') + ' ' + (other?.fields.name || '待核对');
        }).join('、'), searchName: row.fields.name || '',
        matchLabel: row.matchId ? '已选择已有成员' : '', aliasIndex: alias.findIndex(option => option.id === row.aliasId) + 1 },
      personOptions: ['独立人物', ...alias.map(person => personLabel(person, this.data.sourceFiles))],
      existingOptions: [], conflicts: []
    });
    if (row.aliasId) this.showConflicts();
  },

  editLink(e) {
    const id = e.currentTarget.dataset.id;
    const known = this.data.draft.links.find(row => row.id === id);
    if (known && known.submitted) return;
    const row = known ? { ...known } : { id: uniqueKey(), type: 'parent_child', from: '', to: '' };
    const people = this.data.draft.people.filter(person => !person.discarded);
    this._endpoints = people;
    this.setData({
      editing: { kind: 'link', row, fromIndex: people.findIndex(item => item.id === row.from) + 1,
        toIndex: people.findIndex(item => item.id === row.to) + 1 },
      personOptions: ['选择人物', ...people.map(person => personLabel(person, this.data.sourceFiles))]
    });
  },

  fieldChange(e) {
    this.setData({ ['editing.row.fields.' + e.currentTarget.dataset.key]: e.detail.value });
    this.showConflicts();
  },

  chooseGender(e) {
    this.setData({ 'editing.row.fields.gender': e.currentTarget.dataset.gender });
    this.showConflicts();
  },

  changeSearchName(e) {
    this.setData({ 'editing.searchName': e.detail.value });
  },

  findExisting() {
    this.action('正在搜索成员', async () => {
      const result = await request('candidates', { draftId: this.data.draft.id, query: this.data.editing.searchName });
      this._matches = result.people;
      this.setData({ existingOptions: result.people.map(person => [person.name, person.birthDate, person.genealogyName].filter(Boolean).join(' · ')) });
      if (!result.people.length) this.setData({ error: '没有找到匹配的家谱成员' });
    });
  },

  chooseExisting(e) {
    const index = Number(e.detail.value);
    const person = this._matches[index];
    if (!person) return;
    this.setData({
      'editing.row.matchId': person.id, 'editing.row.aliasId': '', 'editing.matchLabel': this.data.existingOptions[index],
      'editing.aliasIndex': 0
    });
    this.showConflicts();
  },

  showConflicts() {
    const { row } = this.data.editing;
    const current = this._matches.find(item => item.id === row.matchId) ||
      this._alias.find(item => item.id === row.aliasId)?.fields;
    const conflicts = current ? Object.entries(row.fields).filter(([key, value]) =>
      value && current[key] && current[key] !== 'unknown' && current[key] !== value
    ).map(([key, value]) => ({ label: LABELS[key], previous: displayValue(current[key]), incoming: displayValue(value) })) : [];
    this.setData({ conflicts });
  },

  clearExisting() {
    this.setData({ 'editing.row.matchId': '', 'editing.matchLabel': '', conflicts: [] });
  },

  chooseAlias(e) {
    const index = Number(e.detail.value);
    const chosen = this._alias[index - 1];
    this.setData({
      'editing.row.aliasId': chosen ? chosen.id : '', 'editing.aliasIndex': index,
      'editing.row.matchId': '', 'editing.matchLabel': '', conflicts: []
    });
    this.showConflicts();
  },

  chooseEndpoint(e) {
    const key = e.currentTarget.dataset.key;
    const index = Number(e.detail.value);
    const person = this._endpoints[index - 1];
    this.setData({ ['editing.row.' + key]: person ? person.id : '', ['editing.' + key + 'Index']: index });
  },

  chooseLinkType(e) {
    this.setData({ 'editing.row.type': e.currentTarget.dataset.type });
  },

  saveRow(e) {
    const { mode, kind, id } = e.currentTarget.dataset;
    return this.action('正在保存校对', async () => {
      const { draft, editing } = this.data;
      const person = (editing?.kind || kind) === 'person';
      const original = editing?.row || (person ? draft.people : draft.links).find(item => item.id === id);
      if (!original || !['pending', 'confirmed'].includes(reviewState(original))) return;
      const row = { ...original, confirmed: mode === 'confirm', discarded: mode === 'discard' };
      if (row.confirmed && !editing && original.needsReview) {
        if (person) this.editPerson(e);
        else this.editLink(e);
        return;
      }
      if (row.discarded) {
        const answer = await wx.showModal({
          title: '移除这条记录？', confirmText: '移除',
          content: person ? '仅从草稿移除该人物，相关关系需重新选择人物或移除。' : '仅从草稿移除这条关系，保留两位人物。'
        });
        if (!answer.confirm || !this._active || draft.id !== this.data.draft?.id) return;
      }
      const activePerson = key => draft.people.some(item => item.id === key && !item.discarded);
      try {
        if (row.confirmed && person && !row.aliasId && !row.matchId) {
          if (!row.fields.name?.trim()) throw { code: 'PERSON_NAME_REQUIRED' };
          if (!['male', 'female'].includes(row.fields.gender)) throw { code: 'IMPORT_PERSON_GENDER' };
        }
        if (row.confirmed && person && row.aliasId && !activePerson(row.aliasId)) throw { code: 'IMPORT_ALIAS_UNCONFIRMED' };
        if (person && (row.matchId || row.aliasId) && joinsRelatives(draft, row)) throw { code: 'IMPORT_SELF_MERGE' };
        if (row.confirmed && !person) {
          if (!activePerson(row.from) || !activePerson(row.to)) throw { code: 'IMPORT_RELATION_UNRESOLVED' };
          if (row.from === row.to) throw { code: 'INVALID_RELATION' };
        }
        await request('save', {
          ...(person && row.confirmed && draft.review?.decisions[row.id] ?
            { reviewed: true, decision: draft.review.decisions[row.id] } : {}),
          draftId: draft.id, version: draft.version, people: person ? [row] : [], links: person ? [] : [row]
        });
      } catch (error) {
        if (!editing && row.confirmed && this._active && draft.id === this.data.draft?.id &&
          ['PERSON_NAME_REQUIRED', 'IMPORT_PERSON_GENDER', 'IMPORT_ALIAS_UNCONFIRMED', 'IMPORT_RELATION_UNRESOLVED',
            'INVALID_RELATION', 'INVALID_PERSON_DATE'].includes(error.code)) {
          if (person) this.editPerson(e);
          else this.editLink(e);
        }
        throw error;
      }
      if (!this._active || draft.id !== this.data.draft?.id) return;
      this.setData({ editing: null });
      await this.refresh();
    });
  },

  closeEvidence() {
    this.setData({ photoEvidence: null, csvText: '' });
  },

  closeEditor() {
    if (!this.data.busy) this.setData({ editing: null, error: '' });
  },

  async refresh(focusPending = false) {
    const draftId = this.data.draft.id;
    const latest = await request('get', { draftId });
    if (this.data.draft?.id === draftId) this.applyDraft(latest, focusPending);
  },

  reloadDraft() {
    this.action('正在刷新草稿', () => this.refresh());
  },

  chooseBranch(e) {
    if (this.data.busy) return;
    this._start = e.currentTarget.dataset.id;
    this._manualSelection = true;
    this.setData({ selected: scopeFor(this.data.draft, this._start) });
    this.renderDraft();
  },

  restoreBatch() {
    this._manualSelection = false;
    this._start = '';
    this.setData({ selected: scopeFor(this.data.draft) });
    this.renderDraft();
  },

  toggleSelected(e) {
    if (this.data.busy) return;
    const id = e.currentTarget.dataset.id;
    const selected = { ...this.data.selected };
    if (selected[id]) delete selected[id];
    else {
      if (!this.data.draft.review && Object.keys(selected).length >= BATCH_SIZE) {
        wx.showToast({ title: '一次最多提交 24 项', icon: 'none' });
        return;
      }
      selected[id] = true;
    }
    this._manualSelection = true;
    this.setData({ selected });
    this.renderDraft();
  },

  resolveField(e) {
    const { id, row } = e.currentTarget.dataset;
    return this.action('正在核对资料', async () => {
      const { draft } = this.data;
      const field = draft.pendingFields.find(item => item.id === id);
      if (!field || field.missing) return;
      const keep = !!field.current;
      const chosen = draft.people.find(item => item.id === row);
      const value = keep ? field.current : chosen.fields[field.field];
      const answer = await wx.showModal({
        title: keep ? '保留谱内原值？' : '确认补入家谱？',
        content: LABELS[field.field] + '：' + displayValue(value)
      });
      if (!answer.confirm || !this._active) return;
      const fingerprint = [draft.id, draft.version, id, row, value].join('|');
      if (this._resolve?.fingerprint !== fingerprint) this._resolve = { fingerprint, key: uniqueKey() };
      const result = await request('commit', {
        draftId: draft.id, version: draft.version, idempotencyKey: this._resolve.key,
        resolve: { id, rowId: row || '', current: field.current, keep }
      });
      this._resolve = null;
      getApp().invalidateFamilyData(result.familyId);
      await this.refresh();
      if (this._active && !remaining(this.data.draft)) {
        this.setData({ outcome: { familyId: result.familyId, name: draft.familyName, ready: true } });
        scroll();
      }
    });
  },

  pauseSaving(e) {
    this._pause = true;
    this._viewAfter = e.currentTarget.dataset.view === 'yes';
    this.setData({ stopping: true });
  },

  commit() {
    return this.action('正在核对', async () => {
      const { draft, selected } = this.data;
      const scope = draft.review ? suggestBatch(draft, selected, Infinity, this._start) : selected;
      const ids = Object.keys(scope);
      const people = draft.people.filter(row => scope[row.id]);
      const links = draft.links.filter(row => scope[row.id]);
      if (!ids.length) throw { code: 'IMPORT_DISCONNECTED' };
      const available = new Set([...people.map(row => row.id), ...draft.people.filter(row => row.personId).map(row => row.id)]);
      if (people.some(row => row.aliasId && !available.has(row.aliasId))) throw { code: 'IMPORT_ALIAS_UNCONFIRMED' };
      if (links.some(row => !available.has(row.from) || !available.has(row.to))) throw { code: 'IMPORT_RELATION_UNRESOLVED' };
      const summary = '保存 ' + people.length + ' 条人物记录和 ' + links.length + ' 条关系';
      const first = !draft.familyId && !draft.familyName;
      const familyName = first ? this.data.familyName.trim() : '';
      if (first) {
        if (!this.data.naming) {
          this.setData({ naming: summary });
          scroll();
          return;
        }
        if (!familyName) throw { code: 'FAMILY_NAME_REQUIRED' };
      } else if (!draft.review) {
        const answer = await wx.showModal({
          title: '保存到家谱？', confirmText: '保存', content: summary + '。其余记录保留在草稿中。'
        });
        if (!answer.confirm || !this._active || draft.id !== this.data.draft?.id) return;
      }
      const resume = this.data.paused && draft.run.ids.length === ids.length && draft.run.ids.every(id => scope[id]);
      const runId = resume ? draft.run.id : uniqueKey();
      this._pause = false;
      this._viewAfter = false;
      this.setData({ running: true, stopping: false, busy: '正在保存', progress: resume ? this.data.paused :
        { done: 0, total: ids.length, percent: 0 } });
      scroll();
      try {
        let run = draft.review ? (resume ? { id: runId } : { id: runId, ids }) : null;
        let current = draft;
        while (this._active && !this._pause) {
          const batch = run ? suggestBatch(current, scope, BATCH_SIZE, this._start) : scope;
          if (!Object.keys(batch).length) throw { code: 'IMPORT_DISCONNECTED' };
          const sent = await this.writeBatch(current, batch, run, current.familyId ? '' : familyName);
          if (!this._active) return;
          const latest = this.data.draft;
          if (!run) break;
          if (latest.version !== current.version + 1 || latest.run?.id !== sent.id) throw { code: 'IMPORT_CHANGED' };
          if (!latest.run.ids.length || latest.pendingFields?.length > (current.pendingFields?.length || 0)) break;
          current = latest;
          run = { id: sent.id };
        }
      } finally {
        if (this._active) this.setData({ running: false, stopping: false });
      }
      if (this._viewAfter && this._active && this.data.outcome?.familyId) await this.showGraph(this.data.outcome.familyId);
    });
  },

  async writeBatch(draft, batch, run, familyName) {
    const chosen = row => batch[row.id] && reviewState(row) === 'confirmed';
    const personIds = draft.people.filter(chosen).map(row => row.id);
    const linkIds = draft.links.filter(chosen).map(row => row.id);
    const fingerprint = JSON.stringify([draft.id, draft.version, personIds, linkIds, familyName, run?.ids]);
    if (this._commit?.fingerprint !== fingerprint) this._commit = { fingerprint, key: uniqueKey(), run };
    const { key: idempotencyKey, run: sent } = this._commit;
    let result;
    let latest;
    try {
      result = await request('commit', { draftId: draft.id, version: draft.version, personIds, linkIds, familyName,
        ...(run ? { run: sent } : {}), idempotencyKey });
    } catch (error) {
      if (error.isBusinessError && !['CLOUD_FUNCTION_TIMEOUT', 'SERVER_ERROR', 'IMPORT_CHANGED'].includes(error.code)) throw error;
      latest = await request('get', { draftId: draft.id }).catch(() => null);
      if (latest?.lastCommit?.requestId !== idempotencyKey) throw error;
      result = { ...latest.lastCommit, familyId: latest.familyId };
    }
    getApp().invalidateFamilyData(result.familyId);
    this._commit = null;
    this._manualSelection = false;
    this._start = '';
    if (!this._active) return;
    this.setData({ naming: null, familyName: '', outcome: {
      familyId: result.familyId, name: familyName || draft.familyName,
      summary: '本次新增 ' + result.personsAdded + ' 位成员、' + result.relationsAdded + ' 条关系'
    } });
    await this.loadOutcome(latest);
    return sent;
  },

  cancelName() {
    this.setData({ naming: null, error: '' }, () => scroll('#review'));
  },

  async loadOutcome(latest) {
    if (latest) this.applyDraft(latest, true);
    else await this.refresh(true);
    if (!this._active) return;
    const { draft, outcome } = this.data;
    const progress = progressOf(draft.run);
    this.setData({ progress, outcome: { ...outcome, ready: true, left: remaining(draft),
      summary: progress?.summary || outcome.summary } });
  },

  retryOutcome() {
    return this.action('正在读取结果', () => this.loadOutcome());
  },

  resume() {
    const { tabs, pending, outcome } = this.data;
    const selector = !outcome.left ? '' : tabs[0].count || tabs[1].count ? '#review' : pending.length ? '#fields' : '#sources';
    this.setData({ outcome: null, error: '' }, () => scroll(selector));
  },

  viewFamily() {
    return this.action('正在打开家谱', () => this.showGraph(this.data.outcome.familyId));
  },

  async showGraph(id) {
    const app = getApp();
    // Warm both caches before switching tabs so a slow graph read stays retryable here.
    const [{ families }] = await Promise.all([app.loadFamilyPages(false, { force: true }), app.getGraph(id, { force: true })]);
    if (!this._active) return;
    const family = families.find(item => item._id === id && item.status === 'active');
    if (!family) throw { code: 'NO_FAMILY_ACCESS' };
    app.openFullGraph(family);
    await wx.switchTab({ url: '/pages/tree/index' });
  },

  finish() {
    return this.action('正在结束导入', async () => {
      const { draft } = this.data;
      if (this.data.outcome?.closed) return this.showGraph(draft.familyId);
      let intent = this._finish;
      if (!intent || intent.draftId !== draft.id || intent.version !== draft.version) {
        const count = draft.pendingFields?.length || 0;
        const unfinished = remaining(draft);
        if (!this.data.outcome || unfinished) {
          const result = await wx.showModal({
            title: '结束这份导入？', content: (unfinished ? '将放弃 ' + unfinished + '。' : '') + '已经入谱的内容会保留。',
            confirmText: '结束导入'
          });
          if (!result.confirm) return;
        }
        let keep = false;
        if (draft.familyId && draft.files.length) {
          const choice = await wx.showModal({
            title: '保留原始文件？', content: '可以把本次照片和表格存入家谱，仅管理员可查看。',
            confirmText: '存入家谱', cancelText: '无需保留'
          });
          keep = choice.confirm;
        }
        intent = this._finish = { draftId: draft.id, version: draft.version, keep, idempotencyKey: uniqueKey(),
          discardUnfinished: !!unfinished, discardPendingFields: count > 0 };
      }
      let result;
      try {
        result = await request('finish', intent);
      } catch (error) {
        if (error.isBusinessError && !['SERVER_ERROR', 'CLOUD_FUNCTION_TIMEOUT', 'REQUEST_IN_PROGRESS'].includes(error.code)) {
          this._finish = null;
          if (this._active) this.setData({ finishUnknown: false });
          throw error;
        }
        if (this._active) this.setData({ finishUnknown: true });
        throw { code: 'IMPORT_FINISH_UNKNOWN' };
      }
      this._finish = null;
      if (!this._active) return;
      this.setData({ finishUnknown: false });
      if (!draft.familyId) return wx.navigateBack();
      this.setData({ outcome: { familyId: draft.familyId, name: draft.familyName, closed: true,
        summary: result?.kept ? '已保留导入原件' : result?.kept === false ? '未保留导入原件' : '' } });
      scroll();
      await this.showGraph(draft.familyId);
    });
  },

  viewFile(e) {
    const { draft: draftId, file: sourceId, archived } = e.currentTarget.dataset;
    return this.action('正在打开文件', async () => {
      const query = { draftId: draftId || this.data.draft.id, sourceId, archived: Boolean(archived) };
      const result = await request('fileUrl', query);
      if (!this._active) return;
      const extension = fileExtension(result.name);
      if (['jpg', 'jpeg', 'png'].includes(extension)) {
        const evidence = this.data.draft?.people.find(row => row.id === e.currentTarget.dataset.row);
        const box = (evidence || this.data.editing?.row)?.source?.position;
        if (box) {
          const info = await wx.getImageInfo({ src: result.url }).catch(() => null);
          if (!this._active) return;
          if (!info?.width || !info.height || !info.path || box.left >= info.width || box.top >= info.height ||
              box.right <= box.left || box.bottom <= box.top) return wx.previewImage({ urls: [result.url], current: result.url });
          const bounds = [
            ['left', box.left / info.width], ['top', box.top / info.height],
            ['width', (box.right - box.left) / info.width], ['height', (box.bottom - box.top) / info.height]
          ];
          this.setData({ photoEvidence: { path: info.path, aspect: (100 * info.height / info.width) + '%',
            boxStyle: bounds.map(([key, number]) => key + ':' + Math.min(100, Math.max(0, 100 * number)) + '%').join(';') } });
          return;
        }
        await wx.previewImage({ urls: [result.url], current: result.url });
      } else {
        const filePath = await downloadOriginal(result.url);
        if (!this._active) return;
        if (extension === 'csv') {
          let data = await new Promise(resolve => wx.getFileSystemManager().readFile({
            filePath, encoding: 'utf8', success: value => resolve(value.data), fail: () => resolve('')
          }));
          if (!this._active) return;
          if (!data || data.includes('\ufffd')) {
            data = (await request('fileUrl', { ...query, csvText: true })).csvText;
            if (typeof data !== 'string') throw { code: 'IMPORT_BAD_FILE' };
          }
          if (this._active) this.setData({ csvText: data || '表格为空' });
        } else await wx.openDocument({ filePath, fileType: 'xlsx', showMenu: true });
      }
    });
  },

  removeFile(e) {
    const { draft: draftId, file: sourceId, archived } = e.currentTarget.dataset;
    this.action('正在移除文件', async () => {
      const affected = this.data.pending.filter(field => field.options.some(row => row.file === sourceId));
      if (affected.length) {
        this.setData({ error: '这份原件关联 ' + affected.length + ' 项待核资料，请先核对再移除' });
        return;
      }
      const result = await wx.showModal({ title: '移除该原件？', content: '未提交的关联记录会移除。已经提交到家谱的人物和关系会保留。' });
      if (!result.confirm) return;
      await request('removeFile', {
        draftId: draftId || this.data.draft.id, sourceId, archived: Boolean(archived)
      });
      if (archived) {
        const list = await request('archiveList', { familyId: this.data.entryFamilyId });
        this.setData({ archives: list.archives });
      } else await this.refresh();
    });
  },

  downloadTemplate() {
    this.action('正在生成模板', async () => {
      const { base64 } = await request('template');
      const path = wx.env.USER_DATA_PATH + '/家谱导入模板.xlsx';
      await new Promise((resolve, reject) => wx.getFileSystemManager().writeFile({
        filePath: path, data: base64, encoding: 'base64', success: resolve, fail: reject
      }));
      await wx.openDocument({ filePath: path, fileType: 'xlsx', showMenu: true });
    });
  }
}));
