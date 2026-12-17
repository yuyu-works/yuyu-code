import type { UpdateState } from '../updates'

export function updatePreferenceAccess({
  disabledByBuild,
  updatable,
  statusKind,
}: {
  disabledByBuild: boolean
  updatable: boolean | null
  statusKind: UpdateState['kind'] | null
}) {
  // Native plugins and both agent and provider catalogs still use the download source.
  const source = updatable !== false && (disabledByBuild || statusKind !== 'off')
  return { source, releases: source && !disabledByBuild }
}
