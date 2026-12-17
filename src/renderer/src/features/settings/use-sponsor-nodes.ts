import { showSponsorNodes } from '@shared/remote/relay-ui-model'
import { useHostsStore } from '@renderer/stores/hosts'
import { useSettingsStore } from '@renderer/stores/settings'

/** Until the service lists a node someone shares, nothing about them shows. */
export function useSponsorNodes(): boolean {
  const officialOnly = useSettingsStore((s) => s.settings.remote.officialNodesOnly === true)
  return useHostsStore((s) => showSponsorNodes(s.status?.relayNodes?.official, officialOnly))
}
