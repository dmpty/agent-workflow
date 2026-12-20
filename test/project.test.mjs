import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  getProjectLimit,
  initialize,
  inspectAgents,
  REPO_URL,
  setProjectLimit,
  updateGlobal,
  updateProject,
  validRemote,
} from '../src/project.mjs';
import { AGENTS_END, AGENTS_START, documents } from '../src/documents.mjs';

const bin = fileURLToPath(new URL('../bin/agent-workflow.mjs', import.meta.url));
const origin = 'https://example.org/team/project.git';
const skill = '.agents/skills/quota-handoff';
const resources = ['SKILL.md', 'agents/openai.yaml', 'scripts/check.mjs', 'scripts/clients.mjs', 'scripts/limits.mjs'];

function unmanagedGenerated(text) {
  assert.ok(text.startsWith(AGENTS_START + '\n'));
  assert.ok(text.endsWith('\n' + AGENTS_END + '\n'));
  return text.slice(AGENTS_START.length + 1, -('\n' + AGENTS_END + '\n').length) + '\n';
}

function sandbox(t) {
  const cwd = mkdtempSync(join(tmpdir(), 'workflow test-'));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  return {
    cwd,
    git: (...args) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim(),
    run: (input, ...args) => spawnSync(process.execPath, [bin, ...args], { input, cwd, encoding: 'utf8' }),
    read: path => readFileSync(join(cwd, path), 'utf8'),
    write: (path, text) => {
      mkdirSync(dirname(join(cwd, path)), { recursive: true });
      writeFileSync(join(cwd, path), text);
    },
    has: path => existsSync(join(cwd, path)),
  };
}

test('default setup is usable without git, and can restore a missing helper without resetting progress', t => {
  const { cwd, run, read, has } = sandbox(t);
  const result = run('', '-y');
  assert.equal(result.status, 0, result.stderr);
  assert.ok(!has('.git') && !has('.docs/tasks') && !has('.docs/handoff.md'));
  assert.match(read('AGENTS.md'), /Git 由用户管理/);
  assert.ok(read('AGENTS.md').startsWith(AGENTS_START + '\n# AI 协作约定'));
  assert.ok(read('AGENTS.md').endsWith('\n' + AGENTS_END + '\n'));
  assert.match(read('AGENTS.md'), /周额度低于 15% 或短额度（5h\/天）低于 15% 时停止后续任务/);
  assert.deepEqual(JSON.parse(read(skill + '/config.json')), { weekly: 15, short: 15 });
  const script = skill + '/scripts/limits.mjs';
  writeFileSync(join(cwd, '.docs/progress.md'), '已验证的实际成果');
  rmSync(join(cwd, script));
  assert.deepEqual(initialize(cwd).created, [script]);
  assert.equal(read('.docs/progress.md'), '已验证的实际成果');
  assert.deepEqual(initialize(cwd), { created: [], updated: [], skipped: [], changes: [] });
});

test('local-only prompts use lowercase y/n, skip the remote URL, initialize git, and leave the index empty', t => {
  const { run, git, read, has } = sandbox(t);
  const result = run('Y\nNO\nn\n\n', 'init');
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /\[y\/n\]/);
  assert.doesNotMatch(result.stdout, /\[y\/N\]/);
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
  const result = run('maybe\n是\nYES\ninvalid\n' + url + '\ny\n\n');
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

test('interactive limit accepts single or paired thresholds and retries invalid values', t => {
  for (const answer of ['10', '10%', '5 10', '5% 10%']) {
    const { run, read } = sandbox(t);
    const result = run(`n\nn\n0\n100\nabc\n5 10 15\n${answer}\n`);
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /预警线需为/);
    const numbers = answer.replaceAll('%', '').split(/\s+/).map(Number);
    const expected = { weekly: numbers[0], short: numbers[1] ?? numbers[0] };
    assert.deepEqual(JSON.parse(read(skill + '/config.json')), expected);
    assert.match(read('AGENTS.md'), new RegExp(`周额度低于 ${expected.weekly}% 或短额度（5h/天）低于 ${expected.short}% 时停止后续任务`));
  }
  const blank = sandbox(t);
  assert.equal(blank.run('n\nn\n\n').status, 0);
  assert.deepEqual(JSON.parse(blank.read(skill + '/config.json')), { weekly: 15, short: 15 });
});

