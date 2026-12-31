// Field-level input validators for renderer -> main team IPC channels.

import type {
  CreateInviteInput,
  CreateProjectInput,
  CreateTeamInput,
  GitHostType,
  LeaveMembershipInput,
  ProjectRole,
  PublishResourceInput,
  RegisterRepoInput,
  RestoreMemberInput,
  TeamFormFields,
  TeamFormRequest,
  TeamRecoveryMode,
  TeamResourceKind,
  TeamResourceScope,
  TeamResourceWithdrawalMode,
  TeamResourceWithdrawalReason,
  TeamRolledBackItem,
  TeamsApi,
  UpdateProjectMetadataInput,
  WithdrawResourceInput,
} from '@shared/teams'

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const HEX_64_RE = /^[0-9a-f]{64}$/i
const SAS_GROUP_RE = /^\d{5}$/

function asPlainObject(value: unknown, label: string): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new TypeError(`${label} must be an object`)
  }
  return value as Record<string, unknown>
}

export function parseUuidField(value: unknown, label: string): string {
  if (typeof value !== 'string') throw new TypeError(`${label} must be a UUID string`)
  const trimmed = value.trim().toLowerCase()
  if (!UUID_RE.test(trimmed)) throw new TypeError(`${label} must be a valid UUID`)
  return trimmed
}

export function parseAcknowledgedAlarmId(value: unknown): string | undefined {
  return value === undefined ? undefined : parseUuidField(value, 'acknowledgedAlarmId')
}

export function parseOptionalUuidField(value: unknown, label: string): string | undefined {
  if (value === undefined || value === null || value === '') return undefined
  return parseUuidField(value, label)
}

function parseStringField(value: unknown, label: string, maxLength: number, minLength = 1): string {
  if (typeof value !== 'string') throw new TypeError(`${label} must be a string`)
  if (value.length < minLength || value.length > maxLength) {
    throw new TypeError(`${label} length must be between ${minLength} and ${maxLength}`)
  }
  return value
}

function parseOptionalStringField(
  value: unknown,
  label: string,
  maxLength: number,
): string | undefined {
  if (value === undefined || value === null) return undefined
  if (typeof value !== 'string') throw new TypeError(`${label} must be a string`)
  if (value.length > maxLength) {
    throw new TypeError(`${label} must be at most ${maxLength} characters`)
  }
  return value
}

function parseBooleanField(value: unknown, label: string): boolean {
  if (typeof value !== 'boolean') throw new TypeError(`${label} must be a boolean`)
  return value
}

export function parseOptionalBooleanField(value: unknown, label: string): boolean | undefined {
  if (value === undefined) return undefined
  return parseBooleanField(value, label)
}

export function parseRestoreMemberInput(value: unknown): RestoreMemberInput {
  const input = asPlainObject(value, 'restoreMember')
  return {
    teamId: parseUuidField(input.teamId, 'teamId'),
    instanceId: parseStringField(input.instanceId, 'instanceId', 128),
    myAccountId: parseUuidField(input.myAccountId, 'myAccountId'),
    accountId: parseUuidField(input.accountId, 'accountId'),
  }
}

export function parseLeaveInput(value: unknown): LeaveMembershipInput {
  const input = asPlainObject(value, 'leave')
  const ids = input.confirmedEmptyProjects
  if (ids !== null && !Array.isArray(ids)) throw new TypeError('Expected a list of projects')
  return {
    instanceId: parseStringField(input.instanceId, 'instanceId', 128),
    myAccountId: parseUuidField(input.myAccountId, 'myAccountId'),
    teamId: parseUuidField(input.teamId, 'teamId'),
    projectId: input.projectId === null ? null : parseUuidField(input.projectId, 'projectId'),
    confirmedEmptyProjects: ids && ids.map((id) => parseUuidField(id, 'projectId')),
  }
}

function parseConfirmedGroups(
  value: unknown,
  label: string,
): Array<{ index: number; value: string }> {
  if (!Array.isArray(value) || value.length !== 4) {
    throw new TypeError(`${label} must contain 4 confirmation groups`)
  }
  const seen = new Set<number>()
  return value.map((item, idx) => {
    const obj = asPlainObject(item, `${label}[${idx}]`)
    const index = obj.index
    if (typeof index !== 'number' || !Number.isInteger(index) || index < 1 || index > 14) {
      throw new TypeError(`${label}[${idx}].index must be an integer between 1 and 14`)
    }
    if (seen.has(index)) {
      throw new TypeError(`${label} contains duplicate group index`)
    }
    seen.add(index)
    const groupValue = parseStringField(obj.value, `${label}[${idx}].value`, 16, 1)
    return { index, value: groupValue }
  })
}

