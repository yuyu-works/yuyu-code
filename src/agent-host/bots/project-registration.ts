import { normalizeBotGrants } from '@shared/bot-grants'
import { BOT_MAX_GRANTS, type BotGrant, type BotHostTarget } from '@shared/bots'
import { HostError } from '../errors'
import { tYuyu } from '../i18n'
import type { ProjectGrantPlan } from './bot-targets'
import { sameBotGrantPermissions } from './grants'

type PathGrant = Extract<BotGrant, { kind: 'folder' | 'project' }>

export interface ResolvedProjectGrant extends ProjectGrantPlan {
  oldFolders: PathGrant[]
  oldProjects: PathGrant[]
}

/** Compute the proposed grants without changing the live Bot. */
export function projectGrantChange(
  current: BotGrant[],
  host: BotHostTarget,
  project: { path: string; name: string },
  plan: ResolvedProjectGrant,
  register: boolean,
) {
  const removed = new Set<BotGrant>(
    plan.inheritedByComputer ? plan.oldFolders : [...plan.oldFolders, ...plan.oldProjects],
  )
  const kept = current.filter((grant) => !removed.has(grant))
  let grants: BotGrant[]
  if (plan.inheritedByComputer) {
    if (!removed.size) return
    grants = normalizeBotGrants(kept)
  } else {
    grants = normalizeBotGrants([
      ...kept,
      {
        kind: 'project',
        hostId: host.hostId,
        hostName: host.name,
        path: project.path,
        name: project.name,
        level: plan.effectiveLevel,
      },
    ])
    const replacement = grants.find(
      (g) =>
        g.kind === 'project' &&
        g.hostId === host.hostId &&
        g.path === project.path &&
        g.level === plan.effectiveLevel,
    )
    if (!replacement) {
      throw new HostError('conflict', tYuyu('botGrantCard.limit', { max: BOT_MAX_GRANTS }))
    }
    // A retry may already have the project grant from an earlier attempt.
    if (register && sameBotGrantPermissions(current, grants)) return
  }

  return grants
}
