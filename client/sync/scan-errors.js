// Summarize upstream per-file scan failures by tool and reason. Paths are replaced, since they name the
// user's projects and sessions and this text is often pasted into chats.
export function describeScanErrors(stats) {
  const parts = [];
  let total = 0;
  for (const [tool, item] of Object.entries(stats || {})) {
    if (!item?.parse_errors) continue;
    total += item.parse_errors;
    const reason = String(item.last_error || '').replace(/^\d{4}-\d{2}-\d{2}T\S+\s*/, '')
      .replace(/(?:[A-Za-z]:)?[\\/][^\s'"`,;)]+/g, '<路径>').trim().slice(0, 120);
    parts.push(`${tool} ${item.parse_errors} 个${reason ? `：${reason}` : ''}`);
  }
  return total ? { total, text: `原版有 ${total} 个文件扫描失败（${parts.join('；')}）` } : null;
}

// token-watcher 1.9.7+ reads sessions.cwd and session_model_usage, which older Hermes databases lack, so every scan
// on such a machine fails one file. Those databases have no usage to count, and collectors before 1.9.7 never counted
// Hermes, so the rebuilt history loses nothing by going ahead without it. Any other failure still stops the rebuild.
const OLD_HERMES = /no such (?:column: cwd|table: session_model_usage)\b/;
export function withoutOldHermes(stats) {
  const hermes = stats?.hermes;
  if (!hermes?.parse_errors || !OLD_HERMES.test(String(hermes.last_error || ''))) return { stats, note: null };
  const { hermes: _, ...rest } = stats;
  return { stats: rest, note: '本机 Hermes 数据库是旧版，没有用量表，原版无法读取；本次重算跳过 Hermes（此前版本也未统计 Hermes），其他工具照常。' };
}
