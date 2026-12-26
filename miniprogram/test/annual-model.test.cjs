const { test } = require('node:test');
const assert = require('node:assert/strict');
const { annualView, annualTitle } = require('../pages/annual/utils/annual');

const snapshot = () => ({
  year: 2026, from: '2026-01-01', to: '2026-11-02', reported_days: 5,
  summary: { tokens: 258000000, requests: 12345, active_days: 4 },
  timezone: 'Asia/Shanghai', token_basis: 'upstream_total',
});

test('年度页保留截止日期和精确用量，月份区分已用、零用量、未同步和未来', () => {
  const report = {
    ...snapshot(), years: [2026, 2025], current_year: 2026, snapshot: 'fixture',
    first_active: '2026-09-23', last_active: '2026-10-01', half_day: '2026-09-24',
    peak: { day: '2026-09-25', tokens: 100000000 },
    streak: { days: 3, from: '2026-09-23', to: '2026-09-25' },
    months: Array.from({ length: 12 }, (_, index) => {
      const month = index + 1;
      const active_days = month === 9 ? 3 : month === 10 ? 1 : 0;
      const tokens = month === 9 ? 257999999 : month === 10 ? 1 : month === 2 ? 0 : null;
      return { month, tokens, active_days, reported_days: month === 2 ? 1 : active_days, future: month === 12 };
    }),
    top_tools: ['A', 'B', 'C', 'D'].map((name, i) => ({ name, tokens: 40000 - i })),
    top_models: [{ name: 'M', tokens: 258000000 }],
  };
  const original = structuredClone(report);
  const view = annualView(report);
  assert.deepEqual(report, original);
  assert.equal(view.hasData, true);
  assert.equal(view.range, '2026.01.01 — 11.02');
  assert.deepEqual(view.amount, { value: '2.58', unit: '亿' });
  assert.equal(view.exact, '258,000,000');
  assert.equal(view.requestsText, '12,345');
  assert.deepEqual([view.firstText, view.lastText, view.halfText, view.peakText],
    ['9 月 23 日', '10 月 1 日', '9 月 24 日', '9 月 25 日']);
  assert.deepEqual(view.peakAmount, { value: '1.00', unit: '亿' });
  assert.equal(view.peakExact, '100,000,000');
  assert.equal(view.peakRatio, '38.8%');
  assert.equal(view.streakDays, 3);
  assert.equal(view.streakRange, '9.23 — 9.25');
  assert.deepEqual([0, 1, 8, 9, 11].map(i => [view.months[i].state, view.months[i].height]),
    [['missing', 0], ['zero', 0], ['active', 100], ['active', 4], ['future', 0]]);
  assert.equal(view.months[8].active_days, 3);
  assert.equal(view.bestMonth, 9);
  assert.deepEqual(view.bestAmount, { value: '2.58', unit: '亿' });
  assert.deepEqual(view.tools.map(row => row.name), ['A', 'B', 'C']);
  assert.deepEqual(view.tools[0], { name: 'A', tokens: 40000, amount: { value: '4', unit: '万' } });
  assert.deepEqual(view.models[0].amount, view.amount);
});

test('公开快照只呈现实际提供的摘要，原生分享标题来自快照', () => {
  const usage = snapshot(), view = annualView(usage);
  assert.equal(annualTitle({ user: { nickname: '小冬' }, usage }), '小冬 · 2026 年度回顾 · 2.58亿 Tokens');
  assert.equal(view.range, '2026.01.01 — 11.02');
  assert.equal(view.reported_days, 5);
  assert.deepEqual(view.summary, usage.summary);
  for (const key of ['firstText', 'lastText', 'halfText', 'peakText', 'peakExact', 'peakRatio', 'streakRange'])
    assert.equal(view[key], '');
  for (const key of ['peakAmount', 'streakDays', 'bestMonth', 'bestAmount']) assert.equal(view[key], null);
  for (const key of ['months', 'tools', 'models']) assert.deepEqual(view[key], []);
});

test('已同步的零值可以展示，缺失或非法总量不会显示成零', () => {
  const zero = { ...snapshot(), reported_days: 1, summary: { tokens: 0, requests: 0, active_days: 0 },
    months: [{ month: 1, tokens: 0, reported_days: 1, active_days: 0, future: false }] };
  const view = annualView(zero);
  assert.equal(view.hasData, true);
  assert.equal(view.exact, '0');
  assert.equal(view.requestsText, '0');
  assert.equal(view.bestMonth, null);
  assert.equal(view.peakRatio, '');
  assert.equal(annualView({ ...zero, reported_days: 0 }).hasData, false);
  for (const tokens of [null, undefined, -1, 1.5, '123', Infinity, NaN, Number.MAX_SAFE_INTEGER + 1]) {
    const invalid = annualView({ ...snapshot(), summary: { tokens } });
    assert.equal(invalid.hasData, false);
    assert.equal(invalid.amount, null);
    assert.equal(invalid.exact, '');
  }
});

test('单日连续记录不重复日期，微小的正占比不会四舍五入为零', () => {
  const view = annualView({ ...snapshot(), peak: { day: '2026-01-01', tokens: 1 },
    streak: { days: 1, from: '2026-01-01', to: '2026-01-01' } });
  assert.equal(view.streakRange, '1.1');
  assert.equal(view.peakRatio, '<0.1%');
});
