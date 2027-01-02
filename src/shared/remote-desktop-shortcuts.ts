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
  search: { mac: key('Space', 'meta') },
  startMenu: { windows: key('MetaLeft') },
  allWindows: { mac: key('ArrowUp', 'ctrl') },
  taskView: { windows: key('Tab', 'meta') },
  showDesktop: { mac: key('F11'), windows: key('KeyD', 'meta') },
  screenshot: { mac: key('Digit4', 'shift', 'meta'), windows: key('KeyS', 'meta', 'shift') },
  forceQuit: { mac: key('Escape', 'alt', 'meta') },
  taskManager: { windows: key('Escape', 'ctrl', 'shift') },
  lockScreen: { mac: key('KeyQ', 'ctrl', 'meta') },
  selectAll: primary('KeyA'),
  save: primary('KeyS'),
}
const recognized = {
  cut: primary('KeyX'),
  redo: { mac: key('KeyZ', 'shift', 'meta'), windows: key('KeyY', 'ctrl') },
  closeWindow: { mac: key('KeyW', 'meta'), windows: key('F4', 'alt') },
  quitApp: { mac: key('KeyQ', 'meta') },
  newTab: primary('KeyT'),
  reopenTab: { mac: key('KeyT', 'shift', 'meta'), windows: key('KeyT', 'ctrl', 'shift') },
  newWindow: primary('KeyN'),
  find: primary('KeyF'),
  reload: { mac: key('KeyR', 'meta'), windows: key('F5') },
  minimize: { mac: key('KeyM', 'meta') },
  hide: { mac: key('KeyH', 'meta') },
  explorer: { windows: key('KeyE', 'meta') },
  run: { windows: key('KeyR', 'meta') },
  clipboardHistory: { windows: key('KeyV', 'meta') },
  inputSource: { mac: key('Space', 'ctrl'), windows: key('Space', 'meta') },
  captureScreen: { mac: key('Digit3', 'shift', 'meta') },
  screenshotTools: { mac: key('Digit5', 'shift', 'meta') },
}

export type ShortcutPreset = keyof typeof presets
type KnownShortcut = ShortcutPreset | keyof typeof recognized
const combinations: Record<KnownShortcut, Partial<Record<ShortcutOS, ShortcutKey>>> = {
  ...presets,
  ...recognized,
}
export function shortcutPresets(os: ShortcutOS) {
  return (Object.keys(presets) as ShortcutPreset[]).filter((id) => combinations[id][os])
}
function sameKeys(a: ShortcutKey, b: ShortcutKey) {
  return (
    a.code === b.code &&
    a.modifiers.length === b.modifiers.length &&
    a.modifiers.every((m) => b.modifiers.includes(m))
  )
}
export function recognizedShortcut(key: ShortcutKey, os: ShortcutOS) {
  return (Object.keys(combinations) as KnownShortcut[]).find((id) => {
    const value = combinations[id][os]
    return value && sameKeys(value, key)
  })
}
export type CustomShortcut = {
  id: string
  name?: string
  key: ShortcutKey
  hand?: true
  off?: never
}
export type RemoteDesktopShortcut =
  { id: ShortcutPreset; name?: never; key?: never; hand?: true; off?: true } | CustomShortcut
export type RemoteDesktopShortcuts = Partial<Record<ShortcutOS, RemoteDesktopShortcut[]>>
export const MAX_SHORTCUTS = 50
export const MAX_SHORTCUT_NAME = 24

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
  Escape: { mac: 'Esc', windows: 'Esc' },
  Enter: { mac: '↩', windows: 'Enter' },
  Backspace: { mac: '⌫', windows: 'Backspace' },
  Delete: { mac: '⌦', windows: 'Del' },
}

/** Non-modifier keys that complete a chord on keydown. */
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

export function isShortcutKey(value: unknown, os: ShortcutOS): value is ShortcutKey {
  if (!record(value) || !Array.isArray(value.modifiers)) return false
  const { code, modifiers: held } = value
  if (code === 'MetaLeft') return os === 'windows' && held.length === 0
  return (
    isShortcutCode(code) &&
    held.length <= 4 &&
    new Set(held).size === held.length &&
    held.every((m) => typeof m === 'string' && Object.hasOwn(modifiers, m))
  )
}

function readItem(raw: unknown, os: ShortcutOS): RemoteDesktopShortcut | null {
  if (!record(raw) || typeof raw.id !== 'string') return null
  const { id, key, name } = raw
  const hand = raw.hand === true
  if (Object.hasOwn(presets, id)) {
    const preset = id as ShortcutPreset
    if (!combinations[preset][os] || name !== undefined || key !== undefined) return null
    if (raw.off === true) return { id: preset, off: true }
    return hand ? { id: preset, hand } : null
  }
  if (!/^u-[a-z0-9]{8}$/.test(id) || !isShortcutKey(key, os)) return null
  if (name !== undefined && (typeof name !== 'string' || /\p{Cc}/u.test(name))) return null
  const label = name?.trim()
  if (label && (label.length > MAX_SHORTCUT_NAME * 2 || [...label].length > MAX_SHORTCUT_NAME))
    return null
  return {
    id,
    ...(hand ? { hand: true as const } : {}),
    ...(label ? { name: label } : {}),
    key: { code: key.code, modifiers: [...key.modifiers] },
  }
}

