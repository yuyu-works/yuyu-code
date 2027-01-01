export interface OpenCodeCachedEntry {
  providerKey: string
  config: Record<string, unknown>
}

function sortRecordKeys<T>(record: Readonly<Record<string, T>>): Record<string, T> {
  const sorted: Record<string, T> = {}
  for (const key of Object.keys(record).sort()) {
    sorted[key] = record[key]!
  }
  return sorted
}

export function canonicalizeOpenCodeEntry(entry: OpenCodeCachedEntry): OpenCodeCachedEntry {
  const models =
    typeof entry.config.models === 'object' && entry.config.models !== null
      ? sortRecordKeys(entry.config.models as Record<string, unknown>)
      : entry.config.models
  return {
    providerKey: entry.providerKey,
    config: {
      ...entry.config,
      models,
    },
  }
}

export function sortOpenCodeEntries(
  entries: readonly OpenCodeCachedEntry[],
): OpenCodeCachedEntry[] {
  return [...entries].sort((a, b) =>
    a.providerKey < b.providerKey ? -1 : a.providerKey > b.providerKey ? 1 : 0,
  )
}
