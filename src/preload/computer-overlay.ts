// The preload of computer use's overlay pages, the light around the real window and the label at
// the top of the screen: the settings and themes they read, the state main sends, and the label's
// buttons and size. Nothing else.

import { contextBridge, ipcRenderer } from 'electron'
import {
  COMPUTER_OVERLAY_CHANNELS as CHANNELS,
  type ComputerOverlayApi,
  type ComputerOverlayPart,
  type ComputerOverlayState,
  PERMISSION_CHANNELS,
  type PermissionPanelApi,
  type PermissionPanelState,
} from '@shared/computer-overlay'
import { isLocale, type Locale } from '@shared/locale'
import type { SettingsFile } from '@shared/settings'
import type { ThemesState } from '@shared/themes'

function argument(name: string): string | undefined {
  const prefix = `--${name}=`
  return process.argv.find((arg) => arg.startsWith(prefix))?.slice(prefix.length)
}

function systemLocale(): Locale {
  const value = argument('kettu-system-locale')
  return isLocale(value) ? value : 'en'
}

function listen<T>(channel: string): (listener: (payload: T) => void) => () => void {
  const listeners = new Set<(payload: T) => void>()
  ipcRenderer.on(channel, (_, payload: T) => {
    for (const listener of listeners) listener(payload)
  })
  return (listener) => {
    listeners.add(listener)
    return () => {
      listeners.delete(listener)
    }
  }
}

// Main may send before the page listens, so the latest state waits for its first listener.
function stateListener<T>(channel: string) {
  let latest: T | null = null
  const listeners = new Set<(state: T) => void>()
  ipcRenderer.on(channel, (_event, state: T) => {
    latest = state
    for (const listener of listeners) listener(state)
  })
  return (listener: (state: T) => void) => {
    listeners.add(listener)
    if (latest !== null) listener(latest)
    return () => {
      listeners.delete(listener)
    }
  }
}

function permissionApi(): PermissionPanelApi {
  return {
    part: 'permission',
    onState: stateListener<PermissionPanelState>(PERMISSION_CHANNELS.state),
    drag: () => ipcRenderer.invoke(PERMISSION_CHANNELS.drag) as Promise<boolean>,
    close: () => ipcRenderer.send(PERMISSION_CHANNELS.close),
    height: (value) => ipcRenderer.send(PERMISSION_CHANNELS.height, value),
  }
}

function overlayApi(): ComputerOverlayApi {
  const part: ComputerOverlayPart = argument('kettu-overlay-part') === 'light' ? 'light' : 'label'

  return {
    platform: process.platform as ComputerOverlayApi['platform'],
    client: 'desktop',
    systemLocale: systemLocale(),
    part,
    settings: {
      get: () => ipcRenderer.invoke(CHANNELS.settings) as Promise<SettingsFile>,
      onChanged: listen<SettingsFile>(CHANNELS.settingsChanged),
    },
    themes: {
      get: () => ipcRenderer.invoke(CHANNELS.themes) as Promise<ThemesState>,
      onChanged: listen<ThemesState>(CHANNELS.themesChanged),
    },
    onState: stateListener<ComputerOverlayState>(CHANNELS.state),
    act: (action) => ipcRenderer.send(CHANNELS.action, action),
    resize: (width, height, tucked) => ipcRenderer.send(CHANNELS.resize, width, height, tucked),
    dragX: (deltaX) => ipcRenderer.send(CHANNELS.dragX, deltaX),
    resetPosition: () => ipcRenderer.send(CHANNELS.resetPosition),
  }
}
contextBridge.exposeInMainWorld(
  'kettu',
  argument('kettu-overlay-part') === 'permission' ? permissionApi() : overlayApi(),
)