test('non-interactive init --limit writes single or paired config and generated AGENTS.md', t => {
  for (const [args, expected] of [
    [['-y', '--limit', '10'], { weekly: 10, short: 10 }],
    [['-y', '--limit', '5', '10'], { weekly: 5, short: 10 }],
    [['-y', '--limit', '5 10'], { weekly: 5, short: 10 }],
    [['-y', '--limit=5', '10'], { weekly: 5, short: 10 }],
    [['-y', '--limit', '5%', '10%'], { weekly: 5, short: 10 }],
    [['-y', '--limit', '5', '10', '--tasks'], { weekly: 5, short: 10 }],
  ]) {
    const { run, read, has } = sandbox(t);
    const result = run('', ...args);
    assert.equal(result.status, 0, result.stderr + ' ' + args.join(' '));
    assert.deepEqual(JSON.parse(read(skill + '/config.json')), expected);
    assert.match(read('AGENTS.md'), new RegExp(`周额度低于 ${expected.weekly}% 或短额度（5h/天）低于 ${expected.short}% 时停止后续任务`));
    assert.equal(has('.docs/tasks/template.md'), args.includes('--tasks'));
  }
  for (const args of [['-y', '--limit', '100'], ['-y', '--limit', '5', '10', '15']]) {
    assert.equal(sandbox(t).run('', ...args).status, 1, args.join(' '));
  }
});

