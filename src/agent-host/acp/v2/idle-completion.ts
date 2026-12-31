import { IdleStateUpdate } from '@agentclientprotocol/sdk/experimental/v2/unstable'

function canonicalizeJson(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map((item) => canonicalizeJson(item))
  }
  if (value !== null && typeof value === 'object') {
    const out: Record<string, unknown> = {}
    const record = value as Record<string, unknown>
    for (const key of Object.keys(record).sort()) {
      const entry = record[key]
      if (entry === undefined) continue
      out[key] = canonicalizeJson(entry)
    }
    return out
  }
  return value
}

/**
 * Canonical completion signature for an `idle` `state_update` (excluding `background`),
 * used to distinguish idempotent repeated pre-prompt idle snapshots from fresh completions.
 */
export function idleCompletionSignature(
  update: IdleStateUpdate & { state: 'idle' },
): string | null {
  if (update.stopReason == null || IdleStateUpdate.isNone(update)) return null
  const normalized: Record<string, unknown> = {}
  const record = update as Record<string, unknown>
  for (const key of Object.keys(record).sort()) {
    if (key === 'sessionUpdate' || key === 'state' || key === 'background') continue
    const value = record[key]
    if (value === undefined) continue
    if ((key === 'usage' || key === '_meta') && value === null) continue
    if (key === 'usage' && typeof value === 'object') {
      const usage: Record<string, unknown> = {}
      const usageRecord = value as Record<string, unknown>
      for (const usageKey of Object.keys(usageRecord).sort()) {
        const usageValue = usageRecord[usageKey]
        if (usageValue === undefined || usageValue === null) continue
        usage[usageKey] = canonicalizeJson(usageValue)
      }
      if (Object.keys(usage).length > 0) normalized.usage = usage
      continue
    }
    normalized[key] = canonicalizeJson(value)
  }
  return JSON.stringify(normalized)
}
