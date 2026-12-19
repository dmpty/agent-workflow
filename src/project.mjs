import { spawnSync } from 'node:child_process';
import { lstatSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { documents } from './documents.mjs';

const skill = '.agents/skills/quota-handoff';
const resources = ['SKILL.md', 'agents/openai.yaml', 'scripts/check.mjs', 'scripts/clients.mjs', 'scripts/limits.mjs'];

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

function needsWrite(root, path, content) {
  let current = root;
  const target = join(root, path);
  for (const part of path.split('/')) {
    current = join(current, part);
    const entry = lstatSync(current, { throwIfNoEntry: false });
    if (!entry) return true;
    if (entry.isSymbolicLink()) throw new Error(`拒绝通过符号链接写入 ${path}。`);
    if (current !== target && !entry.isDirectory()) {
      throw new Error(`${path} 的上级路径不是目录。`);
    }
    if (current === target && !entry.isFile()) {
      throw new Error(`${path} 不是普通文件。`);
    }
  }
  // Progress belongs to the project once created, even if the skill is reinstalled.
  if (path === '.docs/progress.md' ||
      readFileSync(current, 'utf8').replaceAll('\r\n', '\n') === content) return false;
  throw new Error(`${path} 已存在且内容不同，未覆盖。请先检查并手动合并。`);
}

export function initialize(directory, { git = false, remote, tasks = false } = {}) {
  if (remote !== undefined && !validRemote(remote)) {
    throw new Error('请输入有效的 HTTPS 或 SSH 仓库地址，勿包含密码或令牌。');
  }
  const root = realpathSync.native(directory);
  const manageGit = git || Boolean(remote);
  const files = documents({ git: manageGit, remote, tasks });
  for (const name of resources) {
    const path = `${skill}/${name}`;
    files[path] = readFileSync(new URL('../' + path, import.meta.url), 'utf8').replaceAll('\r\n', '\n');
  }

  const created = Object.keys(files).filter(path => needsWrite(root, path, files[path]));
  const changes = manageGit ? configureGit(root, remote) : [];
  for (const path of created) {
    const destination = join(root, path);
    mkdirSync(dirname(destination), { recursive: true });
    writeFileSync(destination, files[path], { flag: 'wx' });
  }
  return { created, changes };
}
