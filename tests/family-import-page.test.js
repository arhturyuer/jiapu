require('./helpers/test-environment');
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { loadPage } = require('./helpers/family-import-page');

test('微信缺少选中文件隐私声明时显示具体原因，保持草稿且不尝试上传', async () => {
  for (const error of [
    { errno: 112 },
    { errMsg: 'chooseMessageFile:fail api scope is not declared in the privacy agreement' }
  ]) {
    const { page, uploaded } = loadPage(async () => { throw error; });
    const draft = { id: 'current-draft' };
    page.data.draft = draft;
    await page.chooseSpreadsheet();
    assert.match(page.data.error, /选中的文件/);
    assert.equal(page.data.busy, '');
    assert.equal(page.data.draft, draft);
    assert.equal(uploaded(), undefined);
  }
});

test('取消选文件不报错，确认后沿用原表格上传入口', async () => {
  const cancelled = loadPage(async () => { throw { errMsg: 'chooseMessageFile:fail cancel' }; });
  await cancelled.page.chooseSpreadsheet();
  assert.equal(cancelled.page.data.error, '');
  assert.equal(cancelled.uploaded(), undefined);

  const selected = loadPage(async () => ({ tempFiles: [{ path: 'wxfile://fixture', name: '样张.xlsx' }] }));
  await selected.page.chooseSpreadsheet();
  assert.deepEqual(selected.uploaded(), ['wxfile://fixture', '样张.xlsx', 'xlsx', 'sheet']);
  assert.equal(selected.page.data.error, '');
});

const event = dataset => ({ currentTarget: { dataset } });

test('照片只有一个入口，选图后每批只选一次版式，下一批可以切换', async () => {
  const template = fs.readFileSync(path.join(__dirname, '../miniprogram/pages/family-import/index.wxml'), 'utf8');
  assert.equal(template.match(/bindtap="choosePhoto"/g)?.length, 1);
  assert.doesNotMatch(template, /data-layout=/);
  const steps = [];
  let tapIndex = 1;
  const { page } = loadPage(null, {
    chooseMedia: async () => {
      steps.push('选图');
      return { tempFiles: [{ tempFilePath: 'a' }, { tempFilePath: 'b' }] };
    },
    showActionSheet: async ({ itemList }) => {
      steps.push('选版式');
      assert.deepEqual(Array.from(itemList), ['横排成员表', '竖排世系页']);
      return { tapIndex };
    },
    getFileSystemManager: () => ({
      getFileInfo: options => options.success({ size: 100 }),
      readFile: options => options.success({ data: '/9j/4AAQSkY=' })
    })
  });
  page.data.draft = { id: 'd', files: [] };
  page.upload = (file, name, extension, layout) => {
    steps.push([file, name, layout]);
    page.data.draft.files.push({ name });
  };
  await page.choosePhoto();
  tapIndex = 0;
  await page.choosePhoto();
  assert.deepEqual(steps, [
    '选图', '选版式', ['a', '竖排世系页 1.jpg', 'vertical'], ['b', '竖排世系页 2.jpg', 'vertical'],
    '选图', '选版式', ['a', '横排成员表 3.jpg', 'table'], ['b', '横排成员表 4.jpg', 'table']
  ]);
});

test('取消版式、无照片或切换草稿都不处理照片', async () => {
  for (const mode of ['cancel', 'empty', 'switch']) {
    let prompts = 0;
    const { page, uploaded } = loadPage(null, {
      chooseMedia: async () => ({ tempFiles: mode === 'empty' ? [] : [{ tempFilePath: 'a' }] }),
      showActionSheet: async () => {
        prompts++;
        if (mode === 'cancel') throw { errMsg: 'showActionSheet:fail cancel' };
        page.data.draft = { id: 'other', files: [] };
        return { tapIndex: 0 };
      }
    });
    page.data.draft = { id: 'd', files: [] };
    await page.choosePhoto();
    assert.equal(prompts, mode === 'empty' ? 0 : 1);
    assert.equal(uploaded(), undefined);
    assert.equal(page.data.error, '');
    assert.equal(page.data.busy, '');
  }
});

