const launchAd = require('../../utils/launch-ad');
const app = getApp();
const api = require('../../utils/api');

Page(launchAd.wrap({
  data: {
    familyId: '',
    loading: true,
    error: '',
    family: null,
    isAdmin: false,
    archiving: false
  },

  onLoad: function (options) {
    const familyId = options.familyId || '';
    if (!familyId) {
      this.setData({ loading: false, error: '缺少家谱信息，请返回后重试。' });
      return;
    }
    this.setData({ familyId: familyId });
  },

  onShow: function () {
    this._visible = true;
    if (this.data.familyId) return this.loadPage();
  },

  onHide: function () { this._visible = false; this._revision = (this._revision || 0) + 1; },
  onUnload: function () { this.onHide(); },

  loadPage: function () {
    const self = this;
    const revision = this._revision = (this._revision || 0) + 1;
    this.setData({ loading: true, error: '' });
    return app.loadFamilyPages(true, { force: true }).then(function (listData) {
      const family = (listData.families || []).find(function (item) { return item._id === self.data.familyId; });
      if (revision !== self._revision || !self._visible) return;
      if (!family) throw new Error('你已无法访问这份家谱');
      self.setData({
        loading: false,
        family: family,
        isAdmin: family.currentRole === 'admin'
      });
    }).catch(function (error) {
      if (revision === self._revision && self._visible) self.setData({ loading: false, error: api.userMessage(error, '加载失败') });
    });
  },

  openFamilyProfile: function () { wx.navigateTo({ url: '/pages/family-profile/index?familyId=' + encodeURIComponent(this.data.familyId) }); },

  copyFamily: function () {
    wx.navigateTo({ url: '/pages/family-copy/index?familyId=' + encodeURIComponent(this.data.familyId) });
  },

  archiveFamily: function () {
    const self = this;
    if (this.data.archiving) return;
    wx.showModal({
      title: '将家谱移入回收站？',
      content: '归档后暂停访问，30 天内可以恢复，之后将永久删除。',
      confirmText: '确认移入',
      confirmColor: '#B43D3D'
    }).then(function (result) {
      if (!result.confirm) return null;
      if (self.data.archiving) return null;
      self.setData({ archiving: true });
      return api.call('family.archive', { familyId: self.data.familyId });
    }).then(function (data) {
      if (!data) return;
      app.invalidateFamilyData(self.data.familyId);
      self.setData({ family: Object.assign({}, self.data.family, { status: 'archived', purgeAt: data.purgeAt }) });
      app.setCurrentFamily(null);
      wx.showToast({ title: '已移入回收站', icon: 'none' });
    }).catch(function (error) {
      wx.showToast({ title: api.userMessage(error, '移入回收站失败'), icon: 'none' });
    }).then(function () {
      self.setData({ archiving: false });
    });
  },

  restoreFamily: function () {
    const self = this;
    api.call('family.restore', { familyId: this.data.familyId }).then(function () {
      app.invalidateFamilyData(self.data.familyId);
      wx.showToast({ title: '家谱已恢复', icon: 'success' });
      self.loadPage();
    }).catch(function (error) {
      wx.showToast({ title: api.userMessage(error, '恢复失败'), icon: 'none' });
    });
  },

  leaveFamily: function () {
    const self = this;
    wx.showModal({
      title: '退出这份家谱？',
      content: '退出后，需要有效的访问凭证才能再次查看这份家谱。',
      confirmText: '确认退出',
      confirmColor: '#B43D3D'
    }).then(function (result) {
      if (!result.confirm) return null;
      return api.call('membership.leave', { familyId: self.data.familyId });
    }).then(function (data) {
      if (!data) return;
      app.invalidateFamilyData(self.data.familyId);
      app.setCurrentFamily(null);
      wx.showToast({ title: '已退出家谱', icon: 'none' });
      setTimeout(function () { wx.reLaunch({ url: '/pages/tree/index' }); }, 500);
    }).catch(function (error) {
      const message = error.code === 'LAST_ADMIN' ? '请先将家谱移入回收站，再退出。' : api.userMessage(error, '退出失败');
      wx.showToast({ title: message, icon: 'none' });
    });
  }
}));
