// Labels for the layout preview. Nothing on this page calls a computer.

export interface PartsWords {
  title: string;
  back: string;
  closeDrawer: string;
  closeMenu: string;
  drawers: string;
  left: string;
  right: string;
  drag: string;
  menus: string;
  down: string;
  up: string;
  end: string;
  long: string;
  nested: string;
  option: string;
  pictures: string;
  camera: string;
  file: string;
  copy: string;
  pin: string;
  archive: string;
  showMore: string;
  choices: string;
  recent: string;
  star: string;
  switches: string;
  compact: string;
  colors: string;
  light: string;
  dark: string;
  allow: string;
  deny: string;
  caution: string;
}

const ZH: PartsWords = {
  title: '组件预览', back: '返回', closeDrawer: '关闭抽屉', closeMenu: '关闭菜单',
  drawers: '侧边抽屉', left: '左侧抽屉', right: '右侧抽屉', drag: '向屏幕边缘拖过一半，松手关闭。',
  menus: '小菜单', down: '向下展开', up: '向上展开', end: '右侧对齐', long: '滚动菜单', nested: '多级菜单',
  option: '选项', pictures: '照片', camera: '相机', file: '文件', copy: '复制', pin: '置顶', archive: '归档',
  showMore: '显示更多', choices: '筛选', recent: '最近使用', star: '已收藏',
  switches: '开关', compact: '小号开关', colors: '应答色', light: '浅色', dark: '深色',
  allow: '允许', deny: '拒绝', caution: '注意',
};

const EN: PartsWords = {
  title: 'Component preview', back: 'Back', closeDrawer: 'Close drawer', closeMenu: 'Close menu',
  drawers: 'Side drawers', left: 'Left drawer', right: 'Right drawer', drag: 'Drag past halfway toward the edge and release to close.',
  menus: 'Menus', down: 'Open below', up: 'Open above', end: 'Align right', long: 'Scrolling menu', nested: 'Submenu',
  option: 'Option', pictures: 'Photos', camera: 'Camera', file: 'File', copy: 'Copy', pin: 'Pin', archive: 'Archive',
  showMore: 'Show more', choices: 'Filter', recent: 'Recent', star: 'Starred',
  switches: 'Switch', compact: 'Small switch', colors: 'Response colors', light: 'Light', dark: 'Dark',
  allow: 'Allow', deny: 'Deny', caution: 'Caution',
};

export function partsWords(language: string): PartsWords {
  return language.startsWith('zh') ? ZH : EN;
}
