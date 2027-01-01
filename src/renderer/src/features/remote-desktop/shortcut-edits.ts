import { createStore } from 'zustand/vanilla'
import {
  applyShortcutEdit,
  type ShortcutEdit,
  readRemoteDesktopShortcuts,
  shortcutsFor,
  type RemoteDesktopShortcut,
  type RemoteDesktopShortcuts,
  type ShortcutOS,
} from '@shared/remote-desktop-shortcuts'

type List = RemoteDesktopShortcut[]
export type ShortcutListState = {
  items?: List
  local?: boolean
  scope?: string
  saving?: boolean
  error?: 'read' | 'save' | 'duplicate' | 'full'
  readOnly?: boolean
}

export type ShortcutSource = {
  get: () => Promise<RemoteDesktopShortcuts | undefined>
  set: (items: List) => Promise<RemoteDesktopShortcuts | undefined>
  subscribe?: (reload: () => void) => () => void
}

// A new viewer in this window must wait for the previous viewer's one outstanding write.
let writing: Promise<void> | undefined

export function createShortcutList(
  os: ShortcutOS,
  source: ShortcutSource,
  scope: string | undefined | (() => Promise<{ key?: string; readOnly?: boolean }>),
) {
  const store = createStore<ShortcutListState>(() => ({}))
  let revision = 0
  function read(value: RemoteDesktopShortcuts | undefined, key: string) {
    const raw = value ?? JSON.parse(localStorage.getItem(key) ?? '{}')
    return shortcutsFor(readRemoteDesktopShortcuts(raw), os)
  }

  async function load(error?: 'save') {
    const id = ++revision
    store.setState({ error }, true)
    try {
      const { key, readOnly } =
        typeof scope === 'function' ? await scope() : { key: scope, readOnly: false }
      if (id !== revision) return
      if (!key) return store.setState({ scope: key, error: 'read' })
      store.setState({ scope: key, readOnly })
      await writing
      if (id !== revision) return
      const value = await source.get()
      if (id === revision) store.setState({ items: read(value, key), local: value === undefined })
    } catch {
      if (id === revision) store.setState({ error: 'read' })
    }
  }

  async function save(
    edit: ShortcutEdit,
    base: List,
    key: string,
    local: boolean,
    done?: () => void,
  ) {
    const id = ++revision
    store.setState({ saving: true, error: undefined })
    try {
      if (typeof scope === 'function') {
        const value = await source.get()
        const { key: owner, readOnly } = await scope()
        if (id !== revision) return
        if (owner === undefined) throw new Error('Shortcut account unavailable')
        if (readOnly || owner !== key)
          return store.setState({ scope: owner, readOnly, error: 'read' }, true)
        base = read(value, key)
        local = value === undefined
      }
      const result = applyShortcutEdit(base, os, edit)
      if ('error' in result) {
        if (result.error === 'invalid') throw new Error('Shortcut unavailable')
        return store.setState({ items: base, local, saving: false, error: result.error })
      }
      const next = result.items
      let saved: RemoteDesktopShortcuts | undefined
      if (next !== base) {
        if (local) localStorage.setItem(key, JSON.stringify({ [os]: next }))
        else saved = await source.set(next)
      }
      if (id === revision) {
        store.setState({ items: saved ? read(saved, key) : next, local, saving: false })
        done?.()
      }
    } catch {
      if (id === revision) void load('save')
    }
  }

  function update(edit: ShortcutEdit, done?: () => void) {
    const { items, scope: key, local } = store.getState()
    if (key && items && !writing && !store.getState().readOnly)
      writing = save(edit, items, key, !!local, done).finally(() => {
        writing = undefined
      })
  }

  async function reload() {
    const id = revision
    await writing
    if (id === revision) void load(store.getState().error === 'save' ? 'save' : undefined)
  }
  function watch() {
    void load()
    globalThis.window?.addEventListener('focus', reload)
    const stop = source.subscribe?.(reload)
    return () => {
      revision++
      globalThis.window?.removeEventListener('focus', reload)
      stop?.()
      store.setState({}, true)
    }
  }
  function clearValidation() {
    const { error } = store.getState()
    if (error === 'duplicate' || error === 'full') store.setState({ error: undefined })
  }
  return { store, watch, reload, update, clearValidation }
}
