# 项目进度

[协作约定](../AGENTS.md)

## 当前任务

- 状态：已完成
- 目标与验收：新增 `agent-workflow update` 升级命令、初始化与升级时的 `AGENTS.md` 覆盖/追加/跳过交互、小写 `[y/n]` 大小写不敏感确认、可配置额度预警线（初始化设置与 `agent-workflow limit` 命令），以及 Devin 订阅额度查询支持与实测。
- 已完成与分支：`main` 分支 v1.1.0，使用方式见 [README](../README.md)。
- 验证与缺口：已完成 `npm test`（41 项全通过）、`npm pack --dry-run`、隔离前缀全局安装冒烟测试，以及 Windows 下 Devin Pro 订阅真实额度查询实测（`check.mjs devin`）。Codex/agy 本轮通过单元测试覆盖未重新联机实测；macOS/Linux 未实测；`agent-workflow update` 从远端 GitHub 覆盖全局安装需推送后由用户按需执行验证。
- 阻塞与下一步：无待办。

## 交付记录

- 2026-12-20 · v1.1.0。新增 `update`（全局升级 + 本地技能替换与 `AGENTS.md` 覆盖/追加/跳过）、初始化已有 `AGENTS.md` 处理提示、全小写 `[y/n]` 大小写不敏感交互、`.agents/skills/quota-handoff/config.json` 与 `agent-workflow limit` 可配置预警线，以及 Devin 只读 `credentials.toml` + `GetUserStatus` 额度查询。通过 `npm test`（41/41）、`npm pack --dry-run`、隔离全局安装验证与 Devin 真实账户额度检查（weekly 剩余 19% > 15%）。
- 2026-12-19 · v1.0.0 初版。通过 `npm test`、技能格式校验、npm 打包和隔离全局安装。实测 Codex 与 agy 额度查询。两个独立会话在模拟的 12% 时交接、15% 时恢复，完成剩余任务并归档。
