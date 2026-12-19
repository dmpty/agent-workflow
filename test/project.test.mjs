import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { initialize, validRemote } from '../src/project.mjs';

const bin = fileURLToPath(new URL('../bin/agent-workflow.mjs', import.meta.url));
const origin = 'https://example.org/team/project.git';
const skill = '.agents/skills/quota-handoff';

function sandbox(t) {
  const cwd = mkdtempSync(join(tmpdir(), 'workflow test-'));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  return {
    cwd,
    git: (...args) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim(),
    run: (input, ...args) => spawnSync(process.execPath, [bin, ...args], { input, cwd, encoding: 'utf8' }),
    read: path => readFileSync(join(cwd, path), 'utf8'),
    has: path => existsSync(join(cwd, path)),
  };
}

test('default setup is usable without git, and can restore a missing helper without resetting progress', t => {
  const { cwd, run, read, has } = sandbox(t);
  const result = run('', '-y');
  assert.equal(result.status, 0, result.stderr);
  assert.ok(!has('.git') && !has('.docs/tasks') && !has('.docs/handoff.md'));
  assert.match(read('AGENTS.md'), /Git 由用户管理/);
  assert.match(read('AGENTS.md'), /\.docs\/handoff\.md/);
  assert.match(read(skill + '/SKILL.md'), /name: quota-handoff/);
  const script = skill + '/scripts/limits.mjs';
  writeFileSync(join(cwd, '.docs/progress.md'), '已验证的实际成果');
  rmSync(join(cwd, script));
  assert.deepEqual(initialize(cwd).created, [script]);
  assert.equal(read('.docs/progress.md'), '已验证的实际成果');
  assert.deepEqual(initialize(cwd), { changes: [], created: [] });
});

test('local-only prompts skip the remote URL, initialize git, and leave the index empty', t => {
  const { run, git, read, has } = sandbox(t);
  const result = run('y\nn\nn\n', 'init');
  assert.equal(result.status, 0, result.stderr);
  assert.doesNotMatch(result.stdout, /origin/);
  assert.equal(git('rev-parse', '--is-inside-work-tree'), 'true');
  assert.equal(git('remote'), '');
  assert.equal(git('ls-files'), '');
  assert.ok(!has('.docs/tasks'));
  assert.match(read('AGENTS.md'), /仅限本地/);
});

test('interactive retries invalid answers and writes a consistent remote + task notes project', t => {
  const { run, git, read, cwd } = sandbox(t);
  const url = 'git@example.org:team/project.git';
  const result = run('maybe\n是\ny\ninvalid\n' + url + '\ny\n');
  assert.equal(result.status, 0, result.stderr);
  assert.equal(git('remote', 'get-url', '--push', 'origin'), url);
  assert.ok(read('AGENTS.md').includes(url));
  assert.equal(git('branch', '--list'), '');
  for (const path of ['AGENTS.md', '.docs/progress.md', '.docs/tasks/template.md', skill + '/SKILL.md']) {
    for (const [, link] of read(path).matchAll(/\]\(([^)]+)\)/g)) {
      assert.ok(existsSync(join(cwd, dirname(path), link)), path + ' -> ' + link);
    }
  }
  assert.equal(run('', '--tasks', '--remote', url).status, 0);
});

test('no partial setup on EOF or a conflicting file, even with git enabled', t => {
  const { cwd, run, read } = sandbox(t);
  assert.equal(run('y\ny\n').status, 1);
  assert.deepEqual(readdirSync(cwd), []);
  writeFileSync(join(cwd, 'AGENTS.md'), '已有规则');
  assert.equal(run('', '--git').status, 1);
  assert.equal(read('AGENTS.md'), '已有规则');
  assert.deepEqual(readdirSync(cwd), ['AGENTS.md']);
});

test('refuses to write through a symlink or junction', t => {
  const { cwd, has } = sandbox(t);
  const target = join(cwd, 'external');
  mkdirSync(target);
  symlinkSync(target, join(cwd, '.agents'), 'junction');
  assert.throws(() => initialize(cwd, { git: true }), /符号链接/);
  assert.ok(!has('.git') && !has('AGENTS.md'));
  assert.deepEqual(readdirSync(target), []);
});

test('refuses a nested project, conflicting origin or additional push destination', t => {
  const { git, cwd, has } = sandbox(t);
  git('init', '-q');
  mkdirSync(join(cwd, 'nested'));
  assert.throws(() => initialize(join(cwd, 'nested'), { remote: origin }), /根目录/);
  assert.equal(git('remote'), '');
  git('remote', 'add', 'origin', origin);
  const other = 'https://example.org/other.git';
  assert.throws(() => initialize(cwd, { remote: other }), /origin/);
  assert.equal(git('remote', 'get-url', 'origin'), origin);
  git('remote', 'set-url', '--push', 'origin', other);
  assert.throws(() => initialize(cwd, { remote: origin }), /origin/);
  assert.equal(git('remote', 'get-url', '--push', 'origin'), other);
  assert.ok(!has('AGENTS.md'));
});

test('accepts HTTPS and SSH, rejects options, credentials, unsupported schemes and multi-line input', () => {
  for (const url of [origin, 'git@host.local:group/repo.git', 'ssh://git@host:2222/org/repo']) {
    assert.ok(validRemote(url), url);
  }
  for (const url of ['', '-f', '-x@host:path', 'file:///home/repo', 'https://token@host/p', 'https://foo:secret@host/p',
    'ssh://git:secret@host/p', origin + '?token=x', origin + '\n# text', 'https://host/']) {
    assert.equal(validRemote(url), false, url);
  }
});
