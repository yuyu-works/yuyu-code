import { useSettingsStore } from '@renderer/stores/settings'
import { useIsPrivateInstance } from '@renderer/stores/instances'
import { isWeb } from './platform'

/**
 * Whether Kettu's official cloud services are off on this computer (either local self-hosted mode
 * or an active private/internal company server instance).
 */
export function useCloudOff(): boolean {
  const localOff = useSettingsStore((s) => !isWeb && !s.settings.cloud.enabled)
  const privateInstance = useIsPrivateInstance()
  return localOff || privateInstance
}
