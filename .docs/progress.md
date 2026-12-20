# 项目进度

[协作约定](../AGENTS.md)

## 当前任务

- 状态：已完成（v1.3.0 已交付并推送，无待办）
- 目标与验收：落地已采纳的 5 项增强：`agent-workflow quota on/off`、受管标记内嵌精简配置元数据、发布包排除仓库自用 `config.json`、`update` 版本预检与 `--force` 及 `-v`/`--version`、`agent-workflow check` 与 `status --json`。
- 已完成与分支：`main` 分支，已完成全部实现、文档与测试并推送至 `origin/main`，使用方式见 [README](../README.md)；已保留用户先前的本地未提交改动（`.agents/skills/quota-handoff/config.json`、`AGENTS.md`）。
- 验证与缺口：`npm test` 69/69 通过；`npm pack --dry-run` 通过（10 文件，已确认不包含仓库自用 `config.json`）；`git diff --check` 无异常；实测 `-v` / `--version`、`quota`、`status --offline --json` 与 `check devin` 通过。未在 macOS/Linux 上实测，未重新联机实测 Codex/agy 真实账号。
- 阻塞与下一步：无阻塞、无待办，等待用户下一轮指令。

## 交付记录

- 2026-12-20 · v1.3.0：新增 `agent-workflow quota [on [周额度] [短额度] | off]` 事后开关额度技能（保留其他配置与非本工具文件）；`AGENTS.md` 起始标记加入紧凑配置元数据（`git`/`remote`/`tasks`/`quota`）并在 `detectProjectConfig` 中优先读取，兼容旧版标记与文案回退；`package.json` 的 `files` 排除仓库自用 `config.json`；`update` 新增远程版本预检（已是最新或本地更高时跳过重装，提供 `--force` 强制重装）与 `-v`/`--version`；新增 `agent-workflow check [codex|agy|devin]` 与 `status --json`。通过 `npm test`（69/69）、`npm pack --dry-run`（10 文件）与本机 CLI 实测。
- 2026-12-20 · v1.2.0（`805c59e`）：额度感知技能改为默认安装的可选项（交互回车默认安装，非交互支持 `--no-quota`）；`AGENTS.md` 受管块开始标记加入版本号（`<!-- agent-workflow:start v1.2.0 -->`，兼容旧版无版本标记并在更新时升级）；`update` 检测改为依据 `AGENTS.md` 受管注释（支持无技能项目仅更新 `AGENTS.md`）；新增 `agent-workflow status`（支持 `--offline`，检查工具与远程版本、项目标记版本、技能状态及预警线来源）；全项目 review 修复浮点精度误差（如 `0.29*100`、`100-85.2`）、`codexCommand` 在 `PATH` 缺失时的异常、`readCodex` 定时器清理、`normalizeLimitArgs` 边界与未知子命令提示。通过 `npm test`（60/60）、`npm pack --dry-run`、`status` 实测与本机 Devin 额度检查。
- 2026-12-20 · 长短额度预警线分开配置（`542ea71`）：`config.json` 升级为 `{ "weekly", "short" }`（兼容旧版 `{ "limit" }`），所有窗口按周/短（5h/天）各自预警线独立判断；支持 `agent-workflow limit 5 10`、`--limit 5 10` / `--limit "5 10"`、交互空格分隔及单值简写；同步更新 `AGENTS.md` 生成模板、检测/原地替换规则与文档。通过 `npm test`（50/50）与本机 Devin、agy 实测；完成后 Devin weekly 剩余 3% 触发交接，已于 agy 接手并归档至 [交接记录](handoff-2026-12-20-1454.md)。
- 2026-12-20 · `AGENTS.md` 受管块标记支持（`9aa9d74`）：新增 `<!-- agent-workflow:start -->` / `<!-- agent-workflow:end -->` 头尾注释；`init` / `update` 识别到唯一有序受管段落时免询问原地替换，保留外部自定义规则，`detectProjectConfig` 与 `setProjectLimit` 均优先限定在受管块内。通过 `npm test`（46/46）与本地自更新验证；完成后 Devin weekly 剩余 11% 触发交接，已于 agy 接手并归档至 [交接记录](handoff-2026-12-20-1135.md)。
- 2026-12-20 · v1.1.0。新增 `update`（全局升级 + 本地技能替换与 `AGENTS.md` 覆盖/追加/跳过）、初始化已有 `AGENTS.md` 处理提示、全小写 `[y/n]` 大小写不敏感交互、`.agents/skills/quota-handoff/config.json` 与 `agent-workflow limit` 可配置预警线，以及 Devin 只读 `credentials.toml` + `GetUserStatus` 额度查询。通过 `npm test`（41/41）、`npm pack --dry-run`、隔离全局安装验证与 Devin 真实账户额度检查（weekly 剩余 19% > 15%）。
- 2026-12-19 · v1.0.0 初版。通过 `npm test`、技能格式校验、npm 打包和隔离全局安装。实测 Codex 与 agy 额度查询。两个独立会话在模拟的 12% 时交接、15% 时恢复，完成剩余任务并归档。
