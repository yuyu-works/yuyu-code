import { useLayoutEffect, useMemo } from 'react'
import { useStore } from 'zustand'
import { createStore } from 'zustand/vanilla'
import { SIGNED_OUT } from '@shared/account'
import { TEAM_INSTANCES } from '@shared/yuyu/features'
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
import { useHostsStore } from '@renderer/stores/hosts'
import { useInstancesStore } from '@renderer/stores/instances'
import {
  remoteDesktopSessionKey,
  useRemoteDesktopSessionsStore,
} from '@renderer/stores/remote-desktop-sessions'
import { useViewStore } from '@renderer/stores/view'
import { useWebHostStore } from '@renderer/stores/web-host'
import { createShortcutList, type ShortcutListState, type ShortcutSource } from './shortcut-edits'

type List = RemoteDesktopShortcut[]
export type ScreenShortcuts = Pick<
  ScreenWindowApi['screen'],
  'shortcuts' | 'shortcutAccount' | 'target'
>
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

function ownerOf(
  status = useAccountStore.getState().status,
  sites = useInstancesStore.getState().snapshot,
) {
  const direct = window.kettu.client === 'web' && !window.kettu.hosted
  return shortcutAccountId(direct ? SIGNED_OUT : status, TEAM_INSTANCES ? sites : undefined)
}

function connection(
  hostId: string | null,
  hosts = useHostsStore.getState().status?.hosts,
  primary = useWebHostStore.getState().host,
) {
  const host = hostId ? hosts?.find((h) => h.id === hostId && !h.removed) : primary
  if (host?.connection.state === 'online')
    return [host.id, host.platform, host.lastOnlineAt, 'addedAt' in host && host.addedAt].join('/')
}

export function useShortcutSettings(
  open: boolean,
  hostId: string | null,
  platform: Platform | undefined,
  screen: ScreenShortcuts | undefined,
  editing: boolean,
) {
  const web = hostId === null && window.kettu.client === 'web'
  const primary = useWebHostStore((s) => (web ? s.host : null))
  const computer = web ? primary?.id : hostId
  const known = useHostPlatformsStore((s) => hostPlatformById(s, hostId))
  const target = platform ?? known ?? (hostId === null && !web ? window.kettu.platform : undefined)
  const os = target && shortcutOS(target)
  const sites = useInstancesStore((s) => (TEAM_INSTANCES ? s.snapshot : null))
  const owner = useAccountStore((s) => (screen ? null : ownerOf(s.status, sites)))
  const sessionKey = remoteDesktopSessionKey(hostId)
  const viewer = useRemoteDesktopSessionsStore((s) => s.byKey[sessionKey]?.viewerId)
  const link = useHostsStore((s) =>
    !screen && (web || hostId) ? connection(hostId, s.status?.hosts, primary) : null,
  )
  const list = useMemo(() => {
    if (!os || !viewer || computer === undefined || owner === undefined || link === undefined)
      return
    const key = (id: string | null) => 'rd.shortcuts.' + JSON.stringify([id, computer, os])
    const scope = screen
      ? async () => {
          const [id, bound] = await Promise.all([screen.shortcutAccount(), screen.target()]).catch(
            () => [] as const,
          )
          if (id !== undefined && bound && bound.hostId === hostId && bound.platform === target)
            return key(id)
        }
      : key(owner)
    // A paused viewer can still finish saving after navigation.
    function current() {
      const session = useRemoteDesktopSessionsStore.getState().byKey[sessionKey]
      if (!session || session.viewerId !== viewer || !['live', 'paused'].includes(session.phase))
        return false
      if (screen) return true
      const { main } = useViewStore.getState()
      if (main.kind === 'remote-desktop' && main.hostId !== hostId) return false
      return ownerOf() === owner && (link === null || connection(hostId) === link)
    }
    return createShortcutList(os, sourceFor(hostId, os, screen), scope, current)
  }, [os, viewer, computer, screen, owner, sessionKey, hostId, target, link])
  const state = useStore(list?.store ?? empty)
  const editor = !!screen && editing
  useLayoutEffect(() => list?.watch(open), [open, list, editor])
  return { os, ...state, update: list?.update ?? (() => {}), reload: list?.reload }
}
