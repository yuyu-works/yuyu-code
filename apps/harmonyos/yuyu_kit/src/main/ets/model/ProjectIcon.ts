// Custom project icons protocol, catalog, validation, and serialization,
// ported 1:1 from Kettu for iOS ProjectIcon.swift.

export type ProjectIconName =
  | 'folder'
  | 'code'
  | 'terminal'
  | 'git-branch'
  | 'bug'
  | 'wrench'
  | 'settings'
  | 'globe'
  | 'server'
  | 'database'
  | 'cloud'
  | 'cpu'
  | 'smartphone'
  | 'laptop'
  | 'sparkles'
  | 'brain'
  | 'robot'
  | 'flask'
  | 'rocket'
  | 'bolt'
  | 'palette'
  | 'layers'
  | 'cube'
  | 'package'
  | 'file'
  | 'book'
  | 'notebook'
  | 'briefcase'
  | 'chart'
  | 'shield'
  | 'lock'
  | 'compass'
  | 'home'
  | 'star'
  | 'heart'
  | 'flame'
  | 'bulb'
  | 'coffee'
  | 'gamepad'
  | 'music'
  | 'camera'
  | 'bookmark';

export type ProjectIconColor =
  | 'red'
  | 'orange'
  | 'yellow'
  | 'green'
  | 'blue'
  | 'purple'
  | 'pink'
  | 'slate';

export interface BuiltInProjectIcon {
  kind: 'icon';
  value: ProjectIconName;
  color?: ProjectIconColor;
}

export interface EmojiProjectIcon {
  kind: 'emoji';
  value: string;
}

/** A picture the computer keeps. `value` is its file there; `dataUrl` is the small copy sent to show it. */
export interface ImageProjectIcon {
  kind: 'image';
  value: string;
  dataUrl?: string;
}

export type ProjectIcon = BuiltInProjectIcon | EmojiProjectIcon | ImageProjectIcon;

export interface ProjectIconValidResult {
  valid: true;
  icon: ProjectIcon;
}

export interface ProjectIconInvalidResult {
  valid: false;
  error: string;
}

export type ProjectIconValidationResult = ProjectIconValidResult | ProjectIconInvalidResult;

export interface ProjectIconCatalogEntry {
  name: ProjectIconName;
  keywords: string[];
}

export interface ProjectIconWireObject {
  kind: 'icon' | 'emoji' | 'image';
  value: string;
  color?: ProjectIconColor;
  dataUrl?: string;
}

export type ProjectIconRawInput = Object | string | number | boolean | null | undefined;

interface RawIconCandidate {
  kind?: Object | string | number | boolean | null;
  value?: Object | string | number | boolean | null;
  color?: Object | string | number | boolean | null;
  dataUrl?: Object | string | number | boolean | null;
}

/** The largest side of a project picture, in pixels. */
export const PROJECT_ICON_IMAGE_MAX_PX: number = 64;

/** The most bytes a PNG or WebP project picture may have. */
export const PROJECT_ICON_IMAGE_MAX_BYTES: number = 32 * 1024;

/** The most bytes an SVG project picture may have. */
export const PROJECT_ICON_SVG_MAX_BYTES: number = 16 * 1024;

const IMAGE_FILE: RegExp = /^[0-9a-f]{16,64}\.(?:png|webp|svg)$/;
const IMAGE_DATA_URL: RegExp = /^data:(image\/(?:png|webp|svg\+xml));base64,([A-Za-z0-9+\/]+={0,2})$/;

/** The type and base64 text of a project picture's data URL. */
export interface ProjectIconImageData {
  mimeType: string;
  base64: string;
}

/** Whether `value` names a picture the way the computer names the ones it keeps. */
export function isProjectIconImageFile(value: string): boolean {
  return IMAGE_FILE.test(value);
}

/** Reads a project picture's data URL; undefined for another type or one over the size limit. */
export function parseProjectIconImage(dataUrl: string | undefined): ProjectIconImageData | undefined {
  if (dataUrl === undefined || dataUrl.length > Math.ceil(PROJECT_ICON_IMAGE_MAX_BYTES / 3) * 4 + 64) {
    return undefined;
  }
  const match = IMAGE_DATA_URL.exec(dataUrl);
  if (match === null) return undefined;
  const base64 = match[2];
  if (base64.length % 4 !== 0) return undefined;
  const padding = base64.endsWith('==') ? 2 : base64.endsWith('=') ? 1 : 0;
  const bytes = base64.length / 4 * 3 - padding;
  const limit = match[1] === 'image/svg+xml' ? PROJECT_ICON_SVG_MAX_BYTES : PROJECT_ICON_IMAGE_MAX_BYTES;
  return bytes <= limit ? { mimeType: match[1], base64 } : undefined;
}

