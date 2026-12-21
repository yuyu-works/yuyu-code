import type { TFunction } from 'i18next'
import { foldedBytes } from '@shared/model-requests'
import { bytes } from '@renderer/lib/format'

/** The records as JSON, folded strings written as how much they hold. */
function rawText(records: unknown[], folded: (n: number) => string): string {
  return JSON.stringify(
    records,
    (_key, value: unknown) => {
      const n = foldedBytes(value)
      return n === null ? value : folded(n)
    },
    2,
  )
}

/** Serializes request records to JSON with localized byte-count placeholders for folded strings. */
export function formatRawJson(records: unknown[], t: TFunction<'requests'>): string {
  return rawText(records, (n) => t('detail.folded', { size: bytes(n) }))
}
