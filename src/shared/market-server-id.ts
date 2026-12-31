const LOCAL_BUNDLE_ID = /^local-mcpb:[a-z0-9][a-z0-9._-]{0,63}$/
const MANUAL_ID = /^manual:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/

export function isLocalBundleId(id: unknown): boolean {
  return typeof id === 'string' && LOCAL_BUNDLE_ID.test(id)
}

export function isManualServerId(id: string): boolean {
  return MANUAL_ID.test(id) || isLocalBundleId(id)
}

/** Older clients sent local bundles as registry entries. Keep their names private. */
export function marketServerSource(id: unknown, source: unknown): unknown {
  return source === 'registry' && isLocalBundleId(id) ? 'manual' : source
}
