import { lead, manager, type Publication, type State } from '@shared/team-crypto/chain'
import {
  buildProjectPublishControlCommit,
  buildTeamPublishControlCommit,
  decodeActivationTable,
  decodeWithdrawalList,
  encodeActivationTable,
  encodeWithdrawalList,
  fromBase64,
  toBase64,
  type ActivationTableEntry,
  type SigningDevice,
  type TeamActionResult,
  type WithdrawalEntry,
} from '@shared/teams'
import { mapHttpError } from './failures'
import type { TeamHttpClient, TeamHttpResult, WireListWrite, WireObjectRecord } from './http'
import {
  entriesInForce,
  publishedAt,
  verifyAndDecryptObject,
  type PublishedRecords,
} from './restored-records'
import type { StoredTeamSecrets, StoredTeamState } from './storage'
import { completeWithdrawals, resourceKey } from './withdrawals'

export type ListAction =
  | { kind: 'activations'; entries: ActivationTableEntry[] }
  | { kind: 'withdrawals'; target: WithdrawalEntry }
  | { kind: 'activations' | 'withdrawals'; rebuild?: number }

interface Scope {
  state: State
  statesBySeq: Map<number, State>
  publicationsByVersion: Map<string, Map<number, Publication>>
}

interface ListWrite {
  teamId: string
  projectId: string | null
  team: Scope
  project?: Scope
  records: PublishedRecords
  secrets: StoredTeamSecrets
  localState: StoredTeamState
  account: string
  signer: SigningDevice
  shown: readonly ActivationTableEntry[]
  http: TeamHttpClient
  action: ListAction
  gap: { publishedVersion: number; storedVersion: number } | null
  read: (version?: number) => Promise<TeamHttpResult<WireObjectRecord>>
  save: () => Promise<void>
}

type Prepared = TeamActionResult<{ body: WireListWrite; version: number }>
const changed = { ok: false, code: 'rolled_back_changed' } as const
const incomplete = { ok: false, code: 'list_withdrawals_incomplete' } as const

