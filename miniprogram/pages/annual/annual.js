const api = require('../../utils/api');
const flow = require('../../utils/flow');
const { integer } = require('../../utils/usage');
const { annualView, annualTitle } = require('../../utils/annual');
const { THEMES, themeFor } = require('../../utils/annual-art');
const { annualImages } = require('../../utils/annual-images');
const { milestoneSaving } = require('../../utils/milestone-save');

const validId = id => typeof id === 'string' && /^[0-9a-f]{24}$/.test(id);
const emptyImages = { socialPosterPath: '', socialCoverPath: '', imageError: '' };
const shareRoute = '/pages/annual/annual';

function chapters(v) {
  if (!v.hasData) return [];
  return [
    { id: 'total', name: '年度总量', theme: 'dawn' },
    { id: 'months', name: '每月足迹' },
    v.halfText && { id: 'half', name: '一封来信' },
    (v.peakAmount || v.callDay) && { id: 'peak', name: '峰值日车票', theme: 'rail' },
    (v.tools.length || v.models.length) && { id: 'kit', name: '同行伙伴' },
    v.clock && { id: 'clock', name: '同步时刻' },
    v.streakDays && { id: 'streak', name: '连续活跃', theme: 'night' },
  ].filter(Boolean);
}

function monthDetail(row) {
  if (!row) return null;
  const caption = row.state === 'future' ? '还没到这个月' : row.state === 'missing' ? '没有同步记录'
    : integer(row.tokens) + ' tokens · 活跃 ' + row.active_days + ' 天';
  return { month: row.month, caption };
}

