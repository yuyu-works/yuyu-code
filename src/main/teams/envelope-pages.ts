import type { State } from '@shared/team-crypto/chain'
import { openEnvelope } from '@shared/team-crypto/envelope'
import { fromBase64, toBase64, uuidToBytes } from '@shared/teams'
import { isServerRefusal } from './failures'
import type { TeamHttpError, TeamHttpResult, WireEnvelopeRecord } from './http'
import type { StoredTeamSecrets, StoredTeamDeviceKey } from './storage'

/** Opens one recipient's key envelopes into `keys`. Returns the epochs that would not open. */
export async function openEnvelopes(
  recipient: Uint8Array,
  secret: Uint8Array,
  chain: { state: State; keyCheckByEpoch: Map<number, Uint8Array> },
  envelopes: readonly WireEnvelopeRecord[],
  keys: Record<string, string>,
  heldEpochs?: Set<number>,
): Promise<number[]> {
  const { instance, team, project } = chain.state
  const damaged: number[] = []
  for (const { epoch, envelope } of envelopes) {
    heldEpochs?.add(epoch)
    const check = chain.keyCheckByEpoch.get(epoch)
    if (!check || keys[String(epoch)]) continue
    try {
      const key = await openEnvelope(
        { instance, team, ...(project ? { project } : {}), epoch, recipient, check },
        secret,
        fromBase64(envelope),
      )
      keys[String(epoch)] = toBase64(key)
      key.fill(0)
    } catch {
      damaged.push(epoch)
    }
  }
  return damaged
}

export function limitedUntil(error: TeamHttpError, now: () => number): number | undefined {
  if (error.status !== 429) return
  if (error.retryAfterMs) return now() + error.retryAfterMs
  const seconds = Number(error.body?.retryAfter)
  return now() + (Number.isFinite(seconds) && seconds > 0 ? seconds : 60) * 1000
}

/** Resume only this device's own envelope scan, never a previous authorization to send. */
export async function readProjectKeys(input: {
  device: StoredTeamDeviceKey
  team: State
  project: { state: State; keyCheckByEpoch: Map<number, Uint8Array> }
  projectId: string
  secrets: StoredTeamSecrets
  keys: Record<string, string>
  missing: TeamHttpError[]
  now(): number
  read(
    from: number,
  ): Promise<TeamHttpResult<{ envelopes: WireEnvelopeRecord[]; nextEpoch?: number }>>
}): Promise<Set<number>> {
  const { device, team, project, projectId, secrets, keys, missing, now, read } = input
  const progress = secrets.projectBackfills?.[projectId]
  const previous = progress?.page
  if (previous && previous.retryAt > now()) {
    missing.push({ ok: false, status: 429, errorCode: 'rate_limited', fromServer: true })
    return new Set()
  }
  // The vault is scoped to instance/account/team, and the entry to one project.
  const context = [
    device.deviceId,
    team.head && toBase64(team.head[1]),
    project.state.head && toBase64(project.state.head[1]),
  ].join(':')
  const page = previous?.context === context ? previous : undefined
  const held = new Set(page?.held)
  let cursor = page?.cursor ?? 1
  const secret = fromBase64(device.secretB64)
  try {
    for (;;) {
      const response = await read(cursor)
      if (!response.ok) {
        if (!isServerRefusal(response)) missing.push(response)
        const retryAt = limitedUntil(response, now)
        if (retryAt || cursor > 1) {
          const history = (secrets.projectBackfills ??= {})
          const entry = (history[projectId] ??= { through: -1, pending: {} })
          entry.page = { context, cursor, held: [...held], retryAt: retryAt ?? now() }
        }
        // A partial result is enough to read locally, never to hand off an envelope.
        return new Set()
      }
      const { envelopes, nextEpoch } = response.data
      await openEnvelopes(uuidToBytes(device.deviceId), secret, project, envelopes, keys, held)
      if (nextEpoch === undefined) break
      if (!Number.isSafeInteger(nextEpoch) || nextEpoch <= cursor || !envelopes.length)
        return new Set()
      cursor = nextEpoch
    }
    if (progress) delete progress.page
    return held
  } finally {
    secret.fill(0)
  }
}
