const { test } = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');
const path = require('node:path');

const id = 'abcd12'.repeat(4);
const now = Date.parse('2026-10-01T04:00:00Z');
const flush = () => new Promise(resolve => setImmediate(resolve));
const yearEvent = value => ({ detail: { value: String(value) } });
const themeEvent = theme => ({ currentTarget: { dataset: { theme } } });

function report(year = 2026, tokens = 258000000) {
  const reported = tokens !== null, active = tokens > 0;
  const day = active ? year + '-01-02' : null;
  return {
    year, current_year: 2026, years: [2026, 2025], from: year + '-01-01', to: year + (year === 2026 ? '-10-01' : '-12-31'),
    snapshot: (year === 2026 ? 'a' : 'b').repeat(64), reported_days: Number(reported),
    summary: { tokens, requests: active ? 15 : reported ? 0 : null, active_days: Number(active) },
    first_active: day, last_active: day, half_day: day, peak: active ? { day, tokens } : null,
    streak: active ? { days: 1, from: day, to: day } : null,
    months: Array.from({ length: 12 }, (_, i) => ({
      month: i + 1, reported_days: Number(!i && reported), active_days: Number(!i && active),
      tokens: i ? null : tokens, future: year === 2026 && i >= 10,
    })),
    top_tools: active ? [{ name: '私人工具', tokens }] : [], top_models: active ? [{ name: '私人模型', tokens }] : [],
  };
}

function card({ year, from, to, reported_days, summary } = report()) {
  return {
    id, style: 'annual', user: { nickname: '原作者' }, created_at: now, expires_at: now + 86400000,
    usage: { year, from, to, reported_days, summary, timezone: 'Asia/Shanghai', token_basis: 'upstream_total' },
  };
}

function fixture(options = {}, overrides = {}) {
  let page, epoch = 0;
  const reads = [], writes = [], shared = [], routes = [], privateAccess = [], menus = [];
  const user = { nickname: '我' };
  const login = async () => { privateAccess.push('login'); return user; };
  const api = {
    accountEpoch: () => epoch, accountState: () => '',
    peekMe: () => { privateAccess.push('profile'); return null; },
    peekAnnual: () => { privateAccess.push('annual'); return null; },
    ensureLogin: login, ensureSession: login,
    annual: async year => report(Number(year) || 2026),
    createAnnualShare: async data => card(report(data.year)),
    sharedRecord: async () => card(),
    ...overrides,
  };
  for (const [name, log] of [['annual', reads], ['createAnnualShare', writes], ['sharedRecord', shared]]) {
    const call = api[name];
    api[name] = (...args) => { log.push(args); return call(...args); };
  }
  const wx = {
    showShareMenu: () => menus.push('show'), hideShareMenu: () => menus.push('hide'), stopPullDownRefresh() {},
    navigateTo: ({ url }) => routes.push(url), redirectTo: ({ url }) => routes.push(url),
  };
  class Clock extends Date { static now() { return now; } }
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../pages/annual/annual.js'), 'utf8'), {
    Page: value => { page = value; }, wx, Date: Clock, setTimeout, clearTimeout,
    require(name) {
      if (name.endsWith('/api')) return api;
      if (name.endsWith('/flow')) return { enteredFromGroup: () => false };
      if (name.endsWith('/annual-images')) return { annualImages: () => ({ renderImages() {} }) };
      return require(path.resolve(__dirname, '../pages/annual', name));
    },
  });
  page.setData = (patch, done) => { Object.assign(page.data, patch); done?.(); };
  page.onLoad(options);
  return { page, wx, reads, writes, shared, routes, privateAccess, menus, changeAccount() { epoch++; } };
}

