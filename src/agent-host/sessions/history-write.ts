import { createHash } from 'node:crypto'
import { threadFromSnapshot, type ThreadEntry } from '@shared/thread'
import type { MapperEffect } from '../session-updates'
import {
  storedSession,
  type ThreadWrite,
  type PositionedEntry,
  type StoredBlob,
} from '../threads/model'
import type { SessionManagerDeps } from './deps'
import { isSyntheticOnlyConfig } from './config-values'
import { idNumber } from './fork'
import type { Live } from './live'
import { prepareEntryImagesForWrite } from './stored-entries'

type Image = Extract<MapperEffect, { kind: 'replayImage' }>

export function replayImage(
  image: Image,
  entry: ThreadEntry | undefined,
  blobs: Map<string, StoredBlob>,
) {
  if (entry?.kind !== 'user') return null
  const data = Buffer.from(image.data, 'base64')
  const hash = createHash('sha256').update(data).digest('hex')
  let found = false
  const content = entry.content.map((part): (typeof entry.content)[number] => {
    if (
      part.type !== 'ref' ||
      part.ref.kind !== 'attachment' ||
      part.ref.attachment.id !== image.attachmentId
    )
      return part
    found = true
    return {
      type: 'ref',
      ref: { kind: 'attachment', attachment: { ...part.ref.attachment, blob: hash } },
    }
  })
  if (!found) return null
  blobs.set(hash, { hash, mime: image.mimeType, data: new Uint8Array(data) })
  return content
}

/** Do not route this write through the checkpoint retry queue. A failed candidate is discarded. */
export async function commitHistory(
  live: Live,
  deps: SessionManagerDeps,
  entries: ThreadEntry[],
  images: Image[],
): Promise<boolean> {
  const { agentId, acpSessionId } = live.record
  const blobs = new Map<string, StoredBlob>()
  const candidate = threadFromSnapshot({ session: live.thread.session, entries, seq: 0 })
  if (candidate.order.length !== entries.length) return false
  for (const image of images) {
    if (live.positions.has(image.entryId)) continue
    const entry = candidate.byId[image.entryId]
    const content = replayImage(image, entry, blobs)
    if (content && entry?.kind === 'user') candidate.byId[entry.id] = { ...entry, content }
  }
  const bytes = [...blobs.values()]
  const positioned = candidate.order.map((id, pos) => ({ pos, entry: candidate.byId[id]! }))
  const inserted = positioned.filter(({ entry }) => !live.positions.has(entry.id))
  for (const item of prepareEntryImagesForWrite(inserted, bytes).entries) {
    positioned[item.pos] = item
  }
  // Appends during the transaction must not reuse a replay-generated id.
  const pending = live.historyWrite
  if (pending) {
    for (const { entry } of inserted)
      pending.counter = Math.max(pending.counter, idNumber(entry.id))
  }
  try {
    await deps.threads!.write(live.id, {
      head: { agentId, acpSessionId },
      entries: positioned,
      blobs: bytes,
      insertOnly: true,
    })
  } catch {
    return false
  }
  // The history reservation still holds. Keep any in-place updates (e.g. a card answered
  // during the write) and publish a single batch without making the entries dirty again.
  const previous = live.thread
  // Retain concurrent appends. Their dirty entries will be checkpointed at the new positions.
  for (const id of previous.order) {
    if (!candidate.byId[id]) candidate.order.push(id)
  }
  live.queue.push({ op: 'thread.reset' })
  live.positions.clear()
  for (const [pos, id] of candidate.order.entries()) {
    const entry = previous.byId[id] ?? candidate.byId[id]!
    candidate.byId[id] = entry
    live.positions.set(id, pos)
    live.counter = Math.max(live.counter, idNumber(id))
    live.queue.push({ op: 'entry.add', entry })
  }
  live.thread = { ...candidate, session: previous.session }
  live.nextPos = candidate.order.length
  live.windowFrom = 0
  live.historyTo = live.nextPos
  live.historyGeneration++
  deps.onThreadHistoryChanged?.(live.id)
  return true
}

export function prepareCheckpoint(
  live: Live,
  deps: SessionManagerDeps,
  replace: boolean,
  final: boolean,
) {
  if (replace || live.cutAt !== null) {
    deps.onThreadHistoryChanged?.(live.id)
  }
  const rawEntries: PositionedEntry[] = []
  for (const id of replace ? live.thread.order : live.dirty) {
    const entry = live.thread.byId[id]
    const pos = live.positions.get(id)
    if (entry && pos !== undefined) rawEntries.push({ pos, entry })
  }
  const blobs = [...live.blobs.values()]
  // Extract large inline image payloads before writing so multi-MB base64 strings avoid
  // cross-thread copying and can be downgraded to blob refs once persisted.
  const seenImageData = new Map<string, string>()
  const prepared = prepareEntryImagesForWrite(rawEntries, blobs, { seenData: seenImageData })
  const aside =
    replace || live.setAsideDirty
      ? prepareEntryImagesForWrite(live.setAside ?? [], blobs, { seenData: seenImageData })
      : null
  const inboxKeepBlobs =
    replace || aside !== null ? [...(deps.agentInbox?.blobHashesForSession(live.id) ?? [])] : []
  const change: ThreadWrite = {
    head: { agentId: live.record.agentId, acpSessionId: live.record.acpSessionId },
    entries: prepared.entries,
    ...(replace ||
    live.sessionDirty ||
    (final &&
      live.thread.session.config.length > 0 &&
      !isSyntheticOnlyConfig(live.thread.session.config))
      ? { session: storedSession(live.thread.session, live.lastCompletedRequest) }
      : {}),
    ...(replace ? { replace: true } : {}),
    ...(blobs.length > 0 ? { blobs } : {}),
    ...(inboxKeepBlobs.length > 0 ? { keepBlobs: inboxKeepBlobs } : {}),
    ...(!replace && live.cutAt !== null ? { cut: live.cutAt } : {}),
    ...(aside ? { setAside: aside.entries } : {}),
    ...(final ? { checkpoint: true } : {}),
    ...(live.unloadedStored ? { expectEmpty: true } : {}),
  }
  live.dirty = new Set()
  live.sessionDirty = false
  live.rewrite = false
  live.blobs = new Map()
  live.cutAt = null
  live.setAsideDirty = false
  return { change, prepared, aside }
}
