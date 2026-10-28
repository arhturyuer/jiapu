const platformCapabilities = require('./platform-capabilities');
const api = require('./api');
const privacy = require('./privacy');
const formState = require('./form-state');
const formFocus = require('./form-focus');
const personGender = require('./person-gender');
const personDate = require('./person-date');

const personProfile = require('./person-profile');
const ADDRESS_FIELDS = ['birthLocation', 'deathLocation', 'burialPlace', 'currentResidence'];
function addressSummaries(data) { return Object.fromEntries(ADDRESS_FIELDS.map(key => [key, personProfile.addressText(data[key]) || '选择地点'])); }
const FORM_FIELDS = ['name', 'gender', 'birthDateInfo', 'deathDateInfo', 'birthPlace', 'bio', 'lifeStatus'].concat(personProfile.KEYS);

function dateFormValue(draft) {
  if (!draft || (!draft.year && !draft.month && !draft.day)) return '';
  const normalized = personDate.toInfo(draft);
  return normalized.error ? 'invalid:' + JSON.stringify(draft) : JSON.stringify(normalized.info);
}

function normalizedForm(data) {
  return Object.assign(Object.fromEntries(personProfile.DEFINITIONS.map(([key, , , multiple]) => [key, multiple ? JSON.stringify((data[key] || []).map(value => value.trim()).filter(Boolean)) : String(data[key] || '').trim()])), {
    name: String(data.name || '').trim(),
    gender: data.gender || 'unknown',
    birthDateInfo: dateFormValue(data.birthDraft),
    deathDateInfo: dateFormValue(data.deathDraft),
    birthPlace: String(data.birthPlace || '').trim(),
    bio: String(data.bio || '').trim(),
    lifeStatus: data.lifeStatus || 'unknown'
  });
}

function savedAvatarState(status) {
  if (status === 'approved') return { state: 'approved', text: '头像已保存并通过审核' };
  if (status === 'rejected' || status === 'deleted') return { state: 'rejected', text: '头像未通过，请重新选择' };
  if (status === 'pending' || status === 'review') return { state: 'pending', text: '头像已保存，审核通过后自动展示' };
  return { state: '', text: '' };
}

