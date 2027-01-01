// State for the fullscreen preview floating chat overlay: panel display mode, resizable height,
// per-session draft text, and attached code/diff selection context chips.

import { createContext, use } from 'react'
import { create } from 'zustand'
import { panelSession, type SidePane } from './view'

export type PreviewChatMode = 'collapsed' | 'expanded' | 'hidden'

export type PreviewChatDiffSide = 'additions' | 'deletions' | 'mixed'

export interface PreviewChatContext {
  id: string
  /** Relative display path (e.g. `src/relay/reconnect.ts`). */
  path: string
  /** Short file name shown on the compact chip (e.g. `reconnect.ts`). */
  name: string
  /** Whether this context came from a file view or a Git diff view. */
  kind: 'file' | 'diff'
  /** 1-based inclusive line range, or null for rendered prose without line numbers. */
  lines: [number, number] | null
  /** Diff side when selected from a Git diff. */
  diffSide?: PreviewChatDiffSide
  /** Optional hunk header (e.g. `@@ -38,6 +38,11 @@`) for diff context. */
  hunkHeader?: string | null
  /** Selected code or diff excerpt; empty when referencing a whole file. */
  text: string
  /** True when the passage came from rendered Markdown prose. */
  prose?: boolean
}

export type PreviewChatContextInput = Omit<PreviewChatContext, 'id'>

export const MAX_PREVIEW_CHAT_CONTEXTS = 12
export const DEFAULT_PREVIEW_CHAT_HEIGHT = 360
export const MIN_PREVIEW_CHAT_HEIGHT = 240
export const MAX_PREVIEW_CHAT_HEIGHT = 640

export interface PreviewFloatingChatHost {
  active: boolean
  panel: string | null
  sessionId: string | null
}

const INACTIVE_HOST: PreviewFloatingChatHost = {
  active: false,
  panel: null,
  sessionId: null,
}

/** Provided by SidePanelArea so nested file and diff previews know when floating chat is active. */
export const PreviewFloatingChatContext = createContext<PreviewFloatingChatHost>(INACTIVE_HOST)

/** Reads whether the enclosing preview pane currently hosts the fullscreen floating chat. */
export function usePreviewFloatingChat(): PreviewFloatingChatHost {
  return use(PreviewFloatingChatContext)
}

/** Whether a side panel pane supports the fullscreen preview floating chat overlay. */
export function isPreviewChatPane(pane: SidePane | undefined): boolean {
  return pane === 'files' || pane === 'file'
}

/** Returns the session id when fullscreen preview floating chat should mount, else null. */
export function resolvePreviewChatSession(
  panel: string | null,
  pane: SidePane | undefined,
  maximized: boolean,
): string | null {
  if (!maximized || !panel || !isPreviewChatPane(pane)) return null
  return panelSession(panel)
}

export interface PreviewChatSendError {
  key: string
  message: string
}

export interface DiffAskSentReceipt {
  key: string
  seq: number
}

interface PreviewChatState {
  modeByPanel: Record<string, PreviewChatMode>
  lastVisibleModeByPanel: Record<string, 'collapsed' | 'expanded'>
  heightByPanel: Record<string, number>
  draftBySession: Record<string, string>
  draftRevisionBySession: Record<string, number>
  errorBySession: Record<string, PreviewChatSendError>
  diffAskDraftByKey: Record<string, string>
  diffAskRevisionByKey: Record<string, number>
  diffAskErrorByKey: Record<string, PreviewChatSendError>
  diffAskSubmittedByKey: Record<string, string>
  diffAskSentByKey: Record<string, DiffAskSentReceipt>
  contextsBySession: Record<string, PreviewChatContext[]>
  focusTickBySession: Record<string, number>
}

export const usePreviewChatStore = create<PreviewChatState>(() => ({
  modeByPanel: {},
  lastVisibleModeByPanel: {},
  heightByPanel: {},
  draftBySession: {},
  draftRevisionBySession: {},
  errorBySession: {},
  diffAskDraftByKey: {},
  diffAskRevisionByKey: {},
  diffAskErrorByKey: {},
  diffAskSubmittedByKey: {},
  diffAskSentByKey: {},
  contextsBySession: {},
  focusTickBySession: {},
}))

let nextContextId = 1
// A receipt can outlive both the editor and its draft, even when the user retypes the same text.
let nextDraftRevision = 1
let nextDiffAskSentSeq = 1

function edited(revisions: Record<string, number>, key: string): Record<string, number> {
  return { ...revisions, [key]: nextDraftRevision++ }
}

function withoutKey<T>(record: Record<string, T>, key: string): Record<string, T> {
  if (!(key in record)) return record
  const next = { ...record }
  delete next[key]
  return next
}