function parseDraftBase(raw: unknown) {
  const { version, digestHex } = asPlainObject(raw, 'resource version')
  if (
    typeof version !== 'number' ||
    !Number.isSafeInteger(version) ||
    version < 1 ||
    typeof digestHex !== 'string' ||
    !HEX_64_RE.test(digestHex)
  ) {
    throw new TypeError('Invalid resource version')
  }
  return { version, digestHex }
}

// Pick only the fields that belong to each editor, even if a caller sent the whole form.
export function parseTeamFormFields(form: TeamFormRequest['form'], raw: unknown): TeamFormFields {
  const fields = asPlainObject(raw, 'values')
  const name = parseStringField(fields.name, 'name', 1024, 0)
  if (form === 'team') return { name }
  if (form === 'project') {
    return {
      name,
      description: parseOptionalStringField(fields.description, 'description', 4096),
      ...(fields.attemptId !== undefined && {
        attemptId: parseUuidField(fields.attemptId, 'attemptId'),
      }),
    }
  }
  const { kind } = fields
  if (kind !== 'skill' && kind !== 'prompt') throw new TypeError('Invalid resource kind')
  return {
    name,
    kind,
    summary: parseOptionalStringField(fields.summary, 'summary', 2048),
    body: parseStringField(fields.body, 'body', 524288, 0),
    ...(fields.base !== undefined && { base: parseDraftBase(fields.base) }),
  }
}

export function parseTeamFormRequest(raw: unknown): TeamFormRequest {
  const input = asPlainObject(raw, 'teamForm')
  const { form } = input
  if (form !== 'team' && form !== 'project' && form !== 'resource') {
    throw new TypeError('Invalid team form')
  }
  const values = input.values === undefined ? undefined : parseTeamFormFields(form, input.values)
  const discard = parseOptionalBooleanField(input.discard, 'discard')
  let preflight: TeamFormRequest['preflight']
  if (input.preflight !== undefined) {
    if (form !== 'resource' || values || discard) throw new TypeError('Invalid publication check')
    const check = asPlainObject(input.preflight, 'preflight')
    preflight = {
      id: parseUuidField(check.id, 'preflight.id'),
      values: parseTeamFormFields('resource', check.values),
    }
  }
  let changed: Partial<TeamFormFields> | undefined
  if (input.changed !== undefined) {
    const patch = asPlainObject(input.changed, 'changed')
    const fields = Object.keys(patch) as (keyof TeamFormFields)[]
    if (
      !values ||
      discard ||
      !fields.length ||
      fields.some((key) => key === 'base' || !Object.hasOwn(values, key))
    ) {
      throw new TypeError('Invalid team draft fields')
    }
    const before = parseTeamFormFields(form, { ...values, ...patch })
    changed = Object.fromEntries(fields.map((key) => [key, before[key]]))
  }
  return {
    form,
    instanceId: parseStringField(input.instanceId, 'instanceId', 128),
    myAccountId: parseUuidField(input.myAccountId, 'myAccountId'),
    teamId: form === 'team' ? undefined : parseUuidField(input.teamId, 'teamId'),
    projectId:
      form === 'resource' ? parseOptionalUuidField(input.projectId, 'projectId') : undefined,
    resourceId:
      form === 'resource' ? parseOptionalUuidField(input.resourceId, 'resourceId') : undefined,
    values,
    changed,
    discard,
    ...(preflight && { preflight }),
  }
}

export function parseCreateTeamInput(raw: unknown): CreateTeamInput {
  const obj = asPlainObject(raw, 'CreateTeamInput')
  const recoveryMode = obj.recoveryMode
  if (recoveryMode !== 'members-only' && recoveryMode !== 'company') {
    throw new TypeError('CreateTeamInput.recoveryMode must be members-only or company')
  }
  const verifiedCompanyFingerprint = parseOptionalStringField(
    obj.verifiedCompanyFingerprint,
    'CreateTeamInput.verifiedCompanyFingerprint',
    128,
  )
  return {
    instanceId: parseStringField(obj.instanceId, 'CreateTeamInput.instanceId', 128),
    name: parseStringField(obj.name, 'CreateTeamInput.name', 128),
    recoveryMode: recoveryMode as TeamRecoveryMode,
    ...(verifiedCompanyFingerprint !== undefined ? { verifiedCompanyFingerprint } : {}),
    recoveryDraftToken: parseStringField(
      obj.recoveryDraftToken,
      'CreateTeamInput.recoveryDraftToken',
      256,
    ),
    confirmedGroups: parseConfirmedGroups(obj.confirmedGroups, 'CreateTeamInput.confirmedGroups'),
  }
}

