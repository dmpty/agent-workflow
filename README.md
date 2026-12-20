# agent-workflow

在新项目目录运行一次 `agent-workflow`，生成中文 `AGENTS.md`、项目进度文档和可选的 Codex / agy / Devin 共用额度交接技能。规则只约定协作方式，项目需求、技术选型和架构由项目自己决定。

## 安装与使用

需要 Node.js 20 或更高版本。通过 GitHub 安装还需要 Git。工具没有第三方运行时依赖。

```sh
npm install -g git+https://github.com/dmpty/agent-workflow.git
cd my-project
agent-workflow
```

也可以在本仓库根目录执行 `npm install -g .`。执行 `agent-workflow --help` 查看参数。

### 交互初始化

直接回车采用精简配置，Git 由用户管理、不添加任务模板，但会安装默认启用的额度感知与交接技能。所有 `[y/n]` 提示都使用小写并按大小写不敏感处理，`Y`、`yes`、`N`、`no` 和中文“是/否”均可。选择允许 AI 管理 Git 后，才会询问是否允许自动推送。选择自动推送时，输入不含密码或令牌的 HTTPS 或 SSH 仓库地址。之后选择是否为复杂任务添加记录模板、是否安装额度技能（回车默认安装）；安装时输入额度预警线百分比，回车默认 `15 15`，可输入 `5 10`、`5% 10%` 或单值 `10`（同时设置两者）。不安装技能时不会追问预警线，生成的 `AGENTS.md` 也不会引用额度技能或交接文件。

| 选择 | 初始化时执行 | 后续 AI 交付规则 |
| --- | --- | --- |
| 用户管理 Git | 跳过 Git 操作 | 只做必要的只读检查 |
| AI 本地提交 | 缺少仓库时执行 `git init` | 验证后仅提交本次工作，远程由用户处理 |
| AI 提交并推送 | 另在缺少 `origin` 时执行 `git remote add origin <地址>` | 核对目标和待推送范围，提交后推送当前同名分支 |

初始化不创建远程仓库，不提交或推送。工具不改写现有 `origin`，也不接管父目录的仓库。现有进度会保留，除 `AGENTS.md` 外的目标文件如有不同会在写入前报错。相同配置可重复运行以补齐缺失文件。

检测到已有且内容不同的 `AGENTS.md` 时，初始化会在写入任何文件或配置 Git 前询问处理方式：

1. **覆盖**：替换为生成内容；
2. **追加**：保留原内容，在末尾追加生成内容；
3. **跳过**（默认）：保留原文件，仅安装或补齐其他文件。

可按提示输入 `1/2/3`、`o/a/s`、英文或中文选项，大小写不敏感。输入中断时不会留下部分初始化结果。

生成的协作规则由带版本和配置摘要的开始标记（默认形如 `<!-- agent-workflow:start v1.3.0 git=none tasks=0 quota=1 -->`）和 `<!-- agent-workflow:end -->` 包裹；启用远程推送时标记还会记录 `remote=<地址>`。旧版无版本或仅含版本的标记也会被识别并在更新时升级。之后运行 `init` 或 `update` 时，若文件中有且仅有一对顺序正确的独立标记行，工具会只替换标记内的受管内容并保留标记外的自定义规则，不再询问处理方式；标记缺失、重复或顺序异常时仍按未标记文件处理。

### 跳过提问

`init` 可省略。指定任一配置选项即跳过常规提问；未指定的 Git 和任务模板默认关闭，额度技能默认安装。

```sh
agent-workflow -y
agent-workflow init --git --tasks
agent-workflow --remote https://github.com/owner/repo.git
agent-workflow --remote git@github.com:owner/repo.git --tasks
agent-workflow -y --limit 10
agent-workflow -y --limit 5 10
agent-workflow init --limit "5 10" --agents append
agent-workflow init --no-quota
```

