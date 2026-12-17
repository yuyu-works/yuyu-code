import type { HostPairingFailure } from '@shared/remote/hosts'

/** Failures of signing a computer in to the account, which upstream has no words for. */
export type OwnFailure = Extract<
  HostPairingFailure,
  'conflict' | 'request_revoked' | 'save_failed' | 'unconfirmed'
>

export const isOwnFailure = (reason: string): reason is OwnFailure =>
  ['conflict', 'request_revoked', 'save_failed', 'unconfirmed'].includes(reason)
