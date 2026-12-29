// Antigravity (`agy`) internal server-restart notice matching, clean-resume suppression, and
// re-attach state tracking shared by ACP v1 and ACP v2 connections.
//
// When `agy` restarts its internal server mid-session or on reopen, statically configured MCP
// servers reconnect on their own, while dynamically injected MCP servers (such as Kettu's `kettu`
// MCP) can be dropped. Observing an unexpected server-restart update marks the root session for a
// clean re-attach (`session/resume` or `session/load` with fresh `mcpServers`) before the next
// turn so dynamically injected MCP servers are reliably remounted.

import type { SessionUpdate as V1SessionUpdate } from '@agentclientprotocol/sdk/unstable'
import {
  ContentBlock as V2ContentBlock,
  SessionUpdate as V2SessionUpdate,
} from '@agentclientprotocol/sdk/experimental/v2/unstable'
import { isFullAccessMode } from '@shared/agents'
import { isConfigValue, parseAgyInlineWarning, type ConfigOption } from '@shared/thread'
import { AgentRequestError, type SessionOptions } from '../connection'
import { raceAbort } from '../race-abort'
import { mergePreservedConfig, needsRestore, restoreOrder, SESSION_FLAG_META } from './agy-access'
import { agyModelOptionOf } from './agy-model'
import { runAgyResumeOrMutedLoad } from './agy-session-load-fallback'

const AGY_MODE_RESTORE_TIMEOUT_MS = 3_000
const AGY_SERVER_RESTART_NOTICE =
  /All your subagents and background tasks have been stopped due to server restart\./i

/** Matches Antigravity's server-restart notice emitted when a fresh process resumes a session. */
export function isAgyServerRestartNotice(text: string): boolean {
  return AGY_SERVER_RESTART_NOTICE.test(text)
}

/** Whether an ACP v1 session update carries Antigravity's internal server-restart notice. */
export function matchesAgyServerRestartUpdate(update: V1SessionUpdate): boolean {
  switch (update.sessionUpdate) {
    case 'notice':
      return (
        isAgyServerRestartNotice(update.title) ||
        (typeof update.description === 'string' && isAgyServerRestartNotice(update.description))
      )
    case 'session_message': {
      const text = (update.content ?? [])
        .map((block) => (block.type === 'text' ? block.text : ''))
        .join('')
      return isAgyServerRestartNotice(text)
    }
    case 'session_message_chunk':
      return update.content.type === 'text' && isAgyServerRestartNotice(update.content.text)
    case 'user_message_chunk':
      return update.content.type === 'text' && isAgyServerRestartNotice(update.content.text)
    case 'agent_message_chunk': {
      if (update.content.type !== 'text') return false
      const inlineWarning = parseAgyInlineWarning(update.content.text)
      return inlineWarning !== null && isAgyServerRestartNotice(inlineWarning)
    }
    default:
      return false
  }
}

/** Whether an ACP v2 session update carries Antigravity's internal server-restart notice. */
export function matchesAgyV2ServerRestartUpdate(update: V2SessionUpdate): boolean {
  if (V2SessionUpdate.isNotice(update)) {
    return (
      isAgyServerRestartNotice(update.title) ||
      (typeof update.description === 'string' && isAgyServerRestartNotice(update.description))
    )
  }
  if (V2SessionUpdate.isSessionMessage(update) || V2SessionUpdate.isUserMessage(update)) {
    const text = (update.content ?? [])
      .map((block) => (V2ContentBlock.isText(block) ? block.text : ''))
      .join('')
    return isAgyServerRestartNotice(text)
  }
  if (V2SessionUpdate.isSessionMessageChunk(update) || V2SessionUpdate.isUserMessageChunk(update)) {
    return V2ContentBlock.isText(update.content) && isAgyServerRestartNotice(update.content.text)
  }
  if (V2SessionUpdate.isAgentMessageChunk(update)) {
    if (!V2ContentBlock.isText(update.content)) return false
    const inlineWarning = parseAgyInlineWarning(update.content.text)
    return inlineWarning !== null && isAgyServerRestartNotice(inlineWarning)
  }
  if (V2SessionUpdate.isAgentMessage(update)) {
    return (update.content ?? []).some((block) => {
      if (!V2ContentBlock.isText(block)) return false
      const inlineWarning = parseAgyInlineWarning(block.text)
      return inlineWarning !== null && isAgyServerRestartNotice(inlineWarning)
    })
  }
  return false
}

