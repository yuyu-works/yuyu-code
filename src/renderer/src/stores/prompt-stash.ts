// Session-scoped Prompt Stash state and local persistence:
// Preserves full draft snapshots (text with `@` mentions, plugin mentions, ready attachments,
// inline quote chips, inline project session mentions, attached artifacts, browser element
// annotations, and session-scoped delegate targets) under the backward-compatible
// `kettu.prompt-stash.v1` key. Entries are isolated per composer `scopeKey` while remaining
// compatible with legacy unscoped (`scopeKey: null`) items. Never auto-sends.

import { create } from 'zustand'
import type { BotView } from '@shared/bots'
import {
  applyRestoreRemovedStashedPrompts,
  applySwapStashedPrompt,
  botEmptyPromptStashScopeKey,
  filterStashedPromptsForScope,
  formatStashedPromptFullText,
  formatStashedPromptPreview,
  hasStashableContent,
  isDraftComment,
  isDraftFileComment,
  matchesPromptStashScope,
  MAX_STASH_BYTES,
  MAX_STASHED_PROMPTS,
  migratePromptStashScope as applyMigratePromptStashScope,
  normalizePromptStashScopeKey,
  normalizeStashedPromptInput,
  parseStashedPrompts,
  partitionAttachmentsForHost,
  partitionClearStashedPromptsForScope,
  partitionRemoveStashedPromptsByScope,
  partitionRemoveStashedPromptsForBot,
  PROMPT_STASH_SHORTCUT,
  PROMPT_STASH_STORAGE_KEY,
  resolveBotChatSessionId,
  resolveRestoredComments,
  resolveRestoredDelegateTarget,
  serializeStashedPrompts,
  type DraftComment,
  type DraftFileComment,
  type StashedPrompt,
  type StashedPromptInput,
} from '@shared/prompt-stash'
import { randomId } from '@shared/random-id'
import { ensureSessionStorageMigrated } from '@renderer/lib/session-storage-migration'
import { BOT_DRAFT_PREFIX, isNewSessionDraft } from '@shared/sidebar-drafts'
import { readJson, removeKey, writeRaw } from '@renderer/lib/storage'
import { useAccountStore } from './account'

export {
  botEmptyPromptStashScopeKey,
  filterStashedPromptsForScope,
  formatStashedPromptFullText,
  formatStashedPromptPreview,
  hasStashableContent,
  isDraftComment,
  isDraftFileComment,
  matchesPromptStashScope,
  MAX_STASH_BYTES,
  MAX_STASHED_PROMPTS,
  parseStashedPrompts,
  partitionAttachmentsForHost,
  PROMPT_STASH_SHORTCUT,
  PROMPT_STASH_STORAGE_KEY,
  resolveBotChatSessionId,
  resolveRestoredComments,
  resolveRestoredDelegateTarget,
  serializeStashedPrompts,
  type DraftComment,
  type DraftFileComment,
  type StashedPrompt,
  type StashedPromptInput,
}

interface PersistedPromptStash {
  version: 1
  items: StashedPrompt[]
}

interface PromptStashStore {
  /** Entries visible to the current account, newest first. */
  items: readonly StashedPrompt[]
}

function nextStashId(used: ReadonlySet<string>): string {
  for (let attempt = 0; attempt < 8; attempt++) {
    const random = randomId().replace(/-/g, '').slice(0, 12)
    const id = `stash_${random}`
    if (!used.has(id)) return id
  }
  let index = 1
  while (used.has(`stash_${index}`)) index++
  return `stash_${index}`
}

function loadFromStorage(): StashedPrompt[] {
  ensureSessionStorageMigrated()
  return parseStashedPrompts(readJson<unknown>(PROMPT_STASH_STORAGE_KEY, null))
}

/** Reloads in-memory prompt stash after Phase 2 storage migration cleans obsolete bare scopes. */
export function reloadPromptStashFromStorage(): void {
  latestItems()
}

export function botStashAccountId({ status } = useAccountStore.getState()): string | null {
  return status?.state === 'signed-in' ? status.account.id : null
}

function botScope(scope: string | null | undefined): boolean | undefined {
  if (!scope) return false
  if (scope.startsWith(BOT_DRAFT_PREFIX) || scope.startsWith('new:bot:')) return true
  return isNewSessionDraft(scope) ? false : isBotSession(scope)
}

