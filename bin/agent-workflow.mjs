#!/usr/bin/env node
import { spawnSync } from 'node:child_process';
import { createInterface } from 'node:readline';
import { parseArgs } from 'node:util';
import { fileURLToPath } from 'node:url';
import { documents } from '../src/documents.mjs';
import {
  getProjectLimit,
  getProjectStatus,
  hasInstalledSkill,
  hasManagedAgents,
  initialize,
  inspectAgents,
  DEFAULT_LIMITS,
  PACKAGE_VERSION,
  parseLimits,
  resolveGlobalBin,
  resolveGlobalUpdatePlan,
  resolveProjectCheckScript,
  setProjectLimit,
  setProjectQuota,
  updateGlobal,
  updateProject,
  validRemote,
} from '../src/project.mjs';

const help = `agent-workflow [init] [选项]
agent-workflow status [--offline] [--json]
agent-workflow check codex | agy [额度组] | devin
agent-workflow quota [on [周额度] [短额度] | off]
agent-workflow limit [周额度] [短额度]
agent-workflow update [--local-only] [--force] [选项]

在当前目录生成或更新 AGENTS.md、进度文档和可选的 quota-handoff 技能。
init 指定以下任意配置选项即跳过提问；未指定的 Git 和任务模板默认关闭，额度技能默认安装。

  -y, --yes        使用默认配置（Git 由用户管理，精简文档）
      --git        允许 AI 管理本地 Git 和提交
      --remote URL 允许 AI 提交并推送至 origin，包含 --git
      --tasks      为复杂任务添加独立记录模板
      --no-quota   不安装额度感知与交接技能
      --limit 周 [短] 设置额度预警线百分比（默认 15 15；只填一个数值则同时设置两者）
      --agents 方式 已有 AGENTS.md 的处理方式：overwrite、append、skip
      --local-only update 仅更新当前目录，不更新全局工具
      --force      update 跳过版本检查并强制重装全局工具
      --offline    status 跳过远程版本检查
      --json       status 输出 JSON
  -v, --version    显示工具版本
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

async function confirm(ask, question, defaultValue = false) {
  while (true) {
    const answer = (await ask(question + ' [y/n]')).trim().toLowerCase();
    if (answer === '') return defaultValue;
    if (['y', 'yes', '是'].includes(answer)) return true;
    if (['n', 'no', '否'].includes(answer)) return false;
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
    console.log(`初始化 ${process.cwd()}\n初始化不会提交或推送。`);
    const git = await confirm(prompt.ask, '允许 AI 管理本地 Git 并在验证后提交吗？');
    let remote;
    if (git && await confirm(prompt.ask, '允许 AI 在提交后自动推送当前分支吗？')) {
      do {
        remote = await prompt.ask('origin 的仓库地址（HTTPS 或 SSH，不含令牌）');
        if (!validRemote(remote)) console.log('请输入有效的 HTTPS 或 SSH 仓库地址。');
      } while (!validRemote(remote));
    }
    const tasks = await confirm(prompt.ask, '为复杂任务添加独立记录模板吗？');
    const quota = await confirm(prompt.ask, '安装额度感知与交接技能吗？（默认安装）', true);
    const limits = quota ? await askLimit(prompt.ask) : null;
    const config = { git, remote, tasks, quota, limits };
    const generated = documents({ git: git || Boolean(remote), remote, tasks, quota, limits })['AGENTS.md'];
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
    if (arg === '--') break;
    if (arg === '--remote' || arg === '--agents') {
      index++;
      continue;
    }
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
      version: { type: 'boolean', short: 'v' },
      git: { type: 'boolean' },
      remote: { type: 'string' },
      tasks: { type: 'boolean' },
      'no-quota': { type: 'boolean' },
      limit: { type: 'string' },
      agents: { type: 'string' },
      help: { type: 'boolean', short: 'h' },
    },
  });
  if (values.version) {
    const conflicting = positionals.length > 0 || Object.entries(values).some(([name, value]) => name !== 'version' && value !== undefined && value !== false);
    if (conflicting) throw new Error('--version 不能与其他选项或位置参数同时使用。');
    return console.log(`v${PACKAGE_VERSION}`);
  }
  if (values.help) return console.log(help);
  if (positionals.length) throw new Error('init 不接受位置参数。');
  if (values['no-quota'] && values.limit !== undefined) throw new Error('--no-quota 与 --limit 不能同时使用。');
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
      quota: !values['no-quota'],
      limits: values.limit === undefined ? DEFAULT_LIMITS : parseLimits(values.limit),
      agentsStrategy: values.agents === undefined ? 'error' : parseAgentsOption(values.agents),
    };
    const generated = documents({
      git: config.git || Boolean(config.remote), remote: config.remote, tasks: config.tasks, quota: config.quota, limits: config.limits,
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
  console.log(config.quota === false ? '协作入口为 AGENTS.md。' : '协作入口为 AGENTS.md，已安装 quota-handoff。');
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

async function quotaCommand(args) {
  const { values, positionals } = parseArgs({
    args,
    allowPositionals: true,
    options: { help: { type: 'boolean', short: 'h' } },
  });
  if (values.help) return console.log(help);
  const usage = '用法为 agent-workflow quota [on [周额度] [短额度] | off]。';
  if (!positionals.length) {
    let installed = false;
    try {
      installed = hasInstalledSkill(process.cwd());
    } catch {
      installed = false;
    }
    if (installed) {
      try {
        const limits = getProjectLimit(process.cwd());
        console.log(`额度感知技能：已安装（周额度 ${limits.weekly}%，短额度（5h/天）${limits.short}%）。`);
      } catch (error) {
        console.log(`额度感知技能：已安装（预警线读取失败：${error.message}）`);
      }
    } else {
      console.log('额度感知技能：未安装');
    }
    console.log('使用 agent-workflow quota on [周额度] [短额度] 启用，或 agent-workflow quota off 关闭。');
    return;
  }
  const action = positionals[0].toLowerCase();
  if (action === 'on') {
    const limitArgs = positionals.slice(1);
    if (limitArgs.length > 2) throw new Error(usage);
    const result = setProjectQuota(process.cwd(), true, limitArgs.length
      ? { limits: limitArgs.length === 2 ? limitArgs : limitArgs[0] }
      : {});
    for (const path of result.created) console.log('已创建', path);
    for (const path of result.updated) console.log('已更新', path);
    if (!result.created.length && !result.updated.length) {
      console.log('额度感知技能已启用，无需修改。');
    } else {
      console.log(`已启用额度感知技能（周额度 ${result.limits.weekly}%，短额度（5h/天）${result.limits.short}%）。`);
    }
    return;
  }
  if (action === 'off') {
    if (positionals.length > 1) throw new Error(usage);
    const result = setProjectQuota(process.cwd(), false);
    for (const path of result.removed) console.log('已移除', path);
    for (const path of result.updated) console.log('已更新', path);
    if (!result.removed.length && !result.updated.length) {
      console.log('额度感知技能未安装，无需修改。');
    } else {
      console.log('已关闭额度感知技能。');
    }
    return;
  }
  throw new Error(usage);
}

async function checkCommand(args) {
  const { values, positionals } = parseArgs({
    args,
    allowPositionals: true,
    options: { help: { type: 'boolean', short: 'h' } },
  });
  if (values.help) return console.log(help);
  const [provider, group, ...extra] = positionals;
  if (!['codex', 'agy', 'devin'].includes(provider) || (provider !== 'agy' && group !== undefined) || extra.length) {
    throw new Error('用法为 agent-workflow check codex、agent-workflow check agy [额度组] 或 agent-workflow check devin。');
  }
  const scriptPath = resolveProjectCheckScript(process.cwd());
  const child = spawnSync(process.execPath, [scriptPath, ...positionals], {
    cwd: process.cwd(), stdio: 'inherit', windowsHide: true,
  });
  if (child.error) throw new Error('无法运行额度检查脚本。');
  process.exitCode = child.status ?? 1;
}

async function statusCommand(args) {
  const { values, positionals } = parseArgs({
    args,
    allowPositionals: true,
    options: {
      offline: { type: 'boolean' },
      json: { type: 'boolean' },
      help: { type: 'boolean', short: 'h' },
    },
  });
  if (values.help) return console.log(help);
  if (positionals.length) throw new Error('status 不接受位置参数。');
  const status = await getProjectStatus(process.cwd(), { offline: Boolean(values.offline) });
  if (values.json) {
    console.log(JSON.stringify(status, null, 2));
    return;
  }
  console.log(`工具版本：v${status.toolVersion}`);
  if (status.remote.skipped) {
    console.log('远程最新版本：已跳过（--offline）');
  } else if (!status.remote.ok) {
    console.log(`远程最新版本：检查失败（${status.remote.error}）`);
  } else if (status.remote.hasUpdate) {
    console.log(`远程最新版本：v${status.remote.latestVersion}（发现新版本，可运行 agent-workflow update 升级）`);
  } else if (status.remote.comparison < 0) {
    console.log(`远程最新版本：v${status.remote.latestVersion}（当前本地版本更高）`);
  } else {
    console.log(`远程最新版本：v${status.remote.latestVersion}（已是最新）`);
  }

  if (status.project.error) {
    console.log(`项目状态：检查失败（${status.project.error}）`);
  } else if (!status.project.initialized) {
    console.log('项目状态：未初始化（AGENTS.md 未检测到 agent-workflow 标记注释）');
  } else if (status.project.version === null) {
    console.log('项目状态：已初始化（AGENTS.md 标记未标注版本，可运行 agent-workflow update --local-only 更新）');
  } else if (status.project.needsUpdate) {
    console.log(`项目状态：已初始化（AGENTS.md 标记 v${status.project.version}，落后于当前工具版本，可运行 agent-workflow update --local-only 更新）`);
  } else if (status.project.aheadOfTool) {
    console.log(`项目状态：已初始化（AGENTS.md 标记 v${status.project.version}，高于当前工具版本，建议运行 agent-workflow update 升级全局工具）`);
  } else {
    console.log(`项目状态：已初始化（AGENTS.md 标记 v${status.project.version}，已是当前工具版本）`);
  }

  if (status.skill.error) {
    console.log(`额度感知技能：检查失败（${status.skill.error}）`);
  } else if (status.skill.installed) {
    console.log('额度感知技能：已安装（.agents/skills/quota-handoff）');
  } else {
    console.log('额度感知技能：未安装');
  }

  const { limits } = status;
  if (!limits.enabled) {
    console.log('额度预警线：未启用（未安装额度感知技能）');
  } else if (limits.source === 'invalid') {
    console.log(`额度预警线：配置无效（${limits.error}）`);
  } else if (limits.source === 'legacy-config') {
    console.log(`额度预警线：周额度 ${limits.values.weekly}%，短额度（5h/天）${limits.values.short}%（旧版单值配置）`);
  } else if (limits.source === 'inferred' || limits.source === 'default') {
    console.log(`额度预警线：周额度 ${limits.values.weekly}%，短额度（5h/天）${limits.values.short}%（未找到 config.json，使用${limits.source === 'inferred' ? '推断值' : '默认值'}）`);
  } else {
    console.log(`额度预警线：周额度 ${limits.values.weekly}%，短额度（5h/天）${limits.values.short}%`);
  }
}

async function updateCommand(args) {
  const { values, positionals } = parseArgs({
    args,
    allowPositionals: true,
    options: {
      'local-only': { type: 'boolean' },
      force: { type: 'boolean' },
      agents: { type: 'string' },
      help: { type: 'boolean', short: 'h' },
    },
  });
  if (values.help) return console.log(help);
  if (positionals.length) throw new Error('update 不接受位置参数。');
  if (values.agents !== undefined) parseAgentsOption(values.agents);
  if (!values['local-only']) {
    const plan = await resolveGlobalUpdatePlan({ force: Boolean(values.force) });
    if (!plan.shouldUpdate) {
      console.log(plan.reason === 'ahead'
        ? `当前全局 agent-workflow（v${PACKAGE_VERSION}）高于远程版本（v${plan.remote.latestVersion}），跳过全局重装（如需强制重装请加 --force）。`
        : `全局 agent-workflow 已是最新版本（v${PACKAGE_VERSION}），跳过全局重装（如需强制重装请加 --force）。`);
    } else {
      if (plan.reason === 'force') {
        console.log('正在强制从 Git 仓库更新全局 agent-workflow...');
      } else if (plan.reason === 'outdated') {
        console.log(`发现新版本 v${plan.remote.latestVersion}（当前 v${PACKAGE_VERSION}），正在从 Git 仓库更新全局 agent-workflow...`);
      } else {
        console.log(`无法检查远程版本（${plan.remote.error}），将继续尝试从 Git 仓库更新全局 agent-workflow...`);
      }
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
  }

  if (!hasManagedAgents(process.cwd())) {
    let skillInstalled = false;
    try {
      skillInstalled = hasInstalledSkill(process.cwd());
    } catch {
      skillInstalled = false;
    }
    console.log(skillInstalled
      ? '当前目录的 AGENTS.md 未检测到 agent-workflow 标记注释，跳过当前目录更新（旧版项目可运行 agent-workflow 重新初始化并覆盖或追加标记）。'
      : '当前目录的 AGENTS.md 未检测到 agent-workflow 标记注释，跳过当前目录更新。');
    return;
  }
  const agentsStrategy = values.agents === undefined ? 'error' : parseAgentsOption(values.agents);
  const result = updateProject(process.cwd(), { agentsStrategy });
  printSummary(result);
}

async function main() {
  const args = process.argv.slice(2);
  const commands = ['init', 'status', 'check', 'quota', 'limit', 'update'];
  if (args.length && !args[0].startsWith('-') && !commands.includes(args[0])) {
    throw new Error(`未知命令：${args[0]}。支持 init、status、check、quota、limit、update，运行 agent-workflow --help 查看用法。`);
  }
  const command = commands.includes(args[0]) ? args.shift() : 'init';
  if (command === 'limit') return await limitCommand(args);
  if (command === 'update') return await updateCommand(args);
  if (command === 'status') return await statusCommand(args);
  if (command === 'quota') return await quotaCommand(args);
  if (command === 'check') return await checkCommand(args);
  return await initCommand(args);
}

main().catch(error => {
  console.error('agent-workflow · ' + error.message);
  process.exitCode = 1;
});
