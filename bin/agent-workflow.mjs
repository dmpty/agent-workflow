#!/usr/bin/env node
import { spawnSync } from 'node:child_process';
import { createInterface } from 'node:readline';
import { parseArgs } from 'node:util';
import { fileURLToPath } from 'node:url';
import { documents } from '../src/documents.mjs';
import {
  detectProjectConfig,
  getProjectLimit,
  hasInstalledSkill,
  initialize,
  inspectAgents,
  DEFAULT_LIMITS,
  parseLimits,
  resolveGlobalBin,
  setProjectLimit,
  updateGlobal,
  updateProject,
  validRemote,
} from '../src/project.mjs';

const help = `agent-workflow [init] [选项]
agent-workflow limit [周额度] [短额度]
agent-workflow update [--local-only] [选项]

在当前目录生成或更新 AGENTS.md、进度文档和 quota-handoff 技能。
init 指定以下任意配置选项即跳过提问，未指定的功能默认关闭。

  -y, --yes        使用默认配置（Git 由用户管理，精简文档）
      --git        允许 AI 管理本地 Git 和提交
      --remote URL 允许 AI 提交并推送至 origin，包含 --git
      --tasks      为复杂任务添加独立记录模板
      --limit 周 [短] 设置额度预警线百分比（默认 15 15；只填一个数值则同时设置两者）
      --agents 方式 已有 AGENTS.md 的处理方式：overwrite、append、skip
      --local-only update 仅更新当前目录，不更新全局工具
  -h, --help       显示帮助

初始化不会提交或推送。`;

function createPrompt() {
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  const lines = rl[Symbol.asyncIterator]();
  rl.on('SIGINT', () => rl.close());
  return {
    close: () => rl.close(),
    async ask(question) {
      process.stdout.write(question + ' ');
      const { done, value } = await lines.next();
      if (done) throw new Error('输入已中断，未开始修改。');
      return value.trim();
    },
  };
}

async function confirm(ask, question) {
  while (true) {
    const answer = (await ask(question + ' [y/n]')).trim().toLowerCase();
    if (['y', 'yes', '是'].includes(answer)) return true;
    if (['', 'n', 'no', '否'].includes(answer)) return false;
    console.log('请输入 y 或 n。');
  }
}

function agentsStrategyName(value) {
  const answer = String(value).trim().toLowerCase();
  if (['1', 'o', 'overwrite', '覆盖'].includes(answer)) return 'overwrite';
  if (['2', 'a', 'append', '追加'].includes(answer)) return 'append';
  if (['', '3', 's', 'skip', '跳过'].includes(answer)) return 'skip';
  return null;
}

async function chooseAgentsStrategy(ask) {
  console.log('检测到已有 AGENTS.md，请选择处理方式：\n  1) 覆盖 (overwrite)\n  2) 追加 (append)\n  3) 跳过 (skip，默认)');
  while (true) {
    const strategy = agentsStrategyName(await ask('请选择 [1/2/3]'));
    if (strategy) return strategy;
    console.log('请输入 1（覆盖）、2（追加）或 3（跳过）。');
  }
}

function parseAgentsOption(value) {
  const strategy = agentsStrategyName(value);
  if (!strategy || value.trim() === '') throw new Error('--agents 仅支持 overwrite、append 或 skip。');
  return strategy;
}

async function askLimit(ask) {
  while (true) {
    const answer = await ask('额度预警线百分比，空格分隔“周额度 短额度”（回车默认 15 15，例如 5 10）：');
    if (!answer) return DEFAULT_LIMITS;
    try {
      return parseLimits(answer);
    } catch (error) {
      console.log(error.message);
    }
  }
}

async function interactiveInit() {
  const prompt = createPrompt();
  try {
    console.log(`初始化 ${process.cwd()}\n默认安装额度交接技能。初始化不会提交或推送。`);
    const git = await confirm(prompt.ask, '允许 AI 管理本地 Git 并在验证后提交吗？');
    let remote;
    if (git && await confirm(prompt.ask, '允许 AI 在提交后自动推送当前分支吗？')) {
      do {
        remote = await prompt.ask('origin 的仓库地址（HTTPS 或 SSH，不含令牌）');
        if (!validRemote(remote)) console.log('请输入有效的 HTTPS 或 SSH 仓库地址。');
      } while (!validRemote(remote));
    }
    const tasks = await confirm(prompt.ask, '为复杂任务添加独立记录模板吗？');
    const limits = await askLimit(prompt.ask);
    const config = { git, remote, tasks, limits };
    const generated = documents({ git: git || Boolean(remote), remote, tasks, limits })['AGENTS.md'];
    if (inspectAgents(process.cwd(), generated) === 'different') {
      config.agentsStrategy = await chooseAgentsStrategy(prompt.ask);
    }
    return config;
  } finally {
    prompt.close();
  }
}

function printSummary(result) {
  for (const change of result.changes || []) console.log(change);
  for (const path of result.created || []) console.log('已创建', path);
  for (const path of result.updated || []) console.log('已更新', path);
  for (const path of result.skipped || []) console.log('已跳过', path);
  if (!result.created?.length && !result.updated?.length && !result.skipped?.length && !result.changes?.length) {
    console.log('配置已存在，无需修改。');
  }
}

