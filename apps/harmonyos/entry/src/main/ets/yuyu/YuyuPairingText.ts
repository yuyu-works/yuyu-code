// Yuyu Code's own pairing copy on HarmonyOS. A sync takes upstream's SystemTabletStrings.ets
// whole, so text that is ours alone lives here, picked by the same language rule.

/** Headline shown when account pairing ends without a reason during code confirmation. */
export function pairFailConfirmationTitleText(language: string): string {
  return language.toLowerCase().startsWith('zh')
    ? '配对确认中断'
    : 'Pairing confirmation interrupted';
}

/** Detail shown when account pairing ends without a reason during code confirmation. */
export function pairFailConfirmationDetailText(language: string): string {
  return language.toLowerCase().startsWith('zh')
    ? '请重新连接并核对两端的配对码。若一致，请在 2 分钟内在两台设备上确认。'
    : 'Connect again and check the codes. If they match, confirm on both devices within 2 minutes.';
}

/** Generic failure badge for account pairing failures other than unreachable, rejected, or device limit. */
export function pairFailGenericTagText(language: string): string {
  return language.toLowerCase().startsWith('zh')
    ? '配对失败'
    : 'Pairing failed';
}

export interface PairingText {
  lookupTitle: string;
  lookupNote: string;
  lookup: string;
  resolving: string;
  resolvingNote: string;
  targetTitle: string;
  targetNote: string;
  address: string;
  moreAddresses: string;
  showLess: string;
  relay: string;
  officialRelay: string;
  ownRelay: string;
  noAddress: string;
  fingerprint: string;
  fingerprintNote: string;
  pair: string;
  select: string;
  selected: string;
  choose: string;
  connect: string;
  connecting: string;
  compare: string;
  group: string;
  match: string;
  waiting: string;
  saving: string;
  added: string;
  declined: string;
  interrupted: string;
  retry: string;
  uncertain: string;
  pairAgain: string;
  review: string;
  reviewed: string;
  joined: string;
  manage: string;
}

const zh: PairingText = {
  lookupTitle: '用这个配对码找电脑？',
  lookupNote: '配对码会发给鱼鱼 Code 账号服务查地址。\n配对前还会让你再确认一次。',
  lookup: '联网查询', resolving: '正在查地址…', resolvingNote: '查到以后，会让你再确认一次。',
  targetTitle: '和这台电脑配对？', targetNote: '只和自己的电脑配对。\n不是你发起的，就点取消。',
  address: '地址', moreAddresses: '还有 %d 个', showLess: '收起',
  relay: '中继', officialRelay: '官方中继', ownRelay: '自建中继 · %s', noAddress: '此链接未提供地址',
  fingerprint: '密钥指纹', fingerprintNote: '电脑的配对窗口里有同一串指纹，可以对一下。', pair: '配对',
  select: '选择多台', selected: '已选', choose: '选择', connect: '连接所选电脑（%d）',
  connecting: '正在连接', compare: '电脑只显示单机码时，请逐台核对。', group: '请核对这组电脑的共用码',
  match: '共用码一致', waiting: '等待电脑批准', saving: '正在保存', added: '已配对',
  declined: '已拒绝', interrupted: '连接中断', retry: '重试',
  uncertain: '可能已经添加，请到那台电脑上核对。', pairAgain: '重新配对',
  review: '有 %d 次配对结果尚未确认。请在相关电脑的远程访问设置中检查设备列表，移除不需要的设备。',
  reviewed: '已核对设备列表',
  joined: '本机于 %t 收到通知，%d 已加入 %h。', manage: '如需移除，请在对应电脑上管理设备。',
};

const en: PairingText = {
  lookupTitle: 'Find a computer with this code?',
  lookupNote: 'The code goes to the Yuyu Code account service to look up the address.\nYou will be asked again before pairing.',
  lookup: 'Look it up', resolving: 'Looking up the address…', resolvingNote: 'Once it is found, you will be asked again.',
  targetTitle: 'Pair with this computer?', targetNote: 'Pair only with your own computers.\nIf you did not start this, choose Cancel.',
  address: 'Address', moreAddresses: '%d more', showLess: 'Show less',
  relay: 'Relay', officialRelay: 'Official relay', ownRelay: 'Own relay · %s', noAddress: 'No address in this link',
  fingerprint: 'Key fingerprint',
  fingerprintNote: 'The pairing window on your computer shows the same fingerprint, so you can compare them.', pair: 'Pair',
  select: 'Select computers', selected: 'Selected', choose: 'Select', connect: 'Connect selected (%d)',
  connecting: 'Connecting', compare: 'If a computer shows only its own code, compare it separately.',
  group: 'Compare the shared code for these computers', match: 'Shared code matches',
  waiting: 'Waiting for approval', saving: 'Saving', added: 'Paired', declined: 'Declined',
  interrupted: 'Disconnected', retry: 'Retry',
  uncertain: 'This device may already have been added. Check the device list on that computer.',
  pairAgain: 'Pair again',
  review: 'Unconfirmed pairings (%d). Check the device list in Remote access on each computer and remove any unwanted devices.',
  reviewed: 'I checked the device lists',
  joined: 'Received at %t. %d joined %h.', manage: 'To remove the device, manage it on the computer where it joined.',
};

export function pairingText(language: string): PairingText {
  return language.toLowerCase().startsWith('zh') ? zh : en;
}
