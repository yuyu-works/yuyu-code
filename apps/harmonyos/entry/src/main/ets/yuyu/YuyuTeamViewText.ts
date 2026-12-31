// What pages say about teams: the words, and which of them go with the state a team is in.

import { OFFICIAL_INSTANCE_ID } from '../../../../../yuyu_kit/src/main/ets/index';
import type {
  SavedInstanceRecord, TeamContent, TeamContentNotice, TeamDeskState, TeamDeviceEntry, TeamHandledDevice, TeamPause,
  TeamPerson, TeamProject, TeamProjectPerson, TeamResource, TeamServerTeams, TeamSnapshot, TeamWaitingDevice,
} from '../../../../../yuyu_kit/src/main/ets/index';
import { formatInstanceTemplate, formatRelativeConnectedAgo, yuyuInstanceCopy } from './YuyuInstanceText';

export interface YuyuTeamCopy {
  pickerTitle: string;
  computers: string;
  rowWaiting: string;
  rowNotApproved: string;
  rowPaused: string;
  rowRemoved: string;
  unnamedTeam: string;
  unnamedProject: string;
  officialInText: string;

  nothing: string;
  oneDeviceWaits: string;
  devicesWait: string;
  notApproved: string;
  readOnly: string;
  waitingGroup: string;
  projectsGroup: string;
  teamGroup: string;
  membersRow: string;
  resourcesRow: string;
  devicesRow: string;
  approved: string;
  noProjectsTitle: string;
  noProjectsBody: string;
  oneNameAfterApproval: string;
  namesAfterApproval: string;
  stillConnecting: string;
  savedAt: string;
  savedOn: string;
  nothingSaved: string;

  newMember: string;
  theNewMember: string;
  someone: string;
  theirComputer: string;
  theirPhone: string;
  yourNewComputer: string;
  yourNewPhone: string;
  joinedByWebLink: string;
  joinedByAppLink: string;
  requested: string;

  approveTitle: string;
  approveWithPhone: string;
  approveWithComputer: string;
  newPhoneTitle: string;
  newPhoneBody: string;
  noKeyStoreTitle: string;
  noKeyStoreBody: string;

  pausedTitle: string;
  pausedBody: string;
  projectPausedTitle: string;
  projectPausedBody: string;
  resync: string;
  checking: string;
  stillWrongTitle: string;
  stillWrongBody: string;
  stoppedTitle: string;
  stoppedBody: string;
  viewSaved: string;
  restoringTitle: string;
  restoringBody: string;
  oneRejected: string;
  manyRejected: string;
  rejectedBody: string;
  manyRejectedBody: string;

  replacedTitle: string;
  replacedBody: string;
  recoveredTitle: string;
  recoveredBody: string;
  gotIt: string;

  fillingTitle: string;
  fillingBody: string;
  waitingForKey: string;
  keyMissingTitle: string;
  keyFromYourComputer: string;
  keyFromOthers: string;
  keyBrokenTitle: string;
  keyBrokenBody: string;
  updateRequired: string;
  updateTitle: string;
  updateBody: string;
  updateLateTitle: string;
  updateLateBody: string;

  projectPeople: string;
  projectRepository: string;
  projectResources: string;
  youLead: string;
  ledBy: string;
  lead: string;
  you: string;
  mainBranch: string;
  noRepository: string;
  noActive: string;
  notHere: string;
  noLead: string;
  projectNote: string;
  outTitle: string;
  outBody: string;
  backToTeam: string;

  waitingDevices: string;
  members: string;
  needsCheck: string;
  suspended: string;
  owner: string;
  admin: string;
  teamOwner: string;
  anAdmin: string;
  membersNote: string;

  skill: string;
  prompt: string;
  projectOnly: string;
  teamShared: string;
  noResources: string;
  summary: string;
  text: string;

  thisPhone: string;
  approvedOn: string;
  approvedBy: string;
  approvedDevice: string;
  fingerprint: string;
  keysFresh: string;
  otherDevices: string;
  computer: string;
  phone: string;
  noOthersTitle: string;
  noOthersBody: string;
  pastNotices: string;
  devicesNote: string;

  removedTitle: string;
  removedBody: string;
  removeFromList: string;
  removeMissingTitle: string;
  removeMissingBody: string;
  suspendedTitle: string;
  suspendedBody: string;
  revokedTitle: string;
  revokedBody: string;
  approvePhoneAgain: string;

  overviewGroup: string;
  overviewTag: string;
  overviewApprove: string;
  overviewCheck: string;
  overviewScan: string;
  overviewApproved: string;
  overviewRefused: string;
  overviewWasFaster: string;
}