test('existing AGENTS.md supports interactive overwrite, append and skip', t => {
  for (const [answer, expectation] of [
    ['1', 'overwrite'], ['2', 'append'], ['3', 'skip'], ['', 'skip'],
    ['O', 'overwrite'], ['A', 'append'], ['S', 'skip'],
    ['o', 'overwrite'], ['a', 'append'], ['s', 'skip'],
    ['覆盖', 'overwrite'], ['追加', 'append'], ['跳过', 'skip'],
  ]) {
    const { run, read, cwd } = sandbox(t);
    writeFileSync(join(cwd, 'AGENTS.md'), '已有规则\r\n');
    const result = run(`n\nn\n\n${answer}\n`);
    assert.equal(result.status, 0, answer + ': ' + result.stderr);
    assert.match(result.stdout, /请选择 \[1\/2\/3\]/);
    const text = read('AGENTS.md');
    if (expectation === 'overwrite') {
      assert.ok(!text.includes('已有规则'));
      assert.match(text, /# AI 协作约定/);
    } else if (expectation === 'append') {
      assert.ok(text.startsWith('已有规则\n\n' + AGENTS_START + '\n# AI 协作约定'));
    } else {
      assert.equal(text, '已有规则\r\n');
    }
  }
});

test('existing AGENTS.md supports --agents and invalid interactive input retries', t => {
  const first = sandbox(t);
  writeFileSync(join(first.cwd, 'AGENTS.md'), '自定义');
  const overwritten = first.run('', '-y', '--agents', 'OVERWRITE');
  assert.equal(overwritten.status, 0, overwritten.stderr);
  assert.ok(!first.read('AGENTS.md').includes('自定义'));

  writeFileSync(join(first.cwd, 'AGENTS.md'), '自定义');
  const appended = first.run('', '-y', '--agents', '追加');
  assert.equal(appended.status, 0, appended.stderr);
  assert.ok(first.read('AGENTS.md').startsWith('自定义\n\n' + AGENTS_START + '\n# AI 协作约定'));

  writeFileSync(join(first.cwd, 'AGENTS.md'), '自定义');
  const skipped = first.run('', '-y', '--agents', 'skip');
  assert.equal(skipped.status, 0, skipped.stderr);
  assert.equal(first.read('AGENTS.md'), '自定义');

  const retry = sandbox(t);
  writeFileSync(join(retry.cwd, 'AGENTS.md'), '自定义');
  const prompted = retry.run('n\nn\n\nbad\n1\n');
  assert.equal(prompted.status, 0, prompted.stderr);
  assert.match(prompted.stdout, /请输入 1（覆盖）、2（追加）或 3（跳过）/);
  assert.ok(!retry.read('AGENTS.md').includes('自定义'));
});

test('invalid non-interactive remote fails before any existing AGENTS.md prompt', t => {
  const { cwd, run } = sandbox(t);
  writeFileSync(join(cwd, 'AGENTS.md'), '已有规则');
  const result = run('1\n', '--remote', 'not-a-url');
  assert.equal(result.status, 1);
  assert.match(result.stderr, /请输入有效的 HTTPS 或 SSH 仓库地址/);
  assert.doesNotMatch(result.stdout, /请选择 \[1\/2\/3\]/);
});

test('EOF at the existing AGENTS.md prompt leaves zero partial files or git changes', t => {
  const { cwd, run, read } = sandbox(t);
  writeFileSync(join(cwd, 'AGENTS.md'), '已有规则');
  const result = run('n\nn\n\n');
  assert.equal(result.status, 1);
  assert.match(result.stdout, /请选择 \[1\/2\/3\]/);
  assert.equal(read('AGENTS.md'), '已有规则');
  assert.deepEqual(readdirSync(cwd), ['AGENTS.md']);
});

test('no partial setup on early EOF or a conflicting file in non-interactive use', t => {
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

test('limit command queries and updates config.json and AGENTS.md in single or paired forms', t => {
  for (const [args, expected] of [
    [['5', '10'], { weekly: 5, short: 10 }],
    [['5%', '10%'], { weekly: 5, short: 10 }],
    [['5 10'], { weekly: 5, short: 10 }],
    [['10'], { weekly: 10, short: 10 }],
    [['12.5%'], { weekly: 12.5, short: 12.5 }],
  ]) {
    const { run, read } = sandbox(t);
    assert.equal(run('', '-y').status, 0);
    const result = run('', 'limit', ...args);
    assert.equal(result.status, 0, result.stderr + ' ' + args.join(' '));
    assert.match(result.stdout, new RegExp(`周额度 ${expected.weekly}%，短额度（5h/天）${expected.short}%`));
    assert.match(result.stdout, new RegExp(`已更新 ${skill.replaceAll('/', '\\/')}`));
    assert.deepEqual(JSON.parse(read(skill + '/config.json')), expected);
    assert.ok(read('AGENTS.md').includes(`周额度低于 ${expected.weekly}% 或短额度（5h/天）低于 ${expected.short}% 时停止后续任务`));

    const view = run('', 'limit');
    assert.equal(view.status, 0, view.stderr);
    assert.match(view.stdout, new RegExp(`当前额度预警线：周额度 ${expected.weekly}%，短额度（5h/天）${expected.short}%`));
    assert.match(view.stdout, /agent-workflow limit <周额度> <短额度>/);
  }

  const invalid = sandbox(t);
  assert.equal(invalid.run('', '-y').status, 0);
  for (const args of [['0'], ['100'], ['abc'], ['5', '10', '15']]) {
    assert.equal(invalid.run('', 'limit', ...args).status, 1, args.join(' '));
  }
  assert.deepEqual(JSON.parse(invalid.read(skill + '/config.json')), { weekly: 15, short: 15 });
  assert.deepEqual(setProjectLimit(invalid.cwd, 12.5).updated, [skill + '/config.json', 'AGENTS.md']);
  assert.deepEqual(setProjectLimit(invalid.cwd, 12.5).updated, [skill + '/config.json']);
});

test('limit command works when AGENTS.md was custom reworded and errors without skill', t => {
  const { cwd, run, read } = sandbox(t);
  assert.equal(run('', '-y').status, 0);
  writeFileSync(join(cwd, 'AGENTS.md'), '完全自定义，没有标准预警句');
  const result = run('', 'limit', '20');
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(JSON.parse(read(skill + '/config.json')), { weekly: 20, short: 20 });
  assert.equal(read('AGENTS.md'), '完全自定义，没有标准预警句');
  writeFileSync(join(cwd, 'AGENTS.md'), '自定义：低于 33% 时停止后续任务');
  assert.equal(run('', 'limit', '18', '19').status, 0);
  assert.ok(read('AGENTS.md').includes('周额度低于 18% 或短额度（5h/天）低于 19% 时停止后续任务'));
  assert.deepEqual(getProjectLimit(cwd), { weekly: 18, short: 19 });

  const empty = sandbox(t);
  const missing = empty.run('', 'limit', '10');
  assert.equal(missing.status, 1);
  assert.match(missing.stderr, /未检测到 quota-handoff/);
  assert.throws(() => setProjectLimit(empty.cwd, 10), /未检测到 quota-handoff/);
});

test('update --local-only skips a directory without the skill and creates nothing', t => {
  const { cwd, run } = sandbox(t);
  const result = run('', 'update', '--local-only');
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /跳过当前目录更新/);
  assert.deepEqual(readdirSync(cwd), []);
});

test('updateProject on an up-to-date project reports no work, and invalid update agents fails before global update', t => {
  const { cwd } = sandbox(t);
  initialize(cwd);
  const result = updateProject(cwd);
  assert.equal(result.installed, true);
  assert.deepEqual({ created: result.created, updated: result.updated, skipped: result.skipped }, {
    created: [], updated: [], skipped: [],
  });

  const invalid = sandbox(t).run('', 'update', '--agents', 'invalid');
  assert.equal(invalid.status, 1);
  assert.match(invalid.stderr, /--agents 仅支持/);
  assert.doesNotMatch(invalid.stdout, /正在从 Git 仓库更新全局/);
});

test('update --local-only upgrades a v1 layout and backfills config.json with the inferred limit', t => {
  const { cwd, run, read, has } = sandbox(t);
  assert.equal(run('', '-y', '--limit', '12').status, 0);
  rmSync(join(cwd, skill, 'config.json'));
  const legacyAgents = unmanagedGenerated(read('AGENTS.md')).replace(
    '周额度低于 12% 或短额度（5h/天）低于 12%',
    '优先看 5 小时剩余额度（无 5 小时窗口时看其他窗口最低值），低于 12%',
  );
  writeFileSync(join(cwd, 'AGENTS.md'), legacyAgents);
  const result = run('1\n', 'update', '--local-only');
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /请选择 \[1\/2\/3\]/);
  assert.deepEqual(JSON.parse(read(skill + '/config.json')), { weekly: 12, short: 12 });
  assert.ok(has('AGENTS.md'));
  assert.match(read('AGENTS.md'), /周额度低于 12% 或短额度（5h\/天）低于 12% 时停止后续任务/);
});

test('update --local-only replaces skill files, preserves project docs and detected settings', t => {
  const { cwd, run, read, git } = sandbox(t);
  assert.equal(run('', '--git', '--remote', origin, '--tasks', '--limit', '20').status, 0);
  const customConfig = '{\n  "limit": 10,\n  "projectNote": "保留"\n}\n';
  writeFileSync(join(cwd, skill, 'config.json'), customConfig);
  writeFileSync(join(cwd, 'AGENTS.md'), unmanagedGenerated(read('AGENTS.md')).replace(
    '周额度低于 20% 或短额度（5h/天）低于 20%',
    '优先看 5 小时剩余额度（无 5 小时窗口时看其他窗口最低值），低于 10%',
  ) + '\n本地补充规则\n');
  for (const name of resources) writeFileSync(join(cwd, skill, name), '本地修改');
  writeFileSync(join(cwd, '.docs/progress.md'), '项目自己的进度');
  writeFileSync(join(cwd, '.docs/tasks/template.md'), '项目自己的模板');
  writeFileSync(join(cwd, '.docs/handoff.md'), '项目自己的交接');

  const result = run('1\n', 'update', '--local-only');
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /请选择 \[1\/2\/3\]/);
  for (const name of resources) {
    const original = readFileSync(join(process.cwd(), skill, name), 'utf8').replaceAll('\r\n', '\n');
    assert.equal(read(skill + '/' + name), original, name);
  }
  assert.equal(read(skill + '/config.json'), customConfig);
  assert.equal(JSON.parse(read(skill + '/config.json')).limit, 10);
  assert.equal(read('.docs/progress.md'), '项目自己的进度');
  assert.equal(read('.docs/tasks/template.md'), '项目自己的模板');
  assert.equal(read('.docs/handoff.md'), '项目自己的交接');
  const agents = read('AGENTS.md');
  assert.ok(agents.includes(origin));
  assert.match(agents, /周额度低于 10% 或短额度（5h\/天）低于 10% 时停止后续任务/);
  assert.match(agents, /任务模板/);
  assert.ok(!agents.includes('本地补充规则'));
  assert.equal(git('remote', 'get-url', 'origin'), origin);
});

