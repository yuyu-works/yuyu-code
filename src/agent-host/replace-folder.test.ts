import {
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  realpath,
  rm,
  symlink,
  writeFile,
} from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import JSZip from 'jszip'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { MarketServer } from '@shared/marketplace'
import { DEFAULT_SETTINGS } from '@shared/settings'
import { emptyThemeTweak } from '@shared/theme-tweaks'
import { BUILTIN_THEME_ID } from '@shared/themes'
import {
  readPluginThemes,
  readThemeFolder,
  readThemeSources,
  readThemeTweaksFolder,
  ThemeStore,
} from '../main/themes'
import { mergeSettings, validateSettingsPatch } from '../main/settings-schema'
import { NamedCounts } from './marketplace/named-counts'
import { AvatarPackStore } from './bots/avatar-packs'
import { bundlesFile, MarketBundlesService } from './marketplace/bundles'
import { recoverFolders, removeFolder, replacedPath, replaceFolder } from './replace-folder'

/** Whether a rename is refused, as Windows does while something holds the folder open. */
const refuse = vi.hoisted((): { when: (from: string, to: string) => boolean } => ({
  when: () => false,
}))

vi.mock('node:fs/promises', async (original) => {
  const fs = await original<typeof import('node:fs/promises')>()
  const refusing = async (from: string, to: string): Promise<void> => {
    if (refuse.when(String(from), String(to))) {
      throw Object.assign(new Error('EPERM: operation not permitted'), { code: 'EPERM' })
    }
    await fs.rename(from, to)
  }
  return { ...fs, rename: refusing, default: { ...fs, rename: refusing } }
})

let root: string

beforeEach(async () => {
  root = await realpath(await mkdtemp(path.join(os.tmpdir(), 'kettu-replace-folder-')))
})

afterEach(async () => {
  refuse.when = () => false
  await rm(root, { recursive: true, force: true })
})

async function folder(dir: string, text: string): Promise<string> {
  await mkdir(dir, { recursive: true })
  await writeFile(path.join(dir, 'a.txt'), text)
  return dir
}

const textIn = (dir: string) => readFile(path.join(dir, 'a.txt'), 'utf8')
/** Refuses to put a new folder at `target`; an old one may still go back there. */
const onlyNew = (target: string) => (from: string, to: string) =>
  to === target && !path.basename(from).startsWith('.replaced-')

describe('replaceFolder', () => {
  it('replaces a folder and leaves nothing beside it', async () => {
    const target = await folder(path.join(root, 'x'), 'one')
    await replaceFolder(await folder(path.join(root, 'new'), 'two'), target)
    expect(await textIn(target)).toBe('two')
    expect(await readdir(root)).toEqual(['x'])
  })

  it('puts the old folder back, or keeps it and says where', async () => {
    const target = await folder(path.join(root, 'x'), 'one')
    const staged = await folder(path.join(root, 'new'), 'two')
    refuse.when = onlyNew(target)
    await expect(replaceFolder(staged, target)).rejects.toThrow('EPERM')
    expect(await textIn(target)).toBe('one')
    expect((await readdir(root)).sort()).toEqual(['new', 'x'])

    refuse.when = (_, to) => to === target
    const error = await replaceFolder(staged, target).catch((reason: unknown) => reason as Error)
    const copy = (await readdir(root)).find((name) => name !== 'new')!
    expect((error as Error).message).toContain(path.join(root, copy))
    expect(await textIn(path.join(root, copy))).toBe('one')

    refuse.when = () => false
    expect(await recoverFolders(root)).toBe(true)
    expect(await textIn(target)).toBe('one')
  })
})

