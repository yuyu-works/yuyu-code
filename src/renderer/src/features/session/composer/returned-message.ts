// Takes a message that was put back in its draft out again, once it turns out to have arrived.

import { browserAnnotationKey } from '@shared/browser'
import { emitAppEvent } from '@renderer/app/events'
import { draftAttachments, setDraftAttachments } from '@renderer/stores/attachments'
import { draftArtifactAttachments, setDraftArtifactAttachments } from './artifact-attachments'
import { draftBrowserAnnotations, setDraftBrowserAnnotations } from './browser-annotations'
import { flushDraft, readDraft, writeDraft } from './drafts'
import { normalizeLineBreaks } from './editor-selection'
import type { Taken } from './use-prompt-box'

/** `text` without `block` and the blank line it is set off with, or null when it is not in there. */
function withoutBlock(text: string, block: string): string | null {
  for (let at = text.indexOf(block); at >= 0; at = text.indexOf(block, at + 1)) {
    const end = at + block.length
    const follows = at > 0
    if (follows && !text.startsWith('\n\n', at - 2)) continue
    if (end < text.length && !text.startsWith('\n\n', end)) continue
    return follows ? text.slice(0, at - 2) + text.slice(end) : text.slice(end + 2)
  }
  return null
}

/**
 * Undoes a prompt box's `restore` of `taken`. What was written since stays, and all of it does once
 * the message itself was changed.
 */
export function removeReturned(draft: string, taken: Taken): void {
  const written = readDraft(draft)
  const text = taken.prompt.trim()
    ? withoutBlock(written, normalizeLineBreaks(taken.prompt))
    : written
  if (text === null) return
  const held = new Set(taken.held.map((item) => item.key))
  const artifacts = new Set(taken.artifacts.map((item) => item.id))
  const annotations = new Set(taken.browserAnnotations.map(browserAnnotationKey))
  setDraftAttachments(
    draft,
    draftAttachments(draft).filter((item) => !held.has(item.key)),
  )
  setDraftArtifactAttachments(
    draft,
    draftArtifactAttachments(draft).filter((item) => !artifacts.has(item.id)),
  )
  setDraftBrowserAnnotations(
    draft,
    draftBrowserAnnotations(draft).filter((item) => !annotations.has(browserAnnotationKey(item))),
  )
  writeDraft(draft, text)
  flushDraft(draft)
  emitAppEvent({ kind: 'draft-written', draft })
}