export function parseCreateInviteInput(raw: unknown): CreateInviteInput {
  const obj = asPlainObject(raw, 'CreateInviteInput')
  const targetAccountId = parseOptionalUuidField(
    obj.targetAccountId,
    'CreateInviteInput.targetAccountId',
  )
  const targetLabel = parseOptionalStringField(
    obj.targetLabel,
    'CreateInviteInput.targetLabel',
    128,
  )
  const projectId = parseOptionalUuidField(obj.projectId, 'CreateInviteInput.projectId')
  return {
    teamId: parseUuidField(obj.teamId, 'CreateInviteInput.teamId'),
    ...(targetAccountId !== undefined ? { targetAccountId } : {}),
    ...(targetLabel !== undefined ? { targetLabel } : {}),
    ...(projectId !== undefined ? { projectId } : {}),
  }
}

export function parseApproveDeviceInput(
  raw: unknown,
): Parameters<TeamsApi['approveDeviceRequest']>[0] {
  const obj = asPlainObject(raw, 'approveDeviceRequest')
  const method = obj.method
  if (
    method !== 'own-qr' &&
    method !== 'own-sas' &&
    method !== 'invite-link' &&
    method !== 'admin-sas'
  ) {
    throw new TypeError('approveDeviceRequest.method is invalid')
  }
  const scannedQrPayload = parseOptionalStringField(
    obj.scannedQrPayload,
    'approveDeviceRequest.scannedQrPayload',
    2048,
  )
  let confirmedSafetyCodeGroups: string[] | undefined
  if (obj.confirmedSafetyCodeGroups !== undefined) {
    if (
      !Array.isArray(obj.confirmedSafetyCodeGroups) ||
      obj.confirmedSafetyCodeGroups.length !== 3
    ) {
      throw new TypeError('approveDeviceRequest.confirmedSafetyCodeGroups must contain 3 groups')
    }
    confirmedSafetyCodeGroups = obj.confirmedSafetyCodeGroups.map((g, idx) => {
      if (typeof g !== 'string' || !SAS_GROUP_RE.test(g.trim())) {
        throw new TypeError(
          `approveDeviceRequest.confirmedSafetyCodeGroups[${idx}] must be 5 digits`,
        )
      }
      return g.trim()
    })
  }
  return {
    teamId: parseUuidField(obj.teamId, 'approveDeviceRequest.teamId'),
    requestId: parseUuidField(obj.requestId, 'approveDeviceRequest.requestId'),
    method,
    projectId: parseOptionalUuidField(obj.projectId, 'approveDeviceRequest.projectId') ?? null,
    ...(scannedQrPayload !== undefined ? { scannedQrPayload } : {}),
    ...(confirmedSafetyCodeGroups !== undefined ? { confirmedSafetyCodeGroups } : {}),
  }
}

export function parseRemoveOrSuspendInput(
  raw: unknown,
): Parameters<TeamsApi['removeOrSuspendMember']>[0] {
  const obj = asPlainObject(raw, 'removeOrSuspendMember')
  const action = obj.action
  if (action !== 'remove' && action !== 'suspend') {
    throw new TypeError('removeOrSuspendMember.action must be remove or suspend')
  }
  const force = parseOptionalBooleanField(obj.force, 'removeOrSuspendMember.force')
  return {
    teamId: parseUuidField(obj.teamId, 'removeOrSuspendMember.teamId'),
    accountId: parseUuidField(obj.accountId, 'removeOrSuspendMember.accountId'),
    action,
    ...(force !== undefined ? { force } : {}),
  }
}

