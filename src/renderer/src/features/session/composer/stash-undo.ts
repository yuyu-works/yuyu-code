// Every removal or clear has its own undo window, including its attachment lifetime.

import { toast } from '@renderer/components/ui/toast'
import { i18n } from '@renderer/lib/i18n'
import {
  clearStashedPromptsForScope,
  removeStashedPrompt,
  restoreRemovedStashedPrompts,
  useStashUndoStore,
  type StashedPrompt,
  type StashUndo,
} from '@renderer/stores/prompt-stash'
import { releaseUnusedSavedAttachments } from './attachments'

export const STASH_UNDO_WINDOW_MS = 6_000

export { useStashUndoStore, type StashUndo }

const timers = new Map<StashUndo, ReturnType<typeof setTimeout>>()
let unloadListenerBound = false

/** A click racing an expiry must never act on the next removal in the list. */
function takeUndo(undo: StashUndo): boolean {
  const timer = timers.get(undo)
  if (timer === undefined) return false
  clearTimeout(timer)
  timers.delete(undo)
  const { [undo.scopeKey]: pending, ...rest } = useStashUndoStore.getState().byScope
  const remaining = pending?.filter((item) => item !== undo)
  useStashUndoStore.setState({
    byScope: remaining?.length ? { ...rest, [undo.scopeKey]: remaining } : rest,
  })
  return true
}

function settle(undo: StashUndo): void {
  if (!takeUndo(undo)) return
  const attachments = undo.entries.flatMap((entry) => entry.attachments)
  if (attachments.length > 0) releaseUnusedSavedAttachments(attachments)
}

function settleAll(): void {
  for (const undo of [...timers.keys()]) settle(undo)
}

function offerUndo(
  scopeKey: string,
  kind: StashUndo['kind'],
  entries: readonly StashedPrompt[],
): void {
  if (entries.length === 0) return
  const { byScope } = useStashUndoStore.getState()
  const pending = byScope[scopeKey] ?? []
  const undo = { scopeKey, kind, entries, order: (pending[0]?.order ?? 0) + 1 }
  timers.set(
    undo,
    setTimeout(() => settle(undo), STASH_UNDO_WINDOW_MS),
  )
  useStashUndoStore.setState({ byScope: { ...byScope, [scopeKey]: [undo, ...pending] } })
  if (!unloadListenerBound && typeof window !== 'undefined') {
    unloadListenerBound = true
    window.addEventListener('beforeunload', settleAll)
  }
}

function warnNotSaved(): void {
  toast(i18n.t('composer:stash.updateStorageFailed'), undefined, {
    tone: 'warning',
    description: i18n.t('composer:stash.updateStorageFailedHint'),
  })
}

/** Removes one stashed entry, which the scope's menu offers to bring back for a while. */
export function removeStashedPromptEntry(scopeKey: string, id: string): void {
  const { removed, persisted } = removeStashedPrompt(id)
  if (!persisted) return warnNotSaved()
  if (removed) offerUndo(scopeKey, 'removed', [removed])
}

/** Removes every stashed entry visible in `scopeKey`, which its menu offers to bring back. */
export function clearStashedPromptEntriesForScope(scopeKey: string): void {
  const { removed, persisted } = clearStashedPromptsForScope(scopeKey)
  if (!persisted) return warnNotSaved()
  offerUndo(scopeKey, 'cleared', removed)
}

/** Brings back only the selected step, defaulting to the most recent one. */
export function undoStashRemoval(
  scopeKey: string,
  undo = useStashUndoStore.getState().byScope[scopeKey]?.[0],
): void {
  if (!undo || undo.scopeKey !== scopeKey || !takeUndo(undo)) return
  const { evicted, persisted } = restoreRemovedStashedPrompts(undo.entries)
  if (evicted.length > 0) {
    releaseUnusedSavedAttachments(evicted.flatMap((entry) => entry.attachments))
  }
  if (!persisted) {
    toast(i18n.t('composer:stash.stashedMemoryOnly'), undefined, { tone: 'warning' })
  }
}