function normalizeLimitArgs(args) {
  const normalized = [...args];
  const value = token => token !== undefined && !token.startsWith('-');
  for (let index = 0; index < normalized.length; index++) {
    const arg = normalized[index];
    if (arg === '--limit' && value(normalized[index + 1]) && value(normalized[index + 2])) {
      normalized.splice(index + 1, 2, `${normalized[index + 1]} ${normalized[index + 2]}`);
    } else if (arg.startsWith('--limit=') && arg !== '--limit=' && value(normalized[index + 1])) {
      normalized[index] = `${arg} ${normalized[index + 1]}`;
      normalized.splice(index + 1, 1);
    }
  }
  return normalized;
}

async function initCommand(args) {
  const normalizedArgs = normalizeLimitArgs(args);
  const { values, positionals } = parseArgs({
    args: normalizedArgs,
    allowPositionals: true,
    options: {
      yes: { type: 'boolean', short: 'y' },
      git: { type: 'boolean' },
      remote: { type: 'string' },
      tasks: { type: 'boolean' },
      limit: { type: 'string' },
      agents: { type: 'string' },
      help: { type: 'boolean', short: 'h' },
    },
  });
  if (values.help) return console.log(help);
  if (positionals.length) throw new Error('init 不接受位置参数。');
  if (values.remote !== undefined && !validRemote(values.remote)) {
    throw new Error('请输入有效的 HTTPS 或 SSH 仓库地址，勿包含密码或令牌。');
  }
  let config;
  if (!args.length) {
    config = await interactiveInit();
  } else {
    config = {
      git: Boolean(values.git),
      remote: values.remote,
      tasks: Boolean(values.tasks),
      limits: values.limit === undefined ? DEFAULT_LIMITS : parseLimits(values.limit),
      agentsStrategy: values.agents === undefined ? 'error' : parseAgentsOption(values.agents),
    };
    const generated = documents({
      git: config.git || Boolean(config.remote), remote: config.remote, tasks: config.tasks, limits: config.limits,
    })['AGENTS.md'];
    if (values.agents === undefined && inspectAgents(process.cwd(), generated) === 'different') {
      if (!process.stdin.isTTY) {
        config.agentsStrategy = 'error';
      } else {
        const prompt = createPrompt();
        try {
          config.agentsStrategy = await chooseAgentsStrategy(prompt.ask);
        } finally {
          prompt.close();
        }
      }
    }
  }
  const result = initialize(process.cwd(), config);
  printSummary(result);
  console.log('协作入口为 AGENTS.md，已安装 quota-handoff。');
}

async function limitCommand(args) {
  const { values, positionals } = parseArgs({
    args,
    allowPositionals: true,
    options: { help: { type: 'boolean', short: 'h' } },
  });
  if (values.help) return console.log(help);
  if (positionals.length > 2) throw new Error('用法为 agent-workflow limit [周额度] [短额度]（例如 agent-workflow limit 5 10）。');
  if (!positionals.length) {
    const limits = getProjectLimit(process.cwd());
    console.log(`当前额度预警线：周额度 ${limits.weekly}%，短额度（5h/天）${limits.short}%。`);
    console.log('使用 agent-workflow limit <周额度> <短额度> 修改预警线（例如 agent-workflow limit 5 10；只填一个数值则同时设置两者）。');
    return;
  }
  const result = positionals.length === 2
    ? setProjectLimit(process.cwd(), positionals[0], positionals[1])
    : setProjectLimit(process.cwd(), positionals[0]);
  console.log(`已将额度预警线设置为：周额度 ${result.limits.weekly}%，短额度（5h/天）${result.limits.short}%。`);
  for (const path of result.updated) console.log('已更新', path);
}

async function updateCommand(args) {
  const { values, positionals } = parseArgs({
    args,
    allowPositionals: true,
    options: {
      'local-only': { type: 'boolean' },
      agents: { type: 'string' },
      help: { type: 'boolean', short: 'h' },
    },
  });
  if (values.help) return console.log(help);
  if (positionals.length) throw new Error('update 不接受位置参数。');
  if (values.agents !== undefined) parseAgentsOption(values.agents);
  if (!values['local-only']) {
    console.log('正在从 Git 仓库更新全局 agent-workflow...');
    updateGlobal();
    console.log('全局工具已更新。');
    const targetBin = resolveGlobalBin() || fileURLToPath(import.meta.url);
    const childArgs = [targetBin, 'update', '--local-only'];
    if (values.agents) childArgs.push('--agents', values.agents);
    const child = spawnSync(process.execPath, childArgs, { stdio: 'inherit', cwd: process.cwd(), windowsHide: true });
    if (child.error) throw new Error('无法运行更新后的本地更新命令。');
    process.exitCode = child.status ?? 1;
    return;
  }

  if (!hasInstalledSkill(process.cwd())) {
    console.log('当前目录未检测到 quota-handoff 技能，跳过当前目录更新。');
    return;
  }
  const detected = detectProjectConfig(process.cwd());
  const generated = documents(detected)['AGENTS.md'];
  let agentsStrategy = values.agents === undefined ? 'error' : parseAgentsOption(values.agents);
  if (values.agents === undefined && inspectAgents(process.cwd(), generated) === 'different') {
    const prompt = createPrompt();
    try {
      agentsStrategy = await chooseAgentsStrategy(prompt.ask);
    } finally {
      prompt.close();
    }
  }
  const result = updateProject(process.cwd(), { agentsStrategy });
  printSummary(result);
}

async function main() {
  const args = process.argv.slice(2);
  const command = args[0] === 'init' || args[0] === 'limit' || args[0] === 'update' ? args.shift() : 'init';
  if (command === 'limit') return await limitCommand(args);
  if (command === 'update') return await updateCommand(args);
  return await initCommand(args);
}

main().catch(error => {
  console.error('agent-workflow · ' + error.message);
  process.exitCode = 1;
});