function visible(entry: StashedPrompt): boolean {
  // Old Bot stashes carry no proof of ownership. Neither the first sign-in nor a restore
  // identifies their author. Keep them on disk, apart from genuinely unscoped entries.
  if (entry.botAccountId === undefined) return botScope(entry.scopeKey) === false
  return entry.botAccountId === botStashAccountId()
}

let isBotSession: (id: string) => boolean | undefined = () => undefined

/** An unlisted session is unknown until the host supplies its summary. */
export function setBotStashSessionLookup(lookup: (id: string) => boolean | undefined): void {
  isBotSession = lookup
  refreshStashVisibility()
}

function botOwner(
  scope: string | null | undefined,
  previous?: StashedPrompt,
): Pick<StashedPrompt, 'botAccountId'> {
  if (previous?.botAccountId !== undefined) return { botAccountId: previous.botAccountId }
  if (botScope(scope) !== false) {
    return { botAccountId: botStashAccountId() }
  }
  return {}
}

function writeIntact(items: readonly StashedPrompt[], compact = false): boolean {
  if (items.length > MAX_STASHED_PROMPTS) return false
  const raw = JSON.stringify({ version: 1, items })
  if (raw.length * 2 <= MAX_STASH_BYTES && writeRaw(PROMPT_STASH_STORAGE_KEY, raw)) return true
  if (!compact) return false
  // A longer scope can exceed quota. The v1 reader already supplies empty lists and a null
  // delegate. Omit only those top-level defaults, never content or another saved entry.
  const smaller = items.map((item) =>
    Object.fromEntries(
      Object.entries(item).filter(
        ([key, value]) =>
          !(Array.isArray(value) && value.length === 0) &&
          !(key === 'delegateTarget' && value === null),
      ),
    ),
  )
  const retry = JSON.stringify({ version: 1, items: smaller })
  return retry.length * 2 <= MAX_STASH_BYTES && writeRaw(PROMPT_STASH_STORAGE_KEY, retry)
}

function persistItems(
  active: readonly StashedPrompt[],
  options?: { allowEviction?: boolean; compact?: boolean },
): {
  kept: StashedPrompt[]
  evicted: StashedPrompt[]
  persisted: boolean
} {
  // Other accounts share this storage key. Never trim their entries to make a write fit.
  const hidden = allItems.filter((item) => !visible(item))
  const items = hidden.length
    ? applyRestoreRemovedStashedPrompts(active, hidden, Infinity).kept
    : active
  if (items.length === 0) {
    return { kept: [], evicted: [], persisted: removeKey(PROMPT_STASH_STORAGE_KEY) }
  }
  if (options?.allowEviction === false || hidden.length > 0) {
    const persisted = writeIntact(items, options?.compact)
    return { kept: [...items], evicted: [], persisted }
  }
  const { raw, kept, evicted } = serializeStashedPrompts(items)
  if (raw.length * 2 <= MAX_STASH_BYTES && writeRaw(PROMPT_STASH_STORAGE_KEY, raw)) {
    return { kept, evicted, persisted: true }
  }
  // Retry trimming older items if localStorage quota is tight so the newest stash survives.
  const trimmed = [...kept]
  const extraEvicted: StashedPrompt[] = []
  while (trimmed.length > 1) {
    const oldest = trimmed.pop()
    if (oldest) extraEvicted.push(oldest)
    const retry = JSON.stringify({ version: 1, items: trimmed } satisfies PersistedPromptStash)
    if (retry.length * 2 <= MAX_STASH_BYTES && writeRaw(PROMPT_STASH_STORAGE_KEY, retry)) {
      return { kept: trimmed, evicted: [...evicted, ...extraEvicted], persisted: true }
    }
  }
  return { kept, evicted, persisted: false }
}

/** The entries localStorage held when this window last read or wrote it. */
let stored: readonly StashedPrompt[] = loadFromStorage()
let allItems = stored

export const usePromptStashStore = create<PromptStashStore>()(() => ({
  items: allItems.filter(visible),
}))

export interface StashUndo {
  scopeKey: string
  kind: 'removed' | 'cleared'
  order: number
  entries: readonly StashedPrompt[]
}

