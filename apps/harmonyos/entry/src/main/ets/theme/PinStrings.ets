// Bilingual (EN + zh-Hans) copy for three-place pinning: Pinned section, Pin menu,
// disabled host-update reason, and confirmation / Undo / error toasts.

import type { PinScope } from '@yuyu/kit';
import type { AppLanguage } from './Strings';

export interface PinStrings {
  pinnedSection: string;
  pinAction: string;
  pinInProject: string;
  pinOnThisComputer: string;
  pinGlobally: string;
  unpinAction: string;
  updateComputerFirst: string;
  pinnedGloballyToast: string;
  pinnedOnComputerToast: string;
  pinnedInProjectToast: string;
  unpinnedToast: string;
  pinFailedToast: string;
  archivedToast: string;
  undoAction: string;
  everythingInPinned: string;
}

const EN_PIN_STRINGS: PinStrings = {
  pinnedSection: 'Pinned',
  pinAction: 'Pin',
  pinInProject: 'Pin in project',
  pinOnThisComputer: 'Pin on this computer',
  pinGlobally: 'Pin globally',
  unpinAction: 'Unpin',
  updateComputerFirst: 'Update {host} first',
  pinnedGloballyToast: 'Pinned globally',
  pinnedOnComputerToast: 'Pinned on this computer',
  pinnedInProjectToast: 'Pinned in project',
  unpinnedToast: 'Unpinned',
  pinFailedToast: 'Couldn’t update pin',
  archivedToast: 'Archived',
  undoAction: 'Undo',
  everythingInPinned: 'Everything is in Pinned above.',
};

const ZH_PIN_STRINGS: PinStrings = {
  pinnedSection: '置顶',
  pinAction: '置顶',
  pinInProject: '项目内置顶',
  pinOnThisComputer: '电脑内置顶',
  pinGlobally: '全局置顶',
  unpinAction: '取消置顶',
  updateComputerFirst: '要先更新 {host}',
  pinnedGloballyToast: '已全局置顶',
  pinnedOnComputerToast: '已电脑内置顶',
  pinnedInProjectToast: '已项目内置顶',
  unpinnedToast: '已取消置顶',
  pinFailedToast: '无法更改置顶',
  archivedToast: '已归档',
  undoAction: '撤销',
  everythingInPinned: '都在上面的「置顶」里。',
};

export function pinStrings(lang: AppLanguage): PinStrings {
  return lang === 'zh-CN' ? ZH_PIN_STRINGS : EN_PIN_STRINGS;
}

export function pinPlaceLabel(scope: PinScope, lang: AppLanguage): string {
  const s = pinStrings(lang);
  if (scope === 'project') return s.pinInProject;
  if (scope === 'global') return s.pinOnThisComputer;
  return s.pinGlobally;
}

export function pinUpdateFirstLabel(hostName: string, lang: AppLanguage): string {
  return pinStrings(lang).updateComputerFirst.replace('{host}', hostName);
}

export function pinToastMessage(scope: PinScope | null, lang: AppLanguage): string {
  const s = pinStrings(lang);
  if (scope === 'sidebar') return s.pinnedGloballyToast;
  if (scope === 'global') return s.pinnedOnComputerToast;
  if (scope === 'project') return s.pinnedInProjectToast;
  return s.unpinnedToast;
}