test('update --local-only preserves an existing dual-threshold config.json', t => {
  const { cwd, run, read } = sandbox(t);
  assert.equal(run('', '-y', '--limit', '5', '10').status, 0);
  const customConfig = '{\n  "weekly": 6,\n  "short": 11,\n  "projectNote": "保留"\n}\n';
  writeFileSync(join(cwd, skill, 'config.json'), customConfig);
  writeFileSync(join(cwd, 'AGENTS.md'), read('AGENTS.md').replace('，写完交接。', ''));
  const result = run('', 'update', '--local-only');
  assert.equal(result.status, 0, result.stderr);
  assert.equal(read(skill + '/config.json'), customConfig);
  assert.match(read('AGENTS.md'), /周额度低于 6% 或短额度（5h\/天）低于 11% 时停止后续任务/);
});

test('update --local-only honors --agents skip without prompting', t => {
  const { cwd, run, read } = sandbox(t);
  assert.equal(run('', '-y').status, 0);
  writeFileSync(join(cwd, 'AGENTS.md'), '完全自定义');
  writeFileSync(join(cwd, skill, 'scripts/check.mjs'), '本地修改');
  rmSync(join(cwd, skill, 'scripts/clients.mjs'));
  const result = run('', 'update', '--local-only', '--agents', 'SKIP');
  assert.equal(result.status, 0, result.stderr);
  assert.doesNotMatch(result.stdout, /请选择/);
  assert.equal(read('AGENTS.md'), '完全自定义');
  assert.match(read(skill + '/scripts/check.mjs'), /readDevin/);
  assert.match(read(skill + '/scripts/clients.mjs'), /parseDevinCredentials/);
});

