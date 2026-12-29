// What the user does with side chats: opening the window of a session, on a passage or not, asking
// in it, taking an answer back to the main conversation, and turning one into a session.

import type { SessionSummary } from '@shared/agent-host'
import { splitLeadingThinking } from '@shared/leading-thinking'
import { mayHaveArrived } from '@shared/pending-send'
import type { SideQuote } from '@shared/prompt-stash'
import { hostOfSessionKey, sessionKey } from '@shared/session-keys'
import type { SideAccess, SidePassage, SideSessions } from '@shared/side-sessions'
import type { ThreadState } from '@shared/thread'
import { emitAppEvent } from '@renderer/app/events'
import { toast } from '@renderer/components/ui/toast'
import {
  addDraftQuote,
  hydrateDraftQuotes,
  quoteFingerprint,
  quoteToken,
  type DraftQuoteInput,
} from '@renderer/features/session/composer/draft-quotes'
import {
  flushDraft,
  readDraft,
  readDraftQuotes,
  writeDraft,
} from '@renderer/features/session/composer/drafts'
import { trackSideCommand } from '@renderer/features/session/composer/returned-text'
import { userText } from '@renderer/features/session/entries/user-text'
import { errorCode, errorMessage, host } from '@renderer/lib/host'
import { i18n } from '@renderer/lib/i18n'
import { pageIsKept } from '@renderer/stores/kept-page'
import {
  askSide,
  joinSideQuotes,
  openSideChat,
  setSideDraft,
  sideDraft,
  sideOverride,
} from '@renderer/stores/side-chat'
import { sideChatsOf, useSessionsStore } from '@renderer/stores/sessions'
import {
  askedAmong,
  canAskBotAside,
  setSideWindow,
  sideWindowOf,
  useSidesStore,
  type SideSetup,
} from '@renderer/stores/sides'
import { useThreadsStore } from '@renderer/stores/threads'
import { openSession } from '@renderer/stores/view'
import { legacySideSend } from './legacy-side-send'

/** A passage of the main conversation, as its selection gives it. */
export type AskedPassage = DraftQuoteInput & SidePassage

/** The most of a whole side chat that its chip carries. */
const WHOLE_CHARS = 60_000

export const sideName = (side: SessionSummary | undefined): string =>
  side?.title || i18n.t('session:side.new')

/** Whether a session of this way is asked in the window itself. */
export const asksHere = (setup: SideSetup | null): boolean =>
  setup?.way === 'cached' || setup?.way === 'uncached'

const loading = new Map<string, Promise<SideSetup | null>>()
const openSeq = new Map<string, number>()

function nextOpenSeq(sessionId: string): number {
  const seq = (openSeq.get(sessionId) ?? 0) + 1
  openSeq.set(sessionId, seq)
  return seq
}

function legacySide(sessionId: string): SideSetup {
  const setup: SideSetup = { way: 'old', readOnly: false, rereads: null }
  setSideWindow(sessionId, { setup, shown: null })
  return setup
}

/** Reads a session's side chats and how a new one would answer; null when its host did not say. */
export function loadSides(sessionId: string): Promise<SideSetup | null> {
  const running = loading.get(sessionId)
  if (running) return running
  const read = async (): Promise<SideSetup | null> => {
    let result: SideSessions
    try {
      result = await host('sessions.sides', { sessionId })
    } catch (error) {
      if (errorCode(error) !== 'unknown_method') {
        // A previously detected old host is not permission to ask after a failed refresh.
        const { setup, shown } = sideWindowOf(sessionId)
        if (setup?.way === 'old' || setup?.way === 'separate' || shown === sessionId) {
          setSideWindow(sessionId, { setup: null, error: errorMessage(error) })
        }
        throw error
      }
      return legacySide(sessionId)
    }
    // Bot chats can answer on the main thread even though they cannot open a side session.
    if (
      result.way === 'none' &&
      canAskBotAside(useThreadsStore.getState().replicas[sessionId]?.state?.session)
    ) {
      return legacySide(sessionId)
    }
    const { sides, ...setup } = result
    useSessionsStore.getState().upsertMany(sides)
    const before = sideWindowOf(sessionId)
    setSideWindow(sessionId, { setup })
    // Reconnecting an open legacy window has no show() waiting to select its first session.
    // Share this work with the list read so simultaneous refreshes open at most one blank.
    if (before.open && before.setup?.way === 'old' && asksHere(setup) && !pageIsKept(sessionId)) {
      const waiting = () => {
        const now = sideWindowOf(sessionId)
        return now.open && now.shown === null && now.setup === setup && !pageIsKept(sessionId)
      }
      const { leaving } = useSidesStore.getState()
      const last = askedAmong(sides, leaving)[0] ?? sides.find((side) => !leaving.includes(side.id))
      try {
        const id = last?.id ?? (await openBlank(sessionId))
        if (waiting() && validSide(sessionId, id)) {
          setSideWindow(sessionId, { shown: id, error: null })
        }
      } catch (error) {
        if (waiting()) setSideWindow(sessionId, { error: errorMessage(error) })
        throw error
      }
    }
    return setup
  }
  const promise = read().finally(() => loading.delete(sessionId))
  loading.set(sessionId, promise)
  return promise
}

