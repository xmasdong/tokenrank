import { test } from 'node:test';
import assert from 'node:assert/strict';
import worker from '../src/worker.js';
import { addDays } from '../src/history.js';
import { requestFixture } from './helpers/request-fixture.mjs';

const annual = '/api/my/annual', share = annual + '/share';
const payload = report => ({ year: report.year, year_snapshot: report.snapshot });

function fixture(t, instant = '2026-03-01T00:00:00+08:00') {
  let now = Date.parse(instant);
  t.mock.method(Date, 'now', () => now);
  const f = requestFixture(t, worker, { groups: 0, users: 2 });
  f.db.exec('DELETE FROM daily_totals');
  const insert = f.db.prepare(`INSERT INTO daily_totals
    (user_id,device_id,day,tokens,input_tokens,output_tokens,cache_read,cache_write,requests,models_json,tools_json,source_at,updated_at)
    VALUES(?,?,?,?,0,0,?,0,?,?,?,1,1)`);
  function day(date, tokens, { uid = 1, device = 'selected', requests = tokens ? 1 : 0, tools = [], models = [] } = {}) {
    insert.run(uid, device, date, tokens, tokens, requests, JSON.stringify(models), JSON.stringify(tools));
  }
  return { ...f, day, advance: ms => { now += ms; },
    count: () => f.db.prepare('SELECT COUNT(*) n FROM usage_shares').get().n };
}

test('年度范围按北京时间换年，默认本年，无记录、零上报和未来月份可区分', async t => {
  const f = fixture(t, '2025-12-31T15:59:59.999Z');
  f.day('2025-12-31', 0);
  f.day('2024-05-01', 12);
  const previous = (await f.req(annual)).data;
  assert.equal(previous.year, 2025);
  assert.equal(previous.to, '2025-12-31');
  assert.deepEqual(previous.summary, { tokens: 0, requests: 0, active_days: 0 });
  assert.equal(previous.reported_days, 1);
  assert.deepEqual(previous.months[11], { month: 12, tokens: 0, reported_days: 1, active_days: 0, future: false });
  for (const key of ['first_active', 'last_active', 'peak', 'streak', 'half_day']) assert.equal(previous[key], null);

  f.advance(1);
  const current = (await f.req(annual)).data;
  assert.deepEqual([current.year, current.current_year, current.from, current.to], [2026, 2026, '2026-01-01', '2026-01-01']);
  assert.deepEqual(current.years, [2026, 2025, 2024]);
  assert.equal(current.reported_days, 0);
  assert.deepEqual(current.summary, { tokens: null, requests: null, active_days: 0 });
  assert.equal(current.months.length, 12);
  assert.deepEqual(current.months[0], { month: 1, tokens: null, reported_days: 0, active_days: 0, future: false });
  assert.ok(current.months.slice(1).every(m => m.future && m.tokens === null && !m.reported_days));
  assert.equal(current.half_day, null);
  assert.deepEqual(current.top_tools, []);
  assert.deepEqual(current.top_models, []);
  const old = (await f.req(annual + '?year=2025')).data;
  assert.deepEqual([old.from, old.to], ['2025-01-01', '2025-12-31']);
  assert.ok(old.months.every(m => !m.future));
  assert.deepEqual((await f.req(annual + '?year=2000')).data.years, current.years);
});

test('年度回顾只查本人当前来源，含缓存总量不重复加，按日期截断，只读且一次批量查询', async t => {
  const f = fixture(t);
  f.day('2026-03-01', 701, { requests: 9, tools: [['A', 30]], models: [['X', 400]] });
  f.day('2026-03-02', 1000, { models: [['future', 1000]] });
  f.day('2027-01-01', 1000);
  f.day('2026-01-01', 2000, { uid: 2, tools: [['peer', 2000]] });
  f.day('2022-01-01', 2000, { uid: 2 });
  f.day('2026-02-01', 3000, { device: 'old', models: [['old-device', 3000]] });
  f.day('2023-01-01', 3000, { device: 'old' });
  f.day('2025-12-31', 999);
  f.db.exec('UPDATE users SET rank_hidden=1 WHERE id=1');
  const writes = f.db.prepare('SELECT total_changes() n').get().n;
  const batch = t.mock.method(f.env.DB, 'batch');
  const result = await f.req(annual + '?user_id=2');
  assert.equal(result.status, 200);
  assert.equal(result.queries, 4);
  assert.equal(batch.mock.callCount(), 1);
  const report = result.data;
  assert.deepEqual(report.years, [2026, 2025]);
  assert.equal(report.to, '2026-03-01');
  assert.deepEqual(report.summary, { tokens: 701, requests: 9, active_days: 1 });
  assert.deepEqual(report.top_tools, [{ name: 'A', tokens: 30 }]);
  assert.deepEqual(report.top_models, [{ name: 'X', tokens: 400 }]);
  assert.deepEqual(report.streak, { days: 1, from: report.to, to: report.to });
  assert.equal(report.months[2].tokens, 701);
  assert.equal(report.months[2].future, false);
  assert.equal(report.months[3].future, true);
  assert.match(report.snapshot, /^[a-f0-9]{64}$/);
  assert.doesNotMatch(JSON.stringify(report), /old-device|peer|user_id|device_id|openid|session|avatar|cost_json|daily/);
  assert.deepEqual((await f.req(annual + '?year=2026')).data, report);
  assert.equal(f.db.prepare('SELECT total_changes() n').get().n, writes);
});

