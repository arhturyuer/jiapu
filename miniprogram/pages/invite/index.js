const launchAd = require('../../utils/launch-ad');
const app = getApp();
const api = require('../../utils/api');

Page(launchAd.wrap({
  data: {
    token: '',
    loading: true,
    accepting: false,
    invalid: false,
    errorMessage: '',
    preview: null,
    roleText: '',
    viewText: '',
    actionText: '',
    isPerspective: false
  },

  onLoad: function (options) {
    let token = options.token || options.scene || '';
    try { token = decodeURIComponent(token); } catch (error) { token = ''; }
    this.setData({ token: token });
    if (!token) {
      this.setData({ loading: false, invalid: true, errorMessage: '家谱分享链接不完整' });
      return;
    }
    this.loadPreview();
  },

  loadPreview: function () {
    const self = this;
    api.call('invite.preview', { token: this.data.token }).then(function (data) {
      if (data.alreadyJoined) {
        self.enterFamily(data);
        return;
      }
      self.setData({
        loading: false,
        preview: data,
        roleText: '仅查看',
        viewText: data.viewMode === 'perspective'
          ? '从“' + data.viewPersonName + '”的视角查看'
          : '',
        actionText: '查看家谱',
        isPerspective: data.viewMode === 'perspective'
      });
    }).catch(function (error) {
      self.setData({ loading: false, invalid: true, errorMessage: api.userMessage(error, '家谱分享已失效') });
    });
  },

  enterFamily: function (data) {
    const family = data.family;
    if (!family || !family._id) return;
    if (data.viewMode === 'perspective' && data.viewPersonId) {
      app.openPerspective(family, data.viewPersonId);
    } else {
      app.openFullGraph(family);
    }
    wx.switchTab({ url: '/pages/tree/index' });
  },

  acceptInvite: function () {
    const self = this;
    if (this.data.accepting) return;
    this.setData({ accepting: true });
    app.ensureLogin().then(function () {
      return api.call('invite.accept', { token: self.data.token });
    }).then(function (data) {
      self.enterFamily(data);
    }).catch(function (error) {
      wx.showToast({ title: api.userMessage(error, '暂时无法查看家谱'), icon: 'none' });
    }).then(function () {
      self.setData({ accepting: false });
    });
  },

  goHome: function () {
    wx.switchTab({ url: '/pages/tree/index' });
  }
}));
