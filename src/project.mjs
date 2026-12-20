import { spawnSync } from 'node:child_process';
import { existsSync, lstatSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import {
  AGENTS_END,
  AGENTS_START,
  agentsStartMarker,
  documents,
  LEGACY_AGENTS_START,
  PACKAGE_VERSION,
} from './documents.mjs';
import { DEFAULT_LIMIT, DEFAULT_LIMITS, parseLimit, parseLimits } from '../.agents/skills/quota-handoff/scripts/limits.mjs';

export { DEFAULT_LIMIT, DEFAULT_LIMITS, parseLimit, parseLimits };
export { AGENTS_END, AGENTS_START, agentsStartMarker, LEGACY_AGENTS_START, PACKAGE_VERSION };

const skill = '.agents/skills/quota-handoff';
const resources = ['SKILL.md', 'agents/openai.yaml', 'scripts/check.mjs', 'scripts/clients.mjs', 'scripts/limits.mjs'];
const strategies = ['error', 'overwrite', 'append', 'skip'];

export const REPO_URL = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).repository.url;

export const SEMVER_RE = /^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?$/;

export function compareVersions(a, b) {
  const left = SEMVER_RE.exec(a);
  const right = SEMVER_RE.exec(b);
  if (!left || !right) return null;
  for (let index = 1; index <= 3; index++) {
    const difference = Number(left[index]) - Number(right[index]);
    if (difference) return difference < 0 ? -1 : 1;
  }
  const leftPre = left[4];
  const rightPre = right[4];
  if (!leftPre && !rightPre) return 0;
  if (!leftPre) return 1;
  if (!rightPre) return -1;
  const leftParts = leftPre.split('.');
  const rightParts = rightPre.split('.');
  for (let index = 0; index < Math.max(leftParts.length, rightParts.length); index++) {
    if (leftParts[index] === undefined) return -1;
    if (rightParts[index] === undefined) return 1;
    const x = leftParts[index];
    const y = rightParts[index];
    const xNumeric = /^\d+$/.test(x);
    const yNumeric = /^\d+$/.test(y);
    if (xNumeric && yNumeric) {
      const difference = Number(x) - Number(y);
      if (difference) return difference < 0 ? -1 : 1;
    } else if (xNumeric) return -1;
    else if (yNumeric) return 1;
    else if (x !== y) return x < y ? -1 : 1;
  }
  return 0;
}

export function remotePackageUrl(repoUrl = REPO_URL) {
  const text = String(repoUrl || '').replace(/^git\+/, '').replace(/\/$/, '');
  let match = /^https:\/\/github\.com\/([^/]+)\/([^/]+)$/.exec(text);
  if (!match) match = /^git@github\.com:([^/]+)\/([^/]+)$/.exec(text);
  if (!match) return null;
  const repo = match[2].replace(/\.git$/, '');
  return `https://raw.githubusercontent.com/${match[1]}/${repo}/main/package.json`;
}

export async function checkLatestVersion({ repoUrl = REPO_URL, fetchImpl = fetch, timeoutMs = 5000 } = {}) {
  const url = remotePackageUrl(repoUrl);
  if (!url) return { ok: false, currentVersion: PACKAGE_VERSION, latestVersion: null, hasUpdate: null, error: '无法解析远程仓库地址。' };
  let response;
  try {
    response = await fetchImpl(url, {
      redirect: 'error',
      signal: AbortSignal.timeout(timeoutMs),
      headers: { accept: 'application/json' },
    });
  } catch (error) {
    return {
      ok: false,
      currentVersion: PACKAGE_VERSION,
      latestVersion: null,
      hasUpdate: null,
      error: error?.name === 'TimeoutError' ? '检查超时' : '网络不可用',
    };
  }
  if (!response?.ok) {
    return { ok: false, currentVersion: PACKAGE_VERSION, latestVersion: null, hasUpdate: null, error: `HTTP ${response?.status}` };
  }
  let data;
  try {
    data = await response.json();
  } catch {
    return { ok: false, currentVersion: PACKAGE_VERSION, latestVersion: null, hasUpdate: null, error: '远程版本信息无效' };
  }
  if (typeof data?.version !== 'string' || !SEMVER_RE.test(data.version)) {
    return { ok: false, currentVersion: PACKAGE_VERSION, latestVersion: null, hasUpdate: null, error: '远程版本信息无效' };
  }
  const comparison = compareVersions(data.version, PACKAGE_VERSION);
  return { ok: true, currentVersion: PACKAGE_VERSION, latestVersion: data.version, hasUpdate: comparison > 0, comparison };
}

