// The sponsored providers under a list that already has providers. One already added opens its own
// page. The host still lists that one's preset while the user has sponsored providers turned off,
// so the switch is read here too.

import type { ProviderPreset } from '@shared/providers'
import { sponsoredPresetsShown } from '@shared/yuyu/sponsored-presets'
import { useHostScope } from '@renderer/stores/host-scope'
import { useHostProviders } from '@renderer/stores/providers'
import { openProviderSettings } from '@renderer/stores/view'
import { PartnersGroup } from './providers-rows'

export function SponsoredUnderList({ onAdd }: { onAdd: (preset: ProviderPreset) => void }) {
  const { hostId, useSettingsStore } = useHostScope()
  const shown = useSettingsStore((s) => sponsoredPresetsShown(s.settings.general))
  const { presets, providers } = useHostProviders(hostId)
  if (!shown) return null
  const addedCounts = new Map<string, number>()
  for (const { presetId } of providers) {
    if (presetId) addedCounts.set(presetId, (addedCounts.get(presetId) ?? 0) + 1)
  }
  return (
    <PartnersGroup
      presets={presets?.presets ?? []}
      addedCounts={addedCounts}
      onPickPreset={(preset) => {
        const added = providers.find((provider) => provider.presetId === preset.id)
        if (added) openProviderSettings(added.id)
        else onAdd(preset)
      }}
    />
  )
}
