// A composer's send that got no answer: its `requestId` is kept in the draft it went back to, so
// the same message sent again runs once, also after a restart of the app. Once the host says it
// arrived, the draft is cleared if it still is what was sent; if the user added another block
// beside it, only the sent block and its attachments are stripped, leaving the user's new text.

import { browserAnnotationKey } from '@shared/browser'
import {
  fingerprint,
  mayHaveArrived,
  nextSend,
  timedOut,
  type PendingSend,
} from '@shared/pending-send'
import { randomId } from '@shared/random-id'
import type { SessionView } from '@shared/thread'
import { emitAppEvent } from '@renderer/app/events'
import { askWhetherSent } from '@renderer/lib/send-once'
import { draftAttachments, setDraftAttachments } from '@renderer/stores/attachments'
import { commentsOf, keepComments, removeComments } from '@renderer/stores/reply-comments'
import {
  draftArtifactAttachments,
  hydrateDraftArtifactAttachments,
  setDraftArtifactAttachments,
} from './artifact-attachments'
import {
  draftBrowserAnnotations,
  hydrateDraftBrowserAnnotations,
  setDraftBrowserAnnotations,
} from './browser-annotations'
import {
  draftDelegateTarget,
  hydrateDraftDelegateTarget,
  setDraftDelegateTarget,
} from './delegation'
import { hydrateDraftQuotes, quoteFingerprint, setDraftQuotes } from './draft-quotes'
import {
  clearDraft,
  type DraftPendingSend,
  flushDraft,
  pendingForSend,
  readDraft,
  readDraftComments,
  readDraftQuotes,
  writeDraft,
  writePendingSend,
} from './drafts'
import { hydrateDraftHostMentions, setDraftHostMentions } from './host-mentions'
import { hydrateDraftModelMentions, setDraftModelMentions } from './model-mentions'
import { hydrateDraftMentions, setDraftMentions } from './plugin-mentions'
import { normalizeLineBreaks } from './editor-selection'
import { PENDING_TEXT, trackDraftText } from './returned-text'
import { hydrateDraftSessionMentions, setDraftSessionMentions } from './session-mentions'
import type { Taken } from './use-prompt-box'

type Message = Pick<
  Taken,
  'prompt' | 'held' | 'quotes' | 'artifacts' | 'browserAnnotations' | 'delegateTarget'
>

/** Keep the original fingerprint for messages without side quotes, including saved pending sends. */
function messageOf(draft: string, message: Message): string {
  const quotes = quoteFingerprint(message.prompt, message.quotes)
  return fingerprint([
    normalizeLineBreaks(message.prompt),
    message.held.map((item) => item.attachment?.id ?? item.key),
    commentsOf(draft),
    message.artifacts,
    message.browserAnnotations,
    message.delegateTarget,
    ...(quotes === null ? [] : [quotes]),
  ])
}

/** What a session's own settings decide of how a message in it runs. */
export function runsWith({
  agentId,
  provider,
  config,
}: Pick<SessionView, 'agentId' | 'provider' | 'config'>): unknown {
  return [
    agentId,
    provider ?? null,
    config.map((option) => [option.id, option.pending?.value ?? option.value ?? null]),
  ]
}

/** The boxes that show a draft: what they hold can be ahead of it. */
const boxes = new Map<string, Set<() => string>>()

/** Lets a draft be compared with what `text` says a box holds now. */
export function showsDraft(draft: string, text: () => string): () => void {
  const shown = boxes.get(draft) ?? new Set()
  boxes.set(draft, shown.add(text))
  return () => {
    shown.delete(text)
    if (shown.size === 0 && boxes.get(draft) === shown) boxes.delete(draft)
  }
}

/** A box or a file being added can be ahead of the stored draft. */
export function canRestoreDraft(draft: string): boolean {
  return (
    !readDraft(draft) &&
    !draftAttachments(draft).length &&
    ![...(boxes.get(draft) ?? [])].some((text) => text())
  )
}