test('updateProject error strategy is atomic when AGENTS.md differs', t => {
  const { cwd, read } = sandbox(t);
  initialize(cwd);
  writeFileSync(join(cwd, skill, 'SKILL.md'), '本地修改');
  writeFileSync(join(cwd, 'AGENTS.md'), '自定义');
  assert.throws(() => updateProject(cwd), /AGENTS\.md 已存在/);
  assert.equal(read(skill + '/SKILL.md'), '本地修改');
  assert.equal(read('AGENTS.md'), '自定义');
});

test('updateProject append preserves custom content and limit command rejects extra positionals', t => {
  const { cwd, run, read } = sandbox(t);
  assert.equal(run('', '-y', '--limit', '16').status, 0);
  const generated = documents({ git: false, tasks: false, limit: 16 })['AGENTS.md'];
  writeFileSync(join(cwd, 'AGENTS.md'), '自定义开头\r\n');
  const result = updateProject(cwd, { agentsStrategy: 'append' });
  assert.equal(result.installed, true);
  assert.ok(result.updated.includes('AGENTS.md'));
  assert.ok(read('AGENTS.md').startsWith('自定义开头\n\n' + generated));
  assert.deepEqual(JSON.parse(read(skill + '/config.json')), { weekly: 16, short: 16 });
  const extra = run('', 'limit', '5', '10', '15');
  assert.equal(extra.status, 1);
  assert.match(extra.stderr, /用法为 agent-workflow limit/);
});

test('updateProject refuses symlinked config.json or AGENTS.md before replacing files', t => {
  for (const target of [skill + '/config.json', 'AGENTS.md']) {
    const { cwd } = sandbox(t);
    initialize(cwd);
    writeFileSync(join(cwd, skill, 'SKILL.md'), '本地修改');
    rmSync(join(cwd, target));
    const outside = join(cwd, 'outside-' + target.replaceAll(/[/.]/g, '-'));
    mkdirSync(outside, { recursive: true });
    symlinkSync(outside, join(cwd, target), 'junction');
    assert.throws(() => updateProject(cwd), /符号链接/);
    assert.equal(readFileSync(join(cwd, skill, 'SKILL.md'), 'utf8'), '本地修改');
  }
});

test('updateProject refuses symlinks before changing files', t => {
  const { cwd, read } = sandbox(t);
  initialize(cwd);
  const before = read(skill + '/SKILL.md');
  rmSync(join(cwd, skill), { recursive: true });
  mkdirSync(join(cwd, 'outside'));
  symlinkSync(join(cwd, 'outside'), join(cwd, '.agents/skills/quota-handoff'), 'junction');
  assert.throws(() => updateProject(cwd), /符号链接/);
  assert.equal(readFileSync(new URL('../' + skill + '/SKILL.md', import.meta.url), 'utf8').replaceAll('\r\n', '\n'), before);
});

