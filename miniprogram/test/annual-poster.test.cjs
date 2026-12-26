const { test } = require('node:test');
const assert = require('node:assert/strict');
const { THEMES, themeFor, drawLandscape } = require('../pages/annual/utils/annual-art');
const { drawAnnualPoster, seedFor, WIDTH, HEIGHT, COVER_HEIGHT } = require('../pages/annual/utils/annual-poster');
const { CODE_PATH } = require('../utils/share-code');

const codeImage = { src: CODE_PATH };
const record = {
  style: 'annual', user: { nickname: '小冬' },
  usage: { year: 2026, from: '2026-01-01', to: '2026-12-26', reported_days: 198,
    summary: { tokens: 258000000, requests: 12345, active_days: 123 },
    timezone: 'Asia/Shanghai', token_basis: 'upstream_total' },
};

// Approximate glyph widths in em so a font change is reflected in measureText.
function canvas() {
  const texts = [], images = [], rectangles = [], gradients = [];
  const ctx = {
    save() {}, restore() {}, beginPath() {}, closePath() {}, clip() {}, rect() {}, arc() {},
    translate() {}, scale() {}, moveTo() {}, lineTo() {}, bezierCurveTo() {}, quadraticCurveTo() {},
    stroke() {}, strokeRect() {}, fill() {},
    createLinearGradient() {
      const stops = [];
      gradients.push(stops);
      return { addColorStop: (offset, color) => stops.push([offset, color]) };
    },
    fillRect(x, y, w, h) { rectangles.push({ x, y, w, h, color: typeof this.fillStyle === 'string' ? this.fillStyle : null }); },
    drawImage(image, x, y, w, h) { images.push({ image, x, y, w, h }); },
    measureText(s) {
      const size = Number(this.font.match(/([\d.]+)px/)[1]);
      const em = [...s].reduce((n, ch) => n + (/[ ,.-]/.test(ch) ? 0.28 : /[a-z0-9]/i.test(ch) ? 0.56 : 1), 0);
      return { width: Math.round(em * size * 64) / 64 };
    },
    fillText(s, x, y) {
      const { width } = this.measureText(s);
      const left = x - (this.textAlign === 'right' ? width : this.textAlign === 'center' ? width / 2 : 0);
      texts.push({ s, left, right: left + width, y });
    },
  };
  return { ctx, drawing: { texts, images, rectangles, gradients } };
}

function render(options) {
  const { ctx, drawing } = canvas();
  drawAnnualPoster(ctx, { record, codeImage, ...options });
  return drawing;
}

test('三种风景各有独立画面，同一快照重绘一致，未知主题回落到晴山', () => {
  assert.deepEqual(THEMES.map(t => t.id), ['dawn', 'night', 'rail']);
  assert.equal(themeFor('unknown').id, 'dawn');
  function art(theme, seed) {
    const { ctx, drawing } = canvas();
    drawLandscape(ctx, theme, seed);
    return drawing;
  }
  const seed = seedFor(record.usage);
  for (const { id, paper } of THEMES) {
    const scene = art(id, seed);
    assert.equal(scene.gradients[0][0][1], paper);
    assert.deepEqual(art(id, seed), scene);
    assert.notDeepEqual(art(id, seed + 1).rectangles, scene.rectangles);
  }
});

test('三个主题的封面和长图都使用同一份公开摘要和完整白底固定码', () => {
  assert.deepEqual([WIDTH, COVER_HEIGHT, HEIGHT], [1000, 800, 1400]);
  const avatarImage = { avatar: true };
  for (const { id, paper } of THEMES) for (const cover of [true, false]) {
    const h = cover ? COVER_HEIGHT : HEIGHT;
    const { texts, images, rectangles, gradients } = render({ theme: id, cover, avatarImage });
    const labels = texts.map(t => t.s);
    assert.deepEqual(rectangles[0], { x: 0, y: 0, w: WIDTH, h, color: paper });
    assert.equal(gradients[0][0][1], paper);
    for (const word of ['小冬', '2026', '2.58', '亿', '258,000,000 tokens · 含缓存'])
      assert.ok(labels.includes(word), word);
    assert.ok(labels.some(s => s.includes('活跃 123 天')));
    if (!cover) {
      assert.ok(labels.some(s => s.includes('12,345 次调用')));
      assert.ok(labels.some(s => s.includes('2026.01.01 — 12.26') && s.includes('已同步 198 天')));
    }
    assert.equal(images.length, 2);
    assert.equal(images[0].image, avatarImage);
    const qr = images[1];
    assert.equal(qr.image, codeImage);
    assert.equal(qr.w, qr.h);
    assert.ok(qr.w > 0 && qr.x > 0 && qr.x + qr.w < WIDTH && qr.y > 0 && qr.y + qr.h < h);
    assert.ok(rectangles.some(r => r.color === '#FFFFFF' && r.x < qr.x && r.y < qr.y &&
      r.x + r.w > qr.x + qr.w && r.y + r.h > qr.y + qr.h));
  }
});

