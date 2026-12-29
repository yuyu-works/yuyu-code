import type { TeamDeletionReport, TeamRemovalReceipt } from '@shared/teams'
import { toast } from '@renderer/components/ui/toast'
import { teamWorkspaceText } from '../team-i18n'
import { ask } from './client'
import { taskText } from './text'

const finished = {
  membership: 'leave.finishedMembership',
  team: 'leave.finishedTeam',
  server: 'leave.finishedServer',
} as const
const notStopped = {
  membership: 'leave.couldNotStop',
  team: 'leave.notStoppedTeam',
  server: 'leave.notStopped',
} as const

function message({ of, status }: TeamRemovalReceipt): string {
  switch (status) {
    case 'done':
      return taskText(finished[of])
    case 'cleanupPending':
      return teamWorkspaceText('teamWorkspace.leave.cleanupPending')
    case 'notStopped':
      return taskText(notStopped[of])
    case 'changed':
      return taskText('leave.changed')
    case 'failed':
      return taskText('leave.unconfirmed')
    case 'interrupted':
      return taskText('leave.interrupted')
  }
}

export function removalReport(report: TeamDeletionReport): string {
  const message = taskText('leave.removalReport', { ...report })
  return report.trashFailed
    ? message + ' ' + taskText('leave.trashFailed', { count: report.trashFailed })
    : message
}

/** A window opened during a stop waits for its outcome. It never repeats the request. */
export async function showRemovalResults(): Promise<void> {
  const results = await ask((client) => client.removalResults())
  if (!results.ok) return
  for (const result of results.data) {
    const { previewId, report, status } = result
    toast(message(result), undefined, {
      tone: status === 'done' && !report ? 'success' : 'warning',
      description: report && removalReport(report),
    })
    void ask((client) => client.ackRemoval({ previewId }))
  }
}
