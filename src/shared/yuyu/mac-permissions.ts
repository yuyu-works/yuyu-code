// What macOS calls the two permissions computer use and Remote Desktop need, in System Settings ›
// Privacy & Security. The one to control the computer was Accessibility up to macOS 26, has another
// name in 27 and a third from 27.3, where an item called Accessibility is only for assistive apps.
// The names of 27.3 are from https://support.apple.com/148830.

/** Each name by itself, from the oldest system to the newest. */
export const MAC_CONTROL_NAMES = {
  en: ['Accessibility', 'Device Control and Data Access', 'System & App Protection Override'],
  zh: ['辅助功能', '设备控制和数据访问', '系统与 App 保护覆盖'],
} as const

const language = (locale: string): 'en' | 'zh' => (locale.startsWith('zh') ? 'zh' : 'en')

function parse(version: string | undefined): { major: number; minor: number } | null {
  const match = /^(\d+)(?:\.(\d+))?/.exec(version ?? '')
  return match ? { major: Number(match[1]), minor: Number(match[2] ?? 0) } : null
}

/** The permission to control the computer: its name in macOS `version`, or every name without one. */
export function macControlPermission(locale: string, version?: string): string {
  const [first, second, third] = MAC_CONTROL_NAMES[language(locale)]
  const system = parse(version)
  if (system) {
    if (system.major < 27) return first
    return system.major === 27 && system.minor < 3 ? second : third
  }
  return language(locale) === 'zh'
    ? `${first}（macOS 27 叫${second}，27.3 起叫${third}）`
    : `${first} (macOS 27: ${second}; 27.3 and later: ${third})`
}

/** The permission to record the screen, which macOS 15 renamed; the newer name without a version. */
export function macScreenPermission(locale: string, version?: string): string {
  const system = parse(version)
  if (system && system.major < 15) {
    return language(locale) === 'zh' ? '屏幕录制' : 'Screen Recording'
  }
  return language(locale) === 'zh' ? '录屏与系统录音' : 'Screen & System Audio Recording'
}

/** `text` with the names in place of `{{macControl}}` and `{{macScreen}}`. */
export function withMacPermissions(text: string, locale: string, version?: string): string {
  return text
    .replaceAll('{{macControl}}', () => macControlPermission(locale, version))
    .replaceAll('{{macScreen}}', () => macScreenPermission(locale, version))
}