/** In memory only. Pending removals still own their attachments until their undo expires. */
export const useStashUndoStore = create<{
  byScope: Readonly<Record<string, readonly StashUndo[] | undefined>>
}>()(() => ({ byScope: {} }))

useAccountStore.subscribe((next, previous) => {
  if (botStashAccountId(next) !== botStashAccountId(previous)) {
    refreshStashVisibility()
  }
})

export function refreshStashVisibility(): void {
  const current = usePromptStashStore.getState().items
  const items = allItems.filter(visible)
  if (items.length !== current.length || items.some((item, i) => item !== current[i])) {
    usePromptStashStore.setState({ items })
  }
}

/**
 * Reads the stash again before a change, since another window may have written it without this one
 * hearing of it yet. Keeps this window's own changes that storage refused.
 */
function latestItems(): readonly StashedPrompt[] {
  const items = allItems
  const next = loadFromStorage()
  let merged = next
  if (items !== stored) {
    const mine = new Map(items.map((item) => [item.id, item]))
    const known = new Map(stored.map((item) => [item.id, item]))
    const kept = next.flatMap((item) => {
      const base = known.get(item.id)
      if (!base) return [item]
      const own = mine.get(item.id)
      if (!own) return []
      return [own === base ? item : own]
    })
    const unsaved = items.filter((item) => !known.has(item.id))
    merged = applyRestoreRemovedStashedPrompts(kept, unsaved, Infinity).kept
  }
  stored = next
  commitItems(merged, false)
  return usePromptStashStore.getState().items
}

/** Shows `items` after a write; `persisted` tells whether localStorage holds them too. */
function commitItems(items: readonly StashedPrompt[], persisted: boolean): void {
  if (persisted) stored = items
  allItems = items
  usePromptStashStore.setState({ items: items.filter(visible) })
}

export function stashedPrompts(): readonly StashedPrompt[] {
  return usePromptStashStore.getState().items
}

/** Cleanup must leave attachments referenced by hidden or recoverable stashes alone. */
export function retainStashedAttachmentIds(ids: Set<string>): void {
  const retain = (entries: readonly StashedPrompt[]) => {
    for (const entry of entries) {
      for (const item of entry.attachments) ids.add(item.attachment.id)
    }
  }
  retain(allItems)
  for (const pending of Object.values(useStashUndoStore.getState().byScope)) {
    for (const undo of pending ?? []) retain(undo.entries)
  }
}

/** Reads stashed entries visible to `scopeKey` (own scope + legacy unscoped `scopeKey: null` items). */
export function stashedPromptsForScope(scopeKey: string | null | undefined): StashedPrompt[] {
  return filterStashedPromptsForScope(usePromptStashStore.getState().items, scopeKey)
}

/** Collects all attachment IDs retained by stashed prompts grouped by hostId for startup TTL renewal. */
export function stashedAttachmentIdsByHost(items = stashedPrompts()): Map<string | null, string[]> {
  const byHost = new Map<string | null, string[]>()
  for (const entry of items) {
    for (const { attachment, hostId } of entry.attachments) {
      const target = hostId ?? null
      const ids = byHost.get(target) ?? []
      if (!ids.includes(attachment.id)) ids.push(attachment.id)
      byHost.set(target, ids)
    }
  }
  return byHost
}

/** Account and session reads may complete after the startup attachment check. */
export function followStashedAttachments(
  renew: (hostId: string | null, ids: string[]) => void,
): () => void {
  const waiting = new Set(allItems.filter((item) => !visible(item)).map((item) => item.id))
  return usePromptStashStore.subscribe(({ items }) => {
    if (waiting.size === 0) return
    const added = items.filter((item) => waiting.delete(item.id))
    for (const [hostId, ids] of stashedAttachmentIdsByHost(added)) renew(hostId, ids)
  })
}

/** Reloads stashed prompts from localStorage (used for cross-tab storage synchronization). */
export function reloadStashedPrompts(): readonly StashedPrompt[] {
  return latestItems()
}

// A list or answer can complete a migration before older pushes bring the empty main back.
// Guard the destination until its own push arrives, even if the owner had nothing to move.
const awaitingRestorePush = new Set<{
  botId: string
  chatId: string
  sessionId: string
  owner: string | null
}>()

