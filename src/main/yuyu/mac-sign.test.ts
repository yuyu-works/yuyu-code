import { execFileSync, spawn, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import {
  copyFileSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { createRequire } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import { afterEach, beforeAll, afterAll, describe, expect, it, vi } from 'vitest'
import { parse, stringify } from 'yaml'
import {
  buildDifferences,
  checkApp,
  checkCredentials,
  checkManifest,
  checkSignatures,
  downloadBuild,
  gatherRelease,
  identityFor,
  programsIn,
  redact,
} from '../../../tools/yuyu/mac-sign.mjs'

// The script that holds the release certificate decides what gets signed and what it prints. These
// run it on made-up apps with made-up identities; nothing here reaches a keychain, Apple or GitHub.

const ROOT = fileURLToPath(new URL('../../../', import.meta.url))
const VERSION = '1.2.3'
const SHA = '0123456789ABCDEF0123456789ABCDEF01234567'
const COMMIT = '89abcdef0123456789abcdef0123456789abcdef'
const PERSON = 'Jane-Anne Doe'
const IDENTITIES = `  1) ${SHA} "Developer ID Application: ${PERSON} (ABCDE12345)"
  2) ${'F'.repeat(40)} "Apple Development: jane@example.com (VWXYZ67890)"
     2 valid identities found
`
const CONFIG = { appId: 'com.anzhiyu.yuyucode', productName: 'Yuyu Code' }
const onMac = describe.runIf(process.platform === 'darwin')

const dirs: string[] = []
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

function tempDir(): string {
  const dir = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'yuyu-mac-sign-test-')))
  dirs.push(dir)
  return dir
}

function write(file: string, content: string | Buffer, mode = 0o644): void {
  mkdirSync(path.dirname(file), { recursive: true })
  writeFileSync(file, content, { mode })
}

const builderRequire = createRequire(
  createRequire(import.meta.url).resolve('electron-builder/package.json'),
)
const asar = createRequire(builderRequire.resolve('app-builder-lib/package.json'))(
  '@electron/asar',
) as {
  createPackage: (from: string, to: string) => Promise<void>
  extractFile: (file: string, name: string) => Buffer
}

interface Build {
  version?: string
  commit?: string | null
  updateMode?: string
}

/** An app.asar as a build writes it: for a release of COMMIT unless `build` says otherwise. */
async function makeAsar(file: string, build: Build | null): Promise<void> {
  const from = tempDir()
  write(path.join(from, 'package.json'), '{}')
  const info = { version: VERSION, commit: COMMIT, updateMode: 'install', ...build }
  if (build) write(path.join(from, 'out/main/build-info.json'), JSON.stringify(info))
  mkdirSync(path.dirname(file), { recursive: true })
  await asar.createPackage(from, file)
  // It resolves before the file is written out; package.json comes last in it.
  await vi.waitFor(() => expect(String(asar.extractFile(file, 'package.json'))).toBe('{}'), {
    timeout: 4_000,
  })
}

const digest = (file: string, algorithm: string, encoding: 'hex' | 'base64'): string =>
  createHash(algorithm).update(readFileSync(file)).digest(encoding)

describe('what it prints', () => {
  it('leaves out names, team ids, addresses and the home folder', () => {
    const text = redact(
      [
        'Authority=Developer ID Application: Someone Else (QWERT12345)',
        'origin=Developer ID Application: Someone Else (QWERT12345)',
        'TeamIdentifier=QWERT12345',
        '"teamId": "QWERT12345"',
        'error: The specified item "Developer ID Application: Someone Else (QWERT12345)" is missing',
        'Apple Development: someone@example.com (QWERT12345): ambiguous',
        'signed in as someone@example.com in /Users/someone/Library/Keychains',
      ].join('\n'),
    )
    expect(text).not.toMatch(/someone|QWERT12345/i)
    expect(text).toContain('in ~/Library/Keychains')
  })

  it('keeps what says nothing about a person', () => {
    const text = 'electron-builder 26.18.0 pnpm@10.11.1 file=/private/tmp/a.dmg exited with 1'
    expect(redact(text)).toBe(text)
  })
})

