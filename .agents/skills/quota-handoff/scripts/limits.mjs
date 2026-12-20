export const DEFAULT_LIMIT = 15;
export const DEFAULT_LIMITS = Object.freeze({ weekly: DEFAULT_LIMIT, short: DEFAULT_LIMIT });

const invalidLimit = () => new Error('预警线需为大于 0 且小于 100 的数字（例如 15）。');
const invalidLimits = () => new Error('预警线需为 1 个或 2 个大于 0 且小于 100 的数字（用空格分隔：周额度 短额度，例如 5 10）。');
const cleanPercent = value => Number(value.toPrecision(12));

export function parseLimit(value) {
  let text = value;
  if (typeof text === 'string') {
    text = text.trim();
    if (text.endsWith('%')) text = text.slice(0, -1).trim();
  }
  if (typeof text !== 'number' && typeof text !== 'string') throw invalidLimit();
  if (typeof text === 'string' && !/^\d+(?:\.\d+)?$/.test(text)) throw invalidLimit();
  const number = typeof text === 'number' ? text : Number(text);
  if (!Number.isFinite(number) || number <= 0 || number >= 100) throw invalidLimit();
  return number;
}

export function parseLimits(input) {
  if (typeof input === 'number') {
    const n = parseLimit(input);
    return { weekly: n, short: n };
  }
  if (typeof input === 'string') {
    const parts = input.trim().split(/\s+/).filter(Boolean);
    if (parts.length === 1) {
      const n = parseLimit(parts[0]);
      return { weekly: n, short: n };
    }
    if (parts.length === 2) return { weekly: parseLimit(parts[0]), short: parseLimit(parts[1]) };
    throw invalidLimits();
  }
  if (Array.isArray(input)) {
    if (input.length === 1) {
      const n = parseLimit(input[0]);
      return { weekly: n, short: n };
    }
    if (input.length === 2) return { weekly: parseLimit(input[0]), short: parseLimit(input[1]) };
    throw invalidLimits();
  }
  if (input && typeof input === 'object') {
    const prototype = Object.getPrototypeOf(input);
    if (prototype !== Object.prototype && prototype !== null) throw invalidLimits();
    if ('weekly' in input || 'short' in input) {
      if (input.weekly === undefined || input.short === undefined) throw invalidLimits();
      return { weekly: parseLimit(input.weekly), short: parseLimit(input.short) };
    }
    if ('limit' in input) {
      const n = parseLimit(input.limit);
      return { weekly: n, short: n };
    }
  }
  throw invalidLimits();
}

export function thresholdForWindow(windowName, limits) {
  const w = typeof windowName === 'string' ? windowName.trim().toLowerCase() : '';
  const minutes = /^(\d+)m$/.exec(w);
  const days = /^(\d+)d$/.exec(w);
  const hours = /^(\d+)h$/.exec(w);
  if (w === 'weekly' || /week|7d/.test(w) ||
      (minutes && Number(minutes[1]) >= 10080) ||
      (days && Number(days[1]) >= 7) ||
      (hours && Number(hours[1]) >= 168)) {
    return limits.weekly;
  }
  if (w === '5h' || w === 'daily' || w === 'day' || /hour|day/.test(w) ||
      (minutes && Number(minutes[1]) < 10080) ||
      (hours && Number(hours[1]) < 168) ||
      (days && Number(days[1]) < 7)) {
    return limits.short;
  }
  return Math.max(limits.weekly, limits.short);
}

// Keep full precision. Exactly the threshold is still usable.
export function select(windows, thresholds = DEFAULT_LIMITS) {
  const limits = parseLimits(thresholds);
  if (!windows?.length || windows.some(item =>
    !Number.isFinite(item?.remainingPercent) || item.remainingPercent < 0 || item.remainingPercent > 100)) {
    throw new Error('未取得有效的订阅额度，请检查登录状态与 CLI 版本。');
  }
  const evaluated = windows.map(item => {
    const threshold = thresholdForWindow(item.window, limits);
    const margin = item.remainingPercent - threshold;
    return { item, threshold, handoff: item.remainingPercent < threshold, margin };
  });
  const triggered = evaluated.filter(item => item.handoff);
  let chosen;
  if (triggered.length) {
    chosen = triggered.reduce((a, b) =>
      a.item.remainingPercent !== b.item.remainingPercent
        ? (a.item.remainingPercent < b.item.remainingPercent ? a : b)
        : (a.threshold >= b.threshold ? a : b));
  } else {
    chosen = evaluated.reduce((a, b) =>
      a.margin !== b.margin
        ? (a.margin < b.margin ? a : b)
        : (a.item.remainingPercent <= b.item.remainingPercent ? a : b));
  }
  return {
    action: triggered.length ? 'handoff' : 'continue',
    threshold: chosen.threshold,
    limits,
    ...chosen.item,
  };
}