/** Maximum UTF-16 code-unit length for a single emoji grapheme cluster (ZWJ/skin-tone sequences). */
export const PROJECT_ICON_EMOJI_MAX_UTF16_LENGTH: number = 32;

/** All 42 built-in project icon names in canonical host protocol order. */
export const PROJECT_ICON_NAMES: ReadonlyArray<ProjectIconName> = [
  'folder',
  'code',
  'terminal',
  'git-branch',
  'bug',
  'wrench',
  'settings',
  'globe',
  'server',
  'database',
  'cloud',
  'cpu',
  'smartphone',
  'laptop',
  'sparkles',
  'brain',
  'robot',
  'flask',
  'rocket',
  'bolt',
  'palette',
  'layers',
  'cube',
  'package',
  'file',
  'book',
  'notebook',
  'briefcase',
  'chart',
  'shield',
  'lock',
  'compass',
  'home',
  'star',
  'heart',
  'flame',
  'bulb',
  'coffee',
  'gamepad',
  'music',
  'camera',
  'bookmark',
];

/** All 8 theme-adapted preset color tokens in canonical order. */
export const PROJECT_ICON_COLORS: ReadonlyArray<ProjectIconColor> = [
  'red',
  'orange',
  'yellow',
  'green',
  'blue',
  'purple',
  'pink',
  'slate',
];

/** Preset color swatches: null represents the default neutral tint, followed by all 8 colors. */
export const PROJECT_ICON_COLOR_SWATCHES: ReadonlyArray<ProjectIconColor | null> = [
  null,
  'red',
  'orange',
  'yellow',
  'green',
  'blue',
  'purple',
  'pink',
  'slate',
];

const PROJECT_ICON_NAME_SET: Set<string> = new Set<string>(PROJECT_ICON_NAMES);
const PROJECT_ICON_COLOR_SET: Set<string> = new Set<string>(PROJECT_ICON_COLORS);