describe('the identity it signs with', () => {
  it('is none in a rehearsal, whatever the keychains hold', async () => {
    expect(await identityFor('-', () => Promise.resolve(IDENTITIES))).toEqual({ name: '-' })
  })

  it('is the Developer ID with that SHA-1 alone, whose name is never printed', async () => {
    const list = () => Promise.resolve(IDENTITIES)
    expect((await identityFor(SHA.toLowerCase(), list)).hash).toBe(SHA)
    expect(redact(`${PERSON} of ABCDE12345`)).toBe('[redacted] of [redacted]')
    await expect(identityFor('F'.repeat(40), list)).rejects.toThrow('no valid Developer ID')
    await expect(identityFor('0'.repeat(40), list)).rejects.toThrow('no valid Developer ID')
  })

  it('comes with no notarization credentials but the keychain profile', () => {
    const profile = { APPLE_KEYCHAIN_PROFILE: 'profile' }
    expect(() => checkCredentials(profile)).not.toThrow()
    expect(() => checkCredentials({})).toThrow('APPLE_KEYCHAIN_PROFILE')
    expect(() => checkCredentials({ APPLE_KEYCHAIN_PROFILE: ' ' })).toThrow('KEYCHAIN_PROFILE')
    for (const name of ['APPLE_ID', 'APPLE_TEAM_ID', 'APPLE_API_KEY', 'APPLE_KEYCHAIN', 'CSC_LINK'])
      expect(() => checkCredentials({ ...profile, [name]: 'left over' })).toThrow(name)
  })
})

describe('the links in an app', () => {
  function appWith(target: string, link = 'Contents/Resources/link'): string {
    const root = tempDir()
    write(path.join(root, 'outside/program'), 'outside')
    const app = path.join(root, 'Test.app')
    write(path.join(app, 'Contents/Resources/inside/file'), 'inside')
    symlinkSync(target, path.join(app, link))
    return app
  }

  it('may lead to what the app holds, as a framework has them', async () => {
    expect(await programsIn(appWith('inside'))).toEqual(new Set())
  })

  it.each([
    ['out of it', '../../../outside'],
    ['to a file out of it', '../../../outside/program'],
    ['to an absolute path', os.tmpdir()],
    ['to nothing', 'missing'],
    ['around itself', '..'],
  ])('may not lead %s', async (_where, target) => {
    await expect(programsIn(appWith(target))).rejects.toThrow('leads')
  })

  it('may not lead around in a circle of two', async () => {
    const app = appWith('../Other', 'Contents/Resources/inside/link')
    mkdirSync(path.join(app, 'Contents/Resources/Other'))
    symlinkSync('../inside', path.join(app, 'Contents/Resources/Other/back'))
    await expect(programsIn(app)).rejects.toThrow('leads')
  })

  it('may not stand for the app', async () => {
    const root = tempDir()
    write(path.join(root, 'outside/Contents/file'), 'outside')
    symlinkSync('outside', path.join(root, 'Test.app'))
    await expect(programsIn(path.join(root, 'Test.app'))).rejects.toThrow('not an app')
  })
})

it('prints usage and fails when invoked without arguments', () => {
  const script = path.join(ROOT, 'tools/yuyu/mac-sign.mjs')
  const { status, stderr } = spawnSync(process.execPath, [script], { encoding: 'utf8' })
  expect(status).toBe(1)
  expect(stderr).toContain('usage: node tools/yuyu/mac-sign.mjs')
})

