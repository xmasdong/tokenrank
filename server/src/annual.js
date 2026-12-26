import { beijingDay, jsonError } from './lib.js';
import { addDays, digest, topReportedNames, validDay } from './history.js';
import { saveShare } from './shares.js';

// The selected device's daily row retains only its last server write. A later
// backfill can erase the same-day write; neither is a time of actual tool use.
function sameDayWriteTime(day, stamp, now) {
  if (!Number.isSafeInteger(stamp) || stamp <= 0 || stamp > now) return null;
  const local = new Date(stamp + 8 * 3600000).toISOString();
  return local.slice(0, 10) === day ? local.slice(11, 16) : null;
}

// Rows are unique per Beijing day and sorted by day. Updating a best only on
// strict improvement keeps the earliest date on ties, including equal HH:mm.
function summarize(rows, to, now) {
  const months = Array.from({ length: 12 }, (_, i) => ({
    month: i + 1, tokens: null, active_days: 0, reported_days: 0, future: i + 1 > Number(to.slice(5, 7)),
  }));
  let tokens = 0, requests = 0, activeDays = 0, first = null, last = null;
  let peak = null, streak = null, run = 0, start = null;
  let requestPeak = null, latestUpload = null;
  for (const row of rows) {
    const month = months[Number(row.day.slice(5, 7)) - 1];
    month.tokens = (month.tokens ?? 0) + row.tokens;
    month.reported_days++;
    tokens += row.tokens;
    requests += row.requests;
    if (row.tokens > (peak?.tokens ?? 0)) peak = { day: row.day, tokens: row.tokens };
    if (row.requests > (requestPeak?.requests ?? 0)) requestPeak = { day: row.day, requests: row.requests };
    if (!(row.tokens > 0 || row.requests > 0)) continue;
    const time = sameDayWriteTime(row.day, row.updated_at, now);
    if (time && (!latestUpload || time > latestUpload.time))
      latestUpload = { day: row.day, time, basis: 'same_day_last_write' };
    month.active_days++;
    activeDays++;
    first ??= row.day;
    if (last && addDays(last, 1) === row.day) run++;
    else { run = 1; start = row.day; }
    if (run > (streak?.days ?? 0)) streak = { days: run, from: start, to: row.day };
    last = row.day;
  }

  let halfDay = null, cumulative = 0;
  if (tokens > 0) {
    for (const row of rows) {
      cumulative += row.tokens;
      if (cumulative >= tokens / 2) { halfDay = row.day; break; }
    }
  }
  return {
    reported_days: rows.length,
    summary: { tokens: rows.length ? tokens : null, requests: rows.length ? requests : null, active_days: activeDays },
    first_active: first, last_active: last, half_day: halfDay, peak, streak, months,
    request_peak: requestPeak, latest_upload: latestUpload,
    top_tools: topReportedNames(rows, 'tools_json', 3), top_models: topReportedNames(rows, 'models_json', 3),
  };
}

export async function loadAnnual(env, userId, value, now = Date.now()) {
  const today = beijingDay(now), currentYear = Number(today.slice(0, 4));
  const year = value === null ? currentYear : Number(value);
  if ((value !== null && !/^20\d{2}$/.test(value)) || year > currentYear)
    return jsonError(400, '年份无效，请选择当前或过去的年份');
  const from = year + '-01-01', to = year === currentYear ? today : year + '-12-31';
  // One transaction, even on a source-device switch. The year picker needs no
  // model details outside this year. Raw day rows never leave the server.
  const [daily, available, status] = await env.DB.batch([
    env.DB.prepare(`SELECT day,tokens,requests,tools_json,models_json,updated_at FROM ranked_usage
      WHERE user_id=?1 AND day>=?2 AND day<=?3 ORDER BY day`).bind(userId, from, to),
    env.DB.prepare(`SELECT DISTINCT substr(day,1,4) AS year FROM ranked_usage
      WHERE user_id=?1 AND day>='2000-01-01' AND day<=?2`).bind(userId, today),
    env.DB.prepare(`SELECT EXISTS(SELECT 1 FROM usage_sync_state WHERE user_id=?1) AS ready,
      EXISTS(SELECT 1 FROM daily_stats WHERE user_id=?1) AS legacy`).bind(userId),
  ]);
  const { ready, legacy } = status.results[0];
  if (!ready && legacy) return jsonError(409, '请先更新电脑同步器，以查看含缓存的总用量');
  const years = [...new Set([currentYear, ...available.results.map(r => Number(r.year))])].sort((a, b) => b - a);
  const rows = daily.results.filter(row => validDay(row.day));
  const report = summarize(rows, to, now);
  // Bind the confirmation to this account and this year's source data. Changes
  // to write times matter only if the displayed winner or clock minute changes.
  const usage = rows.map(({ updated_at, ...row }) => row);
  const snapshot = await digest([userId, from, to, usage, report.latest_upload]);
  return { year, current_year: currentYear, years, from, to, ...report, snapshot };
}

export async function annualShare(env, user, origin, body) {
  if (!Number.isInteger(body?.year) || typeof body.year_snapshot !== 'string' ||
      (body.style !== undefined && body.style !== 'annual') ||
      Object.keys(body).some(key => !['year', 'year_snapshot', 'style'].includes(key)))
    return jsonError(400, '年度回顾分享参数无效');
  const report = await loadAnnual(env, user.id, body.year);
  if (report instanceof Response) return report;
  if (body.year_snapshot !== report.snapshot)
    return Response.json({ error: '年度回顾已有更新，请刷新后重新分享', code: 'YEAR_CHANGED' }, { status: 409 });
  if (!report.reported_days)
    return Response.json({ error: '这一年还没有同步记录', code: 'NO_USAGE' }, { status: 400 });

  // Keep even the stored public snapshot free of daily dates and preferences.
  const { year, from, to, reported_days, summary: { tokens, requests, active_days } } = report;
  return saveShare(env, user.id, {
    style: 'annual',
    user: { nickname: user.nickname?.trim() || 'AI 玩家',
      avatar_url: user.avatar_path ? `${origin}/avatars/${user.avatar_path}` : null },
    usage: { year, from, to, timezone: 'Asia/Shanghai', token_basis: 'upstream_total',
      summary: { tokens, requests, active_days }, reported_days },
  });
}
