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
