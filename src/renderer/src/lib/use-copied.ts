import { useCallback } from 'react'
import { copyOrTell } from './clipboard'
import { useTimedValue } from './use-timed-value'

/** Copies text, and says for a moment that it did. */
export function useCopied(durationMs = 1500): [copied: boolean, copy: (text: string) => void] {
  const [copied, setCopied] = useTimedValue(false, durationMs)
  const copy = useCallback(
    (text: string) => void copyOrTell(text, () => setCopied(true)),
    [setCopied],
  )
  return [copied, copy]
}
