// Tells the server that this computer has raised an alarm. The server may be what is wrong, so this
// comes after the lock and the warning, changes neither, and is not tried again.

import { TeamHttpClient, type WireSecurityAlarm } from './http'
import type { TeamTransportContext } from './manager'

/** What an alarm is called here, and the server's word for it. */
const REASONS: Readonly<Record<string, WireSecurityAlarm['reasonCode'] | undefined>> = {
  invalid_format: 'invalid_format',
  invalid_signature: 'invalid_signature',
  chain_conflict: 'chain_conflict',
  stale_epoch: 'stale_epoch',
  invalid_recipients: 'invalid_recipients',
  commit_forbidden: 'commit_forbidden',
  invalid_commit: 'invalid_commit',
  invalid_object: 'invalid_object',
  invalid_receipt: 'invalid_receipt',
  invalid_envelope: 'invalid_envelope',
  // The record is not the one that the invite or its preview named.
  anchor_mismatch: 'chain_conflict',
  preview_mismatch: 'chain_conflict',
  // The server has only older versions of what was published.
  content_rolled_back: 'invalid_object',
  // The device that approved this computer is not the one that read its code.
  approver_mismatch: 'invalid_signature',
  // The user says that the device checking this computer has other numbers.
  code_mismatch: 'invalid_signature',
  code_mismatch_approved: 'invalid_signature',
}

export interface RaisedAlarm {
  reason: string
  projectId?: string
  /** Where the record of the project, or else of the team, ended when it last checked out. */
  head?: { seq: number; hash: string } | null
}

export function reportAlarm(
  { origin, bearer, fetcher }: Pick<TeamTransportContext, 'origin' | 'bearer' | 'fetcher'>,
  teamId: string,
  { reason, projectId, head }: RaisedAlarm,
): void {
  const reasonCode = REASONS[reason]
  if (!reasonCode) return
  // A failure is an answer too, so there is nothing to catch.
  void new TeamHttpClient(origin, bearer, fetcher).postSecurityAlarm(teamId, {
    reasonCode,
    ...(projectId ? { projectId } : {}),
    ...(head ? { seq: head.seq, hash: head.hash } : {}),
  })
}