const ZH: YuyuTeamCopy = {
  pickerTitle: '电脑和团队',
  computers: '电脑',
  rowWaiting: '{count} 台待核准',
  rowNotApproved: '这台手机还没核准',
  rowPaused: '已暂停以保安全',
  rowRemoved: '已移出',
  unnamedTeam: '未命名团队',
  unnamedProject: '项目',
  officialInText: '官方服务',

  nothing: '这里没有需要你处理的',
  oneDeviceWaits: '有 1 台设备等你核准',
  devicesWait: '有 {count} 台设备等你核准',
  notApproved: '这台手机还没核准',
  readOnly: '现在只能看，不能改',
  waitingGroup: '等你核准',
  projectsGroup: '项目',
  teamGroup: '团队',
  membersRow: '成员与核准',
  resourcesRow: '团队资源',
  devicesRow: '设备与安全',
  approved: '这台手机已核准',
  noProjectsTitle: '还没有项目',
  noProjectsBody: '负责人把你加进项目以后，会出现在这里。',
  oneNameAfterApproval: '1 个项目，核准后显示名字',
  namesAfterApproval: '{count} 个项目，核准后显示名字',
  stillConnecting: '还在连{server}…',
  savedAt: '连不上{server}，下面是 {time} 存下来的内容。',
  savedOn: '连不上{server}，下面是{day}存下来的内容。',
  nothingSaved: '连不上{server}，会自己隔一会儿再试。',

  newMember: '新成员',
  theNewMember: '新成员',
  someone: '公司账号',
  theirComputer: '{person}的电脑',
  theirPhone: '{person}的手机',
  yourNewComputer: '你的新电脑',
  yourNewPhone: '你的新手机',
  joinedByWebLink: '用网页链接加入 · {ago}',
  joinedByAppLink: '用应用里的邀请链接加入 · {ago}',
  requested: '{ago}申请',

  approveTitle: '核准这台手机，就能看到项目',
  approveWithPhone: '用你已经核准的手机扫一下就行。',
  approveWithComputer: '在你已经核准的电脑上核对 3 组数字就行。',
  newPhoneTitle: '换了手机，要重新核准一次',
  newPhoneBody: '团队密钥不会跟着备份搬过来。用旧手机扫一下，或者在电脑上核对 3 组数字。',
  noKeyStoreTitle: '这台手机暂时存不了团队密钥',
  noKeyStoreBody: '重启手机再试一次。还不行就先在电脑上用。',

  pausedTitle: '团队操作已暂停以保护安全',
  pausedBody: '团队记录没有通过这台手机的安全校验。存下的内容还能看。',
  projectPausedTitle: '这个项目已暂停以保护安全',
  projectPausedBody: '项目记录没有通过这台手机的安全校验。存下的内容还能看。',
  resync: '重新同步',
  checking: '正在重新核对…',
  stillWrongTitle: '还是对不上',
  stillWrongBody: '先别在这台手机上核准设备。把详情发给公司 IT。',
  stoppedTitle: '团队记录对不上，已经停下',
  stoppedBody: '服务器给的记录和这台手机以前核对过的不一样。服务器可能刚恢复过备份，也可能有人改过。联系公司 IT。',
  viewSaved: '先看存下的内容',
  restoringTitle: '公司正在恢复服务器',
  restoringBody: '这段时间只能看，不能改。恢复好了会自动继续。',
  oneRejected: '有 1 条数据无法验证',
  manyRejected: '有 {count} 条数据无法验证',
  rejectedBody: '没有打开它，别的内容不受影响。',
  manyRejectedBody: '没有打开它，别的内容不受影响。',

  replacedTitle: '{person}的全部设备已更换',
  replacedBody: '说重要的事之前，先打电话或者当面确认是本人。',
  recoveredTitle: '团队所有者已通过公司恢复完成交接',
  recoveredBody: '所有者从{from}换成了{to}。你不知道这件事的话，问问公司 IT。',
  gotIt: '知道了',

  fillingTitle: '较早的内容还在补',
  fillingBody: '你的电脑或同事的设备在线时，会接着补。',
  waitingForKey: '正在等密钥',
  keyMissingTitle: '这个项目的密钥还没到',
  keyFromYourComputer: '打开你已经核准的电脑，它会自动交过来。',
  keyFromOthers: '项目里任何一位同事的设备在线，就会自动交过来。',
  keyBrokenTitle: '收到的密钥打不开',
  keyBrokenBody: '更新一次团队密钥就能恢复，不影响同事手上的事。',
  updateRequired: '这个团队用到了新版功能，更新鱼鱼 Code 后再打开',
  updateTitle: '等待安全更新',
  updateBody: '现在能看，暂时不能改。通常几分钟就好。',
  updateLateTitle: '安全更新等了 1 小时还没做完',
  updateLateBody: '打开一台已核准的电脑，放几分钟就会自动完成。',

  projectPeople: '项目成员',
  projectRepository: '项目仓库',
  projectResources: '项目生效中的资源',
  youLead: '你是负责人',
  ledBy: '{person}负责',
  lead: '负责人',
  you: '你',
  mainBranch: '主分支 {branch}',
  noRepository: '还没有登记项目仓库。',
  noActive: '这个项目还没有启用的技能或提示词。',
  notHere: '这台手机上还没有这段正文。',
  noLead: '这个项目现在没有负责人，只能看。团队所有者可以指定一位。',
  projectNote: '改成员、仓库和资源，到电脑上操作。',
  outTitle: '你不在这个项目里了',
  outBody: '它的内容已经从这台手机上清掉。',
  backToTeam: '回到{team}',

  waitingDevices: '等待核准的设备',
  members: '团队成员',
  needsCheck: '待核准设备',
  suspended: '已停用',
  owner: '所有者',
  admin: '管理员',
  teamOwner: '团队所有者',
  anAdmin: '管理员',
  membersNote: '邀请、改角色、停用和移出，到电脑或网页上操作。',

  skill: '技能',
  prompt: '提示词',
  projectOnly: '项目专用',
  teamShared: '团队通用',
  noResources: '这里还没有发布过资源。',
  summary: '版本说明',
  text: '内容',

  thisPhone: '这台手机',
  approvedOn: '{day}核准',
  approvedBy: '由{person}核准',
  approvedDevice: '已核准设备',
  fingerprint: '设备指纹',
  keysFresh: '所有设备的密钥都是最新的。',
  otherDevices: '我的其他设备',
  computer: '电脑',
  phone: '手机',
  noOthersTitle: '没有别的设备',
  noOthersBody: '再核准一台，丢了手机也不怕回不来。',
  pastNotices: '看过的提醒',
  devicesNote: '恢复码和转让所有者，到电脑上操作。',

  removedTitle: '你已被移出「{team}」',
  removedBody: '这台手机上的团队密钥和缓存已经清理干净。你自己的电脑、会话和技能都没有受影响。',
  removeFromList: '从列表中移除',
  removeMissingTitle: '从这台手机移除「{team}」？',
  removeMissingBody: '这台手机上的团队密钥会删掉。要是没有别的设备或恢复码留着，团队内容就再也打不开了。',
  suspendedTitle: '你在{team}的权限停用了',
  suspendedBody: '这台手机上的团队密钥已经清掉。问问所有者或管理员。恢复以后，要重新核准这台手机。',
  revokedTitle: '这台手机被注销了',
  revokedBody: '团队密钥已经清掉。还要用，就重新核准一次。',
  approvePhoneAgain: '重新核准这台手机',

  overviewGroup: '团队',
  overviewTag: '设备',
  overviewApprove: '核准{device}',
  overviewCheck: '核对 3 组数字',
  overviewScan: '扫码',
  overviewApproved: '核准了{device}',
  overviewRefused: '没有核准{device}',
  overviewWasFaster: '{person}已经核准了',
};