function safeFallback(page) {
  const outgoing = page.onShareAppMessage();
  assert.match(outgoing.path, /^\/pages\/(annual\/annual|index\/index)$/);
  assert.match(outgoing.imageUrl, /^\/assets\//);
  assert.doesNotMatch(JSON.stringify(outgoing), /原作者|私人|258000000|2\.58亿|snapshot/);
}

test('浏览私人年度回顾、翻页和展开信件均不创建公开记录，未生成卡片的转发不透露数据', async () => {
  const { page, reads, writes, menus } = fixture();
  await page.onShow();
  page.onReady();
  assert.equal(page.data.visitor, false);
  assert.equal(page.data.v.exact, '258,000,000');
  assert.equal(page.data.v.tools[0].name, '私人工具');
  assert.deepEqual(Array.from(page.data.slides, slide => slide.id), ['total', 'months', 'half', 'peak', 'kit', 'streak']);
  page.selectMonth({ currentTarget: { dataset: { index: 2 } } });
  assert.match(page.data.selected.caption, /没有同步/);
  page.selectMonth({ currentTarget: { dataset: { index: 11 } } });
  assert.match(page.data.selected.caption, /还没到/);
  page.turn({ detail: { current: 2 } });
  assert.equal(page.data.pageIndex, 2);
  page.toggleLetter();
  assert.equal(page.data.opened, true);
  page.switchDimension({ currentTarget: { dataset: { key: 'models' } } });
  assert.equal(page.data.dimension, 'models');
  page.turn({ detail: { current: page.data.slides.length - 1 } });
  await flush();
  assert.equal(reads.length, 1);
  assert.equal(writes.length, 0);
  assert.ok(!menus.includes('show'));
  safeFallback(page);
});

test('切年清除旧卡和翻页位置，只用所选年度快照制卡，换主题不重复创建', async () => {
  const { page, writes, menus } = fixture();
  await page.onShow();
  page.turn({ detail: { current: 2 } });
  page.toggleLetter();
  await page.makeCard();
  assert.equal(page.data.record.usage.year, 2026);
  assert.equal(menus.at(-1), 'show');
  page.backToStory();
  assert.equal(menus.at(-1), 'hide');
  await page.changeYear(yearEvent(1));
  assert.equal(page.data.v.year, 2025);
  assert.equal(page.data.pageIndex, 0);
  assert.equal(page.data.opened, false);
  assert.equal(page.data.record, null);
  safeFallback(page);
  await page.makeCard();
  assert.deepEqual({ ...writes[1][0] }, { year: 2025, year_snapshot: report(2025).snapshot });
  await page.selectTheme(themeEvent('rail'));
  assert.equal(page.data.theme, 'rail');
  assert.equal(writes.length, 2);
  const outgoing = page.onShareAppMessage();
  assert.equal(outgoing.path, '/pages/annual/annual?id=' + id + '&theme=rail');
  assert.match(outgoing.title, /2025/);
  assert.doesNotMatch(JSON.stringify(outgoing), /私人|snapshot/);
});

test('已同步零用量可制卡，完全没有同步的年份不展示假零、不创建分享', async () => {
  const zero = fixture({}, { annual: async () => report(2026, 0), createAnnualShare: async () => card(report(2026, 0)) });
  await zero.page.onShow();
  assert.equal(zero.page.data.v.exact, '0');
  assert.deepEqual(Array.from(zero.page.data.slides, slide => slide.id), ['total', 'months']);
  assert.match(zero.page.data.selected.caption, /0 tokens/);
  await zero.page.makeCard();
  assert.equal(zero.writes.length, 1);
  assert.match(zero.page.onShareAppMessage().title, /0 Tokens/);

  const empty = fixture({}, { annual: async () => report(2026, null) });
  await empty.page.onShow();
  assert.equal(empty.page.data.v.hasData, false);
  assert.equal(empty.page.data.v.exact, '');
  assert.equal(empty.page.data.slides.length, 0);
  await empty.page.makeCard();
  assert.equal(empty.writes.length, 0);
  safeFallback(empty.page);
});

test('快照冲突后只刷新原年份，用户核对并再次点击才用新快照制卡', async () => {
  const revised = { ...report(2025, 456), snapshot: 'c'.repeat(64) };
  const { page, reads, writes } = fixture({}, {
    annual: async (year, { force }) => force ? revised : report(year),
    createAnnualShare: async ({ year_snapshot }) => {
      if (year_snapshot !== revised.snapshot) throw Object.assign(new Error('记录有更新'), { statusCode: 409, code: 'YEAR_CHANGED' });
      return card(revised);
    },
  });
  await page.onShow();
  await page.changeYear(yearEvent(1));
  await page.makeCard();
  assert.equal(reads.length, 3);
  assert.equal(reads[2][0], 2025);
  assert.equal(reads[2][1].force, true);
  assert.equal(page.data.v.exact, '456');
  assert.equal(page.data.creating, false);
  assert.ok(page.data.notice);
  assert.equal(writes.length, 1);
  safeFallback(page);
  await page.makeCard();
  assert.deepEqual({ ...writes[1][0] }, { year: 2025, year_snapshot: revised.snapshot });
  assert.equal(page.data.record.usage.summary.tokens, 456);
});

test('重复点击只发一次制卡请求，离页或切换账号后迟到的卡片不可转发', async () => {
  for (const interrupt of [f => f.page.onHide(), f => f.changeAccount()]) {
    let finish;
    const f = fixture({}, { createAnnualShare: () => new Promise(resolve => { finish = resolve; }) });
    await f.page.onShow();
    const pending = f.page.makeCard();
    f.page.makeCard();
    assert.equal(f.writes.length, 1);
    safeFallback(f.page);
    interrupt(f);
    finish(card());
    await pending;
    assert.equal(f.page.data.record, null);
    assert.ok(!f.menus.includes('show'));
    safeFallback(f.page);
  }
});

test('制卡响应的年份或总量与本人回顾不一致时，不能转发这张卡', async () => {
  for (const mismatch of [report(2025), report(2026, 1)]) {
    const { page } = fixture({}, { createAnnualShare: async () => card(mismatch) });
    await page.onShow();
    await page.makeCard();
    assert.ok(page.data.notice);
    assert.equal(page.data.record, null);
    safeFallback(page);
  }
});

test('年卡生成后跨账号，转发立即回到通用入口，重新显示时仅请求新账号回顾', async () => {
  let data = report();
  const f = fixture({}, { annual: async () => data });
  await f.page.onShow();
  await f.page.makeCard();
  assert.equal(f.page.data.record.id, id);
  f.changeAccount();
  safeFallback(f.page);
  f.page.onHide();
  data = { ...report(2026, null), snapshot: 'd'.repeat(64) };
  await f.page.onShow();
  assert.equal(f.page.data.record, null);
  assert.equal(f.page.data.v.hasData, false);
  assert.equal(f.page.data.slides.length, 0);
  assert.equal(f.shared.length, 0);
});

test('无效链接、错类型、错 ID 不显示记录，也不回退到本人的年度数据', async () => {
  for (const [input, result] of [['invalid', card()], [id, { ...card(), style: 'daily' }], [id, { ...card(), id: 'b'.repeat(24) }]]) {
    const f = fixture({ id: input, theme: 'not-a-theme' }, { sharedRecord: async () => result });
    await f.page.onShow();
    assert.equal(f.shared.length, input === id ? 1 : 0);
    assert.equal(f.page.data.theme, 'dawn');
    assert.ok(f.page.data.error);
    assert.equal(f.page.data.record, null);
    assert.deepEqual([...f.privateAccess, ...f.reads, ...f.writes, ...f.routes], []);
    safeFallback(f.page);
  }
});

test('公开卡片匿名查看并保留作者，返回时重新验证，已撤销就不能继续转发', async () => {
  let revoked = false;
  const f = fixture({ id, theme: 'rail' }, {
    accountState: () => 'deleted',
    sharedRecord: async () => {
      if (revoked) throw Object.assign(new Error('分享已撤销'), { statusCode: 404 });
      return card();
    },
  });
  await f.page.onShow();
  assert.equal(f.page.data.visitor, true);
  assert.equal(f.page.data.v, null);
  assert.equal(f.page.data.card.tools.length, 0);
  assert.equal(f.page.data.card.months.length, 0);
  assert.equal(f.page.data.record.user.nickname, '原作者');
  await f.page.makeCard();
  const outgoing = f.page.onShareAppMessage();
  assert.match(outgoing.title, /原作者.*2026/);
  assert.equal(outgoing.path, '/pages/annual/annual?id=' + id + '&theme=rail');
  assert.equal(outgoing.imageUrl, '/assets/share-cover.png');
  f.page.onHide();
  revoked = true;
  await f.page.onShow();
  assert.ok(f.page.data.error);
  assert.equal(f.page.data.record, null);
  assert.equal(f.page.data.card, null);
  assert.equal(f.menus.at(-1), 'hide');
  safeFallback(f.page);
  assert.deepEqual(f.shared.map(([value]) => value), [id, id]);
  assert.deepEqual([...f.privateAccess, ...f.reads, ...f.writes, ...f.routes], []);
});

test('关闭链接只对作者开放，确认后清空所有样式并停止转发', async () => {
  const revoked = [];
  const revokeShare = async value => revoked.push(value);
  for (const visitor of [true, false]) {
    const { page, wx, menus } = fixture(visitor ? { id } : {}, { revokeShare });
    await page.onShow();
    if (!visitor) await page.makeCard();
    let modal;
    wx.showModal = data => { modal = data; };
    page.revoke();
    if (visitor) { assert.equal(modal, undefined); continue; }
    await modal.success({ confirm: false });
    assert.deepEqual(revoked, []);
    assert.equal(page.data.record.id, id);
    page._exports = { id, dawn: {}, rail: {} };
    page.revoke();
    await modal.success({ confirm: true });
    assert.deepEqual(revoked, [id]);
    assert.equal(page._exports, null);
    assert.equal(page.data.record, null);
    assert.equal(page.data.revoking, false);
    assert.equal(menus.at(-1), 'hide');
    safeFallback(page);
  }
});

test('关闭动效即时生效，年卡失效后转发只带入口', async () => {
  const { page, wx } = fixture();
  let off = false;
  wx.setStorageSync = (key, value) => { assert.equal(key, 'annual_motion_off'); off = value; };
  page.toggleMotion();
  assert.equal(page.data.motion, false);
  assert.equal(off, true);
  await page.onShow();
  await page.makeCard();
  page.data.record.expires_at = now;
  safeFallback(page);
});

test('兼容旧分享记录入口，年度记录不会被当成今日用量或显示 PK', async () => {
  let page, url;
  const wx = { hideShareMenu() {}, redirectTo: arg => { url = arg.url; } };
  const api = { sharedRecord: async () => card() };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../pages/record/record.js'), 'utf8'), {
    Page: value => { page = value; }, wx,
    require(name) {
      if (name.endsWith('/api')) return api;
      if (name.endsWith('/flow')) return { enteredFromGroup: () => false };
      return require(path.resolve(__dirname, '../pages/record', name));
    },
  });
  page.setData = patch => Object.assign(page.data, patch);
  page.onLoad({ id });
  await page.onShow();
  assert.equal(url, '/pages/annual/annual?id=' + id);
  assert.equal(page.data.record, null);
});

