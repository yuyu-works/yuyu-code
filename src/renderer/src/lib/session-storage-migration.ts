// Two-phase lossless migration of renderer `localStorage` session keys when upgrading to
// host-scoped remote session IDs (`kettu-host:<hostId>:<rawId>`, #11158).
//
// Phase 1 (`migrateSessionStorage`, synchronous before stores read `localStorage`):
//   - Directly rewrites ONLY saved layout panes whose own `projectPath` or `hostId` explicitly
//     names a remote host.
//   - For bare session IDs inferred from the cached remote session list (`hosts.sessions:*` /
//     `hosts.sessions`), copies data (`draft:*`, `draft:new:sub:*`, `side-draft:*`,
//     `browser-pages:v1`, `kettu.prompt-stash.v1`, and `view:v1` panel state) to host-scoped keys
//     while KEEPING every original bare key and bare `lastSessionId` intact so an unopened local
//     session with the same bare UUID never loses its saved data.
//   - Persists pending bare IDs under `session-keys-migration-pending:v1` without setting
//     `session-keys-migrated:v1 = '1'` yet, and is idempotent if the app exits before Phase 2.
//
// Phase 2 (`finalizeSessionStorageMigration`, after the local `sessions.list` finishes loading):
//   - Checks each pending bare ID against the local session list (plus optional archived probe).
//   - If this computer owns the bare ID, keeps every bare local key and bare `lastSessionId` intact.
//   - If this computer does NOT own the bare ID, cleans up the obsolete bare keys and rewrites a
//     matching bare `lastSessionId` to its host-scoped key, then writes `session-keys-migrated:v1`.

import { fingerprint, isPendingSend } from '@shared/pending-send'
import { isSavedAttachment } from '@shared/prompt-stash'
import { hostOfSessionKey, rawSessionId, sessionKey } from '@shared/session-keys'
import { hostOfPath } from './host-paths'
import { hasOtherSessionOwner } from './host-session-routing'

export const SESSION_STORAGE_MIGRATION_KEY = 'session-keys-migrated:v1'
export const SESSION_STORAGE_MIGRATION_PENDING_KEY = 'session-keys-migration-pending:v1'

const VIEW_KEY = 'view:v1'
const BROWSER_PAGES_KEY = 'browser-pages:v1'
const PROMPT_STASH_KEY = 'kettu.prompt-stash.v1'
const LEGACY_HOSTS_KEY = 'hosts.sessions'
const HOSTS_INDEX_KEY = 'hosts.sessions.hosts'
const HOSTS_PREFIX = 'hosts.sessions:'
const UNASSIGNED_SEND_PREFIX = 'session-keys-unassigned-send:v1:'
const MIGRATED_SEND_PREFIX = 'session-keys-migrated-send:v1:'
const DRAFT_COPIES_KEY = 'session-draft-copies:v1'
const DRAFT_PREFIX = 'draft:'
const DRAFT_SUB_PREFIX = 'draft:new:sub:'
const SIDE_DRAFT_PREFIX = 'side-draft:'
const STASH_SUB_PREFIX = 'new:sub:'

const VIEW_ARRAY_FIELDS = ['expandedParents', 'familyFinishedExpanded', 'panelOrder'] as const
const VIEW_MAP_FIELDS = [
  'sidePanes',
  'sideLast',
  'sideTabs',
  'sideOrder',
  'sideDoc',
  'sideFile',
  'sideArtifact',
  'bottomTerminals',
  'floatingBoardOpen',
] as const

const migratedStorages = new WeakSet<Storage>()

interface OwnershipIndex {
  includeScoped: boolean
  seenLocal: Set<string>
  remoteByBareId: Map<string, Set<string>>
}

interface LiveOwnership {
  byId: Readonly<Record<string, { id: string; parentId?: string | null }>>
  layout: unknown
  botSessions?: ReadonlySet<string>
  canRestoreDraft?: (id: string) => boolean
  resolveSessionHost: (id: string) => string | null | undefined
}

interface PendingSessionKeyMigration {
  inferred: Record<string, string>
}

export interface FinalizeSessionStorageMigrationResult {
  finalized: boolean
  restoredDrafts: string[]
  changedPromptStash: boolean
  migratedLastSessionId: { from: string; to: string } | null
}

function parseJson(raw: string | null): unknown {
  if (!raw) return null
  try {
    return JSON.parse(raw) as unknown
  } catch {
    return null
  }
}

function readPending(storage: Storage): PendingSessionKeyMigration | null {
  try {
    const parsed = parseJson(storage.getItem(SESSION_STORAGE_MIGRATION_PENDING_KEY))
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null
    const rawInferred = (parsed as { inferred?: unknown }).inferred
    if (!rawInferred || typeof rawInferred !== 'object' || Array.isArray(rawInferred)) return null
    const inferred: Record<string, string> = {}
    for (const [bareId, hostId] of Object.entries(rawInferred as Record<string, unknown>)) {
      if (
        bareId &&
        hostOfSessionKey(bareId) === null &&
        typeof hostId === 'string' &&
        hostId.length > 0
      ) {
        inferred[bareId] = hostId
      }
    }
    return { inferred }
  } catch {
    return null
  }
}

function recordRemote(index: OwnershipIndex, hostId: string, id: unknown): void {
  if (typeof id !== 'string' || !id) return
  const embedded = hostOfSessionKey(id)
  if (embedded !== null && !index.includeScoped) return
  const bareId = embedded === null ? id : rawSessionId(id)
  let hosts = index.remoteByBareId.get(bareId)
  if (!hosts) {
    hosts = new Set()
    index.remoteByBareId.set(bareId, hosts)
  }
  hosts.add(hostId)
  if (embedded !== null) hosts.add(embedded)
}

