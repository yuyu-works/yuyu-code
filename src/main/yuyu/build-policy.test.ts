import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, matchesGlob } from 'node:path'
import { pathToFileURL } from 'node:url'
import { loadConfigFromFile } from 'electron-vite'
import { build } from 'vite'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { parse } from 'yaml'
import { updatePreferenceAccess } from '@shared/yuyu/update-preferences'

const root = process.cwd()
const key = 'MAIN_VITE_UPDATE_MODE'
let dir: string

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'update-policy-'))
  process.chdir(dir)
  vi.stubEnv(key, undefined)
  writeFileSync('package.json', JSON.stringify({ version: '1.2.3' }))
})

afterEach(() => {
  vi.unstubAllEnvs()
  process.chdir(root)
  rmSync(dir, { recursive: true, force: true })
})

it('keeps the default Package build unset and restricts overrides to Mac runners before checkout', () => {
  const workflow = parse(readFileSync(join(root, '.github/workflows/package.yml'), 'utf8'))
  expect(workflow.on.workflow_dispatch.inputs.updates).toMatchObject({
    type: 'choice',
    default: 'default',
    options: ['default', 'off', 'install'],
  })
  const steps = workflow.jobs.package.steps as {
    run?: string
    if?: string
    env?: Record<string, string>
  }[]
  expect(steps[0]?.if).toContain("inputs.updates != 'default'")
  expect(steps[0]?.if).toContain("!startsWith(inputs.target, 'mac-')")
  expect(steps[0]?.run).toContain('exit 1')
  const compile = steps.filter((s) => s.run === 'pnpm build:only')
  expect(compile).toHaveLength(2)
  expect(compile[0]?.if).toBe("inputs.updates == 'default'")
  expect(compile[0]?.env).not.toHaveProperty(key)
  expect(compile[1]?.if).toBe("inputs.updates != 'default'")
  expect(compile[1]?.env?.[key]).toBe('${{ inputs.updates }}')
})

async function config() {
  return (
    await loadConfigFromFile(
      { command: 'build', mode: 'production' },
      join(root, 'electron.vite.config.ts'),
      root,
      'silent',
    )
  ).config
}

it.each(['OFF', '', 'false', ' off', 'off ', 'unknown'])(
  'refuses the explicit value %j before compilation',
  async (value) => {
    vi.stubEnv(key, value)
    await expect(config()).rejects.toThrow(`${key}=${JSON.stringify(value)}`)
  },
)

it.each([
  ['.env', key + '=off'],
  ['.env.production.local', '\uFEFF' + key + '=off'],
  ['.env.production.local', '\uFEFF' + key + '=OFF'],
  ['.env.local', '  ' + key + ' = install '],
  ['.env.production', 'OTHER="line 1\n' + key + '=off\nline 3"'],
  ['.env.example', '# ' + key],
  ['.ENV.local', key + '=off'],
])('refuses %s containing %j even if the assignment would be ignored', async (file, value) => {
  writeFileSync(file, value)
  await expect(config()).rejects.toThrow(/MAIN_VITE_UPDATE_MODE.*process environment/)
})

it('rejects UTF-16 env text with a byte order mark', async () => {
  writeFileSync('.env', '\uFEFF' + key + '=off', 'utf16le')
  await expect(config()).rejects.toThrow(/MAIN_VITE_UPDATE_MODE.*process environment/)
})

it('does not allow an explicit process value to mask a forbidden env file', async () => {
  vi.stubEnv(key, 'install')
  writeFileSync('.env', key + '=link')
  await expect(config()).rejects.toThrow(/MAIN_VITE_UPDATE_MODE.*process environment/)
})

it('keeps the shared download source available when the build disables app releases', () => {
  const host = { updatable: true, statusKind: 'off' } as const
  expect(updatePreferenceAccess({ ...host, disabledByBuild: true })).toEqual({
    source: true,
    releases: false,
  })
  expect(updatePreferenceAccess({ ...host, disabledByBuild: false })).toEqual({
    source: false,
    releases: false,
  })
})

it.each([undefined, 'install', 'link', 'off'])(
  'records the compiled mode for %s and exposes a matching desktop capability',
  async (override) => {
    vi.stubEnv(key, override)
    writeFileSync('.env', 'OTHER=unrelated')
    if (override === 'off' && process.platform !== 'darwin') {
      await expect(config()).rejects.toThrow(/MAIN_VITE_UPDATE_MODE=.*Mac/)
      return
    }
    const expected = override ?? (process.platform === 'darwin' ? 'link' : 'install')
    const { main, renderer } = await config()
    writeFileSync(
      'probe.ts',
      `import { updateMode } from ${JSON.stringify(join(root, 'src/main/update-state.ts'))}
      import { appUpdatesDisabled } from ${JSON.stringify(join(root, 'src/main/yuyu/update-policy.ts'))}
      export const result = appUpdatesDisabled() ? 'off' : updateMode(process.platform, import.meta.env.MAIN_VITE_UPDATE_MODE)`,
    )
    await build({
      configFile: false,
      logLevel: 'silent',
      envPrefix: 'MAIN_VITE_',
      // The fixture has no app dependencies whose licenses need bundling.
      plugins: main?.plugins?.filter(
        (plugin) =>
          !(
            plugin &&
            typeof plugin === 'object' &&
            'name' in plugin &&
            plugin.name === 'yuyu:third-party-notices'
          ),
      ),
      define: main?.define,
      resolve: { alias: { '@shared': join(root, 'src/shared') } },
      build: {
        outDir: join(dir, 'out/main'),
        lib: { entry: join(dir, 'probe.ts'), formats: ['es'], fileName: () => 'probe.mjs' },
      },
    })
    vi.stubEnv(key, expected === 'install' ? 'link' : 'install')
    const { result } = await import(pathToFileURL(join(dir, 'out/main/probe.mjs')).href)
    expect(result).toBe(expected)
    const metadata = 'out/main/build-info.json'
    expect(JSON.parse(readFileSync(metadata, 'utf8'))).toEqual({
      version: '1.2.3',
      commit: null,
      updateMode: result,
    })
    const { mac, asarUnpack } = parse(readFileSync(join(root, 'electron-builder.yml'), 'utf8'))
    expect(mac.files).toContain('out/**/*')
    expect(
      mac.files.some(
        (glob: string) => glob.startsWith('!') && matchesGlob(metadata, glob.slice(1)),
      ),
    ).toBe(false)
    expect(asarUnpack.some((glob: string) => matchesGlob(metadata, glob))).toBe(false)
    expect(renderer?.define?.['import.meta.env.YUYU_UPDATES_DISABLED_BY_BUILD']).toBe(
      expected === 'off',
    )
  },
)