/** The side chat the window comes back to: the one it showed, or else the one asked last. */
function lastShown(sessionId: string): string | null {
  const { byId } = useSessionsStore.getState()
  const { shown } = sideWindowOf(sessionId)
  const { leaving } = useSidesStore.getState()
  if (shown !== null && byId[shown]?.side?.of === sessionId && !leaving.includes(shown))
    return shown
  return askedAmong(sideChatsOf(byId, sessionId), leaving)[0]?.id ?? null
}

async function openBlank(sessionId: string): Promise<string> {
  const side = await host('sessions.sideOpen', { sessionId })
  useSessionsStore.getState().upsert(side)
  return side.id
}

interface OpenOptions {
  /** A side chat of its own, even when the window shows one. */
  fresh?: boolean
  passage?: AskedPassage
  /** Asked at once. */
  question?: string
  paneId?: string
  command?: string
}

export interface SideQuestion {
  text: string
  paneId?: string
  accepted(): void
  arrival?: { id: string; send: boolean }
  sending: boolean
  current(id?: string): boolean
  release(awaitingReceipt?: boolean): void
}

// The same request must still own this window after each wait, including a sign-in check.
const questions = new Map<string, SideQuestion>()

export function sideQuestion(main: string): SideQuestion | undefined {
  return questions.get(main)
}

export function cancelSideQuestion(main: string, paneId?: string): void {
  const question = questions.get(main)
  if (question && !question.sending && (paneId === undefined || paneId === question.paneId)) {
    question.release()
  }
}

function validSide(main: string, id: string): boolean {
  return (
    !pageIsKept(id) &&
    hostOfSessionKey(id) === hostOfSessionKey(main) &&
    useSessionsStore.getState().byId[id]?.side?.of === main &&
    !useSidesStore.getState().leaving.includes(id)
  )
}

function offerQuestion(main: string, options: OpenOptions): SideQuestion {
  const raw = options.command
  const command = raw ? trackSideCommand(main, raw) : null
  const quotes = () => (raw ? quoteFingerprint(raw, readDraftQuotes(main)) : null)
  const sentQuotes = quotes()
  const question: SideQuestion = {
    text: options.question ?? '',
    paneId: options.paneId,
    accepted() {
      if (!command) return
      const next = quotes() === sentQuotes ? command.cut(readDraft(main)) : null
      command.release()
      if (next === null) return
      writeDraft(main, next)
      flushDraft(main)
      emitAppEvent({ kind: 'draft-written', draft: main })
    },
    sending: false,
    current(id) {
      const { open, shown, setup } = sideWindowOf(main)
      if (questions.get(main) !== question || !open || pageIsKept(main)) return false
      if (command && (!command.intact(readDraft(main)) || quotes() !== sentQuotes)) return false
      if (id === undefined) return true
      return question.arrival?.id === id && shown === id && asksHere(setup) && validSide(main, id)
    },
    release(awaitingReceipt) {
      // A timed-out send may still get a receipt through sendOnce.
      if (!awaitingReceipt) command?.release()
      if (questions.get(main) === question) questions.delete(main)
      if (question.arrival && useSidesStore.getState().arriving === question.arrival) {
        useSidesStore.setState({ arriving: null })
      }
    },
  }
  questions.set(main, question)
  return question
}

/**
 * Opens a session's window. A passage selected while the window is closed starts a side chat of
 * its own; while it is open, the passage goes into the side chat it shows.
 */