function collectLayoutOwnership(node: unknown, index: OwnershipIndex): void {
  if (typeof node !== 'object' || node === null) return
  const rec = node as Record<string, unknown>
  if (rec.kind === 'pane' || 'view' in rec) {
    const view = rec.view as Record<string, unknown> | null | undefined
    if (view && typeof view === 'object') {
      if (view.kind === 'session' && typeof view.sessionId === 'string') {
        const pathHost = typeof view.projectPath === 'string' ? hostOfPath(view.projectPath) : null
        const hostId = pathHost ?? hostOfSessionKey(view.sessionId)
        if (hostId !== null) recordRemote(index, hostId, view.sessionId)
        else index.seenLocal.add(view.sessionId)
      } else if (view.kind === 'new' && typeof view.parentId === 'string') {
        const explicitHost =
          typeof view.hostId === 'string' && view.hostId
            ? view.hostId
            : typeof view.projectPath === 'string'
              ? hostOfPath(view.projectPath)
              : null
        const hostId = explicitHost ?? hostOfSessionKey(view.parentId)
        if (hostId !== null) recordRemote(index, hostId, view.parentId)
        else index.seenLocal.add(view.parentId)
      }
    }
  }
  if (Array.isArray(rec.children)) {
    for (const child of rec.children) collectLayoutOwnership(child, index)
  }
  if (Array.isArray(rec.columns)) {
    for (const column of rec.columns) {
      const panes = (column as { panes?: unknown } | null)?.panes
      if (Array.isArray(panes)) {
        for (const pane of panes) collectLayoutOwnership(pane, index)
      }
    }
  }
}

function buildOwnershipIndex(
  storage: Storage,
  viewObj: Record<string, unknown> | null,
  priorPending: PendingSessionKeyMigration | null,
  includeScoped = false,
): OwnershipIndex {
  const index: OwnershipIndex = {
    includeScoped,
    seenLocal: new Set(),
    remoteByBareId: new Map(),
  }

  const recordHostSessions = (hostId: string, entry: unknown): void => {
    const sessions = (entry as { sessions?: unknown } | null)?.sessions
    if (!Array.isArray(sessions)) return
    for (const item of sessions) {
      const s = item as { id?: unknown; parentId?: unknown } | null
      if (!s) continue
      recordRemote(index, hostId, s.id)
      recordRemote(index, hostId, s.parentId)
    }
  }

  const indexList = parseJson(storage.getItem(HOSTS_INDEX_KEY))
  if (Array.isArray(indexList)) {
    for (const hostId of indexList) {
      if (typeof hostId !== 'string' || !hostId) continue
      recordHostSessions(hostId, parseJson(storage.getItem(`${HOSTS_PREFIX}${hostId}`)))
    }
  } else {
    const legacy = parseJson(storage.getItem(LEGACY_HOSTS_KEY))
    if (legacy && typeof legacy === 'object' && !Array.isArray(legacy)) {
      for (const [hostId, entry] of Object.entries(legacy as Record<string, unknown>)) {
        if (hostId) recordHostSessions(hostId, entry)
      }
    }
  }

  if (priorPending) {
    for (const [bareId, hostId] of Object.entries(priorPending.inferred)) {
      recordRemote(index, hostId, bareId)
    }
  }

  if (viewObj?.layout && typeof viewObj.layout === 'object') {
    const layout = viewObj.layout as Record<string, unknown>
    if ('root' in layout) collectLayoutOwnership(layout.root, index)
    if ('columns' in layout) collectLayoutOwnership(layout, index)
  }

  return index
}

function currentOwnership(storage: Storage, live?: LiveOwnership): OwnershipIndex {
  const view = parseJson(storage.getItem(VIEW_KEY)) as Record<string, unknown> | null
  const index = buildOwnershipIndex(storage, view, null, true)
  if (!live) return index
  collectLayoutOwnership(live.layout, index)
  for (const id of live.botSessions ?? []) {
    const host = hostOfSessionKey(id)
    if (host) recordRemote(index, host, id)
    else index.seenLocal.add(id)
  }
  for (const { id, parentId } of Object.values(live.byId)) {
    const hostId = hostOfSessionKey(id)
    if (hostId === null) {
      index.seenLocal.add(id)
      if (parentId) index.seenLocal.add(parentId)
    } else {
      recordRemote(index, hostId, id)
      recordRemote(index, hostId, parentId)
    }
  }
  return index
}

function inferredRemoteHost(index: OwnershipIndex, bareId: string): string | null {
  if (!bareId || hostOfSessionKey(bareId) !== null) return null
  if (index.seenLocal.has(bareId)) return null
  const hosts = index.remoteByBareId.get(bareId)
  if (!hosts || hosts.size !== 1) return null
  return hosts.values().next().value ?? null
}

function isPlainSessionKey(key: string): boolean {
  return (
    key.length > 0 &&
    key !== 'new' &&
    !key.startsWith('new:') &&
    !key.startsWith('bot:') &&
    !key.startsWith('task:')
  )
}

function migratedStashCopyId(hostId: string, originalId: string): string {
  return `mig_${hostId.slice(0, 8)}_${originalId}`
}

/**
 * Rewrites ONLY panes whose own `projectPath` or `hostId` explicitly names a remote host.
 * Never rewrites a pane based on cached session lists alone.
 */
