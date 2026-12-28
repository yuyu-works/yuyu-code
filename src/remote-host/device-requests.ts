import type { HostMethod } from '@shared/agent-host'
import { forbiddenToDevices } from '@shared/remote/allow-list'
import { isMobileApprovalDevice, type PairedDevice } from '@shared/remote/device'

/** Methods only the remote host calls on a device's port, whose answers the device never sees. */
const REMOTE_HOST_ONLY: ReadonlySet<string> = new Set<HostMethod>([
  'media.authorize',
  'artifacts.content',
  'artifacts.runtime',
])

export function forbiddenDeviceRequest(
  device: Pick<PairedDevice, 'kind'>,
  method: string,
  params: unknown,
): boolean {
  return (
    forbiddenToDevices(method, params) ||
    REMOTE_HOST_ONLY.has(method) ||
    (method === 'browser.selectTab' && !isMobileApprovalDevice(device))
  )
}
