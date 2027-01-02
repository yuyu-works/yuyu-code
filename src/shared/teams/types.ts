// Shared contracts for team workspaces, device enrollment, key handoff, recovery, rotation,
// repository binding, and plain-text resource publishing across main, preload, renderer, and web.

export type TeamRole = 'owner' | 'admin' | 'member'
export type ProjectRole = 'lead' | 'member'
export type TeamRecoveryMode = 'members-only' | 'company'
export type TeamDeviceKind =
  'computer' | 'phone' | 'team-recovery' | 'project-recovery' | 'company-recovery'
export type TeamApprovalMethod =
  'genesis' | 'own-qr' | 'own-sas' | 'invite-link' | 'admin-sas' | 'recovery'

export type TeamMemberStatus =
  'active' | 'waiting-key' | 'pending-confirm' | 'suspended' | 'removed'

export type MyTeamDeviceStatus =
  | 'approved'
  | 'pending-enroll'
  | 'waiting-approval'
  | 'needs-method4-confirm'
  | 'revoked'
  | 'removed'
  | 'keyring-unavailable'
  /** A browser, which is no device of a team and holds none of its keys. */
  | 'browser'

export type TeamErrorCode =
  | 'client_upgrade_required'
  | 'keyring_unavailable'
  | 'desktop_only'
  | 'offline_only'
  | 'unauthorized'
  | 'device_not_allowed'
  | 'reauth_required'
  | 'not_found'
  | 'chain_conflict'
  | 'rekey_pending'
  | 'restore_replay_mode'
  /** The server is no longer being restored, so it takes no records back. */
  | 'restore_over'
  /** A record on the server ends before the one here, so what it has of the rest is no use yet. */
  | 'records_missing'
  /** What went back is not what the user was shown. */
  | 'rolled_back_changed'
  /** The server went back to an older version of this list and refuses any that follows. */
  | 'list_rolled_back'
  | 'list_original_needed'
  | 'list_withdrawals_incomplete'
  | 'last_lead'
  | 'team_owner'
  | 'last_member'
  | 'recovery_unknown'
  | 'recovery_expired'
  | 'recovery_missing_keys'
  | 'invalid_code'
  | 'wrong_device_code'
  | 'project_changed'
  | 'member_has_device'
  | 'sas_mismatch'
  | 'sas_expired'
  | 'check_started'
  | 'already_approved'
  | 'scan_answered'
  | 'request_expired'
  | 'anchor_mismatch'
  | 'preview_mismatch'
  | 'scope_locked'
  | 'device_limit'
  | 'rate_limited'
  | 'too_many_requests'
  | 'owner_device'
  | 'last_device'
  | 'storage_full'
  | 'team_limit'
  | 'project_limit'
  | 'new_owner_limit'
  | 'validation'
  | 'needs_server'
  | 'needs_sign_in'
  | 'network'
  | 'service'

export type TeamActionResult<T = void> =
  | { ok: true; data: T }
  | {
      ok: false
      code: TeamErrorCode
      /** Ownership limit, when the server reports it on team creation. */
      limit?: number
      retryAfterMs?: number
      message?: string
      /** Local owner recovery only. Keep the displayed replacement while the write is uncertain. */
      recoveryDraft?: 'discard' | 'pending'
      projectIds?: string[]
      /** With `wrong_device_code`: the request the code belongs to. */
      requestId?: string
    }

/**
 * Where the content shown came from. `partial`: some of it could not be read just now and is the
 * last known. `offline` and `signed-out`: all of it is, and nothing can be changed.
 */
export type TeamConnection = 'online' | 'partial' | 'offline' | 'signed-out'

/** Something shared of which the server has only an older version than the newest one known here. */
export interface TeamRolledBackItem {
  kind: 'project-info' | 'repo' | 'resource' | 'activations' | 'withdrawals'
  id: string
  /** Null for what belongs to the team itself. */
  projectId: string | null
  /** The newest version known here. */
  known: number
  /** The newest version on the server, 0 when it has none. */
  found: number
}

/** A list accepted at an older version on this device and still awaiting publication. */
export interface TeamRestoredList {
  projectId: string | null
  kind: 'activations' | 'withdrawals'
  /** The version on the signed chain, not the one the backup happened to keep. */
  publishedVersion?: number
}

