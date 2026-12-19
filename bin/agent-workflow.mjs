#!/usr/bin/env node
import { createInterface } from 'node:readline';
import { parseArgs } from 'node:util';
import { initialize, validRemote } from '../src/project.mjs';

const help = `agent-workflow [init] [选项]

在当前目录交互式生成 AGENTS.md、进度文档和 quota-handoff 技能。
指定以下任意配置选项即跳过提问，未指定的功能默认关闭。

  -y, --yes        使用默认配置（Git 由用户管理，精简文档）
      --git        允许 AI 管理本地 Git 和提交
      --remote URL 允许 AI 提交并推送至 origin，包含 --git
      --tasks      为复杂任务添加独立记录模板
  -h, --help       显示帮助

初始化不会提交或推送，也不会覆盖已有文件。`;

async function prompt() {
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  const lines = rl[Symbol.asyncIterator]();
  rl.on('SIGINT', () => rl.close());

  async function ask(question) {
    process.stdout.write(question + ' ');
    const { done, value } = await lines.next();
    if (done) throw new Error('输入已中断，未开始初始化。');
    return value.trim();
  }

  async function confirm(question) {
    while (true) {
      const answer = (await ask(question + ' [y/N]')).toLowerCase();
      if (['y', 'yes', '是'].includes(answer)) return true;
      if (['', 'n', 'no', '否'].includes(answer)) return false;
      console.log('请输入 y 或 n。');
    }
  }

  try {
    console.log(`初始化 ${process.cwd()}\n默认安装额度交接技能。初始化不会提交或推送。`);
    const git = await confirm('允许 AI 管理本地 Git 并在验证后提交吗？');
    let remote;
    if (git && await confirm('允许 AI 在提交后自动推送当前分支吗？')) {
      do {
        remote = await ask('origin 的仓库地址（HTTPS 或 SSH，不含令牌）');
        if (!validRemote(remote)) console.log('请输入有效的 HTTPS 或 SSH 仓库地址。');
      } while (!validRemote(remote));
    }
    const tasks = await confirm('为复杂任务添加独立记录模板吗？');
    return { git, remote, tasks };
  } finally {
    rl.close();
  }
}

async function main() {
  const args = process.argv.slice(2);
  if (args[0] === 'init') args.shift();
  const { values } = parseArgs({
    args,
    options: {
      yes: { type: 'boolean', short: 'y' },
      git: { type: 'boolean' },
      remote: { type: 'string' },
      tasks: { type: 'boolean' },
      help: { type: 'boolean', short: 'h' },
    },
  });
  if (values.help) return console.log(help);
  const config = args.length ? values : await prompt();
  const { created, changes } = initialize(process.cwd(), config);
  for (const change of changes) console.log(change);
  for (const path of created) console.log('已创建', path);
  if (!created.length && !changes.length) console.log('配置已存在，无需修改。');
  console.log('协作入口为 AGENTS.md，已安装 quota-handoff。');
}

main().catch(error => {
  console.error('agent-workflow · ' + error.message);
  process.exitCode = 1;
});
