interface PluginLinkWords {
  copy: string;
  copied: string;
  copyFailed: string;
  open: string;
  retry: string;
  loading: string;
}

export function pluginLinkText(language: string): PluginLinkWords {
  return language.toLowerCase().startsWith('zh') ? {
    copy: '复制链接', copied: '已复制链接', copyFailed: '复制失败', open: '在浏览器打开', retry: '重试', loading: '正在读取卡片…',
  } : {
    copy: 'Copy link', copied: 'Link copied', copyFailed: 'Could not copy link',
    open: 'Open in browser', retry: 'Retry', loading: 'Loading card…',
  };
}

export function pluginLinkError(language: string, code: string): string {
  const zh = language.toLowerCase().startsWith('zh');
  switch (code) {
    case 'not_found': return zh ? '插件在这个地址没找到内容。' : 'The plugin found nothing at this address.';
    case 'disabled': return zh ? '插件已停用。' : 'The plugin is off.';
    case 'crashed': return zh ? '插件脚本已停止。' : 'The plugin stopped running.';
    case 'timeout': return zh ? '读取卡片超时。' : 'The plugin took too long to respond.';
    case 'unavailable': return zh ? '无法连接电脑或插件。' : 'Could not reach the computer or plugin.';
    case 'unknown_method': return zh ? '这台电脑不支持链接卡片。' : 'This computer does not support link cards.';
    case 'restricted':
    case 'denied':
    case 'forbidden':
    case 'permission_denied': return zh ? '没有权限读取卡片。' : 'No permission to read this card.';
    default: return zh ? '插件无法读取这个链接。' : 'The plugin could not read this link.';
  }
}
