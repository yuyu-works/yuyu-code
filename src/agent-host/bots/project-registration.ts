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

/** Keep the exact replacement so a failed registration can undo just this migration. */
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
  let replacement: BotGrant | undefined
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
    replacement = grants.find(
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

  return {
    grants,
    restore(latest: BotGrant[]) {
      if (!plan.oldFolders.length || (replacement && !latest.includes(replacement))) return
      // A folder and a project cannot coexist at the same path. Remove our project first.
      const restored = latest.filter((g) => g !== replacement)
      for (const [index, grant] of current.entries()) {
        if (removed.has(grant)) restored.splice(index, 0, grant)
      }
      if (normalizeBotGrants(restored).length !== restored.length) return
      return restored
    },
  }
}