test('闰日跨月连续活跃、请求活跃、缺报和实报零中断，最高日和最长连续并列取最早', async t => {
  const f = fixture(t);
  f.day('2023-12-31', 9999);
  f.day('2024-01-01', 0);
  f.day('2024-02-28', 0, { requests: 4 });
  f.day('2024-02-29', 5);
  f.day('2024-03-01', 5);
  f.day('2024-03-02', 0);
  f.day('2024-03-03', 3);
  f.day('2024-03-04', 2);
  f.day('2024-03-05', 1);
  f.day('2024-03-07', 4);
  f.day('2024-12-31', 0);
  f.day('2025-01-01', 9999);
  const r = (await f.req(annual + '?year=2024')).data;
  assert.deepEqual(r.summary, { tokens: 20, requests: 10, active_days: 7 });
  assert.equal(r.reported_days, 10);
  assert.equal(r.first_active, '2024-02-28');
  assert.equal(r.last_active, '2024-03-07');
  assert.equal(r.half_day, '2024-03-01'); // exactly half
  assert.deepEqual(r.peak, { day: '2024-02-29', tokens: 5 });
  assert.deepEqual(r.streak, { days: 3, from: '2024-02-28', to: '2024-03-01' });
  assert.deepEqual(r.months[1], { month: 2, tokens: 5, reported_days: 2, active_days: 2, future: false });
  assert.deepEqual(r.months[2], { month: 3, tokens: 15, reported_days: 6, active_days: 5, future: false });
  f.day('2024-05-01', 1);
  assert.equal((await f.req(annual + '?year=2024')).data.half_day, '2024-03-03'); // 10 is less than 21/2
  f.day('2026-02-03', 0, { requests: 1 });
  const requestsOnly = (await f.req(annual)).data;
  assert.equal(requestsOnly.peak, null);
  assert.equal(requestsOnly.half_day, null);
  assert.equal(requestsOnly.summary.active_days, 1);
});

test('全年 366 个高用量日不溢出，不跨自然年延长连续活跃天数', async t => {
  const f = fixture(t);
  f.day('2023-12-31', 1);
  for (let i = 0; i < 366; i++) f.day(addDays('2024-01-01', i), 1e13);
  f.day('2025-01-01', 1);
  const r = (await f.req(annual + '?year=2024')).data;
  assert.deepEqual(r.summary, { tokens: 366e13, requests: 366, active_days: 366 });
  assert.equal(r.reported_days, 366);
  assert.equal(r.half_day, '2024-07-01');
  assert.deepEqual(r.streak, { days: 366, from: '2024-01-01', to: '2024-12-31' });
  assert.equal(r.months[1].tokens, 29e13);
});

test('工具、模型只汇总已上报的具名明细，忽略损坏和未分类项，各自取前三', async t => {
  const f = fixture(t);
  f.day('2026-01-01', 100, { tools: [['A', 2], ['B', 7], ['C', 6], ['D', 5], ['其他 / 未分类', 80]],
    models: [['X', 1], ['Y', 11], ['Z', 10], ['N', 9], ['unknown', 69]] });
  f.day('2026-02-01', 100, { tools: [[' A ', 10], ['other', 90]], models: [['X', 50]] });
  f.day('2026-02-02', 50, { models: ['bad', [null, 50], ['Negative', -1], ['Invalid', '50']] });
  f.db.exec("UPDATE daily_totals SET tools_json='broken' WHERE day='2026-02-02'");
  const r = (await f.req(annual)).data;
  assert.equal(r.summary.tokens, 250);
  assert.deepEqual(r.top_tools, [{ name: 'A', tokens: 12 }, { name: 'B', tokens: 7 }, { name: 'C', tokens: 6 }]);
  assert.deepEqual(r.top_models, [{ name: 'X', tokens: 51 }, { name: 'Y', tokens: 11 }, { name: 'Z', tokens: 10 }]);
});

