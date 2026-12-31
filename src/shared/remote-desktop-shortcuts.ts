// Shortcuts belong to the controlled computer. A preset carries no device-specific binding.
import { platformFamily } from './platform'
import type { RemoteDesktopKeyInputEvent, RemoteDesktopModifier } from './remote-desktop'

export type ShortcutOS = 'mac' | 'windows'
export interface ShortcutKey {
  code: string
  modifiers: RemoteDesktopModifier[]
}

const key = (code: string, ...modifiers: RemoteDesktopModifier[]): ShortcutKey => ({
  code,
  modifiers,
})
const primary = (code: string) => ({ mac: key(code, 'meta'), windows: key(code, 'ctrl') })
const presets = {
  copy: primary('KeyC'),
  paste: primary('KeyV'),
  undo: primary('KeyZ'),
  switchApp: { mac: key('Tab', 'meta'), windows: key('Tab', 'alt') },
  screenshot: { mac: key('Digit4', 'shift', 'meta'), windows: key('KeyS', 'meta', 'shift') },
  selectAll: primary('KeyA'),
  save: primary('KeyS'),
  closeWindow: { mac: key('KeyW', 'meta'), windows: key('F4', 'alt') },
  newTab: primary('KeyT'),
  search: { mac: key('Space', 'meta'), windows: key('KeyS', 'meta') },
  inputSource: { mac: key('Space', 'ctrl'), windows: key('Space', 'meta') },
  forceQuit: { mac: key('Escape', 'alt', 'meta'), windows: key('Escape', 'ctrl', 'shift') },
}

export type ShortcutPreset = keyof typeof presets
export type RemoteDesktopShortcut =
  | { id: ShortcutPreset; name?: never; key?: never }
  | { id: string; name?: string; key: ShortcutKey }
export type RemoteDesktopShortcuts = Partial<Record<ShortcutOS, RemoteDesktopShortcut[]>>
export const SHORTCUT_IDS = Object.keys(presets) as ShortcutPreset[]
export const MAX_SHORTCUTS = 24
export const MAX_SHORTCUT_NAME = 16

export function shortcutOS(platform: string): ShortcutOS {
  return platformFamily(platform) === 'apple' ? 'mac' : 'windows'
}

export function newShortcutId(): string {
  return (
    'u-' +
    Array.from(crypto.getRandomValues(new Uint32Array(8)), (part) => (part % 36).toString(36)).join(
      '',
    )
  )
}

const modifiers = {
  ctrl: { code: 'ControlLeft', mac: '⌃', windows: 'Ctrl' },
  alt: { code: 'AltLeft', mac: '⌥', windows: 'Alt' },
  shift: { code: 'ShiftLeft', mac: '⇧', windows: 'Shift' },
  meta: { code: 'MetaLeft', mac: '⌘', windows: 'Win' },
} as const

const common: Record<string, string> = {
  ArrowUp: '↑',
  ArrowDown: '↓',
  ArrowLeft: '←',
  ArrowRight: '→',
  Backquote: '`',
  Minus: '-',
  Equal: '=',
  BracketLeft: '[',
  BracketRight: ']',
  Backslash: '\\',
  Semicolon: ';',
  Quote: "'",
  Comma: ',',
  Period: '.',
  Slash: '/',
  Home: 'Home',
  End: 'End',
  PageUp: 'PageUp',
  PageDown: 'PageDown',
  Insert: 'Insert',
  CapsLock: 'CapsLock',
  PrintScreen: 'PrintScreen',
  ScrollLock: 'ScrollLock',
  Pause: 'Pause',
}
const special: Record<string, Record<ShortcutOS, string>> = {
  Tab: { mac: '⇥', windows: 'Tab' },
  Escape: { mac: '⎋', windows: 'Esc' },
  Enter: { mac: '↩', windows: 'Enter' },
  Backspace: { mac: '⌫', windows: 'Backspace' },
  Delete: { mac: '⌦', windows: 'Del' },
}