export function validRemote(value) {
  if (!value || value.startsWith('-') || /[^a-zA-Z0-9_.~%+@:/-]/.test(value)) return false;
  if (/^[\w.-]+@[\w.-]+:[\w.~%+/-]+$/.test(value)) return true;
  if (!/^(https|ssh):\/\/[^/]+\/.+/.test(value)) return false;
  try {
    const url = new URL(value);
    return !url.password && (url.protocol === 'ssh:' || !url.username)
      && url.pathname !== '/';
  } catch {
    return false;
  }
}

// Git searches parent directories. Never attach a new project's origin to one of them.
function configureGit(root, remote) {
  function git(...args) {
    const result = spawnSync('git', args, { cwd: root, encoding: 'utf8', windowsHide: true });
    if (result.error) throw new Error('无法运行 Git，请检查安装和 PATH。');
    if (result.status !== 0) throw new Error(`git ${args[0]} 失败，请检查仓库和权限。`);
    return result.stdout.trim();
  }

  if (process.env.GIT_DIR || process.env.GIT_WORK_TREE || process.env.GIT_COMMON_DIR) {
    throw new Error('请清除覆盖仓库位置的 Git 环境变量后重试。');
  }
  git('--version');
  let existing = false;
  for (let dir = root; ; dir = dirname(dir)) {
    if (lstatSync(join(dir, '.git'), { throwIfNoEntry: false })) {
      existing = true;
      if (relative(root, realpathSync.native(git('rev-parse', '--show-toplevel')))) {
        throw new Error('当前目录在其他仓库内。请在仓库根目录运行，或选择由用户管理 Git。');
      }
      break;
    }
    if (dirname(dir) === dir) break;
  }
  const add = remote && (!existing || !git('remote').split(/\r?\n/).includes('origin'));
  if (remote && !add) {
    const fetch = git('remote', 'get-url', '--all', 'origin');
    const push = git('remote', 'get-url', '--push', '--all', 'origin');
    if (fetch !== remote || push !== remote) {
      throw new Error('已有 origin 的拉取或推送地址与输入不一致，已保留原配置。');
    }
  }

  const changes = [];
  if (!existing) {
    git('init');
    changes.push('已初始化 Git 仓库。');
  }
  if (add) {
    git('remote', 'add', 'origin', remote);
    changes.push('已添加 origin。');
  }
  return changes;
}

export function checkPathSafety(root, relPath) {
  let current = root;
  const parts = relPath.split('/');
  const targetPath = join(root, ...parts);
  for (let index = 0; index < parts.length; index++) {
    current = join(current, parts[index]);
    const entry = lstatSync(current, { throwIfNoEntry: false });
    if (!entry) return { entry: null, path: targetPath };
    if (entry.isSymbolicLink()) throw new Error(`拒绝通过符号链接写入 ${relPath}。`);
    if (index < parts.length - 1 && !entry.isDirectory()) {
      throw new Error(`${relPath} 的上级路径不是目录。`);
    }
    if (index === parts.length - 1 && !entry.isFile()) {
      throw new Error(`${relPath} 不是普通文件。`);
    }
  }
  return { entry: lstatSync(current), path: current };
}

function normalize(text) {
  return text.replaceAll('\r\n', '\n');
}

export const START_LINE_RE = /^<!-- agent-workflow:start(?:\s+v(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?))?\s*-->$/;
export const START_GLOBAL_RE = /^<!-- agent-workflow:start(?:\s+v(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?))?\s*-->$/gm;
export const END_GLOBAL_RE = /^<!-- agent-workflow:end -->$/gm;

export function findManagedBlock(normalizedText) {
  START_GLOBAL_RE.lastIndex = 0;
  END_GLOBAL_RE.lastIndex = 0;
  const starts = [...normalizedText.matchAll(START_GLOBAL_RE)];
  const ends = [...normalizedText.matchAll(END_GLOBAL_RE)];
  if (starts.length !== 1 || ends.length !== 1) return null;
  const [startMatch] = starts;
  const [endMatch] = ends;
  if (!(startMatch.index < endMatch.index)) return null;
  return { start: startMatch.index, end: endMatch.index + AGENTS_END.length, version: startMatch[1] ?? null };
}