const EN: YuyuTeamCopy = {
  pickerTitle: 'Computers & teams',
  computers: 'Computers',
  rowWaiting: '{count} waiting',
  rowNotApproved: 'Phone not approved yet',
  rowPaused: 'Paused for safety',
  rowRemoved: 'Removed',
  unnamedTeam: 'Unnamed team',
  unnamedProject: 'Project',
  officialInText: 'the official service',

  nothing: 'Nothing needs you here',
  oneDeviceWaits: '1 device is waiting for your approval',
  devicesWait: '{count} devices are waiting for your approval',
  notApproved: 'This phone isn’t approved yet',
  readOnly: 'Read-only for now',
  waitingGroup: 'Needs your approval',
  projectsGroup: 'Projects',
  teamGroup: 'Team',
  membersRow: 'Members & approvals',
  resourcesRow: 'Team resources',
  devicesRow: 'Devices & security',
  approved: 'This phone is approved',
  noProjectsTitle: 'No projects yet',
  noProjectsBody: 'Projects show up here once a lead adds you.',
  oneNameAfterApproval: '1 project. Its name shows after approval.',
  namesAfterApproval: '{count} projects. Names show after approval.',
  stillConnecting: 'Still connecting to {server}…',
  savedAt: 'Can’t reach {server}. This is what was saved at {time}.',
  savedOn: 'Can’t reach {server}. This is what was saved on {day}.',
  nothingSaved: 'Can’t reach {server}. It keeps trying on its own.',

  newMember: 'New member',
  theNewMember: 'the new member',
  someone: 'Company account',
  theirComputer: '{person}’s computer',
  theirPhone: '{person}’s phone',
  yourNewComputer: 'your new computer',
  yourNewPhone: 'your new phone',
  joinedByWebLink: 'Joined with a web link · {ago}',
  joinedByAppLink: 'Joined with an in-app invite link · {ago}',
  requested: 'Requested {ago}',

  approveTitle: 'Approve this phone to see your projects',
  approveWithPhone: 'Scan it with a phone you’ve already approved.',
  approveWithComputer: 'Check 3 groups of digits on a computer you’ve already approved.',
  newPhoneTitle: 'New phone? Approve it once more',
  newPhoneBody: 'Team keys don’t move with a backup. Scan it with your old phone, or check 3 groups of digits on a computer.',
  noKeyStoreTitle: 'This phone can’t store team keys right now',
  noKeyStoreBody: 'Restart it and try again. If that doesn’t help, use a computer for now.',

  pausedTitle: 'Team actions are paused for safety',
  pausedBody: 'The team record didn’t pass this phone’s safety check. You can still read what’s saved.',
  projectPausedTitle: 'This project is paused for safety',
  projectPausedBody: 'The project record didn’t pass this phone’s safety check. You can still read what’s saved.',
  resync: 'Resync now',
  checking: 'Checking again…',
  stillWrongTitle: 'It still doesn’t match',
  stillWrongBody: 'Don’t approve devices on this phone for now. Send the details to your company’s IT.',
  stoppedTitle: 'The team record doesn’t match, so we stopped',
  stoppedBody: 'The server’s record differs from what this phone checked before. It may have been restored from a backup, or someone may have changed it. Contact your company’s IT.',
  viewSaved: 'View saved content',
  restoringTitle: 'Your company is restoring the server',
  restoringBody: 'You can read, but not change anything for now. It picks up on its own.',
  oneRejected: '1 item couldn’t be verified',
  manyRejected: '{count} items couldn’t be verified',
  rejectedBody: 'We didn’t open it. Everything else is fine.',
  manyRejectedBody: 'We didn’t open them. Everything else is fine.',

  replacedTitle: 'All devices were replaced for {person}',
  replacedBody: 'Before you share anything important, call or meet to make sure it’s them.',
  recoveredTitle: 'Ownership was transferred using company recovery',
  recoveredBody: 'The owner changed from {from} to {to}. If this is news to you, ask your company’s IT.',
  gotIt: 'Got it',

  fillingTitle: 'Older content is still filling in',
  fillingBody: 'It continues while your computer or a teammate’s device is online.',
  waitingForKey: 'Waiting for its key',
  keyMissingTitle: 'This project’s key hasn’t arrived',
  keyFromYourComputer: 'Open a computer you’ve already approved. It hands the key over on its own.',
  keyFromOthers: 'It arrives once any teammate on this project is online.',
  keyBrokenTitle: 'The key we received doesn’t work',
  keyBrokenBody: 'Updating the team’s keys fixes it, and nobody’s work is interrupted.',
  updateRequired: 'This team uses a newer feature. Update Yuyu Code to open it again.',
  updateTitle: 'Waiting for a security update',
  updateBody: 'You can read, but not change anything yet. It usually takes a few minutes.',
  updateLateTitle: 'The security update has been waiting for an hour',
  updateLateBody: 'Open an approved computer and leave it on for a few minutes. It finishes on its own.',

  projectPeople: 'Project members',
  projectRepository: 'Project repository',
  projectResources: 'Active project resources',
  youLead: 'You’re the lead',
  ledBy: 'Led by {person}',
  lead: 'Lead',
  you: 'You',
  mainBranch: 'Main branch {branch}',
  noRepository: 'No repository registered yet.',
  noActive: 'No active skills or prompts on this project yet.',
  notHere: 'This text isn’t on this phone yet.',
  noLead: 'This project has no lead right now, so it’s read-only. The team owner can choose one.',
  projectNote: 'Change members, the repository or resources on a computer.',
  outTitle: 'You’re no longer in this project',
  outBody: 'Its content was cleared from this phone.',
  backToTeam: 'Back to {team}',

  waitingDevices: 'Waiting for device approval',
  members: 'Team members',
  needsCheck: 'Needs device check',
  suspended: 'Suspended',
  owner: 'Owner',
  admin: 'Admin',
  teamOwner: 'the team owner',
  anAdmin: 'an admin',
  membersNote: 'Invite people, change roles, suspend or remove on a computer or on the web.',

  skill: 'Skill',
  prompt: 'Prompt',
  projectOnly: 'Project only',
  teamShared: 'Team shared',
  noResources: 'No resources published in this scope yet.',
  summary: 'Summary',
  text: 'Content',

  thisPhone: 'This phone',
  approvedOn: 'Approved {day}',
  approvedBy: 'Approved by {person}',
  approvedDevice: 'Approved device',
  fingerprint: 'Device fingerprint',
  keysFresh: 'All device keys are up to date.',
  otherDevices: 'My other devices',
  computer: 'Computer',
  phone: 'Phone',
  noOthersTitle: 'No other devices',
  noOthersBody: 'Approve one more, so losing this phone won’t lock you out.',
  pastNotices: 'Earlier notices',
  devicesNote: 'Use a computer for recovery codes and ownership transfer.',

  removedTitle: 'You were removed from {team}',
  removedBody: 'This phone’s team keys and saved content were cleared. Your own computers, sessions and skills weren’t touched.',
  removeFromList: 'Remove from list',
  removeMissingTitle: 'Remove {team} from this phone?',
  removeMissingBody: 'The team keys on this phone are deleted. Unless another device or a recovery code still has them, the team’s content can never be opened again.',
  suspendedTitle: 'Your access to {team} is suspended',
  suspendedBody: 'This phone’s team keys were cleared. Ask the owner or an admin. Once you’re back, approve this phone again.',
  revokedTitle: 'This phone was revoked',
  revokedBody: 'Its team keys were cleared. To use it again, approve it once more.',
  approvePhoneAgain: 'Approve this phone again',

  overviewGroup: 'Teams',
  overviewTag: 'Device',
  overviewApprove: 'Approve {device}',
  overviewCheck: 'Check 3 groups of digits',
  overviewScan: 'Scan',
  overviewApproved: 'Approved {device}',
  overviewRefused: 'Didn’t approve {device}',
  overviewWasFaster: '{person} already approved it',
};

