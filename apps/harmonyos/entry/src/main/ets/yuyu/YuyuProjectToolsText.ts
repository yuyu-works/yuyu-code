export interface ProjectFilesText {
  showIgnored: string;
  partialList: string;
  retry: string;
}

export function projectFilesText(language: string): ProjectFilesText {
  return language === 'zh-CN' ? {
    showIgnored: '显示忽略的',
    partialList: '只列出了前面一部分。',
    retry: '重试',
  } : {
    showIgnored: 'Show ignored',
    partialList: 'Only the first entries are shown.',
    retry: 'Retry',
  };
}