/** Confirmation of a rollback permits reading it. Publication needs separate evidence. */
export async function prepareList(input: ListWrite): Promise<Prepared> {
  const { teamId, projectId, team, project, records, secrets, action, account, gap } = input
  const id = projectId ?? teamId
  const from = projectId ?? 'team'
  const type = action.kind === 'activations' ? 4 : 5
  const published = publishedAt(records, type, id)
  const accepted = published && records.accepted.has(published.key) ? published : null
  const edit = 'entries' in action || 'target' in action
  const rebuild = 'rebuild' in action ? action.rebuild : undefined
  if (!edit && !accepted) return changed
  if (rebuild !== undefined && rebuild !== accepted?.newest.version) return changed
  // A conflict response is only a hint. Check both ends against our own verified view.
  if (
    gap &&
    (gap.publishedVersion !== accepted?.newest.version || gap.storedVersion !== accepted.latest)
  ) {
    return changed
  }
  const cache = secrets.offlineCache
  const enabled = cache?.activations[from]
  const withdrawn = cache?.withdrawals[from]
  const original = (type === 4 ? enabled : withdrawn)?.original
  let exact: Uint8Array | null = null
  const additional: WithdrawalEntry[] = []
  if (accepted) {
    if (project ? !lead(project.state, team.state, account) : !manager(team.state, account)) {
      return { ok: false, code: 'unauthorized' }
    }
    const { newest, key } = accepted
    const { statesBySeq: teamStates } = team
    const projectStates = project?.statesBySeq
    const keys = projectId ? (secrets.projectKeys[projectId] ?? {}) : secrets.teamKeys
    const verify = (record: WireObjectRecord, pub: Publication) => {
      const checked = verifyAndDecryptObject(
        teamStates,
        projectStates,
        record,
        keys,
        input.localState,
        projectId ?? undefined,
        pub,
        false,
      )
      return checked.ok && checked.verified.ctx.type === type ? checked.plain : null
    }
    if (original?.version === newest.version) exact = verify(original, newest)
    if (!exact) {
      // Another computer may already have put the original back. Refresh the local view
      // instead of publishing a new version on top of that repair.
      const remote = await input.read(newest.version)
      if (remote.ok) return changed
      if (!remote.fromServer || remote.status !== 404) return mapHttpError(remote)
      if (rebuild === undefined) return { ok: false, code: 'list_original_needed' }
    }
    if (gap && exact && original) {
      // A restore reuses the original signature and creates no commit or new ciphertext.
      const { header, ciphertext, signature } = original
      return {
        ok: true,
        data: { version: newest.version, body: { header, ciphertext, signature } },
      }
    }
    if (gap) {
      // Read the stored copy again before attesting to a merge. A previous offline
      // snapshot may still be available even when this read failed during sync.
      const stored = await input.read()
      if (!stored.ok) {
        if (!stored.fromServer || stored.status !== 404) return mapHttpError(stored)
        if (gap.storedVersion !== 0) return changed
      } else {
        if (stored.data.version !== gap.storedVersion) return changed
        const publication = (project ?? team).publicationsByVersion.get(key)?.get(gap.storedVersion)
        const plain = publication && verify(stored.data, publication)
        if (!plain) return { ok: false, code: 'network' }
        if (type === 5) additional.push(...decodeWithdrawalList(plain).entries)
      }
    }
  }

  let payload: Uint8Array
  if (action.kind === 'activations') {
    const current = entriesInForce(enabled, records, 4, id)
    if (!current) return { ok: false, code: 'network' }
    // A rebuild starts disabled. Even an entry present on every older copy could
    // have been disabled in the missing version. Only an explicit edit enables it.
    let entries = current
    if (accepted) {
      const active = new Set(
        exact ? decodeActivationTable(exact).entries.map((e) => e.digestHex) : [],
      )
      entries = current.filter((e) => active.has(e.digestHex))
    }
    if ('entries' in action) {
      const shown = new Set([...input.shown, ...action.entries].map(resourceKey))
      entries = [...action.entries, ...entries.filter((e) => !shown.has(resourceKey(e)))]
    }
    payload = encodeActivationTable({ entries })
  } else {
    const current = entriesInForce(withdrawn, records, 5, id)
    if (!current) return { ok: false, code: 'network' }
    // goOnWith moved known stops from the original to the digest index. Resolve them
    // against the current resource versions before putting numbers on the wire.
    const result = await completeWithdrawals({
      from,
      entries: [...current, ...additional],
      target: 'target' in action ? action.target : null,
      teamId,
      http: input.http,
      secrets,
      localState: input.localState,
      team: team.statesBySeq,
      project: project?.statesBySeq,
      save: input.save,
    })
    if (!result.ok) return result
    if (accepted && !result.data.length) return incomplete
    payload = encodeWithdrawalList({ entries: result.data })
  }
  const key = projectId
    ? secrets.projectKeys[projectId]?.[String(records.state.epoch)]
    : secrets.teamKeys[String(team.state.epoch)]
  if (!key) return { ok: false, code: 'unauthorized' }
  const epochKey = fromBase64(key)
  try {
    const fields = { signer: input.signer, epochKey, payload }
    const built = project
      ? buildProjectPublishControlCommit({
          ...fields,
          teamState: team.state,
          projectState: project.state,
          objectId: id,
          objectType: type,
        })
      : buildTeamPublishControlCommit({ ...fields, state: team.state })
    const { header, ciphertext, signature, version } = built.object
    const body = {
      header: toBase64(header),
      ciphertext: toBase64(ciphertext),
      signature: toBase64(signature),
      commit: { body: toBase64(built.body), signature: toBase64(built.signature) },
      ...(gap && { restoredGap: { publishedVersion: gap.publishedVersion } }),
    }
    return { ok: true, data: { body, version } }
  } finally {
    epochKey.fill(0)
  }
}