export function openSide(sessionId: string, options: OpenOptions = {}): void {
  if (pageIsKept(sessionId)) return
  if (options.question !== undefined && questions.get(sessionId)?.sending) return
  cancelSideQuestion(sessionId)
  const request = options.question !== undefined ? offerQuestion(sessionId, options) : undefined
  const { open, setup } = sideWindowOf(sessionId)
  const fresh = options.fresh ?? (!open && options.passage !== undefined)
  const seq = nextOpenSeq(sessionId)
  setSideWindow(sessionId, {
    open: true,
    openingFresh: fresh,
    error: null,
    ...(!open && setup?.way === 'old' ? { setup: null } : {}),
  })
  let awaitingReceipt = false
  void show(sessionId, { ...options, fresh }, seq, request)
    .catch((error: unknown) => {
      awaitingReceipt = Boolean(request?.sending && mayHaveArrived(error))
      if (openSeq.get(sessionId) !== seq || (request && !request.current())) return
      setSideWindow(sessionId, { openingFresh: false, error: errorMessage(error) })
    })
    .finally(() => {
      if (openSeq.get(sessionId) === seq && sideWindowOf(sessionId).openingFresh) {
        setSideWindow(sessionId, { openingFresh: false })
      }
      if (!request?.arrival) request?.release(awaitingReceipt)
    })
}

async function show(
  sessionId: string,
  options: OpenOptions,
  seq: number,
  request?: SideQuestion,
): Promise<void> {
  // A fresh quoted draft needs no history. Reuse a known side-capable host unless
  // a refresh is already under way. Legacy hosts and /btw still need a fresh read.
  const known = sideWindowOf(sessionId).setup
  const setup =
    options.fresh && options.passage && !request && asksHere(known) && !loading.has(sessionId)
      ? known
      : await loadSides(sessionId)
  const closed = () =>
    openSeq.get(sessionId) !== seq ||
    pageIsKept(sessionId) ||
    !sideWindowOf(sessionId).open ||
    (request && !request.current())
  if (closed()) return
  const { passage, question } = options
  const earlier = asksHere(setup) && sideWindowOf(sessionId).shown === sessionId
  if (setup?.way === 'old' || (earlier && !options.fresh && !options.command)) {
    const session = useThreadsStore.getState().replicas[sessionId]?.state?.session
    const bot = session?.origin === 'bot_main'
    if (bot && !canAskBotAside(session)) return
    if (question && request && (bot || options.command)) {
      // Keep the command in its own draft until the host accepts the question.
      openSideChat(sessionId)
      const side = session?.sideChat
      let answerAgent = side?.answerAgent
      if (!bot && side?.route === 'none') {
        const { agents } = await host('sessions.sideAgents', { sessionId })
        if (closed() || sideWindowOf(sessionId).setup?.way !== 'old') return
        const picked = sideOverride(sessionId).agentId ?? answerAgent
        const selected = agents.find((agent) => agent.agentId === picked) ?? agents[0]
        if (!selected) return
        answerAgent = selected.agentId
      }
      request.sending = true
      const picks = bot ? null : legacySideSend(sessionId, side, answerAgent)
      await askSide(
        sessionId,
        question,
        null,
        picks?.agentId,
        picks?.mode ?? 'queue',
        undefined,
        picks?.overrides,
        request.accepted,
      )
      request.accepted()
      return
    }
    // A suggestion without a submitted command still only fills the old host's side draft.
    const draft = sideDraft(sessionId)
    if (question) {
      setSideDraft(sessionId, { text: [draft.text, question].filter(Boolean).join('\n\n') })
    }
    // Selecting the same passage during a send is still a new edit.
    const quote = passage ? joinSideQuotes(draft.quote, passage.text) : null
    openSideChat(sessionId, quote ?? undefined)
    request?.accepted()
    return
  }
  if (!asksHere(setup)) {
<<<<<<< e5e10cdfbbde5cd8f5dec85f4668087b2ed37854
    // One asked before its session was given to this agent stays readable.
    setSideWindow(sessionId, { shown: lastShown(sessionId), openingFresh: false })
=======
>>>>>>> 0d113b23f128529960540b58ce485cc4b19c3cac
    if (passage) heldPassages.set(sessionId, passage)
    const shown = setup?.way === 'separate' ? null : lastShown(sessionId)
    if (setup?.way === 'separate') {
      const quote = passage && joinSideQuotes(sideDraft(sessionId).quote, passage.text)
      openSideChat(sessionId, quote ?? undefined)
    }
    setSideWindow(sessionId, { shown })
    return
  }
  const side = (options.fresh ? null : lastShown(sessionId)) ?? (await openBlank(sessionId))
  if (closed() || !validSide(sessionId, side) || !asksHere(sideWindowOf(sessionId).setup)) return
  const before = sideWindowOf(sessionId)
  const alreadyMounted = before.shown === side && !before.openingFresh
  if (passage) {
    quoteInto(side, { ...passage, sessionId }, alreadyMounted)
    const { entryId, start, end } = passage
    // Its mark is a way back to the side chat and nothing the question waits for.
    host('sessions.sideMark', { sessionId: side, passage: { entryId, start, end } }).catch(() => {})
  }
  setSideWindow(sessionId, { shown: side, openingFresh: false })
  const arriving = { id: side, send: Boolean(question) }
  if (request && question) request.arrival = arriving
  else request?.accepted()
  useSidesStore.setState({ arriving })
}

