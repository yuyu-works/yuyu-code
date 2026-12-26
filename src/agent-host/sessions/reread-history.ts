import {
  applyPatchInPlace,
  threadEntries,
  threadFromSnapshot,
  type ThreadEntry,
} from '@shared/thread'
import { isOwn } from '../artifacts/entries'
import type { SessionTarget } from '../connection'
import { HostError } from '../errors'
import { t } from '../i18n'
import { samePath } from '../paths'
import { newTurnScope, type MapperEffect } from '../session-updates'
import type { SessionRecord } from '../storage'
import { originText, restoredOrigins, type StoredOrigin } from '../threads/origins'
import type { SessionManagerDeps } from './deps'
import { carriedBoundaryIndex } from './fork'
import type { Live } from './live'
import { workDir } from './worktree-records'

const busy = (): HostError => new HostError('busy', t('session.reloadBusy'))
const unavailable = (): HostError => new HostError('unavailable', t('session.reloadFailed'))
const held = (): HostError => new HostError('busy', t('session.reloadHeld'))

export function checkHistoryQueue(record: SessionRecord, live?: Live): void {
  if (
    (live?.thread.session.queue ?? record.queue)?.length ||
    (live?.pendingInterSession ?? record.pendingInterSession)?.length
  ) {
    throw new HostError('busy', t('session.reloadQueued'))
  }
}

type Image = Extract<MapperEffect, { kind: 'replayImage' }>

interface HistoryHost {
  deps: SessionManagerDeps
  idle(): boolean
  replace(entries: ThreadEntry[], images: Image[]): Promise<boolean>
}

/** Only publish a complete, nonempty read of the same idle session and transcript. */
export async function rereadHistory(
  live: Live,
  host: HistoryHost,
  origins: readonly StoredOrigin[],
): Promise<void> {
  const { record } = live
  const { agentId, acpSessionId, configDir } = record
  const { outside, agents, platform } = host.deps
  if (!outside || !host.deps.threads || record.origin !== 'user' || !acpSessionId) {
    throw new HostError('restricted', t('session.reloadUnsupported'))
  }
  const cwd = workDir(record)
  const check = (): void => {
    checkHistoryQueue(record, live)
    if (live.thread.session.heldOutside) throw held()
    if (
      !host.idle() ||
      !live.saved ||
      live.partial ||
      live.prepared ||
      live.applyingPendingSwitch ||
      record.rewound ||
      record.agentId !== agentId ||
      record.acpSessionId !== acpSessionId ||
      record.configDir !== configDir ||
      workDir(record) !== cwd
    )
      throw busy()
  }
  const inspect = async () => {
    check()
    const holder = await outside.holder(agentId, acpSessionId, configDir ?? null)
    if (holder) throw held()
    return outside.tail(agentId, cwd, acpSessionId, configDir ?? null)
  }

  // A normal load can renew a missing session or change its provider. A read must do neither.
  let thread = threadFromSnapshot({ session: live.thread.session, entries: [], seq: 0 })
  const images: Image[] = []
  const scope = newTurnScope()
  const target: Pick<SessionTarget, 'context' | 'apply'> = {
    context: () => ({
      ...live.target.context(),
      thread,
      scope,
      hasEntry: (id) => id in thread.byId,
      replaying: true,
    }),
    apply: ({ patches, effects }) => {
      for (const patch of patches) thread = applyPatchInPlace(thread, patch)
      for (const effect of effects) if (effect.kind === 'replayImage') images.push(effect)
    },
  }
  try {
    const before = await inspect()
    const { connection, init } = await agents.ensureReady(agentId)
    if (!init.capabilities.loadSession || !connection.replayHistory) {
      throw new HostError('restricted', t('session.reloadUnsupported'))
    }
    const running = agents.runningConfig(agentId)
    const folder = configDir ?? agents.environmentConfig(agentId)
    if (running && folder && !samePath(folder, running.folder, platform)) {
      throw new HostError('restricted', t('session.otherConfigFolder', { path: folder }))
    }
    check()
    await connection.replayHistory(acpSessionId, cwd, target, {
      ...(record.imported && record.scratch ? { searchAllProjects: true } : {}),
      ...(record.branchLeafId !== undefined ? { branchLeafId: record.branchLeafId } : {}),
    })
    const tail = await inspect()
    if (before?.uuid !== tail?.uuid || before?.updatedAt !== tail?.updatedAt) throw held()
    check()
    if (connection.isClosed || agents.runtime(agentId)?.connection !== connection) throw busy()
    const native = threadEntries(thread)
    const entries = withLocalHistory(live, native, origins, images)
    if (!(await host.replace(entries, images))) {
      throw new HostError('unavailable', t('session.reloadSaveFailed'))
    }
    if (tail) record.outsideTail = tail.uuid
  } catch (error) {
    if (error instanceof HostError) throw error
    if (error instanceof Error && error.message === t('codex.heldElsewhere')) throw held()
    throw unavailable()
  }
}

