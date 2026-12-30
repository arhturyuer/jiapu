const familyStart = require('../../utils/family-start');
const environmentConfig = require('../../config/env');
const contributionEntry = require('../../utils/contribution-entry');
const navigationPage = require('../../utils/navigation-page');
const launchAd = require('../../utils/launch-ad');
const app = getApp();
const api = require('../../utils/api');
const format = require('../../utils/format');
const shareCard = require('../../utils/share-card');
const adAccess = require('../../utils/ad-access');
const membershipDisplay = require('../../utils/membership-display');

function splitFamilies(items) {
  const active = [];
  const archived = [];
  (items || []).forEach(function (item) {
    if (item.status === 'archived') archived.push(Object.assign({}, item, {
      archiveStatusText: item.currentRole === 'admin'
        ? ('你可在 ' + format.dateText(item.purgeAt) + ' 前恢复')
        : '仅管理员可恢复'
    }));
    else if (item.status === 'active') active.push(item);
  });
  return { active: active, archived: archived };
}

function reconcileCurrentFamily(families) {
  const current = app.getCurrentFamily();
  const matched = current && families.find(function (item) { return item._id === current._id; });
  const next = matched || families[0] || null;
  app.globalData.familyList = families;
  app.setCurrentFamily(next);
  return next;
}

