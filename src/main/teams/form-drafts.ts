import { createHash } from 'node:crypto'
import { generateUuidV4, needsResourceDraftReview } from '@shared/teams'
import type {
  CreateProjectInput,
  PublishResourceInput,
  TeamDetailSnapshot,
  TeamFormFields,
  TeamFormRequest,
} from '@shared/teams'
import { withoutKeys } from '@shared/yuyu/provider-secrets'
import { parseTeamFormFields } from './ipc-validate'
import type { TeamAccount, TeamAccountContext, TeamManagerOptions } from './manager'
import { formDraftFile, type StoredTeamSecrets } from './storage'
import { entriesInForce, publishedAt, type PublishedRecords } from './restored-records'

export type { TeamFormRequest }

// Bind the local storage directory without exposing it to the renderer. Keep
// each window's last attempt after another window clears the same draft.
const projectEditors = new WeakMap<object, string>()
function projectKey(account: TeamAccountContext, teamId: string, attemptId: string) {
  return JSON.stringify([
    account.storageKey,
    account.origin,
    account.instanceId,
    account.accountId,
    teamId,
    attemptId,
  ])
}

export async function matchesProjectDraft(
  { userDataPath, cipher }: TeamManagerOptions,
  input: CreateProjectInput,
  { ctx, secrets }: { ctx: TeamAccountContext; secrets: StoredTeamSecrets },
  page?: object,
) {
  const { instanceId, myAccountId, teamId, attemptId } = input
  if (!page && instanceId === undefined && myAccountId === undefined) return true
  if (!attemptId || instanceId !== ctx.instanceId || myAccountId !== ctx.accountId) return false
  if (page && projectEditors.get(page) !== projectKey(ctx, teamId, attemptId)) return false
  if (secrets.completedProjectAttempts?.[attemptId]) return true
  try {
    const saved = await formDraftFile(userDataPath, ctx.storageKey, myAccountId, cipher, {
      form: 'project',
      instanceId,
      myAccountId,
      teamId,
    })
    return (
      saved !== null && parseTeamFormFields('project', JSON.parse(saved)).attemptId === attemptId
    )
  } catch {
    return false
  }
}

// Invalidate checks immediately, even before saving the receipt or starting a sync.
const withdrawals = new WeakMap<TeamManagerOptions, Map<string, number>>()
const listKey = (
  account: Pick<TeamAccount, 'storageKey' | 'accountId'>,
  teamId: string,
  projectId?: string | null,
) => JSON.stringify([account.storageKey, account.accountId, teamId, projectId])

export function noteWithdrawal(
  options: TeamManagerOptions,
  account: TeamAccount,
  teamId: string,
  projectId: string | null,
  secrets: StoredTeamSecrets,
  version: number,
) {
  const marks = withdrawals.get(options) ?? new Map<string, number>()
  withdrawals.set(options, marks)
  const key = listKey(account, teamId, projectId)
  const saved = (secrets.writtenWithdrawals ??= {})
  const from = projectId ?? 'team'
  saved[from] = Math.max(version, saved[from] ?? 0, marks.get(key) ?? 0)
  marks.set(key, saved[from])
}

// Only the final read can authorize a publication. Keep no draft text in main.
const checks = new WeakMap<
  object,
  { id: string; target: string; draft: string | null; content: string }
>()
const digest = (text: string) => createHash('sha256').update(text).digest('hex')
const content = (fields: TeamFormFields) =>
  digest(
    JSON.stringify([fields.kind, fields.name.trim(), fields.body, fields.summary?.trim() || '']),
  )

function canEdit(detail: TeamDetailSnapshot, projectId?: string | null) {
  const member = detail.summary
  if (member.myDeviceStatus !== 'approved' || member.deviceNotAllowed || member.removedInfo)
    return false
  return projectId
    ? detail.projects.some((p) => p.projectId === projectId && p.myRole === 'lead')
    : member.myRole === 'owner' || member.myRole === 'admin'
}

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

function revision(
  storageKey: string,
  detail: TeamDetailSnapshot,
  input: TeamFormRequest | PublishResourceInput,
  written?: number,
) {
  const resource = latestResource(detail, input)
  const { instanceId, myAccountId, teamId } = detail.summary
  return JSON.stringify([
    storageKey,
    instanceId,
    myAccountId,
    teamId,
    input.projectId,
    input.resourceId,
    resource?.version,
    resource?.digestHex,
    written,
  ])
}

