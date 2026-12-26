import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readDays } from '../sync/source.js';
import { readCostedDays } from '../sync/costs.js';

function source(t, modern = false) {
  const root = mkdtempSync(join(tmpdir(), 'tokenrank-aggregation-'));
  const path = join(root, 'events.db'), db = new DatabaseSync(path);
  t.after(() => { db.close(); rmSync(root, { recursive: true, force: true }); });
  db.exec(`PRAGMA journal_mode=WAL;
    CREATE TABLE events(ts INTEGER, tool TEXT, model TEXT, total_tokens INTEGER,
      input_tokens INTEGER, output_tokens INTEGER, cached_input INTEGER, cache_write INTEGER)`);
  if (modern) db.exec(`ALTER TABLE events ADD COLUMN cache_write_1h INTEGER DEFAULT 0;
    ALTER TABLE events ADD COLUMN project TEXT DEFAULT 'private-project';
    CREATE INDEX idx_events_ts ON events(ts)`);
  const insert = db.prepare(`INSERT INTO events(ts,tool,model,total_tokens,input_tokens,output_tokens,cached_input,cache_write)
    VALUES(?,?,?,?,?,?,?,?)`);
  function add(ts, tool, model, total, input = total, output = 0, read = 0, write = 0) {
    insert.run(ts, tool, model, total, input, output, read, write);
  }
  return { root, path, db, add };
}

test('旧库无索引、部分索引和自定义时间索引均保留稀疏北京日、精确边界与单侧分类', t => {
  const { db, path, add } = source(t);
  const from = Date.parse('2020-02-28T16:00:00Z'), now = Date.parse('2025-12-31T16:00:00Z');
  const options = { fromDay: '2020-02-29', now };
  assert.deepEqual(readDays(path, options), []);
  add(now + 1, 'future', 'future', 999);
  add(now, '', null, 0);
  add(from + 86399999, null, 'M', 11, 2, 1, 3, 4);
  add(from, 'T', '', 4);
  add(from, '', 'M', 1);
  add(from - 1, 'past', 'past', 999);
  const expected = [
    { day: '2020-02-29', tokens: 16, input_tokens: 7, output_tokens: 1, requests: 3, cache_read: 3, cache_write: 4,
      models: [['M', 12]], tools: [['T', 4]], tool_models: [] },
    { day: '2026-01-01', tokens: 0, input_tokens: 0, output_tokens: 0, requests: 1, cache_read: 0, cache_write: 0,
      models: [], tools: [], tool_models: [] },
  ];
  for (const index of ['', 'CREATE INDEX idx_events_ts ON events(ts) WHERE tool IS NOT NULL',
    'CREATE INDEX by_tool ON events(tool,ts)', 'CREATE INDEX "custom time" ON events(ts DESC,model)']) {
    if (index) db.exec(index);
    // JSON key order affects the persisted sync digest, even for equal values.
    assert.equal(JSON.stringify(readDays(path, options)), JSON.stringify(expected), index);
    assert.deepEqual(readDays(path, { ...options, fromDay: '2026-01-02' }), []);
  }
  db.prepare("UPDATE events SET total_tokens=14 WHERE tool='T'").run();
  assert.equal(readDays(path, options)[0].tokens, 26);
});

test('并列截取遵循 SQLite BINARY 顺序，工具、模型各八项，联合明细独立保留前 128 项', t => {
  const { path, db, add } = source(t);
  // UTF-8 byte order differs from locale collation and UTF-16 string comparison.
  const names = ['A', 'Z', 'a', 'é', '中', '\ue000', '\uf900', '\uff02', '𐀀', '🍉', '😀', '🚲'];
  const pairs = names.flatMap(tool => names.map(model => [tool, model, 1]));
  for (const [tool, model] of [...pairs].reverse()) add(123, tool, model, 1);
  for (const index of ['', 'CREATE INDEX idx_events_ts ON events(ts)']) {
    if (index) db.exec(index);
    const [day] = readDays(path, { now: 123 });
    assert.equal(day.day, '1970-01-01');
    assert.equal(day.requests, 144);
    assert.deepEqual(day.tools, names.slice(0, 8).map(name => [name, 12]));
    assert.deepEqual(day.models, day.tools);
    assert.deepEqual(day.tool_models, pairs.slice(0, 128));
  }
});

test('先按 60 个 UTF-16 码元截断再合并同名，截断代理对及含分隔符的工具模型组合不串项', t => {
  const { path, add } = source(t, true);
  const tool = 'T'.repeat(60), prefix = '模'.repeat(59), model = prefix + '\ufffd';
  add(10, tool + '1', prefix + '😀', 5);
  add(20, tool + '2', prefix + '🍉', 7);
  add(30, 'a|b', 'c', 11);
  add(40, 'a', 'b|c', 10);
  add(50, 'zero', 'zero', 0);
  const [day] = readDays(path, { now: 50 });
  assert.deepEqual(day.tools, [[tool, 12], ['a|b', 11], ['a', 10]]);
  assert.deepEqual(day.models, [[model, 12], ['c', 11], ['b|c', 10]]);
  assert.deepEqual(day.tool_models, [[tool, model, 12], ['a|b', 'c', 11], ['a', 'b|c', 10]]);
});