test('大数统一用万亿，车票可切换两种峰值，时钟按有效的当日上传记录显示', async () => {
  const usage = { ...report(2026, 1_234_567_890_123),
    latest_upload: { day: '2026-07-25', time: '23:58', basis: 'same_day_last_write' },
    request_peak: { day: '2026-03-10', requests: 9 },
  };
  const { page } = fixture({}, { annual: async () => usage });
  await page.onShow();
  assert.ok(page.data.slides.some(s => s.id === 'clock'));
  const v = page.data.v;
  assert.equal(v.clock.hour, 359);
  assert.equal(v.clock.minute, 348);
  assert.equal(v.clock.day, '7 月 25 日');
  assert.equal(v.amount.unit, '万亿');
  assert.equal(v.amount.value, '1.23');
  assert.equal(v.bestAmount.unit, '万亿');
  assert.equal(v.tools[0].amount.unit, '万亿');
  assert.equal(v.exact, '1,234,567,890,123');
  assert.equal(page.data.callSide, false);
  page.flipTicket();
  assert.equal(page.data.callSide, true);
  assert.equal(v.callDay, '3 月 10 日');
  assert.equal(v.callRatio, '60%');
  page.flipTicket();
  assert.equal(page.data.callSide, false);
  safeFallback(page);
});

test('只有请求时只展示调用峰值，不显示不可靠的时钟', async () => {
  const usage = report(2026, 0);
  usage.summary.requests = 5;
  usage.request_peak = { day: '2026-02-01', requests: 5 };
  usage.latest_upload = { day: '2026-02-01', time: '23:55', basis: 'source' };
  const { page } = fixture({}, { annual: async () => usage });
  await page.onShow();
  assert.equal(page.data.v.clock, null);
  assert.ok(!page.data.slides.some(s => s.id === 'clock'));
  assert.equal(page.data.callSide, true);
  page.flipTicket();
  assert.equal(page.data.callSide, true);
});
