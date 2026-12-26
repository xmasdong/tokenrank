import { DatabaseSync } from 'node:sqlite';
import { existsSync, statSync } from 'node:fs';
import { DEFAULT_DB } from './config.js';
const REQUIRED = ['ts', 'tool', 'model', 'total_tokens', 'input_tokens', 'output_tokens', 'cached_input', 'cache_write'];
const MAX = { tokens: 1e13, input_tokens: 1e13, output_tokens: 1e13, requests: 1e7, cache_read: 1e13, cache_write: 1e13 };

export function openSource(path = DEFAULT_DB) {
  if (!existsSync(path) || !statSync(path).isFile()) throw new Error('未找到 token-watcher 统计库。请运行小程序中的接入命令自动准备原版并完成采集；自定义路径可用 --db 指定。');
  let db;
  try {
    db = new DatabaseSync(path, { readOnly: true });
    db.exec('PRAGMA query_only = ON');
    db.exec('PRAGMA busy_timeout = 5000');
    db.function('report_name', { deterministic: true }, reportName);
    const columns = db.prepare('PRAGMA table_info(events)').all();
    const missing = REQUIRED.filter(key => !columns.some(c => c.name === key));
    if (missing.length) throw new Error(`统计库结构不兼容，缺少 ${missing.join(', ')}；未修改原库，请更新适配器`);
    return db;
  } catch (err) {
    db?.close();
    throw new Error(`无法只读打开 token-watcher 数据：${err.message}`);
  }
}

const DAY = 86400000, BEIJING = 28800000;
const dayNumber = ts => Math.floor((Number(ts) + BEIJING) / DAY);
const midnight = day => day * DAY - BEIJING;
const metrics = Object.keys(MAX);
const groupedSql = `SELECT tool, model, SUM(total_tokens) tokens, SUM(input_tokens) input_tokens,
  SUM(output_tokens) output_tokens, SUM(cached_input) cache_read, SUM(cache_write) cache_write, COUNT(*) requests
  FROM events WHERE ts >= ? AND ts < ? GROUP BY tool COLLATE BINARY, model COLLATE BINARY`;

function dayWindow(source, day, from, until) {
  if (!Number.isSafeInteger(day)) throw new Error('统计库事件时间无效');
  return { source, day, from: Math.max(from, midnight(day)), until: Math.min(until, midnight(day + 1)) };
}

// Only seek by day when the index covers every event. In particular, a partial index
// or an index on (tool, ts) cannot prevent a table scan for every historical day.
function* windows(db, from, until, fields) {
  const indexed = db.prepare(`SELECT 1 FROM pragma_index_list('events') i, pragma_index_xinfo(i.name) c
    WHERE i.partial = 0 AND c.seqno = 0 AND c.name = 'ts' AND c.coll = 'BINARY' LIMIT 1`).get();
  if (indexed) {
    const next = db.prepare('SELECT ts FROM events WHERE ts >= ? AND ts < ? ORDER BY ts LIMIT 1');
    while (from < until) {
      const first = next.get(from, until);
      if (!first) break;
      const window = dayWindow(db, dayNumber(first.ts), from, until);
      if (window.until <= from) throw new Error('统计库事件时间无效');
      yield window;
      from = window.until;
    }
    return;
  }

  // Legacy databases may have no time index. Sort just once, then stage only the
  // current day's counters so upstream pricing still sees the original requests.
  const memory = new DatabaseSync(':memory:');
  try {
    memory.exec(`CREATE TABLE events (${REQUIRED.join(',')}, cache_write_1h); BEGIN`);
    const insert = memory.prepare('INSERT INTO events VALUES (?,?,?,?,?,?,?,?,?)');
    const events = db.prepare(`SELECT ${fields} FROM events WHERE ts >= ? AND ts < ? ORDER BY ts`);
    let day;
    for (const row of events.iterate(from, until)) {
      const current = dayNumber(row.ts);
      if (day !== undefined && current !== day) {
        yield dayWindow(memory, day, from, until);
        memory.exec('DELETE FROM events');
      }
      day = current;
      insert.run(row.ts, row.tool, row.model, row.total_tokens, row.input_tokens, row.output_tokens,
        row.cached_input, row.cache_write, row.cache_write_1h);
    }
    if (day !== undefined) yield dayWindow(memory, day, from, until);
  } finally { memory.close(); }
}

