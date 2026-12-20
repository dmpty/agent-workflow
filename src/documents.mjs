import { readFileSync } from 'node:fs';
import { DEFAULT_LIMITS, parseLimits } from '../.agents/skills/quota-handoff/scripts/limits.mjs';

const skill = '.agents/skills/quota-handoff/SKILL.md';

export const PACKAGE_VERSION = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version;
export const LEGACY_AGENTS_START = '<!-- agent-workflow:start -->';
export function agentsStartMarker(options = {}) {
  if (typeof options === 'string') return `<!-- agent-workflow:start v${options} -->`;
  const { version = PACKAGE_VERSION, git = false, remote, tasks = false, quota = true } = options;
  const gitMode = remote ? 'remote' : git ? 'local' : 'none';
  const parts = [`v${version}`, `git=${gitMode}`];
  if (gitMode === 'remote') parts.push(`remote=${remote}`);
  parts.push(`tasks=${tasks ? 1 : 0}`, `quota=${quota ? 1 : 0}`);
  return `<!-- agent-workflow:start ${parts.join(' ')} -->`;
}
export const AGENTS_START = agentsStartMarker();
export const AGENTS_END = '<!-- agent-workflow:end -->';

function gitPolicy({ git, remote }) {
  if (!git) return 'Git 由用户管理。除非另有授权，只做必要的只读检查，不改变仓库、暂存区或远程。';

  const delivery = remote
    ? `每次提交后，将当前分支推送至 \`origin\` 的同名分支。推送前核对目标为 \`${remote}\`，确认待推送范围没有无关提交。目标不符、分支不明确或推送失败时，保留本地成果并说明原因。`
    : '授权仅限本地提交。远程操作由用户处理。';

  return `验证通过后，按路径暂存本次交付物和文档。核对暂存差异，只提交本次工作，保留他人的暂存内容。不要提交密钥、私有配置、缓存或构建产物。

${delivery}未经明确授权，不合并分支、改写历史或强制推送。`;
}

export function documents(config) {
  const { git, remote, tasks, quota = true, version = PACKAGE_VERSION } = config;
  const limits = quota ? parseLimits(config.limits ?? config.limit ?? DEFAULT_LIMITS) : null;
  const intake = quota
    ? `1. 先读[项目进度](.docs/progress.md)，检查 \`.docs/handoff.md\` 是否存在。有交接就先读它，按[额度交接技能](${skill})复查额度并处理交接，再继续工作。`
    : '1. 先读[项目进度](.docs/progress.md)，了解当前目标、进展与阻塞。';
  const delivery = quota
    ? `- 按可独立验证的小任务推进。每完成一个，包括最后一个，都立即按[额度交接技能](${skill})运行当前客户端的检查脚本。周额度低于 ${limits.weekly}% 或短额度（5h/天）低于 ${limits.short}% 时停止后续任务，写完交接。`
    : '- 按可独立验证的小任务推进，完成后及时验证并同步进度。';
  const check = git
    ? '查看 `git status -sb` 和近期提交，核对分支、未提交改动与前置成果。'
    : '核对工作区中的实际成果与未完成改动。';
  const notes = tasks
    ? '\n- 复杂任务可从[任务模板](.docs/tasks/template.md)另存记录，在进度中链接，避免两处重复维护细节。'
    : '';
  const scope = git ? '与分支' : '';
  const files = {
    'AGENTS.md': `${agentsStartMarker({
      version: version ?? PACKAGE_VERSION,
      git: Boolean(git || remote),
      remote,
      tasks: Boolean(tasks),
      quota: Boolean(quota),
    })}
# AI 协作约定

## 每次接手

${intake}
2. ${check}文档与现场不一致时查明差异，保护用户和其他会话的改动。
3. 根据本轮请求确定目标和验收方式。进度里的建议及待办不自动扩大授权。

## 工作与交付

${delivery}
- 保留用户原稿，在整理后的文档中链接来源，区分已确认的决定和建议。范围、状态或结论改变时，更新进度和受影响的说明。${notes}
- 交付时说明变更、实际验证结果、未验证项和阻塞。暂停时写清恢复条件与下一步。

## Git

${gitPolicy(config)}
${AGENTS_END}
`,
    '.docs/progress.md': `# 项目进度

[协作约定](../AGENTS.md)${tasks ? ' · [任务模板](tasks/template.md)' : ''}

## 当前任务

- 状态：尚未开始
- 目标与验收：待本轮任务明确
- 已完成${scope}：无
- 验证与缺口：尚未验证
- 阻塞与下一步：等待任务

## 交付记录

<!-- 按日期简记可复用的结论、验证结果${git ? '和提交位置' : ''}，按需链接详细文档。 -->
`,
  };
  if (tasks) {
    files['.docs/tasks/template.md'] = `# 任务名称

[返回项目进度](../progress.md)

## 目标与验收

- 需求来源、已确认范围与完成条件

## 进展

- 关键决定与依据
- 已完成的改动${git ? '、所在分支或提交' : ''}
- 验证方法、结果与缺口
- 阻塞、恢复条件和下一步
`;
  }
  return files;
}