`--remote` 已包含 `--git`。仓库地址会写入项目规则，认证交给本机 Git。默认安装额度感知与交接技能；`--no-quota` 跳过安装，且不能与 `--limit` 同时使用。`--limit` 接受一个或两个大于 0 且小于 100 的数字（可带一个百分号）；两个数值按“周额度 短额度”理解，可写成 `--limit 5 10` 或 `--limit "5 10"`，单值同时设置两者。`--agents overwrite|append|skip` 指定已有 `AGENTS.md` 的处理方式，也接受中文“覆盖/追加/跳过”，大小写不敏感。非交互环境没有指定 `--agents` 且 `AGENTS.md` 不同时，命令会失败且不做部分初始化。

## 查看工具和项目状态

```sh
agent-workflow --version
agent-workflow status
agent-workflow status --offline
agent-workflow status --offline --json
```

`--version`（或 `-v`）仅显示工具版本。`status` 显示当前工具版本、远程仓库最新版本、项目 `AGENTS.md` 标记版本是否落后或超前、额度感知技能是否安装，以及当前周额度/短额度预警线来源（新配置、旧版单值配置、从规则推断或默认值）。远程检查失败不会中断本地状态输出；`--offline` 跳过远程版本检查，`--json` 输出完整机器可读状态。

## 启用或关闭额度技能

```sh
agent-workflow quota
agent-workflow quota on
agent-workflow quota on 5 10
agent-workflow quota off
```

`quota` 查看安装状态；`quota on` 在已有受管标记的项目中安装或补齐技能，缺省沿用有效 `config.json` 或默认 `15 15`，也可同时指定周额度和短额度预警线；`quota off` 只移除本工具已知的 quota-handoff 文件并把受管规则改写成无额度版本。关闭时会保留 `.agents` 下的其他技能和无关文件，只在目录为空时逐级清理空目录。未初始化的目录不能使用该命令。

## 查看和修改预警线

在项目根目录运行：

```sh
agent-workflow limit
agent-workflow limit 5 10
agent-workflow limit 12.5
agent-workflow limit 10%
```

第一条查询当前周额度和短额度（5h/天）预警线，其余命令修改 `.agents/skills/quota-handoff/config.json`，并同步更新生成式 `AGENTS.md` 中的百分比。两个数值按“周额度 短额度”理解；只填一个数值会同时设置两者。手工改写过其他内容的 `AGENTS.md` 不会影响 `config.json` 更新；若受管块内仍有新旧格式的预警线语句，也会一并替换，标记外文本不受影响。

## 更新工具和项目

```sh
agent-workflow update
agent-workflow update --force
agent-workflow update --agents skip
agent-workflow update --local-only
```

默认先检查远程 `package.json` 版本：已经最新或本地版本更高时跳过全局重装，直接更新当前目录；发现新版本或检查失败时才从 `git+https://github.com/dmpty/agent-workflow.git` 更新全局安装，再运行新安装版本执行当前目录更新，并把 `--agents` 选择传递下去。`--force` 跳过版本判断并强制重装全局工具，`--local-only` 跳过全局检查和更新，只更新当前目录。

当前目录是否可更新由 `AGENTS.md` 中有效的受管标记判断，而不是由额度技能是否存在判断；未标记或标记异常的目录会跳过且不改动文件。识别到标记后，若项目已安装额度技能，目录更新会直接替换 quota-handoff 的 5 个技能资源文件；保留已有 `config.json` 中的 `{ "weekly", "short" }` 或旧版 `{ "limit" }` 预警线，升级旧版项目时若缺失则按 `AGENTS.md` 推断并补建为新格式。使用 `--no-quota` 初始化的项目只更新受管规则，不会补装技能。`.docs/progress.md`、`.docs/handoff.md`、`.docs/tasks/template.md` 和 Git 配置不会被覆盖。标记内容会升级到当前版本并保留检测到的 Git、远程、任务模板、额度开关和预警线设置；`--agents skip` 或 `overwrite` 仍可控制本次 `AGENTS.md` 写入方式。

## 项目内的文件

