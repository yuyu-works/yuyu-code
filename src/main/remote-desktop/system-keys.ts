import { spawn } from 'node:child_process'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import type { Readable, Writable } from 'node:stream'
import type { App, BrowserWindow } from 'electron'
import type { SystemKeyEvent } from '@shared/remote-desktop'
import { liveContents } from '../live-contents'

// Physical Carbon key codes, independent of the user's layout. Keep the supported
// ranges in SystemShortcuts.swift in sync so an unmapped key stays local.
const codes: Partial<Record<number, string>> = {
  0: 'KeyA',
  1: 'KeyS',
  2: 'KeyD',
  3: 'KeyF',
  4: 'KeyH',
  5: 'KeyG',
  6: 'KeyZ',
  7: 'KeyX',
  8: 'KeyC',
  9: 'KeyV',
  10: 'IntlBackslash',
  11: 'KeyB',
  12: 'KeyQ',
  13: 'KeyW',
  14: 'KeyE',
  15: 'KeyR',
  16: 'KeyY',
  17: 'KeyT',
  18: 'Digit1',
  19: 'Digit2',
  20: 'Digit3',
  21: 'Digit4',
  22: 'Digit6',
  23: 'Digit5',
  24: 'Equal',
  25: 'Digit9',
  26: 'Digit7',
  27: 'Minus',
  28: 'Digit8',
  29: 'Digit0',
  30: 'BracketRight',
  31: 'KeyO',
  32: 'KeyU',
  33: 'BracketLeft',
  34: 'KeyI',
  35: 'KeyP',
  36: 'Enter',
  37: 'KeyL',
  38: 'KeyJ',
  39: 'Quote',
  40: 'KeyK',
  41: 'Semicolon',
  42: 'Backslash',
  43: 'Comma',
  44: 'Slash',
  45: 'KeyN',
  46: 'KeyM',
  47: 'Period',
  48: 'Tab',
  49: 'Space',
  50: 'Backquote',
  51: 'Backspace',
  53: 'Escape',
  64: 'F17',
  65: 'NumpadDecimal',
  67: 'NumpadMultiply',
  69: 'NumpadAdd',
  71: 'NumLock',
  72: 'AudioVolumeUp',
  73: 'AudioVolumeDown',
  74: 'AudioVolumeMute',
  75: 'NumpadDivide',
  76: 'NumpadEnter',
  78: 'NumpadSubtract',
  79: 'F18',
  80: 'F19',
  81: 'NumpadEqual',
  82: 'Numpad0',
  83: 'Numpad1',
  84: 'Numpad2',
  85: 'Numpad3',
  86: 'Numpad4',
  87: 'Numpad5',
  88: 'Numpad6',
  89: 'Numpad7',
  90: 'F20',
  91: 'Numpad8',
  92: 'Numpad9',
  93: 'IntlYen',
  94: 'IntlRo',
  95: 'NumpadComma',
  96: 'F5',
  97: 'F6',
  98: 'F7',
  99: 'F3',
  100: 'F8',
  101: 'F9',
  102: 'Lang2',
  103: 'F11',
  104: 'Lang1',
  105: 'F13',
  106: 'F16',
  107: 'F14',
  109: 'F10',
  110: 'ContextMenu',
  111: 'F12',
  113: 'F15',
  114: 'Help',
  115: 'Home',
  116: 'PageUp',
  117: 'Delete',
  118: 'F4',
  119: 'End',
  120: 'F2',
  121: 'PageDown',
  122: 'F1',
  123: 'ArrowLeft',
  124: 'ArrowRight',
  125: 'ArrowDown',
  126: 'ArrowUp',
}

function parseRecord(line: string): SystemKeyEvent | null {
  let value: unknown
  try {
    value = JSON.parse(line)
  } catch {
    return null
  }
  if (!value || typeof value !== 'object') return null
  const record = value as Record<string, unknown>
  if (record.ready === true) return { type: 'ready' }
  if (record.reason === 'accessibility') return { type: 'accessibility' }
  const { keyCode, down, repeat, modifiers } = record
  if (
    typeof keyCode !== 'number' ||
    typeof down !== 'boolean' ||
    typeof repeat !== 'boolean' ||
    typeof modifiers !== 'number' ||
    (modifiers & 0x1b00) !== modifiers
  )
    return null
  const code = codes[keyCode]
  if (!code) return null
  return {
    type: 'key',
    code,
    action: down ? 'down' : 'up',
    repeat,
    metaKey: !!(modifiers & 0x100),
    shiftKey: !!(modifiers & 0x200),
    altKey: !!(modifiers & 0x800),
    ctrlKey: !!(modifiers & 0x1000),
  }
}