export function parseRecoverTeamInput(
  raw: unknown,
): Parameters<TeamsApi['recoverTeamWithCode']>[0] {
  const obj = asPlainObject(raw, 'recoverTeamWithCode')
  if (obj.retryPending !== undefined) {
    return {
      teamId: parseUuidField(obj.teamId, 'recoverTeamWithCode.teamId'),
      retryPending: parseUuidField(obj.retryPending, 'recoverTeamWithCode.retryPending'),
    }
  }
  return {
    teamId: parseUuidField(obj.teamId, 'recoverTeamWithCode.teamId'),
    recoveryCode: parseStringField(obj.recoveryCode, 'recoverTeamWithCode.recoveryCode', 256),
    newRecoveryDraftToken: parseStringField(
      obj.newRecoveryDraftToken,
      'recoverTeamWithCode.newRecoveryDraftToken',
      256,
    ),
    confirmedGroups: parseConfirmedGroups(
      obj.confirmedGroups,
      'recoverTeamWithCode.confirmedGroups',
    ),
  }
}

export function parseRotateTeamRecoveryInput(
  raw: unknown,
): Parameters<TeamsApi['rotateTeamRecoveryCode']>[0] {
  const obj = asPlainObject(raw, 'rotateTeamRecoveryCode')
  return {
    teamId: parseUuidField(obj.teamId, 'rotateTeamRecoveryCode.teamId'),
    recoveryDraftToken: parseStringField(
      obj.recoveryDraftToken,
      'rotateTeamRecoveryCode.recoveryDraftToken',
      256,
    ),
    confirmedGroups: parseConfirmedGroups(
      obj.confirmedGroups,
      'rotateTeamRecoveryCode.confirmedGroups',
    ),
  }
}

export function parseRecoverEmptyProjectInput(
  raw: unknown,
): Parameters<TeamsApi['recoverEmptyProjectWithCode']>[0] {
  const obj = asPlainObject(raw, 'recoverEmptyProjectWithCode')
  return {
    teamId: parseUuidField(obj.teamId, 'recoverEmptyProjectWithCode.teamId'),
    projectId: parseUuidField(obj.projectId, 'recoverEmptyProjectWithCode.projectId'),
    recoveryCode: parseStringField(
      obj.recoveryCode,
      'recoverEmptyProjectWithCode.recoveryCode',
      256,
    ),
    newLeadAccountId: parseUuidField(
      obj.newLeadAccountId,
      'recoverEmptyProjectWithCode.newLeadAccountId',
    ),
  }
}

export function parsePrepareTransferAcceptInput(
  raw: unknown,
): Parameters<TeamsApi['prepareTransferAccept']>[0] {
  const obj = asPlainObject(raw, 'prepareTransferAccept')
  return {
    teamId: parseUuidField(obj.teamId, 'prepareTransferAccept.teamId'),
    recoveryDraftToken: parseStringField(
      obj.recoveryDraftToken,
      'prepareTransferAccept.recoveryDraftToken',
      256,
    ),
    confirmedGroups: parseConfirmedGroups(
      obj.confirmedGroups,
      'prepareTransferAccept.confirmedGroups',
    ),
  }
}

export function parseExecuteOwnerTransferInput(
  raw: unknown,
): Parameters<TeamsApi['executeOwnerTransfer']>[0] {
  const obj = asPlainObject(raw, 'executeOwnerTransfer')
  const oldRecoveryCode = parseOptionalStringField(
    obj.oldRecoveryCode,
    'executeOwnerTransfer.oldRecoveryCode',
    256,
  )
  return {
    teamId: parseUuidField(obj.teamId, 'executeOwnerTransfer.teamId'),
    newOwnerAccountId: parseUuidField(
      obj.newOwnerAccountId,
      'executeOwnerTransfer.newOwnerAccountId',
    ),
    ...(oldRecoveryCode !== undefined ? { oldRecoveryCode } : {}),
  }
}