function migrateExplicitLayoutNode(node: unknown): boolean {
  if (typeof node !== 'object' || node === null) return false
  const rec = node as Record<string, unknown>
  let changed = false
  if (rec.kind === 'pane' || 'view' in rec) {
    const view = rec.view as Record<string, unknown> | null | undefined
    if (view && typeof view === 'object') {
      if (
        view.kind === 'session' &&
        typeof view.sessionId === 'string' &&
        hostOfSessionKey(view.sessionId) === null
      ) {
        const pathHost = typeof view.projectPath === 'string' ? hostOfPath(view.projectPath) : null
        if (pathHost !== null) {
          view.sessionId = sessionKey(pathHost, view.sessionId)
          changed = true
        }
      } else if (
        view.kind === 'new' &&
        typeof view.parentId === 'string' &&
        hostOfSessionKey(view.parentId) === null
      ) {
        const explicitHost =
          (typeof view.hostId === 'string' && view.hostId ? view.hostId : null) ??
          (typeof view.projectPath === 'string' ? hostOfPath(view.projectPath) : null)
        if (explicitHost !== null) {
          view.parentId = sessionKey(explicitHost, view.parentId)
          changed = true
        }
      }
    }
  }
  if (Array.isArray(rec.children)) {
    for (const child of rec.children) {
      if (migrateExplicitLayoutNode(child)) changed = true
    }
  }
  if (Array.isArray(rec.columns)) {
    for (const column of rec.columns) {
      const panes = (column as { panes?: unknown } | null)?.panes
      if (Array.isArray(panes)) {
        for (const pane of panes) {
          if (migrateExplicitLayoutNode(pane)) changed = true
        }
      }
    }
  }
  return changed
}

function copyStringArrayEntries(
  arr: unknown,
  index: OwnershipIndex,
  pending: Record<string, string>,
): boolean {
  if (!Array.isArray(arr)) return false
  const existing = new Set(arr.filter((item): item is string => typeof item === 'string'))
  const additions: string[] = []
  for (const item of arr) {
    if (typeof item !== 'string' || !isPlainSessionKey(item)) continue
    const hostId = inferredRemoteHost(index, item)
    if (hostId === null) continue
    pending[item] = hostId
    const scoped = sessionKey(hostId, item)
    if (!existing.has(scoped)) {
      existing.add(scoped)
      additions.push(scoped)
    }
  }
  if (additions.length === 0) return false
  arr.push(...additions)
  return true
}

function copyRecordKeys(
  obj: unknown,
  index: OwnershipIndex,
  pending: Record<string, string>,
  cloneValue?: (value: unknown) => unknown,
): boolean {
  if (typeof obj !== 'object' || obj === null || Array.isArray(obj)) return false
  const record = obj as Record<string, unknown>
  let changed = false
  for (const key of Object.keys(record)) {
    if (!isPlainSessionKey(key)) continue
    const hostId = inferredRemoteHost(index, key)
    if (hostId === null) continue
    pending[key] = hostId
    const scoped = sessionKey(hostId, key)
    if (!(scoped in record)) {
      record[scoped] = cloneValue ? cloneValue(record[key]) : record[key]
      changed = true
    }
  }
  return changed
}

function cloneSideDocsWithScopedAgents(
  tabs: unknown,
  index: OwnershipIndex,
  pending: Record<string, string>,
): unknown {
  if (!Array.isArray(tabs)) return tabs
  return tabs.map((tab) => {
    if (typeof tab !== 'object' || tab === null) return tab
    const rec = tab as { file?: { kind?: unknown; sessionId?: unknown } }
    const file = rec.file
    if (
      file?.kind === 'agent' &&
      typeof file.sessionId === 'string' &&
      isPlainSessionKey(file.sessionId)
    ) {
      const hostId = inferredRemoteHost(index, file.sessionId)
      if (hostId !== null) {
        pending[file.sessionId] = hostId
        return { ...rec, file: { ...file, sessionId: sessionKey(hostId, file.sessionId) } }
      }
    }
    return tab
  })
}

function migrateViewStoragePhase1(
  storage: Storage,
  viewObj: Record<string, unknown>,
  index: OwnershipIndex,
  pending: Record<string, string>,
): void {
  let changed = false
  if (viewObj.layout && typeof viewObj.layout === 'object') {
    const layout = viewObj.layout as Record<string, unknown>
    if ('root' in layout && migrateExplicitLayoutNode(layout.root)) changed = true
    if ('columns' in layout && migrateExplicitLayoutNode(layout)) changed = true
  }
  // Keep bare `lastSessionId` until Phase 2 confirms this computer does not own it.
  if (typeof viewObj.lastSessionId === 'string' && isPlainSessionKey(viewObj.lastSessionId)) {
    const hostId = inferredRemoteHost(index, viewObj.lastSessionId)
    if (hostId !== null) pending[viewObj.lastSessionId] = hostId
  }
  for (const field of VIEW_ARRAY_FIELDS) {
    if (copyStringArrayEntries(viewObj[field], index, pending)) changed = true
  }
  for (const field of VIEW_MAP_FIELDS) {
    if (copyRecordKeys(viewObj[field], index, pending)) changed = true
  }
  if (
    copyRecordKeys(viewObj.sideDocs, index, pending, (tabs) =>
      cloneSideDocsWithScopedAgents(tabs, index, pending),
    )
  ) {
    changed = true
  }
  if (changed) {
    try {
      storage.setItem(VIEW_KEY, JSON.stringify(viewObj))
    } catch {
      // Ignore quota errors so startup still proceeds with in-memory defaults.
    }
  }
}

