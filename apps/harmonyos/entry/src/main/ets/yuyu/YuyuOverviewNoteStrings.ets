import type { AppLanguage } from '../theme/Strings';

export interface OverviewNoteStrings {
  sendNote: string;
  dismiss: string;
  allowedNoteFailed: string;
  deniedNoteFailed: string;
  planNoteFailed: string;
}

const EN: OverviewNoteStrings = {
  sendNote: 'Send note',
  dismiss: 'Dismiss',
  allowedNoteFailed: 'Allowed, but the note wasn\'t sent',
  deniedNoteFailed: 'Denied, but the note wasn\'t sent',
  planNoteFailed: 'Plan decision sent, but the note wasn\'t sent',
};

const ZH: OverviewNoteStrings = {
  sendNote: '发送说明',
  dismiss: '关闭',
  allowedNoteFailed: '已允许，但说明没送到',
  deniedNoteFailed: '已拒绝，但说明没送到',
  planNoteFailed: '计划决定已提交，但说明没送到',
};

export function overviewNoteStrings(lang: AppLanguage): OverviewNoteStrings {
  return lang === 'zh-CN' ? ZH : EN;
}