/** A modifier may never be a shortcut's main key. */
export function isShortcutCode(code: unknown): code is string {
  return (
    typeof code === 'string' &&
    (code === 'Space' ||
      Object.hasOwn(common, code) ||
      Object.hasOwn(special, code) ||
      /^(?:Key[A-Z]|Digit[0-9]|F(?:[1-9]|1[0-9]|2[0-4])|Numpad(?:[0-9]|Add|Subtract|Multiply|Divide|Decimal|Enter))$/.test(
        code,
      ))
  )
}

function record(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value)
}
function readItem(raw: unknown): RemoteDesktopShortcut | null {
  if (!record(raw) || typeof raw.id !== 'string') return null
  const { id, key, name } = raw
  if (Object.hasOwn(presets, id))
    return name === undefined && key === undefined ? { id: id as ShortcutPreset } : null
  if (!/^u-[a-z0-9]{8}$/.test(id) || !record(key) || !isShortcutCode(key.code)) return null
  const held = key.modifiers
  if (
    !Array.isArray(held) ||
    held.length > 4 ||
    new Set(held).size !== held.length ||
    held.some((m) => typeof m !== 'string' || !Object.hasOwn(modifiers, m))
  )
    return null
  if (name !== undefined && typeof name !== 'string') return null
  const label = name?.trim()
  if (
    label &&
    (label.length > MAX_SHORTCUT_NAME * 2 ||
      [...label].length > MAX_SHORTCUT_NAME ||
      /\p{Cc}/u.test(label))
  )
    return null
  return { id, ...(label ? { name: label } : {}), key: { code: key.code, modifiers: [...held] } }
}

export function readRemoteDesktopShortcuts(raw: unknown): RemoteDesktopShortcuts {
  const clean: RemoteDesktopShortcuts = {}
  if (!record(raw)) return clean
  for (const os of ['mac', 'windows'] as const) {
    const list = raw[os]
    if (!Array.isArray(list)) continue
    const items: RemoteDesktopShortcut[] = []
    for (const candidate of list) {
      const item = readItem(candidate)
      if (!item || items.some((other) => other.id === item.id)) continue
      items.push(item)
      if (items.length === MAX_SHORTCUTS) break
    }
    clean[os] = items
  }
  return clean
}

/** Absence uses the five defaults. An empty array is the owner's explicit choice. */
export function shortcutsFor(
  settings: RemoteDesktopShortcuts | undefined,
  os: ShortcutOS,
): RemoteDesktopShortcut[] {
  return settings?.[os] ?? SHORTCUT_IDS.slice(0, 5).map((id) => ({ id }))
}

export function shortcutLabelKey(
  id: ShortcutPreset,
  os: ShortcutOS,
): ShortcutPreset | 'searchWindows' | 'taskManager' {
  if (os === 'windows' && id === 'search') return 'searchWindows'
  if (os === 'windows' && id === 'forceQuit') return 'taskManager'
  return id
}

export function shortcutKey(item: RemoteDesktopShortcut, os: ShortcutOS): ShortcutKey {
  return item.key ?? presets[item.id as ShortcutPreset][os]
}

export function shortcutSymbol(
  { code, modifiers: held }: ShortcutKey,
  os: ShortcutOS,
  space: string,
): string {
  const face =
    code === 'Space'
      ? space
      : (special[code]?.[os] ?? common[code] ?? code.replace(/^(Key|Digit)/, ''))
  return [...held.map((m) => modifiers[m][os]), face].join(os === 'mac' ? '' : '+')
}

/** Like a physical keyboard, each event reports the modifiers held after the transition. */
export function shortcutEvents(key: ShortcutKey): RemoteDesktopKeyInputEvent[] {
  const events: RemoteDesktopKeyInputEvent[] = []
  const held: RemoteDesktopModifier[] = []
  const emit = (code: string, action: 'down' | 'up') => {
    events.push({ kind: 'key', code, action, modifiers: [...held] })
  }
  for (const mod of key.modifiers) {
    held.push(mod)
    emit(modifiers[mod].code, 'down')
  }
  emit(key.code, 'down')
  emit(key.code, 'up')
  while (held.length) emit(modifiers[held.pop()!].code, 'up')
  return events
}