export function parseCreateProjectInput(raw: unknown): CreateProjectInput {
  const obj = asPlainObject(raw, 'CreateProjectInput')
  const enableProjectRecovery = parseBooleanField(
    obj.enableProjectRecovery,
    'CreateProjectInput.enableProjectRecovery',
  )
  const description = parseOptionalStringField(
    obj.description,
    'CreateProjectInput.description',
    1024,
  )
  const recoveryDraftToken = parseOptionalStringField(
    obj.recoveryDraftToken,
    'CreateProjectInput.recoveryDraftToken',
    256,
  )
  const confirmedGroups =
    obj.confirmedGroups !== undefined
      ? parseConfirmedGroups(obj.confirmedGroups, 'CreateProjectInput.confirmedGroups')
      : undefined
  return {
    teamId: parseUuidField(obj.teamId, 'CreateProjectInput.teamId'),
    ...(obj.instanceId !== undefined && {
      instanceId: parseStringField(obj.instanceId, 'CreateProjectInput.instanceId', 128),
    }),
    ...(obj.myAccountId !== undefined && {
      myAccountId: parseUuidField(obj.myAccountId, 'CreateProjectInput.myAccountId'),
    }),
    ...(obj.attemptId !== undefined && {
      attemptId: parseUuidField(obj.attemptId, 'CreateProjectInput.attemptId'),
    }),
    name: parseStringField(obj.name, 'CreateProjectInput.name', 128),
    ...(description !== undefined ? { description } : {}),
    enableProjectRecovery,
    ...(recoveryDraftToken !== undefined ? { recoveryDraftToken } : {}),
    ...(confirmedGroups !== undefined ? { confirmedGroups } : {}),
  }
}

export function parseUpdateProjectMetadataInput(raw: unknown): UpdateProjectMetadataInput {
  const obj = asPlainObject(raw, 'UpdateProjectMetadataInput')
  const name = parseStringField(obj.name, 'UpdateProjectMetadataInput.name', 128).trim()
  const description = parseOptionalStringField(
    obj.description,
    'UpdateProjectMetadataInput.description',
    2048,
  )?.trim()
  // Project records limit the encoded bytes, even when the text fits the field above.
  if (!name || Buffer.byteLength(name) > 128 || Buffer.byteLength(description ?? '') > 2048) {
    throw new TypeError('Invalid project name or description')
  }
  return {
    teamId: parseUuidField(obj.teamId, 'UpdateProjectMetadataInput.teamId'),
    projectId: parseUuidField(obj.projectId, 'UpdateProjectMetadataInput.projectId'),
    name,
    ...(description ? { description } : {}),
  }
}

export function parseSetProjectMemberRoleInput(
  raw: unknown,
): Parameters<TeamsApi['setProjectMemberRole']>[0] {
  const obj = asPlainObject(raw, 'setProjectMemberRole')
  const role = obj.role
  if (role !== 'lead' && role !== 'member') {
    throw new TypeError('setProjectMemberRole.role must be lead or member')
  }
  return {
    teamId: parseUuidField(obj.teamId, 'setProjectMemberRole.teamId'),
    projectId: parseUuidField(obj.projectId, 'setProjectMemberRole.projectId'),
    accountId: parseUuidField(obj.accountId, 'setProjectMemberRole.accountId'),
    role: role as ProjectRole,
  }
}

export function parseRotateProjectRecoveryInput(
  raw: unknown,
): Parameters<TeamsApi['rotateProjectRecoveryCode']>[0] {
  const obj = asPlainObject(raw, 'rotateProjectRecoveryCode')
  return {
    teamId: parseUuidField(obj.teamId, 'rotateProjectRecoveryCode.teamId'),
    projectId: parseUuidField(obj.projectId, 'rotateProjectRecoveryCode.projectId'),
    recoveryDraftToken: parseStringField(
      obj.recoveryDraftToken,
      'rotateProjectRecoveryCode.recoveryDraftToken',
      256,
    ),
    confirmedGroups: parseConfirmedGroups(
      obj.confirmedGroups,
      'rotateProjectRecoveryCode.confirmedGroups',
    ),
  }
}

export function parseRegisterRepoInput(raw: unknown): RegisterRepoInput {
  const obj = asPlainObject(raw, 'RegisterRepoInput')
  const hostType = obj.hostType
  if (
    hostType !== 'github' &&
    hostType !== 'gitlab' &&
    hostType !== 'gitea' &&
    hostType !== 'custom'
  ) {
    throw new TypeError('RegisterRepoInput.hostType is invalid')
  }
  const repoId = parseOptionalUuidField(obj.repoId, 'RegisterRepoInput.repoId')
  const immutableRepoId = parseOptionalStringField(
    obj.immutableRepoId,
    'RegisterRepoInput.immutableRepoId',
    256,
  )
  const defaultBranch = parseOptionalStringField(
    obj.defaultBranch,
    'RegisterRepoInput.defaultBranch',
    256,
  )
  const displayName = parseOptionalStringField(
    obj.displayName,
    'RegisterRepoInput.displayName',
    256,
  )
  return {
    teamId: parseUuidField(obj.teamId, 'RegisterRepoInput.teamId'),
    projectId: parseUuidField(obj.projectId, 'RegisterRepoInput.projectId'),
    ...(repoId !== undefined ? { repoId } : {}),
    hostType: hostType as GitHostType,
    remoteUrl: parseStringField(obj.remoteUrl, 'RegisterRepoInput.remoteUrl', 1024),
    ...(immutableRepoId !== undefined ? { immutableRepoId } : {}),
    ...(defaultBranch !== undefined ? { defaultBranch } : {}),
    ...(displayName !== undefined ? { displayName } : {}),
  }
}

