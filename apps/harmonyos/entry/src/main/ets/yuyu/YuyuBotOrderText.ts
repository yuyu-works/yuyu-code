// Yuyu Code's own words for reordering the Bots on Home. Upstream's theme/*Strings.ets files are
// replaced verbatim on sync, so Yuyu-only keys live here.

export interface YuyuBotOrderStrings {
  allBots: string;
  reorder: string;
  moveToFront: string;
}

const EN: YuyuBotOrderStrings = {
  allBots: 'All Bots',
  reorder: 'Reorder',
  moveToFront: 'Move to front',
};

const ZH: YuyuBotOrderStrings = {
  allBots: '全部 Bot',
  reorder: '调整顺序',
  moveToFront: '移到最前',
};

export function yuyuBotOrderStrings(language: string): YuyuBotOrderStrings {
  return language.toLowerCase().startsWith('zh') ? ZH : EN;
}