/** All 42 built-in project icons with English and Simplified Chinese search keywords. */
export const PROJECT_ICON_CATALOG: ReadonlyArray<ProjectIconCatalogEntry> = [
  { name: 'folder', keywords: ['folder', 'dir', 'directory', '文件夹', '目录'] },
  { name: 'code', keywords: ['code', 'dev', 'source', 'programming', '代码', '开发'] },
  { name: 'terminal', keywords: ['terminal', 'cli', 'shell', 'console', 'backend', '终端', '命令行', '后端'] },
  { name: 'git-branch', keywords: ['git', 'branch', 'repo', 'version', '分支', '仓库'] },
  { name: 'bug', keywords: ['bug', 'debug', 'fix', 'test', '调试', '测试', '修复'] },
  { name: 'wrench', keywords: ['wrench', 'tool', 'tools', 'build', 'utils', '工具', '构建'] },
  { name: 'settings', keywords: ['settings', 'config', 'gear', 'ops', '设置', '配置', '运维'] },
  { name: 'globe', keywords: ['globe', 'web', 'frontend', 'site', 'network', '网页', '前端', '网站', '地球'] },
  { name: 'server', keywords: ['server', 'api', 'infra', 'service', 'backend', '服务器', '服务', '接口'] },
  { name: 'database', keywords: ['database', 'db', 'sql', 'storage', 'data', '数据库', '存储', '数据'] },
  { name: 'cloud', keywords: ['cloud', 'deploy', 'sync', 'saas', '云', '云端', '部署'] },
  { name: 'cpu', keywords: ['cpu', 'chip', 'hardware', 'kernel', 'system', '芯片', '硬件', '系统', '内核'] },
  { name: 'smartphone', keywords: ['smartphone', 'mobile', 'phone', 'ios', 'android', 'app', '手机', '移动', '客户端'] },
  { name: 'laptop', keywords: ['laptop', 'desktop', 'computer', 'mac', 'client', '桌面', '电脑', '客户端'] },
  { name: 'sparkles', keywords: ['sparkles', 'ai', 'llm', 'magic', 'agent', '智能', '灵感', '星光'] },
  { name: 'brain', keywords: ['brain', 'ai', 'ml', 'model', 'research', '大脑', '人工智能', '模型', '研究'] },
  { name: 'robot', keywords: ['robot', 'bot', 'agent', 'automation', '机器人', '自动化', '智能体'] },
  { name: 'flask', keywords: ['flask', 'lab', 'labs', 'experiment', 'demo', 'prototype', '实验', '试验', '原型'] },
  { name: 'rocket', keywords: ['rocket', 'launch', 'ship', 'startup', 'release', '火箭', '发布', '启动'] },
  { name: 'bolt', keywords: ['bolt', 'flash', 'fast', 'speed', 'performance', '闪电', '性能', '加速'] },
  { name: 'palette', keywords: ['palette', 'design', 'ui', 'art', 'theme', 'color', '设计', '调色板', '画板', '主题'] },
  { name: 'layers', keywords: ['layers', 'stack', 'architecture', 'design', '图层', '架构', '栈'] },
  { name: 'cube', keywords: ['cube', 'module', 'sdk', '3d', 'block', '模块', '组件', '立方体'] },
  { name: 'package', keywords: ['package', 'box', 'library', 'npm', 'release', '包', '依赖', '组件库'] },
  { name: 'file', keywords: ['file', 'doc', 'document', 'text', '文件', '文档'] },
  { name: 'book', keywords: ['book', 'docs', 'wiki', 'guide', 'manual', '书', '书本', '文档库', '知识库'] },
  { name: 'notebook', keywords: ['notebook', 'note', 'notes', 'journal', 'memo', '笔记', '备忘'] },
  { name: 'briefcase', keywords: ['briefcase', 'work', 'business', 'client', 'company', '工作', '商务', '公司', '客户'] },
  { name: 'chart', keywords: ['chart', 'analytics', 'metrics', 'finance', 'report', '图表', '分析', '指标', '报表'] },
  { name: 'shield', keywords: ['shield', 'security', 'auth', 'guard', 'safe', '安全', '盾牌', '防护'] },
  { name: 'lock', keywords: ['lock', 'private', 'secret', 'vault', 'crypto', '锁', '加密', '私密'] },
  { name: 'compass', keywords: ['compass', 'explore', 'roadmap', 'navigation', '指南针', '探索', '路线图'] },
  { name: 'home', keywords: ['home', 'personal', 'local', 'main', '首页', '个人', '主项目'] },
  { name: 'star', keywords: ['star', 'favorite', 'important', 'featured', '星标', '收藏', '重要'] },
  { name: 'heart', keywords: ['heart', 'love', 'hobby', 'life', '心', '喜欢', '生活', '爱好'] },
  { name: 'flame', keywords: ['flame', 'fire', 'hot', 'urgent', 'prod', '火焰', '热门', '紧急', '核心'] },
  { name: 'bulb', keywords: ['bulb', 'idea', 'brainstorm', 'draft', '灯泡', '想法', '创意'] },
  { name: 'coffee', keywords: ['coffee', 'side', 'casual', 'daily', '咖啡', '日常', '副业'] },
  { name: 'gamepad', keywords: ['gamepad', 'game', 'play', 'fun', '游戏', '手柄', '娱乐'] },
  { name: 'music', keywords: ['music', 'audio', 'sound', 'media', '音乐', '音频', '声音'] },
  { name: 'camera', keywords: ['camera', 'photo', 'video', 'media', 'image', '相机', '影像', '图片', '视频'] },
  { name: 'bookmark', keywords: ['bookmark', 'reading', 'reference', 'archive', '书签', '参考', '归档'] },
];

/** All 48 curated emojis aligned with desktop and iOS pickers. */
export const CURATED_PROJECT_EMOJIS: ReadonlyArray<string> = [
  '🚀', '💻', '⚡', '🛠️', '🐛', '🧪', '🌐', '📡',
  '🗄️', '☁️', '🤖', '🧠', '✨', '🎨', '📦', '📱',
  '🖥️', '🔒', '🛡️', '📚', '📝', '📊', '📈', '💼',
  '🧭', '🎯', '🔥', '💡', '⭐', '❤️', '🌱', '🌿',
  '🦊', '🐱', '🐙', '🐳', '🦀', '🐍', '💎', '🔮',
  '🎵', '📷', '🎮', '☕', '🏠', '🌍', '🏁', '📌',
];

