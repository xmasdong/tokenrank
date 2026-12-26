const test = require('node:test');
const assert = require('node:assert/strict');
const { annualImages } = require('../pages/annual/utils/annual-images');
const { milestoneSaving } = require('../utils/milestone-save');

const flush = () => new Promise(resolve => setImmediate(resolve));
function setup() {
  const exports = [], saves = [];
  const ctx = new Proxy({
    createLinearGradient: () => ({ addColorStop() {} }),
    measureText: s => ({ width: s.length * 18 }),
  }, { get: (target, key) => target[key] || (() => {}) });
  const canvas = {
    createImage: () => ({ set src(value) { this.onload(); } }),
    getContext: () => ctx,
  };
  const wx = {
    createSelectorQuery: () => ({
      in() { return this; }, select() { return this; }, fields() { return this; },
      exec(callback) { callback([{ node: canvas }]); },
    }),
    canvasToTempFilePath(options) { exports.push(options); },
    saveImageToPhotosAlbum({ filePath }) { saves.push(filePath); },
  };
  let epoch = 0;
  const api = { accountEpoch: () => epoch };
  const record = {
    id: 'a'.repeat(24), style: 'annual', user: { nickname: '作者' },
    usage: { from: '2026-01-01', to: '2026-12-26', year: 2026, reported_days: 2,
      summary: { tokens: 255000, active_days: 2, requests: 100 } },
  };
  const page = {
    ...annualImages(wx, api), ...milestoneSaving(wx, api),
    _epoch: 0, _socialVersion: 0, _socialVisible: true, _ready: true,
    data: { record, art: {}, theme: 'dawn', slides: [{ theme: 'dawn' }, { theme: 'night' }] },
    setData(update) { Object.assign(this.data, update); },
  };
  return { page, exports, saves, canvas, switchAccount() { epoch++; } };
}
test('切换样式时串行绘制，丢弃旧封面，复用新图，只有主动保存才访问相册', async () => {
  const { page, exports, saves, canvas } = setup();
  const first = page.renderImages();
  await flush();
  assert.equal(exports.length, 1);
  page._socialVersion++;
  page.data.theme = 'night';
  const next = page.renderImages();
  exports[0].success({ tempFilePath: 'old' });
  await first;
  await flush();
  assert.equal(page.data.socialCoverPath, undefined);
  exports[1].success({ tempFilePath: 'night-cover' });
  await flush();
  assert.equal(page.data.socialCoverPath, 'night-cover');
  exports[2].success({ tempFilePath: 'night-long' });
  await next;
  assert.deepEqual(exports.map(o => [o.destWidth, o.destHeight]), [[1000, 800], [1000, 800], [1000, 1400]]);
  assert.equal(canvas.width * canvas.height, 1);
  page.data.socialPosterPath = '';
  await page.renderImages();
  assert.equal(exports.length, 3);
  assert.equal(page.data.socialPosterPath, 'night-long');
  assert.deepEqual(saves, []);
  page.saveMilestoneImage();
  assert.deepEqual(saves, ['night-long']);
});

test('浏览只绘制插画，无需加载小程序码，切年后丢弃未完成的背景', async () => {
  const { page, exports, canvas } = setup();
  page.data.v = { ...page.data.record.usage, hasData: true };
  page.data.record = null;
  canvas.createImage = () => { throw new Error('不应该加载码图'); };
  const pending = page.renderImages();
  await flush();
  assert.equal(exports[0].destHeight, 608);
  exports[0].success({ tempFilePath: 'scene' });
  await flush();
  assert.equal(page.data.art.dawn, 'scene');
  page._socialVersion++;
  exports[1].success({ tempFilePath: 'stale' });
  await pending;
  assert.equal(page.data.art.night, undefined);
});

test('导出期间离页或切换账号不展示旧内容，小程序码缺失时不生成残缺海报', async () => {
  for (const action of [f => f.switchAccount(), f => { f.page._socialVisible = false; }]) {
    const fixture = setup();
    const pending = fixture.page.renderImages();
    await flush();
    action(fixture);
    fixture.exports[0].success({ tempFilePath: 'stale' });
    await pending;
    assert.equal(fixture.page.data.socialCoverPath, undefined);
    assert.equal(fixture.exports.length, 1);
  }
  const { page, exports, canvas } = setup();
  canvas.createImage = () => ({ set src(value) { this.onerror(); } });
  await page.renderImages();
  assert.ok(page.data.imageError);
  assert.equal(exports.length, 0);
});