export interface OpenedAgySession {
  readonly cwd: string
  readonly options: SessionOptions
}

/**
 * Tracks Antigravity clean-resume notice suppression and unexpected-restart MCP re-attach flags
 * per session across ACP v1 and ACP v2 connections.
 */
export class AgyRestartState {
  private readonly cleanResumes = new Set<string>()
  private readonly suppressedMessages = new Map<string, Set<string>>()
  private readonly pendingReattach = new Set<string>()
  private readonly opened = new Map<string, OpenedAgySession>()

  rememberOpened(sessionId: string, cwd: string, options: SessionOptions): void {
    this.opened.set(sessionId, { cwd, options })
  }

  openedOf(sessionId: string): OpenedAgySession | undefined {
    return this.opened.get(sessionId)
  }

  armCleanResume(sessionId: string): void {
    this.cleanResumes.add(sessionId)
    this.suppressedMessages.delete(sessionId)
  }

  clearCleanResume(sessionId: string): void {
    this.cleanResumes.delete(sessionId)
    this.suppressedMessages.delete(sessionId)
  }

  markNeedsReattach(sessionId: string): void {
    this.pendingReattach.add(sessionId)
  }

  needsReattach(sessionId: string): boolean {
    return this.pendingReattach.has(sessionId)
  }

  clearReattach(sessionId: string): void {
    this.pendingReattach.delete(sessionId)
  }

  forget(sessionId: string): void {
    this.clearCleanResume(sessionId)
    this.pendingReattach.delete(sessionId)
    this.opened.delete(sessionId)
  }

  clear(): void {
    this.cleanResumes.clear()
    this.suppressedMessages.clear()
    this.pendingReattach.clear()
    this.opened.clear()
  }

  private rememberSuppressedMessage(sessionId: string, messageId: string): void {
    let ids = this.suppressedMessages.get(sessionId)
    if (!ids) {
      ids = new Set()
      this.suppressedMessages.set(sessionId, ids)
    }
    ids.add(messageId)
  }

  /**
   * Suppresses Antigravity's spurious server-restart notice only during Kettu's own clean-resume
   * window (idle-release resume, mode restart, or forced restart re-attach).
   */
  shouldSuppressV1(sessionId: string, update: V1SessionUpdate): boolean {
    if (!this.cleanResumes.has(sessionId)) return false
    switch (update.sessionUpdate) {
      case 'notice':
      case 'user_message_chunk':
      case 'agent_message_chunk':
        return matchesAgyServerRestartUpdate(update)
      case 'session_message': {
        if (!matchesAgyServerRestartUpdate(update)) return false
        this.rememberSuppressedMessage(sessionId, update.messageId)
        return true
      }
      case 'session_message_chunk': {
        if (this.suppressedMessages.get(sessionId)?.has(update.messageId)) return true
        if (matchesAgyServerRestartUpdate(update)) {
          this.rememberSuppressedMessage(sessionId, update.messageId)
          return true
        }
        return false
      }
      default:
        return false
    }
  }

  /** ACP v2 counterpart of `shouldSuppressV1`. */
  shouldSuppressV2(sessionId: string, update: V2SessionUpdate): boolean {
    if (!this.cleanResumes.has(sessionId)) return false
    if (V2SessionUpdate.isSessionMessage(update)) {
      if (!matchesAgyV2ServerRestartUpdate(update)) return false
      this.rememberSuppressedMessage(sessionId, update.messageId)
      return true
    }
    if (V2SessionUpdate.isSessionMessageChunk(update)) {
      if (this.suppressedMessages.get(sessionId)?.has(update.messageId)) return true
      if (matchesAgyV2ServerRestartUpdate(update)) {
        this.rememberSuppressedMessage(sessionId, update.messageId)
        return true
      }
      return false
    }
    return matchesAgyV2ServerRestartUpdate(update)
  }
}

