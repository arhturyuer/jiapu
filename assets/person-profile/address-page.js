const launchAd = require('../../utils/launch-ad');
const formState = require('../../utils/form-state');
const app = getApp();
function scope() {
  const global = app.globalData || {};
  return JSON.stringify([app._sessionVersion || 0, global.environment, global.env, global.user && global.user._id, global.accountState]);
}
Page(launchAd.wrap({
  data: { ready: false, label: '地点详情', value: '', limit: 100, error: '请从人物资料编辑页打开地点。', leaving: false, hasChanges: false },
  onLoad: function () {
    this._scope = scope();
    const channel = this.getOpenerEventChannel(); this._channel = channel;
    if (!channel || !channel.on) { this.setData({ error: '请从人物资料编辑页打开地点。' }); return; }
    this._init = data => {
      if (this._unloaded || this._scope !== scope() || typeof data.value !== 'string' || ![100, 200].includes(data.limit)) return;
      this._initial = data.value;
      this.setData({ ready: true, label: data.label, value: data.value, limit: data.limit, error: '' });
    };
    channel.on('address.init', this._init);
  },
  onShow: function () { this.checkSession(); },
  onUnload: function () { this._unloaded = true; formState.clearLeaveAlert(this); if (this._channel && this._channel.off) this._channel.off('address.init', this._init); },
  checkSession: function () {
    if (this._scope === scope()) return true;
    this.setData({ ready: false, value: '', hasChanges: false, error: '账户已变化，请返回人物资料重新进入。' });
    formState.clearLeaveAlert(this); return false;
  },
  changeAddress: function (event) {
    if (!this.data.ready || this.data.leaving || !this.checkSession()) return;
    const value = event.detail.value;
    const hasChanges = value !== this._initial;
    this.setData({ value, hasChanges, error: '' });
    formState.syncLeaveAlert(this, hasChanges, '地点尚未确认，确定放弃修改吗？');
  },
  confirm: function () {
    if (!this.data.ready || this.data.leaving || !this.checkSession()) return Promise.resolve();
    const value = this.data.hasChanges ? this.data.value.trim() : this._initial;
    if (value.length > this.data.limit) {
      this.setData({ error: this.data.label + '合计最多' + this.data.limit + '字，请缩短地区或详细地址。' });
      if (wx.pageScrollTo) wx.pageScrollTo({ selector: '#address-error', duration: 0 });
      return Promise.resolve();
    }
    return this.leave(value);
  },
  cancel: function () {
    if (this.data.leaving) return Promise.resolve();
    if (!this.data.hasChanges) return this.leave();
    return wx.showModal({ title: '放弃地点修改？', content: '人物表单中的原地点将保持不变。', confirmText: '放弃修改' }).then(result => { if (result.confirm && !this._unloaded) return this.leave(); });
  },
  leave: function (value) {
    this.setData({ leaving: true }); formState.clearLeaveAlert(this);
    if (this._channel) this._channel.emit(value === undefined ? 'address.cancel' : 'address.confirm', { value });
    return wx.navigateBack().catch(() => {
      if (this._unloaded) return;
      if (this._channel) this._channel.emit('address.cancel');
      this.setData({ leaving: false, error: '暂时无法返回，请重试。' });
      formState.syncLeaveAlert(this, this.data.hasChanges);
    });
  }
}));