// A bare original can be a remote send even when a local session has the same ID.
// Remember just that request across restarts, without editing either draft or blocking
// a later local send. Keep the guard in memory too if storage is full.
const unsavedGuards = new WeakMap<Storage, Map<string, string>>()

function guardBareSend(storage: Storage, bareId: string, requestId: string): void {
  const key = UNASSIGNED_SEND_PREFIX + bareId
  try {
    if (storage.getItem(key) === null) storage.setItem(key, requestId)
  } catch {
    const guards = unsavedGuards.get(storage) ?? new Map<string, string>()
    guards.set(bareId, requestId)
    unsavedGuards.set(storage, guards)
  }
}

export function isUnassignedSessionSend(sessionId: string, requestId: string): boolean {
  const storage = defaultLocalStorage()
  const bareId = rawSessionId(sessionId)
  if (!storage || !isPlainSessionKey(bareId)) return false
  const hostId = hostOfSessionKey(sessionId)
  try {
    // An explicitly scoped send is already attributed. Only a copy of the
    // original bare request needs to be checked again after migration.
    if (hostId !== null && storage.getItem(MIGRATED_SEND_PREFIX + sessionId) !== requestId) {
      return false
    }
    const held =
      unsavedGuards.get(storage)?.get(bareId) ?? storage.getItem(UNASSIGNED_SEND_PREFIX + bareId)
    if (held !== null) return held === requestId
    // An archived remote can disappear from the cache and reappear in a list
    // or summary before the first check, a manual retry, or a late receipt.
    if (!hasOtherSessionOwner(bareId, hostId)) return false
    guardBareSend(storage, bareId, requestId)
    return true
  } catch {
    return true
  }
}

// Snapshot only the old keys that still need a copy. Once verified or edited, a key
// leaves this list permanently: an absent destination can also mean a user cleared it.
type DraftCopies = Record<string, string>
const draftCopies = new WeakMap<Storage, DraftCopies>()
const draftPrefixes = [DRAFT_SUB_PREFIX, DRAFT_PREFIX, SIDE_DRAFT_PREFIX]

function draftSource(key: string) {
  const prefix = draftPrefixes.find((p) => key.startsWith(p))
  if (!prefix) return null
  const id = key.slice(prefix.length)
  if (!isPlainSessionKey(id)) return null
  return { prefix, id }
}

function saveCopies(storage: Storage, copies: DraftCopies): void {
  draftCopies.set(storage, copies)
  const raw = JSON.stringify(copies)
  if (storage.getItem(DRAFT_COPIES_KEY) === raw) return
  storage.setItem(DRAFT_COPIES_KEY, raw)
  if (storage.getItem(DRAFT_COPIES_KEY) !== raw) throw new Error('Draft list not saved')
}

function readCopies(storage: Storage, index?: OwnershipIndex): DraftCopies {
  const raw = storage.getItem(DRAFT_COPIES_KEY)
  if (raw !== null) {
    const parsed = JSON.parse(raw) as DraftCopies
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new Error('Invalid draft list')
    }
    draftCopies.set(storage, parsed)
    return parsed
  }
  const copies: DraftCopies = {}
  const existing = new Set<string>()
  // Setting a send guard can change the storage enumeration order.
  const keys = Array.from({ length: storage.length }, (_, i) => storage.key(i))
  for (const key of keys) {
    if (!key) continue
    const source = draftSource(key)
    if (!source) continue
    if (hostOfSessionKey(source.id) !== null) {
      existing.add(source.prefix + rawSessionId(source.id))
      continue
    }
    const value = storage.getItem(key)
    if (value === null) continue
    if (source.prefix === DRAFT_PREFIX && index?.remoteByBareId.has(source.id)) {
      if (!guardDraftSend(storage, source.id, value)) continue
    }
    copies[key] = fingerprint(value)
  }
  for (const key of existing) delete copies[key]
  saveCopies(storage, copies)
  return copies
}

/** Even a new edit still inside the debounce interval supersedes a missing copy. */
export function cancelDraftCopy(id: string): void {
  const storage = defaultLocalStorage()
  const source = draftSource(DRAFT_PREFIX + id)
  if (!storage || !source) return
  const key = source.prefix + rawSessionId(source.id)
  const known = draftCopies.get(storage)
  if (known && !known[key]) return
  try {
    // A computer used only for Bot chats may have no session cache at all.
    if (!known && (!hostOfSessionKey(source.id) || storage.getItem(key) === null)) return
    const copies = readCopies(storage)
    delete copies[key]
    saveCopies(storage, copies)
  } catch {
    // Edits must still work if the storage is full.
  }
}

function guardDraftSend(storage: Storage, id: string, value: string): boolean {
  const send = (parseJson(value) as { pendingSend?: unknown } | null)?.pendingSend
  if (!isPendingSend(send) || send.scope !== id) return true
  if ('localRequestId' in send && send.localRequestId === send.requestId) return false
  guardBareSend(storage, id, send.requestId)
  const guard = storage.getItem(UNASSIGNED_SEND_PREFIX + id)
  if (guard === null) throw new Error('Draft send guard not saved')
  unsavedGuards.get(storage)?.delete(id)
  return guard === send.requestId
}

function savePending(storage: Storage, inferred: Record<string, string>): void {
  const raw = JSON.stringify({ inferred } satisfies PendingSessionKeyMigration)
  storage.setItem(SESSION_STORAGE_MIGRATION_PENDING_KEY, raw)
  if (storage.getItem(SESSION_STORAGE_MIGRATION_PENDING_KEY) !== raw) {
    throw new Error('Pending session keys not saved')
  }
}

