import type { PluginRefusalCode } from '@shared/plugins'
import { HostError } from '../errors'

// Refusals that say this host cannot run a package, not that the package is broken.
const INCOMPATIBLE: ReadonlySet<PluginRefusalCode> = new Set([
  'app_too_old',
  'app_too_new',
  'api_unsupported',
  'format_unsupported',
  'schema_unsupported',
  'permission_unsupported',
  'value_unsupported',
])

/** Whether an older published version might still fit where this one was refused. */
export function incompatible(error: unknown): boolean {
  if (!(error instanceof HostError)) return false
  const refused = (error.data as { refused?: unknown } | undefined)?.refused
  return INCOMPATIBLE.has(refused as PluginRefusalCode)
}
