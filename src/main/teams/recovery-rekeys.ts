import { bytesToHex } from '@noble/hashes/utils.js'
import type { State } from '@shared/team-crypto/chain'
import { bytesToUuid, uuidToBytes } from '@shared/teams'
import type { WireRekeyTask } from './http'

/** An owner sees tasks for empty projects too. Those need separate project recovery. */
export function noOwnRekeys(tasks: WireRekeyTask[] | null, projects: { id: string }[]) {
  if (!tasks) return false
  const mine = new Set(projects.map((p) => p.id))
  return !tasks.some((t) => !t.projectId || mine.has(t.projectId))
}

/** Older servers send no hints on recovery. Retain removals first seen in a later refresh too. */
export function rememberRemovals(known: WireRekeyTask[] | undefined, tasks: WireRekeyTask[]) {
  if (!known) return false
  const seen = new Set(known.map((t) => t.id))
  const before = known.length
  for (const task of tasks) {
    if (seen.has(task.id) || (!task.targetAccountId && !task.targetDeviceId)) continue
    known.push(task)
    seen.add(task.id)
  }
  return known.length !== before
}

/** A stale task response must not release a recovered device while an old grant still stands. */
export function removalStillPending(
  state: State,
  known: WireRekeyTask[],
  recoveredAt: number,
  projectId?: string,
): boolean {
  return known.some((task) => {
    if ((task.projectId ?? undefined) !== projectId) return false
    if (task.targetDeviceId) {
      return state.recipients.some((id) => bytesToUuid(id) === task.targetDeviceId)
    }
    if (!task.targetAccountId) return false
    const grant = state.members.get(bytesToHex(uuidToBytes(task.targetAccountId)))
    // A member who was invited back later has a different grant.
    return grant !== undefined && grant.since < recoveredAt
  })
}