export function replaceManagedBlock(existingText, generatedContent) {
  const normalized = normalize(existingText);
  const block = findManagedBlock(normalized);
  if (!block) return null;
  const replaced = normalized.slice(0, block.start) +
    generatedContent.trimEnd() +
    normalized.slice(block.end);
  return { normalized, replaced, changed: replaced !== normalized };
}

function classifyAgentsText(existingText, generatedContent) {
  const normalized = normalize(existingText);
  if (normalized === generatedContent) return { state: 'same' };
  const managed = replaceManagedBlock(existingText, generatedContent);
  if (managed) {
    return {
      state: managed.replaced === managed.normalized ? 'same' : 'managed',
      managed,
    };
  }
  return { state: 'different' };
}

function findRawManagedBlock(text) {
  const starts = [];
  const ends = [];
  let position = 0;
  while (position < text.length) {
    const newline = text.indexOf('\n', position);
    const lineEnd = newline === -1 ? text.length : newline + 1;
    let contentEnd = lineEnd;
    if (contentEnd > position && text[contentEnd - 1] === '\n') contentEnd--;
    if (contentEnd > position && text[contentEnd - 1] === '\r') contentEnd--;
    const line = text.slice(position, contentEnd);
    if (START_LINE_RE.test(line)) starts.push(position);
    if (line === AGENTS_END) ends.push({ index: position, end: contentEnd });
    position = lineEnd;
  }
  if (starts.length !== 1 || ends.length !== 1) return null;
  if (!(starts[0] < ends[0].index)) return null;
  return { start: starts[0], end: ends[0].end };
}

function sameContent(path, content) {
  return normalize(readFileSync(path, 'utf8')) === content;
}

function mergedAgents(existing, generated) {
  const base = normalize(existing).trimEnd();
  return base ? `${base}\n\n${generated}` : generated;
}

function validateStrategy(agentsStrategy) {
  if (!strategies.includes(agentsStrategy)) {
    throw new Error('AGENTS.md 处理方式必须为 overwrite、append、skip 或 error。');
  }
}

export function inspectAgents(directory, generatedContent) {
  const root = realpathSync.native(directory);
  const { entry, path } = checkPathSafety(root, 'AGENTS.md');
  if (!entry) return 'missing';
  return classifyAgentsText(readFileSync(path, 'utf8'), generatedContent).state;
}

export function inspectProjectMarker(directory) {
  const root = realpathSync.native(directory);
  const target = checkPathSafety(root, 'AGENTS.md');
  if (!target.entry) return { exists: false, managed: false, version: null };
  const block = findManagedBlock(normalize(readFileSync(target.path, 'utf8')));
  return { exists: true, managed: Boolean(block), version: block?.version ?? null };
}

export function hasManagedAgents(directory) {
  return inspectProjectMarker(directory).managed;
}

function resourceContent(name) {
  return readFileSync(new URL('../' + skill + '/' + name, import.meta.url), 'utf8').replaceAll('\r\n', '\n');
}

function writePlanned(writes) {
  for (const write of writes) {
    mkdirSync(dirname(write.path), { recursive: true });
    writeFileSync(write.path, write.content, write.create ? { flag: 'wx' } : undefined);
  }
}