Page(launchAd.wrap({
  onNavigationLayout: navigationPage.changed,
  data: {
    navigationHeight: 64,
    loading: true,
    familyList: [],
    archivedFamilies: [],
    currentFamily: null,
    currentRole: 'viewer',
    isAdmin: false,
    stats: { personCount: 0, relationCount: 0, completion: 0, pendingCount: 0 },
    pendingChanges: [],
    showFamilySheet: false,
    systemShareCard: shareCard.create({ kind: 'discovery' }),
    membershipActive: false,
    membershipTierText: '免费版',
    adUnitId: '',
    adLoaded: false, adFamilyId: '', adVersion: 0,
    adVisible: false
  },

  onShow: function () {
    this._adPageHidden = false;
    adAccess.hide(this, false);
    return this.loadDashboard({ refreshDashboard: true });
  },
  onHide: function () { this._loadRequestId = (this._loadRequestId || 0) + 1; this._adPageHidden = true; adAccess.hide(this, false); },
  onUnload: function () { this._unloaded = true; this._loadRequestId = (this._loadRequestId || 0) + 1; this._adPageHidden = true; adAccess.hide(this, false); },

  openContributions: function () { contributionEntry.open(this.data.currentFamily && this.data.currentFamily._id); },

  onPullDownRefresh: function () {
    if (app.invalidateMembershipStatus) app.invalidateMembershipStatus(this.data.currentFamily && this.data.currentFamily._id);
    this.loadDashboard({ force: true }).then(function () { wx.stopPullDownRefresh(); });
  },

  loadDashboard: function (options) {
    const self = this;
    const config = options || {};
    adAccess.hide(this, false);
    const requestId = this._loadRequestId = (this._loadRequestId || 0) + 1;
    const hasContent = this._hasLoaded && !this.data.loading;
    const currentFamily = app.getCurrentFamily();
    const displayedFamilyId = this.data.currentFamily && this.data.currentFamily._id;
    const currentFamilyId = currentFamily && currentFamily._id;
    const sameFamily = displayedFamilyId === currentFamilyId;
    if (!config.force && !config.refreshDashboard && hasContent && sameFamily && app.isCacheFresh('familyPages', true) && (!currentFamily || app.isCacheFresh('dashboard', currentFamily._id))) {
      return adAccess.refresh(this, app, 'family', currentFamily);
    }
    if (!hasContent) this.setData({ loading: true });
    return app.ensureLogin().then(function () {
      if (app.globalData.accountState === 'pending_delete') return { families: [] };
      return app.loadFamilyPages(true, config);
    }).then(function (listData) {
      if (requestId !== self._loadRequestId) return null;
      if (!listData) return null;
      const grouped = splitFamilies(listData.families || []);
      const family = reconcileCurrentFamily(grouped.active);
      self.setData({
        familyList: grouped.active,
        archivedFamilies: grouped.archived,
        currentFamily: family,
        currentRole: family ? family.currentRole : 'viewer',
        isAdmin: Boolean(family && family.currentRole === 'admin'),
        loading: false
      });
      if (!family) {
        self.setData({
          currentRole: 'viewer',
          isAdmin: false,
          stats: { personCount: 0, relationCount: 0, completion: 0, pendingCount: 0 },
          pendingChanges: [],
          showFamilySheet: false,
          membershipActive: false,
          membershipTierText: '免费版',
          adVisible: false
        });
        self._hasLoaded = true;
        return null;
      }
      return app.getDashboard(family._id, { force: Boolean(config.force || config.refreshDashboard) });
    }).then(function (data) {
      if (requestId !== self._loadRequestId) return;
      if (!data) return;
      const membershipPresentation = membershipDisplay.fromFamily(data.family, data.membershipStatus && data.membershipStatus.effectiveMembership);
      self.setData({
        loading: false,
        currentFamily: data.family,
        currentRole: data.family.currentRole,
        isAdmin: data.family.currentRole === 'admin',
        stats: data.stats,
        pendingChanges: data.pendingChanges || [],
        membershipActive: membershipPresentation.active,
        membershipTierText: membershipPresentation.tierText,
        adVisible: false
      });
      shareCard.createAndRender(self, 'members-share-card', { kind: 'discovery' }).then(function (card) {
        self.setData({ systemShareCard: card });
      });
      app.setCurrentFamily(data.family);
      if (app.seedFamilyStatus) app.seedFamilyStatus(data.family._id, data);
      else if (app.setPendingBadgeCount) app.setPendingBadgeCount(data.family._id, data.family.currentRole === 'viewer' ? 0 : data.stats.pendingCount);
      self._hasLoaded = true;
      return adAccess.refresh(self, app, 'family', data.family);
    }).catch(function (error) {
      if (requestId !== self._loadRequestId) return;
      if (!hasContent) {
        self.setData({ loading: false });
        wx.showToast({ title: api.userMessage(error, '家庭信息加载失败'), icon: 'none' });
      } else console.warn('后台刷新家庭看板失败，保留当前内容', error);
    });
  },

  createFamily: function (event) {
    this.closeFamilySheet();
    wx.navigateTo({ url: familyStart.startUrl(event) });
  },

  openExamples: function () { wx.navigateTo({ url: '/pages/examples/index' }); },

  openFamilySheet: function () { this.setData({ showFamilySheet: true }); },
  closeFamilySheet: function () { this.setData({ showFamilySheet: false }); },

  switchFamily: function (event) {
    const familyId = event.currentTarget.dataset.id;
    const family = this.data.familyList.find(function (item) { return item._id === familyId; });
    if (!family) return;
    app.setCurrentFamily(family);
    wx.setStorageSync(environmentConfig.storageKey('youpu_pending_view', app.globalData && app.globalData.environment), { mode: 'full', personId: '' });
    this.setData({ currentFamily: family, currentRole: family.currentRole, isAdmin: family.currentRole === 'admin', showFamilySheet: false });
    this.loadDashboard();
  },

  openArchivedFamily: function (event) {
    wx.navigateTo({ url: '/pages/family-manage/index?familyId=' + event.currentTarget.dataset.id });
  },

  openPersonList: function () {
    if (!this.data.currentFamily) return;
    wx.navigateTo({ url: '/pages/person-list/index?familyId=' + this.data.currentFamily._id });
  },

  openGraph: function () {
    app.openFullGraph(this.data.currentFamily);
    wx.switchTab({ url: '/pages/tree/index' });
  },

  openDisplaySettings: function () {
    if (!this.data.currentFamily) return;
    wx.navigateTo({ url: '/pages/display-settings/index?familyId=' + encodeURIComponent(this.data.currentFamily._id) });
  },

  openPendingChanges: function () {
    if (!this.data.currentFamily) return;
    wx.navigateTo({ url: '/pages/change-list/index?familyId=' + this.data.currentFamily._id });
  },

  openFamilyProfile: function () {
    if (!this.data.currentFamily) return;
    wx.navigateTo({ url: '/pages/family-profile/index?familyId=' + encodeURIComponent(this.data.currentFamily._id) });
  },

  openFamilyImport: function () {
    const family = this.data.currentFamily;
    if (family && family.currentRole === 'admin' && family.status === 'active') {
      wx.navigateTo({ url: '/pages/family-import/index?familyId=' + encodeURIComponent(family._id) });
    }
  },

  openFamilyManage: function () {
    if (!this.data.currentFamily) return;
    wx.navigateTo({ url: '/pages/family-manage/index?familyId=' + this.data.currentFamily._id });
  },

  openMembership: function () { if (this.data.currentFamily) wx.navigateTo({ url: '/pages/membership/index?familyId=' + this.data.currentFamily._id }); },
  openActivity: function () { if (this.data.currentFamily) wx.navigateTo({ url: '/pages/activity/index?familyId=' + this.data.currentFamily._id }); },
  openFamilyBackup: function () { if (this.data.currentFamily) wx.navigateTo({ url: '/pages/family-backup/index?familyId=' + this.data.currentFamily._id }); },
  hideAd: function (event) { adAccess.error(this, false, event); },
  showAd: function (event) { adAccess.loaded(this, false, event); },
  openAdMembership: function () { adAccess.openMembership(this, app, false); },

  reviewChange: function (event) {
    const self = this;
    const requestId = event.currentTarget.dataset.id;
    const decision = event.currentTarget.dataset.decision;
    const title = decision === 'approve' ? '通过这项修改？' : '拒绝这项修改？';
    wx.showModal({
      title: title,
      content: decision === 'approve' ? '通过后会立即更新家谱。' : '拒绝后不会改变家谱内容。',
      confirmText: decision === 'approve' ? '通过' : '拒绝',
      confirmColor: decision === 'approve' ? '#245C4A' : '#B43D3D'
    }).then(function (result) {
      if (!result.confirm) return null;
      return api.call('change.review', { requestId: requestId, decision: decision });
    }).then(function (data) {
      if (!data) return;
      wx.showToast({ title: decision === 'approve' ? '已通过' : '已拒绝', icon: 'success' });
      const familyId = data.familyId || self.data.currentFamily && self.data.currentFamily._id;
      if (!app.handleFamilyMutation) {
        if (data.approved) app.invalidateFamilyData(familyId); else app.invalidateCache({ dashboard: familyId });
      }
      self.loadDashboard({ refreshDashboard: true });
    }).catch(function (error) {
      wx.showToast({ title: api.userMessage(error, '处理失败'), icon: 'none' });
    });
  },

  onShareAppMessage: function () {
    const discovery = this.data.systemShareCard || shareCard.create({ kind: 'discovery' });
    api.call('share.record', { stage: 'prepared', kind: 'discovery' }).catch(function () {});
    return {
      title: discovery.title,
      path: discovery.path,
      imageUrl: discovery.imageUrl,
      success: function () { api.call('share.record', { stage: 'sent', kind: 'discovery' }).catch(function () {}); }
    };
  },

  stopEvent: function () {}
}));
