import { showSponsorNodes } from '@shared/remote/relay-ui-model'
import { isWeb } from '@renderer/lib/platform'
import { useHostsStore } from '@renderer/stores/hosts'
import { useSettingsStore } from '@renderer/stores/settings'

/** Until the service lists a node someone shares, nothing about them shows. */
export function useSponsorNodes(): boolean {
  const officialOnly = useSettingsStore((s) => s.settings.remote.officialNodesOnly === true)
  return useHostsStore((s) => showSponsorNodes(s.status?.relayNodes?.official, officialOnly))
}

export function useRemoteDesktopNode() {
  const enabled = useSettingsStore(
    ({ settings }) =>
      settings.cloud.enabled &&
      settings.remote.communityRelay &&
      !settings.remote.officialNodesOnly,
  )
  return useHostsStore((s) =>
    !isWeb && enabled
      ? s.status?.relayNodes?.official.find(
          (node) => node.operator === 'sponsor' && node.remoteDesktop,
        )
      : undefined,
  )
}