Page({
  ...annualImages(wx, api),
  ...milestoneSaving(wx, api),
  data: {
    loading: true, error: '', notice: '', visitor: false, fromGroup: false,
    v: null, years: [], yearIndex: 0, slides: [], pageIndex: 0, opened: false, dimension: 'tools',
    callSide: false, marks: Array.from({ length: 12 }, (_, i) => i * 30),
    selected: null, motion: true, art: {}, themes: THEMES, theme: 'dawn',
    creating: false, revoking: false, record: null, card: null, saving: false, ...emptyImages,
  },
  onLoad(options = {}) {
    wx.hideShareMenu();
    this._request = this._socialVersion = 0;
    this._id = options.id;
    this.resize();
    this.setData({
      visitor: Object.prototype.hasOwnProperty.call(options, 'id'),
      theme: themeFor(options.theme).id,
      motion: !wx.getStorageSync?.('annual_motion_off') && !wx.getSystemSetting?.().reduceMotion,
    });
  },
  resize() {
    const { windowWidth = 375, windowHeight = 720 } = wx.getWindowInfo?.() || {};
    const width = Math.round(Math.min(windowWidth - 32, 414, Math.max(290, (windowHeight - 176) / 1.4)));
    this.setData({ width, height: Math.round(width * 1.4), unit: width / 100 });
  },
  onResize() { this.resize(); },
  onShow() {
    this._socialVisible = true;
    const epoch = api.accountEpoch();
    if (epoch !== this._epoch) {
      this._epoch = epoch;
      this._year = undefined;
      this._exports = null;
      this.setData({ v: null, years: [], record: null, card: null, art: {}, ...emptyImages });
    }
    this.setData({ fromGroup: this.data.visitor && flow.enteredFromGroup() });
    return this.load();
  },
  onReady() { this._ready = true; return this.renderImages(); },
  onHide() {
    this._socialVisible = false;
    this._request++;
    this._socialVersion++;
    this.setData({ creating: false, saving: false, revoking: false });
  },
  onUnload() { this.onHide(); this._exports = null; },
  onPullDownRefresh() {
    const refresh = this.data.revoking ? Promise.resolve() : this.load(true);
    return refresh.finally(() => wx.stopPullDownRefresh());
  },
  retry() { return this.load(true); },
  current(request) {
    return this._socialVisible && request === this._request && this._epoch === api.accountEpoch();
  },
  async load(force = false) {
    const request = ++this._request;
    this._socialVersion++;
    wx.hideShareMenu();
    const { visitor, record, v } = this.data;
    this.setData({ loading: true, error: '', notice: '', creating: false, record: null, card: null, ...emptyImages });
    try {
      // On return from the album or a share, check that the card hasn't been revoked.
      if (visitor || (record && !force)) {
        const id = visitor ? this._id : record.id;
        if (!validId(id)) throw new Error('年卡链接无效');
        const shared = await api.sharedRecord(id);
        if (this.current(request)) this.showCard(shared, id);
        return;
      }
      if (!api.peekMe()) await api.ensureLogin();
      if (!this.current(request)) return;
      const report = await api.annual(this._year, { force });
      if (!this.current(request)) return;
      if (!report?.snapshot || !Array.isArray(report.years)) throw new Error('年度回顾暂不可用');
      const next = annualView(report);
      const same = next.snapshot === v?.snapshot;
      const years = Array.from(new Set([...next.years, next.year])).sort((a, b) => b - a);
      const month = next.months.find(m => m.month === next.bestMonth) || next.months.find(m => m.reported_days);
      this.setData({
        v: next, years, yearIndex: years.indexOf(next.year), slides: chapters(next), loading: false,
        otherYear: years.find(y => y !== next.year && y !== next.current_year) || null,
        ...(!same ? {
          pageIndex: 0, opened: false, callSide: !next.peakAmount, art: {}, selected: monthDetail(month),
          dimension: next.tools.length ? 'tools' : 'models',
        } : {}),
      });
      this.renderImages();
    } catch (err) {
      if (this.current(request)) {
        this._exports = null;
        this.setData({ loading: false, error: !visitor && err.statusCode === 404 ? '年度回顾暂不可用，请稍后再试' : err.message || '暂时无法打开，请稍后再试' });
      }
    }
  },
  changeYear(e) {
    const year = this.data.years[Number(e.detail.value)];
    if (year && year !== this.data.v?.year) return this.openYear(year);
  },
  otherYear() { return this.openYear(this.data.otherYear); },
  openYear(year) {
    if (this.data.visitor || this.data.creating || this.data.record || !year) return;
    this._year = year;
    this._exports = null;
    return this.load();
  },
  toggleMotion() {
    this.setData({ motion: !this.data.motion });
    wx.setStorageSync?.('annual_motion_off', !this.data.motion);
  },
  turn(e) {
    const i = Number(e.detail.current);
    if (this.data.slides[i]) this.setData({ pageIndex: i });
  },
  previous() { this.setData({ pageIndex: Math.max(0, this.data.pageIndex - 1) }); },
  next() {
    if (this.data.pageIndex === this.data.slides.length - 1) return this.makeCard();
    this.setData({ pageIndex: this.data.pageIndex + 1 });
  },
  selectMonth(e) {
    const row = this.data.v.months[Number(e.currentTarget.dataset.index)];
    if (row) this.setData({ selected: monthDetail(row) });
  },
  flipTicket() {
    if (this.data.v?.peakAmount && this.data.v.callDay) this.setData({ callSide: !this.data.callSide });
  },
  toggleLetter() { this.setData({ opened: !this.data.opened }); },
  switchDimension(e) {
    const key = e.currentTarget.dataset.key;
    if (['tools', 'models'].includes(key) && this.data.v[key].length) this.setData({ dimension: key });
  },
  async makeCard() {
    const { v, creating, visitor, record, loading } = this.data;
    if (visitor || creating || record || loading || !v?.hasData || !this.current(this._request) || api.accountState()) return;
    const request = ++this._request;
    this.setData({ creating: true, notice: '' });
    try {
      const shared = await api.createAnnualShare({ year: v.year, year_snapshot: v.snapshot });
      if (!this.current(request)) return;
      if (shared?.usage?.year !== v.year || shared.usage.from !== v.from || shared.usage.to !== v.to ||
          shared.usage.reported_days !== v.reported_days ||
          ['tokens', 'requests', 'active_days'].some(key => shared.usage.summary?.[key] !== v.summary[key]))
        throw new Error('年卡与回顾不一致，请刷新后重试');
      this.showCard(shared, shared.id);
    } catch (err) {
      if (!this.current(request)) return;
      if (err.code === 'YEAR_CHANGED') {
        const refresh = this.load(true);
        this.setData({ notice: '用量有更新，请核对后再制作年卡' });
        return refresh;
      }
      this.setData({ notice: err.message || '年卡制作失败，请重试' });
    } finally {
      if (this.current(request)) this.setData({ creating: false });
    }
  },
  showCard(record, id) {
    const card = annualView(record?.usage || {});
    if (!validId(id) || record?.id !== id || record.style !== 'annual' || !record.user ||
        record.expires_at <= Date.now() || !Number.isInteger(card.year) || !card.hasData)
      throw new Error('年卡链接无效');
    this._socialVersion++;
    this.setData({ record, card, loading: false, ...emptyImages });
    wx.showShareMenu({ menus: ['shareAppMessage'], withShareTicket: true });
    this.renderImages();
  },
  backToStory() {
    if (this.data.visitor) return;
    wx.hideShareMenu();
    this._socialVersion++;
    this.setData({ record: null, card: null, ...emptyImages });
    this.renderImages();
  },
  selectTheme(e) {
    const theme = themeFor(e.currentTarget.dataset.theme).id;
    if (!this.data.record || theme === this.data.theme) return;
    this._socialVersion++;
    this.setData({ theme, ...emptyImages });
    return this.renderImages();
  },
  revoke() {
    const { visitor, record, revoking } = this.data;
    const request = this._request;
    if (visitor || !record || revoking || !this.current(request)) return;
    wx.showModal({
      title: '关闭这张年卡的链接？',
      content: '三种样式共用一个链接。关闭后，已发出的链接将无法打开，已保存的图片不受影响。',
      success: async result => {
        if (!result.confirm || !this.current(request) || this.data.record?.id !== record.id) return;
        this.setData({ revoking: true });
        try {
          await api.revokeShare(record.id);
          if (!this.current(request)) return;
          this._exports = null;
          this.backToStory();
          this.setData({ notice: '这张年卡的链接已关闭' });
        } catch (err) {
          if (this.current(request)) wx.showToast({ title: err.message || '关闭失败，请重试', icon: 'none' });
        } finally {
          if (this.current(request)) this.setData({ revoking: false });
        }
      },
    });
  },
  preview() {
    const path = this.data.socialPosterPath;
    if (path) wx.previewImage({ urls: [path], current: path });
  },
  goConnect() { wx.navigateTo({ url: flow.connectUrl() }); },
  goMine() { wx.navigateTo({ url: api.accountState() ? '/pages/account/account' : shareRoute }); },
  goGroup() { wx.navigateTo({ url: api.accountState() ? '/pages/account/account' : '/pages/group/group?enter=1' }); },
  onShareAppMessage() {
    const { record, theme, socialCoverPath } = this.data;
    const imageUrl = '/assets/share-cover.png';
    if (!record || this.data.revoking || record.expires_at <= Date.now() || !this.current(this._request)) return { title: '年度 Token 回顾', path: shareRoute, imageUrl };
    return { title: annualTitle(record), path: shareRoute + '?id=' + record.id + '&theme=' + theme, imageUrl: socialCoverPath || imageUrl };
  },
});