function copyPrefixedKeysPhase1(
  storage: Storage,
  index: OwnershipIndex,
  pending: Record<string, string>,
  copies: DraftCopies,
): void {
  const targets = new Map<string, string>()
  for (const [key, stamp] of Object.entries(copies)) {
    const source = draftSource(key)
    if (!source) continue
    const { prefix, id } = source
    const value = storage.getItem(key)
    if (value === null || fingerprint(value) !== stamp || index.seenLocal.has(id)) {
      delete copies[key]
      continue
    }
    if (
      prefix === DRAFT_PREFIX &&
      index.remoteByBareId.has(id) &&
      !guardDraftSend(storage, id, value)
    ) {
      delete copies[key]
      continue
    }
    const host = inferredRemoteHost(index, id)
    if (!host) continue
    pending[id] = host
    targets.set(key, prefix + sessionKey(host, id))
  }

  // A pane can be the only record of ownership. Journal that before rewriting it.
  if (targets.size > 0) savePending(storage, pending)
  for (const [key, target] of targets) {
    try {
      const value = storage.getItem(key)
      if (value !== null) {
        if (storage.getItem(target) === null) storage.setItem(target, value)
        if (storage.getItem(target) !== value) continue
      }
      delete copies[key]
    } catch {
      // An unverified copy stays eligible for a retry.
    }
  }
  saveCopies(storage, copies)
}

function copyBrowserPagesPhase1(
  storage: Storage,
  index: OwnershipIndex,
  pending: Record<string, string>,
): void {
  const parsed = parseJson(storage.getItem(BROWSER_PAGES_KEY))
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return
  if (copyRecordKeys(parsed, index, pending)) {
    try {
      storage.setItem(BROWSER_PAGES_KEY, JSON.stringify(parsed))
    } catch {
      // Ignore quota errors.
    }
  }
}

function copyPromptStashPhase1(
  storage: Storage,
  resolve: (bareId: string) => string | null,
  pending: Record<string, string>,
): void {
  const parsed = parseJson(storage.getItem(PROMPT_STASH_KEY))
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return
  const items = (parsed as { items?: unknown }).items
  if (!Array.isArray(items)) return

  const existingIds = new Set<string>()
  for (const item of items) {
    const rec = item as { id?: unknown; scopeKey?: unknown } | null
    if (typeof rec?.id === 'string') existingIds.add(rec.id)
  }

  const additions: unknown[] = []
  for (const item of items) {
    const rec = item as { id?: unknown; scopeKey?: unknown } | null
    if (typeof rec?.id !== 'string' || typeof rec.scopeKey !== 'string' || !rec.scopeKey) continue
    let bareId: string
    let isSub = false
    if (rec.scopeKey.startsWith(STASH_SUB_PREFIX)) {
      bareId = rec.scopeKey.slice(STASH_SUB_PREFIX.length)
      isSub = true
    } else if (isPlainSessionKey(rec.scopeKey)) {
      bareId = rec.scopeKey
    } else {
      continue
    }
    const hostId = resolve(bareId)
    if (hostId === null) continue
    pending[bareId] = hostId
    const scopedId = sessionKey(hostId, bareId)
    const scopedScopeKey = isSub ? `${STASH_SUB_PREFIX}${scopedId}` : scopedId
    const copyId = migratedStashCopyId(hostId, rec.id)
    if (existingIds.has(copyId)) continue
    existingIds.add(copyId)
    additions.push({ ...rec, id: copyId, scopeKey: scopedScopeKey })
  }

  if (additions.length === 0) return
  items.push(...additions)
  try {
    storage.setItem(PROMPT_STASH_KEY, JSON.stringify(parsed))
  } catch {
    // Ignore quota errors so original items stay intact.
  }
}

/**
 * Phase 1: runs synchronously before stores read `localStorage`.
 * Directly rewrites ONLY explicit remote-path panes; copies cache-inferred remote session state to
 * host-scoped keys while keeping every bare key and bare `lastSessionId` intact until Phase 2.
 * Idempotent on crash/restart and writes nothing on single-host setups.
 */
export function migrateSessionStorage(storage: Storage): boolean {
  const priorPending = readPending(storage)
  let viewRaw: string | null
  let hasHostCache: boolean
  let completed: boolean
  try {
    completed = storage.getItem(SESSION_STORAGE_MIGRATION_KEY) === '1'
    if (completed && !priorPending && storage.getItem(DRAFT_COPIES_KEY) === '{}') {
      draftCopies.set(storage, {})
      return false
    }
    viewRaw = storage.getItem(VIEW_KEY)
    hasHostCache =
      storage.getItem(HOSTS_INDEX_KEY) !== null || storage.getItem(LEGACY_HOSTS_KEY) !== null
  } catch {
    return false
  }

  const hasRemoteInView = Boolean(viewRaw && viewRaw.includes('kettu-host:'))
  if (!hasHostCache && !hasRemoteInView && !priorPending && !completed) return false

  const parsedView = parseJson(viewRaw)
  const viewObj =
    parsedView && typeof parsedView === 'object' && !Array.isArray(parsedView)
      ? (parsedView as Record<string, unknown>)
      : null

  const index = buildOwnershipIndex(storage, viewObj, priorPending, true)
  const pending: Record<string, string> = priorPending ? { ...priorPending.inferred } : {}
  // Drop any ID proven local in the layout.
  for (const localId of index.seenLocal) delete pending[localId]

  try {
    const copies = readCopies(storage, index)
    if (completed) {
      // An earlier migration may have marked a failed draft copy complete. Probe
      // local ownership before repairing it, without replaying layout or stash changes.
      for (const key of Object.keys(copies)) {
        const source = draftSource(key)
        if (!source) continue
        const host = inferredRemoteHost(index, source.id)
        if (host) pending[source.id] = host
      }
      if (Object.keys(pending).length === 0) return false
      savePending(storage, pending)
      return true
    }
    copyPrefixedKeysPhase1(storage, index, pending, copies)
  } catch {
    return false
  }
  if (viewObj) migrateViewStoragePhase1(storage, viewObj, index, pending)
  copyBrowserPagesPhase1(storage, index, pending)
  copyPromptStashPhase1(storage, (id) => inferredRemoteHost(index, id), pending)
  if (unsavedGuards.get(storage)?.size) return false

  try {
    if (Object.keys(pending).length > 0) {
      savePending(storage, pending)
    } else {
      storage.removeItem(SESSION_STORAGE_MIGRATION_PENDING_KEY)
      storage.setItem(SESSION_STORAGE_MIGRATION_KEY, '1')
    }
  } catch {
    // Ignore storage write failures.
  }
  return true
}

