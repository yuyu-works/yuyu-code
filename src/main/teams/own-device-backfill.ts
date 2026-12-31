import { bytesToHex } from '@noble/hashes/utils.js'
import type { State } from '@shared/team-crypto/chain'
import { uuidToBytes } from '@shared/teams'
import { limitedUntil } from './envelope-pages'
import { keyFailure, type TeamFailure } from './failures'
import type { TeamHttpClient, TeamHttpError } from './http'
import { BACKFILL_BATCH_MAX, buildBackfillEnvelopesForDevice } from './project-backfill'
import type { StoredTeamSecrets } from './storage'

/** Restoring the chain does not necessarily restore every delivery to this computer. */
export async function heldTeamEpochs(
  http: TeamHttpClient,
  teamId: string,
  sender: string,
  keys: StoredTeamSecrets['teamKeys'],
  first: number,
  last: number,
): Promise<{ ok: true; epochs: number[] } | TeamHttpError> {
  const held = new Set<number>()
  let from = first
  for (;;) {
    const page = await http.getTeamEnvelopes(teamId, sender, from)
    if (!page.ok) return page
    const { envelopes, nextEpoch } = page.data
    for (const { epoch } of envelopes) {
      if (epoch >= first && epoch <= last && keys[epoch]) held.add(epoch)
    }
    if (nextEpoch === undefined || nextEpoch > last) break
    if (!Number.isSafeInteger(nextEpoch) || nextEpoch <= from || !envelopes.length)
      return { ok: false, status: 0, fromServer: false, errorCode: 'network' }
    from = nextEpoch
  }
  return { ok: true, epochs: [...held].sort((a, b) => b - a) }
}

export function ownDeviceBatch(
  team: State,
  recipient: string,
  kem: Uint8Array,
  keys: StoredTeamSecrets['teamKeys'],
  epochs: number[],
) {
  const batch = epochs.slice(0, BACKFILL_BATCH_MAX).map((epoch) => [epoch, keys[epoch]!])
  return buildBackfillEnvelopesForDevice(team, recipient, kem, Object.fromEntries(batch), 1)
}

/** A queued range is not permission to send. Recheck both devices on the verified chain
 * and the sender's server-side inventory before resuming a previous approval. */
export async function finishOwnDeviceBackfill(
  http: TeamHttpClient,
  teamId: string,
  team: State,
  account: string,
  secrets: StoredTeamSecrets,
  now: () => number,
  save: () => Promise<void>,
  online: () => boolean,
): Promise<TeamFailure | undefined> {
  const sender = secrets.device?.deviceId
  const pending = secrets.teamBackfills
  if (!pending || !sender) return
  const member = team.members.get(account)
  const source = team.devices.get(bytesToHex(uuidToBytes(sender)))
  if (!member || !source || source.revoked || source.account !== account) return
  for (const [recipient, job] of Object.entries(pending)) {
    if (job.retryAt > now() || !online()) continue
    if (!team.head || team.head[0] < job.added) continue
    const target = team.devices.get(bytesToHex(uuidToBytes(recipient)))
    if (
      sender !== job.sender ||
      !target ||
      target.revoked ||
      target.kind > 2 ||
      target.account !== account ||
      target.added !== job.added ||
      target.added <= member.since
    ) {
      delete pending[recipient]
      await save()
      continue
    }
    const pause = async (error: TeamHttpError) => {
      job.retryAt = limitedUntil(error, now) ?? now() + 60_000
      await save()
      return keyFailure(error)
    }
    const held = await heldTeamEpochs(
      http,
      teamId,
      sender,
      secrets.teamKeys,
      member.epoch,
      team.epoch,
    )
    if (!held.ok) return pause(held)
    const owed = new Set(job.epochs)
    const available = held.epochs.filter((epoch) => owed.has(epoch))
    while (available.length) {
      const envelopes = await ownDeviceBatch(
        team,
        recipient,
        target.kem,
        secrets.teamKeys,
        available,
      )
      if (!online()) return
      const sent = await http.postTeamEnvelopes(teamId, { senderDeviceId: sender, envelopes })
      if (!sent.ok) return pause(sent)
      available.splice(0, envelopes.length)
      job.epochs = available
      if (!available.length) delete pending[recipient]
      await save()
    }
    if (pending[recipient]) {
      delete pending[recipient]
      await save()
    }
  }
}
