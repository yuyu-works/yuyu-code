// Yuyu Code's own bilingual copy for unsupported team/project deep links on HarmonyOS,
// kept under entry/src/main/ets/yuyu/ so upstream string table syncs never overwrite it.

export interface YuyuTeamUnsupportedCopy {
  navTitle: string;
  title: string;
  bodyTeam: string;
  bodyInvite: string;
  bodyProject: string;
  privacyNote: string;
  backLabel: string;
  dismissLabel: string;
}

const EN: YuyuTeamUnsupportedCopy = {
  navTitle: 'Teams',
  title: 'Teams aren\'t supported in this version',
  bodyTeam: 'This HarmonyOS version doesn\'t support teams yet. Open this link in Yuyu Code on desktop, or wait for a future update.',
  bodyInvite: 'This HarmonyOS version doesn\'t support joining teams yet. Accept this invite in Yuyu Code on desktop, or wait for a future update.',
  bodyProject: 'This HarmonyOS version doesn\'t support team projects yet. Open this project in Yuyu Code on desktop, or wait for a future update.',
  privacyNote: 'For your security, details from this link aren\'t saved or uploaded.',
  backLabel: 'Back',
  dismissLabel: 'Got it',
};

const ZH: YuyuTeamUnsupportedCopy = {
  navTitle: '团队',
  title: '这个版本还不支持团队',
  bodyTeam: '当前鸿蒙版本还不支持团队功能。请在鱼鱼 Code 桌面端打开此链接，或等待后续版本更新。',
  bodyInvite: '当前鸿蒙版本还不支持加入团队。请在鱼鱼 Code 桌面端接受邀请，或等待后续版本更新。',
  bodyProject: '当前鸿蒙版本还不支持团队项目。请在鱼鱼 Code 桌面端查看此项目，或等待后续版本更新。',
  privacyNote: '为保护安全，链接中的邀请信息不会被保存或上传。',
  backLabel: '返回',
  dismissLabel: '知道了',
};

/** Returns Yuyu Code's own bilingual copy for the unsupported team deep-link screen. */
export function yuyuTeamUnsupportedCopy(language: string): YuyuTeamUnsupportedCopy {
  return language.toLowerCase().startsWith('zh') ? ZH : EN;
}

/** Selects the target-specific explanation sentence for a team, invite, or project deep link. */
export function yuyuTeamUnsupportedBody(
  language: string,
  target: 'team' | 'invite' | 'project'
): string {
  const copy = yuyuTeamUnsupportedCopy(language);
  if (target === 'invite') {
    return copy.bodyInvite;
  }
  if (target === 'project') {
    return copy.bodyProject;
  }
  return copy.bodyTeam;
}