/** Old Bot chats were not in the persisted session list. Wait for their host's
 * own chat list, even if the initial migration already finished. */
export function hasUnresolvedDrafts(storage: Storage): boolean {
  const copies = draftCopies.get(storage)
  return !copies || Object.keys(copies).length > 0
}

/** Whether Phase 2 cleanup is still pending for `storage` (defaults to `localStorage`). */
export function hasPendingSessionStorageMigration(storage?: Storage): boolean {
  const target = storage ?? defaultLocalStorage()
  if (!target) return false
  try {
    return target.getItem(SESSION_STORAGE_MIGRATION_PENDING_KEY) !== null
  } catch {
    return false
  }
}

// Only a confirmed remote copy can own the old request. Match new sends by the full draft
// key, just as for a fresh send. toHost strips that key back to the bare scope for checkSend.
// Keep both drafts if a restart copied a later local send or the attachments disagree.
function scopePendingSend(
  storage: Storage,
  raw: string,
  bareId: string,
  hostId: string,
): string | null {
  if (!raw.startsWith('{') || !isPlainSessionKey(bareId)) return raw
  const draft = parseJson(raw) as {
    text?: unknown
    attachments?: unknown
    pendingSend?: unknown
  } | null
  if (
    typeof draft?.text !== 'string' ||
    !Array.isArray(draft.attachments) ||
    !isPendingSend(draft.pendingSend) ||
    draft.pendingSend.scope !== bareId
  ) {
    return raw
  }
  if (
    storage.getItem(UNASSIGNED_SEND_PREFIX + bareId) !== draft.pendingSend.requestId ||
    draft.attachments.some((item) => !isSavedAttachment(item) || item.hostId !== hostId)
  ) {
    return null
  }
  draft.pendingSend.scope = sessionKey(hostId, bareId)
  const marker = MIGRATED_SEND_PREFIX + draft.pendingSend.scope
  storage.setItem(marker, draft.pendingSend.requestId)
  if (storage.getItem(marker) !== draft.pendingSend.requestId) {
    throw new Error('Migrated send not saved')
  }
  return JSON.stringify(draft)
}

function cleanupPrefixedKeysPhase2(
  storage: Storage,
  remoteOnly: ReadonlyMap<string, string>,
  deferred: Record<string, string>,
  restored: string[],
  live?: LiveOwnership,
): void {
  const copies = readCopies(storage)
  for (const [bareId, hostId] of remoteOnly) {
    const scopedId = sessionKey(hostId, bareId)
    for (const prefix of draftPrefixes) {
      const bareKey = prefix + bareId
      const scopedKey = prefix + scopedId
      try {
        const original = storage.getItem(bareKey)
        const stored = storage.getItem(scopedKey)
        const stamp = copies[bareKey]
        // Finish releasing this migration's guard only while its owner is still
        // pending. Later conflicts can intentionally guard the same request.
        if (original === null && stored && prefix === DRAFT_PREFIX) {
          const send = (parseJson(stored) as { pendingSend?: unknown } | null)?.pendingSend
          if (
            isPendingSend(send) &&
            send.scope === scopedId &&
            storage.getItem(MIGRATED_SEND_PREFIX + scopedId) === send.requestId &&
            storage.getItem(UNASSIGNED_SEND_PREFIX + bareId) === send.requestId
          ) {
            storage.removeItem(UNASSIGNED_SEND_PREFIX + bareId)
          }
        }
        if (original === null || (stamp && fingerprint(original) !== stamp)) {
          delete copies[bareKey]
          continue
        }
        if (stored === null && !stamp) continue
        if (stored === null && prefix === DRAFT_PREFIX) {
          const draft = parseJson(original) as { attachments?: unknown } | null
          if (
            live?.canRestoreDraft?.(scopedId) === false ||
            (Array.isArray(draft?.attachments) &&
              draft.attachments.some((file) => !isSavedAttachment(file) || file.hostId !== hostId))
          ) {
            delete copies[bareKey]
            continue
          }
        }
        if (stamp && prefix === DRAFT_PREFIX && !guardDraftSend(storage, bareId, original)) {
          delete copies[bareKey]
          continue
        }
        // A restart can find the pending send already scoped but not yet cleaned up.
        if (
          stored !== null &&
          stored !== original &&
          !storage.getItem(MIGRATED_SEND_PREFIX + scopedId)
        ) {
          if (stamp) deferred[bareId] = hostId
          continue
        }
        const copy =
          prefix === DRAFT_PREFIX ? scopePendingSend(storage, original, bareId, hostId) : original
        if (copy === null || (stored !== null && stored !== original && stored !== copy)) {
          delete copies[bareKey]
          continue
        }
        if (stored !== copy) storage.setItem(scopedKey, copy)
        if (storage.getItem(scopedKey) !== copy || storage.getItem(bareKey) !== original) {
          deferred[bareId] = hostId
          continue
        }
        delete copies[bareKey]
        storage.removeItem(bareKey)
        if (copy !== original) storage.removeItem(UNASSIGNED_SEND_PREFIX + bareId)
        if (prefix === DRAFT_PREFIX && stored === null) restored.push(scopedId)
      } catch {
        deferred[bareId] = hostId
      }
    }
  }
  saveCopies(storage, copies)
}