export function showRestoredDraft(draft: string, hostId: string): void {
  if (!boxes.has(draft)) return
  hydrateDraftMentions(draft)
  hydrateDraftQuotes(draft)
  hydrateDraftSessionMentions(draft)
  hydrateDraftModelMentions(draft)
  hydrateDraftHostMentions(draft)
  hydrateDraftArtifactAttachments(draft)
  hydrateDraftBrowserAnnotations(draft)
  hydrateDraftDelegateTarget(draft)
  emitAppEvent({ kind: 'draft-written', draft })
  emitAppEvent({ kind: 'send-state', draft, state: pendingSendStateOf(draft) })
  watchDraftSend(draft, hostId)
}

function stillHolds(draft: string, message: string): boolean {
  const now = (prompt: string) =>
    messageOf(draft, {
      prompt,
      held: draftAttachments(draft),
      quotes: readDraftQuotes(draft),
      artifacts: draftArtifactAttachments(draft),
      browserAnnotations: draftBrowserAnnotations(draft),
      delegateTarget: draftDelegateTarget(draft),
    })
  return [readDraft(draft), ...[...(boxes.get(draft) ?? [])].map((text) => text())].every(
    (prompt) => now(prompt) === message,
  )
}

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
 * Strips only the sent message's own block and attachments from `draft` when the user wrote
 * additional content beside it. Returns false without modifying the draft if the user edited the
 * sent block itself.
 */
function stripReturned(draft: string, taken: Message): boolean {
  const block = normalizeLineBreaks(taken.prompt)
  if (quoteFingerprint(block, taken.quotes) !== quoteFingerprint(block, readDraftQuotes(draft))) {
    return false
  }
  const liveBoxes = [...(boxes.get(draft) ?? [])].map((text) => normalizeLineBreaks(text()))
  const stored = normalizeLineBreaks(readDraft(draft))
  const views = liveBoxes.length > 0 ? liveBoxes : [stored]
  let nextText: string
  if (block.trim()) {
    const stripped = views.map((text) => withoutBlock(text, block))
    if (stripped.some((text) => text === null)) return false
    if (new Set(stripped).size !== 1) return false
    nextText = stripped[0]!
  } else {
    if (liveBoxes.length > 0 && new Set(liveBoxes).size !== 1) return false
    nextText = views[0]!
  }
  const heldKeys = new Set(taken.held.map((item) => item.key))
  const heldIds = new Set(
    taken.held.flatMap((item) => (item.attachment ? [item.attachment.id] : [])),
  )
  const artifacts = new Set(taken.artifacts.map((item) => item.id))
  const annotations = new Set(taken.browserAnnotations.map(browserAnnotationKey))
  setDraftAttachments(
    draft,
    draftAttachments(draft).filter(
      (item) => !heldKeys.has(item.key) && !(item.attachment && heldIds.has(item.attachment.id)),
    ),
  )
  setDraftArtifactAttachments(
    draft,
    draftArtifactAttachments(draft).filter((item) => !artifacts.has(item.id)),
  )
  setDraftBrowserAnnotations(
    draft,
    draftBrowserAnnotations(draft).filter((item) => !annotations.has(browserAnnotationKey(item))),
  )
  if (
    taken.delegateTarget !== null &&
    JSON.stringify(draftDelegateTarget(draft)) === JSON.stringify(taken.delegateTarget)
  ) {
    setDraftDelegateTarget(draft, null)
  }
  writeDraft(draft, nextText)
  flushDraft(draft)
  emitAppEvent({ kind: 'draft-written', draft })
  return true
}

/** Empties a draft whose message arrived, comments aside; its attachments are the host's now. */
function emptyDraft(draft: string): void {
  forgetSentParts(draft)
  setDraftAttachments(draft, [])
  setDraftMentions(draft, [])
  setDraftQuotes(draft, [])
  setDraftSessionMentions(draft, [])
  setDraftModelMentions(draft, [])
  setDraftHostMentions(draft, [])
  setDraftArtifactAttachments(draft, [])
  setDraftBrowserAnnotations(draft, [])
  setDraftDelegateTarget(draft, null)
  clearDraft(draft)
  emitAppEvent({ kind: 'draft-written', draft })
}