test('压缩后仍超限的照片在请求云函数之前提示大小限制', async () => {
  let calls = 0;
  const { page, realUpload } = loadPage(null, {
    chooseMedia: async () => ({ tempFiles: [{ tempFilePath: 'photo.jpg', size: 900000 }] }),
    showActionSheet: async () => ({ tapIndex: 0 }),
    compressImage: async () => ({ tempFilePath: 'compressed.jpg' }),
    getFileSystemManager: () => ({ getFileInfo: options => options.success({ size: 650 * 1024 + 1 }) })
  }, async () => { calls++; });
  page.upload = realUpload;
  page.data.draft = { id: 'draft', files: [] };
  await page.choosePhoto();
  assert.match(page.data.error, /650 KB/);
  assert.equal(calls, 0);
  assert.equal(page.data.busy, '');
});

test('大照片逐级压缩到限制内后上传', async () => {
  const qualities = [];
  const { page, uploaded } = loadPage(null, {
    chooseMedia: async () => ({ tempFiles: [{ tempFilePath: 'photo.jpg', size: 900000 }] }),
    showActionSheet: async () => ({ tapIndex: 1 }),
    compressImage: async ({ quality }) => { qualities.push(quality); return { tempFilePath: quality + '.jpg' }; },
    getFileSystemManager: () => ({
      getFileInfo: options => options.success({ size: options.filePath === '50.jpg' ? 100 : 700000 }),
      readFile: options => options.success({ data: '/9j/4AAQSkY=' })
    })
  });
  page.data.draft = { id: 'draft', files: [] };
  await page.choosePhoto();
  assert.deepEqual(qualities, [72, 50]);
  assert.equal(uploaded()[0], '50.jpg');
  assert.equal(uploaded()[3], 'vertical');
});

test('相机与相册只读文件头，原生上传后以文件编号保存并识别，失败取消预留', async () => {
  for (const fail of [false, true]) {
    const actions = [];
    const { page, realUpload } = loadPage(null, {
      showActionSheet: async () => ({ tapIndex: 0 }),
      chooseMedia: async options => {
        assert.deepEqual(Array.from(options.sourceType), ['camera', 'album']);
        return { tempFiles: [{ tempFilePath: 'wxfile://photo', size: 440000 }] };
      },
      getFileSystemManager: () => ({
        getFileInfo: options => options.success({ size: 440000 }),
        readFile: options => { assert.equal(options.length, 8); options.success({ data: 'iVBORw0KGgo=' }); }
      }),
      cloud: { uploadFile: async ({ cloudPath, filePath }) => {
        assert.equal(cloudPath, 'youpu-test/staging/fixture.png');
        assert.equal(filePath, 'wxfile://photo');
        if (fail) throw { errMsg: 'uploadFile:fail' };
        return { fileID: 'cloud://test/file' };
      } }
    }, async (action, data) => {
      actions.push(action.split('.')[1]);
      assert.ok(!('base64' in data));
      if (action === 'familyImport.preparePhoto') {
        assert.equal(data.extension, 'png');
        assert.equal(data.layout, 'table');
        assert.equal(data.name, '横排成员表 1.png');
        return { sourceId: 's', cloudPath: 'youpu-test/staging/fixture.png' };
      }
      if (action === 'familyImport.attach') assert.equal(data.fileId, 'cloud://test/file');
      if (action === 'familyImport.removeFile') assert.equal(data.cancelUpload, true);
      return { id: 'd', files: [], people: [], links: [] };
    });
    page.upload = realUpload;
    page.data.draft = { id: 'd', files: [] };
    await page.choosePhoto();
    assert.deepEqual(actions, fail ? ['preparePhoto', 'removeFile', 'get'] : ['preparePhoto', 'attach', 'get', 'parse']);
    if (fail) assert.match(page.data.error, /照片上传失败/);
    else assert.equal(page.data.error, '');
  }
});