export interface TeamScopeLockState {
  /** Identifies the standing team alarm across refreshes and restarts. */
  alarmId?: string
  /** The declined device belongs to the owner. Used only for the recovery notice. */
  ownerDevice?: boolean
  level: 'none' | 'locked' | 'alarm'
  reasonCode?: string
  message?: string
  detectedAt?: number
  /** With `content_rolled_back`: all that went back in this team or project. */
  rolledBack?: TeamRolledBackItem[]
}

export interface Method4PreviewConfirmation {
  previewRecovery: TeamRecoveryMode
  previewCompanyFingerprint: string | null
  verifiedRecovery: TeamRecoveryMode
  verifiedCompanyFingerprint: string | null
  mismatch: boolean
}

export interface TeamDeviceResetNotice {
  accountId: string
  displayName: string | null
  detectedAt: number
}

export interface TeamSummary {
  teamId: string
  instanceId: string
  instanceName: string
  instanceOrigin: string
  company: boolean
  name: string
  myAccountId: string
  myRole: TeamRole
  recoveryMode: TeamRecoveryMode
  companyRecoveryFingerprint: string | null
  memberCount: number
  /** True only for a member list read from this server in the current pass. */
  membersCurrent?: boolean
  projectCount: number
  myDeviceId: string | null
  myDeviceFingerprint: string | null
  myDeviceStatus: MyTeamDeviceStatus
  chainSeq: number
  keyEpoch: number
  missingPreJoinKeys?: boolean
  rekeyPending: boolean
  /** This computer still has to verify its own recovery commit. */
  pendingRecovery?: true
  pendingRecoveryId?: string
  rekeyPendingSince: number | null
  restoreReplayMode: boolean
  /** The restored server does not have this account in the team, and nobody can say yet for good. */
  missingInRestore?: boolean
  lockState: TeamScopeLockState
  pendingApprovalsCount: number
  deviceResetNotices: TeamDeviceResetNotice[]
  method4Confirmation: Method4PreviewConfirmation | null
  connection: TeamConnection
  /** Only while the running version cannot use this team. */
  updateRequired?: true
  /** The server has shut this computer out of the team until it is enrolled again. */
  deviceNotAllowed?: boolean
  /** When the server last answered, in ms; null when it never has on this computer. */
  syncedAt: number | null
  removedInfo?: {
    deviceRevoked?: 'self' | 'other'
    byName: string | null
    at: number | null
    keysCleared: boolean
  }
}

export interface TeamMemberRecord {
  accountId: string
  /** Null while the server has given no name. An account's ID is never shown for one. */
  displayName: string | null
  role: TeamRole
  status: TeamMemberStatus
  /** Older company servers omit the account's status. */
  accountStatus?: 'active' | 'disabled'
  /** The server accepted the restoration but this computer still has the previous member list. */
  restorePending?: true
  deviceCount: number
  projectIds: string[]
  joinedAt: number | null
}

export interface TeamDeviceRecord {
  deviceId: string
  accountId: string | null
  ownerName: string | null
  kind: TeamDeviceKind
  fingerprint: string
  addedSeq: number
  revoked: boolean
  isCurrentDevice: boolean
  custodianAccountId?: string | null
  projectId?: string | null
}

export interface TeamInviteRecord {
  inviteId: string
  teamId: string
  inviterId?: string | null
  targetAccountId: string | null
  targetLabel: string | null
  claimedBy?: string | null
  projectId: string | null
  projectName: string | null
  status: 'open' | 'pending' | 'claimed' | 'revoked' | 'expired'
  webLink: string
  /** Populated locally only on the inviter's device for directed invites; never sent to server. */
  nativeLink: string | null
  /** Four-part `<token>.<v>.<seq>.<hash>` copyable code for directed invites. */
  fourPartCode: string | null
  expiresAt: string
  createdAt: string
}

export interface TeamSasChallengeView {
  approverAccountId: string
  approverName: string | null
  approverDeviceId: string
  approverFingerprint: string
  nonceBase64: string
  expiresAt: string
}

