import type { ThreadState } from '@shared/thread'
import { markdownToPlainText } from '../bots/personal-deliverables'

export function messagePreview(message: string, codeLabel: string): string {
  const lines: string[] = []
  let fence = ''
  let afterCode = false
  for (const line of message.split(/\r\n?|\n/)) {
    const trimmed = line.trim()
    if (fence) {
      if (trimmed.startsWith(fence) && /^(`+|~+)$/.test(trimmed)) fence = ''
      continue
    }
    const opening = /^(`{3,}|~{3,})/.exec(trimmed)
    if (opening) {
      fence = opening[0]
      if (!afterCode) lines.push(codeLabel)
      afterCode = true
    } else {
      if (trimmed) afterCode = false
      lines.push(line)
    }
  }
  return markdownToPlainText(lines.join('\n')).trim()
}

export function lastAgentMessageBefore(
  state: ThreadState | null | undefined,
  entryId: string,
): string | null {
  if (!state) return null
  const idx = state.order.indexOf(entryId)
  if (idx < 0) return null
  const start = idx - 1
  for (let i = start; i >= 0; i--) {
    const id = state.order[i]!
    const entry = state.byId[id]
    if (!entry) continue
    if (entry.kind === 'user' && !entry.approval && !entry.kettu) break
    if (entry.kind === 'agent') {
      const text = entry.markdown.trim()
      if (text) return text
    }
  }
  return null
}