test('日合计恰达协议上限时精确保留，任一分项累计越界均停止同步', t => {
  const { db, path, add } = source(t, true);
  const max = 1e13;
  add(1, 'T', 'M', max - 1, max - 1, max - 1, max - 1, max - 1);
  add(2, 'T', 'M', 1, 1, 1, 1, 1);
  const [day] = readDays(path, { now: 2 });
  for (const [column, key] of [['total_tokens', 'tokens'], ['input_tokens', 'input_tokens'], ['output_tokens', 'output_tokens'],
    ['cached_input', 'cache_read'], ['cache_write', 'cache_write']]) {
    assert.equal(day[key], max);
    db.exec(`UPDATE events SET ${column}=2 WHERE ts=2`);
    assert.throws(() => readDays(path, { now: 2 }), new RegExp('1970-01-01.*' + key + '.*范围'));
    db.exec(`UPDATE events SET ${column}=1 WHERE ts=2`);
  }
});

test('调用次数上限按整日累计，不能按工具模型分组分别放行', t => {
  const { path, add } = source(t, true);
  add(1, 'T', 'M1', 1);
  add(2, 'T', 'M2', 1);
  // Expand the two SQLite group counts without creating ten million events.
  const prepare = DatabaseSync.prototype.prepare;
  t.mock.method(DatabaseSync.prototype, 'prepare', function (sql) {
    return prepare.call(this, sql.replace(/COUNT\(\*\)\s+(?:AS\s+)?requests\b/i, '(COUNT(*) + 4999999) AS requests'));
  });
  assert.equal(readDays(path, { now: 3 })[0].requests, 1e7);
  add(3, 'T', 'M2', 1);
  assert.throws(() => readDays(path, { now: 3 }), /1970-01-01.*requests.*范围/);
});

test('只给有事件的日期计价，首日计价期间插入历史日、改写后续日均待下次同步可见', t => {
  for (const indexed of [false, true]) {
    const { path, db, add } = source(t, indexed);
    const now = Date.parse('2026-01-01T00:00:00+08:00');
    add(0, 'T', 'M', 10);
    add(now, 'T', 'M', 20);
    const visited = [];
    const days = readDays(path, { now, priceDay({ day }) {
      if (!visited.length) {
        add(now - 1, 'T', 'M', 30);
        db.prepare('UPDATE events SET total_tokens=40 WHERE ts=?').run(now);
      }
      visited.push(new Date(day * 86400000).toISOString().slice(0, 10));
    } });
    assert.deepEqual(visited, ['1970-01-01', '2026-01-01']);
    assert.deepEqual(days.map(d => d.tokens), [10, 20]);
    assert.deepEqual(readDays(path, { now }).map(d => d.tokens), [10, 30, 40]);
  }
});

test('旧计价回调只调用一次，与所有日汇总共用读取快照，期间提交的 WAL 待下次可见', t => {
  const { path, add } = source(t, true);
  const from = Date.parse('2026-01-01T00:00:00+08:00'), now = from + 86400000;
  add(from, 'T', 'A', 1);
  add(now, 'T', 'B', 2);
  let calls = 0;
  const days = readDays(path, { fromDay: '2026-01-01', now, costing(reader, start, end) {
    calls++;
    assert.deepEqual([start, end], [from, now]);
    assert.equal(reader.prepare('PRAGMA query_only').get().query_only, 1);
    add(now, 'T', 'B', 3);
    assert.equal(reader.prepare('SELECT SUM(total_tokens) n FROM events').get().n, 3);
    return new Map([[Date.parse('2026-01-02') / 86400000, { usd_micros: 123 }]]);
  } });
  assert.equal(calls, 1);
  assert.deepEqual(days.map(d => [d.tokens, d.cost?.usd_micros]), [[1, undefined], [2, 123]]);
  assert.equal(readDays(path, { now })[1].tokens, 5);
});