test('照片隐私声明缺失显示具体提示，取消选择不报错', async () => {
  for (const error of [{ errno: 112 }, { errMsg: 'chooseMedia:fail api scope is not declared' }]) {
    const { page } = loadPage(null, { chooseMedia: async () => { throw error; } });
    page.data.draft = { id: 'd', files: [] };
    await page.choosePhoto();
    assert.match(page.data.error, /选中的照片或视频信息/);
  }
  const { page } = loadPage(null, { chooseMedia: async () => { throw { errMsg: 'chooseMedia:fail cancel' }; } });
  page.data.draft = { id: 'd', files: [] };
  await page.choosePhoto();
  assert.equal(page.data.error, '');
});

test('下载回调成功后查看原件，保留未保存的编辑内容，下载失败不打开文件', async () => {
  for (const ext of ['csv', 'xlsx']) {
    let opened = '';
    let statusCode = 200;
    const { page } = loadPage(null, {
      downloadFile(options) {
        queueMicrotask(() => options.success({ statusCode, tempFilePath: 'wxfile://sample' }));
        return { abort() {} };
      },
      openDocument: async ({ filePath }) => { opened = filePath; },
      getFileSystemManager: () => ({ readFile: options => options.success({ data: '姓名,虚构甲' }) })
    }, async () => ({ url: 'https://example.test/sample', name: '表.' + ext }));
    const editing = { kind: 'person', row: { fields: { bio: '未保存' } } };
    Object.assign(page.data, { draft: { id: 'draft' }, editing });
    await page.viewFile(event({ file: 's' }));
    assert.equal(page.data.error, '');
    if (ext === 'csv') {
      assert.match(page.data.csvText, /虚构甲/);
      page.closeEvidence();
    } else assert.equal(opened, 'wxfile://sample');
    assert.equal(page.data.editing, editing);
    statusCode = 403;
    opened = '';
    await page.viewFile(event({ file: 's' }));
    assert.match(page.data.error, /原件|下载/);
    assert.equal(opened, '');
  }
});

test('缺少性别时确认前定位，保存待校对仍可用', async () => {
  let saved = 0;
  const { page } = loadPage(null, {}, async () => { saved++; });
  page.refresh = async () => {};
  Object.assign(page.data, { draft: { id: 'draft', version: 1 }, editing: {
    kind: 'person', row: { fields: { name: '虚构甲' }, source: { row: 2, sheet: '人物' } }
  } });
  await page.saveRow(event({ mode: 'confirm' }));
  assert.equal(saved, 0);
  assert.match(page.data.error, /性别/);
  await page.saveRow(event({ mode: 'pending' }));
  assert.equal(saved, 1);
});

test('CSV 本机解码失败后重新鉴权，权限撤销与下载失败分开提示', async () => {
  let allowed = true;
  const { page } = loadPage(null, {
    downloadFile(options) { options.success({ statusCode: 200, tempFilePath: 'wxfile://gb' }); },
    getFileSystemManager: () => ({ readFile: opt => opt.success({ data: '\ufffd' }) })
  }, async (_, query) => {
    if (!query.csvText) return { url: 'https://example.test/csv', name: '资料.csv' };
    if (!allowed) throw { code: 'NO_PERMISSION' };
    assert.equal(query.archived, true);
    return { csvText: '姓名,性别\n张甲,男' };
  });
  const open = () => page.viewFile(event({ file: 'file', draft: 'archive', archived: true }));
  await open();
  assert.match(page.data.csvText, /张甲/);
  page.closeEvidence();
  allowed = false;
  await open();
  assert.match(page.data.error, /权限/);
  assert.equal(page.data.csvText, '');
});

test('单页超时先查草稿，不重复请求识别，不改变已选记录', async () => {
  const actions = [];
  const { page } = loadPage(null, {}, async action => {
    actions.push(action);
    if (action === 'familyImport.parse') throw { code: 'CLOUD_FUNCTION_TIMEOUT' };
    return { id: 'd', people: [{ id: 'p', fields: { name: '陈甲' }, confirmed: true }], links: [],
      files: [{ id: 'photo', state: actions.length === 1 ? 'uploaded' : 'ready' }] };
  });
  Object.assign(page.data, { draft: { id: 'd' }, selected: { p: true } });
  await page.readFile('photo');
  assert.deepEqual(actions, ['familyImport.get', 'familyImport.parse', 'familyImport.get']);
  assert.equal(page.data.selected.p, true);
  assert.equal(page.data.sourceFiles[0].label, '已读取');
});