describe('a run it takes a build from', () => {
  const run = {
    repository: { full_name: 'yuyu-works/yuyu-code' },
    head_repository: { full_name: 'yuyu-works/yuyu-code' },
    path: '.github/workflows/package.yml',
    event: 'workflow_dispatch',
    run_attempt: 1,
    head_branch: 'main',
    conclusion: 'success',
    head_sha: COMMIT,
  }
  const artifact = {
    id: 7,
    name: `yuyu-code-mac-arm64-${COMMIT.slice(0, 7)}`,
    expired: false,
    digest: `sha256:${createHash('sha256').update('the artifact').digest('hex')}`,
  }

  function download(
    found: object,
    artifacts: object[],
    bytes: string,
    totalCount: unknown = artifacts.length,
  ): { result: Promise<string>; asked: string[] } {
    const asked: string[] = []
    const api = async (route: string, file?: string): Promise<unknown> => {
      asked.push(route)
      if (file) return writeFileSync(file, bytes)
      return route.endsWith('/artifacts') ? { total_count: totalCount, artifacts } : found
    }
    const folder = path.join(tempDir(), 'download')
    const result = downloadBuild('42', { commit: COMMIT, version: '1.2.3', folder }, api)
    return { result, asked }
  }

  it.each([
    ['repository', { repository: { full_name: 'someone/yuyu-code' } }],
    ['source repository', { head_repository: { full_name: 'someone/yuyu-code' } }],
    ['workflow', { path: '.github/workflows/other.yml' }],
    ['trigger', { event: 'pull_request' }],
    ['branch', { head_branch: 'feat/other' }],
    ['result', { conclusion: 'failure' }],
    ['commit', { head_sha: `${COMMIT.slice(0, 7)}${'0'.repeat(33)}` }],
  ])('has the right %s', async (what, change) => {
    const { result, asked } = download({ ...run, ...change }, [artifact], 'the artifact')
    await expect(result).rejects.toThrow(`its ${what} is`)
    expect(asked).toHaveLength(1)
  })

  it.each([2, '1', undefined])(
    'refuses run_attempt %s before listing artifacts',
    async (attempt) => {
      const { result, asked } = download({ ...run, run_attempt: attempt }, [artifact], '')
      await expect(result).rejects.toThrow('run_attempt')
      expect(asked).toHaveLength(1)
    },
  )

  it.each([0, 2, 31, '1', null])('refuses total_count %s even on a page of one', async (count) => {
    const { result, asked } = download(run, [artifact], '', count)
    await expect(result).rejects.toThrow('total_count')
    expect(asked).toHaveLength(2)
  })

  it('has the one macOS package of that commit, not expired', async () => {
    for (const artifacts of [
      [],
      [artifact, artifact],
      [{ ...artifact, expired: true }],
      [{ ...artifact, name: 'yuyu-code-mac-arm64-0000000' }],
      [{ ...artifact, name: artifact.name.replace('mac', 'linux') }],
    ])
      await expect(download(run, artifacts, '', 1).result).rejects.toThrow('no one macOS package')
  })

  it('has the digest GitHub took of the upload', async () => {
    await expect(download(run, [artifact], 'another file').result).rejects.toThrow(
      'not the artifact the run uploaded',
    )
  })
})

describe('how a build updates', () => {
  const expected = { version: VERSION, commit: COMMIT, updateMode: 'install' }

  async function differences(build: Build | null): Promise<string[]> {
    const app = path.join(tempDir(), 'Test.app')
    await makeAsar(path.join(app, 'Contents/Resources/app.asar'), build)
    return buildDifferences(app, expected)
  }

  it('is what its build-info.json says', async () => {
    expect(await differences({})).toEqual([])
    expect(await differences({ updateMode: 'link' })).toEqual([
      'its updateMode is "link", not "install"',
    ])
    expect(await differences({ updateMode: 'off', version: '0.0.0' })).toEqual([
      'its version is "0.0.0", not "1.2.3"',
      'its updateMode is "off", not "install"',
    ])
    expect(await differences({ commit: null })).toEqual([`its commit is null, not "${COMMIT}"`])
    expect(await differences({ commit: COMMIT.slice(0, 7) })).toHaveLength(1)
  })

  it('is unknown without the file', async () => {
    expect(await differences(null)).toEqual([
      'it has no readable out/main/build-info.json to say how it was built',
    ])
  })
})