test('init replaces a managed AGENTS.md block without prompting and preserves outer text', t => {
  for (const interactive of [false, true]) {
    const { cwd, run, read } = sandbox(t);
    writeFileSync(join(cwd, 'AGENTS.md'), `头部规则\n${AGENTS_START}\n旧受管内容\n${AGENTS_END}\n尾部规则\n`);
    const result = interactive ? run('n\nn\n\n') : run('', '-y', '--limit', '10');
    assert.equal(result.status, 0, result.stderr);
    assert.doesNotMatch(result.stdout, /请选择 \[1\/2\/3\]/);
    const limit = interactive ? 15 : 10;
    const generated = documents({ git: false, tasks: false, limit })['AGENTS.md'];
    assert.equal(read('AGENTS.md'), `头部规则\n${generated.trimEnd()}\n尾部规则\n`);
    assert.deepEqual(initialize(cwd, { limit }), { created: [], updated: [], skipped: [], changes: [] });
  }
});

test('update replaces only the managed block and detects settings inside it', t => {
  const { cwd, run, read } = sandbox(t);
  assert.equal(run('', '--git', '--remote', origin, '--tasks', '--limit', '20').status, 0);
  rmSync(join(cwd, skill, 'config.json'));
  const fake = 'https://example.org/fake.git';
  const stale = read('AGENTS.md').replace('，写完交接。', '').trimEnd();
  writeFileSync(join(cwd, 'AGENTS.md'), `头部规则\n推送前核对目标为 \`${fake}\`\n${stale}\n尾部规则\n`);

  const result = run('', 'update', '--local-only');
  assert.equal(result.status, 0, result.stderr);
  assert.doesNotMatch(result.stdout, /请选择 \[1\/2\/3\]/);
  const generated = documents({ git: true, remote: origin, tasks: true, limit: 20 })['AGENTS.md'];
  assert.equal(read('AGENTS.md'), `头部规则\n推送前核对目标为 \`${fake}\`\n${generated.trimEnd()}\n尾部规则\n`);
  assert.deepEqual(JSON.parse(read(skill + '/config.json')), { weekly: 20, short: 20 });

  const again = run('', 'update', '--local-only');
  assert.equal(again.status, 0, again.stderr);
  assert.match(again.stdout, /配置已存在，无需修改/);
});

test('append round trip becomes managed and later updates in place without prompting', t => {
  const { cwd, run, read } = sandbox(t);
  writeFileSync(join(cwd, 'AGENTS.md'), '自定义规则\n');
  assert.equal(run('', '-y', '--agents', 'append').status, 0);
  writeFileSync(join(cwd, 'AGENTS.md'), read('AGENTS.md').replace('，写完交接。', ''));
  const result = run('', 'update', '--local-only');
  assert.equal(result.status, 0, result.stderr);
  assert.doesNotMatch(result.stdout, /请选择 \[1\/2\/3\]/);
  const agents = read('AGENTS.md');
  assert.ok(agents.startsWith('自定义规则\n\n' + AGENTS_START));
  assert.match(agents, /周额度低于 15% 或短额度（5h\/天）低于 15% 时停止后续任务，写完交接。/);
});

test('malformed markers remain unmanaged and explicit skip wins over a managed block', t => {
  const generated = documents({ limit: 15 })['AGENTS.md'];
  for (const text of [
    `${AGENTS_START}\n只有开始\n`,
    `${AGENTS_END}\n反向\n${AGENTS_START}\n`,
    `${AGENTS_START}\n${AGENTS_START}\n重复\n${AGENTS_END}\n`,
    `${AGENTS_START}\n重复\n${AGENTS_END}\n${AGENTS_END}\n`,
  ]) {
    const { cwd } = sandbox(t);
    writeFileSync(join(cwd, 'AGENTS.md'), text);
    assert.equal(inspectAgents(cwd, generated), 'different');
  }

  const malformed = sandbox(t);
  const malformedText = `${AGENTS_START}\n只有开始\n`;
  writeFileSync(join(malformed.cwd, 'AGENTS.md'), malformedText);
  const failed = malformed.run('', '-y');
  assert.equal(failed.status, 1);
  assert.match(failed.stderr, /AGENTS\.md 已存在/);
  assert.equal(malformed.read('AGENTS.md'), malformedText);
  assert.deepEqual(readdirSync(malformed.cwd), ['AGENTS.md']);

  const skipped = sandbox(t);
  assert.equal(skipped.run('', '-y').status, 0);
  const managedText = `头部\n${AGENTS_START}\n旧内容\n${AGENTS_END}\n尾部\n`;
  writeFileSync(join(skipped.cwd, 'AGENTS.md'), managedText);
  const result = updateProject(skipped.cwd, { agentsStrategy: 'skip' });
  assert.deepEqual(result.skipped, ['AGENTS.md']);
  assert.equal(skipped.read('AGENTS.md'), managedText);

  const overwritten = sandbox(t);
  assert.equal(overwritten.run('', '-y').status, 0);
  writeFileSync(join(overwritten.cwd, 'AGENTS.md'), managedText);
  assert.ok(updateProject(overwritten.cwd, { agentsStrategy: 'overwrite' }).updated.includes('AGENTS.md'));
  assert.equal(overwritten.read('AGENTS.md'), generated);
});

