import { botExampleDescription, botExampleRoleMarkdown } from '../theme/BotV2Strings';
import type { AppLanguage } from '../theme/Strings';

export function yuyuBotExampleDescription(id: string, lang: AppLanguage): string {
  if (id !== 'pr-reviewer') return botExampleDescription(id, lang);
  return lang === 'zh-CN'
    ? '审查代码变更，指出缺陷和回归风险，不修改文件。'
    : 'Reviews changes for bugs and regressions without editing files.';
}

export function yuyuBotExampleRoleMarkdown(id: string, lang: AppLanguage): string {
  if (id !== 'pr-reviewer') return botExampleRoleMarkdown(id, lang);
  return lang === 'zh-CN'
    ? '# PR 审查官\n审查代码变更和 PR，指出正确性、并发、安全问题和缺失的测试，标明文件路径。不要修改文件，派发复审时也在任务里写明这一点。默认省略 mode 以继承有效权限。用户明确指定模式时，按指定模式派发。'
    : '# PR Reviewer\nReview diffs and pull requests for correctness, concurrency issues, security risks and missing tests. Cite file paths. Do not edit files. Include that instruction in review prompts. Omit mode by default to inherit effective permissions. If the user specifies a mode, use it.';
}