test('长昵称可以缩略，最大年度用量和精确数字完整，文字不盖住固定码', () => {
  // The report protocol accepts up to 10^13 tokens and 10^7 requests per day.
  const large = {
    style: 'annual', user: { nickname: '🌕星球'.repeat(20) },
    usage: { ...record.usage, to: '2026-12-31', reported_days: 365,
      summary: { tokens: 365 * 1e13, requests: 365 * 1e7, active_days: 365 } },
  };
  for (const cover of [true, false]) {
    const { texts, images } = render({ record: large, cover });
    assert.equal(images.length, 1);
    const [qr] = images;
    assert.ok(texts.some(t => t.s === '🌕'));
    assert.ok(texts.some(t => t.s.startsWith('🌕星球') && t.s.endsWith('…')));
    assert.ok(texts.some(t => t.s === '3650.00'), texts.map(t => t.s).join(' / '));
    assert.ok(texts.some(t => t.s.includes('3,650,000,000,000,000 tokens')));
    if (!cover) assert.ok(texts.some(t => t.s.includes('3,650,000,000 次调用')));
    for (const t of texts) {
      assert.ok(t.left >= 0 && t.right <= WIDTH, t.s);
      if (t.y >= qr.y && t.y <= qr.y + qr.h) assert.ok(t.right < qr.x, t.s);
    }
  }
});

test('已同步的零用量可以出图，空昵称与缺少头像时使用默认署名和首字', () => {
  const zero = { style: 'annual', user: {}, usage: { ...record.usage, reported_days: 1,
    summary: { tokens: 0, requests: 0, active_days: 0 } } };
  const { texts, images } = render({ record: zero });
  const labels = texts.map(t => t.s);
  assert.ok(labels.includes('0 tokens · 含缓存'));
  assert.ok(labels.includes('AI 玩家') && labels.includes('A'));
  assert.deepEqual(images.map(i => i.image), [codeImage]);
});

test('隐私明细和内部标识不能改变公开图像；缺码、缺数据、非年度记录拒绝导出', () => {
  const enriched = { ...record, id: 'private-id', usage: { ...record.usage, snapshot: 'private-snapshot',
    first_active: '2026-02-03', half_day: '2026-08-08', peak: { day: '2026-09-09', tokens: 123456 },
    top_tools: [{ name: '私人工具', tokens: 100 }], top_models: [{ name: '私人模型', tokens: 100 }] } };
  for (const cover of [true, false]) {
    assert.deepEqual(render({ record: enriched, cover }), render({ cover }));
    assert.throws(() => render({ cover, codeImage: null }), /小程序码/);
    assert.throws(() => render({ cover, record: { ...record, style: 'weekly' } }), /年度/);
    assert.throws(() => render({ cover, record: { ...record, usage: { ...record.usage, reported_days: 0 } } }), /年度/);
  }
});

test('千亿、万亿和闰年上限为单位留足宽度，三个版本两种尺寸均保留完整数字', () => {
  for (const [tokens, value, unit] of [
    [100_000_000_000, '1000.00', '亿'], [999_999_999_999, '10000.00', '亿'],
    [1e12, '1.00', '万亿'], [12_345_678_987_654, '12.35', '万亿'], [366 * 1e13, '3660.00', '万亿'],
  ]) {
    const usage = { ...record.usage, summary: { tokens, requests: 366 * 1e7, active_days: 366 } };
    for (const cover of [true, false]) for (const theme of THEMES) {
      const { texts } = render({ theme: theme.id, cover, record: { ...record, usage } });
      const main = texts.find(t => t.s === value), suffix = texts.find(t => t.s === unit);
      assert.ok(main.right < suffix.left && suffix.right <= 936);
      const exact = texts.find(t => t.s === tokens.toLocaleString('en-US') + ' tokens · 含缓存');
      assert.ok(exact && exact.right <= 936);
      if (cover) assert.ok(exact.right < texts.find(t => t.s.startsWith('截至')).left);
    }
  }
});
