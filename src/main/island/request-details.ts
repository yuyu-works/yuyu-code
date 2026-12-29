import { markHidden } from '@shared/hidden-text'
import type { PendingRequest } from '@shared/pending-requests'
import { KETTU_ALLOW_BOT_MCP_OPTION_ID } from '@shared/permission-modes'
import { ruleText, templateText } from '@shared/template-text'
import type { PendingPermission } from '@shared/thread'
import { locale, t } from '../i18n'
import type { HostState } from './view'

export function lastingRule(option: PendingPermission['options'][number]): string | null {
  const rule = ruleText(option.ruleMeta, locale())
  if (rule) return rule
  if (option.nameTemplate?.key === 'codex.approval.allowSession') {
    return templateText(option.nameTemplate, locale()) ?? option.name
  }
  return option.id === KETTU_ALLOW_BOT_MCP_OPTION_ID ? (option.description ?? null) : null
}

export interface WorkTarget {
  host: string
  project: string
  agent: string
}

export function workTarget(
  pending: PendingRequest | undefined,
  owner: HostState,
  hosts: readonly HostState[],
): WorkTarget | undefined {
  if (pending?.kind !== 'tool' || !pending.workSessionId) return undefined
  const target = pending.workHostId
    ? hosts.find((state) => state.host?.id === pending.workHostId)
    : owner
  const work = target?.sessions.get(pending.workSessionId)
  const agent = pending.workAgentId || work?.agentId
  return {
    host:
      target?.host?.name ||
      pending.workHostName ||
      pending.workHostId ||
      t('island.thisComputer'),
    project: work?.worktree
      ? (work.worktree.cwd ?? work.worktree.path)
      : work?.projectPath || pending.workProjectPath || '',
    agent: (agent && target?.agents.get(agent)?.name) || agent || '',
  }
}

export function workLine(work: WorkTarget): string {
  return [work.host, work.project || t('island.projectUnknown'), work.agent]
    .filter(Boolean)
    .map(markHidden)
    .join(' · ')
}
