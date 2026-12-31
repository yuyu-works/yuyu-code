import { describe, expect, it } from 'vitest'
import { sanitizeRemoteDesktopInputEvent } from './remote-desktop'
import {
  SHORTCUT_IDS,
  newShortcutId,
  readRemoteDesktopShortcuts,
  shortcutEvents,
  shortcutKey,
  shortcutLabelKey,
  shortcutOS,
  shortcutsFor,
  shortcutSymbol,
} from './remote-desktop-shortcuts'
import vectors from './remote/rd-shortcut-vectors.json'
import en from './locales/en/remoteDesktop.json'
import zh from './locales/zh-CN/remoteDesktop.json'
import { DEFAULT_SETTINGS } from './settings'
import { hostSettingsPart, splitSettingsPatch, withReportedHostSettings } from './remote/host-admin'

describe('remote desktop shortcut vectors', () => {
  it('keeps the first valid item per ID and the first 24 usable entries', () => {
    const { input, expected } = vectors.normalize
    expect(readRemoteDesktopShortcuts({ mac: input, windows: input })).toEqual({
      mac: expected,
      windows: expected,
    })
    const items = Array.from({ length: 25 }, (_, i) => ({
      id: 'u-' + String(i).padStart(8, '0'),
      key: { code: 'Key' + String.fromCharCode(65 + i), modifiers: [] },
    }))
    expect(readRemoteDesktopShortcuts({ mac: [null, ...items] }).mac).toEqual(items.slice(0, 24))
    const name = '🎨'.repeat(16)
    const id = newShortcutId()
    expect(id).toMatch(/^u-[a-z0-9]{8}$/)
    const item = { id, name, key: { code: 'F12', modifiers: [] } }
    expect(
      readRemoteDesktopShortcuts({ windows: [item], mac: [{ ...item, name: name + 'a' }] }),
    ).toEqual({ windows: [item], mac: [] })
  })
  it('distinguishes an older host, defaults and a deliberately empty list', () => {
    const part = hostSettingsPart(DEFAULT_SETTINGS, 'darwin')
    expect(part.remoteDesktop?.shortcuts).toEqual({})
    const client = structuredClone(DEFAULT_SETTINGS)
    client.remoteDesktop.shortcuts = { mac: [] }
    delete part.remoteDesktop!.shortcuts
    const old = withReportedHostSettings(client, part)
    expect(old.remoteDesktop.shortcuts).toBeUndefined()
    expect(shortcutsFor(old.remoteDesktop.shortcuts, 'mac')).toEqual(vectors.defaults)
    expect(shortcutsFor({}, 'windows')).toEqual(vectors.defaults)
    expect(shortcutsFor(client.remoteDesktop.shortcuts, 'mac')).toEqual([])
    expect(shortcutOS('darwin')).toBe('mac')
    expect(shortcutOS('macOS 27.0.1')).toBe('mac')
    expect(shortcutOS('win32')).toBe('windows')
    expect(shortcutOS('linux')).toBe('windows')
    const patch = { remoteDesktop: { shortcuts: { windows: [{ id: 'paste' as const }] } } }
    expect(splitSettingsPatch(patch)).toEqual({ host: patch, client: null })
    const reported = withReportedHostSettings(client, {
      ...part,
      remoteDesktop: { ...part.remoteDesktop!, shortcuts: patch.remoteDesktop.shortcuts },
    })
    expect(reported.remoteDesktop.shortcuts).toEqual(patch.remoteDesktop.shortcuts)
  })
  for (const os of ['mac', 'windows'] as const) {
    const cases = vectors.cases.filter((c) => c.os === os)
    it('covers every preset and two custom keys on ' + os, () => {
      expect(cases.map((c) => c.item.id)).toEqual([...SHORTCUT_IDS, 'u-24abcd89', 'u-0az19t5k'])
    })
    for (const c of cases)
      it(os + ' ' + c.item.id, () => {
        const item = readRemoteDesktopShortcuts({ [os]: [c.item] })[os]![0]!
        expect(item).toEqual(c.item)
        const key = shortcutKey(item, os)
        expect(key).toEqual(c.key)
        const symbol = shortcutSymbol(key, os, zh.shortcuts.space)
        const english = shortcutSymbol(key, os, en.shortcuts.space)
        expect(symbol).toBe(c.symbol)
        expect(english).toBe(c.symbolEn)
        expect(item.key ? (item.name ?? symbol) : zh.shortcuts[shortcutLabelKey(item.id, os)]).toBe(
          c.name,
        )
        expect(
          item.key ? (item.name ?? english) : en.shortcuts[shortcutLabelKey(item.id, os)],
        ).toBe(c.nameEn)
        const events = shortcutEvents(key)
        expect(events).toEqual(c.events)
        expect(events.map(sanitizeRemoteDesktopInputEvent)).toEqual(events)
      })
  }
})