export function codexLimit(result, thresholds = DEFAULT_LIMITS) {
  const limits = result?.rateLimitsByLimitId?.codex ?? result?.rateLimits;
  const windows = [limits?.primary, limits?.secondary].filter(Boolean);
  return select(windows.map(({ windowDurationMins: minutes, usedPercent, resetsAt }) => ({
    window: minutes === 300 ? '5h' : minutes === 1440 ? 'daily' : minutes === 10080 ? 'weekly' : minutes ? `${minutes}m` : 'unspecified',
    remainingPercent: Number.isFinite(usedPercent) ? cleanPercent(100 - usedPercent) : NaN,
    resetAt: Number.isFinite(resetsAt) ? new Date(resetsAt * 1000).toISOString() : null,
  })), thresholds);
}

export function agyLimit(result, group, thresholds = DEFAULT_LIMITS) {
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
        remainingPercent: Number.isFinite(fraction) ? cleanPercent(fraction * 100) : NaN,
        resetAt: bucket.reset_time || null,
      });
    }
  }
  if (group && !windows.length) throw new Error('未匹配到 agy 额度组，请核对组名。');
  return select(windows, thresholds);
}

function optionalPercent(object, field) {
  const value = object[field];
  if (value === undefined || value === null) return null;
  if (typeof value !== 'number' && typeof value !== 'string') invalidDevinField();
  if (typeof value === 'string' && !/^\d+(?:\.\d+)?$/.test(value)) invalidDevinField();
  const number = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(number) || number < 0 || number > 100) invalidDevinField();
  return number;
}

function optionalResetAt(object, field) {
  const value = object[field];
  if (value === undefined || value === null) return null;
  if (typeof value !== 'number' && typeof value !== 'string') invalidDevinField();
  if (typeof value === 'string' && !/^\d+$/.test(value)) invalidDevinField();
  const seconds = typeof value === 'number' ? value : Number(value);
  if (!Number.isSafeInteger(seconds) || seconds < 0) invalidDevinField();
  return new Date(seconds * 1000).toISOString();
}

function invalidDevinField() {
  throw new Error('Devin 返回的额度字段无效，请检查 CLI 版本。');
}

export function devinLimit(result, thresholds = DEFAULT_LIMITS) {
  const planStatus = result?.userStatus?.planStatus;
  if (!planStatus || typeof planStatus !== 'object') {
    throw new Error('Devin 未返回订阅额度，请检查登录状态。');
  }
  const planInfo = planStatus.planInfo && typeof planStatus.planInfo === 'object' ? planStatus.planInfo : {};
  if (typeof planInfo.billingStrategy === 'string' && planInfo.billingStrategy &&
      planInfo.billingStrategy !== 'BILLING_STRATEGY_QUOTA') {
    throw new Error('当前 Devin 账户不是按额度窗口计费，无法读取剩余额度百分比。');
  }
  const quotaField = field => planInfo[field] !== undefined ? planInfo[field] : planStatus[field];
  const quotaObject = new Proxy({}, { get: (_, field) => quotaField(field) });
  const windows = [];
  if (quotaField('hideDailyQuota') !== true) {
    const remainingPercent = optionalPercent(quotaObject, 'dailyQuotaRemainingPercent');
    const resetAt = optionalResetAt(quotaObject, 'dailyQuotaResetAtUnix');
    if (remainingPercent !== null || resetAt !== null) {
      windows.push({ window: 'daily', remainingPercent: remainingPercent ?? 0, resetAt });
    }
  }
  if (quotaField('hideWeeklyQuota') !== true) {
    const remainingPercent = optionalPercent(quotaObject, 'weeklyQuotaRemainingPercent');
    const resetAt = optionalResetAt(quotaObject, 'weeklyQuotaResetAtUnix');
    if (remainingPercent !== null || resetAt !== null) {
      windows.push({ window: 'weekly', remainingPercent: remainingPercent ?? 0, resetAt });
    }
  }
  if (!windows.length) throw new Error('Devin 未返回可用的日/周额度窗口，请检查订阅类型与登录状态。');
  return select(windows, thresholds);
}
