import { spawnSync } from 'node:child_process';
import { existsSync, lstatSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { documents } from './documents.mjs';
import { DEFAULT_LIMIT, parseLimit } from '../.agents/skills/quota-handoff/scripts/limits.mjs';

export { DEFAULT_LIMIT, parseLimit };

const skill = '.agents/skills/quota-handoff';
const resources = ['SKILL.md', 'agents/openai.yaml', 'scripts/check.mjs', 'scripts/clients.mjs', 'scripts/limits.mjs'];
const strategies = ['error', 'overwrite', 'append', 'skip'];

export const REPO_URL = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).repository.url;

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
  return sameContent(path, generatedContent) ? 'same' : 'different';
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
  limit = DEFAULT_LIMIT,
  agentsStrategy = 'error',
} = {}) {
  if (remote !== undefined && !validRemote(remote)) {
    throw new Error('请输入有效的 HTTPS 或 SSH 仓库地址，勿包含密码或令牌。');
  }
  validateStrategy(agentsStrategy);
  const parsedLimit = parseLimit(limit);
  const root = realpathSync.native(directory);
  const manageGit = git || Boolean(remote);
  const files = documents({ git: manageGit, remote, tasks, limit: parsedLimit });
  for (const name of resources) files[`${skill}/${name}`] = resourceContent(name);
  files[`${skill}/config.json`] = JSON.stringify({ limit: parsedLimit }, null, 2) + '\n';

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
      if (agentsStrategy === 'error') throw new Error('AGENTS.md 已存在且内容不同，未覆盖。请先选择处理方式。');
      if (agentsStrategy === 'skip') {
        skipped.push(path);
      } else {
        writes.push({ ...target, content: agentsStrategy === 'append' ? mergedAgents(readFileSync(target.path, 'utf8'), content) : content });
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

function readConfigLimit(root) {
  const target = checkPathSafety(root, `${skill}/config.json`);
  if (!target.entry) return null;
  let data;
  try {
    data = JSON.parse(readFileSync(target.path, 'utf8'));
  } catch {
    throw new Error('额度配置文件不是有效 JSON，请修复 config.json。');
  }
  return parseLimit(data?.limit);
}

export function detectProjectConfig(directory) {
  const root = realpathSync.native(directory);
  let limit = readConfigLimit(root);
  const agents = readAgents(root);
  if (limit === null) {
    limit = DEFAULT_LIMIT;
    const match = agents?.match(/低于\s*(\d+(?:\.\d+)?)%\s*时停止后续任务/);
    if (match) {
      try {
        limit = parseLimit(match[1]);
      } catch {
        limit = DEFAULT_LIMIT;
      }
    }
  }
  const tasksTarget = checkPathSafety(root, '.docs/tasks/template.md');
  let git = false;
  let remote;
  if (agents !== null) {
    const remoteMatch = agents.match(/推送前核对目标为 `([^`]+)`/);
    if (remoteMatch && validRemote(remoteMatch[1])) {
      git = true;
      remote = remoteMatch[1];
    } else if (agents.includes('授权仅限本地提交') || agents.includes('按路径暂存本次交付物和文档')) {
      git = true;
    }
  }
  return { limit, tasks: Boolean(tasksTarget.entry), git, remote };
}

export function updateProject(directory, { agentsStrategy = 'error' } = {}) {
  validateStrategy(agentsStrategy);
  const root = realpathSync.native(directory);
  if (!hasInstalledSkill(root)) return { installed: false, created: [], updated: [], skipped: [] };
  const detected = detectProjectConfig(root);
  const generatedAgents = documents(detected)['AGENTS.md'];

  const resourceTargets = resources.map(name => ({ name, target: checkPathSafety(root, `${skill}/${name}`) }));
  const configTarget = checkPathSafety(root, `${skill}/config.json`);
  const agentsTarget = checkPathSafety(root, 'AGENTS.md');
  const agentsState = !agentsTarget.entry ? 'missing' : sameContent(agentsTarget.path, generatedAgents) ? 'same' : 'different';
  if (agentsState === 'different' && agentsStrategy === 'error') {
    throw new Error('AGENTS.md 已存在且内容不同，未覆盖。请先选择处理方式。');
  }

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
  if (!configTarget.entry) {
    const path = `${skill}/config.json`;
    writes.push({ ...configTarget, content: JSON.stringify({ limit: detected.limit }, null, 2) + '\n', create: true });
    created.push(path);
  }
  if (agentsState === 'missing') {
    writes.push({ ...agentsTarget, content: generatedAgents, create: true });
    created.push('AGENTS.md');
  } else if (agentsState === 'different') {
    if (agentsStrategy === 'skip') {
      skipped.push('AGENTS.md');
    } else {
      writes.push({
        ...agentsTarget,
        content: agentsStrategy === 'append' ? mergedAgents(readFileSync(agentsTarget.path, 'utf8'), generatedAgents) : generatedAgents,
      });
      updated.push('AGENTS.md');
    }
  }
  writePlanned(writes);
  return { installed: true, created, updated, skipped, config: detected };
}

export function setProjectLimit(directory, rawLimit) {
  const limit = parseLimit(rawLimit);
  const root = realpathSync.native(directory);
  if (!hasInstalledSkill(root)) {
    throw new Error('当前目录未检测到 quota-handoff 技能，请先运行 agent-workflow 初始化。');
  }
  const configTarget = checkPathSafety(root, `${skill}/config.json`);
  const agentsTarget = checkPathSafety(root, 'AGENTS.md');
  const updated = [];
  writeFileSync(configTarget.path, JSON.stringify({ limit }, null, 2) + '\n');
  updated.push(`${skill}/config.json`);
  if (agentsTarget.entry) {
    const text = readFileSync(agentsTarget.path, 'utf8');
    const next = text.replace(/低于\s*\d+(?:\.\d+)?%(?=\s*时停止后续任务)/g, `低于 ${limit}%`);
    if (next !== text) {
      writeFileSync(agentsTarget.path, next);
      updated.push('AGENTS.md');
    }
  }
  return { limit, updated };
}

export function getProjectLimit(directory) {
  const root = realpathSync.native(directory);
  if (!hasInstalledSkill(root)) {
    throw new Error('当前目录未检测到 quota-handoff 技能，请先运行 agent-workflow 初始化。');
  }
  return detectProjectConfig(root).limit;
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
