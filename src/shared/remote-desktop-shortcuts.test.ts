import { describe, expect, it } from 'vitest'
import { sanitizeRemoteDesktopInputEvent } from './remote-desktop'
import {
  shortcutPresets,
  shortcutGroups,
  desktopMenuShortcuts,
  recognizedShortcut,
  applyShortcutEdit,
  type ShortcutEdit,
  type ShortcutOS,
  type ShortcutKey,
  newShortcutId,
  readRemoteDesktopShortcuts,
  shortcutEvents,
  shortcutKey,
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
  it('keeps the first valid item per ID and the first 50 custom entries', () => {
    const { input, expected, expectedWindows } = vectors.normalize
    expect(readRemoteDesktopShortcuts({ mac: input }).mac).toEqual(expected)
    expect(readRemoteDesktopShortcuts({ windows: input }).windows).toEqual(expectedWindows)
    const items = Array.from({ length: 51 }, (_, i) => ({
      id: 'u-' + String(i).padStart(8, '0'),
      key: { code: 'Key' + String.fromCharCode(65 + (i % 26)), modifiers: [] },
    }))
    expect(readRemoteDesktopShortcuts({ mac: [null, ...items] }).mac).toEqual(items.slice(0, 50))
    const name = '🎨'.repeat(24)
    expect(input).toContainEqual(expect.objectContaining({ name }))
    expect(input).toContainEqual(expect.objectContaining({ name: name + '🎨' }))
    const id = newShortcutId()
    expect(id).toMatch(/^u-[a-z0-9]{8}$/)
    const item = { id, name, key: { code: 'F12', modifiers: [] } }
    expect(
      readRemoteDesktopShortcuts({ windows: [item], mac: [{ ...item, name: name + 'a' }] }),
    ).toEqual({ windows: [item], mac: [] })
  })
  it('keeps both languages of each suggested shortcut name intact on save', () => {
    for (const sample of [...vectors.recognized, ...vectors.cases]) {
      const os = sample.os as ShortcutOS
      for (const name of [sample.name, sample.nameEn]) {
        const row = { id: 'u-namedkey', key: sample.key, name }
        expect(readRemoteDesktopShortcuts({ [os]: [row] })[os]).toEqual([row])
      }
    }
  })
  it('accepts a bare Win only on Windows and rejects all other modifier-only shortcuts', () => {
    const item = { id: 'u-single00', key: { code: 'MetaLeft', modifiers: [] } }
    const rows = [
      item,
      ...['ControlLeft', 'AltLeft', 'ShiftLeft', 'MetaRight'].map((code, i) => ({
        id: 'u-single1' + i,
        key: { code, modifiers: [] },
      })),
      { id: 'u-single22', key: { code: 'MetaLeft', modifiers: ['ctrl'] } },
    ]
    expect(readRemoteDesktopShortcuts({ mac: rows, windows: rows })).toEqual({
      mac: [],
      windows: [item],
    })
  })
  it('distinguishes an older host, defaults and a deliberately empty list', () => {
    const part = hostSettingsPart(DEFAULT_SETTINGS, 'darwin')
    expect(part.remoteDesktop?.shortcuts).toEqual({})
    const client = structuredClone(DEFAULT_SETTINGS)
    client.remoteDesktop.shortcuts = { mac: [] }
    delete part.remoteDesktop!.shortcuts
    const old = withReportedHostSettings(client, part)
    expect(old.remoteDesktop.shortcuts).toBeUndefined()
    expect(shortcutsFor(old.remoteDesktop.shortcuts, 'mac')).toEqual([])
    expect(shortcutsFor({}, 'windows')).toEqual([])
    expect(shortcutsFor(client.remoteDesktop.shortcuts, 'mac')).toEqual([])
    expect(shortcutOS('darwin')).toBe('mac')
    expect(shortcutOS('macOS 27.0.1')).toBe('mac')
    expect(shortcutOS('win32')).toBe('windows')
    expect(shortcutOS('linux')).toBe('windows')
    const patch = {
      remoteDesktop: { shortcuts: { windows: [{ id: 'paste' as const, hand: true as const }] } },
    }
    expect(splitSettingsPatch(patch)).toEqual({ host: patch, client: null })
    const reported = withReportedHostSettings(client, {
      ...part,
      remoteDesktop: { ...part.remoteDesktop!, shortcuts: patch.remoteDesktop.shortcuts },
    })
    expect(reported.remoteDesktop.shortcuts).toEqual(patch.remoteDesktop.shortcuts)
  })
  for (const sample of vectors.groups) {
    it(
      'lists both groups and the desktop menu for ' +
        sample.os +
        ' with ' +
        sample.hand.length +
        ' at hand',
      () => {
        const os = sample.os as ShortcutOS
        const items = readRemoteDesktopShortcuts({ [os]: sample.input })[os]!
        const groups = shortcutGroups(items, os)
        expect(groups.hand.map((item) => item.id)).toEqual(sample.hand)
        expect(groups.others.map((item) => item.id)).toEqual(sample.others)
        expect(desktopMenuShortcuts(items, os).map((item) => item.id)).toEqual(sample.menu)
      },
    )
  }
  it.each(vectors.edits)('applies $edit.kind on the host list (#$#)', (sample) => {
    const os = sample.os as ShortcutOS
    const items = readRemoteDesktopShortcuts({ [os]: sample.input })[os]!
    const result = applyShortcutEdit(items, os, sample.edit as ShortcutEdit)
    expect(result).toEqual(sample.error ? { error: sample.error } : { items: sample.expected })
    if (sample.noWrite) expect('items' in result && result.items).toBe(items)
    expect(items).toEqual(sample.input)
  })
  it('recognizes extra combinations independent of modifier order in both languages', () => {
    for (const sample of vectors.recognized) {
      const os = sample.os as ShortcutOS
      const key = {
        code: sample.key.code,
        modifiers: [...sample.key.modifiers].reverse(),
      } as ShortcutKey
      const id = recognizedShortcut(key, os)!
      expect(id).toBe(sample.id)
      expect(zh.shortcuts[id]).toBe(sample.name)
      expect(en.shortcuts[id]).toBe(sample.nameEn)
    }
  })
  for (const os of ['mac', 'windows'] as const) {
    const cases = vectors.cases.filter((c) => c.os === os)
    it('covers every preset and two custom keys on ' + os, () => {
      expect(shortcutPresets(os)).toEqual(vectors.systems[os].presets)
      expect(desktopMenuShortcuts([], os).map((item) => item.id)).toEqual(vectors.systems[os].menu)
      expect(cases.map((c) => c.item.id)).toEqual([
        ...shortcutPresets(os),
        'u-24abcd89',
        'u-0az19t5k',
      ])
    })
    for (const c of cases)
      it(os + ' ' + c.item.id, () => {
        const item = readRemoteDesktopShortcuts({ [os]: [c.item] })[os]![0]!
        expect(item).toEqual(c.item)
        const key = shortcutKey(item, os)
        expect(key).toEqual(c.key)
        expect(c.literal).toBe(os === 'mac' && key.modifiers.includes('ctrl'))
        if (!item.key) expect(recognizedShortcut(key, os)).toBe(item.id)
        const symbol = shortcutSymbol(key, os, zh.shortcuts.space)
        const english = shortcutSymbol(key, os, en.shortcuts.space)
        expect(symbol).toBe(c.symbol)
        expect(english).toBe(c.symbolEn)
        expect(item.key ? (item.name ?? symbol) : zh.shortcuts[item.id]).toBe(c.name)
        expect(item.key ? (item.name ?? english) : en.shortcuts[item.id]).toBe(c.nameEn)
        const events = shortcutEvents(key)
        expect(events).toEqual(c.events)
        expect(events.map(sanitizeRemoteDesktopInputEvent)).toEqual(events)
      })
  }
})