interface Helper {
  stdout: Readable
  stdin: Writable
  kill(): boolean
  once(event: 'close' | 'error', listener: () => void): void
}

export function launchSystemKeys(app: App): Helper {
  const root = app.isPackaged ? process.resourcesPath : join(app.getAppPath(), 'resources')
  const program = join(root, 'computer-window', 'computer-window')
  return spawn(program, ['keys', String(process.pid)], { stdio: ['pipe', 'pipe', 'ignore'] })
}

interface Owner {
  window: BrowserWindow
  id: number
  detach(): void
}

/** The tap is per application. Only the focused window can own it, including during handover. */
export class SystemKeyCapture {
  private owner: Owner | null = null
  private running: Helper | null = null

  constructor(
    private readonly platform: NodeJS.Platform,
    private readonly launch: () => Helper,
    private readonly notify: (window: BrowserWindow, id: number, event: SystemKeyEvent) => void,
  ) {}

  update(window: BrowserWindow | null, id: unknown, enabled: unknown): void {
    if (
      this.platform !== 'darwin' ||
      !window ||
      typeof id !== 'number' ||
      !Number.isSafeInteger(id) ||
      id <= 0 ||
      typeof enabled !== 'boolean'
    )
      return
    if (this.owner?.window === window && this.owner.id === id) {
      if (!enabled) this.stop()
      return
    }
    const page = liveContents(window)
    if (!enabled || !page || !window.isFocused()) return
    this.stop()
    const stop = () => this.stop()
    const navigate = (event: Electron.Event<Electron.WebContentsDidStartNavigationEventParams>) => {
      if (event.isMainFrame && !event.isSameDocument) stop()
    }
    window.once('blur', stop)
    window.once('closed', stop)
    page.on('did-start-navigation', navigate)
    page.once('render-process-gone', stop)
    page.once('destroyed', stop)
    this.owner = {
      window,
      id,
      detach: () => {
        window.removeListener('blur', stop)
        window.removeListener('closed', stop)
        page.removeListener('did-start-navigation', navigate)
        page.removeListener('render-process-gone', stop)
        page.removeListener('destroyed', stop)
      },
    }
    if (!this.running) this.start(this.owner)
  }

  private stop(): void {
    if (!this.owner) return
    this.owner.detach()
    this.owner = null
    this.running?.stdin.end()
    this.running?.kill()
  }

  private start(owner: Owner): void {
    const { window, id } = owner
    if (window.isDestroyed() || !window.isFocused()) {
      this.stop()
      return
    }
    let child: Helper
    try {
      child = this.launch()
    } catch {
      this.stop()
      this.notify(window, id, { type: 'stopped' })
      return
    }
    this.running = child
    const failed = () => {
      if (this.owner !== owner) return
      this.stop()
      if (!window.isDestroyed()) this.notify(window, id, { type: 'stopped' })
    }
    child.once('error', failed)
    child.stdin.on('error', failed)
    child.stdout.on('error', failed)
    child.once('close', () => {
      this.running = null
      // Only a different, still-focused request may start another process.
      if (this.owner === owner) failed()
      else if (this.owner) this.start(this.owner)
    })

    let ready = false
    const lines = createInterface({ input: child.stdout })
    lines.on('error', failed)
    lines.on('line', (line) => {
      if (this.owner !== owner) return
      if (window.isDestroyed() || !window.isFocused()) {
        this.stop()
        return
      }
      const event = parseRecord(line)
      if (!event || (event.type === 'key' && !ready)) return
      if (event.type === 'ready') ready = true
      if (event.type === 'accessibility') this.stop()
      this.notify(window, id, event)
    })
  }
}
