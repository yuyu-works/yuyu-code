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

// Echoes only replace rows on screen. Only a reply or receipt can confirm delivery.
export interface SendPoint {
  /** Entries already present at dispatch or used by another send while this one waited. */
  seen: Set<string>
  /** A page above this entry predates the send. */
  after: string | undefined
  /** Local windows send unmarked entries. Remote clients may not know their own id yet. */
  deviceId: string | null | undefined
}

export function matchesSend(
  point: SendPoint,
  content: readonly UserContent[],
  entry: Extract<ThreadEntry, { kind: 'user' }>,
): boolean {
  if (entry.from || entry.approval || entry.kettu || point.seen.has(entry.id)) return false
  if (point.deviceId === null ? entry.device : !entry.device) return false
  if (point.deviceId && entry.device?.id !== point.deviceId) return false
  return sameContent(content, entry.content)
}

export function echoOf(
  state: ThreadState,
  point: SendPoint,
  content: readonly UserContent[],
  taken: ReadonlySet<string>,
  added?: ReadonlyMap<string, Extract<ThreadEntry, { kind: 'user' }>>,
): string | null {
  // A plugin can rewrite or truncate the entry in the very frame that adds it. Match its
  // original content once and leave the host's final version (or removal) on screen.
  if (added) {
    for (const [id, entry] of added) {
      if (!id || isOptimisticSendingId(id) || taken.has(id)) continue
      if (matchesSend(point, content, entry)) return id
    }
  }
  for (let i = state.order.length - 1; i >= 0; i--) {
    const id = state.order[i]!
    if (id === point.after) break
    if (taken.has(id) || added?.has(id)) continue
    const entry = state.byId[id]
    if (entry?.kind !== 'user' || isOptimisticSendingId(id)) continue
    if (matchesSend(point, content, entry)) return id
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
