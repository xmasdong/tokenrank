import { pathToFileURL } from 'node:url';
import { join } from 'node:path';
import { readDays } from './source.js';

const [root, path, timestamp] = process.argv.slice(2), now = Number(timestamp);
if (process.env.TOKENMETER_OFFLINE !== '1' || !Number.isSafeInteger(now)) throw new Error('offline pricing required');
const moduleAt = name => import(pathToFileURL(join(root, 'src', name)).href);
const { aggregateCosts, loadPricing } = await moduleAt('pricing.js');
const { ensurePrices } = await moduleAt('litellm.js');
const { ensureFxRate } = await moduleAt('fx.js');
const table = await loadPricing(), fx = await ensureFxRate(table);
if (!(fx.rate > 0) || !Number.isFinite(fx.rate)) throw new Error('invalid exchange rate');
await ensurePrices();

const modelName = model => String(model || '未知模型').slice(0, 60).toWellFormed();

function priceDay({ source, from, until }, fields, groups, tokens) {
  // Older aggregateCosts versions ignore opts.until. Bound their SELECT as well,
  // without coalescing short requests into one artificial long-context request.
  const daily = {
    prepare(sql) {
      if (!/^\s*SELECT\b/i.test(sql)) throw new Error('incompatible pricing query');
      const query = source.prepare(`WITH events AS (
        SELECT ${fields} FROM main.events WHERE ts >= ? AND ts < ?
      ) ${sql}`);
      return { all: (...args) => query.all(from, until, ...args) };
    },
  };
  const aggregate = aggregateCosts(daily, from, { until, now, rate: fx.rate, table: table.models || {} });
  const priced = new Set(aggregate.by_model.map(m => m.model));
  const models = new Map(), unpriced = new Set();
  let unpricedTokens = 0;
  for (const m of aggregate.by_model) {
    const amount = Math.round(m.cost_cny / fx.rate * 1e6), name = modelName(m.model);
    if (!Number.isSafeInteger(amount) || amount < 0 || amount > 1e14) throw new Error('invalid cost');
    models.set(name, (models.get(name) || 0) + amount);
  }
  for (const r of groups) {
    if (priced.has(r.model) || !(r.tokens > 0 || r.input_tokens || r.cache_read || r.cache_write || r.output_tokens)) continue;
    unpriced.add(modelName(r.model));
    unpricedTokens += r.tokens;
  }
  // The protocol requires disjoint names. A partially priced model or a collision
  // after truncation cannot be reported accurately, so omit only that day's cost.
  for (const name of aggregate.unpriced || []) unpriced.add(modelName(name));
  if (models.size > 128 || unpriced.size > 128 || [...unpriced].some(name => models.has(name))) return;
  if (!Number.isSafeInteger(unpricedTokens) || unpricedTokens < 0 || unpricedTokens > tokens) return;
  const detail = [...models].sort((a,b) => b[1]-a[1] || a[0].localeCompare(b[0]));
  const total = detail.reduce((sum, m) => sum + m[1], 0);
  if (!Number.isSafeInteger(total) || total > 1e14) throw new Error('invalid total cost');
  return { basis: 'token_watcher_api_estimate', currency: 'USD', usd_micros: total,
    models: detail, unpriced_models: [...unpriced].sort(), unpriced_tokens: unpricedTokens };
}

process.stdout.write(JSON.stringify(readDays(path, { now, priceDay })));