export function initialize(directory, {
  git = false,
  remote,
  tasks = false,
  quota = true,
  limit,
  limits,
  agentsStrategy = 'error',
} = {}) {
  if (remote !== undefined && !validRemote(remote)) {
    throw new Error('请输入有效的 HTTPS 或 SSH 仓库地址，勿包含密码或令牌。');
  }
  validateStrategy(agentsStrategy);
  const installQuota = Boolean(quota);
  const parsedLimits = installQuota ? parseLimits(limits ?? limit ?? DEFAULT_LIMITS) : null;
  const root = realpathSync.native(directory);
  const manageGit = git || Boolean(remote);
  const files = documents({ git: manageGit, remote, tasks, quota: installQuota, limits: parsedLimits });
  if (installQuota) {
    for (const name of resources) files[`${skill}/${name}`] = resourceContent(name);
    files[`${skill}/config.json`] = JSON.stringify({ weekly: parsedLimits.weekly, short: parsedLimits.short }, null, 2) + '\n';
  }

  const writes = [];
  const created = [];
  const updated = [];
  const skipped = [];
  for (const [path, content] of Object.entries(files)) {
    const target = checkPathSafety(root, path);
    if (!target.entry) {
      writes.push({ ...target, content, create: true });
      created.push(path);
      continue;
    }
    if (sameContent(target.path, content)) continue;
    if (path === 'AGENTS.md') {
      const existing = readFileSync(target.path, 'utf8');
      const agents = classifyAgentsText(existing, content);
      if (agents.state === 'same') continue;
      if (agents.state === 'managed') {
        if (agentsStrategy === 'skip') {
          skipped.push(path);
        } else {
          writes.push({
            ...target,
            content: agentsStrategy === 'overwrite' ? content : agents.managed.replaced,
          });
          updated.push(path);
        }
        continue;
      }
      if (agentsStrategy === 'error') throw new Error('AGENTS.md 已存在且内容不同，未覆盖。请先选择处理方式。');
      if (agentsStrategy === 'skip') {
        skipped.push(path);
      } else {
        writes.push({ ...target, content: agentsStrategy === 'append' ? mergedAgents(existing, content) : content });
        updated.push(path);
      }
      continue;
    }
    // Progress belongs to the project once created, even if the skill is reinstalled.
    if (path === '.docs/progress.md') continue;
    throw new Error(`${path} 已存在且内容不同，未覆盖。请先检查并手动合并。`);
  }

  const changes = manageGit ? configureGit(root, remote) : [];
  writePlanned(writes);
  return { created, updated, skipped, changes };
}

export function hasInstalledSkill(directory) {
  const root = realpathSync.native(directory);
  for (const name of ['SKILL.md', 'scripts/check.mjs']) {
    const { entry } = checkPathSafety(root, `${skill}/${name}`);
    if (entry?.isFile()) return true;
  }
  return false;
}

function readAgents(root) {
  const target = checkPathSafety(root, 'AGENTS.md');
  return target.entry ? readFileSync(target.path, 'utf8') : null;
}

function readConfigLimits(root) {
  const target = checkPathSafety(root, `${skill}/config.json`);
  if (!target.entry) return null;
  let data;
  try {
    data = JSON.parse(readFileSync(target.path, 'utf8'));
  } catch {
    throw new Error('额度配置文件不是有效 JSON，请修复 config.json。');
  }
  return parseLimits(data);
}

function agentsConfigInfo(agents) {
  const normalized = normalize(agents);
  const block = findManagedBlock(normalized);
  return {
    text: block ? normalized.slice(block.start, block.end) : agents,
    version: block?.version ?? null,
  };
}

