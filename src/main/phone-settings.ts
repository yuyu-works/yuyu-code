import { isMobileApprovalDevice, type PairedDevice } from '@shared/remote/device'
import type { SettingsFile } from '@shared/settings'
import { appliesCustomProxyToBrowser } from '@shared/settings-proxy'

/**
 * A device's change to the settings. The phone and tablet apps have no switch for the built-in
 * browser using the custom proxy, and older ones send the proxy without it, so it stays as it was.
 * A desktop app that leaves it out turned it off.
 */
export function withKeptBrowserProxy(
  patch: Record<string, unknown>,
  current: Pick<SettingsFile, 'proxy'>,
  device: () => Pick<PairedDevice, 'kind'> | undefined,
): Record<string, unknown> {
  const proxy = patch.proxy as Record<string, unknown> | null | undefined
  if (proxy?.mode !== 'custom' || proxy.applyToBrowser !== undefined) return patch
  if (!appliesCustomProxyToBrowser(current.proxy) || !isMobileApprovalDevice(device())) return patch
  return { ...patch, proxy: { ...proxy, applyToBrowser: true } }
}