function showsRestoredChat(
  bot: BotView | undefined,
  target: { chatId: string; sessionId: string },
): boolean {
  return !!bot?.chats?.some(
    (c) => !c.archived && c.id === target.chatId && c.sessionId === target.sessionId,
  )
}

/** Save the exact destination with the initiating owner's entries before the host can reply. */
export function prepareBotStashRestore(botId: string, chatId: string, sessionId: string): boolean {
  const scope = botEmptyPromptStashScopeKey(botId)
  const owner = botStashAccountId()
  latestItems()
  // A bulk restore can start its next request before the first one's push arrives.
  const matches = (item: StashedPrompt) =>
    item.scopeKey === scope && item.botAccountId === owner && !item.botRestore
  if (allItems.some(matches)) {
    const items = allItems.map((item) =>
      matches(item) ? { ...item, botRestore: { chatId, sessionId } } : item,
    )
    if (!writeIntact(items, true)) return false
    commitItems(items, true)
  }
  awaitingRestorePush.add({ botId, chatId, sessionId, owner })
  return true
}

export function cancelBotStashRestore(botId: string, chatId: string, owner: string | null): void {
  for (const entry of awaitingRestorePush) {
    if (entry.botId === botId && entry.chatId === chatId && entry.owner === owner) {
      awaitingRestorePush.delete(entry)
    }
  }
  const scope = botEmptyPromptStashScopeKey(botId)
  const matches = (item: StashedPrompt) =>
    item.scopeKey === scope && item.botAccountId === owner && item.botRestore?.chatId === chatId
  if (!allItems.some(matches)) return
  latestItems()
  const items = allItems.map((item) => {
    if (!matches(item)) return item
    const copy = { ...item }
    delete copy.botRestore
    return copy
  })
  commitItems(items, writeIntact(items, true))
}

/**
 * Only the recorded destination may claim an empty main, including on the first view after
 * restart. A different default must not trigger the ordinary first-send or close fallback.
 */
export function reconcileBotStashRestore(bot: BotView, push?: BotView): boolean {
  const scope = botEmptyPromptStashScopeKey(bot.id)
  const pending = (item: StashedPrompt) =>
    item.scopeKey === scope && item.botAccountId !== undefined && item.botRestore !== undefined
  let protectedMain = false
  for (const entry of awaitingRestorePush) {
    if (entry.botId !== bot.id) continue
    // A stale push can be displayed with the newer list's chats. Check the actual event.
    if (showsRestoredChat(push, entry)) awaitingRestorePush.delete(entry)
    if (entry.sessionId === bot.mainSessionId && showsRestoredChat(bot, entry)) protectedMain = true
  }
  if (!allItems.some(pending)) return protectedMain
  const sessionId = bot.mainSessionId
  const chat = bot.chats?.find((item) => item.sessionId === sessionId && !item.archived)
  const matches = (item: StashedPrompt) =>
    pending(item) &&
    item.botRestore?.chatId === chat?.id &&
    item.botRestore?.sessionId === sessionId
  const source = allItems.find(matches)
  if (
    !sessionId ||
    chat?.kind !== 'user' ||
    (bot.defaultChatId != null && bot.defaultChatId !== chat.id) ||
    bot.chats?.some((item) => item.kind === 'main' && !item.archived && !item.sessionId) ||
    !source?.botRestore
  ) {
    return protectedMain || allItems.some((item) => pending(item) && visible(item))
  }
  // On restart only the saved destination survives. A list can replay it before the push.
  if (!protectedMain && !showsRestoredChat(push, source.botRestore)) {
    awaitingRestorePush.add({
      botId: bot.id,
      ...source.botRestore,
      owner: source.botAccountId ?? null,
    })
  }
  latestItems()
  const items = allItems.map((item) => {
    if (!matches(item)) return item
    const moved = { ...item, scopeKey: sessionId }
    delete moved.botRestore
    return moved
  })
  // A failed final write leaves the original, owner and destination together on disk for retry.
  commitItems(items, writeIntact(items, true))
  return true
}

export interface StashPromptOptions {
  /**
   * When true, leave the stash untouched and report failure if localStorage persistence fails,
   * preventing callers that clear a persisted draft from downgrading it to volatile memory.
   */
  requirePersist?: boolean
}