export function detectProjectConfig(directory) {
  const root = realpathSync.native(directory);
  const quota = hasInstalledSkill(root);
  const agents = readAgents(root);
  const agentsInfo = agents === null ? null : agentsConfigInfo(agents);
  const agentsSource = agentsInfo?.text ?? null;
  let limits = null;
  if (quota) {
    limits = readConfigLimits(root);
    if (limits === null) {
      limits = inferLimits(agentsSource).values;
    }
  }
  const tasksTarget = checkPathSafety(root, '.docs/tasks/template.md');
  let git = false;
  let remote;
  if (agentsSource !== null) {
    const remoteMatch = agentsSource.match(/推送前核对目标为 `([^`]+)`/);
    if (remoteMatch && validRemote(remoteMatch[1])) {
      git = true;
      remote = remoteMatch[1];
    } else if (agentsSource.includes('授权仅限本地提交') || agentsSource.includes('按路径暂存本次交付物和文档')) {
      git = true;
    }
  }
  return { quota, limits, tasks: Boolean(tasksTarget.entry), git, remote, version: agentsInfo?.version ?? null };
}

export function updateProject(directory, { agentsStrategy = 'error' } = {}) {
  validateStrategy(agentsStrategy);
  const root = realpathSync.native(directory);
  if (!hasManagedAgents(root)) return { installed: false, created: [], updated: [], skipped: [] };
  const detected = detectProjectConfig(root);
  const generatedAgents = documents({ ...detected, version: PACKAGE_VERSION })['AGENTS.md'];

  const resourceTargets = detected.quota
    ? resources.map(name => ({ name, target: checkPathSafety(root, `${skill}/${name}`) }))
    : [];
  const configTarget = detected.quota ? checkPathSafety(root, `${skill}/config.json`) : null;
  const agentsTarget = checkPathSafety(root, 'AGENTS.md');
  const agents = classifyAgentsText(readFileSync(agentsTarget.path, 'utf8'), generatedAgents);
  const agentsState = agents.state;

  const writes = [];
  const created = [];
  const updated = [];
  const skipped = [];
  for (const { name, target } of resourceTargets) {
    const path = `${skill}/${name}`;
    const content = resourceContent(name);
    if (!target.entry) {
      writes.push({ ...target, content, create: true });
      created.push(path);
    } else if (!sameContent(target.path, content)) {
      writes.push({ ...target, content });
      updated.push(path);
    }
  }
  if (detected.quota && !configTarget.entry) {
    const path = `${skill}/config.json`;
    writes.push({ ...configTarget, content: JSON.stringify({ weekly: detected.limits.weekly, short: detected.limits.short }, null, 2) + '\n', create: true });
    created.push(path);
  }
  if (agentsState === 'managed') {
    if (agentsStrategy === 'skip') {
      skipped.push('AGENTS.md');
    } else {
      writes.push({
        ...agentsTarget,
        content: agentsStrategy === 'overwrite' ? generatedAgents : agents.managed.replaced,
      });
      updated.push('AGENTS.md');
    }
  }
  writePlanned(writes);
  return { installed: true, created, updated, skipped, config: detected };
}

export function setProjectLimit(directory, rawWeekly, rawShort) {
  const limits = rawShort !== undefined ? parseLimits([rawWeekly, rawShort]) : parseLimits(rawWeekly);
  const root = realpathSync.native(directory);
  if (!hasInstalledSkill(root)) {
    throw new Error('当前目录未检测到 quota-handoff 技能，请先运行 agent-workflow 初始化。');
  }
  const configTarget = checkPathSafety(root, `${skill}/config.json`);
  const agentsTarget = checkPathSafety(root, 'AGENTS.md');
  const updated = [];
  writeFileSync(configTarget.path, JSON.stringify({ weekly: limits.weekly, short: limits.short }, null, 2) + '\n');
  updated.push(`${skill}/config.json`);
  if (agentsTarget.entry) {
    const text = readFileSync(agentsTarget.path, 'utf8');
    const pattern = /周额度低于\s*\d+(?:\.\d+)?%\s*或短额度（5h\/天）低于\s*\d+(?:\.\d+)?%(?=\s*时停止后续任务)|(?:优先看 5 小时剩余额度（无 5 小时窗口时看其他窗口最低值），)?低于\s*\d+(?:\.\d+)?%(?=\s*时停止后续任务)/g;
    const replacement = `周额度低于 ${limits.weekly}% 或短额度（5h/天）低于 ${limits.short}%`;
    const block = findRawManagedBlock(text);
    let next;
    if (block) {
      const inner = text.slice(block.start, block.end).replace(pattern, replacement);
      next = text.slice(0, block.start) + inner + text.slice(block.end);
    } else {
      next = text.replace(pattern, replacement);
    }
    if (next !== text) {
      writeFileSync(agentsTarget.path, next);
      updated.push('AGENTS.md');
    }
  }
  return { limits, updated };
}

function inferLimits(agentsSource) {
  const dualMatch = agentsSource?.match(/周额度低于\s*(\d+(?:\.\d+)?)%\s*或短额度（5h\/天）低于\s*(\d+(?:\.\d+)?)%\s*时停止后续任务/);
  const legacyMatch = dualMatch ? null : agentsSource?.match(/低于\s*(\d+(?:\.\d+)?)%\s*时停止后续任务/);
  try {
    if (dualMatch) return { values: parseLimits([dualMatch[1], dualMatch[2]]), matched: true };
    if (legacyMatch) return { values: parseLimits(legacyMatch[1]), matched: true };
  } catch {
    return { values: DEFAULT_LIMITS, matched: false };
  }
  return { values: DEFAULT_LIMITS, matched: false };
}

export async function getProjectStatus(directory, { offline = false, fetchImpl, repoUrl, timeoutMs } = {}) {
  const root = realpathSync.native(directory);
  let project;
  try {
    const marker = inspectProjectMarker(root);
    const comparison = marker.version ? compareVersions(marker.version, PACKAGE_VERSION) : null;
    project = {
      exists: marker.exists,
      initialized: marker.managed,
      version: marker.version,
      needsUpdate: Boolean(marker.managed && (marker.version === null || comparison === -1)),
      aheadOfTool: Boolean(marker.managed && marker.version && comparison === 1),
      error: null,
    };
  } catch (error) {
    project = {
      exists: false,
      initialized: false,
      version: null,
      needsUpdate: false,
      aheadOfTool: false,
      error: error.message,
    };
  }

  let skillState;
  try {
    skillState = { installed: hasInstalledSkill(root), error: null };
  } catch (error) {
    skillState = { installed: false, error: error.message };
  }

  let limits = { enabled: false, values: null, source: 'disabled', error: null };
  if (skillState.installed) {
    try {
      const target = checkPathSafety(root, `${skill}/config.json`);
      if (target.entry) {
        let data;
        try {
          data = JSON.parse(readFileSync(target.path, 'utf8'));
        } catch {
          throw new Error('额度配置文件不是有效 JSON，请修复 config.json。');
        }
        try {
          limits = {
            enabled: true,
            values: parseLimits(data),
            source: data && typeof data === 'object' && ('weekly' in data || 'short' in data) ? 'config' : 'legacy-config',
            error: null,
          };
        } catch (error) {
          limits = { enabled: true, values: null, source: 'invalid', error: error.message };
        }
      } else {
        const agents = readAgents(root);
        const agentsSource = agents === null ? null : agentsConfigInfo(agents).text;
        const inferred = inferLimits(agentsSource);
        limits = {
          enabled: true,
          values: inferred.values,
          source: inferred.matched ? 'inferred' : 'default',
          error: null,
        };
      }
    } catch (error) {
      limits = { enabled: true, values: null, source: 'invalid', error: error.message };
    }
  }

  const remote = offline
    ? { skipped: true, currentVersion: PACKAGE_VERSION }
    : await checkLatestVersion({ repoUrl, fetchImpl, timeoutMs });
  return { toolVersion: PACKAGE_VERSION, remote, project, skill: skillState, limits };
}

export function getProjectLimit(directory) {
  const root = realpathSync.native(directory);
  if (!hasInstalledSkill(root)) {
    throw new Error('当前目录未检测到 quota-handoff 技能，请先运行 agent-workflow 初始化。');
  }
  return detectProjectConfig(root).limits;
}

export function npmCommand() {
  if (process.platform !== 'win32') return { command: 'npm', args: [], shell: false };
  const cli = join('node_modules', 'npm', 'bin', 'npm-cli.js');
  const candidates = [join(dirname(process.execPath), cli)];
  for (const dir of (process.env.PATH || '').split(';').filter(Boolean)) candidates.push(join(dir, cli));
  const npmCli = candidates.find(existsSync);
  if (npmCli) return { command: process.execPath, args: [npmCli], shell: false };
  return { command: 'npm.cmd', args: [], shell: true };
}

export function updateGlobal({ source = REPO_URL, run } = {}) {
  const npm = npmCommand();
  const args = [...npm.args, 'install', '-g', source];
  const execute = run ?? ((command, commandArgs, options) => spawnSync(command, commandArgs, options));
  let result;
  try {
    result = execute(npm.command, args, { stdio: 'inherit', shell: npm.shell, windowsHide: true });
  } catch {
    throw new Error('无法更新全局 agent-workflow，请检查网络、npm 权限和 Node.js 安装。');
  }
  if (result?.error || (result && result.status !== 0)) {
    throw new Error('无法更新全局 agent-workflow，请检查网络、npm 权限和 Node.js 安装。');
  }
}

export function resolveGlobalBin() {
  const npm = npmCommand();
  const result = spawnSync(npm.command, [...npm.args, 'root', '-g'], {
    encoding: 'utf8', shell: npm.shell, windowsHide: true,
  });
  if (result.error || result.status !== 0) return null;
  const file = join(result.stdout.trim(), '@dmpty/agent-workflow/bin/agent-workflow.mjs');
  return existsSync(file) ? file : null;
}
