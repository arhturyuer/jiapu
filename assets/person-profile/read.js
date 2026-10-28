const contributionEntry = require('../../utils/contribution-entry');
const launchAd = require('../../utils/launch-ad');
const app = getApp();
const api = require('../../utils/api');
const kinship = require('../../utils/kinship');
const personGender = require('../../utils/person-gender');
const personDate = require('../../utils/person-date');
const personProfile = require('../../utils/person-profile');
const formState = require('../../utils/form-state');
const editor = require('../../utils/person-editor')(app);

Page(launchAd.wrap(Object.assign({}, editor, {
  data: Object.assign({}, editor.data, {
    contributionText: '正在读取编写记录…',
    personId: '',
    loading: true,
    error: '',
    person: null,
    relatives: [],
    currentRole: 'viewer',
    canEdit: false,
    isAdmin: false,
    openRelationId: '',
    removingRelationId: '', editing: false, permissionChecking: false, resultText: '', fieldErrors: {}, editDockStyle: ''
  }),

  onLoad: function (options) {
    const personId = options.id || '';
    this._editRequested = options.edit === '1';
    this._session = this.sessionKey();
    this.setData({ personId: personId });
    if (!personId) {
      this.setData({ loading: false, error: '缺少成员信息，请返回家谱重新选择。' });
      wx.showModal({ title: '无法打开资料', content: '缺少成员信息，请返回家谱重新选择。', showCancel: false });
    }
  },

  sessionKey: function () {
    const global = app.globalData || {};
    return JSON.stringify([app._sessionVersion || 0, global.environment, global.env, global.user && global.user._id, global.accountState]);
  },
  validSession: function () { return !this._session || this._session === this.sessionKey(); },
  discardEditor: function () {
    this._editorRevision = (this._editorRevision || 0) + 1;
    this._pendingAvatarMedia = null;
    this._pendingAddress = null; this._addressOpening = false;
    this._initialForm = null;
    formState.clearLeaveAlert(this);
    this.setData(Object.assign(personProfile.project({}), { editing: false, permissionChecking: false, permissionError: false, datePickerOpen: false, hasFormChanges: false, name: '', bio: '', birthPlace: '', birthDraft: personDate.emptyDraft(), deathDraft: personDate.emptyDraft(), avatar: '', avatarAssetId: '', lifeStatus: 'unknown', gender: 'unknown', uploading: false, savingAvatar: false, submitting: false, editDockStyle: '' }));
  },
  onShow: function () {
    if (!this.validSession()) { this.discardEditor(); this.setData({ person: null, relatives: [], error: '账户或环境已变化，请返回家谱重新进入。', loading: false }); return; }
    if (this.data.editing) return this.revalidateEditor().then(() => { this.applyPendingAddress(); if (this.data.editing) this.refreshFormState(); });
    if (this.data.personId) return this.loadPerson().then(() => { if (this._editRequested) { this._editRequested = false; return this.editPerson(); } });
  },
  onHide: function () { this._personRevision = (this._personRevision || 0) + 1; contributionEntry.cancel(this); },
  onUnload: function () { this._unloaded = true; this._editorRevision = (this._editorRevision || 0) + 1; this._personRevision = (this._personRevision || 0) + 1; contributionEntry.cancel(this); formState.clearLeaveAlert(this); },
  onPageScroll: function (event) { if (!this.data.editing) this._readScroll = event.scrollTop; },
  onResize: function () { this.measureEditorDock(); },
  onReadingChange: function () { this.measureEditorDock(); },
  measureEditorDock: function () {
    if (!this.data.editing || !this.createSelectorQuery) return;
    this.createSelectorQuery().select('.submit-actions').boundingClientRect(rect => { if (rect && this.data.editing && !this._unloaded) this.setData({ editDockStyle: 'padding-bottom:' + (rect.height + 24) + 'px;' }); }).exec();
  },
  revalidateEditor: function () {
    const revision = this._editorRevision;
    this.setData({ permissionChecking: true });
    return app.getPersonDetail(this.data.personId, { force: true }).then(data => {
      if (!this.editorCurrent(revision)) return;
      if (!['admin', 'member'].includes(data.currentRole) || data.person.familyId !== this.data.familyId) { this.discardEditor(); this.setData({ loading: false, person: null, relatives: [], error: '资料权限已变化，请返回家谱重新进入。' }); return; }
      this.setData({ currentRole: data.currentRole, canEdit: true, isAdmin: data.currentRole === 'admin', permissionChecking: false, permissionError: false, saveError: '' });
    }).catch(error => {
      if (!this.editorCurrent(revision)) return;
      if (['NO_PERMISSION', 'NO_FAMILY_ACCESS', 'FAMILY_ARCHIVED', 'FAMILY_NOT_FOUND', 'PERSON_NOT_FOUND', 'NOT_FAMILY_MEMBER', 'ACCOUNT_SESSION_CHANGED', 'ACCOUNT_UNAVAILABLE', 'ACCOUNT_PENDING_DELETE', 'UNAUTHORIZED'].includes(error.code)) { this.discardEditor(); this.setData({ person: null, relatives: [], loading: false, error: api.userMessage(error, '资料已不可访问，请返回家谱') }); }
      else this.setData({ permissionChecking: false, saveError: '暂时无法确认编辑权限，请重试', permissionError: true });
    });
  },
  openContributions: function () { const person = this.data.person; if (person) contributionEntry.open(person.familyId, person._id); },
  onPullDownRefresh: function () {
    if (this.data.editing) { wx.stopPullDownRefresh(); return Promise.resolve(); }
    return this.loadPerson({ force: true }).then(function () { wx.stopPullDownRefresh(); });
  },
  setReadPerson: function (source) {
    const person = personGender.decorate(Object.assign({}, personProfile.project(source), source, {
      initial: Array.from(source.name || '家')[0], lifeText: source.lifeStatus === 'living' ? '健在' : source.lifeStatus === 'deceased' ? '已故' : '未填写',
      birthDateText: personDate.display(source, 'birth'), deathDateText: personDate.display(source, 'death')
    }));
    person.sourceDescription = personProfile.sourceText(person);
    for (const key of ['birthLocation', 'deathLocation', 'burialPlace', 'currentResidence']) person[key] = personProfile.addressText(person[key]);
    if (!person.avatar && this.data.person && this.data.person.avatarAssetId === person.avatarAssetId) person.avatar = this.data.person.avatar || '';
    this.setData({ person, nameRows: personProfile.rows(person, ['courtesyName', 'artNames', 'genealogyName', 'aliases', 'generationCharacter']) });
  },
  finishEditing: function (data) {
    if (!data.pending && data.person) this.setReadPerson(data.person);
    const resultText = data.pending ? '已提交管理员审核，审核通过后生效' : '资料已保存';
    this.discardEditor();
    this.setData({ resultText });
    if (wx.pageScrollTo) wx.pageScrollTo({ scrollTop: 0, duration: 0 });
    if (this.data.person) contributionEntry.load(this, this.data.person.familyId, this.data.personId, { force: true });
  },
  cancelEditing: function () {
    if (this.data.submitting || this.data.uploading || this.data.savingAvatar) return Promise.resolve();
    const revision = this._editorRevision;
    const leave = () => { if (!this.editorCurrent(revision)) return; this.discardEditor(); if (wx.pageScrollTo) wx.pageScrollTo({ scrollTop: this._readScroll || 0, duration: 0 }); };
    if (!this._hasUnsavedChanges) { leave(); return Promise.resolve(); }
    return wx.showModal({ title: '放弃未保存的修改？', content: '其他资料修改将不保存，已单独保存的头像不受影响。', confirmText: '放弃修改' }).then(result => { if (result.confirm) leave(); });
  },
  retryPermission: function () { this.setData({ permissionError: false }); return this.revalidateEditor().then(() => { this.applyPendingAddress(); if (this.data.editing) this.refreshFormState(); }); },
  draftAvatarError: function () { this.setData({ avatar: '', avatarError: '头像暂未加载，文字资料可继续编辑' }); },
  avatarError: function (event) {
    if (event.currentTarget.dataset.relative !== undefined) { const relatives = this.data.relatives.map(item => Object.assign({}, item, { person: Object.assign({}, item.person) })); const item = relatives[Number(event.currentTarget.dataset.relative)]; if (item) item.person.avatar = ''; this.setData({ relatives }); }
    else if (this.data.person) this.setData({ person: Object.assign({}, this.data.person, { avatar: '' }) });
  },
  openManagement: function () { if (this.data.isAdmin) return wx.showActionSheet({ itemList: ['删除成员'] }).then(result => { if (result.tapIndex === 0) return this.deletePerson(); }).catch(function () {}); },

  loadPerson: function (options) {
    if (!this.validSession() || this._unloaded) return Promise.resolve();
    const self = this;
    const revision = this._personRevision = (this._personRevision || 0) + 1;
    contributionEntry.cancel(this);
    this.setData({ loading: true, error: '', openRelationId: '' });
    return app.getPersonDetail(this.data.personId, options).then(function (data) {
      if (revision !== self._personRevision || !self.validSession() || self._unloaded) return;
      contributionEntry.load(self, data.person.familyId, data.person._id, options);
      self.setReadPerson(data.person);
      const person = self.data.person;
      const relatives = (data.relatives || []).map(function (item) {
        return Object.assign({}, item, {
          label: kinship.directRelationshipLabel(person, item.person || {}, item.role),
          initial: (item.person.name || '家').slice(0, 1),
          person: personGender.decorate(item.person)
        });
      });
      self.setData({
        loading: false,
        person: person,
        relatives: relatives,
        currentRole: data.currentRole,
        canEdit: data.currentRole === 'admin' || data.currentRole === 'member',
        isAdmin: data.currentRole === 'admin'
      });
      const assetIds = [person.avatarAssetId].concat(relatives.map(function (item) { return item.person.avatarAssetId; }));
      return api.getMediaUrls(assetIds).then(function (urls) {
        if (revision !== self._personRevision || !self.validSession() || self._unloaded) return;
        person.avatar = urls[person.avatarAssetId] || '';
        relatives.forEach(function (item) {
          item.person.avatar = urls[item.person.avatarAssetId] || '';
        });
        self.setData({ person: person, relatives: relatives });
      }).catch(function () { /* Portrait failure must not hide successful text. */ });
    }).catch(function (error) {
      if (revision !== self._personRevision || !self.validSession() || self._unloaded) return;
      self.setData({ loading: false, error: api.userMessage(error, '资料加载失败') });
    });
  },

  openRelative: function (event) {
    if (this._suppressRelationTapUntil && Date.now() < this._suppressRelationTapUntil) return;
    if (this.data.openRelationId) {
      this.setData({ openRelationId: '' });
      return;
    }
    wx.navigateTo({ url: '/pages/member-detail/index?id=' + event.currentTarget.dataset.id });
  },

  onRelationTouchStart: function (event) {
    if (this.data.elderMode) return;
    if (this.data.isDesktop || !this.data.isAdmin || this.data.removingRelationId) return;
    const touch = event.touches && event.touches[0];
    if (!touch) return;
    const relationId = event.currentTarget.dataset.relationId;
    this._relationTouch = {
      relationId: relationId,
      startX: touch.clientX,
      startY: touch.clientY,
      lastX: touch.clientX,
      lastY: touch.clientY,
      horizontal: null,
      wasOpen: this.data.openRelationId === relationId
    };
  },

  onRelationTouchMove: function (event) {
    const gesture = this._relationTouch;
    const touch = event.touches && event.touches[0];
    if (!gesture || !touch || event.currentTarget.dataset.relationId !== gesture.relationId) return;
    gesture.lastX = touch.clientX;
    gesture.lastY = touch.clientY;
    const deltaX = touch.clientX - gesture.startX;
    const deltaY = touch.clientY - gesture.startY;
    if (gesture.horizontal === null) {
      if (Math.max(Math.abs(deltaX), Math.abs(deltaY)) < 8) return;
      gesture.horizontal = Math.abs(deltaX) > Math.abs(deltaY) * 1.2;
    }
    if (!gesture.horizontal) return;
    this._suppressRelationTapUntil = Date.now() + 400;
    if (deltaX <= -24 && this.data.openRelationId !== gesture.relationId) {
      this.setData({ openRelationId: gesture.relationId });
    } else if (deltaX >= 24 && this.data.openRelationId === gesture.relationId) {
      this.setData({ openRelationId: '' });
    }
  },

  onRelationTouchEnd: function (event) {
    const gesture = this._relationTouch;
    if (!gesture || event.currentTarget.dataset.relationId !== gesture.relationId) return;
    const touch = event.changedTouches && event.changedTouches[0];
    const finalX = touch ? touch.clientX : gesture.lastX;
    const deltaX = finalX - gesture.startX;
    if (gesture.horizontal) {
      this._suppressRelationTapUntil = Date.now() + 400;
      if (deltaX <= -24) this.setData({ openRelationId: gesture.relationId });
      else if (deltaX >= 24) this.setData({ openRelationId: '' });
      else this.setData({ openRelationId: gesture.wasOpen ? gesture.relationId : '' });
    }
    this._relationTouch = null;
  },

  onRelationTouchCancel: function (event) {
    this.onRelationTouchEnd(event);
  },

  removeRelation: function (event) {
    if (!this.data.isAdmin || this.data.removingRelationId) return Promise.resolve(null);
    const self = this;
    const relationId = event.currentTarget.dataset.relationId;
    const relative = this.data.relatives.find(function (item) { return item.relationId === relationId; });
    if (!relative) return Promise.resolve(null);
    return wx.showModal({
      title: '移除这条关系？',
      content: '将移除“' + relative.person.name + '”与“' + this.data.person.name + '”之间的' + relative.label + '关系。只移除关系，不删除两位成员。',
      confirmText: '移除',
      confirmColor: '#B43D3D'
    }).then(function (result) {
      if (!result.confirm) return null;
      self.setData({ removingRelationId: relationId });
      return api.call('relation.remove', { relationId: relationId }).then(function (data) {
        if (!app.handleFamilyMutation && app.invalidateFamilyData) app.invalidateFamilyData(self.data.person.familyId);
        self.setData({ removingRelationId: '', openRelationId: '' });
        wx.showToast({ title: '关系已移除', icon: 'success' });
        return self.loadPerson().then(function () { return data; });
      }).catch(function (error) {
        self.setData({ removingRelationId: '' });
        if (error.code === 'RELATION_DISCONNECTS_GRAPH') {
          return wx.showModal({
            title: '无法移除关系',
            content: '移除后会使家谱关系断开，请先建立正确关系，再移除当前关系。',
            showCancel: false
          });
        }
        wx.showToast({ title: api.userMessage(error, '关系移除失败'), icon: 'none' });
        return null;
      });
    });
  },

  editPerson: function () {
    if (this.data.editing || !this.data.canEdit || this.data.permissionChecking) return Promise.resolve();
    this.setData({ permissionChecking: true });
    const revision = this._personRevision;
    return app.getPersonDetail(this.data.personId, { force: true }).then(data => {
      if (this._unloaded || !this.validSession() || revision !== this._personRevision) return;
      if (!['admin', 'member'].includes(data.currentRole)) { this.setData({ canEdit: false, isAdmin: false, currentRole: data.currentRole, permissionChecking: false }); wx.showToast({ title: '当前只能查看资料', icon: 'none' }); return; }
      this._personRevision = (this._personRevision || 0) + 1;
      this.setReadPerson(data.person);
      this.setData({ editing: true, currentRole: data.currentRole, permissionChecking: false, permissionError: false, resultText: '' }, () => this.measureEditorDock());
      if (wx.pageScrollTo) wx.pageScrollTo({ scrollTop: 0, duration: 0 });
      return this.loadDraft(data);
    }).catch(error => { if (!this._unloaded && this.validSession()) { this.setData({ permissionChecking: false }); wx.showToast({ title: api.userMessage(error, '暂时无法编辑，请重试'), icon: 'none' }); } });
  },

  addRelative: function () {
    const person = this.data.person;
    if (!person || !this.data.canEdit) return;
    const types = ['father', 'mother', 'spouse', 'son', 'daughter', 'sibling'];
    wx.showActionSheet({ itemList: ['父亲', '母亲', '伴侣', '儿子', '女儿', '兄弟姐妹'] }).then(function (result) {
      const relationType = types[result.tapIndex];
      if (!relationType) return;
      wx.navigateTo({
        url: '/pages/add-member/index?familyId=' + person.familyId + '&anchorId=' + person._id + '&anchorName=' + encodeURIComponent(person.name) + '&relationType=' + relationType
      });
    }).catch(function () {});
  },

  reportAvatar: function () {
    const person = this.data.person;
    if (!person || !person.avatarAssetId) return;
    wx.navigateTo({
      url: '/pages/report/index?familyId=' + person.familyId + '&targetType=media&targetId=' + person.avatarAssetId + '&targetName=' + encodeURIComponent(person.name + '的头像')
    });
  },

  viewFromPerson: function () {
    const person = this.data.person;
    const family = (app.globalData.familyList || []).find(function (item) {
      return person && item._id === person.familyId;
    }) || app.getCurrentFamily();
    if (!family) return;
    app.openPerspective(family, this.data.personId);
    wx.switchTab({ url: '/pages/tree/index' });
  },

  deletePerson: function () {
    const self = this;
    wx.showModal({
      title: '删除这位成员？',
      content: '相关关系会一起从家谱中移除。此操作会被记录，当前不能在小程序内恢复。',
      confirmText: '删除',
      confirmColor: '#B43D3D'
    }).then(function (result) {
      if (!result.confirm) return null;
      return api.call('person.delete', { personId: self.data.personId });
    }).then(function (data) {
      if (!data) return;
      if (!app.handleFamilyMutation && app.invalidateFamilyData) app.invalidateFamilyData(self.data.person.familyId);
      wx.showToast({ title: '成员已删除', icon: 'success' });
      setTimeout(function () { wx.navigateBack(); }, 600);
    }).catch(function (error) {
      wx.showToast({ title: api.userMessage(error, '删除失败'), icon: 'none' });
    });
  }
})));
