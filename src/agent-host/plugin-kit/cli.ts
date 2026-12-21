// Runs from the standalone Node bundle. The project supplies data and a QuickJS script only.
import { createHash } from 'node:crypto'
import { watch } from 'node:fs'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { basename, join, resolve } from 'node:path'
import { parseArgs } from 'node:util'
import { pluginCapabilities } from '@shared/plugin-platform'
import { PLUGIN_NAME } from '@shared/plugins'
import { PluginTestHost, type TestFixtures } from '../../plugin-host/testing/host'
import type { PluginManifest } from '../plugins/manifest'
import { manifestSha256, packageSha256 } from '../plugins/market-review'
import { KitError } from './compiler'
import { localInstall } from './install'
import { prepare, writeBundle } from './package'
import { preview, replay } from './replay'

const api = join(__dirname, 'api')
const template = join(__dirname, 'template')
const json = (data: unknown) => JSON.stringify(data, null, 2) + '\n'

async function create(dir: string, lang: string) {
  const name = basename(dir)
  if (!PLUGIN_NAME.test(name) || !['js', 'ts'].includes(lang))
    throw new KitError('Use a short lowercase plugin name and --lang js or ts.')
  const source = JSON.parse(await readFile(join(template, 'plugin.json'), 'utf8'))
  const contract = await readFile(join(api, 'contract.json'))
  await mkdir(dir)
  const add = (file: string, bytes: Buffer | string) =>
    writeFile(join(dir, file), bytes, { flag: 'wx' })
  await add('plugin.json', json({ ...source, name }))
  await add('main.' + lang, await readFile(join(template, 'main.js')))
  await add('tests.json', await readFile(join(template, 'tests.json')))
  await add('LICENSE', await readFile(join(api, 'LICENSE')))
  await add(
    'README.md',
    '# ' +
      name +
      '\n\nAPI contract SHA-256 ' +
      createHash('sha256').update(contract).digest('hex') +
      '\n\n' +
      (await readFile(join(api, 'kit.md'), 'utf8')),
  )
}

function permissions({ kettu, platform }: PluginManifest) {
  return {
    required: [...(kettu?.permissions ?? []), ...(platform?.permissions ?? [])],
    optional: platform?.optionalPermissions ?? [],
  }
}

function explain(error: unknown) {
  if (error instanceof KitError) return error.message
  if (error && typeof error === 'object' && 'code' in error && error.code === 'EEXIST')
    return 'Choose a new output directory.'
  return 'Check the project files, manifest declarations, script and view responses.'
}

async function watchChanges(dir: string, reload: () => Promise<void>) {
  let queue = Promise.resolve()
  let timer: NodeJS.Timeout | undefined
  const watcher = watch(dir, (_event, name) => {
    if (name && !['main.ts', 'main.js', 'plugin.json', 'LICENSE'].includes(name)) return
    clearTimeout(timer)
    timer = setTimeout(() => {
      queue = queue.then(reload).catch((e) => console.error('Reload refused. ' + explain(e)))
    }, 150)
  })
  try {
    await new Promise<void>((done, reject) => {
      process.once('SIGINT', () => done())
      process.once('SIGTERM', () => done())
      watcher.once('error', reject)
    })
  } finally {
    watcher.close()
    clearTimeout(timer)
    await queue
  }
}

async function main() {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      lang: { type: 'string', default: 'ts' },
      template: { type: 'string', default: 'image-studio' },
      host: { type: 'boolean' },
      watch: { type: 'boolean' },
      legacy: { type: 'boolean' },
      out: { type: 'string' },
      app: { type: 'string' },
      against: { type: 'string' },
      theme: { type: 'string', default: 'light' },
      locale: { type: 'string', default: 'en' },
    },
  })
  const [command, target] = positionals
  if (
    !command ||
    !['create', 'check', 'dev', 'test', 'pack'].includes(command) ||
    positionals.length > 2 ||
    (command === 'create' && !target) ||
    values.template !== 'image-studio'
  )
    throw new KitError('Usage: plugin.cjs create|check|dev|test|pack [directory]. See api/kit.md.')
  const dir = resolve(target ?? '.')
  if (command === 'create') return create(dir, values.lang)
  if (values.theme !== 'light' && values.theme !== 'dark')
    throw new KitError('Use --theme light or dark.')
  const fixtures: TestFixtures = {
    colorMode: values.theme,
    locale: values.locale,
    legacy: values.legacy,
  }
  const wasm = new Uint8Array(await readFile(join(__dirname, 'quickjs.wasm')))
  const pkg = await prepare(dir, api, values.app)
  if (command === 'test') return replay(dir, pkg, wasm, !!values.host)

  let host = new PluginTestHost({ host: true, wasm })
  const project = command === 'dev' ? await localInstall(values.app) : undefined
  try {
    await project?.install(pkg)
    const report = await preview(host, pkg, fixtures)
    const current = permissions(pkg.manifest)
    const before = values.against
      ? permissions((await prepare(resolve(values.against), api)).manifest)
      : undefined
    const inventory = {
      name: pkg.manifest.name,
      version: pkg.manifest.version,
      packageSha256: packageSha256(pkg.files),
      manifestSha256: manifestSha256(pkg.manifest),
      files: pkg.files.map(({ path, data }) => ({
        path,
        bytes: data.length,
        sha256: createHash('sha256').update(data).digest('hex'),
      })),
      permissions: current,
      ...(before && {
        added: current.required.filter((p) => !before.required.includes(p)),
        removed: before.required.filter((p) => !current.required.includes(p)),
        previousOptional: before.optional,
      }),
    }
    if (command === 'pack') {
      const out = values.out ? resolve(values.out) : join(dir, 'packed')
      await writeBundle(out, pkg.files)
      await writeFile(join(out, 'inventory.json'), json(inventory), { flag: 'wx' })
    }
    console.log(json({ ...inventory, ...report, capabilities: pluginCapabilities(false) }))
    if (project && values.watch) {
      await watchChanges(dir, async () => {
        const next = await prepare(dir, api, values.app)
        project.preflight(pkg, next)
        const candidate = await host.fork()
        try {
          const report = await preview(candidate, next, fixtures)
          await project.install(next)
          console.log(json({ reloaded: true, ...report }))
        } catch (error) {
          await candidate.close()
          throw error
        }
        const old = host
        host = candidate
        await old.close()
      })
    }
  } finally {
    await Promise.all([host.close(), project?.close()])
  }
}
main().catch((error) => {
  console.error(explain(error))
  process.exitCode = 1
})
