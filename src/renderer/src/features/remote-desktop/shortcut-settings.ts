import { useEffect, useMemo, useState } from 'react'
import { useStore } from 'zustand'
import { createStore } from 'zustand/vanilla'
import type { Platform } from '@shared/platform'
import { isHostAdminEvent, type HostSettingsPart } from '@shared/remote/host-admin'
import {
  shortcutOS,
  type RemoteDesktopShortcut,
  type ShortcutOS,
} from '@shared/remote-desktop-shortcuts'
import { shortcutAccountId, type ScreenWindowApi } from '@shared/screen-window'
import { useAccountStore } from '@renderer/stores/account'
import { hostPlatformById, useHostPlatformsStore } from '@renderer/stores/host-platforms'
import { useWebHostStore } from '@renderer/stores/web-host'
import { createShortcutList, type ShortcutListState, type ShortcutSource } from './shortcut-edits'

type List = RemoteDesktopShortcut[]
type ScreenShortcuts = Pick<ScreenWindowApi['screen'], 'shortcuts' | 'shortcutAccount'>
const empty = createStore<ShortcutListState>(() => ({}))

function sourceFor(
  hostId: string | null,
  os: ShortcutOS,
  screen?: ScreenShortcuts,
): ShortcutSource {
  if (screen) return { get: () => screen.shortcuts(), set: screen.shortcuts }
  const patch = (items: List) => ({ remoteDesktop: { shortcuts: { [os]: items } } })
  const { settings, hosts } = window.kettu
  if (hostId === null) {
    return {
      get:
        window.kettu.remoteDesktop.getShortcuts ??
        (async () => (await settings.get()).remoteDesktop.shortcuts),
      set: (items) => settings.update(patch(items)),
      subscribe: (receive) => settings.onChanged((file) => receive(file.remoteDesktop.shortcuts)),
    }
  }
  return {
    get: async () => {
      const file = (await hosts.request(hostId, 'settings.get', undefined)) as HostSettingsPart
      return file.remoteDesktop?.shortcuts
    },
    set: (items) => hosts.request(hostId, 'settings.update', { patch: patch(items) }),
    subscribe: (receive) =>
      hosts.onSession((id, change) => {
        if (hostId !== id || change.kind !== 'event') return
        const event: { type?: unknown } = change.event
        if (isHostAdminEvent(event) && event.type === 'settings.changed')
          receive(event.settings.remoteDesktop?.shortcuts)
      }),
  }
}

export function useShortcutSettings(
  open: boolean,
  hostId: string | null,
  platform: Platform | undefined,
  screen: ScreenShortcuts | undefined,
  editing: boolean,
) {
  const webId = useWebHostStore((s) => (hostId === null ? s.host?.id : undefined))
  const known = useHostPlatformsStore((s) => hostPlatformById(s, hostId))
  const target =
    platform ??
    known ??
    (hostId === null && window.kettu.client === 'desktop' ? window.kettu.platform : undefined)
  const os = target && shortcutOS(target)
  const account = useAccountStore((s) => shortcutAccountId(s.status))
  const direct = window.kettu.client === 'web' && !window.kettu.hosted
  const view = editing ? 'editor' : open ? 'menu' : 'closed'
  const [identity, setIdentity] = useState<{
    id: string | null | undefined
    view: string
    focused: boolean
  }>()
  useEffect(() => {
    if (!screen) return
    let revision = 0
    const read = async (focused = false) => {
      const request = ++revision
      const id = await screen.shortcutAccount().catch(() => undefined)
      if (request === revision) setIdentity({ id, view, focused })
    }
    void read()
    const focus = () => void read(true)
    window.addEventListener('focus', focus)
    return () => {
      revision++
      window.removeEventListener('focus', focus)
    }
  }, [screen, view])

  const owner = screen ? identity?.id : direct ? null : account
  const computer = hostId ?? (window.kettu.client === 'web' ? webId : null)
  const scope =
    owner !== undefined && computer !== undefined && os
      ? JSON.stringify([owner, computer, os])
      : undefined
  const list = useMemo(
    () => (scope && os ? createShortcutList(scope, os, sourceFor(hostId, os, screen)) : undefined),
    [scope, hostId, os, screen],
  )
  const state = useStore(list?.store ?? empty)
  const ready = !screen || identity?.view === view
  useEffect(() => {
    if (ready && (open || identity?.focused)) return list?.watch()
  }, [open, ready, list, identity])
  useEffect(() => list?.watchPending(), [list])
  return {
    os,
    scope,
    ...state,
    items: ready || editing ? state.items : undefined,
    update: list?.update ?? (() => {}),
    retry: list?.retry ?? (() => {}),
  }
}
