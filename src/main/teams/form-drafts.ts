import { needsResourceDraftReview } from '@shared/teams'
import type {
  PublishResourceInput,
  TeamDetailSnapshot,
  TeamFormFields,
  TeamFormRequest,
} from '@shared/teams'
import { withoutKeys } from '@shared/yuyu/provider-secrets'
import { parseTeamFormFields } from './ipc-validate'
import type { TeamAccount, TeamManagerOptions } from './manager'
import { formDraftFile } from './storage'

export type { TeamFormRequest }

// A submission queued behind a sync must still refer to the version the page read.
const opened = new WeakMap<object, string>()

function latestResource(
  detail: TeamDetailSnapshot | undefined,
  input: TeamFormRequest | PublishResourceInput,
) {
  return detail?.resources
    .filter(
      (r) =>
        r.resourceId === input.resourceId &&
        (input.projectId
          ? r.scope === 'project' && r.projectId === input.projectId
          : r.scope === 'team'),
    )
    .sort((a, b) => b.version - a.version)[0]
}

function revision(detail: TeamDetailSnapshot, input: TeamFormRequest | PublishResourceInput) {
  const resource = latestResource(detail, input)
  const { instanceId, myAccountId, teamId } = detail.summary
  return JSON.stringify([
    instanceId,
    myAccountId,
    teamId,
    input.projectId,
    input.resourceId,
    resource?.version,
    resource?.digestHex,
  ])
}

/** Called under the same per-team lock as draft writes and signing. */
export async function publicationVersion(
  { userDataPath, cipher }: TeamManagerOptions,
  account: Pick<TeamAccount, 'storageKey' | 'accountId'>,
  detail: TeamDetailSnapshot | undefined,
  input: PublishResourceInput,
  page?: object,
): Promise<number> {
  const latest = latestResource(detail, input)
  if (page) {
    if (!detail || detail.summary.myAccountId !== account.accountId) return 0
    if (input.resourceId && (!latest || opened.get(page) !== revision(detail, input))) return 0
    const saved = await formDraftFile(userDataPath, account.storageKey, account.accountId, cipher, {
      form: 'resource',
      teamId: input.teamId,
      projectId: input.projectId ?? undefined,
      resourceId: input.resourceId ?? undefined,
      instanceId: detail.summary.instanceId,
      myAccountId: account.accountId,
    })
    if (saved !== null) {
      const draft = parseTeamFormFields('resource', JSON.parse(saved))
      if (
        latest &&
        needsResourceDraftReview(draft, latest) &&
        (input.reviewed?.version !== latest.version ||
          input.reviewed.digestHex !== latest.digestHex)
      )
        return 0
      if (
        draft.kind !== input.kind ||
        draft.name.trim() !== input.name.trim() ||
        draft.body !== input.body ||
        (draft.summary?.trim() ?? '') !== (input.summary?.trim() ?? '')
      )
        return 0
    }
  }
  return (latest?.version ?? 0) + 1
}

// A copied invite may be just its 32-byte token, or start with it in a directed code.
const PRIVATE_INPUT =
  /(?:Y[TP]RK|YCRS)[-_\s]|\/(?:team\/invite|join)[/#]|yuyu-team-enroll:|(?:^|[^\w-])[\w-]{43}(?![\w-])/i

export async function teamFormDraft(
  { userDataPath, cipher }: TeamManagerOptions,
  account: TeamAccount | undefined,
  detail: TeamDetailSnapshot | undefined,
  input: TeamFormRequest,
  page?: object,
): Promise<TeamFormFields | null> {
  if (!account || account.accountId !== input.myAccountId) return null
  if (account.access !== 'open' && account.access !== 'away') return null
  const { teamId, projectId } = input
  if (teamId) {
    // The user may have left the project or switched accounts while this edit was waiting.
    if (!detail) return null
    const member = detail.summary
    if (
      member.instanceId !== input.instanceId ||
      member.myAccountId !== input.myAccountId ||
      member.myDeviceStatus !== 'approved' ||
      member.deviceNotAllowed ||
      member.removedInfo
    )
      return null
    if (projectId) {
      if (!detail.projects.some((p) => p.projectId === projectId && p.myRole === 'lead'))
        return null
    } else if (member.myRole !== 'owner' && member.myRole !== 'admin') return null
  }
  const file = (values?: TeamFormFields) =>
    formDraftFile(userDataPath, account.storageKey, account.accountId, cipher, { ...input, values })
  // Windows have separate editors, but the manager serializes this read and write together.
  let values = input.values
  if (values && input.changed && !input.discard) {
    const saved = await file()
    if (saved !== null) {
      const latest = parseTeamFormFields(input.form, JSON.parse(saved))
      const fields = Object.keys(input.changed) as (keyof TeamFormFields)[]
      for (const key of fields) {
        const current = latest[key] ?? ''
        if (current !== (input.changed[key] ?? '') && current !== (values[key] ?? '')) return latest
      }
      for (const key of fields) Object.assign(latest, { [key]: values[key] })
      values = latest
    }
  }
  // Dedicated secret fields never enter this call. Also keep recognizable pasted codes and
  // credentials out of the vault, without changing what the user is currently editing.
  if (
    values &&
    Object.values(values).some(
      (text) =>
        typeof text === 'string' && (PRIVATE_INPUT.test(text) || withoutKeys(text) !== text),
    )
  )
    return null
  const saved = await file(values)
  if (values && !input.discard) return values
  if (!values && page && detail && input.form === 'resource')
    opened.set(page, revision(detail, input))
  return saved === null ? null : parseTeamFormFields(input.form, JSON.parse(saved))
}