/**
 * A box's message that `sendOnce` sent elsewhere, such as to a Bot, had arrived after all: the
 * draft it was put back in is emptied, or only the sent block is stripped if the user added more
 * beside it. Its comments stay, as they do when such a message is sent.
 */
export function clearArrived(draft: string, taken: Message): void {
  if (stillHolds(draft, messageOf(draft, taken))) {
    emptyDraft(draft)
    keepComments(draft)
  } else if (stripReturned(draft, taken)) {
    keepComments(draft)
  }
  emitAppEvent({ kind: 'send-arrived', draft })
}

export interface DraftSend {
  pending: DraftPendingSend
  /** It is the send that got no answer before, so it may have run already. */
  again: boolean
  /** What was sent, kept in memory so only its own block is stripped if the user wrote more. */
  taken?: Message
}

/** The send of what a box gave up, `taken`; `options` is all else that decides how it runs. */
export function draftSend(
  draft: string,
  scope: string,
  taken: Omit<Message, 'quotes'> & Partial<Pick<Taken, 'quotes' | 'pending'>>,
  options: unknown,
): DraftSend {
  const sent = {
    prompt: taken.prompt,
    held: taken.held,
    quotes: taken.quotes ?? readDraftQuotes(draft),
    artifacts: taken.artifacts,
    browserAnnotations: taken.browserAnnotations,
    delegateTarget: taken.delegateTarget,
  }
  const pending = nextSend(
    pendingForSend(draft, taken.pending ?? null),
    { scope, message: messageOf(draft, sent), options: fingerprint(options) },
    randomId,
  )
  return { pending, again: pending === taken.pending, taken: sent }
}

/** What was sent for each unanswered draft, by draft, while this window stays open. */
interface SentPart {
  requestId: string
  taken?: Message
  original?: ReturnType<typeof trackDraftText>
}
const sentParts = new Map<string, SentPart>()

function forgetSentParts(draft: string): void {
  sentParts.get(draft)?.original?.release()
  sentParts.delete(draft)
}

export type PendingSendState = 'checking' | 'unconfirmed' | null

/** Current user-facing state of a draft's unanswered send, or null when none is unsure. */
export function pendingSendStateOf(draft: string): PendingSendState {
  const pending = pendingForSend(draft)
  if (!pending?.unsure) return null
  return pending.unconfirmed ? 'unconfirmed' : 'checking'
}

/**
 * Keeps a send that got no answer with the draft it was put back in, and asks its host about it.
 * One the host refused is not kept: it did not run. `onArrived` hears of one that had arrived.
 */
export function keepDraftSend(
  draft: string,
  hostId: string | null,
  { pending, taken, again }: DraftSend,
  error: unknown,
  onArrived?: (cleared: boolean) => void,
): void {
  forgetSentParts(draft)
  if (!mayHaveArrived(error)) return
  if (taken) sentParts.set(draft, { requestId: pending.requestId, taken })
  const base: DraftPendingSend = {
    requestId: pending.requestId,
    scope: pending.scope,
    message: pending.message,
    options: pending.options,
  }
  if (
    hostId === null &&
    pending.scope === draft &&
    (!again || pending.localRequestId === pending.requestId)
  ) {
    base.localRequestId = pending.requestId
  }
  const unsure = timedOut(error)
  writePendingSend(draft, unsure ? { ...base, unsure: true } : base)
  flushDraft(draft)
  if (unsure) emitAppEvent({ kind: 'send-state', draft, state: 'checking' })
  watchDraftSend(draft, hostId, onArrived)
}

/** Which host is asked about each draft's send, and by whom, so a later ask replaces it. */
const watches = new Map<string, object>()

/** Stops checking and clears the draft's pending-send state while keeping the draft text intact. */
export function dismissPendingSend(draft: string): void {
  watches.delete(draft)
  forgetSentParts(draft)
  if (pendingForSend(draft) !== null) {
    writePendingSend(draft, null)
    flushDraft(draft)
  }
  emitAppEvent({ kind: 'send-state', draft, state: null })
}