export interface TeamEnrollmentRequestView {
  requestId: string
  accountId: string
  accountName: string | null
  deviceId: string
  kind: 'computer' | 'phone'
  fingerprint: string
  inviteId: string | null
  hasLinkMac: boolean
  linkMacVerified: boolean
  isOwnDevice: boolean
  /** The project that the approval also lets a new member into. The approver has to see it. */
  projectId: string | null
  isAllDevicesLostReset: boolean
  revealed: boolean
  approverChallengeSent: boolean
  checkExpiresAt?: string
  /** The 10 minutes of the check this device started are over; only a new request can be checked. */
  checkTimedOut: boolean
  expiresAt: string
}

export interface MyPendingEnrollmentView {
  requestId: string
  deviceId: string
  fingerprint: string
  /** What another device of the account scans. Null when only a safety code counts. */
  qrPayload: string | null
  inviteId: string | null
  hasLinkMac: boolean
  challenges: TeamSasChallengeView[]
  lockedApproverDeviceId: string | null
  revealed: boolean
  safetyCode: string | null
  /** The user has said that the approver has the same code. */
  codeConfirmed: boolean
  /** True when the 48-hour enrollment request expired or was withdrawn on the server. */
  expired?: boolean
  /** True when the 10-minute SAS check timed out after locking/revealing. */
  sasTimedOut?: boolean
  expiresAt: string
}

export interface TeamPendingTransferAcceptView {
  accountId: string
  accountName: string | null
  acceptDeviceId: string
  acceptDeviceFingerprint: string | null
  oldRecoveryDeviceId: string
  newRecoveryFingerprint: string
  issuedTeamSeq: number
  issuedTeamHeadStale: boolean
  expiresAt: string
  isMyAcceptance: boolean
}

export interface TeamRekeyTaskView {
  id: string
  projectId: string | null
  reason: string
  targetAccountId: string | null
  targetDeviceId: string | null
  createdAt: string
}

export type GitHostType = 'github' | 'gitlab' | 'gitea' | 'custom'

export interface DecryptedRepoLocator {
  repoId: string
  hostType: GitHostType
  canonicalUrl: string
  immutableRepoId?: string
  defaultBranch?: string
  displayName?: string
  version: number
  marked?: boolean
}

export type LocalRepoBindingStatus =
  'unbound' | 'bound' | 'needs-rebind' | 'needs-sync' | 'fork-mismatch' | 'host-disallowed'

export interface LocalRepoBindingRecord {
  projectId: string
  repoId: string
  localPath: string
  remoteName: string
  detectedRemoteUrl: string | null
  detectedBranch: string | null
  baselineCommit: string | null
  status: LocalRepoBindingStatus
  statusDetail?: string
  checkedAt: number
}

export interface TeamProjectMemberRecord {
  accountId: string
  displayName: string | null
  role: ProjectRole
  unconfirmed?: boolean
  blocked?: boolean
}

export interface TeamProjectSummary {
  projectId: string
  teamId: string
  code: string
  name: string | null
  description: string | null
  myRole: ProjectRole | null
  leadCount: number
  memberCount: number
  leaderless: boolean
  empty: boolean
  members: TeamProjectMemberRecord[]
  pendingInvitees?: string[]
  /** Who accepted could not be read just now, so `pendingInvitees` is as last known. */
  pendingInviteesUnread?: true
  hasProjectRecovery: boolean
  projectRecoveryCustodianId: string | null
  projectRecoveryCustodianName: string | null
  chainSeq: number
  keyEpoch: number
  missingPreJoinKeys?: boolean
  rekeyPending: boolean
  /** The team has resumed writes but this project still needs its records compared. */
  restorePending?: boolean
  recovering: boolean
  writesPaused: boolean
  markedPublicationsCount: number
  repo: DecryptedRepoLocator | null
  localBinding: LocalRepoBindingRecord | null
  activeResourcesCount: number
  lockState: TeamScopeLockState
}

export type TeamResourceKind = 'skill' | 'prompt'
export type TeamResourceScope = 'team' | 'project'
export type TeamResourceWithdrawalReason = 'superseded' | 'security' | 'policy' | 'other'
export type TeamResourceWithdrawalMode = 'block-new' | 'security-stop'