describe('latest-mac.yml', () => {
  /** A build of one architecture, as electron-builder leaves it. */
  function build(arch: string): string {
    const folder = tempDir()
    const names = [`Yuyu-Code-1.2.3-${arch}-mac.zip`, `Yuyu-Code-1.2.3-${arch}.dmg`]
    const files = names.map((url) => {
      const file = path.join(folder, url)
      write(file, `${url} of ${arch}`)
      write(`${file}.blockmap`, 'blocks')
      return { url, sha512: digest(file, 'sha512', 'base64'), size: readFileSync(file).length }
    })
    const top = { path: files[0]!.url, sha512: files[0]!.sha512 }
    const releaseDate = '2026-12-17T00:00:00.000Z'
    write(
      path.join(folder, 'latest-mac.yml'),
      stringify({ version: '1.2.3', files, ...top, releaseDate }),
    )
    return folder
  }

  it('lists the installers of both architectures once', async () => {
    const release = tempDir()
    await gatherRelease({ arm64: build('arm64'), x64: build('x64') }, release, '1.2.3')
    await checkManifest(release, '1.2.3', ['arm64', 'x64'])
    const manifest = parse(readFileSync(path.join(release, 'latest-mac.yml'), 'utf8'))
    expect(manifest.files.map(({ url }: { url: string }) => url)).toEqual([
      'Yuyu-Code-1.2.3-x64-mac.zip',
      'Yuyu-Code-1.2.3-arm64-mac.zip',
      'Yuyu-Code-1.2.3-x64.dmg',
      'Yuyu-Code-1.2.3-arm64.dmg',
    ])
    for (const { url, sha512 } of manifest.files)
      expect(sha512).toBe(digest(path.join(release, url), 'sha512', 'base64'))
    expect(manifest.sha512).toBe(manifest.files[0].sha512)
    const sums = readFileSync(path.join(release, 'SHA256SUMS'), 'utf8').trim().split('\n')
    expect(sums).toHaveLength(4)
  })

  it('is not made of builds that never update', async () => {
    const release = tempDir()
    await gatherRelease({ arm64: build('arm64') }, release, '1.2.3', false)
    expect(readdirSync(release).sort()).toEqual([
      'SHA256SUMS',
      'Yuyu-Code-1.2.3-arm64-mac.zip',
      'Yuyu-Code-1.2.3-arm64.dmg',
    ])
  })

  it.each([
    ['the top-level sha512', { sha512: 'wrong' }],
    ['the top-level path', { path: 'Yuyu-Code-1.2.3-arm64.dmg' }],
    ['the version', { version: '1.2.4' }],
    ['a file left out', { files: [] }],
    ['a field nobody expects', { extra: true }],
    ['the release date', { releaseDate: 'today' }],
  ])('is refused for %s', async (_what, change) => {
    const folder = build('arm64')
    const file = path.join(folder, 'latest-mac.yml')
    await checkManifest(folder, '1.2.3', ['arm64'])
    writeFileSync(file, stringify({ ...parse(readFileSync(file, 'utf8')), ...change }))
    await expect(checkManifest(folder, '1.2.3', ['arm64'])).rejects.toThrow('latest-mac.yml')
  })
})

