// Sponsored provider presets: the provider catalog's partners (category 'partner'), which are the
// yuyu preset alone today. The user may turn them off with `general.sponsoredProviders`, a switch
// under the list in Settings > Model providers. The presets the host answers `providers.presets`
// with, from which windows list providers to add, then leave them out, all but one a configured
// provider came from: that provider's detail page, routes, console link and balance read it.
// ProviderLibrary keeps the whole list, which discovery, migration and preset matching need.
// Sponsorship never moves a preset up a list either. Imports only types, so every runtime can use
// it.

import type { ModelProvider, ProviderPreset, ProviderPresetsState } from '../providers'
import type { CatalogEntry } from '../settings-catalog'

/** The setting, which a host from before it leaves out. */
interface SponsoredSetting {
  sponsoredProviders?: boolean
}

/** Whether sponsored presets are listed: unless the user turned them off. */
export const sponsoredPresetsShown = (settings: SponsoredSetting): boolean =>
  settings.sponsoredProviders !== false

/** Whether a change of the settings shows or hides sponsored presets. */
export const sponsoredPresetsToggled = (
  before: SponsoredSetting,
  after: SponsoredSetting,
): boolean => sponsoredPresetsShown(before) !== sponsoredPresetsShown(after)

/**
 * The setting's row in the settings catalog, which the Model providers page draws with its
 * standard switch and agents find and change with their settings tools. A switch as the catalog's
 * `flag` makes one, with its words in our own namespace.
 */
export const SPONSORED_PROVIDERS_ENTRY: CatalogEntry = {
  section: 'providers',
  row: 'providers-sponsored',
  name: 'yuyu:providers.sponsored.name',
  description: 'yuyu:providers.sponsored.description',
  keywords: 'yuyu:providers.sponsored.keywords',
  part: 'host',
  access: 'change',
  kind: 'switch',
  options: [
    { value: true, label: { key: 'agentSettings.on' } },
    { value: false, label: { key: 'agentSettings.off' } },
  ],
  get: (file) => sponsoredPresetsShown(file.general),
  patch: (value) => ({ general: { sponsoredProviders: value === true } }),
}

/**
 * The presets to list, in their order: all of them while sponsored ones are shown, otherwise all
 * but the sponsored ones that no configured provider came from.
 */
export function visiblePresets<T extends Pick<ProviderPreset, 'id' | 'category'>>(
  presets: readonly T[],
  providers: readonly Pick<ModelProvider, 'presetId'>[],
  showSponsored: boolean,
): readonly T[] {
  if (showSponsored) return presets
  const configured = new Set(providers.map((provider) => provider.presetId))
  return presets.filter((preset) => preset.category !== 'partner' || configured.has(preset.id))
}

/** What `readVisiblePresets` reads presets and providers from, as ProviderLibrary. */
interface PresetSource {
  presets(options?: { refresh?: boolean }): Promise<ProviderPresetsState>
  list(): readonly Pick<ModelProvider, 'presetId'>[]
}

/**
 * What the host answers `providers.presets` with: the library's presets that are visible, and the
 * ids of the sponsored ones it leaves out, so that a link to one can say why it is missing.
 */
export async function readVisiblePresets(
  library: PresetSource,
  settings: SponsoredSetting,
  params: { refresh?: boolean } | void,
): Promise<ProviderPresetsState> {
  const state = await library.presets(params ?? undefined)
  const presets = visiblePresets(state.presets, library.list(), sponsoredPresetsShown(settings))
  if (presets.length === state.presets.length) return state
  const shown = new Set(presets)
  const sponsoredHidden = state.presets.filter((preset) => !shown.has(preset)).map((p) => p.id)
  return { ...state, presets, sponsoredHidden }
}

/** Whether a link names a preset the host leaves out because sponsored presets are turned off. */
export const sponsoredPresetHidden = (
  state: Pick<ProviderPresetsState, 'sponsoredHidden'> | null,
  presetId: string,
): boolean => state?.sponsoredHidden?.includes(presetId) === true

/**
 * Orders the presets a model search matched by how many of the searched models each serves, most
 * first; `sort` keeps the catalog's order between equals. It never sees whether one is sponsored.
 */
export const byServedCount = (a: { count: number | null }, b: { count: number | null }): number =>
  (b.count ?? 0) - (a.count ?? 0)
