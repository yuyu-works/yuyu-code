// The preload of a window that shows another computer's screen: the look, the language, the
// connection to that computer and the window's own calls, exposed as window.kettu so that the code
// it shares with the main window runs unchanged.

import { contextBridge } from 'electron'
import { isLocale, type Locale } from '@shared/locale'
import type { ScreenWindowApi } from '@shared/screen-window'
import { invoke, send, subscribe } from './ipc'
import { openRemoteDesktopBinaryViewer, ownClipboard, systemKeys } from './rd-viewer'

const NO_LANE = {
  code: 'unavailable',
  message: 'This computer can only show its screen in the main window.',
}

function systemLocale(): Locale {
  const prefix = '--kettu-system-locale='
  const value = process.argv.find((arg) => arg.startsWith(prefix))?.slice(prefix.length)
  return isLocale(value) ? value : 'en'
}

const api: ScreenWindowApi = {
  smallScreen: (ratio) => invoke('screen-window:small', ratio),
  displayWindows: {
    select: (id, index) => invoke('screen-window:select', id, index),
    send: (action) => send('screen-window:display', action),
    subscribe: subscribe('screen-window:displays'),
  },
  platform: process.platform,
  client: 'desktop',
  systemLocale: systemLocale(),
  settings: {
    get: () => invoke('settings:get'),
    onChanged: subscribe('settings:changed'),
  },
  themes: {
    get: () => invoke('themes:get'),
    onChanged: subscribe('themes:changed'),
    readCss: (id) => invoke('themes:read-css', id),
    readComponents: (id) => invoke('themes:read-components', id),
  },
  window: { onFullScreen: subscribe('window:fullscreen') },
  remoteDesktop: {
    qualityPreference: (hostId, value) => invoke('screen-window:quality', hostId, value),
    soundPreference: (hostId, value, mute) =>
      invoke('screen-window:sound', hostId, value, mute === true),
    clipboard: ownClipboard,
    systemKeys,
    openBinaryViewer: (hostId, params) => {
      const handle = openRemoteDesktopBinaryViewer(hostId, params)
      return {
        ...handle,
        // An older computer sends its picture among its events, which only the main window gets.
        onMessage: (listener) =>
          handle.onMessage((message) => {
            if (message.type === 'rd-consent') send('screen-window:needs-consent')
            listener(message.type === 'fallback-rpc' ? { type: 'error', error: NO_LANE } : message)
          }),
      }
    },
  },
  screen: {
    target: () => invoke('screen-window:target'),
    shortcutAccount: () => invoke('screen-window:shortcut-account'),
    shortcuts: (items) => invoke('screen-window:shortcuts', items),
    onShortcutsChanged: (listener) =>
      subscribe('screen-window:shortcuts-changed')(() => listener()),
    onHostOnline: subscribe('screen-window:host-online'),
    taken: (watchOnly, choiceAt) => send('screen-window:taken', watchOnly, choiceAt),
    failed: (error) => send('screen-window:failed', error),
    saveLastFrame: (dataUrl) => send('screen-window:last-frame', dataUrl),
    giveBack: (handover) => send('screen-window:give-back', handover),
    onOwner: subscribe('screen-window:owner'),
    onAskedBack: (listener) => subscribe('screen-window:asked-back')(() => listener()),
    onHandBack: (listener) =>
      subscribe('screen-window:mark-hand-back')((intent) => {
        listener(intent)
        if (!intent.cancel) send('screen-window:hand-back-marked', intent.id)
      }),
    close: () => send('screen-window:close-own'),
  },
}

contextBridge.exposeInMainWorld('kettu', api)
