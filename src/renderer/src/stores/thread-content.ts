import {
  isOptimisticSendingId,
  type ContentRef,
  type Patch,
  type SessionStatus,
  type ThreadEntry,
  type ThreadState,
  type UserContent,
} from '@shared/thread'

const textOf = (content: readonly UserContent[]) =>
  content.map((part) => (part.type === 'text' ? part.text : '')).join('')

function refsOf(content: readonly UserContent[]): ContentRef[] {
  const refs: ContentRef[] = []
  for (const part of content) {
    if (part.type === 'ref') refs.push(part.ref)
  }
  return refs
}

function sameRef(a: ContentRef, b: ContentRef): boolean {
  switch (a.kind) {
    case 'attachment':
      if (b.kind !== 'attachment') return false
      if (a.attachment.id && b.attachment.id) return a.attachment.id === b.attachment.id
      return a.attachment.type === b.attachment.type && a.attachment.name === b.attachment.name
    case 'image':
      if (b.kind !== 'image' || a.mimeType !== b.mimeType) return false
      if ('blob' in a && 'blob' in b) return a.blob === b.blob
      if ('data' in a && 'data' in b) return a.data === b.data
      return true
    case 'audio':
      return (
        b.kind === 'audio' && a.mimeType === b.mimeType && a.size === b.size && a.name === b.name
      )
    case 'video':
      return (
        b.kind === 'video' && a.mimeType === b.mimeType && a.size === b.size && a.name === b.name
      )
    case 'link':
      return b.kind === 'link' && a.uri === b.uri && a.name === b.name
    case 'terminal':
      return b.kind === 'terminal' && a.terminalId === b.terminalId
    case 'page':
      return b.kind === 'page' && a.tabId === b.tabId
    case 'device':
      return b.kind === 'device' && a.deviceId === b.deviceId
    case 'plugin':
      return (
        b.kind === 'plugin' &&
        a.pluginId === b.pluginId &&
        a.source === b.source &&
        a.item === b.item
      )
    case 'unsupported':
      return b.kind === 'unsupported' && a.label === b.label
  }
}

/**
 * Whether a host user entry carries the same text and attachment/ref fingerprint as an optimistic
 * send, allowing host-enriched fields such as expanded slash commands, settled attachment metadata,
 * or stored image blobs.
 */
export function sameContent(a: readonly UserContent[], b: readonly UserContent[]): boolean {
  if (textOf(a) !== textOf(b)) return false
  const refsA = refsOf(a)
  const refsB = refsOf(b)
  if (refsA.length !== refsB.length) return false
  return refsA.every((ref, i) => sameRef(ref, refsB[i]!))
}

// Snapshot clock correction ignores small differences, so allow the same drift on echoes.
export const CLOCK_SKEW_MS = 2000

/** What the window already knew when a message went out. */
export interface SendPoint {
  sentAt: number
  after: string | null
  empty: boolean
  seen: ReadonlySet<string>
  /** Local windows send unmarked entries. Remote clients may not know their own id yet. */
  deviceId: string | null | undefined
}

/** A person sent this message from this client, after the message being checked went out. */
export function matchesSend(
  point: SendPoint,
  content: readonly UserContent[],
  entry: Extract<ThreadEntry, { kind: 'user' }>,
  follows: boolean,
): boolean {
  if (entry.from || entry.approval || entry.kettu || point.seen.has(entry.id)) return false
  if (point.deviceId === null ? entry.device : !entry.device) return false
  if (point.deviceId && entry.device?.id !== point.deviceId) return false
  // Without a device id even a new entry after the old tail can predate the send.
  const checkTime = !follows || point.deviceId === undefined
  if (checkTime && (entry.at ?? 0) < point.sentAt - CLOCK_SKEW_MS) return false
  return sameContent(content, entry.content)
}

/** The latest matching host entry that has not already settled another send. */
export function echoOf(
  state: ThreadState,
  point: SendPoint,
  content: readonly UserContent[],
  taken?: ReadonlySet<string>,
): string | null {
  const start = point.after === null ? -1 : state.order.indexOf(point.after)
  for (let i = state.order.length - 1; i > start; i--) {
    const id = state.order[i]!
    const entry = state.byId[id]
    if (entry?.kind !== 'user' || isOptimisticSendingId(id) || taken?.has(id)) continue
    if (matchesSend(point, content, entry, start >= 0 || point.empty)) return id
  }
  return null
}

export function isIdleStatus(status: SessionStatus): boolean {
  return status === 'ready' || status === 'closed'
}

export function hasSuggestionAfter(patches: readonly Patch[], index: number): boolean {
  let latest: string | null | undefined
  for (let i = index + 1; i < patches.length; i++) {
    const patch = patches[i]!
    if (patch.op === 'session.update' && 'suggestion' in patch.changes) {
      latest = patch.changes.suggestion
    }
  }
  return latest != null
}