/** Re-applies previously selected config options that an Antigravity re-attach reset or omitted. */
export async function restoreAgyReattachConfig(params: {
  sessionId: string
  previous: readonly ConfigOption[]
  initial: ConfigOption[]
  applyOption: (optionId: string, value: string | boolean) => Promise<ConfigOption[]>
  log: (level: 'warn', message: string) => void
}): Promise<ConfigOption[]> {
  let config = params.initial
  for (const option of restoreOrder(params.previous)) {
    if (!needsRestore(config, option)) continue
    try {
      const updated = await params.applyOption(option.id, option.value)
      config = mergePreservedConfig(config, updated)
    } catch (error) {
      params.log(
        'warn',
        `agy session ${params.sessionId} kept ${option.id} after restart re-attach: ${(error as Error).message}`,
      )
    }
  }
  return config
}

/** Permission modes are distinct from arbitrary options with a full-access value. */
export function agyRestartMode(config: readonly ConfigOption[]): ConfigOption | undefined {
  return config.find((o) => o.category === 'mode' && o.type === 'select')
}

/**
 * Executes an ACP v2 Antigravity clean session re-attach (`session/resume`, falling back to muted
 * `session/resume` with `replayFrom: { type: 'start' }` when requested) with fresh `mcpServers`
 * after an unexpected internal server restart.
 */
