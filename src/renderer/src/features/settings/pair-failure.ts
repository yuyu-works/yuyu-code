import type { HostPairingFailure } from '@shared/remote/hosts'

/** Pairing failures which upstream has no words for. */
const OWN_FAILURES = [
  'conflict',
  'request_revoked',
  'save_failed',
  'unconfirmed',
  'relay_not_allowed',
] as const satisfies readonly HostPairingFailure[]

export type OwnFailure = (typeof OWN_FAILURES)[number]

export const isOwnFailure = (reason: string): reason is OwnFailure =>
  OWN_FAILURES.some((failure) => failure === reason)
