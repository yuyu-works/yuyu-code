// yuyu: What plugins add to the lists of the sidebar and the menu bar panel, apart from Kettu's own
// items. 0.2.13 and earlier refuse a list that names a plugin's entry, and when their user changes
// the list later, the entry is gone from it on every computer. Under a key of its own they skip it.

import { isPluginSlotKey } from '@shared/plugin-slot-key'
import type { SplitSetting } from './split-settings'

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** The name of an item of a list: a tile goes by its kind. */
function nameOf(item: unknown): unknown {
  return isRecord(item) ? item.kind : item
}

function withoutPlugins(value: unknown): unknown {
  return Array.isArray(value) ? value.filter((item) => !isPluginSlotKey(nameOf(item))) : value
}

/** The names plugins add to a list whose order says nothing. */
function pluginNames(parent: string): SplitSetting {
  return {
    parent,
    read: (value) =>
      Array.isArray(value)
        ? Object.fromEntries(value.filter(isPluginSlotKey).map((name) => [name, true]))
        : undefined,
    without: withoutPlugins,
    with: (value, part) =>
      Array.isArray(value) && isRecord(part)
        ? [...(withoutPlugins(value) as unknown[]), ...Object.keys(part).toSorted()]
        : value,
  }
}

/** What is kept of an item beside its place. */
interface Item {
  entryOf(item: unknown): Record<string, unknown>
  itemOf(name: string, entry: Record<string, unknown>): unknown
}

/**
 * The items plugins add to a list in the user's order, by name, each with the item directly before
 * it, or '' at the start. So they keep their places when a version that leaves them out moves the
 * others.
 */
function pluginItems(parent: string, { entryOf, itemOf }: Item): SplitSetting {
  return {
    parent,
    dependsOnRest: true,
    read: (value) => {
      if (!Array.isArray(value)) return undefined
      const part: Record<string, unknown> = {}
      let after: unknown = ''
      for (const item of value as unknown[]) {
        const name = nameOf(item)
        if (isPluginSlotKey(name)) part[name] = { ...entryOf(item), after }
        after = name
      }
      return part
    },
    without: withoutPlugins,
    with: (value, part) => {
      if (!Array.isArray(value) || !isRecord(part)) return value
      const list: unknown[] = []
      const waiting = new Map(
        Object.entries(part)
          .filter((entry): entry is [string, Record<string, unknown>] => isRecord(entry[1]))
          .toSorted(([a], [b]) => (a < b ? -1 : 1)),
      )
      const addAfter = (name: unknown): void => {
        for (const [next, entry] of waiting) if (entry.after === name) add(next, entry)
      }
      const add = (name: string, entry: Record<string, unknown>): void => {
        if (!waiting.delete(name)) return
        list.push(itemOf(name, entry))
        addAfter(name)
      }
      addAfter('')
      for (const item of withoutPlugins(value) as unknown[]) {
        list.push(item)
        addAfter(nameOf(item))
      }
      // The rest goes to the end: first what follows an item that is not in this list, then what two
      // computers put after each other.
      for (const [name, entry] of waiting) {
        if (typeof entry.after !== 'string' || !waiting.has(entry.after)) add(name, entry)
      }
      for (const [name, entry] of waiting) add(name, entry)
      return list
    },
  }
}

export const PLUGIN_PARTS = {
  'appearance.sidebarOrder.plugins': pluginItems('appearance.sidebarOrder', {
    entryOf: () => ({}),
    itemOf: (name) => name,
  }),
  'appearance.sidebarHidden.plugins': pluginNames('appearance.sidebarHidden'),
  'appearance.trayWidgets.plugins': pluginItems('appearance.trayWidgets', {
    entryOf: (item) => ({ size: isRecord(item) ? item.size : undefined }),
    itemOf: (name, { size }) => ({ kind: name, size }),
  }),
} as const satisfies Record<string, SplitSetting>