export interface StashPromptResult {
  entry: StashedPrompt | null
  evicted: StashedPrompt[]
  persisted: boolean
}

/** Pushes a prompt snapshot onto the top of the stash and persists it; ignores empty payloads. */
export function stashPrompt(
  input: StashedPromptInput,
  now = Date.now(),
  options?: StashPromptOptions,
): StashPromptResult {
  const normalized = normalizeStashedPromptInput(input)
  if (!hasStashableContent(normalized)) {
    return { entry: null, evicted: [], persisted: true }
  }
  const current = latestItems()
  const usedIds = new Set(allItems.map((item) => item.id))
  const entry: StashedPrompt = {
    id: nextStashId(usedIds),
    createdAt: now,
    ...normalized,
    ...botOwner(normalized.scopeKey),
  }
  const combined = [entry, ...current]
  const overflow = combined.slice(MAX_STASHED_PROMPTS)
  const bounded = combined.slice(0, MAX_STASHED_PROMPTS)
  const { kept, evicted, persisted } = persistItems(bounded)
  if (!persisted && options?.requirePersist) {
    return { entry: null, evicted: [], persisted: false }
  }
  commitItems(kept, persisted)
  return {
    entry,
    evicted: persisted ? [...overflow, ...evicted] : [],
    persisted,
  }
}

export interface TakeStashResult {
  entry: StashedPrompt | null
  persisted: boolean
}

/** Extracts and removes a stashed entry by ID (enforcing scope compatibility when `scopeKey` is supplied). */
export function takeStashedPrompt(id: string, scopeKey?: string | null): TakeStashResult {
  const current = latestItems()
  const target = current.find((item) => item.id === id) ?? null
  if (!target) return { entry: null, persisted: true }
  const normalizedScope = normalizePromptStashScopeKey(scopeKey)
  if (normalizedScope !== null && !matchesPromptStashScope(target, normalizedScope)) {
    return { entry: null, persisted: true }
  }
  const remaining = current.filter((item) => item.id !== id)
  const { kept, persisted } = persistItems(remaining, { allowEviction: false })
  commitItems(kept, persisted)
  return { entry: target, persisted }
}

export interface SwapStashResult {
  restored: StashedPrompt | null
  stashed: StashedPrompt | null
  evicted: StashedPrompt[]
  persisted: boolean
}

/**
 * Atomic swap: takes `id` to restore into the composer while pushing the composer's current draft
 * onto the top of the stash under `currentInput.scopeKey`. Enforces scope isolation, preserves
 * every other session's stashed items, and rolls back without mutating the stash if persistence
 * fails so callers never overwrite an already-persisted draft.
 */
export function swapStashedPrompt(
  id: string,
  currentInput: StashedPromptInput,
  now = Date.now(),
): SwapStashResult {
  const current = latestItems()
  const normalized = normalizeStashedPromptInput(currentInput)
  const replacement: StashedPrompt | null = hasStashableContent(normalized)
    ? {
        id: nextStashId(new Set(allItems.map((item) => item.id))),
        createdAt: now,
        ...normalized,
        ...botOwner(
          normalized.scopeKey,
          current.find((item) => item.id === id),
        ),
      }
    : null
  const result = applySwapStashedPrompt(current, id, replacement, normalized.scopeKey)
  if (!result.restored) {
    return { restored: null, stashed: null, evicted: [], persisted: true }
  }
  const { kept, evicted, persisted } = persistItems(result.kept, {
    allowEviction: replacement !== null,
  })
  if (!persisted) {
    return { restored: null, stashed: null, evicted: [], persisted: false }
  }
  commitItems(kept, persisted)
  return {
    restored: result.restored,
    stashed: result.stashed,
    evicted: [...result.overflow, ...evicted],
    persisted: true,
  }
}

export interface RemoveStashResult {
  removed: StashedPrompt | null
  persisted: boolean
}

/** Removes a single stashed entry by ID and returns it so callers can clean up orphan attachments. */
export function removeStashedPrompt(id: string): RemoveStashResult {
  const current = latestItems()
  const removed = current.find((item) => item.id === id) ?? null
  if (!removed) return { removed: null, persisted: true }
  const remaining = current.filter((item) => item.id !== id)
  const { kept, persisted } = persistItems(remaining, { allowEviction: false })
  if (!persisted) return { removed: null, persisted: false }
  commitItems(kept, persisted)
  return { removed, persisted: true }
}

