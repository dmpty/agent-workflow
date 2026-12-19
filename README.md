# agent-workflow

在新项目目录运行一次 `agent-workflow`，生成中文 `AGENTS.md`、项目进度文档和 Codex / agy 共用的额度交接技能。规则只约定协作方式，项目需求、技术选型和架构由项目自己决定。

## 安装与使用

需要 Node.js 20 或更高版本。通过 GitHub 安装还需要 Git。工具没有第三方运行时依赖。

```sh
npm install -g git+https://github.com/dmpty/agent-workflow.git
cd my-project
agent-workflow
```

也可以在本仓库根目录执行 `npm install -g .`。执行 `agent-workflow --help` 查看参数。

### 交互初始化

直接回车采用精简配置，Git 由用户管理。选择允许 AI 管理 Git 后，才会询问是否允许自动推送。选择自动推送时，输入不含密码或令牌的 HTTPS 或 SSH 仓库地址。最后选择是否为复杂任务添加记录模板。

| 选择 | 初始化时执行 | 后续 AI 交付规则 |
| --- | --- | --- |
| 用户管理 Git | 跳过 Git 操作 | 只做必要的只读检查 |
| AI 本地提交 | 缺少仓库时执行 `git init` | 验证后仅提交本次工作，远程由用户处理 |
| AI 提交并推送 | 另在缺少 `origin` 时执行 `git remote add origin <地址>` | 核对目标和待推送范围，提交后推送当前同名分支 |

初始化不创建远程仓库，不提交或推送。工具不改写现有 `origin`，也不接管父目录的仓库。现有进度会保留，其他目标文件如有不同会在写入前报错。相同配置可重复运行以补齐缺失文件。

### 跳过提问

`init` 可省略。指定任一配置选项即跳过提问，未指定的可选功能默认关闭。以下示例分别适用于不同的新项目。

```sh
agent-workflow -y
agent-workflow init --git --tasks
agent-workflow --remote https://github.com/owner/repo.git
agent-workflow --remote git@github.com:owner/repo.git --tasks
```

`--remote` 已包含 `--git`。仓库地址会写入项目规则，认证交给本机 Git。

## 项目内的文件

| 路径 | 用途 |
| --- | --- |
| [AGENTS.md](AGENTS.md) | 新会话的入口，约定接手、文档维护、验证和 Git 权限 |
| [.docs/progress.md](.docs/progress.md) | 当前目标、已完成工作、验证缺口、阻塞和下一步 |
| `.docs/tasks/template.md` | 仅启用 `--tasks` 时生成，复杂任务可另存一份并链接到进度 |
| [.agents/skills/quota-handoff/](.agents/skills/quota-handoff/SKILL.md) | 技能和独立 Node.js 脚本，随项目共享 |
| `.docs/handoff.md` | 额度不足时才创建的待接手文档 |

建议将协作规则、进度和项目技能一并纳入版本管理。生成后从项目根目录开启新会话，让客户端加载规则。项目内的额度脚本可独立运行，无需全局安装本工具。

## 额度检查与交接

自动检查由 `AGENTS.md` 和 [quota-handoff](.agents/skills/quota-handoff/SKILL.md) 指示 AI 执行。每完成一个可独立验证的小任务，包括最后一个，AI 都应运行当前客户端对应的命令。触发依赖客户端读取并遵循项目规则，工具不会安装后台进程或 Git 钩子。

请在本机安装对应 CLI 并登录需要检查的订阅账户。可以在生成的项目根目录手动运行以下任一命令，**低额度时会创建交接草稿**。

```sh
node .agents/skills/quota-handoff/scripts/check.mjs codex
node .agents/skills/quota-handoff/scripts/check.mjs agy gemini
node .agents/skills/quota-handoff/scripts/check.mjs agy 3p
node .agents/skills/quota-handoff/scripts/check.mjs agy
```

- Codex 通过 [App Server](https://developers.openai.com/codex/app-server/) 的 `account/rateLimits/read` 查询本机 CLI 登录账户，将已用百分比换算成剩余百分比。仅有 API Key 时可能无法取得订阅额度。
- agy 通过 `agy usage --json` 读取模型组。Gemini 对应 `gemini`，Claude 和 GPT 对应 `3p`，也可传完整组名。省略组名时在所有组中保守取值。
- 在所选范围内优先看 5 小时窗口，没有时才看其他窗口。同类窗口取最低剩余值。脚本只输出判断所需的摘要，不读取凭据文件或保存完整响应。

| JSON 的 `action` | 退出码 | 接下来做什么 |
| --- | --- | --- |
| `continue` | 0 | 剩余至少 15%，可继续已授权任务 |
| `handoff` | 15 | 剩余低于 15%，停止后续任务。脚本新建草稿或保留已有交接，AI 补齐事实并同步进度 |
| `unknown` | 2 | 客户端缺失、未登录、超时或数据无效。核对后重试，仍失败则报告未知。已有交接保持暂停，其他任务按原授权推进 |

新会话先查进度和 `.docs/handoff.md`，核对工作区并复查当前账户。额度恢复后，AI 将交接内容并入进度，按时间归档交接文件，再从未完成处继续。

## 开发与验证

```sh
npm test
npm pack --dry-run
```

测试使用临时目录和模拟额度，无需登录客户端或访问远程。真实接口在 Windows 上用 Codex CLI 0.178.0、agy 1.5.32 验证过。技能目录遵循 [Codex](https://developers.openai.com/codex/skills/) 和 [Antigravity](https://antigravity.google/docs/customization-discovery/?tab=cli) 的项目发现约定。