test('年度路由拒绝越界、歧义年份、未登录、停用、旧统计及错误方法', async t => {
  const f = fixture(t);
  for (const year of ['', '02024', '2025.0', '202', '1999', '2027', 'abcd', '2024&year=2025', '%202024']) {
    assert.equal((await f.req(annual + '?year=' + year)).status, 400, year);
  }
  assert.equal((await f.req(annual, null)).status, 401);
  assert.equal((await f.req(share, null, {})).status, 401);
  assert.equal((await f.req(annual, 1, {})).status, 405);
  assert.equal((await f.req(share)).status, 405);
  const body = payload((await f.req(annual)).data);
  f.db.exec('UPDATE users SET disabled_at=1 WHERE id=1');
  assert.equal((await f.req(annual)).status, 403);
  assert.equal((await f.req(share, 1, body)).status, 403);
  f.db.exec(`UPDATE users SET disabled_at=NULL WHERE id=1; DELETE FROM usage_sync_state WHERE user_id=1;
    INSERT INTO daily_stats(user_id,day,tokens,updated_at) VALUES(1,'2026-01-01',999,1)`);
  assert.equal((await f.req(annual)).status, 409);
  assert.equal((await f.req(share, 1, body)).status, 409);
  assert.equal(f.count(), 0);
});

test('独立年度分享端点只保存年度汇总，公开字段严格受限；可复用、撤销和注销，禁止 PK', async t => {
  const f = fixture(t);
  f.day('2024-06-02', 77, { requests: 17, tools: [['private-tool', 77]], models: [['private-model', 77]] });
  f.day('2024-06-03', 0);
  f.day('2024-06-04', 99, { uid: 2 });
  f.db.exec('UPDATE users SET rank_hidden=1 WHERE id=1');
  const body = payload((await f.req(annual + '?year=2024')).data);
  const result = await f.req(share, 1, body);
  assert.equal(result.status, 200);
  const card = result.data, path = '/api/shares/' + card.id;
  const expected = {
    style: 'annual', user: { nickname: '成员1', avatar_url: 'https://rank.test/avatars/1.png' },
    usage: { year: 2024, from: '2024-01-01', to: '2024-12-31', timezone: 'Asia/Shanghai', token_basis: 'upstream_total',
      summary: { tokens: 77, requests: 17, active_days: 1 }, reported_days: 2 },
  };
  assert.match(card.id, /^[0-9a-f]{24}$/);
  assert.deepEqual(card, { id: card.id, created_at: Date.now(), expires_at: Date.now() + 90 * 86400000, ...expected });
  assert.deepEqual(JSON.parse(f.db.prepare('SELECT snapshot_json FROM usage_shares').get().snapshot_json), expected);
  assert.deepEqual((await f.req(path, null)).data, card);
  assert.deepEqual((await f.req(share, 1, { ...body, style: 'annual' })).data, card);
  assert.equal((await f.req(path + '/compare', 2, {})).status, 400);
  assert.equal((await f.req(path + '/revoke', 2, {})).status, 404);
  assert.equal(f.count(), 1);
  assert.equal((await f.req(path + '/revoke', 1, {})).status, 200);
  assert.equal((await f.req(path, null)).status, 404);
  const renewed = (await f.req(share, 1, body)).data;
  assert.notEqual(renewed.id, card.id);
  assert.equal((await f.req(path, null)).status, 404);
  const deletion = await worker.fetch(new Request('https://rank.test/api/account', {
    method: 'DELETE', headers: { authorization: 'Bearer session-1' }, body: JSON.stringify({ confirm: 'DELETE_ACCOUNT' }),
  }), f.env);
  assert.equal(deletion.status, 200);
  assert.equal((await f.req('/api/shares/' + renewed.id, null)).status, 404);
  assert.equal(f.count(), 0);
});

test('未设置昵称的年度分享使用统一匿名名称，公开资料不包含账号编号', async t => {
  const f = fixture(t);
  f.db.exec("UPDATE users SET nickname=CASE id WHEN 1 THEN NULL ELSE '  ' END,avatar_path=NULL");
  for (const uid of [1, 2]) {
    f.day('2026-02-01', 77, { uid });
    const body = payload((await f.req(annual, uid)).data);
    const record = (await f.req(share, uid, body)).data;
    assert.deepEqual(record.user, { nickname: 'AI 玩家', avatar_url: null });
    assert.deepEqual((await f.req('/api/shares/' + record.id, null)).data.user, record.user);
  }
});