/** The passages of sessions whose agent cannot answer beside them, for a session of its own. */
const heldPassages = new Map<string, AskedPassage>()

export const heldPassage = (sessionId: string): AskedPassage | undefined =>
  heldPassages.get(sessionId)

/** Puts a quote after what a draft holds, in the composer too when it is on screen. */
function quoteInto(draft: string, quote: DraftQuoteInput, emit = true): void {
  hydrateDraftQuotes(draft)
  const text = readDraft(draft)
  const added = addDraftQuote(draft, text, quote)
  if (!added) return
  const before = text === '' || /\s$/.test(text) ? text : `${text} `
  writeDraft(draft, `${before}${quoteToken(added.id)} `)
  if (emit) emitAppEvent({ kind: 'draft-written', draft, focus: true })
}

/** Closes the window and gives the keyboard back to the main conversation; what runs goes on. */
export function hideSide(sessionId: string): void {
  if (!sideWindowOf(sessionId).open) return
  cancelSideQuestion(sessionId)
  nextOpenSeq(sessionId)
  heldPassages.delete(sessionId)
  const { active } = useSidesStore.getState()
  setSideWindow(sessionId, { open: false, openingFresh: false, error: null })
  if (active === null) return
  useSidesStore.setState({ active: null })
  emitAppEvent({ kind: 'focus-composer', sessionId })
}

export function toggleSide(sessionId: string): void {
  if (sideWindowOf(sessionId).open) hideSide(sessionId)
  else openSide(sessionId)
}

export function newSide(sessionId: string): void {
  openSide(sessionId, { fresh: true })
}

