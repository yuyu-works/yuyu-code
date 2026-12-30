// The rule for a row imported again under the same key, shared by the database and the tests.

import { harnessOf } from '@shared/agents'
import type { AgentId } from '@shared/thread'
import { isAgyPlaceholderModel } from '../acp/agy-proto'
import { rowTotal, type FileCursor, type UsageRow } from './model'

function isUnresolvedModel(model: string): boolean {
  return model === '' || isAgyPlaceholderModel(model)
}

/**
 * Whether `next` replaces `stored`: a message read half-written grows when a later scan finds
 * more of it, or gains a resolved model or reported cost once later records provide them.
 */
export function keepsNewer(stored: UsageRow, next: UsageRow): boolean {
  if (next.output !== stored.output) return next.output > stored.output
  const nextTotal = rowTotal(next)
  const storedTotal = rowTotal(stored)
  if (nextTotal !== storedTotal) return nextTotal > storedTotal
  if (next.cacheWrite1h !== stored.cacheWrite1h) return next.cacheWrite1h > stored.cacheWrite1h
  if (!stored.usageUnknown && next.usageUnknown) return true
  // A partial read says nothing about a stored estimate. Nonzero spikes can also be
  // detected across files only once the database settles the entire session.
  if (stored.usageUnknown && next.output === 0 && next.usageUnknown === false) return true
  if (isUnresolvedModel(stored.model) && !isUnresolvedModel(next.model)) return true
  return (stored.cost ?? null) === null && (next.cost ?? null) !== null
}

/** Cursor id another instance of the same harness would have stored for the same log file. */
export function peerCursorId(cursor: FileCursor, other: AgentId): string | null {
  const harness = harnessOf(cursor.agentId)
  if (other === cursor.agentId || harnessOf(other) !== harness) return null
  const prefix = `${cursor.agentId}:`
  const bare =
    cursor.agentId === harness
      ? cursor.id
      : cursor.id.startsWith(prefix)
        ? cursor.id.slice(prefix.length)
        : null
  if (!bare) return null
  return other === harness ? bare : `${other}:${bare}`
}
