import { cpSync, existsSync } from 'node:fs'
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, sep } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { REMOTE_DESKTOP_ID } from '@shared/remote-desktop'
import { hostSettingsPart } from '@shared/remote/host-admin'
import { SettingsStore } from '../settings'
import { extractPortableSettings } from '../sync/provider'
import { forgetUnread, retryUnread } from '../unread-files'
import { formerPluginWasOn, retireFormerPlugin, settledRemoteDesktop } from './former-plugin'

const disk = vi.hoisted(() => ({
  /** The files that do not read, as while another program holds them. */
  held: new Set<string>(),
  /** Runs before a file is replaced or something is removed; it fails when this does. */
  before: null as ((path: string) => Promise<void>) | null,
}))

vi.mock('node:fs/promises', async (original) => {
  const real = await original<typeof import('node:fs/promises')>()
  return {
    ...real,
    readFile: ((path: string, ...rest: never[]) =>
      disk.held.has(path)
        ? Promise.reject(Object.assign(new Error('EPERM: not permitted'), { code: 'EPERM' }))
        : real.readFile(path, ...rest)) as typeof real.readFile,
    rename: async (from: string, to: string) => {
      await disk.before?.(to)
      await real.rename(from, to)
    },
    rm: (async (path: string, ...rest: never[]) => {
      await disk.before?.(path)
      await real.rm(path, ...rest)
    }) as typeof real.rm,
  }
})

const OTHER_ID = 'sh.kettu.dynamic-island'
const OTHER = { installed: true, enabled: true, version: '1.0.0' }
const IN_USE = { installed: true, enabled: true }
const SWITCHED_OFF = { installed: true, enabled: false }
const UNINSTALLED = { installed: false, enabled: false }
type Entry = typeof IN_USE | null

let root: string
/** The app's data folder. */
let data: string
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'kettu-former-plugin-'))
  data = join(root, 'data')
  await mkdir(plugins(), { recursive: true })
})
afterEach(async () => {
  disk.held.clear()
  disk.before = null
  forgetUnread(settingsFile())
  await rm(root, { recursive: true, force: true })
})

const settingsFile = (at = data): string => join(at, 'settings.json')
const plugins = (at = data): string => join(at, 'native-plugins')
const registryFile = (at = data): string => join(plugins(at), 'registry.json')
const pluginFiles = (at = data): string => join(plugins(at), REMOTE_DESKTOP_ID)

const registryOf = (entry: Entry): object => ({
  version: 1,
  plugins: { [OTHER_ID]: OTHER, ...(entry ? { [REMOTE_DESKTOP_ID]: entry } : {}) },
})
const register = (entry: Entry, at = data): Promise<void> =>
  writeFile(registryFile(at), JSON.stringify(registryOf(entry)))
const leaveFiles = (at = data): Promise<unknown> =>
  mkdir(join(pluginFiles(at), '1.1.2'), { recursive: true })
/** The settings as the version with the plugin saved them: like today's, without the note. */
async function leaveSettings(enabled: boolean, at = data): Promise<void> {
  const settings = await SettingsStore.load(at)
  settings.update({ appearance: { theme: 'dark' }, remoteDesktop: { enabled } })
  await settings.flush()
  const saved = (await json(settingsFile(at))) as Record<string, unknown>
  delete saved.remoteDesktopVersion
  await writeFile(settingsFile(at), JSON.stringify(saved))
}
/** A computer that had the plugin, with the setting both share on. */
async function leave(entry: Entry): Promise<void> {
  await leaveSettings(true)
  await register(entry)
  await leaveFiles()
}