export function readRemoteDesktopShortcuts(raw: unknown): RemoteDesktopShortcuts {
  const clean: RemoteDesktopShortcuts = {}
  if (!record(raw)) return clean
  for (const os of ['mac', 'windows'] as const) {
    const list = raw[os]
    if (!Array.isArray(list)) continue
    const items: RemoteDesktopShortcut[] = []
    let custom = 0
    for (const candidate of list) {
      const item = readItem(candidate, os)
      if (!item || items.some((other) => other.id === item.id)) continue
      if (item.key && ++custom > MAX_SHORTCUTS) continue
      items.push(item)
    }
    clean[os] = items
  }
  return clean
}

export function shortcutsFor(
  settings: RemoteDesktopShortcuts | undefined,
  os: ShortcutOS,
): RemoteDesktopShortcut[] {
  return settings?.[os] ?? []
}

export function shortcutKey(item: RemoteDesktopShortcut, os: ShortcutOS): ShortcutKey {
  return item.key ?? combinations[item.id][os]!
}

export function shortcutGroups(items: RemoteDesktopShortcut[], os: ShortcutOS) {
  const hand = items.filter((row) => row.hand).slice(0, MAX_SHORTCUTS)
  const others: RemoteDesktopShortcut[] = items.filter((row) => row.key && !row.hand)
  for (const id of shortcutPresets(os)) {
    if (!items.some((row) => row.id === id)) others.push({ id })
  }
  return { hand, others: others.slice(0, MAX_SHORTCUTS - hand.length) }
}
const keyboardOnly = new Set<ShortcutPreset>(['copy', 'paste', 'undo', 'selectAll', 'save'])
export function desktopMenuShortcuts(items: RemoteDesktopShortcut[], os: ShortcutOS) {
  const { hand, others } = shortcutGroups(items, os)
  return [
    ...hand,
    ...others.filter((item) => !item.key && !keyboardOnly.has(item.id)),
    ...others.filter((item) => item.key),
  ]
}

export type ShortcutEdit =
  | { kind: 'pin' | 'unpin' | 'delete'; id: string }
  | { kind: 'move'; id: string; target: string; after: boolean }
  | { kind: 'add'; item: CustomShortcut; nameChanged: boolean }
  | { kind: 'edit'; id: string; item: CustomShortcut; nameChanged?: boolean }
type EditResult = { items: RemoteDesktopShortcut[] } | { error: 'full' | 'duplicate' | 'invalid' }

// Re-resolve IDs against the last read. A stale dialog must not bring a deleted row back.
export function applyShortcutEdit(
  base: RemoteDesktopShortcut[],
  os: ShortcutOS,
  edit: ShortcutEdit,
): EditResult {
  const { hand, others } = shortcutGroups(base, os)
  const rows = [...hand, ...others]
  const items = base.slice()
  const remove = (id: string) => {
    const index = items.findIndex((row) => row.id === id)
    if (index >= 0) items.splice(index, 1)
  }
  const replace = (id: string, row: RemoteDesktopShortcut) => {
    const index = items.findIndex((item) => item.id === id)
    if (index < 0) items.push(row)
    else items[index] = row
  }
  if (edit.kind === 'add' || edit.kind === 'edit') {
    const item = readItem(edit.item, os)
    if (!item?.key) return { error: 'invalid' }
    const match = rows.find((row) => sameKeys(shortcutKey(row, os), item.key))
    if (edit.kind === 'add') {
      if (match && (match.key || edit.nameChanged || match.hand || !item.hand))
        return { error: 'duplicate' }
      if (rows.length >= MAX_SHORTCUTS) return { error: 'full' }
      const preset = shortcutPresets(os).find((id) => sameKeys(shortcutKey({ id }, os), item.key))
      if (preset && !edit.nameChanged) {
        remove(preset)
        if (item.hand) items.push({ id: preset, hand: true })
        return { items }
      }
      if (items.some((row) => row.id === item.id)) return { error: 'invalid' }
      items.push(item)
    } else {
      const old = rows.find((row) => row.id === edit.id)
      if (!old) return { error: 'invalid' }
      if (!old.key && edit.nameChanged === false && sameKeys(shortcutKey(old, os), item.key))
        return { items: base }
      if (match && match.id !== edit.id) return { error: 'duplicate' }
      const updated: CustomShortcut = { ...item }
      if (old.hand) updated.hand = true
      else delete updated.hand
      if (old.key) updated.id = old.id
      else if (items.some((row) => row.id === updated.id)) return { error: 'invalid' }
      replace(old.id, updated)
      if (!old.key) items.push({ id: old.id, off: true })
    }
    return { items }
  }
  const old = rows.find((row) => row.id === edit.id)
  if (!old) return { error: 'invalid' }
  if (edit.kind === 'pin') {
    if (!old.hand) {
      remove(old.id)
      items.push({ ...old, hand: true })
    }
  } else if (edit.kind === 'unpin') {
    if (old.key) {
      const item = { ...old }
      delete item.hand
      replace(old.id, item)
    } else remove(old.id)
  } else if (edit.kind === 'delete') {
    if (old.key) remove(old.id)
    else replace(old.id, { id: old.id, off: true })
  } else if (edit.kind === 'move') {
    if (!old.hand || old.id === edit.target || !hand.some((row) => row.id === edit.target))
      return { error: 'invalid' }
    remove(old.id)
    const index = items.findIndex((row) => row.id === edit.target)
    items.splice(index + Number(edit.after), 0, old)
  }
  return { items }
}

export function shortcutSymbol(
  { code, modifiers: held }: ShortcutKey,
  os: ShortcutOS,
  space: string,
): string {
  if (code === 'MetaLeft') return modifiers.meta[os]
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
  if (key.code === 'MetaLeft') held.push('meta')
  emit(key.code, 'down')
  if (key.code === 'MetaLeft') held.pop()
  emit(key.code, 'up')
  while (held.length) emit(modifiers[held.pop()!].code, 'up')
  return events
}