describe('recoverFolders', () => {
  it('puts a folder back only where nothing is, and removes it only where something is', async () => {
    const [gone, there, refused] = ['gone', 'there', 'refused'].map((name) => path.join(root, name))
    await folder(replacedPath(gone!), 'gone')
    await folder(there!, 'new')
    await folder(replacedPath(there!), 'old')
    const left = await folder(replacedPath(refused!), 'refused')
    await recoverFolders(root, (name) => name !== 'refused')
    expect(await textIn(gone!)).toBe('gone')
    expect(await textIn(there!)).toBe('new')
    expect((await readdir(root)).sort()).toEqual([path.basename(left), 'gone', 'there'])
  })

  it('touches no other folder and follows no link', async () => {
    const outside = await folder(path.join(root, 'outside'), 'mine')
    const dir = path.join(root, 'store')
    await folder(path.join(dir, 'x'), 'x')
    const names = ['.replaced-x', '.replaced-x-1', '.replaced-x-1700000000000-zz', 'x-old']
    for (const name of names) await folder(path.join(dir, name), name)
    const link = replacedPath(path.join(dir, 'x'))
    await symlink(outside, link, 'junction')
    // An old folder may itself hold a link, which goes without what it points to.
    const old = await folder(replacedPath(path.join(dir, 'x')), 'old')
    await symlink(outside, path.join(old, 'link'), 'junction')
    // A link in the place of a folder is the user's: neither replaced nor cleaned up after.
    await symlink(outside, path.join(dir, 'linked'), 'junction')
    const kept = await folder(replacedPath(path.join(dir, 'linked')), 'kept')

    await recoverFolders(dir)
    expect((await readdir(dir)).sort()).toEqual(
      ['x', 'linked', ...names, path.basename(link), path.basename(kept)].sort(),
    )
    expect(await textIn(outside)).toBe('mine')
  })

  it('brings nothing back that was removed', async () => {
    const target = await folder(path.join(root, 'x'), 'one')
    await folder(replacedPath(target), 'zero')
    await removeFolder(target)
    await recoverFolders(root)
    expect(await readdir(root)).toEqual([])
  })

  it('leaves a folder that is being replaced alone', async () => {
    const target = await folder(path.join(root, 'x'), 'one')
    const staged = await folder(path.join(root, 'new'), 'two')
    await replaceFolder(staged, target, async () => {
      expect(await recoverFolders(root)).toBe(false)
    })
    expect(await textIn(target)).toBe('two')
  })
})