test('已入谱人物的待核资料可回看两处来源，原图无定位时可看整页', async () => {
  let preview = 0;
  const { page } = loadPage(null, {
    getImageInfo: async () => { throw Error('unavailable'); },
    previewImage: async () => { preview++; }
  }, async () => ({ url: 'https://example.test/img', name: '原页.png' }));
  page.applyDraft({ id: 'draft', links: [],
    people: ['a', 'b'].map((id, i) => ({ id, fields: { name: '陈甲', birthDate: String(1932 + i) }, personId: 'p',
      source: { sourceId: id, row: 3, position: { left: 1, top: 2, right: 5, bottom: 10 } } })),
    pendingFields: [{ id: 'pending', field: 'birthDate', rowIds: ['a', 'b'], current: '' }],
    files: ['a', 'b'].map(id => ({ id, name: id + '.png', state: 'ready' })) });
  assert.equal(page.data.pending[0].options.length, 2);
  assert.equal(page.data.pending[0].options[1].value, '1933');
  await page.viewFile(event({ file: 'b', row: 'b' }));
  assert.equal(preview, 1);
  assert.equal(page.data.pending.length, 1);
});

function reviewDraft() {
  return {
    id: 'draft', familyName: '已命名的旧草稿', version: 3, files: [],
    people: [
      { id: 'a', fields: { name: '陈甲', gender: 'male', birthDate: '1930' } },
      { id: 'b', fields: { name: '陈乙', gender: 'female' } },
      { id: 'c', fields: { name: '陈丙' } },
      { id: 'removed', confirmed: true, discarded: true, fields: { name: '已移除' } }
    ],
    links: [
      { id: 'ab', from: 'a', to: 'b', type: 'parent_child' },
      { id: 'bc', from: 'b', to: '', type: 'spouse', label: '陈丙' }
    ]
  };
}

test('识别结果直接确认人物和关系，分组搜索、修改与部分保存后只读回显', async () => {
  const draft = reviewDraft();
  const commits = [];
  const invalidated = [];
  const { page } = loadPage(null, { showModal: async () => ({ confirm: true }) }, async (action, data) => {
    assert.equal(data.draftId, draft.id);
    if (action === 'familyImport.get') return structuredClone(draft);
    assert.equal(data.version, draft.version);
    draft.version++;
    if (action === 'familyImport.save') {
      assert.equal(data.people.length + data.links.length, 1);
      const row = data.people[0] || data.links[0];
      Object.assign([...draft.people, ...draft.links].find(item => item.id === row.id), row);
      return { version: draft.version };
    }
    assert.equal(action, 'familyImport.commit');
    commits.push(data);
    draft.familyId = 'f';
    for (const row of draft.people) if (data.personIds.includes(row.id)) row.personId = 'saved-' + row.id;
    for (const row of draft.links) if (data.linkIds.includes(row.id)) row.submitted = true;
    return { familyId: 'f', conflicts: [], personsAdded: 2, relationsAdded: 1 };
  }, { invalidateFamilyData: id => invalidated.push(id) });
  await page.open('draft');
  const counts = () => Array.from(page.data.tabs, tab => tab.count);
  assert.deepEqual(counts(), [5, 0, 0]);
  assert.match(page.data.groups[0].rows[0].title, /陈甲 · 男 · 1930/);
  assert.match(page.data.groups[1].rows[0].title, /陈甲的子女是陈乙/);
  for (const [kind, id] of [['person', 'a'], ['link', 'ab']]) {
    await page.saveRow(event({ kind, id, mode: 'confirm' }));
    assert.equal(page.data.editing, null);
    assert.equal(page.data.error, '');
  }
  assert.deepEqual(counts(), [3, 2, 0]);
  assert.equal(page.data.selected.ab, undefined);
  page.editResult(event({ kind: 'person', id: 'b' }));
  page.data.editing.row.fields.name = '陈乙新';
  await page.saveRow(event({ mode: 'confirm' }));
  assert.equal(draft.people[1].fields.name, '陈乙新');
  assert.equal(commits.length, 0);
  page.switchReview(event({ tab: 'confirmed' }));
  assert.deepEqual(counts(), [2, 3, 0]);
  assert.equal(page.data.selectedCount, 3);
  page.searchRows({ detail: { value: '陈甲' } });
  assert.deepEqual(Array.from(page.data.groups, group => group.count), [1, 1]);
  page.toggleSelected(event({ id: 'a' }));
  await page.refresh();
  assert.equal(page.data.selectedCount, 2);
  await page.commit();
  assert.match(page.data.error, /关系两端/);
  assert.equal(commits.length, 0);
  page.restoreBatch();
  await page.commit();
  assert.equal(page.data.error, '');
  assert.equal(commits.length, 1);
  assert.deepEqual(Array.from(commits[0].personIds), ['a', 'b']);
  assert.deepEqual(Array.from(commits[0].linkIds), ['ab']);
  assert.deepEqual(invalidated, ['f']);
  assert.deepEqual(counts(), [2, 0, 3]);
  assert.equal(page.data.reviewTab, 'pending');
  assert.equal(page.data.selectedCount, 0);
  assert.equal(page.data.groups[0].rows[0].id, 'c');
  page.switchReview(event({ tab: 'saved' }));
  assert.deepEqual(Array.from(page.data.groups, group => group.count), [2, 1]);
  page.editResult(event({ kind: 'link', id: 'ab' }));
  assert.equal(page.data.editing, null);
  const version = draft.version;
  await page.saveRow(event({ kind: 'person', id: 'a', mode: 'discard' }));
  assert.equal(draft.version, version);
});