| 路径 | 用途 |
| --- | --- |
| [AGENTS.md](AGENTS.md) | 新会话的入口，约定接手、文档维护、验证和 Git 权限 |
| [.docs/progress.md](.docs/progress.md) | 当前目标、已完成工作、验证缺口、阻塞和下一步 |
| `.docs/tasks/template.md` | 仅启用 `--tasks` 时生成，复杂任务可另存一份并链接到进度 |
| [.agents/skills/quota-handoff/](.agents/skills/quota-handoff/SKILL.md) | 技能和独立 Node.js 脚本，随项目共享 |
| `.agents/skills/quota-handoff/config.json` | 项目周额度与短额度预警线百分比 |
| `.docs/handoff.md` | 额度不足时才创建的待接手文档 |

建议将协作规则、进度和项目技能一并纳入版本管理。生成后从项目根目录开启新会话，让客户端加载规则。项目内的额度脚本可独立运行，无需全局安装本工具。

## 额度检查与交接

自动检查由 `AGENTS.md` 和 [quota-handoff](.agents/skills/quota-handoff/SKILL.md) 指示 AI 执行。每完成一个可独立验证的小任务，包括最后一个，AI 都应运行当前客户端对应的命令。触发依赖客户端读取并遵循项目规则，工具不会安装后台进程或 Git 钩子。

可以在生成的项目根目录用全局命令运行检查，**低额度时会创建交接草稿**：

```sh
agent-workflow check codex
agent-workflow check agy gemini
agent-workflow check agy 3p
agent-workflow check agy
agent-workflow check devin
```

也可以不依赖全局命令，直接运行项目内脚本：`node .agents/skills/quota-handoff/scripts/check.mjs <codex|agy|devin> [额度组]`。

- Codex 通过 [App Server](https://developers.openai.com/codex/app-server/) 的 `account/rateLimits/read` 查询本机 CLI 登录账户，将已用百分比换算成剩余百分比。仅有 API Key 时可能无法取得订阅额度。
- agy 通过 `agy usage --json` 读取模型组。Gemini 对应 `gemini`，Claude 和 GPT 对应 `3p`，也可传完整组名。省略组名时在所有组中保守取值。
- Devin 没有公开额度子命令。脚本只读官方 Devin CLI 的本机 `credentials.toml`，调用 Connect-RPC `GetUserStatus`，不保存或输出凭据、请求头或响应原文。仅支持按额度窗口计费的订阅；非官方 API 地址、异常凭据和无效响应都会拒绝。Windows 读取 `%APPDATA%\devin\credentials.toml`，Unix/macOS 读取 `$XDG_DATA_HOME/devin/credentials.toml` 或 `~/.local/share/devin/credentials.toml`。
- 脚本评估所选范围内的所有窗口。周额度窗口使用 `weekly` 预警线，5 小时或按天窗口使用 `short` 预警线；任一窗口低于对应预警线即交接，全部达标时报告余量最接近预警线的窗口。脚本只输出判断所需的摘要。

预警线来自项目内 `config.json` 的 `weekly` 和 `short`，默认回退值均为 15%；旧版 `limit` 单值配置仍受支持并同时用于两者。

| JSON 的 `action` | 退出码 | 接下来做什么 |
| --- | --- | --- |
| `continue` | 0 | 剩余不低于预警线，可继续已授权任务 |
| `handoff` | 15 | 剩余低于预警线，停止后续任务。脚本新建草稿或保留已有交接，AI 补齐事实并同步进度 |
| `unknown` | 2 | 客户端缺失、未登录、超时、配置无效或数据无效。核对后重试，仍失败则报告未知。已有交接保持暂停，其他任务按原授权推进 |

新会话先查进度和 `.docs/handoff.md`，核对工作区并复查当前账户。额度恢复后，AI 将交接内容并入进度，按时间归档交接文件，再从未完成处继续。

## 开发与验证

```sh
npm test
npm pack --dry-run
```

测试使用临时目录和模拟额度，无需登录客户端或访问远程。真实接口在 Windows 上用 Codex CLI 0.178.0、agy 1.5.32 和 Devin CLI 验证过。技能目录遵循 [Codex](https://developers.openai.com/codex/skills/) 和 [Antigravity](https://antigravity.google/docs/customization-discovery/?tab=cli) 的项目发现约定；Devin CLI 原生读取 `AGENTS.md` 与 `.agents/skills`。
