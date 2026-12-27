export interface BrowserTabsText {
  title: string;
  active: string;
  copyFailed: string;
}

export function browserTabsText(language: string): BrowserTabsText {
  return language === 'zh-CN' ? {
    title: '浏览器标签页',
    active: '当前页',
    copyFailed: '未能复制链接。',
  } : {
    title: 'Browser tabs',
    active: 'Active',
    copyFailed: 'Could not copy the link.',
  };
}