/** Maps a canonical ProjectIconName to the Hugeicons glyph key rendered by YuyuIcon. */
export function projectIconGlyphKey(name: ProjectIconName): string {
  switch (name) {
    case 'git-branch': return 'branch';
    case 'server': return 'server-stack';
    case 'database': return 'database';
    case 'smartphone': return 'phone';
    case 'robot': return 'robot';
    case 'palette': return 'paint';
    case 'book': return 'book-open';
    case 'chart': return 'chart-line';
    case 'lock': return 'lock';
    default: return name;
  }
}

export function isProjectIconName(raw: string): boolean {
  return PROJECT_ICON_NAME_SET.has(raw);
}

export function isProjectIconColor(raw: string): boolean {
  return PROJECT_ICON_COLOR_SET.has(raw);
}

export function projectIconsEqual(a: ProjectIcon | undefined, b: ProjectIcon | undefined): boolean {
  if (a === undefined && b === undefined) return true;
  if (a === undefined || b === undefined) return false;
  if (a.kind !== b.kind) return false;
  if (a.kind === 'emoji' && b.kind === 'emoji') {
    return a.value === b.value;
  }
  if (a.kind === 'icon' && b.kind === 'icon') {
    return a.value === b.value && a.color === b.color;
  }
  if (a.kind === 'image' && b.kind === 'image') {
    return a.value === b.value;
  }
  return false;
}

/** For `projects.update`: a picture goes back as the computer's own file name, never with its data. */
export function encodeProjectIcon(icon: ProjectIcon): ProjectIconWireObject {
  if (icon.kind === 'emoji') {
    return { kind: 'emoji', value: icon.value };
  }
  if (icon.kind === 'image') {
    return { kind: 'image', value: icon.value };
  }
  if (icon.color !== undefined) {
    return { kind: 'icon', value: icon.value, color: icon.color };
  }
  return { kind: 'icon', value: icon.value };
}

/** Filters built-in project icons by English/Chinese keywords, canonical names, or localized labels. */
export function filterProjectIcons(
  query: string,
  localizedLabel?: (name: ProjectIconName) => string,
): ProjectIconCatalogEntry[] {
  const needle = query.trim().toLowerCase();
  if (needle.length === 0) return PROJECT_ICON_CATALOG.slice();
  const terms = needle.split(/\s+/).filter((t: string): boolean => t.length > 0);
  if (terms.length === 0) return PROJECT_ICON_CATALOG.slice();
  const matched: ProjectIconCatalogEntry[] = [];
  for (let i = 0; i < PROJECT_ICON_CATALOG.length; i++) {
    const entry = PROJECT_ICON_CATALOG[i];
    const label = localizedLabel !== undefined ? localizedLabel(entry.name).toLowerCase() : '';
    let allMatch = true;
    for (let j = 0; j < terms.length; j++) {
      const term = terms[j];
      let found = entry.name.includes(term) || (label.length > 0 && label.includes(term));
      if (!found) {
        for (let k = 0; k < entry.keywords.length; k++) {
          if (entry.keywords[k].toLowerCase().includes(term)) {
            found = true;
            break;
          }
        }
      }
      if (!found) {
        allMatch = false;
        break;
      }
    }
    if (allMatch) matched.push(entry);
  }
  return matched;
}

export function pickBuiltInProjectIcon(name: ProjectIconName, activeColor?: ProjectIconColor): ProjectIcon {
  if (activeColor !== undefined) {
    return { kind: 'icon', value: name, color: activeColor };
  }
  return { kind: 'icon', value: name };
}

export function pickProjectIconColor(color: ProjectIconColor | undefined, current: ProjectIcon | undefined): ProjectIcon {
  const name: ProjectIconName = current !== undefined && current.kind === 'icon' ? current.value : 'folder';
  if (color !== undefined) {
    return { kind: 'icon', value: name, color };
  }
  return { kind: 'icon', value: name };
}

export function applyCustomProjectEmoji(raw: string): ProjectIcon | undefined {
  const emoji = extractSingleProjectEmoji(raw);
  if (emoji === undefined) return undefined;
  return { kind: 'emoji', value: emoji };
}