export function isChinese(language: string): boolean {
  return language.toLowerCase().startsWith('zh');
}

const HOSTED_ZH: YuyuTeamCopy = {
  ...ZH,
  someone: '鱼鱼 Code 账号',
  stillWrongBody: '请暂停批准设备，把详情发给团队所有者。还不行请用「报告问题」告诉我们。',
  stoppedBody: '服务器的记录和本机核对过的不一致。请联系团队所有者，还不行请用「报告问题」告诉我们。',
  restoringTitle: '团队正在恢复',
  recoveredTitle: '团队所有者已变更',
  recoveredBody: '所有者从{from}换成了{to}。如果你不知道这次变更，请联系团队所有者，还不行请用「报告问题」告诉我们。',
};

const HOSTED_EN: YuyuTeamCopy = {
  ...EN,
  someone: 'Yuyu Code account',
  stillWrongBody: 'Don’t approve devices for now. Send the details to the team owner. If that doesn’t help, use “Report a problem”.',
  stoppedBody: 'The server record differs from the one this phone checked. Contact the team owner. If that doesn’t help, use “Report a problem”.',
  restoringTitle: 'The team is being restored',
  recoveredTitle: 'Team ownership changed',
  recoveredBody: 'The owner changed from {from} to {to}. If you didn’t expect this change, contact the team owner. If that doesn’t help, use “Report a problem”.',
};

export function yuyuTeamCopy(language: string, hosted: boolean = false): YuyuTeamCopy {
  if (hosted) return isChinese(language) ? HOSTED_ZH : HOSTED_EN;
  return isChinese(language) ? ZH : EN;
}

export type TeamCounted = 'projects' | 'people' | 'items' | 'devices';

const COUNTED: Record<TeamCounted, [string, string, string]> = {
  projects: ['个项目', 'project', 'projects'],
  people: ['人', 'person', 'people'],
  items: ['项', 'item', 'items'],
  devices: ['台设备', 'device', 'devices'],
};