test('年度分享拒绝伪造、群榜和其他类型参数，误用旧接口不会回退成今日用量', async t => {
  const f = fixture(t);
  f.day('2026-03-01', 125);
  const body = payload((await f.req(annual)).data);
  for (const fields of [
    { year: '2026' }, { year: 1999 }, { year: 2027 }, { year: null }, { year_snapshot: null },
    { user_id: 2 }, { summary: { tokens: 9999 } }, { tokens: 9999 }, { from: '2000-01-01' },
    { group_id: 'g1' }, { include_ranking: true }, { style: 'comparison' }, { source_id: 'other' }, { period: 'all' },
  ]) assert.equal((await f.req(share, 1, { ...body, ...fields })).status, 400, JSON.stringify(fields));
  assert.equal((await f.req(share + '?group_id=g1', 1, body)).status, 400);
  for (const legacy of [body, { style: 'annual' }, { period: 'annual' }, { period: 'year' },
    { year: null }, { year: 'not-a-year' }, { year_snapshot: null }, { year_snapshot: body.year_snapshot }])
    assert.equal((await f.req('/api/shares', 1, legacy)).status, 400);
  assert.equal(f.count(), 0);
  const ordinary = await f.req('/api/shares', 1, { style: 'usage', period: 'day' });
  assert.equal(ordinary.status, 200);
  assert.equal(ordinary.data.usage.period, 'day');
});

test('年度快照按账号和所选年份校验，变动返回 YEAR_CHANGED，不改动已公开记录', async t => {
  const f = fixture(t);
  for (const uid of [1, 2]) f.day('2026-02-28', 88, { uid });
  const body = payload((await f.req(annual)).data);
  f.day('2023-01-01', 25);
  const card = (await f.req(share, 1, body)).data;
  assert.ok(card.id);
  const changed = async (uid, data) => {
    const r = await f.req(share, uid, data);
    assert.equal(r.status, 409);
    assert.equal(r.data.code, 'YEAR_CHANGED');
  };
  await changed(2, body); // even identical usage does not make confirmations portable
  await changed(1, { ...body, year: 2023 });
  await changed(1, { ...body, year_snapshot: 'forged' });
  f.db.exec("UPDATE daily_totals SET tools_json='[[\"A\",88]]' WHERE user_id=1 AND day='2026-02-28'");
  await changed(1, body);
  const refreshed = payload((await f.req(annual)).data);
  f.day('2026-03-01', 90);
  await changed(1, refreshed);
  assert.equal(f.count(), 1);
  assert.deepEqual((await f.req('/api/shares/' + card.id, null)).data, card);
  const latest = await f.req(share, 1, payload((await f.req(annual)).data));
  assert.equal(latest.data.usage.summary.tokens, 178);
  assert.equal(latest.data.usage.to, '2026-03-01');
  assert.notEqual(latest.data.id, card.id);
});

test('未报不可生成年度卡，已报零可分享；短时限流、复用与过期规则沿用其他分享', async t => {
  const f = fixture(t);
  const empty = await f.req(share, 1, payload((await f.req(annual)).data));
  assert.equal(empty.status, 400);
  assert.equal(empty.data.code, 'NO_USAGE');
  assert.equal(f.count(), 0);
  f.day('2026-02-28', 0);
  const body = payload((await f.req(annual)).data);
  const card = (await f.req(share, 1, body)).data;
  assert.deepEqual(card.usage.summary, { tokens: 0, requests: 0, active_days: 0 });
  assert.equal(card.usage.reported_days, 1);
  const add = f.db.prepare('INSERT INTO usage_shares(id,user_id,fingerprint,snapshot_json,created_at,expires_at) VALUES(?,1,?,?,?,?)');
  for (let i = 0; i < 59; i++) add.run('seed-' + i, 'fp-' + i, '{}', Date.now(), Date.now() + 86400000);
  assert.deepEqual((await f.req(share, 1, body)).data, card);
  f.day('2026-03-01', 1);
  assert.equal((await f.req(share, 1, payload((await f.req(annual)).data))).status, 429);
  assert.equal(f.count(), 60);
  f.advance(90 * 86400000);
  assert.equal((await f.req('/api/shares/' + card.id, null)).status, 404);
});