/** A start of the app, as far as the plugin goes. */
async function start(at = data, hasProgram = true): Promise<SettingsStore> {
  const dir = plugins(at)
  const settings = await SettingsStore.load(
    at,
    hasProgram ? { remoteDesktopWasOn: () => formerPluginWasOn(dir) } : {},
  )
  await retireFormerPlugin(dir, settings, hasProgram).catch(() => {})
  return settings
}
const isOn = (settings: SettingsStore): boolean => settledRemoteDesktop(settings.get()).enabled
/** What Remote Desktop is told as the settings change. */
function listen(settings: SettingsStore): boolean[] {
  const told: boolean[] = []
  settings.onChange((next, changed) => {
    if (changed.has('remoteDesktop')) told.push(settledRemoteDesktop(next).enabled)
  })
  return told
}
/** The user's own choice, on the disk. */
async function choose(settings: SettingsStore, enabled: boolean): Promise<void> {
  settings.update({ remoteDesktop: { enabled } })
  await settings.flush()
}
const json = async (path: string): Promise<unknown> => JSON.parse(await readFile(path, 'utf8'))
const settled = (enabled: boolean): object => ({
  remoteDesktop: { enabled },
  remoteDesktopVersion: 1,
})

/** What a start can find in place of the registry. */
const REGISTRIES: Record<string, (at: string) => Promise<unknown>> = {
  'has it in use': (at) => register(IN_USE, at),
  'has it switched off': (at) => register(SWITCHED_OFF, at),
  'has it uninstalled': (at) => register(UNINSTALLED, at),
  'does not name it': (at) => register(null, at),
  'is missing': async () => {},
  'is no JSON': (at) => writeFile(registryFile(at), '{"version":1,'),
  'does not read': async (at) => {
    await register(IN_USE, at)
    disk.held.add(registryFile(at))
  },
}