/** `3 projects` and the like. */
export function teamCount(count: number, what: TeamCounted, language: string): string {
  const [zh, one, many] = COUNTED[what];
  return `${count} ${isChinese(language) ? zh : count === 1 ? one : many}`;
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** `Dec 18`, with the year when it is another one. */
export function teamDay(at: number, now: number, language: string): string {
  const day = new Date(at);
  const isThisYear = day.getFullYear() === new Date(now).getFullYear();
  if (isChinese(language)) {
    return `${isThisYear ? '' : `${day.getFullYear()} 年 `}${day.getMonth() + 1} 月 ${day.getDate()} 日`;
  }
  return `${MONTHS[day.getMonth()]} ${day.getDate()}${isThisYear ? '' : `, ${day.getFullYear()}`}`;
}

/** `9:12`. */
export function teamTime(at: number): string {
  const time = new Date(at);
  return `${time.getHours()}:${String(time.getMinutes()).padStart(2, '0')}`;
}

/** A server the way pages that show its teams need it. */
export interface TeamServerLook {
  name: string;
  /** What it is called within a sentence. */
  inText: string;
  isInUse: boolean;
  isHosted: boolean;
}

export function teamServerLook(
  server: TeamServerTeams, records: SavedInstanceRecord[], language: string,
): TeamServerLook {
  const record = records.find(({ id }: SavedInstanceRecord): boolean => id === server.serverId);
  const isHosted = record?.mode === 'hosted';
  const name = isHosted ? yuyuInstanceCopy(language).serverOfficialShort : record?.name ?? '';
  const inText = isHosted ? yuyuTeamCopy(language).officialInText : name;
  return { name, inText, isInUse: server.isInUse, isHosted };
}

export function teamTitle({ name }: TeamSnapshot, language: string): string {
  return name.length > 0 ? name : yuyuTeamCopy(language).unnamedTeam;
}

/** What there is to know about a team, the most important thing first. */
export type TeamStanding = 'offline' | 'signed-out' | 'removed' | 'suspended' | 'paused' | 'not-approved' | 'waiting' |
  'quiet' | 'unknown';

/** What there is to know about the team itself, whether or not the server can be asked. */
export function teamConcern(team: TeamSnapshot): TeamStanding {
  const { farewell } = team;
  if (farewell !== null && farewell.reason !== 'revoked') {
    return farewell.reason;
  }
  if (team.pauses.has('')) {
    return 'paused';
  }
  if (team.approval === 'unknown') {
    return 'unknown';
  }
  if (team.approval !== 'approved') {
    return 'not-approved';
  }
  return (team.content?.waiting.length ?? 0) > 0 ? 'waiting' : 'quiet';
}

export function teamStanding(team: TeamSnapshot, server: TeamServerLook): TeamStanding {
  // Leaving a company server ends the sign-in there. The official one is kept, and is asked once it is in use.
  const connection = server.isInUse ? team.connection : server.isHosted ? 'online' : 'signed-out';
  if (connection === 'offline' || connection === 'signed-out') {
    return connection;
  }
  const concern = teamConcern(team);
  // Who waits there now is known once that server is asked again.
  return concern === 'waiting' && !server.isInUse ? 'quiet' : concern;
}

/** The second line of a team in the switcher. */
export function teamRowLine(team: TeamSnapshot, server: TeamServerLook, language: string): string {
  const words = yuyuTeamCopy(language);
  if (team.updateRequired && team.farewell === null && !team.pauses.has('')) return words.updateRequired;
  const { serverStatusOffline, serverStatusSignInExpired } = yuyuInstanceCopy(language);
  const { content } = team;
  const state = ((): string => {
    switch (teamStanding(team, server)) {
      case 'offline':
        return serverStatusOffline;
      case 'signed-out':
        return serverStatusSignInExpired;
      case 'removed':
        return words.rowRemoved;
      case 'suspended':
        return words.suspended;
      case 'paused':
        return words.rowPaused;
      case 'not-approved':
        return words.rowNotApproved;
      case 'waiting':
        return formatInstanceTemplate(words.rowWaiting, 'count', String(content?.waiting.length ?? 0));
      default:
        return content === null ? '' : teamCount(content.projects.length, 'projects', language);
    }
  })();
  return state.length > 0 ? `${server.name} · ${state}` : server.name;
}

/** The dot of a team in the switcher. */
export function teamRowDot(team: TeamSnapshot, server: TeamServerLook): 'none' | 'warning' | 'danger' {
  const standing = teamStanding(team, server);
  if (standing === 'paused' || standing === 'removed' || standing === 'suspended') {
    return 'danger';
  }
  return standing === 'waiting' || standing === 'not-approved' ? 'warning' : 'none';
}

/** A team in the switcher. */
export interface TeamPickerRow {
  serverId: string;
  teamId: string;
  name: string;
  detail: string;
  dot: 'none' | 'warning' | 'danger';
  /** Whether its pages are open. */
  isOpen: boolean;
}

/** How many teams there are on a server, as far as this phone knows. */
export function teamCountOn(state: TeamDeskState | null, serverId: string): number {
  return state?.servers.find((one: TeamServerTeams): boolean => one.serverId === serverId)?.teams.length ?? 0;
}

/** The teams of a server for the switcher. A server whose certificate changed says that before anything else. */
export function teamPickerRows(
  state: TeamDeskState | null, serverId: string, records: SavedInstanceRecord[], hasOtherCertificate: boolean,
  language: string,
): TeamPickerRow[] {
  const server = state?.servers.find((one: TeamServerTeams): boolean => one.serverId === serverId);
  if (state === null || server === undefined) {
    return [];
  }
  const look = teamServerLook(server, records, language);
  const changed = `${look.name} · ${yuyuInstanceCopy(language).serverStatusCertChanged}`;
  return server.teams.map((team: TeamSnapshot): TeamPickerRow => ({
    serverId, teamId: team.teamId, name: teamTitle(team, language),
    detail: hasOtherCertificate ? changed : teamRowLine(team, look, language),
    dot: hasOtherCertificate ? 'danger' : teamRowDot(team, look),
    isOpen: server.isInUse && state.openTeam === team.teamId,
  }));
}

/** That a server cannot be reached, and from when that is what is shown instead. */
function awayText(content: TeamContent | null, server: TeamServerLook, now: number, language: string): string {
  const words = yuyuTeamCopy(language);
  const say = (line: string): string => formatInstanceTemplate(line, 'server', server.inText);
  if (content === null) {
    return say(words.nothingSaved);
  }
  const { savedAt } = content;
  return new Date(savedAt).toDateString() === new Date(now).toDateString() ?
    formatInstanceTemplate(say(words.savedAt), 'time', teamTime(savedAt)) :
    formatInstanceTemplate(say(words.savedOn), 'day', teamDay(savedAt, now, language));
}

/** The line under the greeting, or '' when a card says what there is to say. */
export function teamSentence(team: TeamSnapshot, server: TeamServerLook, now: number, language: string): string {
  const words = yuyuTeamCopy(language);
  const { content } = team;
  const standing = teamStanding(team, server);
  if (standing === 'offline') {
    return awayText(content, server, now, language);
  }
  if (standing === 'paused' || (team.isRestoring && standing !== 'signed-out')) {
    return words.readOnly;
  }
  if (standing === 'waiting') {
    const count = content?.waiting.length ?? 0;
    return count === 1 ? words.oneDeviceWaits : formatInstanceTemplate(words.devicesWait, 'count', String(count));
  }
  if (standing === 'not-approved') {
    return words.notApproved;
  }
  return standing === 'quiet' && content !== null ? words.nothing : '';
}

/** The name of somebody in a list of people. An ID is never shown. */
export function teamPersonName(content: TeamContent, accountId: string, language: string, hosted: boolean = false): string {
  return content.names[accountId] ?? yuyuTeamCopy(language, hosted).someone;
}

/** Somebody who did something in the team: by name, or by what the record says they are. */
export function teamActorName(content: TeamContent, accountId: string, language: string, hosted: boolean = false): string {
  const words = yuyuTeamCopy(language, hosted);
  const role = content.people.find((one: TeamPerson): boolean => one.accountId === accountId)?.role;
  return content.names[accountId] ??
    (role === 'owner' ? words.teamOwner : role === 'admin' ? words.anAdmin : words.someone);
}

/** The same with a capital letter, for a sentence in English that begins with it. */
export function startOfSentence(text: string): string {
  return text.charAt(0).toUpperCase() + text.slice(1);
}

/** Whose device it is and what kind: `Tang’s phone`. */
export function teamDeviceText(
  device: TeamWaitingDevice | TeamHandledDevice, me: string, isStart: boolean, language: string,
): string {
  const words = yuyuTeamCopy(language);
  const isPhone = device.kind === 'phone';
  if (device.accountId === me) {
    const own = isPhone ? words.yourNewPhone : words.yourNewComputer;
    return isStart ? startOfSentence(own) : own;
  }
  const person = device.name.length > 0 ? device.name : isStart ? words.newMember : words.theNewMember;
  return formatInstanceTemplate(isPhone ? words.theirPhone : words.theirComputer, 'person', person);
}

export interface TeamWaitingRow {
  requestId: string;
  kind: 'computer' | 'phone';
  isMine: boolean;
  /** Whose it is, or '' when nobody told. */
  person: string;
  title: string;
  detail: string;
}

/** When a device asked to be let in, and what its owner came by. */
export function teamAskedText(
  { invite, askedAt }: TeamWaitingDevice, isMine: boolean, now: number, language: string,
): string {
  const words = yuyuTeamCopy(language);
  // Whoever comes with an open invitation has not joined before somebody approves them.
  const line = isMine || (invite !== 'web' && invite !== 'app') ? words.requested :
    invite === 'web' ? words.joinedByWebLink : words.joinedByAppLink;
  return formatInstanceTemplate(line, 'ago', formatRelativeConnectedAgo(askedAt, now, language));
}

/** The devices that wait for whoever holds this phone. One that is not approved itself can approve none. */
export function teamWaitingRows(team: TeamSnapshot, me: string, now: number, language: string): TeamWaitingRow[] {
  if (team.updateRequired || team.approval !== 'approved' || team.content === null) {
    return [];
  }
  return team.content.waiting.map((device: TeamWaitingDevice): TeamWaitingRow => {
    const isMine = device.accountId === me;
    return {
      requestId: device.requestId, kind: device.kind, isMine, person: device.name,
      title: teamDeviceText(device, me, true, language), detail: teamAskedText(device, isMine, now, language),
    };
  });
}

export interface TeamProjectRow {
  id: string;
  title: string;
  detail: string;
  /** Without its key there is nothing to open yet, only an explanation. */
  isLocked: boolean;
  /** Nothing of it has come yet, and it is on its way. */
  isLoading: boolean;
}

/** Whether what is missing of a project, or of what the whole team shares with null, is on its way. */
export function isTeamStillComing(team: TeamSnapshot, project: TeamProject | null): boolean {
  if (team.updateRequired) return false;
  const { connection, pauses } = team;
  const part = project ?? team.content;
  if (part === null || pauses.has('') || (project !== null && pauses.has(project.id))) {
    return false;
  }
  const isWaiting = connection === 'waiting';
  // Once the server has answered, only a key can be missing of what was read.
  return part.keyState === 'unknown' ? isWaiting || connection === 'online' :
    part.keyState === 'open' && part.isPartial && isWaiting;
}

function leadText(project: TeamProject, content: TeamContent, me: string, language: string, hosted: boolean = false): string {
  const words = yuyuTeamCopy(language, hosted);
  const leads = project.people.filter(({ isLead }: TeamProjectPerson): boolean => isLead);
  if (leads.length === 0) {
    return '';
  }
  return leads.some(({ accountId }: TeamProjectPerson): boolean => accountId === me) ? words.youLead :
    formatInstanceTemplate(words.ledBy, 'person', teamActorName(content, leads[0].accountId, language, hosted));
}

function projectDetail(team: TeamSnapshot, project: TeamProject, me: string, language: string, hosted: boolean = false): string {
  const words = yuyuTeamCopy(language, hosted);
  const { keyState } = project;
  if (keyState === 'broken') {
    return words.keyBrokenTitle;
  }
  if (team.pauses.has(project.id)) {
    return words.rowPaused;
  }
  if (keyState === 'waiting') {
    return words.waitingForKey;
  }
  if (keyState === 'unknown') {
    const { serverStatusOffline, serverStatusSignInExpired } = yuyuInstanceCopy(language);
    return team.connection === 'offline' ? serverStatusOffline :
      team.connection === 'signed-out' ? serverStatusSignInExpired : '';
  }
  const lead = leadText(project, team.content as TeamContent, me, language, hosted);
  const people = teamCount(project.people.length, 'people', language);
  return lead.length > 0 ? `${lead} · ${people}` : people;
}

/** The projects by name. Those whose names wait for a key share the last row. */
export function teamProjectRows(team: TeamSnapshot, me: string, language: string, hosted: boolean = false): TeamProjectRow[] {
  const { content, approval, pauses } = team;
  if (content === null || approval !== 'approved') {
    return [];
  }
  const isNameless = ({ id, name, keyState }: TeamProject): boolean =>
    name.length === 0 && keyState === 'waiting' && !pauses.has(id);
  const rows = content.projects.filter((project: TeamProject): boolean => !isNameless(project))
    .map((project: TeamProject): TeamProjectRow => ({
      id: project.id, title: teamProjectName(project, language), detail: projectDetail(team, project, me, language, hosted),
      isLocked: false, isLoading: project.keyState === 'unknown' && isTeamStillComing(team, project),
    }));
  const nameless = content.projects.filter(isNameless);
  if (nameless.length > 0) {
    rows.push({
      id: nameless[0].id, title: yuyuTeamCopy(language, hosted).waitingForKey,
      detail: teamCount(nameless.length, 'projects', language), isLocked: true, isLoading: false,
    });
  }
  return rows;
}

export function teamProjectName({ name }: TeamProject, language: string): string {
  return name.length > 0 ? name : yuyuTeamCopy(language).unnamedProject;
}

/** The line under a project's name on its own page. */
export function teamProjectSubtitle(
  team: TeamSnapshot, project: TeamProject, me: string, language: string, hosted: boolean = false,
): string {
  const lead = leadText(project, team.content as TeamContent, me, language, hosted);
  const title = teamTitle(team, language);
  return lead.length > 0 ? `${title} · ${lead}` : title;
}

/** Says that project names show after the approval, or '' when there is nothing to say. */
export function teamNamesLater(team: TeamSnapshot, language: string): string {
  const count = team.content?.projects.length ?? 0;
  if (team.approval === 'approved' || count === 0) {
    return '';
  }
  const words = yuyuTeamCopy(language);
  return count === 1 ? words.oneNameAfterApproval :
    formatInstanceTemplate(words.namesAfterApproval, 'count', String(count));
}

/** Something about a team that takes no answer. */
export interface TeamLine {
  icon: 'clock' | 'key' | 'alert' | 'refresh' | 'wifi-off' | 'user' | 'shield';
  title: string;
  body: string;
}

const HOUR = 60 * 60 * 1000;

function updateLine(since: number, canHelp: boolean, now: number, language: string): TeamLine[] {
  const words = yuyuTeamCopy(language);
  if (since === 0) {
    return [];
  }
  return [canHelp && now - since >= HOUR
    ? { icon: 'refresh', title: words.updateLateTitle, body: words.updateLateBody }
    : { icon: 'refresh', title: words.updateTitle, body: words.updateBody }];
}

function isTeamOwner({ people }: TeamContent, me: string): boolean {
  return people.some(({ accountId, role }: TeamPerson): boolean => accountId === me && role === 'owner');
}

/** That older content still comes. Nothing does while the team is paused. */
export function teamFillingLines({ content, pauses }: TeamSnapshot, language: string): TeamLine[] {
  const { fillingTitle, fillingBody } = yuyuTeamCopy(language);
  return content?.isFilling === true && !pauses.has('') ?
    [{ icon: 'clock', title: fillingTitle, body: fillingBody }] : [];
}

/** What goes on in a team by itself. */
export function teamLines(team: TeamSnapshot, me: string, now: number, language: string): TeamLine[] {
  const { content, approval } = team;
  if (content === null || approval !== 'approved') {
    return [];
  }
  const words = yuyuTeamCopy(language);
  const isOwner = isTeamOwner(content, me);
  const lines = updateLine(content.updatingSince, isOwner, now, language);
  lines.push(...teamFillingLines(team, language));
  if (content.rejected > 0) {
    lines.push(content.rejected === 1 ? { icon: 'alert', title: words.oneRejected, body: words.rejectedBody } : {
      icon: 'alert', title: formatInstanceTemplate(words.manyRejected, 'count', String(content.rejected)),
      body: words.manyRejectedBody,
    });
  }
  return lines;
}

/** Whether the account has an approved computer besides the device in hand. */
function hasComputer(team: TeamSnapshot): boolean {
  return (team.content?.devices ?? []).some(({ id, kind }: TeamDeviceEntry): boolean =>
    kind === 'computer' && id !== team.deviceId);
}

/** Why there may be more resources than can be read right now. */
export function teamResourceLines(team: TeamSnapshot, language: string): TeamLine[] {
  const words = yuyuTeamCopy(language);
  switch (team.content?.keyState) {
    case 'waiting':
      return [{
        icon: 'key', title: words.waitingForKey,
        body: hasComputer(team) ? words.keyFromYourComputer : words.fillingBody,
      }];
    case 'broken':
      return [{ icon: 'key', title: words.keyBrokenTitle, body: words.keyBrokenBody }];
    default:
      return [];
  }
}

/** Whether everything that was published is here. Without that, nothing here does not mean that there is nothing. */
export function areTeamResourcesWhole({ keyState, isPartial, projects }: TeamContent): boolean {
  return keyState === 'open' && !isPartial &&
    projects.every((project: TeamProject): boolean => project.keyState === 'open' && !project.isPartial);
}

/** How many resources there are, or why there may be more. */
export function teamResourcesText(team: TeamSnapshot, language: string): string {
  const { content } = team;
  if (content === null) {
    return '';
  }
  const [line] = teamResourceLines(team, language);
  const count = teamResourceRows(content, language).length;
  return line !== undefined ? line.title :
    count > 0 || areTeamResourcesWhole(content) ? teamCount(count, 'items', language) : '';
}

/** Why a project cannot be read or changed as usual right now. */
export function teamProjectLines(
  team: TeamSnapshot, project: TeamProject, me: string, now: number, language: string,
): TeamLine[] {
  const content = team.content as TeamContent;
  const words = yuyuTeamCopy(language);
  const { keyState, people } = project;
  const lines: TeamLine[] = [];
  if (keyState === 'broken') {
    lines.push({ icon: 'key', title: words.keyBrokenTitle, body: words.keyBrokenBody });
  } else if (keyState === 'waiting') {
    lines.push({
      icon: 'key', title: words.keyMissingTitle,
      body: hasComputer(team) ? words.keyFromYourComputer : words.keyFromOthers,
    });
  }
  const isOwner = isTeamOwner(content, me);
  const isLead = people.some((person: TeamProjectPerson): boolean => person.accountId === me && person.isLead);
  // A project waits for the team's own keys too.
  const since = [project.updatingSince, content.updatingSince].filter((at: number): boolean => at > 0);
  lines.push(...updateLine(since.length > 0 ? Math.min(...since) : 0, isOwner || isLead, now, language));
  if (keyState !== 'unknown' && !people.some((person: TeamProjectPerson): boolean => person.isLead)) {
    lines.push({ icon: 'alert', title: words.noLead, body: '' });
  }
  return lines;
}

/** Something that has to be seen first on the page of a team. */
export interface TeamCard {
  kind: 'restoring' | 'notice' | 'approve';
  title: string;
  body: string;
  /** Of a notice. */
  noticeId: string;
}

export interface TeamPauseCard {
  title: string;
  body: string;
}

const STOPS = ['chain_conflict', 'team_missing', 'device_missing'];

/** Whether a page of its own comes before the team's: its record is another one than before, or lacks what it had. */
export function isTeamStopped(team: TeamSnapshot): boolean {
  return team.farewell === null && STOPS.includes(team.pauses.get('')?.reason ?? '');
}

/** Says that a team or one project is paused. */
export function teamPauseCard({ isStillWrong }: TeamPause, isOfProject: boolean, language: string, hosted: boolean = false): TeamPauseCard {
  const words = yuyuTeamCopy(language, hosted);
  return isStillWrong ? { title: words.stillWrongTitle, body: words.stillWrongBody } :
    isOfProject ? { title: words.projectPausedTitle, body: words.projectPausedBody } :
      { title: words.pausedTitle, body: words.pausedBody };
}

export function teamNoticeCard(notice: TeamContentNotice, content: TeamContent, language: string, hosted: boolean = false): TeamCard {
  const words = yuyuTeamCopy(language, hosted);
  const person = teamPersonName(content, notice.accountId, language, hosted);
  if (notice.kind === 'devices-replaced') {
    return {
      kind: 'notice', title: formatInstanceTemplate(words.replacedTitle, 'person', person), body: words.replacedBody,
      noticeId: notice.id,
    };
  }
  const from = formatInstanceTemplate(words.recoveredBody, 'from', teamPersonName(content, notice.fromId, language, hosted));
  return {
    kind: 'notice', title: words.recoveredTitle, body: formatInstanceTemplate(from, 'to', person), noticeId: notice.id,
  };
}

/** The other cards on top of a team's page, the most important one first. */
export function teamCards(team: TeamSnapshot, language: string, hosted: boolean = false): TeamCard[] {
  const words = yuyuTeamCopy(language, hosted);
  const { content, approval } = team;
  const cards: TeamCard[] = [];
  if (team.isRestoring) {
    cards.push({ kind: 'restoring', title: words.restoringTitle, body: words.restoringBody, noticeId: '' });
  }
  if (content !== null) {
    content.notices.filter(({ isNew }: TeamContentNotice): boolean => isNew)
      .forEach((notice: TeamContentNotice): void => {
        cards.push(teamNoticeCard(notice, content, language, hosted));
      });
  }
  if (approval === 'lost') {
    cards.push({ kind: 'approve', title: words.newPhoneTitle, body: words.newPhoneBody, noticeId: '' });
  } else if (approval === 'none' && team.farewell === null && content !== null) {
    const { devices } = content;
    const body = devices.some(({ kind }: TeamDeviceEntry): boolean => kind === 'phone') ? words.approveWithPhone :
      devices.length > 0 ? words.approveWithComputer : '';
    cards.push({ kind: 'approve', title: words.approveTitle, body, noticeId: '' });
  }
  return cards;
}

/** What to send to IT about a pause: when, which team and why, and nothing else. */
export function teamPauseDetails(teamId: string, pause: TeamPause): string {
  return [new Date(pause.at).toISOString(), teamId, pause.reason].join('\n');
}

export interface TeamPersonRow {
  accountId: string;
  name: string;
  detail: string;
  /** '' for a member. */
  badge: string;
}

export function teamPersonRows(content: TeamContent, me: string, language: string, hosted: boolean = false): TeamPersonRow[] {
  const words = yuyuTeamCopy(language, hosted);
  return content.people.map(({ accountId, role, status, devices }: TeamPerson): TeamPersonRow => {
    const detail = status === 'suspended' ? words.suspended : status === 'waiting' ? words.needsCheck :
      teamCount(devices, 'devices', language);
    return {
      accountId, name: teamPersonName(content, accountId, language, hosted),
      detail: accountId === me ? `${words.you} · ${detail}` : detail,
      badge: role === 'owner' ? words.owner : role === 'admin' ? words.admin : '',
    };
  });
}

export function teamProjectPersonRows(
  project: TeamProject, content: TeamContent, me: string, language: string, hosted: boolean = false,
): TeamPersonRow[] {
  const words = yuyuTeamCopy(language, hosted);
  return project.people.map(({ accountId, isLead }: TeamProjectPerson): TeamPersonRow => ({
    accountId, name: teamPersonName(content, accountId, language, hosted), detail: accountId === me ? words.you : '',
    badge: isLead ? words.lead : '',
  }));
}

/** `owner / repository` of an address, or what the project calls it. */
export function teamRepositoryName(name: string, url: string): string {
  if (name.length > 0) {
    return name;
  }
  const parts = url.replace(/^[a-z]+:\/\/[^/]+/i, '').replace(/\.git$/, '').split('/')
    .filter((part: string): boolean => part.length > 0);
  return parts.length > 0 ? parts.slice(-2).join(' / ') : url;
}

export interface TeamResourceRow {
  key: string;
  kind: 'skill' | 'prompt';
  title: string;
  detail: string;
}

/** `Skill · v4`. */
function versionText({ kind, version }: TeamResource, language: string): string {
  const { skill, prompt } = yuyuTeamCopy(language);
  return `${kind === 'skill' ? skill : prompt} · v${version}`;
}

/** The same with whom it is for. */
export function teamResourceFacts(resource: TeamResource, language: string): string {
  const { projectOnly, teamShared } = yuyuTeamCopy(language);
  return `${versionText(resource, language)} · ${resource.projectId.length > 0 ? projectOnly : teamShared}`;
}

function resourceRow({ key, kind, name }: TeamResource, detail: string): TeamResourceRow {
  return { key, kind, title: name, detail };
}

/** What was published in the team and is not withdrawn, each in its newest version. */
export function teamResourceRows(content: TeamContent, language: string): TeamResourceRow[] {
  return content.resources
    .filter(({ isNewest, isWithdrawn }: TeamResource): boolean => isNewest && !isWithdrawn)
    .map((resource: TeamResource): TeamResourceRow => resourceRow(resource, teamResourceFacts(resource, language)));
}

/** The skills and prompts in use in a project. */
export function teamActiveRows(project: TeamProject, content: TeamContent, language: string): TeamResourceRow[] {
  const rows: TeamResourceRow[] = [];
  for (const key of project.active) {
    const resource = content.resources.find((one: TeamResource): boolean => one.key === key);
    if (resource !== undefined) {
      rows.push(resourceRow(resource, versionText(resource, language)));
    }
  }
  return rows;
}

export interface TeamDeviceRow {
  id: string;
  kind: 'computer' | 'phone';
  title: string;
  detail: string;
  approver: string;
  fingerprint: string;
}

/** The approved devices of whoever holds this phone, with this phone first when it is one of them. */
export function teamDeviceRows(team: TeamSnapshot, me: string, now: number, language: string, hosted: boolean = false): TeamDeviceRow[] {
  const { content, deviceId } = team;
  if (content === null) {
    return [];
  }
  const words = yuyuTeamCopy(language, hosted);
  const isThis = ({ id }: TeamDeviceEntry): boolean => id === deviceId;
  const devices = [...content.devices.filter(isThis), ...content.devices.filter((one) => !isThis(one))];
  return devices.map((device: TeamDeviceEntry): TeamDeviceRow => {
    const approved = formatInstanceTemplate(words.approvedOn, 'day', teamDay(device.approvedAt * 1000, now, language));
    const model = device.model.length > 0 ? device.model : device.name;
    return {
      id: device.id, kind: device.kind, fingerprint: device.fingerprint,
      title: isThis(device) ? words.thisPhone : device.kind === 'phone' ? words.phone : words.computer,
      detail: isThis(device) || model.length === 0 ? approved : `${model} · ${approved}`,
      approver: device.approvedBy.length === 0 ? '' : formatInstanceTemplate(words.approvedBy, 'person',
        device.approvedBy === me ? words.you.toLowerCase() : teamActorName(content, device.approvedBy, language, hosted)),
    };
  });
}

/** Groups of digits the way a screen reader is to say them. */
export function teamSpokenDigits(digits: string, language: string): string {
  const groups = digits.split(/\s+/).map((group: string): string => group.split('').join(' '));
  return groups.join(isChinese(language) ? '，' : ', ');
}

/** Whether this phone has every key there is now. */
export function areTeamKeysFresh(team: TeamSnapshot): boolean {
  const { content } = team;
  return content !== null && team.approval === 'approved' && team.pauses.size === 0 &&
    content.keyState === 'open' && content.updatingSince === 0 && content.projects.every(
      ({ keyState, updatingSince }: TeamProject): boolean => keyState === 'open' && updatingSince === 0);
}

/** Something about a team that waits for an answer in the overview. */
export interface TeamOverviewRow {
  teamId: string;
  requestId: string;
  kind: 'computer' | 'phone';
  person: string;
  isMine: boolean;
  title: string;
  detail: string;
  askedAt: number;
}

/** The devices that can be approved now in the teams on the server in use, the latest request first. */
export function teamOverviewRows(state: TeamDeskState | null, language: string): TeamOverviewRow[] {
  const words = yuyuTeamCopy(language);
  const rows: TeamOverviewRow[] = [];
  const isUsable = ({ farewell, approval, pauses, updateRequired }: TeamSnapshot): boolean =>
    !updateRequired && farewell === null && approval === 'approved' && !pauses.has('');
  for (const { isInUse, accountId, teams } of state?.servers ?? []) {
    for (const team of isInUse ? teams.filter(isUsable) : []) {
      for (const device of team.content?.waiting ?? []) {
        const isMine = device.accountId === accountId;
        const name = teamDeviceText(device, accountId, false, language);
        rows.push({
          teamId: team.teamId, requestId: device.requestId, kind: device.kind, person: device.name, isMine,
          title: formatInstanceTemplate(words.overviewApprove, 'device', name),
          detail: `${teamTitle(team, language)} · ${isMine ? words.overviewScan : words.overviewCheck}`,
          askedAt: device.askedAt,
        });
      }
    }
  }
  return rows.sort((a: TeamOverviewRow, b: TeamOverviewRow): number => b.askedAt - a.askedAt);
}

/** What became of a device that waited here, for the overview. */
export interface TeamHandledRow {
  teamId: string;
  requestId: string;
  kind: 'computer' | 'phone';
  person: string;
  isMine: boolean;
  title: string;
  detail: string;
  at: number;
}

/** The devices that waited here for the teams on the server in use and were answered since, the latest first. */
export function teamHandledRows(state: TeamDeskState | null, language: string): TeamHandledRow[] {
  const words = yuyuTeamCopy(language);
  const rows: TeamHandledRow[] = [];
  for (const { serverId, isInUse, accountId, teams } of state?.servers ?? []) {
    for (const team of isInUse ? teams : []) {
      const { approval, content } = team;
      if (approval !== 'approved' || content === null) {
        continue;
      }
      const name = teamTitle(team, language);
      for (const device of content.handled) {
        const { by } = device;
        const wasFaster = by.length > 0 && by !== accountId;
        const title = wasFaster ?
          formatInstanceTemplate(words.overviewWasFaster, 'person', teamActorName(content, by, language, serverId === OFFICIAL_INSTANCE_ID)) :
          formatInstanceTemplate(device.isApproved ? words.overviewApproved : words.overviewRefused, 'device',
            teamDeviceText(device, accountId, false, language));
        rows.push({
          teamId: team.teamId, requestId: device.requestId, kind: device.kind, person: device.name,
          isMine: device.accountId === accountId, title: startOfSentence(title),
          detail: wasFaster ? `${name} · ${teamDeviceText(device, accountId, true, language)}` : name, at: device.at,
        });
      }
    }
  }
  return rows.sort((a: TeamHandledRow, b: TeamHandledRow): number => b.at - a.at);
}