<<<<<<< e5e10cdfbbde5cd8f5dec85f4668087b2ed37854
/** A notification may arrive before the parent's list, or after a side chat moved out. */
export function pickNoticeSide(main: string, rawId: string): void {
  const id = sessionKey(hostOfSessionKey(main), rawId)
  if (useSessionsStore.getState().byId[id]) {
    if (validSide(main, id)) pickSide(main, id)
    return
  }
  const seq = nextOpenSeq(main)
  void loadSides(main)
    .then(() => {
      if (openSeq.get(main) === seq && validSide(main, id)) pickSide(main, id)
    })
    .catch(tellSideError)
=======
/** Keep the parent draft, queue and answers together, separate from a fork's composer. */
export function pickEarlier(sessionId: string): void {
  if (!asksHere(sideWindowOf(sessionId).setup)) return
  cancelSideQuestion(sessionId)
  setSideWindow(sessionId, { shown: sessionId, error: null })
  openSideChat(sessionId)
>>>>>>> 0d113b23f128529960540b58ce485cc4b19c3cac
}

export function pickSide(sessionId: string, sideId: string): void {
  cancelSideQuestion(sessionId)
  nextOpenSeq(sessionId)
  setSideWindow(sessionId, { open: true, shown: sideId, openingFresh: false, error: null })
  useSidesStore.setState({ arriving: { id: sideId, send: false } })
  if (!useSessionsStore.getState().byId[sideId]) {
    void loadSides(sessionId).catch(() => {})
  }
}

export const tellSideError = (error: unknown): void =>
  toast(errorMessage(error), undefined, { tone: 'warning' })

const updatingAccess = new Set<string>()

export async function setSideAccess(sideId: string, access: SideAccess): Promise<boolean> {
  const { byId, upsert } = useSessionsStore.getState()
  const before = byId[sideId]?.side
  if (!before || before.access === access || updatingAccess.has(sideId)) return false
  if (pageIsKept(sideId) || pageIsKept(before.of)) return false
  if (!asksHere(sideWindowOf(before.of).setup)) return false
  updatingAccess.add(sideId)
  try {
    await host('sessions.sideAccess', { sessionId: sideId, access })
    const now = useSessionsStore.getState().byId[sideId]
    if (now?.side?.of !== before.of || pageIsKept(sideId)) return false
    if (now.side.access !== access) upsert({ ...now, side: { ...now.side, access } })
    return true
  } catch (error) {
    tellSideError(error)
    return false
  } finally {
    updatingAccess.delete(sideId)
  }
}

/** Makes the side chat a session of its own, which the main area opens. */
export async function keepSide(sessionId: string, sideId: string): Promise<void> {
  if (pageIsKept(sessionId) || pageIsKept(sideId)) return
  const side = useSessionsStore.getState().byId[sideId]?.side
  if (side?.of !== sessionId || updatingAccess.has(sideId)) return
  if (!asksHere(sideWindowOf(sessionId).setup)) return
  // Older hosts switch to the main conversation's permissions as part of keeping.
  // The access menu shows the current mode and lets the user explicitly choose it.
  if (side.access === 'read') {
    toast(i18n.t('session:side.keepReadOnly'), undefined, { tone: 'warning' })
    return
  }
  try {
    const kept = await host('sessions.sideKeep', { sessionId: sideId })
    nextOpenSeq(sessionId)
    setSideWindow(sessionId, { open: false, shown: null, openingFresh: false })
    useSidesStore.setState({ active: null })
    useSessionsStore.getState().upsert(kept)
    openSession(kept.id, kept.projectPath)
  } catch (error) {
    tellSideError(error)
  }
}

/** Opens a session given the conversation as text, for an agent that cannot answer beside it. */
export async function openApart(sessionId: string): Promise<void> {
  if (pageIsKept(sessionId) || sideWindowOf(sessionId).setup?.way !== 'separate') return
  const parent = useThreadsStore.getState().replicas[sessionId]?.state?.session.sideChat
  const passage = !parent || sideDraft(sessionId).quote ? heldPassages.get(sessionId) : undefined
  const apart = await host('sessions.sideApart', { sessionId })
  useSessionsStore.getState().upsert(apart)
  if (passage) quoteInto(apart.id, { ...passage, sessionId })
  heldPassages.delete(sessionId)
  nextOpenSeq(sessionId)
  setSideWindow(sessionId, { open: false, openingFresh: false })
  openSession(apart.id, apart.projectPath)
}

// Back to the main conversation.

const side = (sideId: string, rest: Pick<SideQuote, 'what' | 'other'>): SideQuote => ({
  sessionId: sideId,
  name: sideName(useSessionsStore.getState().byId[sideId]),
  ...rest,
})

/**
 * Puts a part of a side chat into the main conversation's composer as a chip, never sent by
 * itself, and closes the window, which would cover it.
 */
export function bringBack(sideId: string, text: string, what: 'passage' | 'answer'): void {
  putIntoMain(sideId, { text, side: side(sideId, { what }) })
}

function putIntoMain(sideId: string, quote: DraftQuoteInput): void {
  const mainId = useSessionsStore.getState().byId[sideId]?.parentId
  if (!mainId) return
  hideSide(mainId)
  quoteInto(mainId, quote)
}

/** What was said in a side chat, each question marked as one. */
function wholeOf(state: ThreadState): string {
  const parts = state.order.flatMap((id) => {
    const entry = state.byId[id]
    if (entry?.kind === 'user') {
      const text = userText(entry.content).trim()
      return text ? [`${i18n.t('session:side.asked')} ${text}`] : []
    }
    const text = entry?.kind === 'agent' ? splitLeadingThinking(entry.markdown).body.trim() : ''
    return text ? [text] : []
  })
  return parts.join('\n\n').slice(0, WHOLE_CHARS)
}

/** Has a side chat summed up, and puts that into the main conversation's composer. */
export async function sumUpSide(sessionId: string, sideId: string): Promise<void> {
  if (sideWindowOf(sessionId).digesting !== null) return
  setSideWindow(sessionId, { digesting: sideId })
  try {
    const { text } = await host('sessions.sideDigest', {
      sessionId: sideId,
      ...(i18n.language ? { language: i18n.language } : {}),
    })
    const state = useThreadsStore.getState().replicas[sideId]?.state
    const whole = state ? wholeOf(state) : ''
    putIntoMain(sideId, {
      text,
      side: side(sideId, { what: 'summary', ...(whole ? { other: whole } : {}) }),
    })
  } catch (error) {
    tellSideError(error)
  } finally {
    setSideWindow(sessionId, { digesting: null })
  }
}
