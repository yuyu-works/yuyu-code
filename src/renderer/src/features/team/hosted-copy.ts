import { TEAM_TASKS } from '@shared/yuyu/features'
import type { TeamTextKey, TeamWorkspaceKey } from './team-i18n'

type Key = TeamTextKey | TeamWorkspaceKey

/** Only wording that depends on who operates the service needs a second translation. */
const hostedKeys: Partial<Record<Key, Key>> = {
  'teamInstances.invite.errWrongAccountBody': 'teamInstances.invite.errWrongAccountBodyHosted',
  'teamInstances.invite.errCodeNotFoundBody': 'teamInstances.invite.errCodeNotFoundBodyHosted',
  'teamInstances.invite.errPolicyTitle': 'teamInstances.invite.errPolicyTitleHosted',
  'teamInstances.invite.errPolicyBody': 'teamInstances.invite.errPolicyBodyHosted',
  'teamInstances.invite.errServiceBody': 'teamInstances.invite.errServiceBodyHosted',
  'teamInstances.home.disabledBody': 'teamInstances.home.disabledBodyHosted',
  'teamInstances.invite.promiseKeyTitle': 'teamInstances.invite.promiseKeyTitleHosted',
  'teamInstances.invite.promiseKeyNote': 'teamInstances.invite.promiseKeyNoteHosted',
  'teamInstances.invite.promiseComputerNote': 'teamInstances.invite.promiseComputerNoteHosted',
  'teamInstances.invite.joinedBody': 'teamInstances.invite.joinedBodyHosted',
  'teamWorkspace.models.private': 'teamWorkspace.models.privateHosted',
  'teamWorkspace.models.expired': 'teamWorkspace.models.expiredHosted',
  'teamWorkspace.leave.empty': 'teamWorkspace.leave.emptyHosted',
  'teamWorkspace.common.personAccount': 'teamWorkspace.common.personAccountHosted',
  'teamWorkspace.common.reasonPolicy': 'teamWorkspace.common.reasonPolicyHosted',
  'teamWorkspace.common.deviceCompanyRecovery': 'teamWorkspace.common.deviceCompanyRecoveryHosted',
  'teamWorkspace.create.noServerBody': 'teamWorkspace.create.noServerBodyHosted',
  'teamWorkspace.members.inviteEmailHint': 'teamWorkspace.members.inviteEmailHintHosted',
  'teamWorkspace.members.inviteEmailInvalid': 'teamWorkspace.members.inviteEmailInvalidHosted',
  'teamWorkspace.members.restoreDisabled': 'teamWorkspace.members.restoreDisabledHosted',
  'teamWorkspace.project.bindStatusHostDisallowed':
    'teamWorkspace.project.bindStatusHostDisallowedHosted',
  'teamWorkspace.project.repoUrlPlaceholder': 'teamWorkspace.project.repoUrlPlaceholderHosted',
  'teamWorkspace.devices.lockedAlarmBody': 'teamWorkspace.devices.lockedAlarmBodyHosted',
  'teamWorkspace.devices.unconfirmedBody': 'teamWorkspace.devices.unconfirmedBodyHosted',
  'teamWorkspace.devices.otherCodeBody': 'teamWorkspace.devices.otherCodeBodyHosted',
  'teamWorkspace.devices.copyCodeNote': 'teamWorkspace.devices.copyCodeNoteHosted',
  'teamWorkspace.devices.ycrsBlocked': 'teamWorkspace.devices.ycrsBlockedHosted',
  'teamWorkspace.restore.title': 'teamWorkspace.restore.titleHosted',
  'teamWorkspace.restore.waitsNobody': 'teamWorkspace.restore.waitsNobodyHosted',
  'teamWorkspace.restore.compareProject': 'teamWorkspace.restore.compareProjectHosted',
  'teamWorkspace.restore.leftTeam': 'teamWorkspace.restore.leftTeamHosted',
  'teamWorkspace.restore.leftConflict': 'teamWorkspace.restore.leftConflictHosted',
  'teamWorkspace.restore.leftRefused': 'teamWorkspace.restore.leftRefusedHosted',
  'teamWorkspace.restore.wentBackBody': 'teamWorkspace.restore.wentBackBodyHosted',
  'teamWorkspace.inviteExtra.errAnchorMismatchBody':
    'teamWorkspace.inviteExtra.errAnchorMismatchBodyHosted',
  'teamWorkspace.inviteExtra.errChainConflictBody':
    'teamWorkspace.inviteExtra.errChainConflictBodyHosted',
  'teamWorkspace.errors.offline_only': 'teamWorkspace.errors.offline_onlyHosted',
  'teamWorkspace.errors.restore_replay_mode': 'teamWorkspace.errors.restore_replay_modeHosted',
  'teamWorkspace.errors.list_rolled_back': 'teamWorkspace.errors.list_rolled_backHosted',
  'teamWorkspace.errors.anchor_mismatch': 'teamWorkspace.errors.anchor_mismatchHosted',
  'teamWorkspace.errors.preview_mismatch': 'teamWorkspace.errors.preview_mismatchHosted',
  'teamWorkspace.errors.needs_server': 'teamWorkspace.errors.needs_serverHosted',
  'teamWorkspace.errors.needs_sign_in': 'teamWorkspace.errors.needs_sign_inHosted',
}

const companyKeys: Partial<Record<Key, Key>> = {
  'teamWorkspace.create.nameHint': 'teamWorkspace.create.nameHintCompany',
  'teamWorkspace.create.asideServerSees1': 'teamWorkspace.create.asideServerSees1Company',
  'teamWorkspace.create.asideServerHides': 'teamWorkspace.create.asideServerHidesCompany',
  'teamWorkspace.create.asideServerHides1': 'teamWorkspace.create.asideServerHides1Company',
  'teamWorkspace.create.asideServerHides2': 'teamWorkspace.create.asideServerHides2Company',
  'teamWorkspace.models.intro': 'teamWorkspace.models.introCompany',
}

const withoutTasks: Partial<Record<Key, Key>> = {
  'teamInstances.invite.retentionValue': 'teamInstances.invite.retentionAudit',
  'teamInstances.invite.promiseComputerNote': 'teamInstances.invite.promiseComputerNoteHosted',
  'teamInstances.invite.promiseKeyTitle': 'teamInstances.invite.sharedTitle',
  'teamInstances.invite.joinedBody': 'teamInstances.invite.sharedBody',
  'teamWorkspace.resources.markedBannerBody': 'teamWorkspace.resources.markedBeforeUse',
  'teamWorkspace.errors.list_original_needed': 'teamWorkspace.errors.listOriginalForSharing',
}

export function teamCopyKey(key: Key, hosted: boolean): Key {
  if (!TEAM_TASKS && withoutTasks[key]) return withoutTasks[key]
  return (hosted ? hostedKeys : companyKeys)[key] ?? key
}
