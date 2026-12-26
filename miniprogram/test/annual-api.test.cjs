const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const source = file => fs.readFileSync(path.join(__dirname, '..', file), 'utf8');
const annualRoute = 'pages/annual/annual';

function fixture() {
  let now = Date.parse('2026-12-31T15:54:59Z');
  class Clock extends Date { static now() { return now; } }
  const calls = [], store = new Map([['session_token', 'test-session']]), module = { exports: {} };
  const wx = {
    getStorageSync: key => store.get(key), setStorageSync: (key, value) => store.set(key, value),
    removeStorageSync: key => store.delete(key), clearStorageSync: () => store.clear(),
    request: options => calls.push(options),
  };
  vm.runInNewContext(source('utils/api.js'), { module, wx, Date: Clock, require: id => require('../utils/' + path.basename(id)) });
  return { api: module.exports, calls, store, advance(ms) { now += ms; } };
}
function reply(call, data, statusCode = 200) { call.success({ statusCode, data }); }

test('默认北京时间年份与显式年份共用五分钟缓存，跨年清除旧缓存', async () => {
  const { api, calls, advance } = fixture();
  const first = api.annual(), duplicate = api.annual(2026);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, api.BASE_URL + '/api/my/annual?year=2026');
  assert.equal(calls[0].method, 'GET');
  assert.equal(calls[0].header.authorization, 'Bearer test-session');
  const report = { year: 2026, snapshot: 'initial', summary: { tokens: 0 } };
  reply(calls[0], report);
  assert.equal(await first, await duplicate);
  advance(299999);
  assert.equal(api.peekAnnual(), report);
  assert.equal(await api.annual('2026'), report);
  assert.equal(calls.length, 1);
  advance(1);
  assert.equal(api.peekAnnual(2026), null);
  const refresh = api.annual();
  reply(calls[1], report);
  await refresh;
  advance(1000);
  assert.equal(api.peekAnnual(2026), null);
  const next = api.annual();
  assert.equal(calls[2].url, api.BASE_URL + '/api/my/annual?year=2027');
  reply(calls[2], { year: 2027, snapshot: 'new-year' });
  assert.equal(await next, api.peekAnnual(2027));
});

test('不同年度独立读取，强制刷新后迟到的旧数据不覆盖新快照', async () => {
  const { api, calls } = fixture();
  const old = api.annual(2025), current = api.annual(), fresh = api.annual(2025, { force: true });
  reply(calls[2], { year: 2025, snapshot: 'fresh' });
  await fresh;
  reply(calls[0], { year: 2025, snapshot: 'old' });
  reply(calls[1], { year: 2026, snapshot: 'current' });
  await Promise.all([old, current]);
  assert.equal(api.peekAnnual(2025).snapshot, 'fresh');
  assert.equal(api.peekAnnual().snapshot, 'current');
});

test('年度卡只发年份与快照，按年度和快照合并请求，冲突不缓存', async () => {
  const { api, calls, store } = fixture();
  const data = { year: 2026, year_snapshot: 'a'.repeat(64) };
  const first = api.createAnnualShare({ ...data, summary: { tokens: 123 }, top_models: ['private'] });
  const duplicate = api.createAnnualShare({ ...data, year: '2026' });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, api.BASE_URL + '/api/my/annual/share');
  assert.equal(calls[0].method, 'POST');
  assert.equal(calls[0].header.authorization, 'Bearer test-session');
  assert.deepEqual({ ...calls[0].data }, data);
  reply(calls[0], { id: 'a'.repeat(24) });
  assert.equal(await first, await duplicate);
  assert.equal(await api.createAnnualShare(data), await first);
  const earlier = api.createAnnualShare({ ...data, year: 2025 });
  const updated = { ...data, year_snapshot: 'b'.repeat(64) };
  const changed = api.createAnnualShare(updated);
  assert.equal(calls.length, 3);
  reply(calls[1], { id: 'b'.repeat(24) });
  reply(calls[2], { code: 'YEAR_CHANGED', error: '请刷新' }, 409);
  await assert.rejects(changed, { statusCode: 409, code: 'YEAR_CHANGED' });
  assert.equal((await earlier).id, 'b'.repeat(24));
  const retry = api.createAnnualShare(updated);
  reply(calls[3], { id: 'c'.repeat(24) });
  assert.equal((await retry).id, 'c'.repeat(24));
  assert.deepEqual([...store], [['session_token', 'test-session']]);
});

