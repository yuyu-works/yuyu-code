// The words of the pages that let devices into a team, step by step: each in Chinese and in English, and how names and
// times are put into them.

import { spacedBetween } from './YuyuInstanceText';
import { isChinese } from './YuyuTeamViewText';

type Phrase = [zh: string, en: string];

function inBoth<K extends string>(words: Record<K, Phrase>): Record<K, Phrase> {
  return words;
}

const WORDS = inBoth({
  notNow: ['以后再说', 'Not now'],
  gotIt: ['知道了', 'Got it'],
  goOn: ['继续', 'Continue'],
  hourLeft: ['还剩 1 小时', '1 hour left'],
  hoursLeft: ['还剩 {count} 小时', '{count} hours left'],
  minuteLeft: ['还剩 1 分钟', '1 minute left'],
  minutesLeft: ['还剩 {count} 分钟', '{count} minutes left'],
  shortlyLeft: ['还剩 {count} 分钟', '{count} min left'],
  away: ['连不上{server}，连上以后接着来。', 'Can’t reach {server}. This picks up once you’re back.'],
  awayAsking: [
    '连不上{server}。申请还在，连上以后接着等。',
    'Can’t reach {server}. Your request is still there and picks up once you’re back.',
  ],

  // Whom a sentence is about
  yourComputer: ['你的电脑', 'your computer'],
  yourPhone: ['你的另一台手机', 'your other phone'],
  ownerOrAdmin: ['团队所有者或管理员', 'the team owner or an admin'],
  withRole: ['{person}（{role}）', '{person} ({role})'],

  // What did not work out, wherever it comes up
  signInEnded: ['登录已失效，请重新登录', 'Your sign-in has ended. Please sign in again'],
  signInFirst: [
    '为了安全，请重新登录这台服务器，再试一次。',
    'To keep things safe, sign in to this server again, then try once more.',
  ],
  tooOftenTitle: ['点得太快了', 'That was too quick'],
  tooOften: ['过一会儿再试。', 'Try again in a bit.'],
  refusedTitle: ['现在做不了这一步', 'This can’t be done right now'],
  refused: [
    '过一会儿再试，一直这样就找公司 IT。', 'Try again in a bit, and ask your company’s IT if it keeps happening.',
  ],
  tooManyWaitingTitle: ['你有 5 台设备在等核准', '5 of your devices are already waiting'],
  tooManyWaiting: [
    '先撤回不用的，再来申请这台。', 'Withdraw the ones you don’t need, then request again.',
  ],
  viewRequests: ['看看是哪几台', 'View requests'],
  ownWaitingTitle: ['在等核准的设备', 'Your devices that are waiting'],
  tooManyDevicesTitle: ['你在{team}的设备满了', 'You’ve reached the device limit in {team}'],
  tooManyDevices: [
    '一个人最多 20 台。在已核准的设备或网页上注销一台不用的，再来申请。',
    'Each person can have 20. Revoke one you don’t use on an approved device or on the web, then request again.',
  ],

  // What a page says about a device or a team
  team: ['团队', 'Team'],
  server: ['服务器', 'Server'],
  kind: ['类型', 'Kind'],
  joinedWith: ['怎么加入', 'Joined with'],
  webLink: ['网页链接', 'Web link'],
  openInvite: ['公开邀请', 'Open invite'],
  appLink: ['应用里的邀请链接', 'Invite link in the app'],
  checkingWith: ['核对的人', 'Checking with'],
  theirDevice: ['对方用的设备', 'Their device'],
  approvedBy: ['核准你的人', 'Approved by'],
  whoCanRead: ['谁能解密内容', 'Who can decrypt'],
  onlyMembers: ['只有成员的设备', 'Only members’ devices'],
  alsoCompany: ['公司可以恢复，要两人同意', 'Your company can recover it. Two people must approve.'],
  companyKey: ['公司恢复密钥指纹', 'Company recovery key fingerprint'],
  companyKeyNote: ['和 IT 公布的一样才对。', 'It should match the one your IT published.'],
  before: ['{fact}，加入前', '{fact}, before you joined'],
  now: ['{fact}，现在', '{fact}, now'],
  none: ['没有', 'None'],
  thisFingerprint: ['这台手机的指纹', 'This phone’s fingerprint'],

  // This phone wants in: the card on the team's home
  approveThisPhone: ['核准这台手机', 'Approve this phone'],
  approveWithOthers: ['和所有者或管理员核对 3 组数字就行。', 'Check 3 groups of digits with the owner or an admin.'],
  waiting: ['等待核准', 'Waiting for approval'],
  waitingUntil: ['等待核准 · {left}', 'Waiting for approval · {left}'],
  withdraw: ['撤回申请', 'Withdraw request'],
  didTheyMatch: ['还差一步：数字对上了吗？', 'Did the numbers match?'],
  waitingFor: ['等{person}核准 · {left}', 'Waiting for {person} · {left}'],

  // It shows a code, or waits for somebody to see to it
  scanThis: ['用你的另一台手机扫一下', 'Scan this with your other phone'],
  scanThisHow: [
    '在那台手机上打开{team}，点最上面的「扫码」。', 'On that phone, open {team} and tap Scan at the top.',
  ],
  goodFor48: ['48 小时内有效，可以先离开这一页。', 'Good for 48 hours. You can leave this page.'],
  useDigits: ['改用安全码', 'Use a security code instead'],
  startOnComputer: ['在电脑上开始核对', 'Start the check on your computer'],
  startOnComputerHow: [
    '打开{team}的「成员与核准」，找到这台手机，点「开始安全码核对」。',
    'Open Members & approvals in {team}, find this phone and choose Start security check.',
  ],
  startOnPhone: ['在另一台手机上开始核对', 'Start the check on your other phone'],
  startOnPhoneHow: [
    '在那台手机上打开{team}，点最上面的「扫码」，再点「改用安全码」。',
    'On that phone, open {team}, tap Scan at the top, then Use a security code instead.',
  ],
  waitForDevice: ['等{device}…', 'Waiting for {device}…'],
  noneAtHand: ['这些设备都不在手上？', 'Don’t have any of them?'],
  waitForPerson: ['等{person}核准这台手机', 'Waiting for {person} to approve this phone'],
  oneTap: [
    '{person}点一下就好，不用核对数字。可以先离开，好了这里会变。',
    '{person} only needs to tap once. There’s no code to check. You can leave, and this page updates when it’s done.',
  ],
  agreeOnTime: [
    '你们要一起核对 3 组数字，打电话或者当面都行。先约个时间。',
    'You’ll check 3 groups of digits together, on a call or in person. Agree on a time first.',
  ],
  remind: ['提醒{person}', 'Remind {person}'],
  reminder: [
    '我申请加入{team}了，麻烦在鱼鱼 Code 的「成员与核准」里核准我的手机。',
    'I’ve asked to join {team}. Please approve my phone in Yuyu Code, under Members & approvals.',
  ],
  reminded: ['{ago}提醒过', 'Reminded {ago}'],

  // It compares digits
  chooseWho: ['选正在和你核对的人', 'Choose who you’re checking with'],
  checkWithDevice: ['和{device}核对', 'Check with {device}'],
  readyToCheck: ['{person}在等你核对', '{person} is ready to check'],
  inFrontOfYou: [
    '确认是你手边这台，再显示数字。显示以后，就不能换别的设备核对了。',
    'Make sure it’s the one in front of you. Once the code shows, you can’t switch to another device.',
  ],
  callFirst: [
    '先打电话或者当面，确认是{person}本人，再显示数字。显示以后，就不能换人核对了。',
    'Call or meet first and make sure it’s {person}. Once the code shows, you can’t switch to someone else.',
  ],
  showDigits: ['显示 3 组安全码', 'Show 3-group security code'],
  match: ['对上了', 'They match'],
  differ: ['对不上', 'They don’t match'],
  waitForApproval: ['等{person}核准…', 'Waiting for {person} to approve…'],
  waitForCheck: ['等{person}核对… {left}', 'Waiting for {person}… {left}'],
  typeOnComputer: ['把这 3 组数字填到电脑上', 'Enter these 3 groups on your computer'],
  typeOnComputerHow: [
    '按顺序填。电脑说核准好了，再回来点「对上了」。',
    'Enter them in order. When your computer says it’s approved, come back and tap “They match”.',
  ],
  computerMovesOn: [
    '电脑那边核准好，这里会自己往下走。{left}。', 'This page moves on once it’s approved there. {left}.',
  ],
  computerIsLate: [
    '隔得有点久了，先看看电脑上是不是核准好了，再点。',
    'It’s been a while. Check that your computer says it’s approved before you tap.',
  ],
  typeOnPhone: ['把这 3 组数字填到另一台手机上', 'Enter these 3 groups on your other phone'],
  typeOnPhoneHow: [
    '按顺序填。那台手机说核准好了，再回来点「对上了」。',
    'Enter them in order. When that phone says it’s approved, come back and tap “They match”.',
  ],
  phoneMovesOn: [
    '那边核准好，这里会自己往下走。{left}。', 'This page moves on once it’s approved on that phone. {left}.',
  ],
  phoneIsLate: [
    '隔得有点久了，先看看那台手机上是不是核准好了，再点。',
    'It’s been a while. Check that your other phone says it’s approved before you tap.',
  ],
  readOut: ['把这 3 组数字念给{person}', 'Read these 3 groups to {person}'],
  readOutHow: [
    '打电话或者当面念，不要截图发过去。{person}说都对上了，再点「对上了」。',
    'Read them on a call or in person. Don’t send a screenshot. Once {person} says they all match, tap “They match”.',
  ],
  personMovesOn: [
    '{person}点了核准，这里会自己往下走。{left}。', 'This page moves on once {person} approves. {left}.',
  ],
  personIsLate: [
    '隔得有点久了，先问一声{person}再点。', 'It’s been a while. Check with {person} before you tap.',
  ],

  // It looks at the team once more
  confirmTeam: ['再确认一次团队信息', 'Confirm this team'],
  cameByWebLink: [
    '你是用网页链接加入的，加入前这些没法核对。现在核对过了，看看对不对。',
    'You joined with a web link, so these couldn’t be checked at first. Now they have been. Take a look.',
  ],
  cameOtherwise: [
    '核准之前，这些没法核对。现在核对过了，看看对不对。',
    'These couldn’t be checked before the approval. Now they have been. Take a look.',
  ],
  keepAccess: ['确认无误，继续使用', 'Confirm and keep access'],
  notMyTeam: ['不是我要加的团队', 'Not my team'],
  leaveTitle: ['退出{team}？', 'Leave {team}?'],
  leave: [
    '这台手机上的团队密钥会清掉。你自己的电脑和会话不受影响。',
    'This phone’s team keys are cleared. Your own computers and sessions aren’t affected.',
  ],
  leaveNow: ['退出并清理', 'Leave and clear'],

  // How its request ended
  askAgain: ['重新申请', 'Request again'],
  expiredTitle: ['这次申请过期了', 'This request expired'],
  expired: [
    '48 小时内没人核准。不用重新加入，再申请一次就行。',
    'Nobody approved it within 48 hours. You don’t need to join again. Just request once more.',
  ],
  timedOutTitle: ['这次核对超时了', 'This check timed out'],
  timedOut: [
    '数字 10 分钟内有效。约好时间，重新申请一次。',
    'The code works for 10 minutes. Agree on a time, then request again.',
  ],
  declinedByMe: ['你在另一台设备上拒绝了这台手机', 'You declined this phone on another device'],
  declinedTitle: ['{person}没有核准这台手机', '{person} didn’t approve this phone'],
  declined: [
    '先问问对方。需要的话可以再申请一次。', 'Check with them first. You can request again if you need to.',
  ],
  inviteGoneTitle: ['这条邀请失效了', 'This invite is no longer valid'],
  inviteGone: [
    '过期了，或者被撤回了。请邀请你的人再发一条。',
    'It expired or was withdrawn. Ask whoever invited you for a new one.',
  ],
  mismatchTitle: ['停下了，没有加入', 'Stopped. This phone didn’t join.'],
  mismatch: [
    '这次的数字作废了，这台手机什么都没拿到。重新申请，再核对一次。再对不上，就告诉公司 IT。',
    'These numbers no longer work, and this phone got nothing. Request again and check once more. If they still ' +
      'don’t match, tell your company’s IT.',
  ],
  unprovenTitle: ['没能确认是谁核准了这台手机', 'Couldn’t confirm which device approved this phone'],
  unproven: [
    '所以没有接受，这次申请的密钥也从这台手机删掉了。重新申请，再核对安全码。要是又碰到，联系公司 IT。',
    'So the approval wasn’t accepted, and the keys of this request were deleted from this phone. Request again, then ' +
      'check the security code. If it happens again, contact your company’s IT.',
  ],
  changedTitle: ['团队信息和加入前不一样', 'Team details changed since you joined'],
  changed: [
    '已经停下，这台手机上的团队密钥也清掉了。别再用这条邀请，告诉邀请你的人和公司 IT。',
    'We stopped and cleared this phone’s team keys. Don’t use this invite again. Tell whoever invited you and your ' +
      'company’s IT.',
  ],

  // None of the user's devices can let it in
  lostTitle: ['旧设备都不在手上了？', 'Don’t have your old devices?'],
  lost: [
    '先把它们注销，再请所有者或管理员核对安全码。',
    'Revoke them first, then check a security code with the owner or an admin.',
  ],
  revokeOneAndAsk: ['注销这台，重新申请', 'Revoke this one and request again'],
  revokeAllAndAsk: ['注销这 {count} 台，重新申请', 'Revoke these {count} and request again'],
  keepLooking: ['再找找', 'Keep looking'],
  approvedOn: ['{day}核准', 'Approved {day}'],
  listedTitle: ['这台手机已经在设备名单上', 'This phone is already on the device list'],
  listed: [
    '上次的密钥已经删掉了，名单上那台用不了。先注销它，再重新申请，核对一次。',
    'Its keys were deleted, so that entry doesn’t work any more. Revoke it, then request again and check once more.',
  ],
  recoverTitle: ['要用团队恢复码找回', 'Use your team recovery code'],
  recover: [
    '在一台电脑上装鱼鱼 Code，打开{team}的「设备与安全」，点「用恢复码找回团队」。找回以后，再用那台电脑核准这台手机。',
    'Install Yuyu Code on a computer, open Devices & security in {team} and choose Recover team with recovery code. ' +
      'Then approve this phone from that computer.',
  ],
  noCode: ['恢复码也没了？', 'Don’t have the recovery code either?'],
  noCodeEither: [
    '只有成员能解密的团队，谁都恢复不了。公司可以恢复的团队，去找 IT。',
    'If only members can decrypt this team, nobody can recover it. If your company can, ask your IT.',
  ],

  // Devices are taken out
  revokeIsYou: ['确认是你本人，再注销这台设备', 'Confirm it’s you before revoking this device'],
  revoking: ['正在注销', 'Revoking…'],
  updatingRevoke: [
    '团队正在更新密钥，做完会接着注销。', 'The team’s keys are updating. This continues when that’s done.',
  ],
  overtaken: ['刚才有别人也在改团队。再点一次。', 'Someone else just changed the team. Try once more.'],
});

