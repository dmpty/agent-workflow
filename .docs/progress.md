# 项目进度

[协作约定](../AGENTS.md)

## 当前任务

- 状态：已完成（交接已接手并归档，无待办）
- 目标与验收：接手上一会话交接、复查额度并归档交接文件；等待下一轮任务明确。
- 已完成与分支：`main` 分支（最新功能提交 `542ea71`），上一轮长短额度预警线分开配置已全部完成并推送至 `origin/main`，使用方式见 [README](../README.md)；已由 agy（Gemini Models weekly 剩余 68.9%，高于本地 4% 预警线）接手，将原交接归档为 [handoff-2026-12-20-1454.md](handoff-2026-12-20-1454.md)，并保留用户本地未提交改动（`.agents/skills/quota-handoff/config.json`、`AGENTS.md`）。
- 验证与缺口：已核对提交 `542ea71` 与工作区状态，复查 agy Gemini 真实账号额度检查正常读取旧版 `config.json`（`{"limit":4}` -> `{"weekly":4,"short":4}`）并返回 `continue`（weekly 剩余 68.9%）；上一轮 `npm test` 50/50 通过。未在 macOS/Linux 上实测，未重新联机实测 Codex 真实账号。
- 阻塞与下一步：无阻塞、无待办，等待用户下一轮指令（如需将本仓库本地的 `AGENTS.md` / `config.json` 切换为新双预警线格式，可由用户决定后运行 `agent-workflow limit <周额度> <短额度>`）。

## 交付记录

- 2026-12-20 · 长短额度预警线分开配置（`542ea71`）：`config.json` 升级为 `{ "weekly", "short" }`（兼容旧版 `{ "limit" }`），所有窗口按周/短（5h/天）各自预警线独立判断；支持 `agent-workflow limit 5 10`、`--limit 5 10` / `--limit "5 10"`、交互空格分隔及单值简写；同步更新 `AGENTS.md` 生成模板、检测/原地替换规则与文档。通过 `npm test`（50/50）与本机 Devin、agy 实测；完成后 Devin weekly 剩余 3% 触发交接，已于 agy 接手并归档至 [交接记录](handoff-2026-12-20-1454.md)。
- 2026-12-20 · `AGENTS.md` 受管块标记支持（`9aa9d74`）：新增 `<!-- agent-workflow:start -->` / `<!-- agent-workflow:end -->` 头尾注释；`init` / `update` 识别到唯一有序受管段落时免询问原地替换，保留外部自定义规则，`detectProjectConfig` 与 `setProjectLimit` 均优先限定在受管块内。通过 `npm test`（46/46）与本地自更新验证；完成后 Devin weekly 剩余 11% 触发交接，已于 agy 接手并归档至 [交接记录](handoff-2026-12-20-1135.md)。
- 2026-12-20 · v1.1.0。新增 `update`（全局升级 + 本地技能替换与 `AGENTS.md` 覆盖/追加/跳过）、初始化已有 `AGENTS.md` 处理提示、全小写 `[y/n]` 大小写不敏感交互、`.agents/skills/quota-handoff/config.json` 与 `agent-workflow limit` 可配置预警线，以及 Devin 只读 `credentials.toml` + `GetUserStatus` 额度查询。通过 `npm test`（41/41）、`npm pack --dry-run`、隔离全局安装验证与 Devin 真实账户额度检查（weekly 剩余 19% > 15%）。
- 2026-12-19 · v1.0.0 初版。通过 `npm test`、技能格式校验、npm 打包和隔离全局安装。实测 Codex 与 agy 额度查询。两个独立会话在模拟的 12% 时交接、15% 时恢复，完成剩余任务并归档。