/** Strictly validates an untrusted JSON project icon payload. */
export function validateProjectIcon(raw: ProjectIconRawInput): ProjectIconValidationResult {
  if (raw === null || raw === undefined || typeof raw !== 'object' || Array.isArray(raw)) {
    return { valid: false, error: 'icon must be an object or null' };
  }
  const obj = raw as RawIconCandidate;
  if (obj.kind === 'icon') {
    if (typeof obj.value !== 'string' || !isProjectIconName(obj.value)) {
      return { valid: false, error: 'icon.value must be a supported built-in icon' };
    }
    const name = obj.value as ProjectIconName;
    if (obj.color !== undefined && obj.color !== null) {
      if (typeof obj.color !== 'string' || !isProjectIconColor(obj.color)) {
        return { valid: false, error: 'icon.color must be a supported color token' };
      }
      return { valid: true, icon: { kind: 'icon', value: name, color: obj.color as ProjectIconColor } };
    }
    return { valid: true, icon: { kind: 'icon', value: name } };
  }
  if (obj.kind === 'emoji') {
    if (obj.color !== undefined && obj.color !== null) {
      return { valid: false, error: 'emoji icons do not accept a color' };
    }
    if (typeof obj.value !== 'string') {
      return { valid: false, error: 'icon.value must be an emoji string' };
    }
    const emoji = extractSingleProjectEmoji(obj.value);
    if (emoji === undefined) {
      return { valid: false, error: 'icon.value must be a single valid emoji' };
    }
    return { valid: true, icon: { kind: 'emoji', value: emoji } };
  }
  if (obj.kind === 'image') {
    const picture = parseProjectIcon(raw);
    return picture !== undefined ? { valid: true, icon: picture }
      : { valid: false, error: 'icon.value must be a valid cached icon filename' };
  }
  return { valid: false, error: 'icon.kind must be "icon", "emoji", or "image"' };
}

/**
 * Lenient parser for persisted or remote project icon payloads. Drops malformed or unrecognized
 * icon values to undefined, and drops only unrecognized color tokens on valid built-in icons.
 */
export function parseProjectIcon(raw: ProjectIconRawInput): ProjectIcon | undefined {
  if (raw === null || raw === undefined || typeof raw !== 'object' || Array.isArray(raw)) {
    return undefined;
  }
  const obj = raw as RawIconCandidate;
  if (obj.kind === 'icon') {
    if (typeof obj.value !== 'string' || !isProjectIconName(obj.value)) {
      return undefined;
    }
    const name = obj.value as ProjectIconName;
    if (typeof obj.color === 'string' && isProjectIconColor(obj.color)) {
      return { kind: 'icon', value: name, color: obj.color as ProjectIconColor };
    }
    return { kind: 'icon', value: name };
  }
  if (obj.kind === 'emoji') {
    if (typeof obj.value !== 'string') return undefined;
    const emoji = extractSingleProjectEmoji(obj.value);
    return emoji !== undefined ? { kind: 'emoji', value: emoji } : undefined;
  }
  if (obj.kind === 'image') {
    if (typeof obj.value !== 'string' || !isProjectIconImageFile(obj.value)) return undefined;
    // Without a copy that can be shown it is still the project's icon, so saving the project keeps it.
    if (typeof obj.dataUrl === 'string' && parseProjectIconImage(obj.dataUrl) !== undefined) {
      return { kind: 'image', value: obj.value, dataUrl: obj.dataUrl };
    }
    return { kind: 'image', value: obj.value };
  }
  return undefined;
}

// MARK: - Platform-independent single emoji grapheme validator

interface CodePointRange {
  start: number;
  end: number;
}

const KEYCAP_SCALAR: number = 0x20E3;
const VARIATION_TEXT: number = 0xFE0E;
const VARIATION_EMOJI: number = 0xFE0F;
const ZWJ_SCALAR: number = 0x200D;
const REGIONAL_START: number = 0x1F1E6;
const REGIONAL_END: number = 0x1F1FF;
const SKIN_TONE_START: number = 0x1F3FB;
const SKIN_TONE_END: number = 0x1F3FF;
const TAG_START: number = 0xE0020;
const TAG_END: number = 0xE007E;
const TAG_CANCEL: number = 0xE007F;