function sameContext(a: PreviewChatContext, b: PreviewChatContextInput): boolean {
  return (
    a.path === b.path &&
    a.kind === b.kind &&
    a.diffSide === b.diffSide &&
    a.hunkHeader === b.hunkHeader &&
    a.text === b.text &&
    a.prose === b.prose &&
    a.lines?.[0] === b.lines?.[0] &&
    a.lines?.[1] === b.lines?.[1]
  )
}

export function setPreviewChatMode(panel: string, mode: PreviewChatMode): void {
  usePreviewChatStore.setState((s) => ({
    modeByPanel: { ...s.modeByPanel, [panel]: mode },
    lastVisibleModeByPanel:
      mode === 'hidden' ? s.lastVisibleModeByPanel : { ...s.lastVisibleModeByPanel, [panel]: mode },
  }))
}

export function togglePreviewChatHidden(panel: string): PreviewChatMode {
  const state = usePreviewChatStore.getState()
  const current = state.modeByPanel[panel] ?? 'collapsed'
  const next: PreviewChatMode =
    current === 'hidden' ? (state.lastVisibleModeByPanel[panel] ?? 'collapsed') : 'hidden'
  setPreviewChatMode(panel, next)
  return next
}

export function setPreviewChatHeight(panel: string, height: number): void {
  const clamped = Math.round(
    Math.max(MIN_PREVIEW_CHAT_HEIGHT, Math.min(MAX_PREVIEW_CHAT_HEIGHT, height)),
  )
  usePreviewChatStore.setState((s) => ({
    heightByPanel: { ...s.heightByPanel, [panel]: clamped },
  }))
}

export function setPreviewChatDraft(sessionId: string, draft: string): void {
  usePreviewChatStore.setState((s) => ({
    draftBySession: { ...s.draftBySession, [sessionId]: draft },
    draftRevisionBySession: edited(s.draftRevisionBySession, sessionId),
    errorBySession: withoutKey(s.errorBySession, sessionId),
  }))
}

export function setPreviewChatError(sessionId: string, error: PreviewChatSendError | null): void {
  usePreviewChatStore.setState((s) => ({
    errorBySession:
      error === null
        ? withoutKey(s.errorBySession, sessionId)
        : { ...s.errorBySession, [sessionId]: error },
  }))
}

export function setDiffAskDraft(key: string, draft: string): void {
  usePreviewChatStore.setState((s) => ({
    diffAskDraftByKey: { ...s.diffAskDraftByKey, [key]: draft },
    diffAskRevisionByKey: edited(s.diffAskRevisionByKey, key),
    diffAskErrorByKey: withoutKey(s.diffAskErrorByKey, key),
    diffAskSubmittedByKey: withoutKey(s.diffAskSubmittedByKey, key),
  }))
}

export function setDiffAskError(key: string, error: PreviewChatSendError | null): void {
  usePreviewChatStore.setState((s) => ({
    diffAskErrorByKey:
      error === null
        ? withoutKey(s.diffAskErrorByKey, key)
        : { ...s.diffAskErrorByKey, [key]: error },
  }))
}

export function setDiffAskSubmitted(key: string, requestKey: string | null): void {
  usePreviewChatStore.setState((s) => ({
    diffAskSubmittedByKey:
      requestKey === null
        ? withoutKey(s.diffAskSubmittedByKey, key)
        : { ...s.diffAskSubmittedByKey, [key]: requestKey },
  }))
}

export function markDiffAskSent(key: string, requestKey: string): void {
  usePreviewChatStore.setState((s) => ({
    diffAskSentByKey: {
      ...s.diffAskSentByKey,
      [key]: { key: requestKey, seq: nextDiffAskSentSeq++ },
    },
  }))
}

export function focusPreviewChat(sessionId: string): void {
  usePreviewChatStore.setState((s) => ({
    focusTickBySession: {
      ...s.focusTickBySession,
      [sessionId]: (s.focusTickBySession[sessionId] ?? 0) + 1,
    },
  }))
}

/**
 * Appends a selected code or diff excerpt as a context chip in the floating chat. Deduplicates
 * identical selections, optionally expands or reveals the floating chat, and focuses its input.
 */
