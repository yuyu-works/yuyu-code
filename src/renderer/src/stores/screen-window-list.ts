// The windows that each show one computer's screen, as the parts that only read them see them.

import { create } from 'zustand'
import type { ScreenWindowState } from '@shared/screen-window'
import type { RemoteDesktopAttachOptions } from './remote-desktop-sessions'
import {
  remoteDesktopSessionKey,
  type RemoteDesktopCanvasSink,
} from './remote-desktop-session-model'

interface SmallScreen {
  restore(): void
  focus(): void
  mirror?: RemoteDesktopCanvasSink['drawFrame']
}

export const smallScreens = create<Record<string, SmallScreen>>(() => ({}))

export function useSmallScreen(hostId: string | null) {
  return smallScreens((s) => s[remoteDesktopSessionKey(hostId)])
}

export interface ScreenReturn extends RemoteDesktopAttachOptions {
  stop(): void
  choose(choice: ScreenWindowState): void
}

interface ScreenWindowsStore {
  pruneWindows?: (kept: ReadonlySet<string>) => void
  cancelMove?: (hostId: string) => void
  windows: readonly ScreenWindowState[]
  /** The screens coming back to the main window, by computer, and how it connects to them. */
  returning: Readonly<Record<string, ScreenReturn>>
  /** Computers currently opening into a window of their own from the hub card. */
  opening: Readonly<Record<string, boolean>>
}

export const useScreenWindowsStore = create<ScreenWindowsStore>()(() => ({
  windows: [],
  returning: {},
  opening: {},
}))

/** The window that shows the computer's screen, or null. */
export function useScreenWindow(hostId: string | null): ScreenWindowState | null {
  return useScreenWindowsStore((s) => s.windows.find((w) => w.hostId === hostId) ?? null)
}

/** Whether a computer is currently being connected and handed over into its own window. */
export function useScreenWindowOpening(hostId: string | null): boolean {
  return useScreenWindowsStore((s) => (hostId === null ? false : s.opening[hostId] === true))
}

/** How many windows of their own are connected to a computer. */
export function useScreenWindowCount(): number {
  return useScreenWindowsStore((s) => s.windows.filter((w) => w.taken).length)
}

/** How the main window connects to a screen that comes back to it, or null. */
export function useScreenReturn(hostId: string | null): RemoteDesktopAttachOptions | null {
  return useScreenWindowsStore((s) => (hostId === null ? null : (s.returning[hostId] ?? null)))
}
