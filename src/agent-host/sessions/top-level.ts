// Where a session sits in the list: under its parent, or at the top level after leaving it.

import type { SessionRecord } from '../storage'

type Place = Pick<SessionRecord, 'parentId' | 'formerParentId'>

/**
 * The session this one is, or was, a sub-session of. A sub-session the user made has no other link
 * to that session, so whatever tells the user's own sessions from sub-sessions asks here: showing
 * one at the top level must not grant it anything.
 */
export function parentOrFormer(record: Place): string | null {
  return record.parentId ?? record.formerParentId ?? null
}

/** The place of a new session: under its parent, or at the top level with the parent remembered. */
export function placedUnder(parentId: string | undefined, topLevel = false): Place {
  if (parentId === undefined) return { parentId: null }
  return topLevel ? { parentId: null, formerParentId: parentId } : { parentId }
}