export interface TeamResourceWithdrawalInfo {
  reason: TeamResourceWithdrawalReason
  mode: TeamResourceWithdrawalMode
  fromScope: TeamResourceScope
}

export interface DecryptedResourceVersion {
  resourceId: string
  scope: TeamResourceScope
  projectId: string | null
  kind: TeamResourceKind
  name: string
  body: string
  summary: string | null
  version: number
  digestHex: string
  authorDeviceId: string
  createdAt: string
  /** True when pinned in the verified type-4 activation table (any project for team scope) and not withdrawn. */
  active: boolean
  /** Project IDs whose verified type-4 activation table currently activates this version. */
  activeProjectIds?: string[]
  withdrawn: TeamResourceWithdrawalInfo | null
  marked: boolean
}

export interface TeamPostRemovalChecklist {
  memberAccountId: string
  memberName: string | null
  removedAt: number
  revokedDeviceCount: number
  rotatedProjects: Array<{
    projectId: string
    projectName: string
    status: 'rotated' | 'pending' | 'empty-needs-recovery'
    recipientCount: number
  }>
  externalItems: Array<{
    id: string
    kind: 'git' | 'model'
    host: string
    markedDone: boolean
  }>
}

export interface TeamDetailSnapshot {
  summary: TeamSummary
  members: TeamMemberRecord[]
  invites: TeamInviteRecord[]
  devices: TeamDeviceRecord[]
  enrollmentRequests: TeamEnrollmentRequestView[]
  myPendingEnrollment: MyPendingEnrollmentView | null
  transferAccepts: TeamPendingTransferAcceptView[]
  rekeyTasks: TeamRekeyTaskView[]
  projects: TeamProjectSummary[]
  resources: DecryptedResourceVersion[]
  restoredLists?: TeamRestoredList[]
  postRemovalChecklists: TeamPostRemovalChecklist[]
  companyRecoveryNotice?: {
    fromOwnerName: string | null
    toOwnerName: string | null
    seq: number
  } | null
}

export interface TeamsSnapshot {
  activeTeamId: string | null
  keyringAvailable: boolean
  isWebShrinkOnly: boolean
  /**
   * Whether each server's list of the account's teams came when last asked for. Without `read` a
   * server that has no team in `teams` may still have one.
   */
  teamLists: Record<string, 'read' | 'failed' | 'update-required'>
  /** Servers that asked the current account to update before creating a team. */
  creationUpdates?: string[]
  teams: TeamSummary[]
  byTeamId: Record<string, TeamDetailSnapshot>
}

export interface RecoveryCodeChallengeGroup {
  /** 1-based group index among the 14 Crockford groups (after the 4-char prefix). */
  index: number
  expected: string
}

export interface PreparedRecoveryCode {
  /** Formatted code (e.g. `YTRK-XXXX-...`) shown once for user transcription. */
  code: string
  /** Derived 6-group 5-digit fingerprint of the recovery identity. */
  fingerprint: string
  /** Four randomly selected groups the user must transcribe back to confirm backup. */
  verifyGroups: RecoveryCodeChallengeGroup[]
  /** Opaque temporary token referencing the seed in main-process memory; never persisted to disk. */
  draftToken: string
}

/** What came of comparing this computer's records with a server that is being restored. */
export interface TeamRestoreReport {
  /** How many entries the server had lost and took back from here. */
  applied: number
  /**
   * Records that could not be compared, without a project for the team's own. `absent`: the server
   * does not have it, or not with this account in it. `conflict`: it went on differently there.
   * `refused`: the server does not take these entries for its own.
   */
  left: Array<{ projectId: string | null; reason: 'absent' | 'conflict' | 'refused' }>
}

export interface CreateTeamInput {
  instanceId: string
  name: string
  recoveryMode: TeamRecoveryMode
  /**
   * For `recoveryMode === 'company'`: the fingerprint that the owner got from IT. The server's
   * company recovery key has to have it, so it never comes from what the server says.
   */
  verifiedCompanyFingerprint?: string
  recoveryDraftToken: string
  confirmedGroups: Array<{ index: number; value: string }>
}