export function parsePublishResourceInput(raw: unknown): PublishResourceInput {
  const obj = asPlainObject(raw, 'PublishResourceInput')
  const scope = obj.scope
  if (scope !== 'team' && scope !== 'project') {
    throw new TypeError('PublishResourceInput.scope must be team or project')
  }
  const kind = obj.kind
  if (kind !== 'skill' && kind !== 'prompt') {
    throw new TypeError('PublishResourceInput.kind must be skill or prompt')
  }
  const projectId = parseOptionalUuidField(obj.projectId, 'PublishResourceInput.projectId')
  const resourceId = parseOptionalUuidField(obj.resourceId, 'PublishResourceInput.resourceId')
  const summary = parseOptionalStringField(obj.summary, 'PublishResourceInput.summary', 512)
  return {
    teamId: parseUuidField(obj.teamId, 'PublishResourceInput.teamId'),
    scope: scope as TeamResourceScope,
    ...(projectId !== undefined ? { projectId } : {}),
    ...(resourceId !== undefined ? { resourceId } : {}),
    kind: kind as TeamResourceKind,
    name: parseStringField(obj.name, 'PublishResourceInput.name', 128),
    body: parseStringField(obj.body, 'PublishResourceInput.body', 262_144),
    ...(obj.checkId !== undefined && { checkId: parseUuidField(obj.checkId, 'checkId') }),
    ...(obj.reviewed !== undefined && { reviewed: parseDraftBase(obj.reviewed) }),
    ...(summary !== undefined ? { summary } : {}),
  }
}

export function parseActivateProjectResourcesInput(
  raw: unknown,
): Parameters<TeamsApi['activateProjectResources']>[0] {
  const obj = asPlainObject(raw, 'activateProjectResources')
  if (!Array.isArray(obj.entries) || obj.entries.length > 256) {
    throw new TypeError('activateProjectResources.entries must be an array of at most 256 items')
  }
  const entries = obj.entries.map((item, idx) => {
    const entry = asPlainObject(item, `activateProjectResources.entries[${idx}]`)
    const scope = entry.scope
    if (scope !== 'team' && scope !== 'project') {
      throw new TypeError(`activateProjectResources.entries[${idx}].scope must be team or project`)
    }
    const version = entry.version
    if (
      typeof version !== 'number' ||
      !Number.isInteger(version) ||
      version < 1 ||
      version > Number.MAX_SAFE_INTEGER
    ) {
      throw new TypeError(
        `activateProjectResources.entries[${idx}].version must be a positive integer`,
      )
    }
    const digestHex = parseStringField(
      entry.digestHex,
      `activateProjectResources.entries[${idx}].digestHex`,
      64,
      64,
    ).toLowerCase()
    if (!HEX_64_RE.test(digestHex)) {
      throw new TypeError(`activateProjectResources.entries[${idx}].digestHex must be 64 hex chars`)
    }
    return {
      resourceId: parseUuidField(
        entry.resourceId,
        `activateProjectResources.entries[${idx}].resourceId`,
      ),
      scope: scope as TeamResourceScope,
      version,
      digestHex,
    }
  })
  return {
    teamId: parseUuidField(obj.teamId, 'activateProjectResources.teamId'),
    projectId: parseUuidField(obj.projectId, 'activateProjectResources.projectId'),
    entries,
  }
}