/** Asks the host whether the draft's send without an answer arrived, if it has one. */
export function watchDraftSend(
  draft: string,
  hostId: string | null,
  onArrived?: (cleared: boolean) => void,
): void {
  const pending = pendingForSend(draft)
  if (!pending) return
  let part = sentParts.get(draft)
  if (part?.requestId !== pending.requestId) {
    forgetSentParts(draft)
    part = { requestId: pending.requestId }
    sentParts.set(draft, part)
  }
  const watch = { requestId: pending.requestId, hostId, onArrived, part }
  const running = watches.get(draft) as typeof watch | undefined
  // A second view of the same send shares the check already in flight.
  if (
    running?.requestId === pending.requestId &&
    running.hostId === hostId &&
    running.part === part
  ) {
    if (onArrived) running.onArrived = onArrived
    return
  }
  watches.set(draft, watch)
  const current = () =>
    watches.get(draft) === watch && pendingForSend(draft)?.requestId === pending.requestId
  // A timeout puts the sent block above anything already typed. After a restart
  // only the whole draft can be identified. Keep its mark across missed checks.
  if (!part.original) {
    const text = readDraft(draft)
    const block = part.taken ? normalizeLineBreaks(part.taken.prompt) : text
    if (block && (text === block || text.startsWith(`${block}\n\n`))) {
      part.original = trackDraftText(draft, text, PENDING_TEXT, block.length)
    }
  }
  const unconfirmed = () => {
    const latest = pendingForSend(draft)
    if (!current() || !latest || latest.unconfirmed) return
    writePendingSend(draft, { ...latest, unconfirmed: true })
    flushDraft(draft)
    if (pending.unsure) emitAppEvent({ kind: 'send-state', draft, state: 'unconfirmed' })
  }
  void askWhetherSent(hostId, pending, current, unconfirmed).then((arrived) => {
    if (!arrived) unconfirmed()
    const stillCurrent = current()
    if (watches.get(draft) === watch) watches.delete(draft)
    if (!arrived || !stillCurrent) return
    const rewritten =
      pending.rewritten || (part.original && !part.original.intact(readDraft(draft)))
    forgetSentParts(draft)
    writePendingSend(draft, null)
    const cleared = !rewritten && stillHolds(draft, pending.message)
    let stripped = false
    if (cleared) {
      if (readDraftComments(draft).length > 0) removeComments(draft)
      emptyDraft(draft)
    } else if (!rewritten && part.taken) {
      stripped = stripReturned(draft, part.taken)
      if (!stripped) flushDraft(draft)
    } else {
      flushDraft(draft)
    }
    emitAppEvent({ kind: 'send-arrived', draft })
    watch.onArrived?.(cleared || stripped)
  })
}

/** The sends set aside while a message is edited, by draft, for Put back. */
const aside = new Map<string, PendingSend>()
const asideParts = new Map<string, { requestId: string; taken: Message }>()

/**
 * A message the host had went into the draft, from the thread, the queue or a stopped turn: sent
 * now, it is a message of its own, even one cut back to the very words of the send that got no
 * answer, which the host would take for a repeat and drop. `again` when Put back does not return
 * to this draft: an edit was under way, whose draft it returns to, or none began.
 */
export function setSendAside(draft: string, again: boolean): void {
  const pending = pendingForSend(draft)
  const part = sentParts.get(draft)
  if (!again) {
    if (pending) aside.set(draft, pending)
    else aside.delete(draft)
    if (part?.taken) asideParts.set(draft, { requestId: part.requestId, taken: part.taken })
    else asideParts.delete(draft)
  }
  forgetSentParts(draft)
  if (pending) writePendingSend(draft, null)
}

/** Put back: the draft is again the one from before the edit, and so is its send. */
export function bringSendBack(draft: string, hostId: string | null): void {
  writePendingSend(draft, aside.get(draft) ?? null)
  const part = asideParts.get(draft)
  forgetSentParts(draft)
  if (part) sentParts.set(draft, part)
  aside.delete(draft)
  asideParts.delete(draft)
  watchDraftSend(draft, hostId)
}
