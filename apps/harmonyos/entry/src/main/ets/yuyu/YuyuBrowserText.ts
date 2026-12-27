export interface BrowserTabsText {
  title: string;
  active: string;
  copyFailed: string;
  selectionUnconfirmed: string;
}

export function browserTabsText(language: string): BrowserTabsText {
  return language === 'zh-CN' ? {
    title: '浏览器标签页',
    active: '当前页',
    copyFailed: '未能复制链接。',
    selectionUnconfirmed: '已在手机上选中，无法确认电脑是否已切换。',
  } : {
    title: 'Browser tabs',
    active: 'Active',
    copyFailed: 'Could not copy the link.',
    selectionUnconfirmed: 'Selected on this device. Could not confirm the switch on the computer.',
  };
}
