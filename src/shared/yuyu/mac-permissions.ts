// What macOS calls the two permissions computer use and Remote Desktop need, in System Settings ›
// Privacy & Security. The one to control the computer was Accessibility up to macOS 26, has another
// name in 27 and a third from 27.3, where an item called Accessibility is only for assistive apps.
// The 27.3 names match the English and Simplified Chinese System Settings strings.

import type { ComputerPermissionKind } from '../computer-use'
import { macGuide as en } from '../locales/en/mac-permissions.json'
import { macGuide as zh } from '../locales/zh-CN/mac-permissions.json'
import { productName } from './brand'

/** Each name by itself, from the oldest system to the newest. */
export const MAC_CONTROL_NAMES = {
  en: ['Accessibility', 'Device Control and Data Access', 'System & App Protection Override'],
  zh: ['辅助功能', '设备控制和数据访问', '系统与App保护覆盖'],
} as const

const language = (locale: string): 'en' | 'zh' => (locale.startsWith('zh') ? 'zh' : 'en')

function parse(version: string | undefined): { major: number; minor: number } | null {
  const match = /^(\d+)(?:\.(\d+))?/.exec(version ?? '')
  return match ? { major: Number(match[1]), minor: Number(match[2] ?? 0) } : null
}

export function macPermissionFlow(version?: string): 'drag' | 'review' | 'unknown' {
  const system = parse(version)
  if (!system) return 'unknown'
  return system.major < 27 || (system.major === 27 && system.minor < 3) ? 'drag' : 'review'
}

/** The permission to control the computer: its name in macOS `version`, or every name without one. */
export function macControlPermission(locale: string, version?: string): string {
  const [first, second, third] = MAC_CONTROL_NAMES[language(locale)]
  const system = parse(version)
  if (system) {
    if (system.major < 27) return first
    return macPermissionFlow(version) === 'drag' ? second : third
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

// Without the local version, keep the catalog entry used by other hosts and agents.
export function macPermissionItem(
  kind: ComputerPermissionKind,
  locale: string,
  version?: string,
): { name: string; keywords: string } | undefined {
  if (!version) return
  const label = kind === 'accessibility' ? macControlPermission : macScreenPermission
  return {
    name: label(locale, version),
    keywords: [label('en', '14'), label('zh-CN', '14'), label('en', version)].join(' '),
  }
}

/** `text` with the names in place of `{{macControl}}` and `{{macScreen}}`. */
export function withMacPermissions(text: string, locale: string, version?: string): string {
  return text
    .replaceAll('{{macControl}}', () => macControlPermission(locale, version))
    .replaceAll('{{macScreen}}', () => macScreenPermission(locale, version))
}

export type MacPermission = ComputerPermissionKind | 'full-disk-access'

interface MacPermissionGuide {
  kind: 'drag' | 'screen' | 'control' | 'disk' | 'unknown'
  title: string
  steps: string[]
  hint?: string
  /** Inline instructions cannot refer to the position of the panel or its icon. */
  description: string
}

export function macPermissionGuide(
  permission: MacPermission,
  locale: string,
  version?: string,
): MacPermissionGuide {
  const flow = macPermissionFlow(version)
  const chinese = language(locale) === 'zh'
  const words = chinese ? zh : en
  const name = (line: string) => line.replaceAll('{{name}}', productName(locale))
  const control = permission === 'accessibility'
  const join = (lines: string[]) =>
    lines
      .map((line) => (chinese && !/[。？]$/.test(line) ? line + '。' : line))
      .join(chinese ? '' : ' ')
  if (flow === 'unknown') {
    const title = name(control ? words.unknownControl : words.unknown)
    return { kind: 'unknown', title, steps: [], description: title }
  }
  if (flow === 'drag') {
    const steps = [words.confirm, words.listed]
    if (!control) steps.push(words.later)
    return {
      kind: 'drag',
      title: name(words.drag),
      steps,
      description: join([name(words.dragInline), ...steps]),
    }
  }
  if (control) {
    const steps = [name(words.recent), words.override, words.allow]
    return { kind: 'control', title: words.plus, steps, description: join([words.plus, ...steps]) }
  }
  const title = name(words.toggle)
  if (permission === 'screen-recording') {
    const steps = [words.confirm, words.later]
    return {
      kind: 'screen',
      title,
      steps,
      hint: words.file,
      description: join([title, ...steps, words.add]),
    }
  }
  const steps = [words.bypass, words.disk, words.quitLater]
  const hint = join([words.add, words.findDisk])
  return { kind: 'disk', title, steps, hint, description: join([title, ...steps, hint]) }
}