describe('what replaces its folders this way', () => {
  it('keeps an avatar pack whose update fails, and finds it after a crash', async () => {
    const svg = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"></svg>'
    const install = (version: string) => {
      const avatars = [{ id: 'a', name: 'A', mode: 'tinted', states: { idle: 'assets/a.svg' } }]
      const manifest = { format: 1, id: 'made-up', version, name: 'P', description: 'P.', avatars }
      const files = { 'avatars.json': JSON.stringify(manifest), 'assets/a.svg': svg }
      return store.installFromFiles(
        Object.entries(files).map(([name, text]) => ({ path: name, bytes: Buffer.from(text) })),
        { kind: 'local', path: root },
      )
    }
    const store = new AvatarPackStore(root)
    expect(await install('1.0.0')).toMatchObject({ ok: true })
    refuse.when = onlyNew(store.packDir('made-up'))
    await expect(install('2.0.0')).rejects.toThrow('EPERM')
    expect(await store.list()).toMatchObject([{ version: '1.0.0' }])

    refuse.when = (_, to) => to === store.packDir('made-up')
    await expect(install('2.0.0')).rejects.toThrow('kept at')
    refuse.when = () => false
    expect(await new AvatarPackStore(root).list()).toMatchObject([{ version: '1.0.0' }])
    expect(await readdir(store.rootDir)).toEqual(['made-up'])
  })

  function localBundle() {
    const servers: MarketServer[] = []
    const make = () =>
      new MarketBundlesService({
        userDataPath: root,
        file: bundlesFile(root, () => {}),
        log: () => {},
        platform: 'darwin',
        home: root,
        nodeVersion: '24.0.0',
        find: async () => null,
        servers: () => servers,
      } as unknown as ConstructorParameters<typeof MarketBundlesService>[0])
    const service = make()
    const prepare = async (body: string, name = 'echo', review = false, fixedVersion?: string) => {
      const zip = new JSZip()
      const server = {
        type: 'node',
        entry_point: 'index.js',
        mcp_config: {
          command: 'node',
          args: fixedVersion ? ['-e', '0'] : ['${__dirname}/index.js'],
        },
      }
      const author = { name: 'Bea' }
      const about = { name, version: fixedVersion ?? '1.0.0', description: 'Echo.', author }
      zip.file('manifest.json', JSON.stringify({ manifest_version: '0.3', ...about, server }))
      zip.file('index.js', body)
      const file = path.join(root, 'echo.mcpb')
      await writeFile(file, await zip.generateAsync({ type: 'nodebuffer' }))
      return service.prepareLocal(file, review)
    }
    const install = async (body: string, name = 'echo') =>
      service.commit((await prepare(body, name)).token!, {})
    return { servers, service, install, make, prepare }
  }

  it.each(['manual', 'registry'] as const)(
    'keeps a local bundle sent as %s private until uninstall',
    async (source) => {
      const { servers, service, install } = localBundle()
      const { id, spec, title, version } = await install('one')
      if (spec.type !== 'stdio') throw new Error('Missing local program')
      const program = spec.args[0]!
      expect(await readdir(service.root)).toEqual([id.replace(':', '-')])
      const server: MarketServer = {
        id,
        name: 'echo',
        spec,
        title,
        source,
        version,
        agents: 'all',
        on: true,
      }
      const edit = (mcpEdit: unknown) => validateSettingsPatch({ marketplace: { mcpEdit } })
      const kept = mergeSettings(DEFAULT_SETTINGS, edit({ put: [server] }))
      expect(kept.marketplace.mcp).toMatchObject([{ id, source: 'manual' }])
      const count = vi.fn()
      new NamedCounts(count).libraryChanged(DEFAULT_SETTINGS.marketplace, kept.marketplace)
      expect(count).not.toHaveBeenCalled()
      servers.push(...kept.marketplace.mcp)
      await service.sweep()
      const off = mergeSettings(kept, edit({ put: [{ ...servers[0], on: false }] }))
      servers.splice(0, 1, ...off.marketplace.mcp)
      await service.sweep()
      expect(await readFile(program, 'utf8')).toBe('one')
      const removed = mergeSettings(off, edit({ remove: [id] }))
      servers.splice(0, 1, ...removed.marketplace.mcp)
      await service.sweep()
      await expect(readdir(path.dirname(program))).rejects.toMatchObject({ code: 'ENOENT' })
      await service.flush()
    },
  )

  it('merges a bundle upgrade with the latest restrictions without freezing ordinary edits', async () => {
    const { install, service } = localBundle()
    const { id, spec, version, title } = await install('one')
    if (spec.type !== 'stdio') throw new Error('Missing local program')
    const put = (server: MarketServer) =>
      validateSettingsPatch({ marketplace: { mcpEdit: { put: [server] } } })
    const first: MarketServer = {
      id,
      spec,
      version,
      title,
      name: 'echo',
      source: 'manual',
      agents: 'all',
      on: true,
    }
    const installed = mergeSettings(DEFAULT_SETTINGS, put(first))
    const restricted: MarketServer = {
      ...first,
      name: 'private-echo',
      on: false,
      agents: ['codex'],
      projects: { mode: 'only', paths: [root] },
      toolsOff: ['erase'],
      terminal: false,
      run: { mode: 'folder', idleMinutes: 42 },
    }
    const changedElsewhere = mergeSettings(installed, put(restricted))
    const upgrade = {
      title: 'New Echo',
      version: '2.0.0',
      spec: { ...spec, args: ['new.js'] },
    }
    for (const contents of [first, { ...first, ...upgrade }]) {
      const item: MarketServer = { ...contents, source: 'registry' }
      // iOS 0.2.14-17 sent a whole list. 0.2.18 and later can send a put.
      for (const patch of [validateSettingsPatch({ marketplace: { mcp: [item] } }), put(item)]) {
        const result = mergeSettings(changedElsewhere, patch)
        const { title, version, spec } = contents
        expect(result.marketplace.mcp).toEqual([{ ...restricted, title, version, spec }])
      }
    }
    const result = mergeSettings(
      changedElsewhere,
      put({ ...first, ...upgrade, source: 'registry' }),
    )
    const enabled = mergeSettings(result, put({ ...restricted, ...upgrade, on: true }))
    expect(enabled.marketplace.mcp).toEqual([{ ...restricted, ...upgrade, on: true }])
    await service.sweep()
    await service.flush()
  })

  it('applies only the local install from a stale whole list and keeps newer servers', async () => {
    const { install, servers, service } = localBundle()
    const bundle = async (name: string): Promise<MarketServer> => {
      const { id, spec, title, version } = await install(name, name)
      return { id, spec, name, title, version, source: 'manual', agents: 'all', on: true }
    }
    const a = await bundle('alpha')
    const b = await bundle('beta')
    servers.push(a, b)
    const c = await bundle('gamma')
    if (c.spec.type !== 'stdio') throw new Error('Missing local program')
    const program = c.spec.args[0]!
    const whole = (mcp: MarketServer[]) => validateSettingsPatch({ marketplace: { mcp } })
    const first = mergeSettings(DEFAULT_SETTINGS, whole([a, b]))
    const restricted = { ...b, on: false, projects: { mode: 'only' as const, paths: [root] } }
    for (const current of [
      [a, restricted, c],
      [a, c],
    ]) {
      const latest = mergeSettings(first, whole(current))
      for (const version of [a.version, '2.0.0']) {
        const item: MarketServer = { ...a, version, source: 'registry' }
        const delta = validateSettingsPatch({ marketplace: { mcpEdit: { put: [item] } } })
        for (const patch of [whole([b, item]), delta]) {
          const result = mergeSettings(latest, patch)
          expect(result.marketplace.mcp).toEqual([{ ...a, version }, ...current.slice(1)])
          servers.splice(0, servers.length, ...result.marketplace.mcp)
          await service.sweep()
          expect(await readFile(program, 'utf8')).toBe('gamma')
          expect(mergeSettings(result, whole([a])).marketplace.mcp).toEqual([a])
        }
      }
    }
    await service.flush()
  })

  it('saves a manual command edit and run options in the same settings update', async () => {
    const { install, service } = localBundle()
    const { id, spec, title, version } = await install('one')
    if (spec.type !== 'stdio') throw new Error('Missing local program')
    const put = (server: MarketServer) =>
      validateSettingsPatch({ marketplace: { mcpEdit: { put: [server] } } })
    const before: MarketServer = {
      id,
      name: 'echo',
      title,
      version,
      spec,
      source: 'manual',
      agents: 'all',
      on: true,
      run: { mode: 'all', startSeconds: 30 },
    }
    const installed = mergeSettings(DEFAULT_SETTINGS, put(before))
    const edited: MarketServer = {
      ...before,
      spec: { ...spec, args: [...spec.args, '--quiet'] },
      run: { mode: 'session', startSeconds: 60 },
    }
    expect(mergeSettings(installed, put(edited)).marketplace.mcp).toEqual([edited])
    await service.flush()
  })

  it('accepts leading punctuation in names but rejects bad ids and sources', async () => {
    const { install, service } = localBundle()
    const { id, title, version, spec } = await install('one', '._echo')
    const put = (id: string, source: string) =>
      validateSettingsPatch({
        marketplace: {
          mcp: [{ id, name: 'echo', spec, title, version, source, agents: 'all', on: true }],
        },
      })
    expect(() => put(id, 'manual')).not.toThrow()
    expect(() => put(id, 'kettu')).toThrow()
    for (const suffix of ['', 'A', '.echo', '../echo', 'echo/a', 'a'.repeat(65)]) {
      for (const source of ['manual', 'registry']) {
        expect(() => put('local-mcpb:' + suffix, source)).toThrow()
      }
    }
    await service.sweep()
    await service.flush()
  })

  it('waits for registration when a reviewed bundle runs a fixed command', async () => {
    const { servers, service, prepare } = localBundle()
    const fixed = (body: string, version: string, review = true) =>
      prepare(body, 'echo', review, version)
    const one = await fixed('original', '1.0.0', false)
    const { id, title, spec, version } = await service.commit(one.token!, {})
    const original: MarketServer = {
      id,
      name: 'echo',
      title,
      spec,
      version,
      source: 'manual',
      agents: 'all',
      on: true,
    }
    servers.push(original)
    const read = async () => {
      await service.sweep()
      await service.flush()
      return (await bundlesFile(root, () => {}).load()).servers[id]!
    }
    const before = await read()
    const entry = path.join(before.dir, 'index.js')
    const unchanged = async () => {
      expect(await read()).toEqual(before)
      expect(servers).toEqual([original])
      expect(await readFile(entry, 'utf8')).toBe('original')
    }
    const cancelled = await fixed('cancelled', '2.0.0')
    await service.cancel(cancelled.token!)
    await unchanged()
    for (const body of ['same version', 'closed', 'refused']) {
      const plan = await fixed(body, body === 'same version' ? '1.0.0' : '2.0.0')
      const committed = await service.commit(plan.token!, {})
      expect(committed.spec).toEqual(spec)
      if (body === 'closed') await service.cancel(plan.token!)
      await unchanged()
    }
    const plan = await fixed('accepted', '2.0.0')
    const made = await service.commit(plan.token!, {})
    await unchanged()
    servers[0] = { ...original, version: made.version, title: 'Different' }
    expect(await read()).toEqual(before)
    const settings = mergeSettings(DEFAULT_SETTINGS, { marketplace: { mcp: [original] } })
    const put = [
      {
        ...original,
        title: made.title,
        spec: made.spec,
        version: made.version,
        source: 'registry',
      },
    ]
    const patch = validateSettingsPatch({ marketplace: { mcpEdit: { put } } })
    servers[0] = mergeSettings(settings, patch).marketplace.mcp[0]!
    const after = await read()
    expect(after.version).toBe('2.0.0')
    expect(await readFile(path.join(after.dir, 'index.js'), 'utf8')).toBe('accepted')
    await expect(readFile(entry)).rejects.toMatchObject({ code: 'ENOENT' })
  })

  it('keeps the original bundle and record until a reviewed replacement is registered', async () => {
    const { servers, service, install, prepare } = localBundle()
    const { id, spec, title, version } = await install('original')
    if (spec.type !== 'stdio') throw new Error('Missing local program')
    const original: MarketServer = {
      id,
      name: 'echo',
      title,
      version,
      spec,
      source: 'manual',
      agents: 'all',
      on: false,
    }
    servers.push(original)
    const record = async () => {
      await service.sweep()
      await service.flush()
      return (await bundlesFile(root, () => {}).load()).servers[id]
    }
    const before = await record()
    const cancelled = await prepare('cancelled', 'echo', true)
    expect(cancelled).toMatchObject({ serverId: id, replaces: title })
    await service.cancel(cancelled.token!)
    expect(await record()).toEqual(before)
    const stale = await prepare('stale', 'echo', true)
    servers[0] = { ...original, on: true }
    await expect(service.commit(stale.token!, {})).rejects.toThrow()
    await service.cancel(stale.token!)
    expect(await record()).toEqual(before)
    const plan = await prepare('replacement', 'echo', true)
    const made = await service.commit(plan.token!, {})
    if (made.spec.type !== 'stdio') throw new Error('Missing local program')
    expect(await readFile(spec.args[0]!, 'utf8')).toBe('original')
    expect(await readFile(made.spec.args[0]!, 'utf8')).toBe('replacement')
    // Registration refused or delayed: the old settings and record still agree.
    expect(await record()).toEqual(before)
    expect(servers[0]).toEqual({ ...original, on: true })
    servers[0] = { ...servers[0]!, spec: made.spec }
    expect((await record())?.dir).toBe(path.dirname(made.spec.args[0]!))
    expect(await readFile(made.spec.args[0]!, 'utf8')).toBe('replacement')
  })

  it('keeps an MCP bundle whose reinstall fails, and finds it after a crash', async () => {
    const { servers, make, service, install } = localBundle()
    const added = await install('one')
    const spec = added.spec as Extract<MarketServer['spec'], { type: 'stdio' }>
    const program = spec.args[0]!
    servers.push({ id: added.id, spec } as MarketServer)
    const target = path.dirname(program)

    refuse.when = onlyNew(target)
    await expect(install('two')).rejects.toThrow('EPERM')
    expect(await readFile(program, 'utf8')).toBe('one')
    refuse.when = (_, to) => to === target
    await expect(install('two')).rejects.toThrow('kept at')
    await service.flush()

    refuse.when = () => false
    await make().sweep()
    expect(await readFile(program, 'utf8')).toBe('one')
    expect(await readdir(path.dirname(target))).toEqual(['1.0.0'])
    await service.sweep()
    await install('two')
    expect(await readFile(program, 'utf8')).toBe('two')
    expect(await readdir(path.dirname(target))).toEqual(['1.0.0'])
  })

  it('keeps the changes to a theme when a sync of them fails, and finds them later', async () => {
    const dir = path.join(root, 'themes')
    const tweaksDir = path.join(root, 'theme-tweaks')
    const sourcesFile = path.join(root, 'theme-sources.json')
    const pluginFile = path.join(root, 'plugin-themes.json')
    const store = new ThemeStore(
      await readThemeFolder(dir),
      await readThemeSources(sourcesFile),
      await readPluginThemes(pluginFile),
      BUILTIN_THEME_ID,
      { dir, tweaksDir, sourcesFile, pluginFile, select: () => {}, changed: () => {} },
    )
    const themeId = BUILTIN_THEME_ID
    const apply = (cssText: string) =>
      store.applySyncedThemeTweak({ kind: 'tweak', themeId, tweak: emptyThemeTweak(), cssText })
    const css = async () => (await readThemeTweaksFolder(tweaksDir)).get(themeId)?.cssText
    expect(await apply('.a { color: red; }')).toEqual({ applied: true })
    const first = await css()
    expect(first).toContain('red')

    refuse.when = onlyNew(path.join(tweaksDir, themeId))
    await expect(apply('.a { color: blue; }')).rejects.toThrow('EPERM')
    expect(await css()).toBe(first)
    refuse.when = (_, to) => to === path.join(tweaksDir, themeId)
    await expect(apply('.a { color: blue; }')).rejects.toThrow('kept at')
    refuse.when = () => false
    expect(await css()).toBe(first)
    expect(await readdir(tweaksDir)).toEqual([themeId])

    await folder(replacedPath(path.join(dir, 'made-up')), 'theme')
    await readThemeFolder(dir)
    expect(await readdir(dir)).toEqual(['made-up'])
  })
})