describe('what the Remote Desktop plugin left', () => {
  it('keeps unread settings off even with a default version marker', async () => {
    const settings = (await start()).get()
    expect(
      settledRemoteDesktop({
        ...settings,
        unread: true,
        remoteDesktop: { ...settings.remoteDesktop, enabled: true },
      }).enabled,
    ).toBe(false)
  })

  it.each(['does not read', 'is no JSON'])(
    'distinguishes a registry that %s from a plugin that was off',
    async (found) => {
      await leave(IN_USE)
      await REGISTRIES[found]!(data)
      expect(await formerPluginWasOn(plugins())).toBeNull()
      const settings = await start()
      expect(isOn(settings)).toBe(false)
      expect(settings.takeRemoteDesktopNotice()).toBe(true)
      expect(settings.takeRemoteDesktopNotice()).toBe(false)
      disk.held.clear()
      expect((await start()).takeRemoteDesktopNotice()).toBe(false)
    },
  )

  it('reports a failed registry read when the settings retry settles the switch', async () => {
    await leave(IN_USE)
    disk.held.add(settingsFile())
    const settings = await start()
    expect(settings.takeRemoteDesktopNotice()).toBe(false)
    disk.held.clear()
    disk.held.add(registryFile())
    expect(await retryUnread()).toEqual([])
    expect(settings.takeRemoteDesktopNotice()).toBe(true)
    await settings.flush()
  })

  it.each(Object.keys(REGISTRIES))(
    'settles the switch once, and clears it, where the registry %s',
    async (found) => {
      const cases = [true, false].flatMap((files) => [true, false].map((was) => ({ files, was })))
      await Promise.all(
        cases.map(async ({ files, was }) => {
          const cell = `${files ? 'files' : 'no files'}, switch ${was ? 'on' : 'off'}`
          const at = join(root, cell)
          await mkdir(plugins(at), { recursive: true })
          await leaveSettings(was, at)
          await REGISTRIES[found]!(at)
          if (files) await leaveFiles(at)

          // On only for who had the plugin in use, and never by itself.
          const on = was && files && found === 'has it in use'
          const settings = await start(at)
          expect(isOn(settings), cell).toBe(on)
          expect(settings.takeRemoteDesktopNotice(), cell).toBe(
            was && (found === 'does not read' || found === 'is no JSON'),
          )
          expect(await json(settingsFile(at)), cell).toMatchObject(settled(on))
          expect(existsSync(pluginFiles(at)), cell).toBe(false)
          disk.held.delete(registryFile(at))
          expect(isOn(await start(at)), cell).toBe(on)
          if (found !== 'is missing' && found !== 'is no JSON') {
            expect(await json(registryFile(at)), cell).toEqual(registryOf(null))
          }

          // From then on it is the user's, whatever the registry says by then.
          await choose(await start(at), true)
          for (const entry of [SWITCHED_OFF, UNINSTALLED]) {
            await register(entry, at)
            expect(isOn(await start(at)), cell).toBe(true)
            expect(await json(registryFile(at)), cell).toEqual(registryOf(null))
          }
          await choose(await start(at), false)
          await register(IN_USE, at)
          await leaveFiles(at)
          expect(isOn(await start(at)), cell).toBe(false)
        }),
      )
    },
  )

  it.each([
    ['switched off', SWITCHED_OFF],
    ['uninstalled', UNINSTALLED],
  ])(
    'leaves on what the user turned on before the registry reads that it was %s',
    async (_, entry) => {
      await leaveSettings(false)
      await register(entry)
      disk.held.add(registryFile())
      await choose(await start(), true)
      disk.held.clear()
      for (let again = 0; again < 2; again++) {
        expect(isOn(await start())).toBe(true)
        expect(await json(registryFile())).toEqual(registryOf(null))
      }
    },
  )

  it.each([
    ['switched off', SWITCHED_OFF, false],
    ['uninstalled', UNINSTALLED, false],
    ['in use', IN_USE, true],
  ])(
    'counts as off until settings.json reads, and settles for a plugin that was %s',
    async (_, entry, on) => {
      await leave(entry)
      disk.held.add(settingsFile())
      const settings = await start()
      const told = listen(settings)
      expect(isOn(settings)).toBe(false)
      // What settles it stays.
      expect(await json(registryFile())).toEqual(registryOf(entry))
      expect(existsSync(pluginFiles())).toBe(true)

      disk.held.clear()
      expect(await retryUnread()).toEqual([])
      expect(told).toEqual([on])
      expect(isOn(settings)).toBe(on)
      await settings.flush()
      expect(await json(settingsFile())).toMatchObject(settled(on))

      await choose(settings, !on)
      expect(isOn(await start())).toBe(!on)
      expect(await json(registryFile())).toEqual(registryOf(null))
      expect(existsSync(pluginFiles())).toBe(false)
    },
  )

  it('is not turned on while settings.json does not read, and tells once it may be', async () => {
    await leave(IN_USE)
    disk.held.add(settingsFile())
    const settings = await start()
    const told = listen(settings)
    settings.update({ remoteDesktop: { enabled: true } })
    expect(await retryUnread()).toEqual(['settings.json'])
    expect(isOn(settings)).toBe(false)
    disk.held.clear()
    expect(await retryUnread()).toEqual([])
    expect(isOn(settings)).toBe(true)
    expect(told).toEqual([false, true])
    await settings.flush()
  })

  it.each([
    ['in use', IN_USE, true],
    ['switched off', SWITCHED_OFF, false],
  ])('ends the same wherever the power goes, for a plugin that was %s', async (_, entry, on) => {
    // The settings lock uses the real path even when the temp folder is a symlink.
    data = await realpath(data)
    await leave(entry)
    // The disk as it is before each change of it, and after the last.
    const cuts: string[] = []
    const changes: string[] = []
    disk.before = async (path) => {
      // A delayed settings retry from another test must not take a cut of this folder.
      if (!path.startsWith(data + sep)) return
      const cut = join(root, `cut-${cuts.length}`)
      cpSync(data, cut, { recursive: true })
      cuts.push(cut)
      changes.push(path)
    }
    await start()
    disk.before = null
    const settingsWrite = changes.indexOf(settingsFile())
    expect(settingsWrite).toBeGreaterThanOrEqual(0)
    for (const before of changes.slice(0, settingsWrite))
      expect(before).toMatch(/^.*settings\.json\.lock(?:\.kettu-[a-f0-9]+\.tmp)?$/)
    expect(changes).toEqual(expect.arrayContaining([pluginFiles(), registryFile()]))
    expect(new Set(cuts).size).toBe(cuts.length)
    for (const at of [...cuts, data]) {
      const settings = await start(at)
      expect(isOn(settings)).toBe(on)
      expect(existsSync(pluginFiles(at))).toBe(false)
      expect(await json(registryFile(at))).toEqual(registryOf(null))
      await choose(settings, !on)
      expect(isOn(await start(at))).toBe(!on)
    }
  })

  it.each([
    ['in use', IN_USE, true],
    ['switched off', SWITCHED_OFF, false],
  ])('stays until the switch is saved, for a plugin that was %s', async (_, entry, on) => {
    await leave(entry)
    disk.before = async (path) => {
      if (path === settingsFile()) throw new Error('disk full')
    }
    const settings = await start()
    expect(isOn(settings)).toBe(on)
    expect(await json(registryFile())).toEqual(registryOf(entry))
    expect(existsSync(pluginFiles())).toBe(true)
    disk.before = null
    expect(isOn(await start())).toBe(on)
    expect(existsSync(pluginFiles())).toBe(false)
    await settings.flush()
  })

  it('goes at a later start when it cannot now, which leaves the switch alone', async () => {
    await leave(SWITCHED_OFF)
    disk.before = async (path) => {
      if (path === registryFile()) throw new Error('disk full')
    }
    await choose(await start(), true)
    expect(await json(registryFile())).toEqual(registryOf(SWITCHED_OFF))
    disk.before = null
    expect(isOn(await start())).toBe(true)
    expect(await json(registryFile())).toEqual(registryOf(null))
  })

  it('is off where the folder of the plugins does not open', async () => {
    await leaveSettings(true)
    await rm(plugins(), { recursive: true })
    await writeFile(plugins(), '')
    const settings = await start()
    expect(isOn(settings)).toBe(false)
    await choose(settings, true)
    expect(isOn(await start())).toBe(true)
  })

  it.each([
    ['in use', IN_USE, true],
    ['switched off', SWITCHED_OFF, false],
  ])('waits for an app with the program, for a plugin that was %s', async (_, entry, on) => {
    await leave(entry)
    const without = await start(data, false)
    without.update({ appearance: { theme: 'light' } })
    await without.flush()
    expect(await json(settingsFile())).toMatchObject({ remoteDesktop: { enabled: true } })
    expect(await json(settingsFile())).not.toHaveProperty('remoteDesktopVersion')
    expect(await json(registryFile())).toEqual(registryOf(entry))
    expect(existsSync(join(pluginFiles(), '1.1.2'))).toBe(true)
    expect(isOn(await start())).toBe(on)
    expect(existsSync(pluginFiles())).toBe(false)
  })

  it('stays with the settings of a newer version, which are not saved to', async () => {
    await leave(SWITCHED_OFF)
    const newer = { version: 2, remoteDesktop: { enabled: true } }
    await writeFile(settingsFile(), JSON.stringify(newer))
    for (let again = 0; again < 2; again++) {
      expect(isOn(await start())).toBe(false)
      expect(await json(settingsFile())).toEqual(newer)
      expect(await json(registryFile())).toEqual(registryOf(SWITCHED_OFF))
      expect(existsSync(pluginFiles())).toBe(true)
    }
  })

  it('leaves a new computer off until its user turns it on', async () => {
    await register(null)
    const text = await readFile(registryFile(), 'utf8')
    const settings = await start()
    expect(isOn(settings)).toBe(false)
    expect(await readFile(registryFile(), 'utf8')).toBe(text)
    await choose(settings, true)
    expect(await json(settingsFile())).toMatchObject(settled(true))
    expect(isOn(await start())).toBe(true)
  })

  it('is noted on this computer alone, and by no patch', async () => {
    await leave(IN_USE)
    const settings = await start()
    expect(settings.get().remoteDesktopVersion).toBe(1)
    expect(Object.keys(extractPortableSettings(settings.get())).join()).not.toMatch(/remoteDesktop/)
    expect(hostSettingsPart(settings.get())).not.toHaveProperty('remoteDesktopVersion')
    expect(() => settings.update({ remoteDesktopVersion: 1 })).toThrow('remoteDesktopVersion')
  })
})