// A disposable upstream with deliberately synthetic rates. Its SQL must see
// individual requests; a summed "request" can cross the context tier by mistake.
function pricing(root) {
  const src = join(root, 'src'), entry = join(root, 'entry.js');
  mkdirSync(src);
  writeFileSync(entry, '// not executed');
  writeFileSync(join(root, 'package.json'), JSON.stringify({
    name: 'token-watcher', version: '1.10.2', type: 'module', bin: 'entry.js',
    repository: 'https://github.com/luwill/token-watcher',
  }));
  writeFileSync(join(src, 'fx.js'), 'export function ensureFxRate() { return { rate: 7 }; }');
  writeFileSync(join(src, 'litellm.js'), `export function ensurePrices() {
    if (process.env.TOKENMETER_OFFLINE !== '1') throw Error('offline required');
  }`);
  writeFileSync(join(src, 'pricing.js'), `
    export const PEAK_SQL = "(strftime('%w',ts/1000,'unixepoch') BETWEEN '1' AND '5' AND strftime('%H',ts/1000,'unixepoch') IN ('01','02','03','06','07','08','09'))";
    export function loadPricing() {
      const prefix = 'p'.repeat(60);
      return { models: { rated: 1, [prefix + 'A']: 1, [prefix + 'B']: 3 } };
    }
    export function aggregateCosts(db, since, { rate, table, until }) {
      const rows = db.prepare(\`
        SELECT tool, model, \${PEAK_SQL} AS peak, (input_tokens+cached_input+cache_write>200000) AS long_context,
               SUM(input_tokens) fi, SUM(cached_input) ci, SUM(cache_write) cw, SUM(output_tokens) oi,
               SUM(cache_write_1h) hour, SUM(MAX(0,total_tokens-input_tokens-cached_input-cache_write-output_tokens)) rest
        FROM events WHERE ts >= ? AND ts < ? GROUP BY tool,model,peak,long_context\`).all(since, until);
      const costs = new Map();
      for (const r of rows) {
        if (!table[r.model]) continue;
        const units = r.fi + 2*r.ci + 3*r.cw + 4*r.oi + 5*r.hour + 6*r.rest;
        const amount = units * table[r.model] * (r.peak ? 2 : 1) * (r.long_context ? 3 : 1);
        costs.set(r.model, (costs.get(r.model) || 0) + amount);
      }
      return { by_model: [...costs].map(([model, amount]) => ({ model, cost_cny: amount * rate / 1e6 })) };
    }
  `);
  return entry;
}

for (const modern of [false, true]) test(`逐请求计费保留长上下文、峰谷、缓存及剩余量，${modern ? '有索引新库' : '无索引旧库'}按北京日隔离`, async t => {
  const { root, path, db, add } = source(t, modern);
  const utc = Date.parse('2024-02-29T00:00:00Z'), hour = 3600000, now = utc + 16 * hour + 10;
  add(utc + hour - 1, 'T', 'rated', 1);
  add(utc + hour, 'T', 'rated', 110000);
  add(utc + hour + 1, 'T', 'rated', 100000, 90000, 0, 10000);
  add(utc + hour + 2, 'T', 'rated', 200000, 199990, 0, 0, 10);
  add(utc + hour + 3, 'T', 'rated', 200017, 199992, 5, 6, 3);
  if (modern) db.exec('UPDATE events SET cache_write_1h=2 WHERE total_tokens=200017');
  add(utc + 4 * hour, 'T', 'rated', 2);
  add(utc + 6 * hour, 'T', 'rated', 3);
  add(utc + 10 * hour, 'T', 'rated', 4);
  const prefix = 'p'.repeat(60);
  add(now - 10, 'T', prefix + 'A', 30);
  add(now - 3, 'T', 'empty', 0);
  add(now - 2, 'T', 'missing', 4);
  add(now - 1, 'T', null, 7);
  add(now, 'T', prefix + 'B', 2);
  add(now + 1, 'T', 'rated', 999);
  const logs = [], days = await readCostedDays(path, { entry: pricing(root), now, log: s => logs.push(s) });
  assert.deepEqual(logs, []);
  assert.deepEqual(days.map(({ cost, ...day }) => day), readDays(path, { now }));
  assert.deepEqual(days.map(d => d.day), ['2024-02-29', '2024-03-01']);
  const long = 199992 + 2 * 6 + 3 * 3 + 4 * 5 + (modern ? 5 * 2 : 0) + 6 * 11;
  const expected = 1 + 2 * (110000 + 110000 + 200020 + 3 * long) + 2 + 2 * 3 + 4;
  assert.equal(days[0].cost.usd_micros, expected);
  assert.deepEqual(days[0].cost.models, [['rated', expected]]);
  assert.deepEqual(days[1].cost, {
    basis: 'token_watcher_api_estimate', currency: 'USD', usd_micros: 36,
    models: [[prefix, 36]], unpriced_models: ['missing', '未知模型'], unpriced_tokens: 11,
  });
  assert.doesNotMatch(JSON.stringify(days), /private-project/);
});

test('计价与缺价模型截断后重名、未计价模型超出 128 项仅跳过对应日费用', async t => {
  const { root, path, add } = source(t, true);
  const ts = Date.parse('2026-01-01T00:00:00Z'), day = 86400000;
  const prefix = 'p'.repeat(60);
  add(ts, 'T', prefix + 'A', 10);
  add(ts, 'T', prefix + 'unknown', 8);
  for (let i = 0; i < 129; i++) add(ts + day, 'T', 'unpriced-' + i, 1);
  add(ts + 2 * day, 'T', 'rated', 3);
  const days = await readCostedDays(path, { entry: pricing(root), now: ts + 2 * day });
  assert.deepEqual(days.map(d => [d.tokens, d.cost?.usd_micros]), [[18, undefined], [129, undefined], [3, 3]]);
});
