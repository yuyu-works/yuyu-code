import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { KETTU_VERSION } from '@shared/yuyu/kettu-version'
import { checkReload } from '../../plugin-host/testing/host'
import type { PluginPackage } from '../plugins/package'
import { PluginsService, reviewPackageChange } from '../plugins/service'
import { emptyPluginsFile } from '../plugins/store'
import { KitError } from './compiler'
import { writeBundle } from './package'

/** Only the checked bundle goes into the app's installer, with disposable settings and no account. */
export async function localInstall(app = '0.0.0') {
  const home = await mkdtemp(join(tmpdir(), 'plugin-dev-'))
  const dir = join(home, 'project')
  const source = { kind: 'local', path: join(dir, 'bundle') } as const
  const unavailable = async (): Promise<never> => {
    throw new KitError('Unavailable offline.')
  }
  let state = emptyPluginsFile()
  let id: string | undefined
  const service = new PluginsService({
    userDataPath: home,
    appVersion: { kettu: KETTU_VERSION, app, profiles: true },
    file: {
      load: async () => structuredClone(state),
      save: (value) => void (state = structuredClone(value)),
      flush: async () => {},
    },
    settings: async () => ({ skills: [], servers: [] }),
    editSettings: async () => {},
    keepSkill: unavailable,
    workflows: { install: unavailable, remove: async () => {}, changed: () => {} },
    kettu: unavailable,
    listing: unavailable,
    fetch: unavailable,
    changed: () => {},
    log: () => {},
  })
  return {
    async install(pkg: PluginPackage) {
      if (id) await rm(dir, { recursive: true, force: true })
      await writeBundle(dir, pkg.files)
      if (id) {
        await service.reload(id)
      } else {
        const plan = await service.inspect(source, true, ['access'])
        if (plan.blocked) throw new KitError('Check platform and capability requirements.')
        id = (await service.install(plan.token)).id
      }
    },
    preflight(previous: PluginPackage, next: PluginPackage) {
      try {
        checkReload(previous.manifest, next.manifest)
        if (!reviewPackageChange(source, previous.contents, next.contents)) return
      } catch {
        // Use the same guidance for all changes that need consent.
      }
      throw new KitError('Review permissions with check and restart dev.')
    },
    close: () => rm(home, { recursive: true, force: true }),
  }
}
