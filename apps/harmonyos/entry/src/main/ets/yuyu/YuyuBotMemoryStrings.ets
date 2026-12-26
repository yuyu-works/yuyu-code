import type { AppLanguage } from '../theme/Strings';

export interface BotMemoryStrings {
  updateTarget: string;
  forgetTarget: string;
}

const EN: BotMemoryStrings = {
  updateTarget: 'Update “{title}”',
  forgetTarget: 'Forget “{title}”',
};

const ZH: BotMemoryStrings = {
  updateTarget: '更新「{title}」',
  forgetTarget: '忘记「{title}」',
};

export function botMemoryStrings(lang: AppLanguage): BotMemoryStrings {
  return lang === 'zh-CN' ? ZH : EN;
}