function cleanupBrowserPagesPhase2(
  storage: Storage,
  remoteOnly: ReadonlyMap<string, string>,
): void {
  const parsed = parseJson(storage.getItem(BROWSER_PAGES_KEY))
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return
  const record = parsed as Record<string, unknown>
  let changed = false
  for (const [bareId, hostId] of remoteOnly) {
    const scopedId = sessionKey(hostId, bareId)
    if (bareId in record && scopedId in record) {
      delete record[bareId]
      changed = true
    }
  }
  if (changed) {
    try {
      storage.setItem(BROWSER_PAGES_KEY, JSON.stringify(record))
    } catch {
      // Ignore quota errors.
    }
  }
}

function cleanupPromptStashPhase2(
  storage: Storage,
  deferred: Record<string, string>,
  remoteOnly: ReadonlyMap<string, string>,
): boolean {
  // A stash write during the local lookup can trim copies at the regular item limit.
  // Refill missing copies and verify the persisted rows, including their contents, before removal.
  const pending: Record<string, string> = {}
  copyPromptStashPhase1(storage, (id) => remoteOnly.get(id) ?? null, pending)
  const parsed = parseJson(storage.getItem(PROMPT_STASH_KEY))
  const items = (parsed as { items?: unknown } | null)?.items
  if (!Array.isArray(items)) {
    Object.assign(deferred, pending)
    return false
  }

  const copies = new Map(items.map((item) => [item?.id, item]))
  const nextItems = items.filter((item) => {
    const scope = item?.scopeKey
    if (typeof scope !== 'string' || typeof item.id !== 'string') return true
    const sub = scope.startsWith(STASH_SUB_PREFIX)
    const bare = sub ? scope.slice(STASH_SUB_PREFIX.length) : scope
    const host = remoteOnly.get(bare)
    if (!host) return true
    const id = migratedStashCopyId(host, item.id)
    const scopeKey = (sub ? STASH_SUB_PREFIX : '') + sessionKey(host, bare)
    if (JSON.stringify(copies.get(id)) === JSON.stringify({ ...item, id, scopeKey })) return false
    deferred[bare] = host
    return true
  })

  if (nextItems.length === items.length) return false
  try {
    storage.setItem(PROMPT_STASH_KEY, JSON.stringify({ ...(parsed as object), items: nextItems }))
    return true
  } catch {
    Object.assign(deferred, pending)
    return false
  }
}

function cleanupViewStoragePhase2(
  storage: Storage,
  remoteOnly: ReadonlyMap<string, string>,
): { from: string; to: string } | null {
  const parsed = parseJson(storage.getItem(VIEW_KEY))
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null
  const viewObj = parsed as Record<string, unknown>
  let changed = false
  let migratedLastSessionId: { from: string; to: string } | null = null

  if (typeof viewObj.lastSessionId === 'string') {
    const hostId = remoteOnly.get(viewObj.lastSessionId)
    if (hostId !== undefined) {
      const to = sessionKey(hostId, viewObj.lastSessionId)
      migratedLastSessionId = { from: viewObj.lastSessionId, to }
      viewObj.lastSessionId = to
      changed = true
    }
  }

  for (const field of VIEW_ARRAY_FIELDS) {
    const arr = viewObj[field]
    if (!Array.isArray(arr)) continue
    const set = new Set(arr.filter((item): item is string => typeof item === 'string'))
    const next = arr.filter((item) => {
      if (typeof item !== 'string') return true
      const hostId = remoteOnly.get(item)
      if (!hostId) return true
      return !set.has(sessionKey(hostId, item))
    })
    if (next.length !== arr.length) {
      viewObj[field] = next
      changed = true
    }
  }

  for (const field of [...VIEW_MAP_FIELDS, 'sideDocs'] as const) {
    const obj = viewObj[field]
    if (typeof obj !== 'object' || obj === null || Array.isArray(obj)) continue
    const record = obj as Record<string, unknown>
    for (const [bareId, hostId] of remoteOnly) {
      const scopedId = sessionKey(hostId, bareId)
      if (bareId in record && scopedId in record) {
        delete record[bareId]
        changed = true
      }
    }
  }

  if (changed) {
    try {
      storage.setItem(VIEW_KEY, JSON.stringify(viewObj))
    } catch {
      return null
    }
  }
  return migratedLastSessionId
}

/**
 * Phase 2: runs after this computer's session list finishes loading.
 * - During launch, leave unrelated IDs pending for the background pass.
 * - Bare IDs owned by this computer (active in `localSessionIds`, or confirmed via
 *   `checkLocalSession`) keep all of their bare local data untouched.
 * - Bare IDs confirmed absent from this computer have their obsolete bare keys removed and any
 *   matching bare `lastSessionId` updated to its host-scoped key.
 * - Writes `session-keys-migrated:v1 = '1'` only once every pending bare ID is resolved.
 */