test('注销清空年度回顾，迟到的分享响应不可复用', async () => {
  const { api, calls } = fixture();
  const read = api.annual();
  reply(calls[0], { year: 2026, snapshot: 'current' });
  await read;
  const share = api.createAnnualShare({ year: 2026, year_snapshot: 'current' });
  const deletion = api.deleteAccount();
  await new Promise(resolve => setImmediate(resolve));
  reply(calls[2], { deleted: true });
  await deletion;
  reply(calls[1], { id: 'a'.repeat(24) });
  await assert.rejects(share, { code: 'ACCOUNT_INACTIVE' });
  assert.equal(api.peekAnnual(), null);
  await assert.rejects(api.annual(), { code: 'ACCOUNT_INACTIVE' });
  assert.equal(calls.length, 3);
});

test('我的页面在用量加载前提供年度入口，不预读年度数据，注销状态先处理账号', async () => {
  const { pages, subPackages } = JSON.parse(source('app.json'));
  assert.ok(!pages.includes(annualRoute));
  assert.ok(subPackages.some(pkg => pkg.pages.some(page => pkg.root + '/' + page === annualRoute)));
  const template = source('pages/profile/profile.wxml');
  assert.match(template.split('wx:if="{{loading')[0], /bindtap="goAnnual"[\s\S]*年度 Token 回顾/);
  let page, state = '', annualReads = 0;
  const routes = [];
  const api = {
    accountState: () => state, peekMe: () => null, peekUsage: () => null, ensureSession: async () => {},
    myOverview: async () => ({ user: { last_report_at: null }, usage: null }),
    annual: () => annualReads++, peekAnnual: () => annualReads++,
  };
  vm.runInNewContext(source('pages/profile/profile.js'), {
    Page: value => { page = value; }, wx: { navigateTo: ({ url }) => routes.push(url) },
    require: id => id.endsWith('/api') ? api :
      id.endsWith('/flow') ? { connection: () => ({ hasReported: false }) } : require('../utils/' + path.basename(id)),
  });
  page.setData = update => Object.assign(page.data, update);
  page.goAnnual();
  await page.onShow();
  assert.equal(page.data.user.last_report_at, null);
  page.goAnnual();
  state = 'pending';
  page.goAnnual();
  assert.equal(annualReads, 0);
  assert.deepEqual(routes, ['/' + annualRoute, '/' + annualRoute, '/pages/account/account']);
});

test('只有带合法小写分享 ID 的年度页跳过启动提醒与账号跳转，私人入口不沿用上个页面的 ID', () => {
  const id = 'abc012'.repeat(4);
  let app, state = '', prompts = 0, redirects = 0;
  vm.runInNewContext(source('app.js'), {
    App: value => { app = value; }, getCurrentPages: () => [{ route: annualRoute, options: { id } }],
    wx: { reLaunch() { redirects++; } },
    require: name => name === './utils/api' ? { accountState: () => state, clearAvatarFiles() {} } : { arm() { prompts++; } },
  });
  for (state of ['', 'deleted', 'pending']) {
    prompts = redirects = 0;
    app.onShow({ path: annualRoute, query: { id } });
    app.onShow({ path: '/' + annualRoute, query: { id } });
    app.onShow();
    assert.equal(prompts + redirects, 0);
    for (const query of [undefined, {}, { id: '' }, { id: id.toUpperCase() }, { id: id.slice(1) }, { id: id + '0' }, { id: [id] }]) {
      prompts = redirects = 0;
      app.onShow({ path: annualRoute, query });
      assert.ok(state ? redirects === 1 && !prompts : prompts > 0 && !redirects);
    }
  }
});
