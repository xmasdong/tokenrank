// An older client that has not been heard from for a day, or whose local stats have not advanced for three days,
// has most likely stopped syncing; on macOS usually because Homebrew upgraded Node and removed the version the
// background service named, so it cannot start after a restart. The update command repairs that. Up-to-date clients
// are never flagged: a computer that is asleep or off looks the same from here.
const DAY = 86400000;
const bjDay = now => new Date(now + 8 * 3600000).toISOString().slice(0, 10);

function stall(health, now = Date.now()) {
  if (!health || !health.supported || !health.update_available || health.state === 'stopped') return null;
  if (health.last_seen_at && now - health.last_seen_at > DAY) return { kind: 'silent', days: Math.floor((now - health.last_seen_at) / DAY) };
  const source = Date.parse((health.source_day || '') + 'T00:00:00Z'), today = Date.parse(bjDay(now) + 'T00:00:00Z');
  if (Number.isFinite(source) && today - source >= 3 * DAY) return { kind: 'stale', day: health.source_day };
  return null;
}

// `how` is the action: a modal copies the command itself, the connect page points to 使用说明.
function advice(health, found, how) {
  const mac = health.platform === 'darwin', win = health.platform === 'win32';
  const where = win ? ' PowerShell ' : '终端';
  if (found.kind === 'silent') {
    return mac ? `已经 ${found.days} 天没收到这台 Mac 的同步。常见原因是 Homebrew 升级了 Node，电脑重启后后台无法启动。${how}在${where}运行一次即可修复，会顺带重算本机用量。`
      : `已经 ${found.days} 天没收到这台电脑的同步，后台可能已停止。${how}在${where}运行一次即可恢复，会顺带重算本机用量。`;
  }
  const [, m, d] = found.day.split('-').map(Number);
  return `电脑在线，但本机统计停在 ${m} 月 ${d} 日。如果这几天用过 AI 工具，多半是原版采集已停止${mac ? '（常见于 Homebrew 升级 Node 后重启）' : ''}。${how}在${where}运行一次即可修复。`;
}

module.exports = { stall, advice };
