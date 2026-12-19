// Keep full precision for the threshold. Exactly 15% is still usable.
function select(windows) {
  const fiveHour = windows.filter(item => item.window === '5h');
  const candidates = fiveHour.length ? fiveHour : windows;
  if (!candidates.length || candidates.some(({ remainingPercent: n }) =>
    !Number.isFinite(n) || n < 0 || n > 100)) {
    throw new Error('未取得有效的订阅额度，请检查登录状态与 CLI 版本。');
  }
  const limit = candidates.reduce((a, b) => a.remainingPercent <= b.remainingPercent ? a : b);
  return { action: limit.remainingPercent < 15 ? 'handoff' : 'continue', ...limit };
}

export function codexLimit(result) {
  const limits = result?.rateLimitsByLimitId?.codex ?? result?.rateLimits;
  const windows = [limits?.primary, limits?.secondary].filter(Boolean);
  return select(windows.map(({ windowDurationMins: minutes, usedPercent, resetsAt }) => ({
    window: minutes === 300 ? '5h' : minutes === 10080 ? 'weekly' : minutes ? `${minutes}m` : 'unspecified',
    remainingPercent: Number.isFinite(usedPercent) ? 100 - usedPercent : NaN,
    resetAt: Number.isFinite(resetsAt) ? new Date(resetsAt * 1000).toISOString() : null,
  })));
}

export function agyLimit(result, group) {
  const groups = result?.command?.data?.groups;
  if (!Array.isArray(groups) || (result.status && result.status !== 'SUCCESS')) {
    throw new Error('agy 未返回订阅额度，请检查登录状态与 agy usage --json。');
  }
  const key = group?.toLowerCase();
  const windows = [];
  for (const { name, buckets } of groups) {
    if (!Array.isArray(buckets)) continue;
    if (key && name?.toLowerCase() !== key &&
        !buckets.some(b => b.id?.toLowerCase().startsWith(key + '-'))) continue;
    for (const bucket of buckets) {
      const fraction = bucket.remaining_fraction;
      windows.push({
        group: name,
        window: bucket.window,
        remainingPercent: Number.isFinite(fraction) ? fraction * 100 : NaN,
        resetAt: bucket.reset_time || null,
      });
    }
  }
  if (group && !windows.length) throw new Error('未匹配到 agy 额度组，请核对组名。');
  return select(windows);
}
