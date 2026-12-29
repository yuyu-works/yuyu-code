// Keeps per-request session card drafts in sync with live thread snapshots and patches so
// answered, withdrawn, cancelled, or reset requests never leave stale drafts behind.

import { decisionCardDraftKey } from '@shared/card-drafts'
import type { DecisionEntry, Patch, ThreadEntry, ThreadState } from '@shared/thread'
import { entryKey, forgetOwnAnswer } from '@renderer/lib/own-answers'
import { clearCardDraft, clearCardDraftByRequest, pruneCardDrafts } from './drafts'

// An answer and its undo can collapse into one update, leaving the same waiting version.
const reopens = new WeakMap<DecisionEntry, number>()
let nextReopen = 0

export function decisionReopen(entry: DecisionEntry): number {
  return reopens.get(entry) ?? 0
}

/** Active permission request IDs and waiting decision keys in a live thread state. */
function activeCardDraftKeys(state: ThreadState): Set<string> {
  const active = new Set<string>()
  for (const entry of Object.values(state.byId)) {
    if ((entry.kind === 'tool' || entry.kind === 'bot_work_request') && entry.permission) {
      active.add(entry.permission.requestId)
    } else if (entry.kind === 'decision' && entry.status === 'waiting') {
      active.add(decisionCardDraftKey(entry.id, entry.version))
    }
  }
  return active
}

/** Only a complete snapshot can vouch for missing requests or cached earlier pages. */
export function pruneThreadCardDrafts(
  sessionId: string,
  state: ThreadState,
  partialPage?: readonly ThreadEntry[],
): void {
  if (!partialPage) {
    pruneCardDrafts(sessionId, activeCardDraftKeys(state))
    return
  }
  for (const entry of partialPage) {
    if (entry.kind !== 'decision') continue
    const current = state.byId[entry.id]
    if (
      entry.status !== 'waiting' ||
      (current?.kind === 'decision' &&
        (current.status !== 'waiting' || current.version !== entry.version))
    ) {
      clearCardDraft(sessionId, decisionCardDraftKey(entry.id, entry.version))
    }
  }
}

/** Drops card drafts whose underlying permission or decision settled, withdrew, or was reset. */
export function cleanupSettledCardDrafts(
  sessionId: string,
  prevState: ThreadState,
  state: ThreadState,
  patches: readonly Patch[],
  resets: boolean,
): void {
  if (resets) {
    pruneCardDrafts(sessionId, activeCardDraftKeys(state))
    return
  }
  const checked = new Set<string>()
  for (const patch of patches) {
    if (patch.op === 'thread.truncate') {
      for (const prev of Object.values(prevState.byId)) {
        if (prev.id in state.byId) continue
        if ((prev.kind === 'tool' || prev.kind === 'bot_work_request') && prev.permission) {
          clearCardDraftByRequest(sessionId, prev.permission.requestId)
        } else if (prev.kind === 'decision' && prev.status === 'waiting') {
          clearCardDraft(sessionId, decisionCardDraftKey(prev.id, prev.version))
        }
      }
      continue
    }
    if (patch.op !== 'entry.update') continue
    if (checked.has(patch.id)) continue
    checked.add(patch.id)
    const prev = prevState.byId[patch.id]
    if (!prev) continue
    const curr = state.byId[patch.id]
    if ((prev.kind === 'tool' || prev.kind === 'bot_work_request') && prev.permission) {
      const currReqId =
        curr && (curr.kind === 'tool' || curr.kind === 'bot_work_request')
          ? curr.permission?.requestId
          : null
      if (currReqId !== prev.permission.requestId) {
        clearCardDraftByRequest(sessionId, prev.permission.requestId)
      }
    } else if (prev.kind === 'decision') {
      const reopened =
        curr?.kind === 'decision' &&
        curr.version === prev.version &&
        curr.status === 'waiting' &&
        'answer' in patch.changes &&
        patch.changes.answer === null
      if (reopened) {
        reopens.set(curr, ++nextReopen)
        forgetOwnAnswer(entryKey(sessionId, curr.id))
      }
      if (prev.status !== 'waiting') continue
      if (
        reopened ||
        !curr ||
        curr.kind !== 'decision' ||
        curr.status !== 'waiting' ||
        curr.version !== prev.version
      ) {
        clearCardDraft(sessionId, decisionCardDraftKey(prev.id, prev.version))
      }
    }
  }
}