export async function finalizeSessionStorageMigration(
  storage: Storage,
  localSessionIds: ReadonlySet<string>,
  checkLocalSession?: (bareId: string) => Promise<boolean | null>,
  readLive?: () => LiveOwnership | null,
  launchIds?: ReadonlySet<string>,
): Promise<FinalizeSessionStorageMigrationResult> {
  const restoredDrafts: string[] = []
  const noop: FinalizeSessionStorageMigrationResult = {
    finalized: false,
    restoredDrafts,
    changedPromptStash: false,
    migratedLastSessionId: null,
  }
  let completed: boolean
  const pending = readPending(storage)
  const inferred = { ...pending?.inferred }
  try {
    completed = storage.getItem(SESSION_STORAGE_MIGRATION_KEY) === '1'
    const chats = hasUnresolvedDrafts(storage) ? readLive?.()?.botSessions : undefined
    if (chats && [...chats].some((id) => hostOfSessionKey(id) !== null)) {
      const copies = readCopies(storage)
      for (const scoped of chats) {
        const host = hostOfSessionKey(scoped)
        const id = rawSessionId(scoped)
        if (!host || !copies[DRAFT_PREFIX + id] || id in inferred || chats.has(id)) continue
        if (!hasOtherSessionOwner(id, host)) inferred[id] = host
      }
    }
  } catch {
    return noop
  }

  const entries = Object.entries(inferred)
  if (!entries.length) return noop
  const needed = (id: string, host: string) =>
    !launchIds || launchIds.has(id) || launchIds.has(sessionKey(host, id))
  if (launchIds && !entries.some(([id, host]) => needed(id, host))) return noop
  const remoteOnly = new Map<string, string>()
  const deferred: Record<string, string> = {}

  for (const [bareId, hostId] of entries) {
    if (!needed(bareId, hostId)) {
      deferred[bareId] = hostId
      continue
    }
    if (localSessionIds.has(bareId)) continue
    if (checkLocalSession) {
      let existsLocally: boolean | null
      try {
        existsLocally = await checkLocalSession(bareId)
      } catch {
        existsLocally = null
      }
      if (existsLocally === true) continue
      if (existsLocally !== false) {
        deferred[bareId] = hostId
        continue
      }
    }
    remoteOnly.set(bareId, hostId)
  }

  let changedPromptStash = false
  let migratedLastSessionId: { from: string; to: string } | null = null
  if (remoteOnly.size > 0) {
    // A session can arrive before its cache is flushed, including during a later probe.
    // Take one fresh snapshot after the last await, before binding or deleting anything.
    const live = readLive?.()
    if (live === null) return noop
    let owners: OwnershipIndex
    try {
      owners = currentOwnership(storage, live)
    } catch {
      return noop
    }
    for (const [bareId, hostId] of remoteOnly) {
      const scoped = sessionKey(hostId, bareId)
      const botChat = live?.botSessions?.has(scoped)
      // The candidate itself may only exist in layout or have left the live list.
      if (
        inferredRemoteHost(owners, bareId) !== hostId ||
        hasOtherSessionOwner(bareId, hostId) ||
        (!pending?.inferred[bareId] && !botChat) ||
        ((live?.byId[scoped] || botChat) && live?.resolveSessionHost(bareId) !== hostId)
      ) {
        if (
          !owners.seenLocal.has(bareId) &&
          !owners.remoteByBareId.has(bareId) &&
          draftPrefixes.some((prefix) => draftCopies.get(storage)?.[prefix + bareId])
        ) {
          deferred[bareId] = hostId
        }
        remoteOnly.delete(bareId)
      }
    }
    try {
      cleanupPrefixedKeysPhase2(storage, remoteOnly, deferred, restoredDrafts, live)
    } catch {
      return noop
    }
    if (!completed && pending) {
      for (const id of remoteOnly.keys()) {
        if (!pending.inferred[id]) remoteOnly.delete(id)
      }
      cleanupBrowserPagesPhase2(storage, remoteOnly)
      changedPromptStash = cleanupPromptStashPhase2(storage, deferred, remoteOnly)
      migratedLastSessionId = cleanupViewStoragePhase2(storage, remoteOnly)
    }
  }

  const allResolved = Object.keys(deferred).length === 0
  try {
    // A late Bot match must be checked again against the next live list. Never
    // turn an inconclusive match into permission to copy at the next startup.
    for (const id of Object.keys(deferred)) {
      if (!pending?.inferred[id]) delete deferred[id]
    }
    if (Object.keys(deferred).length) {
      savePending(storage, deferred)
    } else if (pending || allResolved) {
      storage.removeItem(SESSION_STORAGE_MIGRATION_PENDING_KEY)
      storage.setItem(SESSION_STORAGE_MIGRATION_KEY, '1')
    }
  } catch {
    return { finalized: false, changedPromptStash, migratedLastSessionId, restoredDrafts }
  }
  return { finalized: allResolved, changedPromptStash, migratedLastSessionId, restoredDrafts }
}

function defaultLocalStorage(): Storage | null {
  try {
    return typeof localStorage !== 'undefined' ? localStorage : null
  } catch {
    return null
  }
}

/** Ensures `localStorage` has run Phase 1 migration once for the current `Storage` instance. */
export function ensureSessionStorageMigrated(): void {
  const storage = defaultLocalStorage()
  if (!storage || migratedStorages.has(storage)) return
  migratedStorages.add(storage)
  migrateSessionStorage(storage)
}