// Match SQLite BINARY ordering and its UTF-8 conversion after the 60-code-unit cut.
// Recombine truncated names before applying any top-N limits.
const compare = (a, b) => Buffer.compare(Buffer.from(a), Buffer.from(b));
const reportName = value => String(value || '').slice(0, 60).toWellFormed();
const add = (map, key, value) => map.set(key, (map.get(key) || 0) + value);
const top = map => [...map].filter(([, n]) => n > 0)
  .sort((a, b) => b[1] - a[1] || compare(a[0], b[0])).slice(0, 8);

function summarize(dayNumber, groups) {
  const day = new Date(dayNumber * DAY).toISOString().slice(0, 10);
  const totals = { day, tokens: null, input_tokens: null, output_tokens: null, requests: 0, cache_read: null, cache_write: null };
  const models = new Map(), tools = new Map(), pairs = new Map();
  for (const row of groups) {
    // Like SQL SUM, ignore individual NULLs but reject an entirely missing metric.
    for (const key of metrics) if (row[key] != null) totals[key] += row[key];
    const model = reportName(row.model), tool = reportName(row.tool);
    if (model) add(models, model, row.tokens);
    if (tool) add(tools, tool, row.tokens);
    if (model && tool) {
      if (!pairs.has(tool)) pairs.set(tool, new Map());
      add(pairs.get(tool), model, row.tokens);
    }
  }
  for (const key of metrics) {
    if (!Number.isSafeInteger(totals[key]) || totals[key] < 0 || totals[key] > MAX[key])
      throw new Error(`${day} 的 ${key} 超出当前上报协议范围；已停止同步，不截断或改写原始数据`);
  }
  const linked = [];
  for (const [tool, entries] of pairs) {
    for (const [model, n] of entries) if (n > 0) linked.push([tool, model, n]);
  }
  linked.sort((a, b) => b[2] - a[2] || compare(a[0], b[0]) || compare(a[1], b[1]));
  return { ...totals, models: top(models), tools: top(tools), tool_models: linked.slice(0, 128) };
}

/** All days share one read-only snapshot, including committed WAL records. */
export function readDays(path, { now = Date.now(), fromDay = null, costing = null, priceDay = null } = {}) {
  const db = openSource(path);
  try {
    db.exec('BEGIN');
    const from = fromDay ? Date.parse(fromDay + 'T00:00:00+08:00') : 0;
    const hour = db.prepare('PRAGMA table_info(events)').all().some(c => c.name === 'cache_write_1h');
    const fields = REQUIRED.join(',') + (hour ? ',cache_write_1h' : ',0 AS cache_write_1h');
    const days = [];
    let grouped;
    for (const window of windows(db, from, now + 1, fields)) {
      grouped ??= window.source.prepare(groupedSql);
      const rows = grouped.all(window.from, window.until);
      const result = summarize(window.day, rows);
      const cost = priceDay?.(window, fields, rows, result.tokens);
      if (cost) result.cost = cost;
      days.push(result);
    }
    // Keep the public readDays callback compatible with pre-existing consumers.
    if (costing) {
      const costs = costing(db, from, now);
      for (const row of days) {
        const key = Date.parse(row.day) / DAY;
        if (costs?.has(key)) row.cost = costs.get(key);
      }
    }
    db.exec('COMMIT');
    return days;
  } finally { db.close(); }
}

export function readLegacySettings(path) {
  const db = openSource(path);
  try {
    const table = db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='settings'").get();
    if (!table) return {};
    const result = {};
    for (const key of ['rank.url', 'rank.token', 'rank.device_id']) {
      const row = db.prepare('SELECT value FROM settings WHERE key = ?').get(key);
      if (row) { try { result[key] = JSON.parse(row.value); } catch {} }
    }
    return result;
  } finally { db.close(); }
}