test('快捷确认缺失字段时进入原编辑器，移除需确认且可取消', async () => {
  const draft = reviewDraft();
  let confirm = false;
  const writes = [];
  const { page } = loadPage(null, { showModal: async () => ({ confirm }) }, async (action, data) => {
    if (action === 'familyImport.get') return structuredClone(draft);
    writes.push(data);
    Object.assign(draft.links[1], data.links[0]);
  });
  page.applyDraft(structuredClone(draft));
  await page.saveRow(event({ kind: 'person', id: 'c', mode: 'confirm' }));
  assert.equal(page.data.editing.row.id, 'c');
  assert.match(page.data.error, /性别/);
  page.closeEditor();
  await page.saveRow(event({ kind: 'link', id: 'bc', mode: 'confirm' }));
  assert.equal(page.data.editing.kind, 'link');
  assert.match(page.data.error, /关系两端/);
  page.closeEditor();
  const discard = event({ kind: 'link', id: 'bc', mode: 'discard' });
  await page.saveRow(discard);
  assert.equal(writes.length, 0);
  confirm = true;
  await page.saveRow(discard);
  assert.equal(writes.length, 1);
  assert.equal(writes[0].links[0].discarded, true);
  assert.equal(writes[0].links[0].confirmed, false);
  assert.equal(writes[0].people.length, 0);
  assert.equal(page.data.groups[1].count, 1);
  assert.equal(page.data.groups[0].count, 3);
});

test('补录时预选从已入谱人物出发，包含关联和同人，按 24 项分批且分页不改选择', async () => {
  const { page } = loadPage(null);
  const people = Array.from({ length: 35 }, (_, i) => ({ id: 'p' + i, confirmed: true, fields: { name: '甲' + i } }));
  people[0].personId = 'existing';
  people[34].aliasId = 'p0';
  const links = Array.from({ length: 31 }, (_, i) =>
    ({ id: 'r' + i, confirmed: true, type: 'parent_child', from: 'p' + i, to: 'p' + (i + 1) })).reverse();
  const draft = { id: 'd', familyId: 'f', files: [], people, links };
  page.applyDraft(draft);
  assert.equal(page.data.reviewTab, 'confirmed');
  assert.equal(page.data.selectedCount, 23);
  assert.equal(page.data.selected.p34, true);
  assert.equal(page.data.selected.p0, undefined);
  assert.equal(page.data.selected.p32, undefined);
  assert.equal(page.data.groups[0].rows.length, 25);
  page.showMore(event({ kind: 'person' }));
  assert.equal(page.data.groups[0].rows.length, 34);
  for (const link of links.filter(link => page.data.selected[link.id])) {
    assert.ok(link.from === 'p0' || page.data.selected[link.from]);
    assert.ok(page.data.selected[link.to]);
  }
  people[33].matchId = 'matched';
  page.applyDraft(draft);
  assert.equal(page.data.selectedCount, 24);
  assert.equal(page.data.selected.p33, true);
  people[32].confirmed = false;
  page.applyDraft(draft, true);
  assert.equal(page.data.reviewTab, 'pending');
  assert.equal(page.data.groups[0].rows[0].id, 'p32');
});

