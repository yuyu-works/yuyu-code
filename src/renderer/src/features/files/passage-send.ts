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

const MAX_KEPT_SELECTION_COMMENTS = 32
const keptSelectionComments = new Map<string, KeptSelectionComment>()

/** Reads an unfinished selection comment draft for `draftKey`, if any. */
export function readKeptSelectionComment(
  draftKey: string | undefined,
): KeptSelectionComment | null {
  return draftKey ? (keptSelectionComments.get(draftKey) ?? null) : null
}

/** Saves a non-empty unfinished selection comment draft under `draftKey`. */
export function saveKeptSelectionComment(draftKey: string, entry: KeptSelectionComment): void {
  keptSelectionComments.delete(draftKey)
  keptSelectionComments.set(draftKey, entry)
  if (keptSelectionComments.size > MAX_KEPT_SELECTION_COMMENTS) {
    const oldest = keptSelectionComments.keys().next().value
    if (oldest !== undefined) keptSelectionComments.delete(oldest)
  }
}

/** Drops the unfinished selection comment draft for `draftKey`. */
export function deleteKeptSelectionComment(draftKey: string): void {
  keptSelectionComments.delete(draftKey)
}

/** Clears all stashed selection comment drafts across files (used by tests). */
export function clearSelectionCommentDrafts(): void {
  keptSelectionComments.clear()
}