onMac('with the tools of macOS', () => {
  const MODULES = 'Contents/Resources/app.asar.unpacked/node_modules'
  const parts = (arch: string): string[] => [
    'Contents/PlugIns/YuyuDockTile.docktileplugin/Contents/MacOS/YuyuDockTile',
    'Contents/Resources/helpers/kettu-mcp-bridge',
    'Contents/Resources/helpers/kettu-browser-host',
    'Contents/Resources/helpers/kettu-ios-device',
    'Contents/Resources/helpers/kettu-ios-usb-capture',
    'Contents/Resources/cua-driver/cua-driver',
    'Contents/Resources/remote-desktop/yuyu-remote-desktop',
    'Contents/Resources/computer-window/computer-window',
    `${MODULES}/node-pty/build/Release/pty.node`,
    `${MODULES}/node-pty/build/Release/spawn-helper`,
    `${MODULES}/@node-datachannel/darwin-${arch}/node_datachannel.node`,
    // The app for Intel comes without serve-sim and has to pass all the same.
    ...(arch === 'arm64' ? [`${MODULES}/@expo/serve-sim/dist/native/serve-sim-native.node`] : []),
    'Contents/Resources/app.asar',
    'Contents/Resources/icon.icns',
    'Contents/Resources/helpers/scrcpy-server',
  ]
  let programs = ''
  beforeAll(() => {
    programs = mkdtempSync(path.join(os.tmpdir(), 'yuyu-mac-sign-programs-'))
    write(path.join(programs, 'main.c'), 'int main(void) { return 0; }\n')
    for (const [arch, name] of [
      ['arm64', 'arm64'],
      ['x64', 'x86_64'],
    ] as const) {
      const out = path.join(programs, arch)
      const source = path.join(programs, 'main.c')
      execFileSync('clang', ['-arch', name, '-o', out, source])
      execFileSync('clang', ['-arch', name, '-bundle', '-o', `${out}-bundle`, source])
    }
  })
  afterAll(() => rmSync(programs, { recursive: true, force: true }))

  function plist(values: Record<string, string>): string {
    const entries = Object.entries(values).map(([k, v]) => `<key>${k}</key><string>${v}</string>`)
    return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>${entries.join('')}</dict></plist>\n`
  }

  /** An app with every part a package ships, each a program that does nothing. */
  async function makeApp(folder: string, arch: string, build: Build = {}): Promise<string> {
    const app = path.join(folder, 'Yuyu Code.app')
    for (const part of ['Contents/MacOS/Yuyu Code', ...parts(arch)]) {
      mkdirSync(path.dirname(path.join(app, part)), { recursive: true })
      if (part.endsWith('/app.asar')) await makeAsar(path.join(app, part), build)
      else if (/\/(icon\.icns|scrcpy-server)$/.test(part)) write(path.join(app, part), 'data')
      else {
        // The plugin is loaded, not run, so codesign gives it no entitlements.
        const kind = part.endsWith('/YuyuDockTile') ? `${arch}-bundle` : arch
        copyFileSync(path.join(programs, kind), path.join(app, part))
      }
    }
    const plugin = path.join(app, 'Contents/PlugIns/YuyuDockTile.docktileplugin')
    write(
      path.join(plugin, 'Contents/Info.plist'),
      plist({
        CFBundleExecutable: 'YuyuDockTile',
        CFBundleIdentifier: 'com.anzhiyu.yuyucode.dock-tile-plugin',
        CFBundlePackageType: 'BNDL',
      }),
    )
    write(
      path.join(app, 'Contents/Info.plist'),
      plist({
        CFBundleExecutable: 'Yuyu Code',
        CFBundleIconFile: 'icon.icns',
        CFBundleIdentifier: CONFIG.appId,
        CFBundlePackageType: 'APPL',
        CFBundleShortVersionString: VERSION,
        CFBundleVersion: VERSION,
      }),
    )
    return app
  }

  async function makeDmg(folder: string, arch: string, build?: Build): Promise<string> {
    const source = path.join(folder, `source-${arch}`)
    const app = await makeApp(source, arch, build)
    // Give compression enough data to outweigh the filesystem metadata in this tiny app.
    write(
      path.join(app, 'Contents/Resources/sample.txt'),
      'Sample application data\n'.repeat(80000),
    )
    // As a browser's download has it, and everything copied from its dmg.
    const bridge = path.join(app, 'Contents/Resources/helpers/kettu-mcp-bridge')
    execFileSync('xattr', ['-w', 'com.apple.quarantine', '0081;0;Test;', bridge])
    const dmg = path.join(folder, `Yuyu-Code-${VERSION}-${arch}.dmg`)
    execFileSync('hdiutil', ['create', '-quiet', '-srcfolder', source, dmg])
    return dmg
  }

  it('refuses an app that lost any of its parts, or has one for another Mac', async () => {
    const folder = tempDir()
    for (const arch of ['arm64', 'x64']) {
      const app = await makeApp(path.join(folder, arch), arch)
      expect((await checkApp(app, CONFIG, VERSION)).arch).toBe(arch)
      for (const part of parts(arch)) {
        const file = path.join(app, part)
        const bytes = readFileSync(file)
        rmSync(file)
        await expect(checkApp(app, CONFIG, VERSION)).rejects.toThrow(part)
        writeFileSync(file, bytes)
      }
      const helper = path.join(app, 'Contents/Resources/helpers/kettu-mcp-bridge')
      copyFileSync(path.join(programs, arch === 'x64' ? 'arm64' : 'x64'), helper)
      await expect(checkApp(app, CONFIG, VERSION)).rejects.toThrow('kettu-mcp-bridge')
    }
  }, 30_000)

  it('checks the signature of every program, down to the helpers', async () => {
    const app = await makeApp(tempDir(), 'arm64')
    const found = (await checkApp(app, CONFIG, VERSION)).programs
    const sign = (file: string, entitlements?: string): unknown => {
      const flags = entitlements ? ['--entitlements', entitlements] : []
      return execFileSync('codesign', ['--force', '--sign', '-', ...flags, path.join(app, file)], {
        stdio: 'pipe',
      })
    }
    const right = path.join(ROOT, 'build/entitlements.mac.plist')
    const bridge = path.join(app, 'Contents/Resources/helpers/kettu-mcp-bridge')
    for (const part of found) if (!part.startsWith('Contents/MacOS')) sign(part)
    sign('Contents/PlugIns/YuyuDockTile.docktileplugin')
    sign('', right)
    await checkSignatures(app, found, { name: '-' })
    await expect(checkSignatures(app, found, { name: 'x', hash: SHA })).rejects.toThrow(
      'not signed with the identity asked for',
    )
    sign('')
    await expect(checkSignatures(app, found, { name: '-' })).rejects.toThrow('the entitlements')
    const wrong = path.join(path.dirname(app), 'wrong.plist')
    write(wrong, readFileSync(right, 'utf8').replace('<true/>', '<false/>'))
    sign('', right)
    sign('Contents/Resources/helpers/kettu-mcp-bridge', wrong)
    sign('', right)
    await expect(checkSignatures(app, found, { name: '-' })).rejects.toThrow('the entitlements')
    execFileSync('codesign', ['--remove-signature', bridge], { stdio: 'pipe' })
    sign('', right)
    await expect(checkSignatures(app, found, { name: '-' })).rejects.toThrow('kettu-mcp-bridge')
  })

  /** Stands in for GitHub, the keychain and Apple, and signs ad hoc where the identity would. */
  function makeStandIns(folder: string, dmgs: Record<string, string> = {}): string {
    const bin = path.join(folder, 'bin')
    const answers = path.join(folder, 'answers')
    const tool = (name: string, body: string): void =>
      write(path.join(bin, name), `#!/bin/sh\n${body}\n`, 0o755)
    Object.entries(dmgs).forEach(([arch, dmg], index) => {
      const id = `${index + 1}`
      const zip = path.join(answers, `${id}.zip`)
      mkdirSync(answers, { recursive: true })
      execFileSync('ditto', ['-c', '-k', dmg, zip])
      const repository = { full_name: 'yuyu-works/yuyu-code' }
      write(
        path.join(answers, `${id}.run`),
        JSON.stringify({
          repository,
          head_repository: repository,
          path: '.github/workflows/package.yml',
          event: 'workflow_dispatch',
          run_attempt: 1,
          head_branch: 'main',
          conclusion: 'success',
          head_sha: COMMIT,
        }),
      )
      const name = `yuyu-code-mac-${arch}-${COMMIT.slice(0, 7)}`
      const sha256 = `sha256:${digest(zip, 'sha256', 'hex')}`
      write(
        path.join(answers, `${id}.artifacts`),
        JSON.stringify({
          total_count: 1,
          artifacts: [{ id: index + 1, name, expired: false, digest: sha256 }],
        }),
      )
    })
    tool(
      'gh',
      `route=\${2#repos/yuyu-works/yuyu-code/actions/}
case $route in
  artifacts/*/zip) id=\${route#artifacts/}; exec cat "${answers}/\${id%/zip}.zip" ;;
  runs/*/artifacts) id=\${route#runs/}; exec cat "${answers}/\${id%/artifacts}.artifacts" ;;
  runs/*) exec cat "${answers}/\${route#runs/}.run" ;;
esac
exit 1`,
    )
    tool('git', `case "$*" in *rev-parse*) echo ${COMMIT} ;; esac`)
    tool('security', `cat <<'END'\n${IDENTITIES}END`)
    tool(
      'codesign',
      `skip=
for arg do
  shift
  if [ "$skip" ]; then skip=; continue; fi
  case $arg in -R) skip=1; continue ;; ${SHA}) arg=- ;; esac
  set -- "$@" "$arg"
done
exec /usr/bin/codesign "$@"`,
    )
    tool(
      'xcrun',
      `case "$*" in
  *submit*) echo "$*" >> "${folder}/notarized"; echo '{"id":"1","status":"Accepted"}' ;;
  *log*) echo '{}' ;;
esac`,
    )
    tool(
      'spctl',
      `for app do :; done
case $app in "$REFUSED"*|*/"$REFUSED"/*)
  if [ "$REFUSED" ]; then
    echo "rejected, origin=Developer ID Application: ${PERSON} (ABCDE12345)" >&2; exit 3
  fi ;;
esac
echo "source=Notarized Developer ID" >&2`,
    )
    return bin
  }

  /** A checkout of the commit, with the version a release sets in it. */
  function makeCheckout(folder: string, version = VERSION): string {
    const checkout = path.join(folder, `checkout-${version}`)
    mkdirSync(checkout)
    for (const name of [
      'build',
      'node_modules',
      'electron-builder.yml',
      'electron-builder.mac-signed.yml',
    ])
      symlinkSync(path.join(ROOT, name), path.join(checkout, name))
    cpSync(path.join(ROOT, 'tools'), path.join(checkout, 'tools'), { recursive: true })
    const manifest = JSON.parse(readFileSync(path.join(ROOT, 'package.json'), 'utf8'))
    write(path.join(checkout, 'package.json'), JSON.stringify({ ...manifest, version }))
    return checkout
  }

  interface Finished {
    code: number | null
    output: string
  }

  function start(checkout: string, args: string[], env: Record<string, string>, temp: string) {
    mkdirSync(temp, { recursive: true })
    const script = path.join(checkout, 'tools/yuyu/mac-sign.mjs')
    const child = spawn(process.execPath, [script, ...args], {
      env: { ...process.env, TMPDIR: temp, ...env },
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    let output = ''
    child.stdout.setEncoding('utf8').on('data', (text: string) => (output += text))
    child.stderr.setEncoding('utf8').on('data', (text: string) => (output += text))
    const finished = new Promise<Finished>((resolve) =>
      child.on('close', (code) => resolve({ code, output })),
    )
    return { child, finished }
  }

  const leftIn = (temp: string): string[] =>
    readdirSync(temp).filter((name) => name.startsWith('yuyu-mac-sign-'))
  const mountedIn = (folder: string): boolean =>
    execFileSync('mount', { encoding: 'utf8' }).includes(folder)

  async function prepare(build?: Build, arches = ['arm64']) {
    const folder = tempDir()
    const dmgs: Record<string, string> = {}
    for (const arch of arches) dmgs[arch] = await makeDmg(folder, arch, build)
    const bin = makeStandIns(folder, dmgs)
    const PATH = `${bin}:${process.env.PATH}`
    return {
      folder,
      dmgs,
      bin,
      checkout: makeCheckout(folder),
      temp: path.join(folder, 'tmp'),
      out: path.join(folder, 'release'),
      release: { PATH, CSC_NAME: SHA, APPLE_KEYCHAIN_PROFILE: 'profile' },
      rehearsal: { PATH, CSC_NAME: '-' },
    }
  }

  it('releases what two runs built, or nothing when a last check fails', async () => {
    const { folder, checkout, temp, out, release } = await prepare({}, ['arm64', 'x64'])
    const bad = await start(checkout, ['1', '2', out], { ...release, REFUSED: 'zip' }, temp)
      .finished
    expect(bad.output).toContain('spctl')
    expect(bad.output).not.toMatch(/Jane|ABCDE12345/)
    expect(bad.code).toBe(1)
    expect(readdirSync(folder).filter((name) => name.startsWith('release'))).toEqual([])
    expect(leftIn(temp)).toEqual([])

    const good = await start(checkout, ['1', '2', out], release, temp).finished
    expect(good.output).not.toMatch(/Jane|ABCDE12345/)
    expect(good.code, good.output).toBe(0)
    const installers = ['arm64', 'x64'].flatMap((arch) => [
      `Yuyu-Code-${VERSION}-${arch}-mac.zip`,
      `Yuyu-Code-${VERSION}-${arch}.dmg`,
    ])
    const names = readdirSync(out).filter((name) => !name.endsWith('.blockmap'))
    expect(names.sort()).toEqual([...installers, 'SHA256SUMS', 'latest-mac.yml'].sort())
    await checkManifest(out, VERSION, ['arm64', 'x64'])
    expect(readFileSync(path.join(folder, 'notarized'), 'utf8')).toContain(
      '--keychain-profile profile',
    )
    expect(leftIn(temp)).toEqual([])

    const mount = path.join(folder, 'mount')
    const dmg = path.join(out, `Yuyu-Code-${VERSION}-arm64.dmg`)
    const info = execFileSync('hdiutil', ['imageinfo', dmg], { encoding: 'utf8' })
    expect(info).toMatch(/^Format: ULMO$/m)
    expect(readFileSync(path.join(out, 'SHA256SUMS'), 'utf8')).toContain(
      `${digest(dmg, 'sha256', 'hex')}  ${path.basename(dmg)}\n`,
    )
    const flags = ['-readonly', '-nobrowse', '-mountpoint', mount]
    execFileSync('hdiutil', ['attach', dmg, ...flags], { stdio: 'pipe' })
    try {
      const attributes = execFileSync('xattr', ['-r', mount], { encoding: 'utf8' })
      expect(attributes).not.toContain('com.apple.quarantine')
    } finally {
      execFileSync('hdiutil', ['detach', '-force', mount], { stdio: 'pipe' })
    }
  }, 240_000)

  it('refuses what is not a release before it signs anything', async () => {
    const prepared = await prepare({ updateMode: 'link' }, ['arm64', 'x64'])
    const { checkout, dmgs, folder, temp, out, release } = prepared
    const refused = async (args: string[], at = checkout): Promise<string> => {
      const { code, output } = await start(at, args, release, temp).finished
      expect(code).toBe(1)
      expect(output).not.toContain('Signing')
      expect(existsSync(out)).toBe(false)
      return output
    }
    const notInstalled = 'its updateMode is "link", not "install"'
    expect(await refused(['1', '2', out])).toContain(notInstalled)
    expect(await refused(['--private', '1', out])).toContain('"link", not "off"')
    expect(await refused([dmgs.arm64!, dmgs.arm64!, out])).toContain(
      "only what the Package workflow's",
    )
    expect(await refused(['1', out])).toContain('usage')
    const unset = makeCheckout(folder, '0.0.0')
    expect(await refused(['1', '2', out], unset)).toContain('still says 0.0.0')
  }, 120_000)

  it('makes a private build without latest-mac.yml', async () => {
    const { checkout, temp, out, release } = await prepare({ updateMode: 'off' })
    const { code, output } = await start(checkout, ['--private', '1', out], release, temp).finished
    expect(code, output).toBe(0)
    expect(output).toContain('ULMO conversion took')
    expect(readdirSync(out).sort()).toEqual([
      'SHA256SUMS',
      `Yuyu-Code-${VERSION}-arm64-mac.zip`,
      `Yuyu-Code-${VERSION}-arm64.dmg`,
    ])
  }, 120_000)

  it('retries once and warns before releasing the original dmg', async () => {
    const { checkout, bin, folder, temp, out, release } = await prepare({ updateMode: 'off' })
    const attempts = path.join(folder, 'attempts')
    write(
      path.join(bin, 'hdiutil'),
      `#!/bin/sh
if [ "$1" = convert ]; then
  shasum -a 256 "$2" >> "${attempts}"
  exit 1
fi
exec /usr/bin/hdiutil "$@"
`,
      0o755,
    )
    const { code, output } = await start(checkout, ['--private', '1', out], release, temp).finished
    expect(code, output).toBe(0)
    expect(output).toMatch(/::warning::ULMO conversion failed.*keeping the original dmg/)
    const dmg = path.join(out, `Yuyu-Code-${VERSION}-arm64.dmg`)
    const hashes = readFileSync(attempts, 'utf8')
      .trim()
      .split('\n')
      .map((line) => line.split(' ')[0])
    const original = digest(dmg, 'sha256', 'hex')
    expect(hashes).toEqual([original, original])
  }, 120_000)

  it('keeps no file of a rehearsal, and only says what a release would refuse', async () => {
    const { checkout, dmgs, folder, temp, rehearsal } = await prepare({ updateMode: 'link' })
    const before = readdirSync(folder)
    const { code, output } = await start(checkout, [dmgs.arm64!], rehearsal, temp).finished
    expect(code, output).toBe(0)
    expect(output).toContain('ULMO conversion took')
    expect(output).toContain('its updateMode is "link", not "install"')
    expect(readdirSync(folder).filter((name) => name !== 'tmp')).toEqual(before)
    expect(leftIn(temp)).toEqual([])
  }, 120_000)

  it('says what went wrong first, also when a dmg does not eject', async () => {
    const { checkout, bin, dmgs, temp, rehearsal } = await prepare()
    const tool = (name: string, body: string): void =>
      write(path.join(bin, name), `#!/bin/sh\n${body}\n`, 0o755)
    tool('ditto', 'echo "the copy failed" >&2; exit 1')
    tool('hdiutil', '/usr/bin/hdiutil "$@"; [ "$1" = attach ] || { echo busy >&2; exit 1; }')
    const { code, output } = await start(checkout, [dmgs.arm64!], rehearsal, temp).finished
    expect(code).toBe(1)
    expect(output).toContain('the copy failed')
    expect(output).toContain('Could not clean up')
  }, 60_000)

  it.each(['SIGINT', 'SIGTERM'] as const)(
    'ejects and removes everything on %s',
    async (signal) => {
      const { checkout, bin, dmgs, folder, temp, rehearsal } = await prepare()
      const copying = path.join(folder, 'copying')
      write(path.join(bin, 'ditto'), `#!/bin/sh\ntouch "${copying}"\nexec sleep 60\n`, 0o755)
      const { child, finished } = start(checkout, [dmgs.arm64!], rehearsal, temp)
      while (!existsSync(copying) && child.exitCode === null) await delay(50)
      expect(mountedIn(temp)).toBe(true)
      child.kill(signal)
      expect((await finished).code).toBe(128 + os.constants.signals[signal])
      expect(mountedIn(temp)).toBe(false)
      expect(leftIn(temp)).toEqual([])
    },
    60_000,
  )
})