test('未命名入口可取消照片版式、预览模板，旧列表不显示缺失的人数', async () => {
  const calls = [];
  let opened = false;
  const { page } = loadPage(null, {
    env: { USER_DATA_PATH: 'wxfile://test' },
    getFileSystemManager: () => ({ writeFile: o => o.success() }),
    openDocument: async () => { opened = true; },
    chooseMedia: async () => ({ tempFiles: [{ tempFilePath: 'test' }] }),
    showActionSheet: async () => { throw { errMsg: 'cancel' }; }
  }, async type => {
    calls.push(type);
    return type === 'familyImport.list' ? { drafts: [{ id: 'd', name: '旧草稿' }] } : { base64: 'AA==' };
  });
  await page.onLoad({});
  assert.equal(page.data.drafts[0].name, '旧草稿');
  await page.choosePhoto();
  page.downloadTemplate();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(opened, true);
  assert.equal(page.data.draft, null);
  assert.deepEqual(calls, ['familyImport.list', 'familyImport.template']);
});

test('追加照片沿用当前草稿，按文件余量限制本次选择，查看失败后不重复结束', async () => {
  let count;
  let finishes = 0;
  let graph;
  const family = { _id: 'target', status: 'active' };
  const draft = { id: 'd', familyId: family._id, familyName: '测试家谱', version: 4, people: [], links: [],
    files: Array.from({ length: 11 }, (_, i) => ({ id: String(i), state: 'ready' })) };
  const { page } = loadPage(null, {
    chooseMedia: async opts => { count = opts.count; return { tempFiles: [] }; },
    showModal: async () => ({ confirm: false, cancel: true }),
    switchTab: async () => {}
  }, async (type, data) => {
    assert.equal(type, 'familyImport.finish');
    assert.equal(data.keep, false);
    finishes++;
  }, {
    getGraph: async id => {
      assert.equal(id, family._id);
      if (!graph) throw Error('timeout');
    },
    loadFamilyPages: async () => ({ families: [family] }),
    openFullGraph: value => { graph = value; }
  });
  page.applyDraft(draft);
  page.setData({ outcome: { ready: true, left: '' } });
  page.resume();
  assert.equal(page.data.draft.id, 'd');
  await page.choosePhoto();
  assert.equal(count, 1);
  page.setData({ outcome: { ready: true, left: '' } });
  await page.finish();
  assert.ok(page.data.error);
  assert.equal(page.data.outcome.closed, true);
  graph = true;
  await page.viewFamily();
  assert.equal(graph, family);
  assert.equal(finishes, 1);
});

test('保存成功后刷新失败可以重新读取，单独待核资料和待处理文件仍会提示', async () => {
  let reads = 0;
  let selector;
  const draft = { id: 'd', people: [], links: [], files: [{ id: 'file', state: 'failed' }],
    pendingFields: [{ id: 'field', rowIds: [], field: 'birthDate' }] };
  const { page } = loadPage(null, { pageScrollTo: o => { selector = o.selector; } }, async () => {
    if (!reads++) throw new Error('timeout');
    return draft;
  });
  page.setData({ draft, outcome: { familyId: 'f' } });
  await page.retryOutcome();
  assert.ok(page.data.error);
  assert.equal(page.data.outcome.ready, undefined);
  await page.retryOutcome();
  assert.match(page.data.outcome.left, /1 项待核资料、1 份待处理文件/);
  page.resume();
  assert.equal(selector, '#fields');
});