/** Re-inserts previously removed entries (used by Undo toasts) while preserving chronological order. */
export function restoreRemovedStashedPrompts(entries: readonly StashedPrompt[]): {
  evicted: StashedPrompt[]
  persisted: boolean
} {
  if (entries.length === 0) return { evicted: [], persisted: true }
  const current = latestItems()
  const { kept: merged, overflow } = applyRestoreRemovedStashedPrompts(current, entries)
  const { kept, evicted, persisted } = persistItems(merged)
  commitItems(kept, persisted)
  return { evicted: persisted ? [...overflow, ...evicted] : [], persisted }
}

/**
 * Clears all stashed entries visible in `scopeKey`'s tray (items bound to `scopeKey` plus legacy
 * unscoped entries) without affecting other sessions.
 */
export function clearStashedPromptsForScope(scopeKey: string): {
  removed: StashedPrompt[]
  persisted: boolean
} {
  // A second window can add drafts before its storage event reaches the menu.
  // Remove only entries shown here that still belong to this scope after the reread.
  const shown = new Set(stashedPromptsForScope(scopeKey).map((item) => item.id))
  const current = latestItems()
  const { removed: eligible } = partitionClearStashedPromptsForScope(current, scopeKey)
  const removed = eligible.filter((item) => shown.has(item.id))
  if (removed.length === 0) return { removed: [], persisted: true }
  const clearing = new Set(removed)
  const remaining = current.filter((item) => !clearing.has(item))
  const { kept, persisted } = persistItems(remaining, { allowEviction: false })
  if (!persisted) return { removed: [], persisted: false }
  commitItems(kept, persisted)
  return { removed, persisted: true }
}

/**
 * Removes ONLY entries strictly owned by `scopeKey` (called when deleting a session), preserving
 * other sessions' entries and legacy unscoped entries.
 */
export function removeStashedPromptsByScope(scopeKey: string): {
  removed: StashedPrompt[]
  persisted: boolean
} {
  const current = latestItems()
  const { remaining, removed } = partitionRemoveStashedPromptsByScope(current, scopeKey)
  if (removed.length === 0) return { removed: [], persisted: true }
  const { kept, persisted } = persistItems(remaining, { allowEviction: false })
  commitItems(kept, persisted)
  return { removed, persisted }
}

/**
 * Atomically migrates all stashed entries strictly owned by `fromScope` to `toScope` (for example,
 * when an empty Bot composer creates its first session), keeping other scopes and legacy unscoped
 * entries untouched.
 */
export function migratePromptStashScope(
  fromScope: string,
  toScope: string,
  options?: { allowEviction?: boolean },
): {
  migrated: number
  evicted: StashedPrompt[]
  persisted: boolean
} {
  const current = latestItems()
  const { items, migrated } = applyMigratePromptStashScope(current, fromScope, toScope)
  if (migrated === 0) return { migrated: 0, evicted: [], persisted: true }
  const { kept, evicted, persisted } = persistItems(items, {
    ...options,
    compact: options?.allowEviction === false,
  })
  // An unsolicited restore has no saved destination to replay after a failed write.
  if (!persisted && options?.allowEviction === false) {
    return { migrated: 0, evicted: [], persisted: false }
  }
  commitItems(kept, persisted)
  return { migrated, evicted: persisted ? evicted : [], persisted }
}

/**
 * Removes all stashed entries owned by a deleted Bot's empty draft scopes (`bot:<botId>` and
 * `bot:<botId>:*`) and any listed Bot chat session scopes, preserving other Bots, unrelated
 * sessions, and legacy unscoped entries.
 */
export function removeStashedPromptsForBot(
  botId: string,
  sessionIds?: readonly (string | null | undefined)[],
): {
  removed: StashedPrompt[]
  persisted: boolean
} {
  const current = latestItems()
  const { remaining, removed } = partitionRemoveStashedPromptsForBot(current, botId, sessionIds)
  if (removed.length === 0) return { removed: [], persisted: true }
  const { kept, persisted } = persistItems(remaining, { allowEviction: false })
  commitItems(kept, persisted)
  return { removed, persisted }
}