export interface CreateTeamResult {
  teamId: string
  /** An earlier, different submission succeeded. Let the owner check which code to keep. */
  previous?: { name: string; usedCurrentCode: boolean }
}

export interface CreateInviteInput {
  teamId: string
  targetAccountId?: string | null
  targetLabel?: string | null
  projectId?: string | null
}

export interface CreateProjectInput {
  teamId: string
  /** The desktop editor's account at the time it read the draft. */
  instanceId?: string
  myAccountId?: string
  /** Local identity of this project creation draft. Never part of the server request. */
  attemptId?: string
  name: string
  description?: string
  enableProjectRecovery: boolean
  recoveryDraftToken?: string
  confirmedGroups?: Array<{ index: number; value: string }>
}

export interface CreateProjectResult {
  projectId: string
  /** This draft already created a project, possibly with different text or recovery. */
  previous?: true
  /** This recovery code was not used for the project that was found. */
  unusedCode?: true
}

export interface UpdateProjectMetadataInput {
  teamId: string
  projectId: string
  name: string
  description?: string
}

export type ResourceDraftBase = Pick<DecryptedResourceVersion, 'version' | 'digestHex'>

export interface PublishResourceInput {
  /** One desktop submission, paired with the editor's final draft read. */
  checkId?: string
  /** Local review of the difference against this publication. Never sent to the server. */
  reviewed?: ResourceDraftBase
  teamId: string
  scope: TeamResourceScope
  projectId?: string | null
  resourceId?: string | null
  kind: TeamResourceKind
  name: string
  body: string
  summary?: string
}

export interface WithdrawResourceInput {
  teamId: string
  scope: TeamResourceScope
  projectId?: string | null
  resourceId: string
  resourceScope: TeamResourceScope
  version: number
  reason: TeamResourceWithdrawalReason
  mode: TeamResourceWithdrawalMode
}

export interface RegisterRepoInput {
  teamId: string
  projectId: string
  repoId?: string | null
  hostType: GitHostType
  remoteUrl: string
  immutableRepoId?: string
  defaultBranch?: string
  displayName?: string
}

export interface PlainTextDiffLine {
  kind: 'same' | 'added' | 'removed'
  text: string
}

export interface InviteChainPreview {
  instanceId: string
  instanceName: string
  origin: string
  teamId: string
  teamName: string
  inviterId: string
  inviterName: string | null
  projectId: string | null
  /** Names of projects are encrypted, so before joining there is only the code. */
  projectCode: string | null
  recoveryMode: TeamRecoveryMode
  companyRecoveryFingerprint: string | null
  method: 3 | 4
  anchorVerified: boolean
  expiresAt: string
}

export interface MembershipScope {
  teamId: string
  /** These identify the signed-in account that saw the question. Neither goes in the request. */
  instanceId: string
  myAccountId: string
  /** Only an explicit null means the entire team. */
  projectId: string | null
}

/** Only the team and the suspended member go to the server. */
export interface RestoreMemberInput extends Omit<MembershipScope, 'projectId'> {
  accountId: string
}

export type RestoreMemberResult = TeamActionResult<void | { refreshPending: true }>

export interface LeaveMembershipInput extends MembershipScope {
  /** Null asks what would be left empty. An array confirms exactly those projects. */
  confirmedEmptyProjects: string[] | null
}

export type EmptyProjects = Array<{ id: string; code: string }>

/** Only a confirmed departure can have local cleanup outstanding. */
export type LeaveMembershipResult = TeamActionResult<EmptyProjects> & { cleanupPending?: true }

/** Unsubmitted desktop text only. Recovery, invitation and sign-in fields have no place here. */
export interface TeamFormFields {
  /** Shared across windows opening the same project creation draft. */
  attemptId?: string
  /** Original publication, retained in encrypted resource drafts across restarts. */
  base?: ResourceDraftBase
  name: string
  description?: string
  kind?: TeamResourceKind
  summary?: string
  body?: string
}

export interface TeamFormScope {
  instanceId: string
  myAccountId: string
  form: 'team' | 'project' | 'resource'
  teamId?: string
  projectId?: string
  resourceId?: string
}

