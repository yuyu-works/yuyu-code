import { useLayoutEffect, useState } from 'react'
import type { useTranslation } from 'react-i18next'
import { jsonText } from '@shared/json-text'
import { foldedBytes } from '@shared/model-requests'
import { runSliced } from '@shared/time-slices'
import { bytes } from '@renderer/lib/format'

/**
 * The records as JSON, folded strings written as how much they hold. Long ones are written over a
 * few frames; until then it is the text of the records before them, or null.
 */
export function useRawText(
  records: unknown[] | null,
  t: ReturnType<typeof useTranslation<'requests'>>['t'],
): string | null {
  const [text, setText] = useState<string | null>(null)
  useLayoutEffect(() => {
    if (!records) return
    const folded = (value: object): string | null => {
      const n = foldedBytes(value)
      return n === null ? null : t('detail.folded', { size: bytes(n) })
    }
    return runSliced(jsonText(records, folded), setText)
  }, [records, t])
  return text
}