export async function runAgyV2RestartReattach<Response>(params: {
  sessionId: string
  restart: AgyRestartState
  muted: Set<string>
  canResume: boolean
  isClosed: () => boolean
  isUnregistered: () => boolean
  signal: AbortSignal
  previousConfig: readonly ConfigOption[]
  buildBaseMeta: (opened: OpenedAgySession) => Promise<Record<string, unknown>>
  wantsFullAccess: (opened: OpenedAgySession) => boolean
  latestMode: () => ConfigOption | undefined
  modeChanged: () => boolean
  requestResume: (
    opened: OpenedAgySession,
    replay: boolean,
    meta: () => Record<string, unknown> | undefined,
  ) => Promise<Response>
  setReplaying: (replaying: boolean) => void
  onReplayFinally: () => void
  closeOrphan: () => void
  applyOption: (
    optionId: string,
    value: string | boolean,
    signal: AbortSignal,
  ) => Promise<ConfigOption[]>
  ensureModel: (config: ConfigOption[], preferredModel: unknown) => Promise<ConfigOption[]>
  applyReattached: (
    opened: OpenedAgySession,
    response: Response,
    restoreConfig: (initial: ConfigOption[]) => Promise<ConfigOption[]>,
  ) => Promise<void>
  log: (level: 'warn', message: string) => void
}): Promise<void> {
  const { sessionId, restart, signal } = params
  if (!restart.needsReattach(sessionId) || params.isClosed() || signal.aborted) return
  const opened = restart.openedOf(sessionId)
  if (!opened || !params.canResume) {
    restart.clearReattach(sessionId)
    return
  }
  params.log(
    'warn',
    `agy session ${sessionId}: server restarted; re-attaching session before next turn to remount MCP servers`,
  )
  const baseMeta = await params.buildBaseMeta(opened)
  signal.throwIfAborted()
  const wantsFull = () => {
    const mode = params.latestMode()
    return (
      !!mode &&
      isConfigValue(mode, mode.value) &&
      !params.isClosed() &&
      !signal.aborted &&
      !params.isUnregistered() &&
      !opened.options.hidden &&
      params.wantsFullAccess(opened)
    )
  }
  const send = async (replay: boolean): Promise<Response> => {
    let flagged = false
    const req = (tryFull: boolean) =>
      params.requestResume(opened, replay, () => {
        signal.throwIfAborted()
        flagged = tryFull && wantsFull()
        if (flagged) return { ...baseMeta, [SESSION_FLAG_META]: true }
        return Object.keys(baseMeta).length > 0 ? baseMeta : undefined
      })
    if (replay) params.setReplaying(true)
    try {
      return await req(true).catch((error: unknown) => {
        signal.throwIfAborted()
        if (!flagged) throw error
        return req(false)
      })
    } finally {
      if (replay) params.setReplaying(false)
    }
  }
  restart.armCleanResume(sessionId)
  let response: Response
  try {
    response = await runAgyResumeOrMutedLoad({
      sessionId,
      muted: params.muted,
      resume: () => send(false),
      load: () => send(true),
      onFallback: () =>
        params.log(
          'warn',
          `agy session ${sessionId}: session/resume requested session/load fallback during re-attach`,
        ),
      onLoadFinally: params.onReplayFinally,
    })
  } catch (error) {
    if (!signal.aborted) restart.clearCleanResume(sessionId)
    throw error
  }
  signal.throwIfAborted()
  if (params.isUnregistered() || params.isClosed()) {
    restart.clearCleanResume(sessionId)
    params.closeOrphan()
    throw new AgentRequestError('closed', 'The session was closed')
  }
  const restoreConfig = async (initial: ConfigOption[]): Promise<ConfigOption[]> => {
    // A missing mode is not a fresh offer. Do not let the generic restore path revive it.
    const previous = params.previousConfig.filter((o) => o.category !== 'mode')
    const restored = await restoreAgyReattachConfig({
      sessionId,
      previous,
      initial,
      applyOption: (id, value) => params.applyOption(id, value, signal),
      log: params.log,
    })
    signal.throwIfAborted()
    const ensured = await params.ensureModel(
      restored,
      agyModelOptionOf(params.previousConfig)?.value,
    )
    const config = mergePreservedConfig(previous, ensured)
    const offered = agyRestartMode(config)
    const selected = agyRestartMode(params.previousConfig)
    if (
      offered &&
      !offered.locked &&
      !offered.pending &&
      selected?.id === offered.id &&
      typeof selected.value === 'string' &&
      isFullAccessMode(selected.value) &&
      isConfigValue(offered, selected.value) &&
      offered.value !== selected.value &&
      !params.modeChanged() &&
      params.latestMode()?.value === selected.value &&
      wantsFull()
    ) {
      // An unconfirmed upgrade must not block the turn or replace the resumed mode.
      const controller = new AbortController()
      const write = AbortSignal.any([signal, controller.signal])
      const timer = setTimeout(() => controller.abort(), AGY_MODE_RESTORE_TIMEOUT_MS)
      timer.unref?.()
      try {
        const request = params.applyOption(offered.id, selected.value, write)
        const updated = await raceAbort(request, write)
        const confirmed = agyRestartMode(updated)
        if (
          confirmed?.id === offered.id &&
          confirmed.value === selected.value &&
          isConfigValue(confirmed, selected.value) &&
          !params.modeChanged() &&
          params.latestMode()?.value === selected.value &&
          wantsFull()
        ) {
          return mergePreservedConfig(config, updated)
        }
      } catch {
        params.log('warn', `agy session ${sessionId} kept its resumed permission mode`)
      } finally {
        clearTimeout(timer)
      }
    }
    const latest = params.latestMode()
    if (latest && params.modeChanged()) {
      // An explicit downgrade can finish before a stale resume omitting the mode.
      if (!isFullAccessMode(latest.value)) {
        return mergePreservedConfig(
          config.filter((o) => o.category !== 'mode'),
          [latest],
        )
      }
      if (offered?.id === latest.id && isConfigValue(offered, latest.value) && wantsFull()) {
        return mergePreservedConfig(config, [{ ...offered, value: latest.value }])
      }
    }
    if (
      offered &&
      isFullAccessMode(offered.value) &&
      (!isConfigValue(offered, offered.value) || !wantsFull())
    ) {
      // A stale resume response must not grant a mode the user did not select.
      return config.filter((option) => option !== offered)
    }
    if (offered && latest?.id === offered.id && latest.pending) {
      return mergePreservedConfig(config, [{ ...offered, pending: latest.pending }])
    }
    return config
  }
  await params.applyReattached(opened, response, restoreConfig)
  // A cancelled prompt must leave re-attachment to its successor, even if its reply arrives last.
  signal.throwIfAborted()
  restart.clearReattach(sessionId)
}