export function addPreviewChatContext(
  sessionId: string,
  input: PreviewChatContextInput,
  options?: {
    panel?: string | null
    expand?: boolean
    focus?: boolean
  },
): { added: boolean; limitReached: boolean } {
  const state = usePreviewChatStore.getState()
  const existing = state.contextsBySession[sessionId] ?? []
  const duplicate = existing.some((item) => sameContext(item, input))
  let nextContexts = existing
  let added = false
  let limitReached = false

  if (!duplicate) {
    if (existing.length >= MAX_PREVIEW_CHAT_CONTEXTS) {
      limitReached = true
    } else {
      const created: PreviewChatContext = {
        ...input,
        id: `pctx-${nextContextId++}`,
      }
      nextContexts = [...existing, created]
      added = true
    }
  }

  const panel = options?.panel ?? null
  const nextModeByPanel = { ...state.modeByPanel }
  const nextVisibleByPanel = { ...state.lastVisibleModeByPanel }
  if (panel) {
    const currentMode = state.modeByPanel[panel] ?? 'collapsed'
    if (options?.expand) {
      nextModeByPanel[panel] = 'expanded'
      nextVisibleByPanel[panel] = 'expanded'
    } else if (currentMode === 'hidden') {
      nextModeByPanel[panel] = 'collapsed'
      nextVisibleByPanel[panel] = 'collapsed'
    }
  }

  const shouldFocus = options?.focus !== false
  usePreviewChatStore.setState({
    contextsBySession: added
      ? { ...state.contextsBySession, [sessionId]: nextContexts }
      : state.contextsBySession,
    draftRevisionBySession: added
      ? edited(state.draftRevisionBySession, sessionId)
      : state.draftRevisionBySession,
    errorBySession: added ? withoutKey(state.errorBySession, sessionId) : state.errorBySession,
    modeByPanel: panel ? nextModeByPanel : state.modeByPanel,
    lastVisibleModeByPanel: panel ? nextVisibleByPanel : state.lastVisibleModeByPanel,
    focusTickBySession: shouldFocus
      ? {
          ...state.focusTickBySession,
          [sessionId]: (state.focusTickBySession[sessionId] ?? 0) + 1,
        }
      : state.focusTickBySession,
  })

  return { added, limitReached }
}

export function removePreviewChatContext(sessionId: string, id: string): void {
  usePreviewChatStore.setState((s) => {
    const existing = s.contextsBySession[sessionId]
    if (!existing) return s
    const filtered = existing.filter((item) => item.id !== id)
    if (filtered.length === existing.length) return s
    return {
      contextsBySession: { ...s.contextsBySession, [sessionId]: filtered },
      draftRevisionBySession: edited(s.draftRevisionBySession, sessionId),
      errorBySession: withoutKey(s.errorBySession, sessionId),
    }
  })
}

export function clearPreviewChatContexts(sessionId: string): void {
  usePreviewChatStore.setState((s) => {
    if (!s.contextsBySession[sessionId]?.length) return s
    return {
      contextsBySession: { ...s.contextsBySession, [sessionId]: [] },
      draftRevisionBySession: edited(s.draftRevisionBySession, sessionId),
      errorBySession: withoutKey(s.errorBySession, sessionId),
    }
  })
}

/** Drops what was being said to a session from its previews; for one that is gone for good. */
export function forgetPreviewChatSession(sessionId: string): void {
  // A question about a diff is kept under its session and its file.
  const asks = <T>(record: Record<string, T>): Record<string, T> => {
    const kept = Object.entries(record).filter(([key]) => !key.startsWith(`${sessionId}\0`))
    return kept.length === Object.keys(record).length ? record : Object.fromEntries(kept)
  }
  usePreviewChatStore.setState((s) => ({
    modeByPanel: withoutKey(s.modeByPanel, sessionId),
    lastVisibleModeByPanel: withoutKey(s.lastVisibleModeByPanel, sessionId),
    heightByPanel: withoutKey(s.heightByPanel, sessionId),
    draftBySession: withoutKey(s.draftBySession, sessionId),
    draftRevisionBySession: withoutKey(s.draftRevisionBySession, sessionId),
    errorBySession: withoutKey(s.errorBySession, sessionId),
    diffAskDraftByKey: asks(s.diffAskDraftByKey),
    diffAskRevisionByKey: asks(s.diffAskRevisionByKey),
    diffAskErrorByKey: asks(s.diffAskErrorByKey),
    diffAskSubmittedByKey: asks(s.diffAskSubmittedByKey),
    diffAskSentByKey: asks(s.diffAskSentByKey),
    contextsBySession: withoutKey(s.contextsBySession, sessionId),
    focusTickBySession: withoutKey(s.focusTickBySession, sessionId),
  }))
}

export function resetPreviewChatStore(): void {
  nextContextId = 1
  nextDiffAskSentSeq = 1
  usePreviewChatStore.setState({
    modeByPanel: {},
    lastVisibleModeByPanel: {},
    heightByPanel: {},
    draftBySession: {},
    draftRevisionBySession: {},
    errorBySession: {},
    diffAskDraftByKey: {},
    diffAskRevisionByKey: {},
    diffAskErrorByKey: {},
    diffAskSubmittedByKey: {},
    diffAskSentByKey: {},
    contextsBySession: {},
    focusTickBySession: {},
  })
}
