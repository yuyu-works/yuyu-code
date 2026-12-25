// Sponsored providers on the Model providers page: the switch that turns them off,
// a standard row on a card of its own under the list, since what it changes is what Add lists; and
// what the add dialog says of a link to one while they are off. The row's words are its catalog
// entry's, SPONSORED_PROVIDERS_ENTRY in src/shared/yuyu/sponsored-presets.ts.

import { useTranslation } from 'react-i18next'
import { sponsoredPresetHidden } from '@shared/yuyu/sponsored-presets'
import { useHostScope } from '@renderer/stores/host-scope'
import { useHostProviders } from '@renderer/stores/providers'
import type { RowDef } from '../model'
import { GeneralSwitch } from '../general-controls'

/** Settings > Model providers > Show sponsored providers, for the host the page shows. */
export function useSponsoredProvidersRow(): RowDef {
  const { t } = useTranslation('yuyu')
  const name = t('providers.sponsored.name')
  return {
    id: 'providers-sponsored',
    setting: 'providers.sponsored',
    group: { id: 'providers-sponsored', label: name, unlabeled: true },
    render: () => <GeneralSwitch field="sponsoredProviders" label={name} />,
  }
}

/**
 * What the add dialog says of a link whose preset the host does not list: that sponsored providers
 * are turned off, when that is why, or else upstream's words.
 */
export function useUnknownPresetText(): (presetId: string) => string {
  const { t } = useTranslation(['settings', 'yuyu'])
  const { hostId } = useHostScope()
  const { presets } = useHostProviders(hostId)
  return (presetId) =>
    sponsoredPresetHidden(presets, presetId)
      ? t('yuyu:providers.sponsored.linkHidden')
      : t('providers.add.importLink.errorUnknownPreset', { preset: presetId })
}
