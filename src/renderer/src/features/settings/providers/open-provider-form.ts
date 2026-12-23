// The form that adds a provider, filled in by a link from a browser or by the letter New session's
// pet brings.
import type { ProviderImportLink } from '@shared/provider-links'
import { queuePendingProviderImport } from '@renderer/stores/providers'
import { openHostSettingsItem } from '../host-sections'

/** The form shows on this computer alone, so Settings opens there whichever one the window is on. */
export function openProviderForm(draft: ProviderImportLink): void {
  queuePendingProviderImport(draft)
  openHostSettingsItem(null, 'providers', null)
}
