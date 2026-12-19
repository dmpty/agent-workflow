import { lstatSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { readAgy, readCodex, readDevin } from './clients.mjs';
import { agyLimit, codexLimit, DEFAULT_LIMIT, devinLimit, parseLimit } from './limits.mjs';

function loadThreshold() {
  const file = fileURLToPath(new URL('../config.json', import.meta.url));
  const entry = lstatSync(file, { throwIfNoEntry: false });
  if (!entry) return DEFAULT_LIMIT;
  if (entry.isSymbolicLink() || !entry.isFile()) throw new Error('额度配置文件不可用，请重新安装 quota-handoff。');
  let data;
  try {
    data = JSON.parse(readFileSync(file, 'utf8'));
    return parseLimit(data?.limit);
  } catch (error) {
    if (error.message.startsWith('预警线')) throw error;
    throw new Error('额度配置文件不是有效 JSON，请修复 config.json。');
  }
}

function startHandoff(provider, limit) {
  const file = fileURLToPath(new URL('../../../../.docs/handoff.md', import.meta.url));
  if (!lstatSync(dirname(file)).isDirectory()) throw new Error('进度目录不可用。');
  const existing = lstatSync(file, { throwIfNoEntry: false });
  if (existing?.isFile()) return 'existing';
  if (existing) throw new Error('交接路径不可用。');
  const source = limit.group ? `${provider} (${limit.group})` : provider;
  writeFileSync(file, `# 待接手

${new Date().toISOString()} · ${source} · ${limit.window} 剩余 ${limit.remainingPercent}%（预警线 ${limit.threshold}%）
${limit.resetAt ? '预计重置时间为 ' + limit.resetAt + '\n' : ''}
[项目进度](progress.md)

- 当前目标与范围：
- 已完成、改动位置与工作区状态：
- 验证结果与未验证项：
- 阻塞与恢复条件：
- 下一步具体操作：
`, { flag: 'wx' });
  return 'created';
}

const [provider, group, ...extra] = process.argv.slice(2);
try {
  if (!['codex', 'agy', 'devin'].includes(provider) ||
      (provider !== 'agy' && group !== undefined) || extra.length) {
    throw new Error('用法为 node check.mjs codex、node check.mjs agy [额度组] 或 node check.mjs devin。');
  }
  const threshold = loadThreshold();
  const limit = provider === 'codex'
    ? codexLimit(await readCodex(), threshold)
    : provider === 'agy'
      ? agyLimit(await readAgy(), group, threshold)
      : devinLimit(await readDevin(), threshold);
  if (limit.action === 'handoff') {
    process.exitCode = 15;
    try {
      limit.draft = startHandoff(provider, limit);
    } catch {
      limit.draft = 'failed';
      limit.message = '无法创建交接草稿，请检查 .docs 目录和权限并手动交接。';
    }
  }
  console.log(JSON.stringify({ provider, ...limit }));
} catch (error) {
  process.exitCode = 2;
  console.log(JSON.stringify({ action: 'unknown', message: error.message }));
}
