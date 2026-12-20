import { stripVTControlCharacters } from 'node:util'
import { CODEX_DEVICE_CODE, CODEX_DEVICE_PAGE, isCodexLoginLink } from '@shared/codex-login'
import type { SignInClient } from '../connection'

/** Wait for a whole line, including the last group of the code and any split ANSI escapes. */
export function codexLoginOutput(device: boolean, client: SignInClient): (chunk: string) => void {
  let pending = ''
  let overflow = false
  let sawVerification = false
  let sent = false
  return (chunk) => {
    if (sent || client.signal.aborted) return
    const lines = (pending + chunk).split('\n')
    const tail = lines.pop()!
    if (overflow && lines.length) {
      lines.shift()
      overflow = false
    }
    overflow ||= tail.length > 8192
    pending = overflow ? '' : tail
    for (const raw of lines) {
      if (raw.length > 8192) continue
      const line = stripVTControlCharacters(raw).trim()
      if (device) {
        if (line === CODEX_DEVICE_PAGE) sawVerification = true
        if (!sawVerification || !CODEX_DEVICE_CODE.test(line)) continue
        client.openLink(CODEX_DEVICE_PAGE, line)
      } else {
        if (!isCodexLoginLink(line)) continue
        client.openLink(line)
      }
      pending = ''
      sent = true
      return
    }
  }
}
