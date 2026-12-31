import { createStore } from 'zustand/vanilla'
import {
  MAX_SHORTCUTS,
  readRemoteDesktopShortcuts,
  shortcutsFor,
  type RemoteDesktopShortcut,
  type RemoteDesktopShortcuts,
  type ShortcutOS,
} from '@shared/remote-desktop-shortcuts'

type List = RemoteDesktopShortcut[]
type Edit = { item: RemoteDesktopShortcut } & (
  { kind: 'add' | 'remove' } | { kind: 'move'; target: string; after: boolean }
)
export type ShortcutListState = {
  items?: List
  local?: boolean
  scope?: string
  saving?: boolean
  error?: 'read' | 'save'
}

export type ShortcutSource = {
  get: () => Promise<RemoteDesktopShortcuts | undefined>
  set: (items: List) => Promise<RemoteDesktopShortcuts | undefined>
  subscribe?: (reload: () => void) => () => void
}

// The standalone window may find a different order on its last read.
function apply(base: List, edit: Edit) {
  const items = base.slice()
  const index = items.findIndex((item) => item.id === edit.item.id)
  if (edit.kind === 'add' && index < 0) items.push(edit.item)
  if (edit.kind === 'remove' && index >= 0) items.splice(index, 1)
  if (edit.kind === 'move' && index >= 0) {
    const target = items.findIndex((item) => item.id === edit.target)
    if (target < 0) return base
    const [item] = items.splice(index, 1)
    items.splice(target - Number(index < target) + Number(edit.after), 0, item)
  }
  return items
}

// A new viewer in this window must wait for the previous viewer's one outstanding write.
let writing: Promise<void> | undefined

export function createShortcutList(
  os: ShortcutOS,
  source: ShortcutSource,
  scope: string | undefined | (() => Promise<string | undefined>),
) {
  const store = createStore<ShortcutListState>(() => ({}))
  let revision = 0
  function read(value: RemoteDesktopShortcuts | undefined, key: string) {
    const raw = value ?? JSON.parse(localStorage.getItem(key) ?? '{}')
    return shortcutsFor(readRemoteDesktopShortcuts(raw), os)
  }

  async function load(fallback?: ShortcutListState) {
    const id = ++revision
    store.setState({ error: fallback?.error }, true)
    try {
      const key = typeof scope === 'function' ? await scope() : scope
      if (id !== revision) return
      if (!key) return store.setState({ scope: key, error: 'read' })
      store.setState({ scope: key })
      await writing
      if (id !== revision) return
      const value = await source.get()
      if (id === revision) store.setState({ items: read(value, key), local: value === undefined })
    } catch {
      if (id !== revision) return
      if (fallback && store.getState().scope === fallback.scope) store.setState(fallback)
      else store.setState({ error: 'read' })
    }
  }

  async function save(edit: Edit, base: List, key: string, local: boolean) {
    const id = ++revision
    store.setState({ saving: true, error: undefined })
    if (typeof scope === 'function') {
      try {
        const value = await source.get()
        const owner = await scope()
        if (id !== revision) return
        if (owner !== key) return store.setState({ scope: owner, error: 'read' }, true)
        base = read(value, key)
        local = value === undefined
      } catch {
        if (id === revision) store.setState({ error: 'read' }, true)
        return
      }
    }
    try {
      const next = apply(base, edit)
      if (next.length > MAX_SHORTCUTS) throw new Error('Shortcut list is full')
      if (local) localStorage.setItem(key, JSON.stringify({ [os]: next }))
      const saved = local ? undefined : await source.set(next)
      if (id === revision)
        store.setState({ items: saved ? read(saved, key) : next, local, saving: false })
    } catch {
      if (id === revision) void load({ items: base, scope: key, local, error: 'save' })
    }
  }

  function update(edit: Edit) {
    const { items, scope: key, local } = store.getState()
    if (key && items && !writing)
      writing = save(edit, items, key, !!local).finally(() => {
        writing = undefined
      })
  }

  const reload = () => load()
  function watch() {
    void reload()
    if (!source.subscribe) window.addEventListener('focus', reload)
    const stop = source.subscribe?.(async () => {
      const id = revision
      await writing
      if (id === revision) void reload()
    })
    return () => {
      revision++
      window.removeEventListener('focus', reload)
      stop?.()
      store.setState({}, true)
    }
  }
  return { store, watch, reload, update }
}
