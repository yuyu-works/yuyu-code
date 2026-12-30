import { isMobileApprovalDevice, type PortDevice } from '@shared/remote/device'

/** Whether a request comes from a phone or tablet app; not when the device named no kind. */
export function fromPhone(device: Pick<PortDevice, 'kind'> | null | undefined): boolean {
  return isMobileApprovalDevice({ kind: device?.kind ?? '' })
}
