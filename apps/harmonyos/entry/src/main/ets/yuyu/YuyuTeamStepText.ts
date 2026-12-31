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
  retryDeclined: ['上次被拒绝了，这次核对数字', 'Your last request was declined. Check the digits this time.'],
  incompleteLink: ['这个链接不完整', 'This link is incomplete'],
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

  // Another device wants in: which one it is
  yourTeam: ['团队', 'your team'],
  computer: ['电脑', 'computer'],
  phone: ['手机', 'phone'],
  scan: ['扫码', 'Scan'],
  scanAgain: ['再扫一次', 'Scan again'],
  scanNew: ['扫新设备上的二维码', 'Scan the code on your new device'],
  scanNewHow: ['在新设备上打开{team}，申请核准以后会出现。', 'Open {team} there and request approval to show it.'],
  noCamera: ['没有相机权限。可以改用安全码。', 'No camera access. You can use a security code instead.'],
  cannotScan: [
    '这台设备用不了扫码。可以改用安全码。', 'This device can’t scan codes. You can use a security code instead.',
  ],
  lookingUp: ['正在查这台设备…', 'Looking up this device…'],
  approveThisAsk: ['核准这台{device}？', 'Approve this {device}?'],
  approveThatAsk: ['核准{device}？', 'Approve {device}?'],
  approveThis: ['核准这台{device}', 'Approve this {device}'],
  approveThat: ['核准{device}', 'Approve {device}'],
  approve: ['核准', 'Approve'],
  approving: ['正在核准…', 'Approving…'],
  notMine: ['不是我的', 'Not mine'],
  decline: ['拒绝', 'Decline'],
  joinsAsYou: [
    '它会用你的账号进{team}，看到你能看到的项目。', 'It joins {team} as you and sees the projects you can see.',
  ],
  joinsAsYouByDigits: [
    '核准以后，它会用你的账号进{team}。先核对 3 组数字，两台设备都要在手边。',
    'Once approved, it joins {team} as you. First check 3 groups of digits, with both devices in front of you.',
  ],
  theyJoin: [
    '核准以后，它就能打开{team}的内容。先和{person}核对 3 组数字，打电话或者当面都行。',
    'Once approved, it can open what’s in {team}. First check 3 groups of digits with {person}, on a call or in ' +
      'person.',
  ],
  account: ['账号', 'Account'],
  accountIsYou: ['{person}（{you}）', '{person} ({you})'],
  invitedProject: ['一起加入的项目', 'Project'],
  requestedAt: ['申请时间', 'Requested'],
  today: ['今天 {time}', 'Today {time}'],
  sameByCode: [
    '新设备的二维码旁边有同一串指纹，可以对一下。', 'The same fingerprint is next to the code on the new device.',
  ],
  areReturning: [
    '{person}之前的设备都注销了。先确认真的是本人，再核对。',
    'All of {person}’s earlier devices were revoked. Make sure it’s really them before you check.',
  ],
  quickerThere: [
    '在发邀请的那台电脑上点一下最快。在这里要核对 3 组数字。',
    'It’s quickest on the computer that sent the invite. Here you’ll check 3 groups of digits.',
  ],
  startCheck: ['开始安全码核对', 'Start security check'],
  startOnCall: [
    '打通电话再点开始，10 分钟内要核对完。', 'Start once you’re on the call. You’ll have 10 minutes.',
  ],
  approveIsYou: ['确认是你本人，再核准这台设备', 'Confirm it’s you before approving this device'],
  updatingApprove: [
    '团队正在更新密钥，做完会接着核准。', 'The team’s keys are updating. Approval continues when that’s done.',
  ],
  projectChanged: [
    '要加入的项目和刚才写的不一样了，所以没有核准。看清楚现在写的项目，再核准一次。',
    'The project this person would join has changed, so nothing was approved. Check the one shown now, then approve ' +
      'again.',
  ],

  // Its digits are compared
  awaitOwn: ['等新{device}显示数字…', 'Waiting for the code…'],
  awaitOwnHow: [
    '在新{device}上打开{team}，点「显示 3 组安全码」。{left}',
    'On the new {device}, open {team} and choose Show 3-group security code. {left}',
  ],
  awaitThem: ['等{person}显示数字…', 'Waiting for {person}’s code…'],
  awaitThemHow: [
    '让对方打开{team}，点「显示 3 组安全码」。{left}', 'Ask them to open {team} and tap Show 3-group security code. {left}',
  ],
  sentence: ['{text}。', '{text}.'],
  typeOwn: ['照着新{device}填进来', 'Enter what the new {device} shows'],
  typeOwnHow: ['按顺序填 3 组数字，不能跳过。', 'Enter the 3 groups in order. You can’t skip this.'],
  typeTheirs: ['听{person}念，填进来', 'Type what {person} reads out'],
  typeTheirsHow: [
    '请对方按顺序念 3 组数字，不能跳过。', 'Ask them to read the 3 groups in order. You can’t skip this.',
  ],
  groupDiffersOwn: [
    '第 {group} 组不一样。再看一眼新{device}，是不是填错了。',
    'Group {group} doesn’t match. Look at the new {device} again, in case you mistyped it.',
  ],
  groupDiffers: [
    '第 {group} 组不一样。请对方再念一遍，看看是不是听错了。',
    'Group {group} doesn’t match. Ask them to read it again, in case you misheard.',
  ],
  allMatch: ['3 组都对上了', 'All 3 groups match'],
  matchMovesOn: ['对上一组，自动到下一组。', 'A match moves you to the next group.'],
  reallyDiffer: ['数字确实不一样', 'They really don’t match'],

  // What came of it
  done: ['完成', 'Done'],
  nextDevice: ['下一台', 'Next'],
  approvedTitle: ['核准好了', 'Approved'],
  approvedByCode: [
    '新{device}能打开{team}了。较早的内容会慢慢补齐。',
    'Your new {device} can open {team}. Older content fills in over time.',
  ],
  approvedOwn: [
    '回到新{device}上点「对上了」，它就能打开{team}了。',
    'Now choose “They match” on the new {device}. Then it can open {team}.',
  ],
  approvedTheirs: [
    '告诉{person}：数字都对上了，可以点「对上了」。点了以后，那台{device}才能打开{team}。',
    'Tell {person} the numbers match, so they can tap “They match”. After that, their {device} can open {team}.',
  ],
  notMineTitle: ['没有核准', 'Not approved'],
  notMineText: [
    '有人用你的公司账号申请了一台新设备。先改公司账号的密码，再告诉公司 IT。',
    'Someone used your company account to add a device. Change your company password, then tell your IT.',
  ],
  differTitle: ['数字对不上，没有核准', 'The numbers don’t match. Not approved.'],
  differOwn: [
    '那台{device}什么都没拿到。在它上面点「对不上」，再重新申请，核对一次。再对不上，就告诉公司 IT。',
    'That {device} got nothing. Choose “They don’t match” on it, then request again and check once more. If they ' +
      'still don’t match, tell your company’s IT.',
  ],
  differTheirs: [
    '那台{device}什么都没拿到。请{person}点「对不上」，再重新申请，核对一次。再对不上，就告诉公司 IT。',
    'That {device} got nothing. Ask {person} to tap “They don’t match”, then request again and check once more. If ' +
      'they still don’t match, tell your company’s IT.',
  ],
  lateOwn: [
    '10 分钟内没核对完，这次作废了。在新{device}上点「重新申请」，再来一次。',
    'It wasn’t finished within 10 minutes, so it no longer counts. Choose Request again on the new {device} and ' +
      'start over.',
  ],
  lateTheirs: [
    '10 分钟内没核对完，这次作废了。请{person}重新申请一次，打通电话再开始。',
    'It wasn’t finished within 10 minutes, so it no longer counts. Ask {person} to request again, and start once ' +
      'you’re on the call.',
  ],
  lateReminder: [
    '刚才的核对超时了。打开鱼鱼 Code 的{team}，点「重新申请」，好了告诉我。',
    'The check timed out. Open {team} in Yuyu Code, tap Request again, then let me know.',
  ],
  approvedByMe: ['你在另一台设备上核准过了', 'You already approved it on another device'],
  askedAgain: ['{who}重新申请了', '{who} requested again'],
  askedAgainHow: [
    '刚才那条作废了，从新的那条重新核对。', 'The earlier request no longer counts. Check the new one from the start.',
  ],
  openNewRequest: ['看新的申请', 'Open new request'],
  goneTitle: ['这条申请已经没了', 'This request is gone'],
  gone: ['对方撤回了，或者过期了。', 'It was withdrawn, or it expired.'],
  notAllowedTitle: ['你不能核准设备了', 'You can’t approve devices any more'],
  notAllowed: ['请团队所有者或别的管理员来。', 'Ask the team owner or another admin.'],
  needsLead: [
    '这条邀请带了项目，要{person}来核准。', 'This invite includes a project, so {person} needs to approve it.',
  ],
  itsLead: ['项目负责人', 'its lead'],
  theyCheck: ['{who}正在和{person}核对', '{who} is already checking with {person}'],
  youCheckWith: [
    '你正在另一台设备上和{person}核对', 'You’re already checking with {person} on another device',
  ],
  youCheckIt: ['你正在另一台设备上核对它', 'You’re already checking it on another device'],
  codeOverTitle: ['它的核准码用不了了', 'Its code no longer works'],
  codeOver: [
    '这条申请已经在核对安全码。接着把数字核对完，或者在新设备上重新申请。',
    'This request is already being checked with a security code. Finish that check, or request again on the new ' +
      'device.',
  ],
  codeOnlyTitle: ['这台手机不能再和它核对安全码了', 'This phone can’t check a code with it any more'],
  codeOnly: [
    '扫它的码接着核准，或者在新设备上重新申请。', 'Scan its code to go on, or request again on the new device.',
  ],
  noLockTitle: ['先给手机设个锁屏密码', 'Set a screen lock first'],
  noLock: [
    '核准等于交出团队密钥。给这台手机设好密码再来，或者改在电脑上核准。',
    'Approving hands over the team’s keys. Set a passcode on this phone, or approve on a computer.',
  ],
  notACodeTitle: ['这不是核准码', 'That’s not an approval code'],
  notACode: [
    '在新设备上打开{team}的「设备与安全」，扫那里的二维码。',
    'On the new device, open Devices & security in {team} and scan the code there.',
  ],
  oldCodeTitle: ['这个码过期了', 'This code has expired'],
  oldCode: [
    '扫新设备上现在显示的码。没有码就在那边点「重新申请」。',
    'Scan the code the new device shows now. If there isn’t one, tap Request again there.',
  ],
  notYoursTitle: ['这不是你的设备', 'This isn’t your device'],
  notYours: [
    '扫码只能核准你自己的设备。别人的设备要核对安全码。',
    'Scanning only approves your own devices. For someone else’s, check a security code.',
  ],
  checkDigits: ['去核对安全码', 'Check a security code'],
  codeOfTeam: ['这是{team}的核准码', 'This code is for {team}'],
  switchTo: ['切到{team}', 'Switch to {team}'],
  otherDeviceTitle: ['这台设备和登记的不一样', 'This device doesn’t match its request'],
  otherDevice: [
    '没有核准，团队操作也先停了。不要再试，把详情发给公司 IT。',
    'Not approved, and team actions are paused. Don’t try again. Send the details to your company’s IT.',
  ],
  oldPhoneTitle: ['旧手机还在用吗？', 'Still using your old phone?'],
  oldPhone: [
    '不用了就注销它，免得丢了以后还能打开{team}。', 'If not, revoke it, so nobody can open {team} with it.',
  ],
  revokeOldPhone: ['注销旧手机', 'Revoke old phone'],
  revokeThisPhone: ['注销这台手机', 'Revoke this phone'],
  stillInUse: ['还在用', 'Still using it'],

  // Devices are taken out
  revokeAsk: ['注销这台{device}？', 'Revoke this {device}?'],
  revokeWhat: [
    '它拿不到新内容了，一联网就会清掉存下的。团队密钥也会自动更新。找回来的话，要重新核准。',
    'It gets nothing new, and clears what it saved as soon as it’s online. Team keys update on their own. If you ' +
      'find it, approve it again.',
  ],
  revoke: ['注销', 'Revoke'],
  lastDeviceTitle: ['这是你最后一台核准过的设备', 'This is your last approved device'],
  lastDevice: [
    '注销以后，要找所有者或管理员核对安全码才能回来。',
    'After this, you’ll need the owner or an admin to check a security code with you.',
  ],
  lastOfOwner: [
    '注销以后，要用团队恢复码才能回来。先确认恢复码在手边。',
    'After this, you’ll need the team recovery code to get back in. Make sure you have it.',
  ],
  revokeAnyway: ['仍然注销', 'Revoke anyway'],
  revokedTitle: ['注销好了', 'Revoked'],
  alsoThere: [
    '你还在{team}。这台{device}在那边也要注销一次。', 'You’re also in {team}. Revoke this {device} there too.',
  ],
  goTo: ['去{team}', 'Go to {team}'],
  revokeIsYou: ['确认是你本人，再注销这台设备', 'Confirm it’s you before revoking this device'],
  revoking: ['正在注销', 'Revoking…'],
  updatingRevoke: [
    '团队正在更新密钥，做完会接着注销。', 'The team’s keys are updating. This continues when that’s done.',
  ],
  overtaken: ['刚才有别人也在改团队。再点一次。', 'Someone else just changed the team. Try once more.'],
});

