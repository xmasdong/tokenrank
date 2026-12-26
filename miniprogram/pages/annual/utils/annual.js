const { compact, integer } = require('../../../utils/usage');

const count = value => Number.isSafeInteger(value) && value >= 0;

// The server already supplies Beijing calendar dates. Keep them independent of the device timezone.
function dayText(day, short = false) {
  const parts = /^\d{4}-(\d{2})-(\d{2})$/.exec(day);
  if (!parts) return '';
  const month = Number(parts[1]), date = Number(parts[2]);
  return short ? `${month}.${date}` : `${month} 月 ${date} 日`;
}

// Annual totals can reach 366 × 10^13. Reserve one more glyph for 万亿
// and keep the full integer alongside the rounded display value.
function annualAmount(n) {
  return n >= 1e12 ? { value: (n / 1e12).toFixed(2), unit: '万亿' } : compact(n);
}

function percentage(n, total) {
  if (!(total > 0)) return '';
  const ratio = n * 100 / total;
  if (ratio > 0 && ratio < .1) return '<0.1%';
  if (ratio > 99.95 && ratio < 100) return '>99.9%';
  return Math.round(ratio * 10) / 10 + '%';
}

function uploadClock(upload) {
  if (upload?.basis !== 'same_day_last_write' || !dayText(upload.day) || !/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(upload.time)) return null;
  const [h, m] = upload.time.split(':').map(Number);
  return { day: dayText(upload.day), time: upload.time, hour: (h % 12) * 30 + m * .5, minute: m * 6 };
}

function topThree(items = []) {
  return items.filter(item => item?.name && count(item.tokens) && item.tokens > 0)
    .slice(0, 3).map(({ name, tokens }) => ({ name, tokens, amount: annualAmount(tokens) }));
}

function annualView(report = {}) {
  const { summary, reported_days, from, to, streak } = report;
  const hasData = count(reported_days) && reported_days > 0 && count(summary?.tokens);
  const amount = hasData ? annualAmount(summary.tokens) : null;
  const peak = hasData && count(report.peak?.tokens) && report.peak.tokens <= summary.tokens ? report.peak : null;
  const start = dayText(streak?.from, true), end = dayText(streak?.to, true);

  const calls = hasData && count(report.request_peak?.requests) && report.request_peak.requests > 0 &&
    report.request_peak.requests <= summary.requests ? report.request_peak : null;

  let best = null;
  const months = (report.months || []).map(row => {
    const state = row.future ? 'future' : !row.reported_days || !count(row.tokens) ? 'missing'
      : row.tokens === 0 ? 'zero' : 'active';
    if (state === 'active' && (!best || row.tokens > best.tokens)) best = row;
    return { ...row, state, height: 0 };
  });
  for (const row of months) {
    if (row.state === 'active') row.height = Math.max(4, Math.round(row.tokens / best.tokens * 100));
  }

  return {
    ...report, hasData, amount,
    totalSize: amount ? Math.min(18, Math.floor((85 - 8 * amount.unit.length) / (.68 * amount.value.length))) : 0,
    clock: hasData ? uploadClock(report.latest_upload) : null,
    callDay: dayText(calls?.day), callCount: calls ? integer(calls.requests) : '',
    callRatio: calls ? percentage(calls.requests, summary.requests) : '',
    exact: hasData ? integer(summary.tokens) : '',
    requestsText: hasData && count(summary.requests) ? integer(summary.requests) : '',
    range: from && to ? `${from.replace(/-/g, '.')} — ${to.slice(5).replace('-', '.')}` : '',
    firstText: dayText(report.first_active), lastText: dayText(report.last_active), halfText: dayText(report.half_day),
    peakText: dayText(peak?.day), peakAmount: peak ? annualAmount(peak.tokens) : null,
    peakExact: peak ? integer(peak.tokens) : '',
    peakRatio: peak ? percentage(peak.tokens, summary.tokens) : '',
    streakDays: streak?.days ?? null, streakRange: start && end ? start === end ? start : `${start} — ${end}` : '',
    months, bestMonth: best?.month ?? null, bestAmount: best ? annualAmount(best.tokens) : null,
    tools: topThree(report.top_tools), models: topThree(report.top_models),
  };
}

function annualTitle(record) {
  const { year, amount } = annualView(record.usage);
  const title = `${record.user?.nickname || 'AI 玩家'} · ${year} 年度回顾`;
  return amount ? `${title} · ${amount.value}${amount.unit} Tokens` : title;
}

module.exports = { annualView, annualTitle };
