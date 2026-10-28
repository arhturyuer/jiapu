const launchAd = require('../../utils/launch-ad');
Page(launchAd.wrap({
  onLoad: function (options) {
    const id = options.id || '';
    if (!id) { wx.showModal({ title: '无法编辑', content: '缺少成员信息，请返回家谱重新选择。', showCancel: false }); return; }
    wx.redirectTo({ url: '/pages/member-detail/index?id=' + encodeURIComponent(id) + '&edit=1' });
  }
}));