/** A local id can differ from the one the native reader assigns to the same message. */
function messageKey(entry: ThreadEntry): string | null {
  if (entry.kind === 'user' && !entry.shown) return 'user:' + originText(entry.content)
  if (entry.kind === 'agent') return 'agent:' + entry.markdown
  return null
}

function withLocalHistory(
  live: Live,
  native: ThreadEntry[],
  origins: readonly StoredOrigin[],
  images: Image[],
): ThreadEntry[] {
  const saved = threadEntries(live.thread)
  const boundary = carriedBoundaryIndex(live.thread, live.record)
  const prefix = saved.slice(0, boundary + 1)
  const earlier = new Set(prefix.map((entry) => entry.id))
  // Returning to a previous agent can bring back its earlier part of the conversation too.
  const replay = native.slice(native.findLastIndex((entry) => earlier.has(entry.id)) + 1)
  if (!replay.some((entry) => entry.kind === 'user' || entry.kind === 'agent')) {
    throw unavailable()
  }
  // The Claude SDK can return only the suffix following a compaction.
  const first = replay[0]!
  if (first.kind === 'user' && first.agentRef) {
    const start = saved.findIndex(
      (entry) =>
        entry.kind === 'user' &&
        (entry.id === first.id || (entry.agentRef && entry.agentRef === first.agentRef)),
    )
    if (start > prefix.length) {
      for (const entry of saved.slice(prefix.length, start)) prefix.push(entry)
    }
  }
  const index = new Map<string, number>()
  const messages = new Map<string, number[]>()
  for (let i = replay.length - 1; i >= 0; i--) {
    const entry = replay[i]!
    index.set(entry.id, i)
    const key = messageKey(entry)
    if (key === null) continue
    const positions = messages.get(key) ?? []
    positions.push(i)
    messages.set(key, positions)
  }

  // Keep the positions of cards relative to matched messages even if entire turns were missing.
  const after = new Map<number, ThreadEntry[]>()
  const localIds = new Map<string, string>()
  let cursor = -1
  const keep = (entry: ThreadEntry): void => {
    const group = after.get(cursor) ?? []
    group.push(entry)
    after.set(cursor, group)
  }
  for (const old of saved.slice(prefix.length)) {
    if (isOwn(old) || old.kind === 'subagent' || old.kind === 'session_message') {
      if (!index.has(old.id)) keep(old)
      continue
    }
    let pos = index.get(old.id)
    if (pos === undefined && old.kind === 'user' && old.agentRef) {
      pos = index.get(`m:${old.agentRef}`)
    }
    if (pos === undefined) {
      const key = messageKey(old)
      const positions = key === null ? undefined : messages.get(key)
      while (positions?.length && positions.at(-1)! <= cursor) positions.pop()
      pos = positions?.pop()
    }
    if (pos === undefined || pos <= cursor) {
      // Native histories may omit an entire attachment-only message or an earlier compacted turn.
      if (
        (old.kind === 'user' && old.content.some((part) => part.type === 'ref')) ||
        (old.kind === 'agent' && old.attachments.length)
      ) {
        keep(old)
      }
      continue
    }
    cursor = pos
    const entry = replay[pos]!
    if (old.kind === 'user' && entry.kind === 'user') {
      // Retain local attachment references, original prompt ids and message provenance.
      const content = old.content.some((part) => part.type === 'ref') ? old.content : entry.content
      replay[pos] = { ...old, content, ...(entry.agentRef ? { agentRef: entry.agentRef } : {}) }
      if (old.id !== entry.id) localIds.set(entry.id, old.id)
    } else if (old.kind === 'agent' && entry.kind === 'agent' && old.attachments.length) {
      replay[pos] = { ...entry, attachments: old.attachments }
    }
  }
  for (const image of images) image.entryId = localIds.get(image.entryId) ?? image.entryId
  const restored = restoredOrigins(replay, origins)
  const entries = prefix.concat(after.get(-1) ?? [])
  for (const [pos, entry] of replay.entries()) {
    const origin = restored.get(entry.id)
    entries.push(origin ? { ...entry, ...origin } : entry)
    for (const kept of after.get(pos) ?? []) entries.push(kept)
  }
  if (new Set(entries.map((entry) => entry.id)).size !== entries.length) throw unavailable()
  return entries
}
