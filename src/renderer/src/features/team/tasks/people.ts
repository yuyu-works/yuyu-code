// Who a task is about. Somebody whose name the server has not given is called by what they are.

import type { TeamDetailSnapshot, TeamProjectSummary, TeamTaskPerson } from '@shared/teams'
import type { TaskTranslate } from './text'

export interface Names {
  /** Inside a sentence. */
  name: (person: TeamTaskPerson) => string
  /** Where a sentence starts, or alone. */
  startName: (person: TeamTaskPerson) => string
}

/** A person's name from wherever it is known, or null. */
export function knownName(
  team: Pick<TeamDetailSnapshot, 'members'>,
  project: Pick<TeamProjectSummary, 'members'> | null,
  accountId: string,
  displayName?: string | null,
): string | null {
  return (
    displayName ||
    project?.members.find((m) => m.accountId === accountId)?.displayName ||
    team.members.find((m) => m.accountId === accountId)?.displayName ||
    null
  )
}

export function namesIn(
  t: TaskTranslate,
  team: Pick<TeamDetailSnapshot, 'members'>,
  project: Pick<TeamProjectSummary, 'members'> | null,
): Names {
  const known = ({ accountId, displayName }: TeamTaskPerson) =>
    knownName(team, project, accountId, displayName)
  const isLead = ({ accountId }: TeamTaskPerson) =>
    project?.members.find((m) => m.accountId === accountId)?.role === 'lead'
  return {
    name: (person) =>
      person.isMe ? t('who.you') : (known(person) ?? t(isLead(person) ? 'who.lead' : 'who.member')),
    startName: (person) =>
      person.isMe
        ? t('who.youStart')
        : (known(person) ?? t(isLead(person) ? 'who.leadStart' : 'who.memberStart')),
  }
}
