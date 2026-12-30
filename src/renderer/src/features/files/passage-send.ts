// What the Comment and Ask of a previewed file do with the words selected in it, wherever the file
// is previewed: the Files pane of a session, or a Bot's file column.

import { useTranslation } from 'react-i18next'
import { toast } from '@renderer/components/ui/toast'
import { i18n } from '@renderer/lib/i18n'
import { fileQuote, type FilePassage } from './file-quote'
import {
  sendFileSelectionNote,
  useNoteSendAvailability,
  type NoteDisabledReason,
} from './file-note-send'
import { quoteInComposer, type ComposerDestination } from './mention-lines'
import type { PassageAt, PassageComment } from './passage-actions'

const NOTE_DISABLED_KEY = {
  'no-session': 'note.disabled.noSession',
  subagent: 'note.disabled.subagent',
  starting: 'note.disabled.starting',
  'held-outside': 'note.disabled.heldOutside',
  unavailable: 'note.disabled.unavailable',
} as const satisfies Record<NoteDisabledReason, string>

/** Sends comments on the file `path` to `sessionId`, and whether it takes them now. */
export function usePassageComment(sessionId: string | null, path: string) {
  const { t } = useTranslation('files')
  const availability = useNoteSendAvailability(sessionId)
  const onComment: PassageComment = async (passage, note, receipt) => {
    if (!sessionId) throw new Error(t('note.disabled.noSession'))
    const result = await sendFileSelectionNote({
      sessionId,
      path,
      passage,
      note,
      optimistic: availability.canSend && availability.mode === 'send',
      ...receipt,
    })
    if (result.outcome === 'queued') toast(t('note.queuedToast'))
  }
  return {
    canComment: availability.canSend,
    queued: availability.canSend && availability.mode === 'queue',
    disabledReason: availability.canSend ? null : t(NOTE_DISABLED_KEY[availability.reason]),
    onComment,
  }
}

/** Quotes a passage of the file `path` in the composer of `target`, or says why it could not. */
export function askAboutPassage(
  target: ComposerDestination,
  path: string,
  passage: FilePassage,
): void {
  const missed = quoteInComposer(target, fileQuote(path, passage))
  if (missed === 'no-composer') toast(i18n.t('files:tree.noComposer'))
  else if (missed === 'full') toast(i18n.t('composer:attachments.limit'))
}

/** Whether the selection toolbar or an open comment box stays mounted. */
export function shouldShowSelectionActions(state: {
  hasSelection: boolean
  canComment: boolean
  hasAgent: boolean
  writing: boolean
}): boolean {
  return state.hasSelection && (state.canComment || state.hasAgent || state.writing)
}

/** Unfinished selection comment preserved per owner+file across switches. */
export interface KeptSelectionComment {
  passage: FilePassage
  at: PassageAt
  width: number
  text: string
}

interface StoredSelectionComment {
  entry: KeptSelectionComment
  revision: number
}

type SelectionCommentSettledListener = (passageText: string, body: string) => void

const MAX_KEPT_SELECTION_COMMENTS = 32
let nextSelectionCommentRevision = 0
const keptSelectionComments = new Map<string, StoredSelectionComment>()
const selectionCommentSettledListeners = new Map<string, Set<SelectionCommentSettledListener>>()

/** Reads an unfinished selection comment draft for `draftKey`, if any. */
export function readKeptSelectionComment(
  draftKey: string | undefined,
): KeptSelectionComment | null {
  return draftKey ? (keptSelectionComments.get(draftKey)?.entry ?? null) : null
}

/** Reads the revision of the currently stashed selection comment for `draftKey`. */
export function readKeptSelectionCommentRevision(draftKey: string | undefined): number | undefined {
  return draftKey ? keptSelectionComments.get(draftKey)?.revision : undefined
}

/** Saves a non-empty unfinished selection comment draft under `draftKey`. */
export function saveKeptSelectionComment(draftKey: string, entry: KeptSelectionComment): void {
  const existing = keptSelectionComments.get(draftKey)
  const same =
    existing !== undefined &&
    existing.entry.text === entry.text &&
    existing.entry.passage.text === entry.passage.text
  const revision = same ? existing.revision : ++nextSelectionCommentRevision
  keptSelectionComments.delete(draftKey)
  keptSelectionComments.set(draftKey, { entry, revision })
  if (keptSelectionComments.size > MAX_KEPT_SELECTION_COMMENTS) {
    const oldest = keptSelectionComments.keys().next().value
    if (oldest !== undefined) keptSelectionComments.delete(oldest)
  }
}

/** Drops the unfinished selection comment draft for `draftKey`. */
export function deleteKeptSelectionComment(draftKey: string): void {
  keptSelectionComments.delete(draftKey)
}

/**
 * Clears the stashed selection comment for `draftKey` when an in-flight send succeeds or is
 * confirmed arrived and the kept draft still matches the sent passage, text, and revision.
 */
export function settleKeptSelectionComment(
  draftKey: string,
  passageText: string,
  body: string,
  revision?: number,
): boolean {
  const stored = keptSelectionComments.get(draftKey)
  if (
    !stored ||
    stored.entry.text !== body ||
    stored.entry.passage.text !== passageText ||
    (revision !== undefined && stored.revision !== revision)
  ) {
    return false
  }
  keptSelectionComments.delete(draftKey)
  const listeners = selectionCommentSettledListeners.get(draftKey)
  if (listeners) {
    for (const listener of [...listeners]) listener(passageText, body)
  }
  return true
}

/** Subscribes to a stashed selection comment under `draftKey` being settled after a switch. */
export function subscribeSelectionCommentSettled(
  draftKey: string,
  listener: SelectionCommentSettledListener,
): () => void {
  let set = selectionCommentSettledListeners.get(draftKey)
  if (!set) {
    set = new Set()
    selectionCommentSettledListeners.set(draftKey, set)
  }
  set.add(listener)
  return () => {
    set.delete(listener)
    if (set.size === 0) selectionCommentSettledListeners.delete(draftKey)
  }
}

/** Clears all stashed selection comment drafts across files (used by tests). */
export function clearSelectionCommentDrafts(): void {
  keptSelectionComments.clear()
  selectionCommentSettledListeners.clear()
  nextSelectionCommentRevision = 0
}