module.exports = function (app) { return {
  editorCurrent: function (revision) {
    const active = !this._unloaded && this.data.editing && revision === this._editorRevision;
    if (active && this.validSession && !this.validSession()) { this.discardEditor(); this.setData({ person: null, relatives: [], loading: false, error: '账户或环境已变化，请返回家谱重新进入。' }); return false; }
    return active;
  },
  rejectEditorAccess: function (error) {
    if (!['NO_PERMISSION', 'NO_FAMILY_ACCESS', 'PERSON_NOT_FOUND', 'FAMILY_NOT_FOUND', 'FAMILY_ARCHIVED', 'FAMILY_FROZEN', 'ACCOUNT_FROZEN', 'ACCOUNT_UNAVAILABLE', 'ACCOUNT_PENDING_DELETE', 'UNAUTHENTICATED'].includes(error && error.code)) return false;
    if (this.discardEditor) { this.discardEditor(); this.setData({ person: null, relatives: [], loading: false, error: api.userMessage(error, '资料权限已变化，请返回家谱重新进入。') }); }
    return true;
  },
  inputMultiple: function (event) {
    const { field, index } = event.currentTarget.dataset;
    if (!['artNames', 'aliases'].includes(field) || this.data.submitting || this.data.permissionChecking || this.data.permissionError) return;
    const values = (this.data[field] || []).slice(); values[Number(index)] = event.detail.value;
    this.setFormData({ [field]: values });
  },
  addMultiple: function (event) {
    const field = event.currentTarget.dataset.field;
    if (this.data.submitting || !['artNames', 'aliases'].includes(field) || this.data[field].length >= 10) return;
    this.setFormData({ [field]: this.data[field].concat('') });
    this.measureEditorDock();
  },
  removeMultiple: function (event) {
    const { field, index } = event.currentTarget.dataset;
    if (this.data.submitting || !['artNames', 'aliases'].includes(field)) return;
    this.setFormData({ [field]: this.data[field].filter((value, i) => i !== Number(index)) });
  },
  data: Object.assign(personProfile.project({}), {
    addressSummaries: addressSummaries({}),
    personId: '',
    familyId: '',
    loading: true,
    error: '',
    name: '',
    gender: 'unknown',
    canKeepUnknownGender: false,
    birthDraft: personDate.emptyDraft(),
    deathDraft: personDate.emptyDraft(),
    birthPlace: '',
    avatar: '',
    avatarAssetId: '',
    moderationStatus: '',
    avatarState: '',
    avatarStateText: '',
    avatarError: '',
    bio: '',
    lifeStatus: 'unknown',
    currentRole: 'viewer',
    uploading: false,
    savingAvatar: false,
    submitting: false,
    hasFormChanges: false,
    datePickerOpen: false,
    saveError: '',
    saveProblemId: '', fieldErrors: {}
  }),

  loadDraft: function (detail) {
    const revision = this._editorRevision = (this._editorRevision || 0) + 1;
    const self = this;
    formState.clearLeaveAlert(this);
    this.setData({ saveError: '', fieldErrors: {} });
    return (detail ? Promise.resolve(detail) : app.getPersonDetail(this.data.personId, { force: true })).then(function (data) {
      if (!self.editorCurrent(revision)) return;
      if (!['admin', 'member'].includes(data.currentRole)) throw Object.assign(new Error(), { code: 'NO_PERMISSION' });
      const person = data.person;
      const avatarAssetId = person.avatarAssetId || '';
      self.setData(Object.assign(personProfile.project(person), {
        loading: false,
        familyId: person.familyId || '',
        name: person.name || '',
        gender: person.gender || 'unknown',
        canKeepUnknownGender: !personGender.isKnown(person.gender),
        birthDraft: personDate.fromPerson(person, 'birth'),
        deathDraft: personDate.fromPerson(person, 'death'),
        birthPlace: person.birthPlace || '',
        avatar: '',
        avatarAssetId: avatarAssetId,
        moderationStatus: '',
        avatarState: '',
        avatarStateText: '',
        avatarError: '',
        bio: person.bio || '',
        sourceDescription: personProfile.sourceText(person),
        addressSummaries: addressSummaries(person),
        lifeStatus: person.lifeStatus || 'unknown',
        currentRole: data.currentRole,
        uploading: false,
        savingAvatar: false,
        saveError: '',
        saveProblemId: '',
        hasFormChanges: false
      }));
      self._initialForm = normalizedForm(self.data);
      const portraitRevision = self._portraitRevision || 0;
      return Promise.all([
        api.getMediaUrls([avatarAssetId]),
        api.getMediaStates([avatarAssetId])
      ]).then(function (results) {
        if (!self.editorCurrent(revision) || portraitRevision !== (self._portraitRevision || 0)) return;
        const urls = results[0];
        const states = results[1];
        const moderationStatus = states[avatarAssetId] || '';
        const presentation = savedAvatarState(moderationStatus);
        self.setData({
          avatar: urls[avatarAssetId] || '',
          moderationStatus: moderationStatus,
          avatarState: presentation.state,
          avatarStateText: presentation.text
        });
      }).catch(function () { if (self.editorCurrent(revision)) self.setData({ avatarError: '头像暂未加载，文字资料可继续编辑' }); });
    }).catch(function (error) {
      if (self.editorCurrent(revision)) self.showSaveError(error, '暂时无法编辑资料');
    });
  },

  refreshFormState: function () {
    if (!this._initialForm) return;
    const hasFormChanges = formState.changed(normalizedForm(this.data), this._initialForm, FORM_FIELDS);
    const hasUnsavedAvatar = this.data.uploading || this.data.savingAvatar || this.data.avatarState === 'failed';
    if (this.data.hasFormChanges !== hasFormChanges) this.setData({ hasFormChanges: hasFormChanges });
    formState.syncLeaveAlert(this, hasFormChanges || hasUnsavedAvatar, '当前资料或头像尚未保存，确定离开吗？');
  },

  setFormData: function (patch) {
    const self = this;
    if (this.data.submitting) return;
    this.setData(Object.assign({ saveError: '', saveProblemId: '', fieldErrors: {} }, patch, { addressSummaries: addressSummaries(Object.assign({}, this.data, patch)) }), function () { self.refreshFormState(); });
  },

  inputField: function (event) {
    const field = event.currentTarget.dataset.field;
    if (!FORM_FIELDS.includes(field) || ['birthDateInfo', 'deathDateInfo', 'gender', 'lifeStatus'].includes(field) || this.data.submitting || this.data.permissionChecking || this.data.permissionError) return;
    const data = {};
    data[field] = event.detail.value;
    this.setFormData(data);
  },

  chooseGender: function (event) {
    const gender = event.currentTarget.dataset.gender;
    if (this.data.submitting) return;
    if (!personGender.isKnown(gender) && !(gender === 'unknown' && this.data.canKeepUnknownGender)) return;
    this.setFormData({ gender: gender });
  },

  chooseLifeStatus: function (event) {
    const lifeStatus = event.currentTarget.dataset.status;
    if (this.data.submitting || !['living', 'deceased'].includes(lifeStatus)) return Promise.resolve();
    const apply = () => this.setFormData(Object.assign({ lifeStatus, deathDraft: lifeStatus === 'living' ? personDate.emptyDraft() : this.data.deathDraft }, lifeStatus !== 'deceased' ? { deathLocation: '', burialPlace: '' } : {}));
    if (lifeStatus !== 'deceased' && (this.data.deathLocation || this.data.burialPlace)) {
      const revision = this._editorRevision;
      return wx.showModal({ title: '清空离世及安葬地点？', content: '改为健在或未填写后，离世地点和安葬地将随本次保存清空。', confirmText: '确认修改' }).then(result => { if (result.confirm && this.editorCurrent(revision)) apply(); });
    }
    apply();
    return Promise.resolve();
  },

  openAddress: function (event) {
    const field = event.currentTarget.dataset.field;
    if (!ADDRESS_FIELDS.includes(field) || !this.data.editing || this._addressOpening || this.data.datePickerOpen || this.data.submitting || this.data.permissionChecking || this.data.permissionError || !this.editorCurrent(this._editorRevision)) return Promise.resolve();
    if (['deathLocation', 'burialPlace'].includes(field) && this.data.lifeStatus !== 'deceased') return Promise.resolve();
    const revision = this._editorRevision, original = this.data[field];
    this._addressOpening = true;
    return wx.navigateTo({
      url: '/pages/person-address/index',
      events: { 'address.cancel': () => { if (this._pendingAddress && this._pendingAddress.revision === revision) this._pendingAddress = null; }, 'address.confirm': result => {
        if (this.editorCurrent(revision) && result && typeof result.value === 'string') this._pendingAddress = { field, value: result.value, revision, original };
      } },
      success: result => {
        this._addressOpening = false;
        if (!this.editorCurrent(revision)) return;
        formState.clearLeaveAlert(this);
        result.eventChannel.emit('address.init', { label: personProfile.LABELS[field], value: original, limit: personProfile.DEFINITIONS.find(item => item[0] === field)[2], elder: this.data.elderMode });
      }
    }).catch(() => { this._addressOpening = false; if (this.editorCurrent(revision)) { this.refreshFormState(); wx.showToast({ title: '暂时无法打开地点，请重试', icon: 'none' }); } });
  },
  applyPendingAddress: function () {
    const pending = this._pendingAddress;
    if (!pending) return;
    if (!this.editorCurrent(pending.revision)) { this._pendingAddress = null; return; }
    if (this.data.permissionChecking || this.data.permissionError) return;
    this._pendingAddress = null;
    if (this.data[pending.field] !== pending.original) return;
    if (['deathLocation', 'burialPlace'].includes(pending.field) && this.data.lifeStatus !== 'deceased') return;
    this.setFormData({ [pending.field]: pending.value });
  },
  onBirthDateChange: function (event) { this.setFormData({ birthDraft: event.detail.value }); },
  onDeathDateChange: function (event) { this.setFormData({ deathDraft: event.detail.value }); },
  onDatePickerVisibilityChange: formFocus.datePickerVisibility,

  chooseAvatar: function () {
    const self = this;
    if (this.data.uploading || this.data.savingAvatar || this.data.submitting || this.data.permissionChecking || this.data.permissionError) return Promise.resolve();
    const revision = this._editorRevision;
    this._portraitRevision = (this._portraitRevision || 0) + 1;
    let selectedPath = '';
    return privacy.ensurePrivacyAuthorized().then(function () {
      if (!self.editorCurrent(revision)) return null;
      return platformCapabilities.chooseImage();
    }).then(function (result) {
      if (!self.editorCurrent(revision) || !result) return null;
      const file = result.tempFiles[0];
      selectedPath = file.tempFilePath;
      self.setData({
        avatar: selectedPath,
        uploading: true,
        avatarState: 'uploading',
        avatarStateText: '正在上传头像…',
        avatarError: ''
      }, function () { self.refreshFormState(); });
      return api.uploadImage(selectedPath, 'person-avatars', {
        familyId: self.data.familyId,
        kind: 'person_avatar',
        size: file.size || 0
      });
    }).then(function (media) {
      if (!media || !self.editorCurrent(revision)) return;
      self._pendingAvatarMedia = media;
      return self.saveUploadedAvatar(media);
    }).catch(function (error) {
      if (!self.editorCurrent(revision)) return;
      if (error && error.errMsg && error.errMsg.indexOf('cancel') >= 0) return;
      self.setData({
        avatar: selectedPath || self.data.avatar,
        uploading: false,
        savingAvatar: false,
        avatarState: 'failed',
        avatarStateText: '头像保存失败，点击重试',
        avatarError: api.userMessage(error, '头像保存失败')
      }, function () { self.refreshFormState(); });
      wx.showToast({ title: api.userMessage(error, '头像保存失败'), icon: 'none' });
    });
  },

  saveUploadedAvatar: function (media) {
    const self = this;
    const revision = this._editorRevision;
    if (!this.editorCurrent(revision)) return Promise.resolve();
    this.setData({
      avatar: media.previewUrl || this.data.avatar,
      avatarAssetId: media.assetId,
      moderationStatus: media.moderationStatus,
      uploading: false,
      savingAvatar: true,
      avatarState: 'saving',
      avatarStateText: '正在保存头像…',
      avatarError: ''
    }, function () { self.refreshFormState(); });
    return api.call('person.update', {
      personId: this.data.personId,
      data: { avatarAssetId: media.assetId }
    }).then(function (data) {
      if (!self.editorCurrent(revision)) return;
      if (self.data.person && !data.pending && data.person) self.setReadPerson(data.person);
      if (!app.handleFamilyMutation && !data.pending && data.person && app.applyPersonUpdate) app.applyPersonUpdate(self.data.familyId, data.person);
      if (data.pending && app.refreshPendingBadge) app.refreshPendingBadge({ force: true }).catch(function () {});
      self._pendingAvatarMedia = null;
      let presentation;
      if (data.pending) {
        presentation = {
          state: 'family-review',
          text: media.ready ? '头像已提交管理员确认' : '已提交管理员确认，内容审核中'
        };
      } else {
        presentation = savedAvatarState(media.moderationStatus);
      }
      self.setData({
        savingAvatar: false,
        avatarState: presentation.state,
        avatarStateText: presentation.text
      }, function () { self.refreshFormState(); });
      wx.showToast({
        title: data.pending ? '头像修改已提交管理员确认' : media.ready ? '头像已更新' : '头像已保存，等待审核',
        icon: data.pending || !media.ready ? 'none' : 'success'
      });
      return data;
    });
  },

  retryAvatarSave: function () {
    if (this.data.uploading || this.data.savingAvatar || this.data.submitting || this.data.permissionChecking || this.data.permissionError) return;
    if (this._pendingAvatarMedia) {
      const self = this;
      this.saveUploadedAvatar(this._pendingAvatarMedia).catch(function (error) {
        if (!self.editorCurrent(self._editorRevision)) return;
        self.setData({
          savingAvatar: false,
          avatarState: 'failed',
          avatarStateText: '头像保存失败，点击重试',
          avatarError: api.userMessage(error, '头像保存失败')
        }, function () { self.refreshFormState(); });
        wx.showToast({ title: api.userMessage(error, '头像保存失败'), icon: 'none' });
      });
      return;
    }
    this.chooseAvatar();
  },

  showSaveError: function (error, fallback, field) {
    const problem = api.userError(error, fallback);
    this.setData({ saveError: problem.message, saveProblemId: problem.problemId, fieldErrors: field ? { [field]: fallback || problem.message } : {} });
    if (field && wx.pageScrollTo) wx.pageScrollTo({ selector: '#field-' + field, duration: 0 });
    wx.showToast({ title: problem.message, icon: 'none' });
  },
  submit: function () {
    const self = this;
    const revision = this._editorRevision;
    if (!this.editorCurrent(revision) || this.data.permissionChecking || this.data.permissionError || !['admin', 'member'].includes(this.data.currentRole)) return Promise.resolve();
    try { personProfile.normalize(this.data, false); } catch (error) { this.showSaveError(error, error.message, error.field); return Promise.resolve(); }
    const current = normalizedForm(this.data);
    if (!current.name) {
      this.showSaveError(null, '姓名不能为空', 'name');
      return Promise.resolve();
    }
    const birth = personDate.toInfo(this.data.birthDraft);
    const death = personDate.toInfo(this.data.deathDraft);
    if (birth.error || (this.data.lifeStatus === 'deceased' && death.error)) {
      this.showSaveError(null, birth.error ? '出生时间：' + birth.error : '离世时间：' + death.error, birth.error ? 'birthDateInfo' : 'deathDateInfo');
      return Promise.resolve();
    }
    if (!this.data.hasFormChanges || this.data.submitting || this.data.uploading || this.data.savingAvatar) return Promise.resolve();
    const changes = {};
    FORM_FIELDS.forEach(function (field) {
      if ((current[field] || '') !== (self._initialForm[field] || '')) changes[field] = field === 'birthDateInfo' ? birth.info : field === 'deathDateInfo' ? (current.lifeStatus === 'living' ? null : death.info) : ['artNames', 'aliases'].includes(field) ? JSON.parse(current[field]) : current[field];
    });
    this.setData({ submitting: true, saveError: '', saveProblemId: '' });
    return api.call('person.update', {
      personId: this.data.personId,
      data: changes
    }).then(function (data) {
      if (!self.editorCurrent(revision)) return;
      if (!app.handleFamilyMutation && !data.pending && data.person && app.applyPersonUpdate) app.applyPersonUpdate(self.data.familyId, data.person);
      if (data.pending && app.refreshPendingBadge) app.refreshPendingBadge({ force: true }).catch(function () {});
      self._initialForm = current;
      self.setData({ submitting: false, hasFormChanges: false });
      formState.clearLeaveAlert(self);
      self.finishEditing(data);
      return data;
    }).catch(function (error) {
      if (!self.editorCurrent(revision)) return;
      if (self.rejectEditorAccess(error)) return;
      self.setData({ submitting: false });
      self.showSaveError(error, '暂时无法保存，请稍后重试');
    });
  }
}; };
