import type { TeamDetailSnapshot, TeamFormFields, TeamFormRequest } from '@shared/teams'
import { withoutKeys } from '@shared/yuyu/provider-secrets'
import { parseTeamFormFields } from './ipc-validate'
import type { TeamAccount, TeamManagerOptions } from './manager'
import { formDraftFile } from './storage'

export type { TeamFormRequest }

// A copied invite may be just its 32-byte token, or start with it in a directed code.
const PRIVATE_INPUT =
  /(?:Y[TP]RK|YCRS)[-_\s]|\/(?:team\/invite|join)[/#]|yuyu-team-enroll:|(?:^|[^\w-])[\w-]{43}(?![\w-])/i

export async function teamFormDraft(
  { userDataPath, cipher }: TeamManagerOptions,
  account: TeamAccount | undefined,
  detail: TeamDetailSnapshot | undefined,
  input: TeamFormRequest,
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
  if (values && input.changed && !input.discard && input.form !== 'team') {
    const saved = await file()
    if (saved !== null) {
      const latest = parseTeamFormFields(input.form, JSON.parse(saved))
      for (const key of input.changed) Object.assign(latest, { [key]: values[key] })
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
  return saved === null ? null : parseTeamFormFields(input.form, JSON.parse(saved))
}