export function parseWithdrawResourceInput(raw: unknown): WithdrawResourceInput {
  const obj = asPlainObject(raw, 'WithdrawResourceInput')
  const scope = obj.scope
  if (scope !== 'team' && scope !== 'project') {
    throw new TypeError('WithdrawResourceInput.scope must be team or project')
  }
  const resourceScope = obj.resourceScope
  if (resourceScope !== 'team' && resourceScope !== 'project') {
    throw new TypeError('WithdrawResourceInput.resourceScope must be team or project')
  }
  const reason = obj.reason
  if (
    reason !== 'superseded' &&
    reason !== 'security' &&
    reason !== 'policy' &&
    reason !== 'other'
  ) {
    throw new TypeError('WithdrawResourceInput.reason is invalid')
  }
  const mode = obj.mode
  if (mode !== 'block-new' && mode !== 'security-stop') {
    throw new TypeError('WithdrawResourceInput.mode is invalid')
  }
  const version = obj.version
  if (
    typeof version !== 'number' ||
    !Number.isInteger(version) ||
    version < 1 ||
    version > Number.MAX_SAFE_INTEGER
  ) {
    throw new TypeError('WithdrawResourceInput.version must be a positive integer')
  }
  const projectId = parseOptionalUuidField(obj.projectId, 'WithdrawResourceInput.projectId')
  return {
    teamId: parseUuidField(obj.teamId, 'WithdrawResourceInput.teamId'),
    scope: scope as TeamResourceScope,
    ...(projectId !== undefined ? { projectId } : {}),
    resourceId: parseUuidField(obj.resourceId, 'WithdrawResourceInput.resourceId'),
    resourceScope: resourceScope as TeamResourceScope,
    version,
    reason: reason as TeamResourceWithdrawalReason,
    mode: mode as TeamResourceWithdrawalMode,
  }
}

type RestoredListArgs =
  | Parameters<NonNullable<TeamsApi['republishRestoredList']>>
  | Parameters<NonNullable<TeamsApi['rebuildRestoredList']>>

export function parseRestoredListArgs(
  teamId: unknown,
  projectId: unknown,
  request: unknown,
): RestoredListArgs {
  // Only an explicit null selects the team's own list. Activations always belong to a project.
  const team = parseUuidField(teamId, 'teamId')
  const project = projectId === null ? null : parseUuidField(projectId, 'projectId')
  // Older callers pass a bare kind. A rebuild requires a separate, versioned choice.
  let kind = request
  let version: number | undefined
  if (typeof request !== 'string') {
    const input = asPlainObject(request, 'rebuildRestoredList')
    const { publishedVersion } = input
    if (
      input.action !== 'rebuild' ||
      Object.keys(input).length !== 3 ||
      !['action', 'kind', 'publishedVersion'].every((key) => Object.hasOwn(input, key)) ||
      typeof publishedVersion !== 'number' ||
      !Number.isSafeInteger(publishedVersion) ||
      publishedVersion < 1
    ) {
      throw new TypeError('Invalid request to rebuild a list')
    }
    kind = input.kind
    version = publishedVersion
  }
  if (kind !== 'withdrawals' && kind !== 'activations') throw new TypeError('Invalid list kind')
  if (kind === 'activations' && project === null) {
    throw new TypeError('A project is required for activations')
  }
  return version === undefined ? [team, project, kind] : [team, project, kind, version]
}

const ROLLED_BACK_KINDS = [
  'project-info',
  'repo',
  'resource',
  'activations',
  'withdrawals',
] as const

/** Every record of a team and its projects can go back, so the list may be a long one. */
export function parseRolledBackItems(raw: unknown): TeamRolledBackItem[] {
  if (!Array.isArray(raw) || raw.length < 1 || raw.length > 10_000) {
    throw new TypeError('acceptRolledBack.shown must be an array of 1 to 10000 items')
  }
  return raw.map((value: unknown, idx) => {
    const label = `acceptRolledBack.shown[${idx}]`
    const item = asPlainObject(value, label)
    const kind = ROLLED_BACK_KINDS.find((known) => known === item.kind)
    if (!kind) throw new TypeError(`${label}.kind is invalid`)
    const { known, found } = item
    if (!Number.isSafeInteger(known) || !Number.isSafeInteger(found)) {
      throw new TypeError(`${label} must name two versions`)
    }
    if (!((found as number) >= 0 && (found as number) < (known as number))) {
      throw new TypeError(`${label}.found must be an older version`)
    }
    return {
      kind,
      id: parseUuidField(item.id, `${label}.id`),
      projectId:
        item.projectId === null ? null : parseUuidField(item.projectId, `${label}.projectId`),
      known: known as number,
      found: found as number,
    }
  })
}