test('setProjectLimit rewrites dual and legacy quota wording only inside a managed block', t => {
  const { cwd, read } = sandbox(t);
  initialize(cwd);
  const generated = documents({ git: false, tasks: false, limit: 15 })['AGENTS.md'];
  writeFileSync(join(cwd, 'AGENTS.md'), `外部低于 99% 时停止后续任务\n${generated.trimEnd()}\n结尾低于 88% 时停止后续任务\n`);
  const result = setProjectLimit(cwd, 20, 21);
  assert.deepEqual(result.updated, [skill + '/config.json', 'AGENTS.md']);
  const agents = read('AGENTS.md');
  assert.ok(agents.startsWith('外部低于 99% 时停止后续任务\n'));
  assert.ok(agents.endsWith('\n结尾低于 88% 时停止后续任务\n'));
  assert.ok(agents.includes('周额度低于 20% 或短额度（5h/天）低于 21% 时停止后续任务'));

  const legacy = sandbox(t);
  initialize(legacy.cwd);
  const legacyGenerated = generated.replace(
    '周额度低于 15% 或短额度（5h/天）低于 15%',
    '优先看 5 小时剩余额度（无 5 小时窗口时看其他窗口最低值），低于 15%',
  );
  writeFileSync(join(legacy.cwd, 'AGENTS.md'), `外部优先看 5 小时剩余额度（无 5 小时窗口时看其他窗口最低值），低于 99% 时停止后续任务\n${legacyGenerated.trimEnd()}\n尾部\n`);
  setProjectLimit(legacy.cwd, '7%', '8%');
  const rewritten = legacy.read('AGENTS.md');
  assert.ok(rewritten.startsWith('外部优先看 5 小时剩余额度（无 5 小时窗口时看其他窗口最低值），低于 99% 时停止后续任务\n'));
  assert.ok(rewritten.includes('周额度低于 7% 或短额度（5h/天）低于 8% 时停止后续任务'));
  assert.ok(!rewritten.slice(rewritten.indexOf(AGENTS_START)).includes('优先看 5 小时剩余额度'));
});

test('inspectAgents and updateGlobal behavior', t => {
  const box = sandbox(t);
  const generated = documents({ limit: 15 })['AGENTS.md'];
  assert.equal(inspectAgents(box.cwd, generated), 'missing');
  box.write('AGENTS.md', '未标记自定义');
  assert.equal(inspectAgents(box.cwd, generated), 'different');
  box.write('AGENTS.md', generated);
  assert.equal(inspectAgents(box.cwd, generated), 'same');
  box.write('AGENTS.md', `头部\n${generated.trimEnd()}\n尾部\n`);
  assert.equal(inspectAgents(box.cwd, generated), 'same');
  box.write('AGENTS.md', `头部\n${generated.trimEnd().replace('，写完交接。', '')}\n尾部\n`);
  assert.equal(inspectAgents(box.cwd, generated), 'managed');
  const calls = [];
  updateGlobal({
    run: (command, args, options) => {
      calls.push({ command, args, options });
      return { status: 0 };
    },
  });
  assert.deepEqual(calls[0].args.slice(-3), ['install', '-g', REPO_URL]);
  assert.equal(calls[0].options.stdio, 'inherit');
  assert.throws(() => updateGlobal({ run: () => ({ status: 1 }) }), /无法更新全局/);
  assert.throws(() => updateGlobal({ run: () => { throw new Error('network'); } }), /无法更新全局/);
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
