import { detectComputerHostOS, REMOTE_DESKTOP_MAX_TEXT_BYTES } from '../../../../../yuyu_kit/src/main/ets/index';
import type {
  RemoteDesktopInputEvent, RemoteDesktopModifier, RemoteDesktopStickyModifiers,
} from '../../../../../yuyu_kit/src/main/ets/index';

const SYMBOLS = '`-=[]\\;\',./';
const SYMBOL_KEYS = [
  'Backquote', 'Minus', 'Equal', 'BracketLeft', 'BracketRight', 'Backslash', 'Semicolon', 'Quote', 'Comma', 'Period',
  'Slash',
];

export type ToolbarMacro = 'KeyC' | 'KeyV' | 'KeyZ' | 'Tab';
export type ToolbarView = 'windows' | 'desktop';

export function toolbarIsMac(platform: string): boolean {
  return detectComputerHostOS(platform) === 'macOS';
}

// The names on the computer's own keys.
export function toolbarModifier(platform: string, modifier: RemoteDesktopModifier): string {
  const os = detectComputerHostOS(platform);
  switch (modifier) {
    case 'meta': return os === 'macOS' ? '⌘' : os === 'windows' ? 'Win' : 'Super';
    case 'alt': return os === 'macOS' ? '⌥' : 'Alt';
    case 'ctrl': return os === 'macOS' ? '⌃' : 'Ctrl';
    default: return os === 'macOS' ? '⇧' : 'Shift';
  }
}

// Macros have their own modifiers. A pending shortcut on the canvas stays armed.
export function toolbarMacro(platform: string, code: ToolbarMacro): RemoteDesktopInputEvent {
  const modifier: RemoteDesktopModifier = toolbarIsMac(platform) ? 'meta' : code === 'Tab' ? 'alt' : 'ctrl';
  return { kind: 'key', code, action: 'press', modifiers: [modifier] };
}

// Mission Control and Show Desktop on a Mac, Task View and Show Desktop on Windows.
export function toolbarView(platform: string, view: ToolbarView): RemoteDesktopInputEvent {
  const mac = toolbarIsMac(platform);
  if (view === 'desktop') {
    return { kind: 'key', code: mac ? 'F11' : 'KeyD', action: 'press', modifiers: mac ? [] : ['meta'] };
  }
  return { kind: 'key', code: mac ? 'ArrowUp' : 'Tab', action: 'press', modifiers: [mac ? 'ctrl' : 'meta'] };
}

export function toolbarKey(code: string, sticky: RemoteDesktopStickyModifiers): RemoteDesktopInputEvent {
  const modifiers = sticky.activeModifiers();
  sticky.consumeOneShot();
  return { kind: 'key', code, action: 'press', modifiers };
}

// The protocol bounds encoded bytes. Count complete Unicode scalars before slicing UTF-16.
export function toolbarText(text: string): RemoteDesktopInputEvent[] {
  const events: RemoteDesktopInputEvent[] = [];
  let start = 0;
  let bytes = 0;
  for (let i = 0; i < text.length;) {
    const point = text.codePointAt(i);
    if (point === undefined || (point >= 0xd800 && point <= 0xdfff)) return [];
    const length = point <= 0x7f ? 1 : point <= 0x7ff ? 2 : point <= 0xffff ? 3 : 4;
    if (bytes + length > REMOTE_DESKTOP_MAX_TEXT_BYTES) {
      events.push({ kind: 'text', text: text.slice(start, i) });
      start = i;
      bytes = 0;
    }
    bytes += length;
    i += length === 4 ? 2 : 1;
  }
  if (bytes > 0) events.push({ kind: 'text', text: text.slice(start) });
  return events;
}

export function toolbarCommit(
  text: string, composing: boolean, sticky: RemoteDesktopStickyModifiers,
): RemoteDesktopInputEvent[] {
  if (composing) return [];
  if (text.length === 0) return [toolbarKey('Enter', sticky)];
  if (text.length === 1 && sticky.activeModifiers().length > 0) {
    if (/^[A-Za-z]$/.test(text)) return [toolbarKey('Key' + text.toUpperCase(), sticky)];
    if (/^[0-9]$/.test(text)) return [toolbarKey('Digit' + text, sticky)];
    if (text === ' ') return [toolbarKey('Space', sticky)];
    if (text === '\t') return [toolbarKey('Tab', sticky)];
    if (text === '\n' || text === '\r') return [toolbarKey('Enter', sticky)];
    const symbol = SYMBOLS.indexOf(text);
    if (symbol >= 0) return [toolbarKey(SYMBOL_KEYS[symbol], sticky)];
  }
  return toolbarText(text);
}
