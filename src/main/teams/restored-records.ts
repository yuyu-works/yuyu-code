import type { TeamProjectSummary, TeamRestoredList, TeamRolledBackItem } from '@shared/teams'
import type { LocalTeam } from './manager'
import type { StoredTeamState } from './storage'
import { noteDigests } from './withdrawals'

/** What the records of each type hold, from type 1 on. */
export const RECORD_KINDS = [
  'project-info',
  'repo',
  'resource',
  'activations',
  'withdrawals',
] as const

/** How this computer's notes on versions name a record. */
export const recordName = (projectId: string | null | undefined, type: number, id: string) =>
  `${projectId ?? 'team'}:${type}:${id}`

/** Whether a record that went back pauses its scope. A skill that is only gone does not. */
export const pausesFor = ({ kind, found }: TeamRolledBackItem) => kind !== 'resource' || found > 0

export function resourceRollback(
  items: readonly TeamRolledBackItem[],
  id: string,
  from: string | null,
) {
  return items.find((i) => i.kind === 'resource' && i.id === id && i.projectId === from)
}

/** Notes what the user agreed to go on with, for the checks that follow. */
export function goOnWith(
  items: readonly TeamRolledBackItem[],
  { secrets, localState }: LocalTeam,
): void {
  const accepted = (localState.acceptedVersions ??= {})
  const lists = secrets?.offlineCache
  if (lists) noteDigests(lists, lists)
  for (const item of items) {
    const { kind, id, projectId, known, found } = item
    const name = recordName(projectId, RECORD_KINDS.indexOf(kind) + 1, id)
    if (pausesFor(item)) accepted[name] = { known, found }
    else delete localState.highestVersions[name]
  }
  if (!secrets || !lists) return
  const gone = (secrets.withdrawnContent ??= {})
  for (const [from, list] of Object.entries(lists.withdrawals ?? {})) {
    // A replacement can already have the same number when only the lists went back.
    const olderList = items.some(
      (i) => i.kind === 'withdrawals' && (i.projectId ?? 'team') === from,
    )
    list.entries = list.entries.filter((entry) => {
      const { reason, mode, scope, resourceId } = entry
      const projectId = scope === 'team' ? null : from
      if (!olderList && !resourceRollback(items, resourceId, projectId)) return true
      entry.digestHex ??= null
      if (!entry.digestHex) return true
      const name = `${from}:${entry.digestHex}`
      const target = { scope, resourceId, version: entry.version }
      if (gone[name]?.mode !== 'security-stop') gone[name] = { reason, mode, target }
      else gone[name].target = target
      return false
    })
  }
}

// Offer explicit publication only for lists this computer accepted in a still-visible scope.
export function restoredLists(
  { acceptedVersions }: StoredTeamState,
  teamId: string,
  projects: readonly TeamProjectSummary[],
): TeamRestoredList[] | undefined {
  if (!acceptedVersions) return undefined
  const lists: TeamRestoredList[] = []
  if (acceptedVersions[recordName(null, 5, teamId)]) {
    lists.push({ projectId: null, kind: 'withdrawals' })
  }
  for (const { projectId } of projects) {
    if (acceptedVersions[recordName(projectId, 4, projectId)]) {
      lists.push({ projectId, kind: 'activations' })
    }
    if (acceptedVersions[recordName(projectId, 5, projectId)]) {
      lists.push({ projectId, kind: 'withdrawals' })
    }
  }
  return lists.length ? lists : undefined
}