export type TeamStepWord = keyof typeof WORDS;

/** A sentence with everything it names. What is filled in is taken as it is, also when it looks like a gap. */
export function teamStepText(word: TeamStepWord, language: string, fills: Record<string, string> = {}): string {
  const [zh, en] = WORDS[word];
  return (isChinese(language) ? zh : en).replace(/\{(\w+)\}/g, (gap: string, name: string, at: number, whole: string) =>
    spacedBetween(whole.slice(0, at), fills[name] ?? '', whole.slice(at + gap.length)));
}

const MINUTE = 60 * 1000;
const HOUR = 60 * MINUTE;
/** The time there is to compare digits. The clocks of two devices may make it look like more. */
const MOST_MINUTES = 10;

/** `47 hours left`, and minutes in the last hour. A minute that has begun counts. */
export function teamTimeLeft(until: number, now: number, language: string): string {
  const left = until - now;
  if (left >= HOUR) {
    const hours = Math.floor(left / HOUR);
    return teamStepText(hours === 1 ? 'hourLeft' : 'hoursLeft', language, { count: String(hours) });
  }
  const minutes = Math.max(1, Math.ceil(left / MINUTE));
  return teamStepText(minutes === 1 ? 'minuteLeft' : 'minutesLeft', language, { count: String(minutes) });
}

function minutesToCompare(until: number, now: number): number {
  return Math.min(MOST_MINUTES, Math.max(1, Math.ceil((until - now) / MINUTE)));
}

/** How long digits can still be compared, on a line of its own. */
export function teamCheckTimeLeft(until: number, now: number, language: string): string {
  return teamTimeLeft(minutesToCompare(until, now) * MINUTE, 0, language);
}

/** The same within a line: `9 min left`. */
export function teamMinutesLeft(until: number, now: number, language: string): string {
  return teamStepText('shortlyLeft', language, { count: String(minutesToCompare(until, now)) });
}