// Sorted inclusive (start, end) ranges matching Unicode Extended_Pictographic.
const EXTENDED_PICTOGRAPHIC_RANGES: ReadonlyArray<CodePointRange> = [
  { start: 0xA9, end: 0xA9 },
  { start: 0xAE, end: 0xAE },
  { start: 0x203C, end: 0x203C },
  { start: 0x2049, end: 0x2049 },
  { start: 0x2122, end: 0x2122 },
  { start: 0x2139, end: 0x2139 },
  { start: 0x2194, end: 0x2199 },
  { start: 0x21A9, end: 0x21AA },
  { start: 0x231A, end: 0x231B },
  { start: 0x2328, end: 0x2328 },
  { start: 0x23CF, end: 0x23CF },
  { start: 0x23E9, end: 0x23F3 },
  { start: 0x23F8, end: 0x23FA },
  { start: 0x24C2, end: 0x24C2 },
  { start: 0x25AA, end: 0x25AB },
  { start: 0x25B6, end: 0x25B6 },
  { start: 0x25C0, end: 0x25C0 },
  { start: 0x25FB, end: 0x25FE },
  { start: 0x2600, end: 0x2604 },
  { start: 0x260E, end: 0x260E },
  { start: 0x2611, end: 0x2611 },
  { start: 0x2614, end: 0x2615 },
  { start: 0x2618, end: 0x2618 },
  { start: 0x261D, end: 0x261D },
  { start: 0x2620, end: 0x2620 },
  { start: 0x2622, end: 0x2623 },
  { start: 0x2626, end: 0x2626 },
  { start: 0x262A, end: 0x262A },
  { start: 0x262E, end: 0x262F },
  { start: 0x2638, end: 0x263A },
  { start: 0x2640, end: 0x2640 },
  { start: 0x2642, end: 0x2642 },
  { start: 0x2648, end: 0x2653 },
  { start: 0x265F, end: 0x2660 },
  { start: 0x2663, end: 0x2663 },
  { start: 0x2665, end: 0x2666 },
  { start: 0x2668, end: 0x2668 },
  { start: 0x267B, end: 0x267B },
  { start: 0x267E, end: 0x267F },
  { start: 0x2692, end: 0x2697 },
  { start: 0x2699, end: 0x2699 },
  { start: 0x269B, end: 0x269C },
  { start: 0x26A0, end: 0x26A1 },
  { start: 0x26A7, end: 0x26A7 },
  { start: 0x26AA, end: 0x26AB },
  { start: 0x26B0, end: 0x26B1 },
  { start: 0x26BD, end: 0x26BE },
  { start: 0x26C4, end: 0x26C5 },
  { start: 0x26C8, end: 0x26C8 },
  { start: 0x26CE, end: 0x26CF },
  { start: 0x26D1, end: 0x26D1 },
  { start: 0x26D3, end: 0x26D4 },
  { start: 0x26E9, end: 0x26EA },
  { start: 0x26F0, end: 0x26F5 },
  { start: 0x26F7, end: 0x26FA },
  { start: 0x26FD, end: 0x26FD },
  { start: 0x2702, end: 0x2702 },
  { start: 0x2705, end: 0x2705 },
  { start: 0x2708, end: 0x270D },
  { start: 0x270F, end: 0x270F },
  { start: 0x2712, end: 0x2712 },
  { start: 0x2714, end: 0x2714 },
  { start: 0x2716, end: 0x2716 },
  { start: 0x271D, end: 0x271D },
  { start: 0x2721, end: 0x2721 },
  { start: 0x2728, end: 0x2728 },
  { start: 0x2733, end: 0x2734 },
  { start: 0x2744, end: 0x2744 },
  { start: 0x2747, end: 0x2747 },
  { start: 0x274C, end: 0x274C },
  { start: 0x274E, end: 0x274E },
  { start: 0x2753, end: 0x2755 },
  { start: 0x2757, end: 0x2757 },
  { start: 0x2763, end: 0x2764 },
  { start: 0x2795, end: 0x2797 },
  { start: 0x27A1, end: 0x27A1 },
  { start: 0x27B0, end: 0x27B0 },
  { start: 0x27BF, end: 0x27BF },
  { start: 0x2934, end: 0x2935 },
  { start: 0x2B05, end: 0x2B07 },
  { start: 0x2B1B, end: 0x2B1C },
  { start: 0x2B50, end: 0x2B50 },
  { start: 0x2B55, end: 0x2B55 },
  { start: 0x3030, end: 0x3030 },
  { start: 0x303D, end: 0x303D },
  { start: 0x3297, end: 0x3297 },
  { start: 0x3299, end: 0x3299 },
  { start: 0x1F004, end: 0x1F004 },
  { start: 0x1F02C, end: 0x1F02F },
  { start: 0x1F094, end: 0x1F09F },
  { start: 0x1F0AF, end: 0x1F0B0 },
  { start: 0x1F0C0, end: 0x1F0C0 },
  { start: 0x1F0CF, end: 0x1F0D0 },
  { start: 0x1F0F6, end: 0x1F0FF },
  { start: 0x1F170, end: 0x1F171 },
  { start: 0x1F17E, end: 0x1F17F },
  { start: 0x1F18E, end: 0x1F18E },
  { start: 0x1F191, end: 0x1F19A },
  { start: 0x1F1AE, end: 0x1F1E5 },
  { start: 0x1F201, end: 0x1F20F },
  { start: 0x1F21A, end: 0x1F21A },
  { start: 0x1F22F, end: 0x1F22F },
  { start: 0x1F232, end: 0x1F23A },
  { start: 0x1F23C, end: 0x1F23F },
  { start: 0x1F249, end: 0x1F25F },
  { start: 0x1F266, end: 0x1F321 },
  { start: 0x1F324, end: 0x1F393 },
  { start: 0x1F396, end: 0x1F397 },
  { start: 0x1F399, end: 0x1F39B },
  { start: 0x1F39E, end: 0x1F3F0 },
  { start: 0x1F3F3, end: 0x1F3F5 },
  { start: 0x1F3F7, end: 0x1F3FA },
  { start: 0x1F400, end: 0x1F4FD },
  { start: 0x1F4FF, end: 0x1F53D },
  { start: 0x1F549, end: 0x1F54E },
  { start: 0x1F550, end: 0x1F567 },
  { start: 0x1F56F, end: 0x1F570 },
  { start: 0x1F573, end: 0x1F57A },
  { start: 0x1F587, end: 0x1F587 },
  { start: 0x1F58A, end: 0x1F58D },
  { start: 0x1F590, end: 0x1F590 },
  { start: 0x1F595, end: 0x1F596 },
  { start: 0x1F5A4, end: 0x1F5A5 },
  { start: 0x1F5A8, end: 0x1F5A8 },
  { start: 0x1F5B1, end: 0x1F5B2 },
  { start: 0x1F5BC, end: 0x1F5BC },
  { start: 0x1F5C2, end: 0x1F5C4 },
  { start: 0x1F5D1, end: 0x1F5D3 },
  { start: 0x1F5DC, end: 0x1F5DE },
  { start: 0x1F5E1, end: 0x1F5E1 },
  { start: 0x1F5E3, end: 0x1F5E3 },
  { start: 0x1F5E8, end: 0x1F5E8 },
  { start: 0x1F5EF, end: 0x1F5EF },
  { start: 0x1F5F3, end: 0x1F5F3 },
  { start: 0x1F5FA, end: 0x1F64F },
  { start: 0x1F680, end: 0x1F6C5 },
  { start: 0x1F6CB, end: 0x1F6D2 },
  { start: 0x1F6D5, end: 0x1F6E5 },
  { start: 0x1F6E9, end: 0x1F6E9 },
  { start: 0x1F6EB, end: 0x1F6F0 },
  { start: 0x1F6F3, end: 0x1F6FF },
  { start: 0x1F7DA, end: 0x1F7FF },
  { start: 0x1F80C, end: 0x1F80F },
  { start: 0x1F848, end: 0x1F84F },
  { start: 0x1F85A, end: 0x1F85F },
  { start: 0x1F888, end: 0x1F88F },
  { start: 0x1F8AE, end: 0x1F8AF },
  { start: 0x1F8BC, end: 0x1F8BF },
  { start: 0x1F8C2, end: 0x1F8CF },
  { start: 0x1F8D9, end: 0x1F8FF },
  { start: 0x1F90C, end: 0x1F93A },
  { start: 0x1F93C, end: 0x1F945 },
  { start: 0x1F947, end: 0x1F9FF },
  { start: 0x1FA58, end: 0x1FA5F },
  { start: 0x1FA6E, end: 0x1FAFF },
  { start: 0x1FC00, end: 0x1FFFD },
];

