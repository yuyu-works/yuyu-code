// What Home and Computers say while a stored pairing is damaged.

import type { AppLanguage } from './Strings';

export interface DamagedPairingsStrings {
  oneDamaged: string;
  manyDamaged: string;
  damagedBody: string;
  removeAction: string;
  removeQuestion: string;
  removeExplained: string;
  removeAnswer: string;
  notCopied: string;
  nothingRemoved: string;
  closedTitle: string;
  closedBody: string;
  closedAgain: string;
  tryAgain: string;
  notStored: string;
}

const EN: DamagedPairingsStrings = {
  oneDamaged: '1 computer has to be paired again',
  manyDamaged: '%d computers have to be paired again',
  damagedBody: 'Damaged entries stay on this device until you pair again or remove them.',
  removeAction: 'Remove…',
  removeQuestion: 'Remove the damaged entries?',
  removeExplained: 'This removes the damaged entries from this device. You have to pair those computers again to use them. The computers that are listed stay, and a copy of what is removed is kept.',
  removeAnswer: 'Remove',
  notCopied: 'What has no copy can\'t be removed. Saving the copy did not work: %s',
  nothingRemoved: 'Not everything was removed: %s',
  closedTitle: 'The list of paired computers can\'t be opened',
  closedBody: 'This device doesn\'t give it out right now. Yuyu Code tries again by itself. Nothing stored was changed, and you can still pair a computer.',
  closedAgain: 'Tried again just now, without success.',
  tryAgain: 'Try again',
  notStored: 'The pairing could not be stored on this device.',
};

const ZH: DamagedPairingsStrings = {
  oneDamaged: '1 台电脑要重新配对',
  manyDamaged: '%d 台电脑要重新配对',
  damagedBody: '损坏的记录会留在这台设备上，直到你重新配对或移除。',
  removeAction: '移除…',
  removeQuestion: '移除损坏的记录？',
  removeExplained: '会从这台设备上移除损坏的记录，要再用这些电脑需要重新配对。列表里的电脑都会保留，移除的内容也会留一份副本。',
  removeAnswer: '移除',
  notCopied: '没有副本的记录不能移除。副本没有存成：%s',
  nothingRemoved: '没有全部移除：%s',
  closedTitle: '打不开已配对电脑的列表',
  closedBody: '这台设备现在不让读取。鱼鱼 Code 会自动再试。存下的内容没有改动，你仍然可以配对电脑。',
  closedAgain: '刚才又试了一次，还是不行。',
  tryAgain: '重试',
  notStored: '配对没能存到这台设备上。',
};

export function damagedPairingsStrings(language: AppLanguage): DamagedPairingsStrings {
  return language === 'zh-CN' ? ZH : EN;
}
