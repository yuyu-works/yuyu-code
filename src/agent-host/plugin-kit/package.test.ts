import { link, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { pluginCapabilities } from '@shared/plugin-platform'
import { PluginTestHost } from '../../plugin-host/testing/host'
import { localInstall } from './install'
import { prepare, writeBundle } from './package'
import { checkAppearance } from './replay'

const api = resolve('packages/plugin-api')
const dirs: string[] = []
afterEach(async () => {
  for (const dir of dirs.splice(0)) await rm(dir, { recursive: true, force: true })
})

async function project(script = './sh.kettu/main.js') {
  const dir = await mkdtemp(join(tmpdir(), 'plugin-pack-'))
  dirs.push(dir)
  const manifest = {
    $schema: 'https://agent-plugins.org/schemas/1.1.0/plugin.schema.json',
    name: 'fixture',
    version: '1.0.0',
    extensions: {
      'sh.kettu': { format: 1, script, api: 1 },
      'com.anzhiyu.yuyucode': { platform: 2, requires: ['yuyu.manifest@1'], app: '>=0.3.0' },
    },
  }
  await writeFile(join(dir, 'plugin.json'), JSON.stringify(manifest))
  await writeFile(join(dir, 'LICENSE'), 'MIT')
  await mkdir(join(dir, 'sh.kettu'))
  return dir
}

it('packs only the checked script, manifest and license, never local state or tests', async () => {
  const dir = await project()
  await writeFile(join(dir, 'main.ts'), 'const offline: boolean = true')
  await writeFile(join(dir, 'sh.kettu/main.js'), 'stale')
  await writeFile(join(dir, '.env'), 'private')
  await writeFile(join(dir, 'tests.json'), 'private')
  const prepared = await prepare(dir, api)
  expect(prepared.files.map((file) => file.path).sort()).toEqual([
    'LICENSE',
    'plugin.json',
    'sh.kettu/main.js',
  ])
  expect(prepared.source).toContain('offline')
})

it('does not overwrite an existing output directory', async () => {
  const dir = await project()
  await writeFile(join(dir, 'main.js'), 'true')
  const destination = join(dir, 'packed')
  await mkdir(destination)
  await writeFile(join(destination, 'plugin.json'), 'old')
  await expect(writeBundle(destination, [])).rejects.toThrow()
  expect(await readFile(join(destination, 'plugin.json'), 'utf8')).toBe('old')
})

it('cannot name local state as the script', async () => {
  const dir = await project('./state.js')
  await writeFile(join(dir, 'state.js'), 'true')
  await writeFile(join(dir, 'main.js'), 'true')
  await expect(prepare(dir, api)).rejects.toThrow(/script/)
})

it('refuses hard links to local files', async () => {
  const dir = await project()
  await writeFile(join(dir, 'state.js'), 'true')
  const other = await project()
  await writeFile(join(other, 'sh.kettu/main.js'), 'stale')
  await link(join(dir, 'state.js'), join(other, 'main.js'))
  await expect(prepare(other, api)).rejects.toThrow(/main.js/)
})

it('refuses external code before building', async () => {
  const dir = await project()
  await writeFile(join(dir, 'sh.kettu/main.js'), 'stale')
  await writeFile(join(dir, 'main.ts'), 'import "./outside"')
  await expect(prepare(dir, api)).rejects.toThrow(/main.ts/)
})

it('refuses an unexpanded minimum version', async () => {
  const dir = await project()
  await writeFile(join(dir, 'sh.kettu/main.js'), 'stale')
  await writeFile(join(dir, 'main.js'), 'true')
  const path = join(dir, 'plugin.json')
  await writeFile(path, (await readFile(path, 'utf8')).replace('0.3.0', 'MIN_APP'))
  await expect(prepare(dir, api)).rejects.toThrow(/MIN_APP/)
})

it('refuses view styling, unknown icons and images with no accessible name', () => {
  for (const field of [{ style: {} }, { icon: 'unsupported' }, { image: 'local' }]) {
    expect(() => checkAppearance({ rows: [field] })).toThrow(/view/)
  }
})

it('a script-only reload cannot inherit high-risk approval', async () => {
  const dir = await project()
  const path = join(dir, 'plugin.json')
  const manifest = JSON.parse(await readFile(path, 'utf8'))
  manifest.extensions['sh.kettu'].permissions = ['sessions.start']
  await writeFile(path, JSON.stringify(manifest))
  await writeFile(join(dir, 'main.js'), 'true')
  const projectHost = await localInstall()
  try {
    await projectHost.install(await prepare(dir, api))
    await writeFile(join(dir, 'main.js'), 'false')
    await expect(projectHost.install(await prepare(dir, api))).rejects.toThrow(/review/i)
  } finally {
    await projectHost.close()
  }
})

it('reports the manifest section without echoing a supplied field name', async () => {
  const dir = await project()
  await writeFile(join(dir, 'main.js'), 'true')
  const path = join(dir, 'plugin.json')
  const raw = JSON.parse(await readFile(path, 'utf8'))
  raw.extensions['com.anzhiyu.yuyucode'].settings = [{ NEVER_PRINT_VALUE: true }]
  await writeFile(path, JSON.stringify(raw))
  await expect(prepare(dir, api)).rejects.toThrow(
    'plugin.json: check settings. Use the bundled schema and declarations.',
  )
})

it('includes the TypeScript diagnostic message on type errors', async () => {
  const dir = await project()
  await writeFile(join(dir, 'main.ts'), "const count: number = 'bad'")
  await expect(prepare(dir, api)).rejects.toThrow(
    "main.ts:1:7 TS2322: Type 'string' is not assignable to type 'number'.",
  )
})

it('reports the same offline capability list in cli.ts as the offline test host yuyu.api.info', async () => {
  const cliSource = await readFile(resolve('src/agent-host/plugin-kit/cli.ts'), 'utf8')
  expect(cliSource).toContain('capabilities: pluginCapabilities(true)')
  expect(cliSource).not.toContain('PLUGIN_CAPABILITIES')

  const dir = await project()
  await writeFile(join(dir, 'main.js'), "exports.info = () => kettu.call('yuyu.api.info')")
  const prepared = await prepare(dir, api)
  const testHost = new PluginTestHost({ host: true })
  try {
    await testHost.reload(prepared.manifest, prepared.source)
    const info = (await testHost.call('info')) as { capabilities: string[] }
    expect(info.capabilities).toEqual(pluginCapabilities(true))
  } finally {
    await testHost.close()
  }
})

it('resolves types imported from files.d.ts when compiling TypeScript scripts', async () => {
  const okDir = await project()
  await writeFile(
    join(okDir, 'main.ts'),
    "async function run() { const res = await kettu.call('network.download', 'https://example.com', { timeoutMs: 5000 }); return res.file?.handle ?? res.body }",
  )
  await expect(prepare(okDir, api)).resolves.toMatchObject({
    source: expect.stringContaining('network.download'),
  })

  const badDir = await project()
  await writeFile(
    join(badDir, 'main.ts'),
    "async function run() { const res = await kettu.call('network.download', 'https://example.com'); return res.notARealField }",
  )
  await expect(prepare(badDir, api)).rejects.toThrow(/TS2339/)
})