function isExtendedPictographic(cp: number): boolean {
  let low = 0;
  let high = EXTENDED_PICTOGRAPHIC_RANGES.length - 1;
  while (low <= high) {
    const mid = (low + high) >> 1;
    const range = EXTENDED_PICTOGRAPHIC_RANGES[mid];
    if (cp < range.start) {
      high = mid - 1;
    } else if (cp > range.end) {
      low = mid + 1;
    } else {
      return true;
    }
  }
  return false;
}

function isKeycapBase(cp: number): boolean {
  return cp === 0x23 || cp === 0x2A || (cp >= 0x30 && cp <= 0x39);
}

function isRegionalIndicator(cp: number): boolean {
  return cp >= REGIONAL_START && cp <= REGIONAL_END;
}

function isSkinTone(cp: number): boolean {
  return cp >= SKIN_TONE_START && cp <= SKIN_TONE_END;
}

function toCodePoints(str: string): number[] {
  const out: number[] = [];
  let i = 0;
  while (i < str.length) {
    const cp = str.codePointAt(i);
    if (cp === undefined) break;
    out.push(cp);
    i += cp > 0xFFFF ? 2 : 1;
  }
  return out;
}

function isSingleEmojiCluster(cps: number[]): boolean {
  if (cps.length === 0) return false;
  // Regional flag pair (e.g. 🇺🇸)
  if (cps.length === 2 && isRegionalIndicator(cps[0]) && isRegionalIndicator(cps[1])) {
    return true;
  }
  // Keycap sequence (e.g. 1️⃣, #️⃣, *️⃣)
  if (cps.length === 2 && isKeycapBase(cps[0]) && cps[1] === KEYCAP_SCALAR) {
    return true;
  }
  if (cps.length === 3 && isKeycapBase(cps[0]) && cps[1] === VARIATION_EMOJI && cps[2] === KEYCAP_SCALAR) {
    return true;
  }
  // Extended_Pictographic cluster with optional variation selector, skin-tone modifier,
  // tag sequence (subdivision flags), and ZWJ-joined emoji components.
  let idx = 0;
  let hasPictographic = false;
  while (idx < cps.length) {
    if (!isExtendedPictographic(cps[idx])) {
      return false;
    }
    hasPictographic = true;
    idx++;
    // Optional variation selector or Fitzpatrick modifier
    if (idx < cps.length && (cps[idx] === VARIATION_EMOJI || cps[idx] === VARIATION_TEXT)) {
      idx++;
    }
    if (idx < cps.length && isSkinTone(cps[idx])) {
      idx++;
    }
    if (idx < cps.length && cps[idx] === VARIATION_EMOJI) {
      idx++;
    }
    // Optional tag sequence (e.g. England / Scotland / Wales flags)
    if (idx < cps.length && cps[idx] >= TAG_START && cps[idx] <= TAG_END) {
      while (idx < cps.length && cps[idx] >= TAG_START && cps[idx] <= TAG_END) {
        idx++;
      }
      if (idx < cps.length && cps[idx] === TAG_CANCEL) {
        idx++;
      } else {
        return false;
      }
    }
    if (idx < cps.length) {
      if (cps[idx] === ZWJ_SCALAR) {
        idx++;
        if (idx >= cps.length) return false;
      } else {
        return false;
      }
    }
  }
  return hasPictographic;
}

/**
 * Returns the trimmed single emoji grapheme when `raw` is a valid custom project emoji,
 * or undefined when empty, too long, contains control characters, has multiple graphemes,
 * or is not an emoji.
 */
export function extractSingleProjectEmoji(raw: string): string | undefined {
  for (let i = 0; i < raw.length; i++) {
    const code = raw.charCodeAt(i);
    if (code <= 0x1F || code === 0x7F) {
      return undefined;
    }
  }
  const trimmed = raw.trim();
  if (trimmed.length === 0 || trimmed.length > PROJECT_ICON_EMOJI_MAX_UTF16_LENGTH) {
    return undefined;
  }
  const cps = toCodePoints(trimmed);
  if (!isSingleEmojiCluster(cps)) {
    return undefined;
  }
  return trimmed;
}

export function isValidProjectEmoji(value: string | undefined | null): boolean {
  if (value === undefined || value === null) return false;
  return extractSingleProjectEmoji(value) !== undefined;
}