/** Called under the same per-team lock as draft writes and signing. */
export async function publicationVersion(
  options: TeamManagerOptions,
  account: Pick<TeamAccount, 'storageKey' | 'accountId' | 'instanceId'>,
  detail: TeamDetailSnapshot | undefined,
  input: PublishResourceInput,
  page?: object,
  list?: { records: PublishedRecords; secrets: StoredTeamSecrets },
): Promise<number> {
  const { userDataPath, cipher } = options
  const latest = latestResource(detail, input)
  // An editor cannot continue from a withdrawn version. Internal recovery may
  // publish a distinct replacement after verifying the complete list below.
  if ((page && latest?.withdrawn) || (!page && input.checkId)) return 0
  const written = input.resourceId
    ? withdrawals.get(options)?.get(listKey(account, input.teamId, input.projectId))
    : undefined
  if (page) {
    const check = checks.get(page)
    if (!check || check.id !== input.checkId) return 0
    checks.delete(page)
    if (
      !detail ||
      detail.summary.myAccountId !== account.accountId ||
      detail.summary.instanceId !== account.instanceId ||
      detail.summary.teamId !== input.teamId ||
      (input.scope === 'project') !== Boolean(input.projectId) ||
      !canEdit(detail, input.projectId) ||
      (input.resourceId && !latest) ||
      check.target !== revision(account.storageKey, detail, input, written) ||
      check.content !== content(input)
    )
      return 0
    try {
      const saved = await formDraftFile(
        userDataPath,
        account.storageKey,
        account.accountId,
        cipher,
        {
          form: 'resource',
          teamId: input.teamId,
          projectId: input.projectId ?? undefined,
          resourceId: input.resourceId ?? undefined,
          instanceId: detail.summary.instanceId,
          myAccountId: account.accountId,
        },
      )
      if (check.draft !== (saved === null ? null : digest(saved))) return 0
      if (saved !== null) {
        const draft = parseTeamFormFields('resource', JSON.parse(saved))
        if (
          latest &&
          needsResourceDraftReview(draft, latest) &&
          (input.reviewed?.version !== latest.version ||
            input.reviewed.digestHex !== latest.digestHex)
        )
          return 0
        if (content(draft) !== check.content) return 0
      }
    } catch {
      // A failed read cannot establish that a publication had no draft.
      return 0
    }
  }
  if (input.resourceId) {
    if (!list) return 0
    const { records, secrets } = list
    const id = input.projectId ?? input.teamId
    const from = input.projectId ?? 'team'
    const floor = Math.max(written ?? 0, secrets.writtenWithdrawals?.[from] ?? 0)
    if ((publishedAt(records, 5, id)?.newest.version ?? 0) < floor) return 0
    const entries = entriesInForce(secrets.offlineCache?.withdrawals[from], records, 5, id)
    if (
      !entries ||
      (page &&
        latest &&
        entries.some(
          (e) =>
            e.scope === input.scope &&
            e.resourceId === input.resourceId &&
            e.version === latest.version &&
            (!e.digestHex || e.digestHex === latest.digestHex),
        ))
    )
      return 0
  }
  return (latest?.version ?? 0) + 1
}

// A copied invite may be just its 32-byte token, or start with it in a directed code.
const PRIVATE_INPUT =
  /(?:Y[TP]RK|YCRS)[-_\s]|\/(?:team\/invite|join)[/#]|yuyu-team-enroll:|(?:^|[^\w-])[\w-]{43}(?![\w-])/i

function containsPrivateInput(values: TeamFormFields) {
  return Object.values(values).some(
    (text) => typeof text === 'string' && (PRIVATE_INPUT.test(text) || withoutKeys(text) !== text),
  )
}

export async function teamFormDraft(
  options: TeamManagerOptions,
  account: TeamAccount | undefined,
  detail: TeamDetailSnapshot | undefined,
  input: TeamFormRequest,
  page?: object,
): Promise<TeamFormFields | null> {
  const { userDataPath, cipher } = options
  if (input.preflight && page) checks.delete(page)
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
      member.teamId !== teamId ||
      !canEdit(detail, projectId)
    )
      return null
  }
  const file = (values?: TeamFormFields) =>
    formDraftFile(userDataPath, account.storageKey, account.accountId, cipher, { ...input, values })
  // Windows have separate editors, but the manager serializes this read and write together.
  let values = input.values
  if (values && input.changed && !input.discard) {
    const saved = await file()
    if (saved !== null) {
      const latest = parseTeamFormFields(input.form, JSON.parse(saved))
      if (latest.attemptId && latest.attemptId !== values.attemptId && !input.changed.attemptId)
        return latest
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
  if (values && containsPrivateInput(values)) return null
  const saved = await file(values)
  const acknowledge = (draft: TeamFormFields) => {
    if (page && teamId && input.form === 'project' && !input.discard && draft.attemptId)
      projectEditors.set(page, projectKey(account, teamId, draft.attemptId))
    return draft
  }
  // A completed conditional discard is acknowledged even when a newer draft was kept.
  if (values) return acknowledge(values)
  const fields = saved === null ? null : parseTeamFormFields(input.form, JSON.parse(saved))
  // Initialize missing local draft metadata once, while holding the team queue.
  if (fields && !input.preflight) {
    const source = input.resourceId && !fields.base && latestResource(detail, input)
    if (input.form === 'project' && !fields.attemptId) fields.attemptId = generateUuidV4()
    else if (source && source.body === fields.body)
      fields.base = { version: source.version, digestHex: source.digestHex }
    else return acknowledge(fields)
    if (containsPrivateInput(fields)) return null
    await file(fields)
    return acknowledge(fields)
  }
  if (input.preflight && !values && page && detail && input.form === 'resource') {
    checks.set(page, {
      id: input.preflight.id,
      target: revision(
        account.storageKey,
        detail,
        input,
        input.resourceId && teamId
          ? withdrawals.get(options)?.get(listKey(account, teamId, input.projectId))
          : undefined,
      ),
      draft: saved === null ? null : digest(saved),
      content: content(input.preflight.values),
    })
  }
  return fields
}
