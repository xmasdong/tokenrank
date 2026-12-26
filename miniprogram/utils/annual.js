const { compact, integer } = require('./usage');

const count = value => Number.isSafeInteger(value) && value >= 0;

// The server already supplies Beijing calendar dates. Keep them independent of the device timezone.
function dayText(day, short = false) {
  const parts = /^\d{4}-(\d{2})-(\d{2})$/.exec(day);
  if (!parts) return '';
  const month = Number(parts[1]), date = Number(parts[2]);
  return short ? `${month}.${date}` : `${month} 月 ${date} 日`;
}

function topThree(items = []) {
  return items.filter(item => item?.name && count(item.tokens) && item.tokens > 0)
    .slice(0, 3).map(({ name, tokens }) => ({ name, tokens, amount: compact(tokens) }));
}

function annualView(report = {}) {
  const { summary, reported_days, from, to, streak } = report;
  const hasData = count(reported_days) && reported_days > 0 && count(summary?.tokens);
  const amount = hasData ? compact(summary.tokens) : null;
  const peak = hasData && count(report.peak?.tokens) && report.peak.tokens <= summary.tokens ? report.peak : null;
  const ratio = peak && summary.tokens > 0 ? peak.tokens / summary.tokens * 100 : null;
  const start = dayText(streak?.from, true), end = dayText(streak?.to, true);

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
    totalSize: amount ? Math.min(18, Math.floor(128 / amount.value.length)) : 0,
    exact: hasData ? integer(summary.tokens) : '',
    requestsText: hasData && count(summary.requests) ? integer(summary.requests) : '',
    range: from && to ? `${from.replace(/-/g, '.')} — ${to.slice(5).replace('-', '.')}` : '',
    firstText: dayText(report.first_active), lastText: dayText(report.last_active), halfText: dayText(report.half_day),
    peakText: dayText(peak?.day), peakAmount: peak ? compact(peak.tokens) : null,
    peakExact: peak ? integer(peak.tokens) : '',
    peakRatio: ratio === null ? '' : ratio > 0 && ratio < 0.1 ? '<0.1%' : Math.round(ratio * 10) / 10 + '%',
    streakDays: streak?.days ?? null, streakRange: start && end ? start === end ? start : `${start} — ${end}` : '',
    months, bestMonth: best?.month ?? null, bestAmount: best ? compact(best.tokens) : null,
    tools: topThree(report.top_tools), models: topThree(report.top_models),
  };
}

function annualTitle(record) {
  const { year, amount } = annualView(record.usage);
  const title = `${record.user?.nickname || 'AI 玩家'} · ${year} 年度回顾`;
  return amount ? `${title} · ${amount.value}${amount.unit} Tokens` : title;
}

module.exports = { annualView, annualTitle };
