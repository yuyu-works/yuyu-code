import { useLayoutEffect, useMemo } from 'react'
import { useStore } from 'zustand'
import { createStore } from 'zustand/vanilla'
import { foldedHost } from '@shared/remote/hosts'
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
import { isHosted, isWeb, platform as localPlatform } from '@renderer/lib/platform'
import { useAccountStore } from '@renderer/stores/account'
import { hostPlatformById, useHostPlatformsStore } from '@renderer/stores/host-platforms'
import { useHostsStore } from '@renderer/stores/hosts'
import { useInstancesStore } from '@renderer/stores/instances'
import { useWebHostStore } from '@renderer/stores/web-host'
import { createShortcutList, type ShortcutListState, type ShortcutSource } from './shortcut-edits'

export type ScreenShortcuts = Pick<
  ScreenWindowApi['screen'],
  'shortcuts' | 'shortcutAccount' | 'target' | 'onShortcutsChanged'
>
const empty = createStore<ShortcutListState>(() => ({}))

function sourceFor(
  hostId: string | null,
  os: ShortcutOS,
  screen?: ScreenShortcuts,
): ShortcutSource | undefined {
  if (screen)
    return {
      get: () => screen.shortcuts(),
      set: screen.shortcuts,
      subscribe: screen.onShortcutsChanged,
    }
  const api = globalThis.window?.kettu
  if (!api) return
  const patch = (items: RemoteDesktopShortcut[]) => ({
    remoteDesktop: { shortcuts: { [os]: items } },
  })
  const { settings, hosts, remoteDesktop } = api
  if (hostId === null) {
    return {
      get:
        remoteDesktop.getShortcuts ?? (async () => (await settings.get()).remoteDesktop.shortcuts),
      set: async (items) => (await settings.update(patch(items))).remoteDesktop.shortcuts,
      subscribe: (reload) => settings.onChanged(reload),
    }
  }
  const shortcuts = (file: unknown) => (file as HostSettingsPart).remoteDesktop?.shortcuts
  return {
    get: () => hosts.request(hostId, 'settings.get', undefined).then(shortcuts),
    set: (items) =>
      hosts.request(hostId, 'settings.update', { patch: patch(items) }).then(shortcuts),
    subscribe: (reload) =>
      hosts.onSession((id, change) => {
        if (hostId !== id || change.kind !== 'event') return
        const event: { type?: unknown } = change.event
        if (isHostAdminEvent(event) && event.type === 'settings.changed') reload()
      }),
  }
}

export function useShortcutSettings(
  open: boolean,
  hostId: string | null,
  platform: Platform | undefined,
  screen: ScreenShortcuts | undefined,
  editing: boolean,
  viewer: string | null | undefined,
) {
  const web = hostId === null && isWeb
  const primary = useWebHostStore((s) => (web ? s.host : null))
  const computer = web ? primary?.id : hostId
  const known = useHostPlatformsStore((s) => hostPlatformById(s, hostId))
  const target = platform ?? known ?? (hostId === null && !web ? localPlatform : undefined)
  const os = target && shortcutOS(target)
  const sites = useInstancesStore((s) => (TEAM_INSTANCES ? s.snapshot : undefined))
  const direct = isWeb && !isHosted
  const owner = useAccountStore((s) =>
    screen ? null : shortcutAccountId(direct ? SIGNED_OUT : s.status, sites),
  )
  const current = useAccountStore((s) =>
    s.status?.state === 'signed-in' ? s.status.account.id : null,
  )
  const foreign = useHostsStore((s) => {
    if (screen || direct) return false
    const host = primary ?? s.status?.hosts?.find((h) => h.id === hostId)
    return !!host && foldedHost(host, current)
  })
  const link = useHostsStore((s) => {
    if (screen || (!web && !hostId)) return null
    const host = primary ?? s.status?.hosts?.find((h) => h.id === hostId && !h.removed)
    if (host?.connection.state !== 'online') return
    const paired = 'addedAt' in host ? host.addedAt : null
    return JSON.stringify([host.id, host.platform, host.lastOnlineAt, paired])
  })
  const list = useMemo(() => {
    if (!os || !viewer || computer === undefined || link === undefined) return
    const key = (id?: string | null) =>
      id === undefined ? undefined : 'rd.shortcuts.' + JSON.stringify([id, computer, os])
    const scope = screen
      ? async () => {
          const [id, bound] = await Promise.all([screen.shortcutAccount(), screen.target()])
          return {
            key: bound && bound.hostId === hostId && bound.platform === target ? key(id) : '',
            readOnly: bound?.shortcutsReadOnly,
          }
        }
      : key(owner)
    const source = sourceFor(hostId, os, screen)
    return source && createShortcutList(os, source, scope)
  }, [os, viewer, computer, screen, owner, hostId, target, link])
  const state = useStore(list?.store ?? empty)
  useLayoutEffect(() => (open ? list?.watch() : undefined), [open, list, editing])
  return {
    os,
    link,
    ...state,
    editable: !foreign && !state.readOnly,
    update: list?.update ?? (() => {}),
    reload: list?.reload,
    clearValidation: list?.clearValidation,
  }
}
