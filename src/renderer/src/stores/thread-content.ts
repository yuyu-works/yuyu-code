import type { ContentRef, Patch, SessionStatus, UserContent } from '@shared/thread'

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