export interface TeamFormRequest extends TeamFormScope {
  /** For a read before publication only. Never stored in the draft. */
  preflight?: { id: string; values: TeamFormFields }
  /** Omitted to read. A discard compares against the submitted values before removing them. */
  values?: TeamFormFields
  /** Per edited field, the value seen before editing. Only used by the desktop draft store. */
  changed?: Partial<TeamFormFields>
  discard?: boolean
}

/** Preload & web API for team workspaces, device enrollment, keys, recovery, binding, and resources. */
export interface TeamsApi {
  snapshot(): Promise<TeamsSnapshot>
  syncAll(): Promise<TeamsSnapshot>
  syncTeam(instanceId: string, teamId: string): Promise<TeamActionResult<TeamDetailSnapshot>>
  setActiveTeam(teamId: string | null): Promise<TeamsSnapshot>
  prepareRecoveryCode(kind: 3 | 4): Promise<TeamActionResult<PreparedRecoveryCode>>
  cancelRecoveryDraft(draftToken: string): Promise<void>
  /** Writes return the stored fields, or null if skipped. Storage failures reject. */
  formDraft?(input: TeamFormRequest): Promise<TeamFormFields | null>
  createTeam(input: CreateTeamInput): Promise<TeamActionResult<CreateTeamResult>>
  createInvite(input: CreateInviteInput): Promise<TeamActionResult<TeamInviteRecord>>
  revokeInvite(teamId: string, inviteId: string): Promise<TeamActionResult<void>>
  previewInviteWithChain(
    rawInput: string,
    explicitInstanceId?: string,
  ): Promise<TeamActionResult<InviteChainPreview>>
  joinAndEnrollFromInvite(
    rawInput: string,
    explicitInstanceId?: string,
    acknowledgedAlarmId?: string,
  ): Promise<
    TeamActionResult<{
      teamId: string
      status: 'active' | 'pending'
      /** Null when this computer is already approved, so nothing was claimed or requested. */
      requestId: string | null
    }>
  >
  startOwnDeviceEnrollment(
    teamId: string,
    explicitInstanceId?: string,
    acknowledgedAlarmId?: string,
  ): Promise<TeamActionResult<{ requestId: string }>>
  startSasChallenge(
    teamId: string,
    requestId: string,
  ): Promise<TeamActionResult<{ expiresAt: string }>>
  lockAndRevealSas(
    teamId: string,
    approverDeviceId: string,
  ): Promise<TeamActionResult<{ safetyCode: string }>>
  /** Whether the approver of this computer's request has the code that this computer shows. */
  answerSafetyCode(
    teamId: string,
    requestId: string,
    matches: boolean,
  ): Promise<TeamActionResult<void>>
  approveDeviceRequest(params: {
    teamId: string
    requestId: string
    method: 'own-qr' | 'own-sas' | 'invite-link' | 'admin-sas'
    /** The project that the approver was shown, if any. Refused when it is another one by now. */
    projectId?: string | null
    scannedQrPayload?: string
    confirmedSafetyCodeGroups?: string[]
  }): Promise<TeamActionResult<void>>
  confirmMethod4Join(teamId: string, accept: boolean): Promise<TeamActionResult<void>>
  changeMemberRole(
    teamId: string,
    accountId: string,
    newRole: Exclude<TeamRole, 'owner'>,
  ): Promise<TeamActionResult<void>>
  /** Available on desktop builds that can restore a suspended team member. */
  restoreMember?(input: RestoreMemberInput): Promise<RestoreMemberResult>
  removeOrSuspendMember(params: {
    teamId: string
    accountId: string
    action: 'remove' | 'suspend'
    force?: boolean
  }): Promise<TeamActionResult<TeamPostRemovalChecklist | null>>
  togglePostRemovalExternalItem(
    teamId: string,
    memberAccountId: string,
    itemId: string,
  ): Promise<TeamActionResult<void>>
  /** `last` says that the user knows that no approved device is left after this one. */
  revokeDevice(teamId: string, deviceId: string, last?: boolean): Promise<TeamActionResult<void>>
  rotateScopeKeys(teamId: string, projectId?: string | null): Promise<TeamActionResult<void>>
  recoverTeamWithCode(
    params:
      | { teamId: string; retryPending: string }
      | {
          teamId: string
          recoveryCode: string
          newRecoveryDraftToken: string
          confirmedGroups: Array<{ index: number; value: string }>
        },
  ): Promise<TeamActionResult<void>>
  rotateTeamRecoveryCode(params: {
    teamId: string
    recoveryDraftToken: string
    confirmedGroups: Array<{ index: number; value: string }>
  }): Promise<TeamActionResult<void>>
  recoverEmptyProjectWithCode(params: {
    teamId: string
    projectId: string
    recoveryCode: string
    newLeadAccountId: string
  }): Promise<TeamActionResult<{ batchesSubmitted: number }>>
  prepareTransferAccept(params: {
    teamId: string
    recoveryDraftToken: string
    confirmedGroups: Array<{ index: number; value: string }>
  }): Promise<TeamActionResult<{ expiresAt: string }>>
  revokeTransferAccept(teamId: string): Promise<TeamActionResult<void>>
  executeOwnerTransfer(params: {
    teamId: string
    newOwnerAccountId: string
    oldRecoveryCode?: string
  }): Promise<TeamActionResult<{ missingHistoryEpochs: number[] }>>
  /** Compares the team's record and those of its projects, and gives back what the server lost. */
  replayRestoreHistory(teamId: string): Promise<TeamActionResult<TeamRestoreReport>>
  /** Available in the desktop app only. */
  leave?(input: LeaveMembershipInput): Promise<LeaveMembershipResult>
  createProject(input: CreateProjectInput): Promise<TeamActionResult<CreateProjectResult>>
  /** Only the desktop app can publish project details. */
  updateProjectMetadata?(input: UpdateProjectMetadataInput): Promise<TeamActionResult<void>>
  setProjectMemberRole(params: {
    teamId: string
    projectId: string
    accountId: string
    role: ProjectRole
  }): Promise<TeamActionResult<void>>
  removeProjectMember(
    teamId: string,
    projectId: string,
    accountId: string,
  ): Promise<TeamActionResult<void>>
  rotateProjectRecoveryCode(params: {
    teamId: string
    projectId: string
    recoveryDraftToken: string
    confirmedGroups: Array<{ index: number; value: string }>
  }): Promise<TeamActionResult<void>>
  registerProjectRepo(input: RegisterRepoInput): Promise<TeamActionResult<{ repoId: string }>>
  inspectLocalRepoFolder(
    teamId: string,
    projectId: string,
    folderPath: string,
  ): Promise<TeamActionResult<LocalRepoBindingRecord>>
  bindLocalRepoFolder(
    teamId: string,
    projectId: string,
    folderPath: string,
  ): Promise<TeamActionResult<LocalRepoBindingRecord>>
  unbindLocalRepoFolder(teamId: string, projectId: string): Promise<TeamActionResult<void>>
  publishResourceVersion(
    input: PublishResourceInput,
  ): Promise<TeamActionResult<{ resourceId: string; version: number; digestHex: string }>>
  activateProjectResources(params: {
    teamId: string
    projectId: string
    entries: Array<{
      resourceId: string
      scope: TeamResourceScope
      version: number
      digestHex: string
    }>
  }): Promise<TeamActionResult<void>>
  withdrawResourceVersion(input: WithdrawResourceInput): Promise<TeamActionResult<void>>
  republishRestoredList?(
    teamId: string,
    projectId: string | null,
    kind: TeamRestoredList['kind'],
  ): Promise<TeamActionResult<void>>
  rebuildRestoredList?(
    teamId: string,
    projectId: string | null,
    kind: TeamRestoredList['kind'],
    publishedVersion: number,
  ): Promise<TeamActionResult<void>>
  resyncScope(teamId: string, projectId?: string | null): Promise<TeamActionResult<void>>
  /** `shown`: what the user was told went back, which is all that this goes on with. */
  acceptRolledBack(teamId: string, shown: TeamRolledBackItem[]): Promise<TeamActionResult<void>>
  dismissRemovedTeam(teamId: string): Promise<TeamActionResult<void>>
  onChanged(listener: (snapshot: TeamsSnapshot) => void): () => void
}
