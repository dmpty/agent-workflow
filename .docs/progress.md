# 项目进度

[协作约定](../AGENTS.md) · [待接手](handoff.md)

## 当前任务

- 状态：已暂停（当前请求已完成，因 Devin 额度低于 15% 交接；无待办）
- 目标与验收：为生成的 `AGENTS.md` 头尾增加 `<!-- agent-workflow:start -->` / `<!-- agent-workflow:end -->` 标记注释；识别到有效受管段落时，`init` / `update` 不询问直接原地替换，保留标记外用户规则。
- 已完成与分支：`main` 分支，已完成全部实现、文档与测试并推送至 `origin/main`，使用方式见 [README](../README.md)。
- 验证与缺口：`npm test` 46/46 通过；`node bin/agent-workflow.mjs update --local-only` 输出“配置已存在，无需修改。”；Devin 实时额度检查返回 weekly 剩余 11%（低于 15% 预警线）并触发交接。未在 macOS/Linux 实测。
- 阻塞与下一步：无待办。Devin weekly 额度低于 15%（预计 `2026-12-20T08:00:00.000Z` 重置），详见 [待接手](handoff.md)；额度恢复后归档交接文件再承接新任务。

## 交付记录

- 2026-12-20 · `AGENTS.md` 受管块标记支持：新增 `<!-- agent-workflow:start -->` / `<!-- agent-workflow:end -->` 头尾注释；`init` / `update` 识别到唯一有序受管段落时免询问原地替换，保留外部自定义规则，`detectProjectConfig` 与 `setProjectLimit` 均优先限定在受管块内。通过 `npm test`（46/46）与本地自更新验证；完成后 Devin weekly 剩余 11% 触发交接。
- 2026-12-20 · v1.1.0。新增 `update`（全局升级 + 本地技能替换与 `AGENTS.md` 覆盖/追加/跳过）、初始化已有 `AGENTS.md` 处理提示、全小写 `[y/n]` 大小写不敏感交互、`.agents/skills/quota-handoff/config.json` 与 `agent-workflow limit` 可配置预警线，以及 Devin 只读 `credentials.toml` + `GetUserStatus` 额度查询。通过 `npm test`（41/41）、`npm pack --dry-run`、隔离全局安装验证与 Devin 真实账户额度检查（weekly 剩余 19% > 15%）。
- 2026-12-19 · v1.0.0 初版。通过 `npm test`、技能格式校验、npm 打包和隔离全局安装。实测 Codex 与 agy 额度查询。两个独立会话在模拟的 12% 时交接、15% 时恢复，完成剩余任务并归档。
