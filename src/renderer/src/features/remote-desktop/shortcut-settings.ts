import { useEffect, useMemo, useRef, useState } from 'react'
import type { Platform } from '@shared/platform'
import { isHostAdminEvent, type HostSettingsPart } from '@shared/remote/host-admin'
import {
  readRemoteDesktopShortcuts,
  shortcutOS,
  shortcutsFor,
  type RemoteDesktopShortcut,
  type RemoteDesktopShortcuts,
  type ShortcutOS,
} from '@shared/remote-desktop-shortcuts'
import type { ScreenWindowApi } from '@shared/screen-window'
import { hostPlatformById, useHostPlatformsStore } from '@renderer/stores/host-platforms'
import { useWebHostStore } from '@renderer/stores/web-host'

type List = RemoteDesktopShortcut[]
type ScreenShortcuts = ScreenWindowApi['screen']['shortcuts']
type Source = {
  get: () => Promise<RemoteDesktopShortcuts | undefined>
  set: (items: List) => Promise<unknown>
  subscribe?: (receive: (value: RemoteDesktopShortcuts | undefined) => void) => () => void
}

function sourceFor(hostId: string | null, os: ShortcutOS, screen?: ScreenShortcuts): Source {
  if (screen) return { get: () => screen(), set: screen }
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

function localList(key: string, os: ShortcutOS): List {
  try {
    return shortcutsFor(
      readRemoteDesktopShortcuts(JSON.parse(localStorage.getItem(key) ?? '{}')),
      os,
    )
  } catch {
    return shortcutsFor(undefined, os)
  }
}

/** Only a successful settings read without the field identifies an older host. */
export function useShortcutSettings(
  open: boolean,
  hostId: string | null,
  platform: Platform | undefined,
  screen?: ScreenShortcuts,
) {
  const webId = useWebHostStore((s) => (hostId === null ? s.host?.id : undefined))
  const known = useHostPlatformsStore((s) => hostPlatformById(s, hostId))
  const target =
    platform ??
    known ??
    (hostId === null && window.kettu.client === 'desktop' ? window.kettu.platform : undefined)
  const os = target && shortcutOS(target)
  const localKey = 'rd.shortcuts.' + JSON.stringify([hostId ?? webId, os])
  const source = useMemo(() => os && sourceFor(hostId, os, screen), [hostId, os, screen])
  const [list, setList] = useState<{ items: List; local: boolean } | null>(null)
  const [error, setError] = useState(false)
  const [attempt, retry] = useState(0)
  const pending = useRef<Promise<void>>(Promise.resolve())
  const version = useRef(0)
  const writing = useRef(false)

  useEffect(() => {
    setList(null)
    setError(false)
    if (!open || !os || !source) return
    let active = true
    const read = ++version.current
    const receive = (value: RemoteDesktopShortcuts | undefined) => {
      if (!active) return
      version.current++
      setError(false)
      setList(
        value === undefined
          ? { local: true, items: localList(localKey, os) }
          : { local: false, items: shortcutsFor(readRemoteDesktopShortcuts(value), os) },
      )
    }
    const unsubscribe = source.subscribe?.((value) => {
      if (!writing.current) return receive(value)
      // A settings event may echo an earlier edit while the next one is still queued.
      // Once all writes finish, read the winner unless a newer event has already arrived.
      const revision = version.current
      void pending.current.then(async () => {
        if (!active || revision !== version.current) return
        const read = ++version.current
        try {
          const latest = await source.get()
          if (read === version.current) receive(latest)
        } catch {
          // The write already succeeded. The next opening will read the list again.
        }
      })
    })
    void pending.current.then(source.get).then(
      (value) => {
        if (read === version.current) receive(value)
      },
      () => {
        if (active && read === version.current) setError(true)
      },
    )
    return () => {
      active = false
      version.current++
      unsubscribe?.()
    }
  }, [open, os, source, localKey, attempt])

  // Each edit replaces one OS list. Serialize rapid changes so that a slow write cannot win.
  const update = (items: List) => {
    if (!os || !source || !list) return
    const edit = ++version.current
    setList({ ...list, items })
    setError(false)
    writing.current = true
    const write = pending.current
      .then(async () => {
        if (list.local) localStorage.setItem(localKey, JSON.stringify({ [os]: items }))
        else await source.set(items)
      })
      .catch(() => {
        if (edit === version.current) {
          version.current++
          setError(true)
        }
      })
    pending.current = write
    void write.then(() => {
      if (pending.current === write) writing.current = false
    })
  }
  return {
    os,
    items: list?.items,
    local: list?.local,
    update,
    error,
    retry: () => retry((n) => n + 1),
  }
}