export type TeamStepWord = keyof typeof WORDS;

const HOSTED: Partial<Record<TeamStepWord, Phrase>> = {
  refused: ['请稍后再试。仍有问题请联系团队所有者，还不行请用「报告问题」告诉我们。',
    'Try again later. Ask the team owner if it persists. If that doesn’t help, use “Report a problem”.'],
  mismatch: ['这组数字已失效。请重新申请并核对数字。仍对不上请联系邀请你的人，还不行请用「报告问题」告诉我们。',
    'This code no longer works. Request again and compare the numbers. If they still differ, ask whoever invited you, then use “Report a problem” if needed.'],
  unproven: ['已删除本次申请的密钥。请重新申请并核对安全码。再次遇到请联系团队所有者，还不行请用「报告问题」告诉我们。',
    'The request keys were deleted. Request again and check the security code. If this happens again, ask the team owner, then use “Report a problem” if needed.'],
  changed: ['已清除本机的团队密钥。请勿再用这份邀请。请联系邀请你的人，还不行请用「报告问题」告诉我们。',
    'Team keys were removed from this phone. Don’t reuse this invite. Ask whoever invited you. If that doesn’t help, use “Report a problem”.'],
  notMineText: ['有人用你的鱼鱼 Code 账号添加设备。请立即检查账号安全并联系团队所有者。还需要帮助请用「报告问题」告诉我们。',
    'Someone used your Yuyu Code account to add a device. Secure your account and contact the team owner. If you still need help, use “Report a problem”.'],
  differOwn: ['没有发送任何内容。请在新设备上选「对不上」，重新申请并核对数字。仍对不上请联系团队所有者，还不行请用「报告问题」告诉我们。',
    'Nothing was sent. Choose “They don’t match” on the new device, request again and compare the numbers. If they still differ, ask the team owner, then use “Report a problem” if needed.'],
  differTheirs: ['没有发送任何内容。请在新设备上选「对不上」，重新申请并核对数字。仍对不上请联系团队所有者，还不行请用「报告问题」告诉我们。',
    'Nothing was sent. Choose “They don’t match” on the new device, request again and compare the numbers. If they still differ, ask the team owner, then use “Report a problem” if needed.'],
  otherDevice: ['未批准，团队操作已暂停。请勿重试。请把详情发给团队所有者，还不行请用「报告问题」告诉我们。',
    'Not approved. Team actions are paused. Don’t retry. Send the details to the team owner. If that doesn’t help, use “Report a problem”.'],
};

/** A sentence with everything it names. What is filled in is taken as it is, also when it looks like a gap. */
export function teamStepText(word: TeamStepWord, language: string, fills: Record<string, string> = {}, hosted: boolean = false): string {
  const [zh, en] = hosted ? HOSTED[word] ?? WORDS[word] : WORDS[word];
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
