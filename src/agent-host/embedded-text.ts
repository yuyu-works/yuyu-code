import type { PromptBlock } from './connection'

// A text resource carries no name. Keep it in a fragment for agents that take the URI
// directly, separate from both the file path and the copy's address in the thread.
const NAME_FRAGMENT = '#name/'

function uploadLabel(name: string): string | null {
  const leaf = name.split(/[\\/]/).pop()!
  const label = leaf
    .replace(/^\s*[a-z]:/i, '')
    .replace(/[\p{Cc}\p{Cs}\p{Bidi_Control}\p{Zl}\p{Zp}<>"[\]`]/gu, '_')
    .trim()
  return !label || label === '.' || label === '..' ? null : label
}

export function uploadedTextUri(uri: string, name: string, mimeType: string): string {
  // Long pastes use the same byte upload as files, with a generated, localized label.
  if (mimeType === 'text/plain' && /^(?:Pasted text|粘贴的文本) \d+$/.test(name)) return uri
  const label = uploadLabel(name)
  return label ? uri + NAME_FRAGMENT + encodeURIComponent(label) : uri
}

/** Native prompt formats can label the attachment and keep the original URI for replay. */
export function embeddedTextRef(
  resource: Extract<PromptBlock, { type: 'resource' }>['resource'],
  format: 'link' | 'file',
): { uri: string; name: string | null } {
  const { uri } = resource
  const at = 'text' in resource && uri.startsWith('file:') ? uri.indexOf(NAME_FRAGMENT) : -1
  if (at < 0) return { uri, name: null }
  const file = uri.slice(0, at)
  try {
    const name = uploadLabel(decodeURIComponent(uri.slice(at + NAME_FRAGMENT.length)))
    // Replayed Markdown links decode their label once. Keep literal escapes literal.
    const escape = format === 'link' && name && /%[a-f\d]{2}/i.test(name)
    return { uri: file, name: escape ? name.replaceAll('%', '%25') : name }
  } catch {
    return { uri: file, name: null }
  }
}
