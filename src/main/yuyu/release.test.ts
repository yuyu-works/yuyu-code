// The script that signs a release takes nothing on its word: these are the builds, versions and
// keys it must stop at, with made-up files and throwaway keys. On a Mac the rehearsal then runs the
// whole release. Nothing here reaches a keychain, Apple or GitHub.

import { execFileSync, spawnSync } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { parse } from 'yaml'
import { checkBlockMap } from '../../../tools/yuyu/block-map.mjs'
import { KETTU_KEYS } from '../../../tools/yuyu/kettu-keys.mjs'
import {
  checkMarketKey,
  MARKET_KEY_FILE,
  MARKET_KEY_MODULE,
} from '../../../tools/yuyu/market-key.mjs'
import { checkAssets, checkRelease, draftRelease } from '../../../tools/yuyu/release-draft.mjs'
import {
  artifactName,
  buildParts,
  extensionNames,
  HIGHLIGHTS,
  highlightsFolder,
  highlightsOf,
  joinParts,
  RECORD,
  releaseFiles,
  setupName,
  SUMS,
  sumsOf,
  versionsOf,
} from '../../../tools/yuyu/release-files.mjs'
import {
  appleAnswer,
  appleFailure,
  checkFeed,
  checkKeys,
  notarize,
  once,
  promoteRelease,
  publishRelease,
  retryAppleSign,
  takeBuild,
  takeRun,
} from '../../../tools/yuyu/release.mjs'
import { plainFeed } from '../../../tools/yuyu/release-sign.mjs'
import {
  makeBlockMap,
  makeBuild,
  makeStandIns,
  RUN,
  throwawayKeys,
} from '../../../tools/yuyu/release-rehearsal.mjs'
import {
  detectHighlightImageMime,
  highlightAssetNames,
  RELEASE_HIGHLIGHT_MAX_BYTES,
} from '../release-notes-highlight'

const ROOT = fileURLToPath(new URL('../../../', import.meta.url))
const VERSION = '0.1.0'
const COMMIT = '89abcdef0123456789abcdef0123456789abcdef'
const SOURCE = { run: RUN, commit: COMMIT, version: VERSION }

interface Job {
  permissions?: unknown
  strategy?: { matrix: { include: Record<string, string>[] } }
  steps?: { uses?: string; with?: Record<string, string> }[]
  // A reusable workflow of this repository, which then runs as part of the release's run.
  uses?: string
  secrets?: unknown
}

const dirs: string[] = []
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

function tempDir(): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'yuyu-release-test-'))
  dirs.push(dir)
  return dir
}

describe('the run a release is made from', () => {
  const standIns = () => makeStandIns({ commit: COMMIT, version: VERSION, zips: {} })

  it('says which version it built', async () => {
    expect(await takeRun(RUN, COMMIT, standIns().outside.api)).toEqual(SOURCE)
  })

  it.each([
    ['ran on another branch', { head_branch: 'feat/other' }, 'its branch is feat/other'],
    ['built another commit', { head_sha: 'f'.repeat(40) }, 'its commit is'],
    ['is of another workflow', { path: '.github/workflows/package.yml' }, 'its workflow is'],
    ['failed', { conclusion: 'failure' }, 'its result is failure'],
    ['comes from a fork', { head_repository: { full_name: 'x/yuyu-code' } }, 'source repository'],
    ['names no version', { display_title: 'Release latest' }, 'not a version to release'],
    ['is of 0.0.0', { display_title: 'Release 0.0.0' }, 'not a version to release'],
  ])('is refused when it %s', async (_, change, message) => {
    const { state, outside } = standIns()
    Object.assign(state.run, change)
    await expect(takeRun(RUN, COMMIT, outside.api)).rejects.toThrow(message)
  })

  it('is refused when its commit is no longer on main', async () => {
    const { state, outside } = standIns()
    state.compare = 'diverged'
    await expect(takeRun(RUN, COMMIT, outside.api)).rejects.toThrow('is not on main')
  })

  it('is refused when its version is already out', async () => {
    const { state, outside } = standIns()
    state.tags = [{ ref: 'refs/tags/v0.1.0-other', object: { sha: COMMIT } }]
    await takeRun(RUN, COMMIT, outside.api)
    state.tags.push({ ref: `refs/tags/v${VERSION}`, object: { sha: COMMIT } })
    await expect(takeRun(RUN, COMMIT, outside.api)).rejects.toThrow('already tagged')
  })
})

describe('the files of a run', () => {
  /** A release folder whose downloads are done, so only the checks of the files are left. */
  async function downloaded() {
    const folder = tempDir()
    const { record } = await makeBuild(folder, { version: VERSION, commit: COMMIT })
    execFileSync('mv', [path.join(folder, 'parts'), path.join(folder, 'build')])
    const write = (value: object): void =>
      writeFileSync(path.join(folder, 'record', RECORD), JSON.stringify(value))
    mkdirSync(path.join(folder, 'record'))
    write(record)
    const part = path.join(folder, 'build', artifactName('win-x64'))
    const api = () => Promise.resolve({ artifacts: [] })
    return { folder, record, write, part, take: () => takeBuild(folder, SOURCE, api) }
  }

  it('are taken as the run recorded them', async () => {
    const { folder, take } = await downloaded()
    expect(await take()).toBe(path.join(folder, 'build'))
  })

  it('are refused when one has another hash', async () => {
    const { part, take } = await downloaded()
    const names = buildParts(versionsOf(VERSION))['win-x64']!
    const setup = path.join(part, names[0]!)
    writeFileSync(setup, 'another installer')
    await expect(take()).rejects.toThrow('not the ones its SHA256SUMS lists')
    // Nor do a block map and checksums that were changed with it help.
    await makeBlockMap(setup)
    writeFileSync(path.join(part, SUMS), await sumsOf(part, names))
    await expect(take()).rejects.toThrow(`win-x64/${names[0]} is not the file run ${RUN} built`)
  })

  it('are refused when a Windows installer has the block map of the other one', async () => {
    const { parts } = await makeBuild(tempDir(), { version: VERSION, commit: COMMIT })
    const [arm64, x64] = ['arm64', 'x64'].map((arch) =>
      path.join(parts, artifactName(`win-${arch}`), `${setupName(VERSION, arch)}.blockmap`),
    )
    copyFileSync(arm64!, x64!)
    const part = path.dirname(x64!)
    const names = buildParts(versionsOf(VERSION))['win-x64']!
    writeFileSync(path.join(part, SUMS), await sumsOf(part, names))
    await expect(joinParts(VERSION, COMMIT, parts)).rejects.toThrow(
      `${path.basename(x64!)} is not the block map of ${names[0]}`,
    )
  })

  it('are refused when one is missing, or one too many is there', async () => {
    const { part, take } = await downloaded()
    writeFileSync(path.join(part, 'extra.exe'), 'extra')
    await expect(take()).rejects.toThrow('also has extra.exe')
    rmSync(path.join(part, 'extra.exe'))
    rmSync(path.join(part, 'latest.yml'))
    await expect(take()).rejects.toThrow('has no latest.yml')
  })

  it('are refused when the run recorded another version or commit', async () => {
    const { record, write, take } = await downloaded()
    write({ ...record, version: '0.1.1' })
    await expect(take()).rejects.toThrow('recorded version 0.1.1')
    write({ ...record, commit: 'f'.repeat(40) })
    await expect(take()).rejects.toThrow('not 0.1.0 of')
  })

  it('are refused when an update file is of another version or other files', async () => {
    const { part } = await downloaded()
    const other = path.join(path.dirname(part), artifactName('win-arm64'))
    const infos = [part, other].map((dir) =>
      parse(readFileSync(path.join(dir, 'latest.yml'), 'utf8')),
    )
    const all = tempDir()
    execFileSync('sh', ['-c', 'cp "$1"/*.exe "$2"/*.exe "$3"', 'sh', part, other, all])
    const joined = { ...infos[0], files: infos.flatMap((info) => info.files) }
    const check = (info: object) => checkFeed(all, 'latest.yml', VERSION, info)
    await check(joined)
    await expect(check({ ...joined, version: '0.1.1' })).rejects.toThrow('of version 0.1.1')
    await expect(check(infos[0])).rejects.toThrow('lists')
    const [first, second] = joined.files
    const swapped = [first, { ...second, sha512: first.sha512 }]
    await expect(check({ ...joined, files: swapped })).rejects.toThrow('does not describe')
  })
})

describe('the block map of an installer', () => {
  /** An installer of several blocks beside the map electron-builder makes of it. */
  async function installer(size = 200_000): Promise<string> {
    const file = path.join(tempDir(), 'setup.exe')
    writeFileSync(file, randomBytes(size))
    await makeBlockMap(file)
    return file
  }

  it('is taken as electron-builder makes it', async () => {
    for (const size of [1, 128, 129, 200_000]) await checkBlockMap(await installer(size))
  })

  it('is refused once one byte of the installer or of the map is another', async () => {
    for (const changed of ['setup.exe', 'setup.exe.blockmap']) {
      const file = await installer()
      const bytes = readFileSync(path.join(path.dirname(file), changed))
      bytes[bytes.length >> 1]! ^= 1
      writeFileSync(path.join(path.dirname(file), changed), bytes)
      await expect(checkBlockMap(file)).rejects.toThrow(
        'setup.exe.blockmap is not the block map of setup.exe',
      )
    }
  })

  it('is refused when it is of another installer, also of one as large', async () => {
    for (const size of [200_000, 200_001]) {
      const other = await installer(size)
      await expect(checkBlockMap(await installer(), `${other}.blockmap`)).rejects.toThrow(
        'setup.exe.blockmap is not the block map of setup.exe',
      )
    }
  })
})

describe('the update key', () => {
  it('is the one the app has built in', () => {
    const { pem, keys } = throwawayKeys()
    expect(checkKeys(pem, keys)).toBe(keys.release.current)
  })

  it("is refused while the app has any of Kettu's keys built in", () => {
    const { pem, keys } = throwawayKeys()
    for (const family of ['release', 'sources', 'harnesses'] as const) {
      for (const name of ['current', 'next']) {
        const mixed = { ...keys, [family]: { ...keys[family], [name]: KETTU_KEYS[0]! } }
        expect(() => checkKeys(pem, mixed)).toThrow(`Kettu's public keys (${family}.${name})`)
      }
    }
  })

  it('is refused when it is another one, without showing it', () => {
    const { pem } = throwawayKeys()
    const { keys } = throwawayKeys()
    const refuse = (text: string): string => {
      try {
        checkKeys(text, keys)
      } catch (error) {
        return (error as Error).message
      }
      return 'taken'
    }
    expect(refuse(pem)).toContain('not the one the app has built in')
    expect(refuse(pem)).not.toContain(pem.split('\n')[1])
    expect(refuse('no key')).toBe('the update key is not a PEM private key')
  })
})

describe('the Marketplace plugin public key release guard', () => {
  const makeCheckout = (
    keyJson: unknown,
    moduleSource = readFileSync(path.join(ROOT, MARKET_KEY_MODULE), 'utf8'),
  ): string => {
    const dir = tempDir()
    const keyFile = path.join(dir, MARKET_KEY_FILE)
    const modFile = path.join(dir, MARKET_KEY_MODULE)
    const fixtureFile = path.join(dir, 'src/agent-host/plugins/fixtures/plugin-review-v1.json')
    mkdirSync(path.dirname(keyFile), { recursive: true })
    mkdirSync(path.dirname(fixtureFile), { recursive: true })
    writeFileSync(keyFile, JSON.stringify(keyJson))
    writeFileSync(modFile, moduleSource)
    writeFileSync(
      fixtureFile,
      readFileSync(path.join(ROOT, 'src/agent-host/plugins/fixtures/plugin-review-v1.json')),
    )
    return dir
  }

  it('refuses an unkeyed release by default and requires explicit opt-in for legacy builds', () => {
    const dir = makeCheckout({ publicKey: null })
    expect(() => checkMarketKey({ root: dir })).toThrow(/no Marketplace plugin public key pinned/i)
    expect(checkMarketKey({ root: dir, allowLegacyUnkeyed: true })).toBeNull()
  })

  it('accepts a valid Ed25519 public key and rejects malformed, fixture, Kettu, or disconnected keys', () => {
    const { marketKey } = throwawayKeys()
    const validDir = makeCheckout({ publicKey: marketKey })
    expect(checkMarketKey({ root: validDir })).toBe(marketKey)

    const fixture = JSON.parse(
      readFileSync(
        path.join(ROOT, 'src/agent-host/plugins/fixtures/plugin-review-v1.json'),
        'utf8',
      ),
    ) as { publicKey: string }
    const fixtureDir = makeCheckout({ publicKey: fixture.publicKey })
    expect(() => checkMarketKey({ root: fixtureDir, allowLegacyUnkeyed: true })).toThrow(
      /test fixture public key/i,
    )

    const kettuDir = makeCheckout({ publicKey: KETTU_KEYS[0]! })
    expect(() => checkMarketKey({ root: kettuDir, allowLegacyUnkeyed: true })).toThrow(
      /Kettu's public keys/i,
    )

    const badDir = makeCheckout({ publicKey: 'not-a-key' })
    expect(() => checkMarketKey({ root: badDir, allowLegacyUnkeyed: true })).toThrow(
      /32-byte standard Base64/i,
    )

    const unhookedDir = makeCheckout(
      { publicKey: marketKey },
      'export const MARKET_PUBLIC_KEY = undefined\n',
    )
    expect(() => checkMarketKey({ root: unhookedDir, allowLegacyUnkeyed: true })).toThrow(
      /must load MARKET_PUBLIC_KEY/i,
    )
  })

  it('enforces the Marketplace key guard by default in release and sign-release workflows', () => {
    const releaseText = readFileSync(path.join(ROOT, '.github/workflows/release.yml'), 'utf8')
    const releaseWorkflow = parse(releaseText) as {
      on: { workflow_dispatch: { inputs: Record<string, { default?: unknown }> } }
      jobs: { version: { steps: { name?: string; run?: string }[] } }
    }
    expect(releaseWorkflow.on.workflow_dispatch.inputs.allow_legacy_unkeyed_market?.default).toBe(
      false,
    )
    const checkStep = releaseWorkflow.jobs.version.steps.find(
      (step) => step.name === 'Check the Marketplace plugin key',
    )
    expect(checkStep?.run).toContain('node tools/yuyu/market-key.mjs')

    const signText = readFileSync(path.join(ROOT, '.github/workflows/sign-release.yml'), 'utf8')
    const signWorkflow = parse(signText) as {
      on: { workflow_dispatch: { inputs: Record<string, { default?: unknown }> } }
    }
    expect(signWorkflow.on.workflow_dispatch.inputs.allow_legacy_unkeyed_market?.default).toBe(
      false,
    )
  })
})

describe('what holds the update key', () => {
  it('loads nothing but Node.js and files of this repository', () => {
    const seen = new Set<string>()
    const visit = (file: string): void => {
      if (seen.has(file)) return
      seen.add(file)
      const text = readFileSync(file, 'utf8')
      expect(text, file).not.toMatch(/\bimport\((?!')|\brequire\(|createRequire/)
      for (const [, name] of text.matchAll(/(?:^|\n)(?:import|export|\}) [^'\n]*from '([^']+)'/g)) {
        if (name!.startsWith('.')) visit(path.resolve(path.dirname(file), name!))
        else expect(name, file).toMatch(/^node:/)
      }
    }
    for (const name of ['yuyu/release-sign', 'yuyu/release-draft', 'workflow/sign-update-files'])
      visit(path.join(ROOT, `tools/${name}.mjs`))
    expect([...seen].map((file) => path.basename(file))).toContain('node-key.mjs')
    expect([...seen].map((file) => path.basename(file))).toContain('market-key.mjs')
  })

  it('writes an update file that reads back, and refuses fields it does not know', () => {
    const file = { url: 'a.exe', sha512: 'aGFzaA==', size: 1, blockMapSize: 2 }
    const feed = {
      version: VERSION,
      files: [file],
      path: 'a.exe',
      sha512: file.sha512,
      releaseDate: '2026-12-17T00:00:00.000Z',
      releaseNotes: '# Notes: "new"\n\n- \u9c7c\u9c7c \\ #1\n',
    }
    expect(parse(plainFeed(feed))).toEqual(feed)
    expect(() => plainFeed({ ...feed, script: 'x' } as typeof feed)).toThrow('also has script')
    const odd = { ...file, size: '1\nversion: 9.9.9' as unknown as number }
    expect(() => plainFeed({ ...feed, files: [odd] })).toThrow('not a number')
  })

  it('is given to one job of the workflow, which has no other secret and may not write', () => {
    const text = readFileSync(path.join(ROOT, '.github/workflows/sign-release.yml'), 'utf8')
    const { jobs, permissions } = parse(text) as {
      permissions: object
      jobs: Record<string, { permissions: Record<string, string>; environment?: string }>
    }
    expect(permissions).toEqual({})
    const secrets = (value: unknown) =>
      [
        ...new Set([...JSON.stringify(value).matchAll(/secrets\.(\w+)/g)].map((one) => one[1]!)),
      ].sort()
    const held = Object.entries(jobs).map(([name, job]) => [name, secrets(job)] as const)
    expect(Object.fromEntries(held.filter(([, names]) => names.length > 0))).toEqual({
      'sign-android': ['ANDROID_KEYSTORE_P12', 'ANDROID_KEYSTORE_PASSWORD'],
      'sign-apple': [
        'MAC_CERTIFICATE_P12',
        'MAC_CERTIFICATE_PASSWORD',
        'NOTARY_APPLE_ID',
        'NOTARY_PASSWORD',
        'NOTARY_TEAM_ID',
      ],
      'sign-keys': ['NODE_KEY_PEM', 'UPDATE_KEY_PEM'],
    })
    for (const [name, job] of Object.entries(jobs)) {
      // Only the update and node keys wait for a maintainer's approval.
      const environment = name === 'sign-keys' ? 'update-keys' : 'release'
      expect(job.environment, name).toBe(secrets(job).length > 0 ? environment : undefined)
      const writes = Object.values(job.permissions).includes('write')
      expect(writes, name).toBe(name === 'draft')
    }
    expect(JSON.stringify(jobs['sign-keys'])).not.toMatch(/pnpm|npm |npx|setup-node/)
  })
})

describe('a release that stopped halfway', () => {
  it('keeps a finished step, and only as it was left', async () => {
    const work = tempDir()
    let made = 0
    const step = () =>
      once(work, 'step', (folder) => {
        made++
        writeFileSync(path.join(folder, 'file'), 'made')
        return made === 1 ? Promise.reject(new Error('stopped')) : Promise.resolve()
      })
    await expect(step()).rejects.toThrow('stopped')
    const done = await step()
    expect(await step()).toBe(done)
    expect(made).toBe(2)
    writeFileSync(path.join(done, 'file'), 'changed')
    await expect(step()).rejects.toThrow('changed since it was made')
  })

  it('asks Apple after what it already has, and sends again only what it refused', async () => {
    const work = tempDir()
    const zip = path.join(work, 'app.zip')
    writeFileSync(zip, 'app')
    let sent = 0
    let status: string | null = null
    const apple = {
      submit: () => Promise.resolve(`id-${++sent}`),
      notarized: (id: string) =>
        status
          ? Promise.resolve({ status, log: `log of ${id}` })
          : Promise.reject(new Error('cut')),
    }
    const go = () => notarize(work, 'app', zip, apple)
    await expect(go()).rejects.toThrow('cut')
    status = 'Accepted'
    await go()
    expect(sent).toBe(1)
    status = 'Invalid'
    await expect(go()).rejects.toThrow('log of id-1')
    status = 'In Progress'
    await expect(go()).rejects.toThrow('In Progress')
    expect(sent).toBe(2)
    status = 'Accepted'
    await go()
    expect(sent).toBe(2)
  })

  it.each([
    ['fails', () => Promise.reject(new Error('exit 1'))],
    ['ends well', () => Promise.resolve('anything')],
  ])("takes Apple's answer from its status when the wait %s", async (_, wait) => {
    const ask = (status: string) =>
      appleAnswer('id-1', (command) => {
        if (command === 'wait') return wait()
        return Promise.resolve(command === 'info' ? JSON.stringify({ status }) : 'why not')
      })
    expect(await ask('Invalid')).toEqual({ status: 'Invalid', log: 'why not' })
    expect(await ask('Accepted')).toEqual({ status: 'Accepted', log: '' })
    expect((await ask('In Progress')).status).toBe('In Progress')
  })
})

describe('Apple service outages', () => {
  const codesign = (file: string, diagnostic: string) =>
    `Command failed: codesign --sign - --timestamp ${file}\n${file}: ${diagnostic}\n`
  const notary = (diagnostic: string, command = 'info id') =>
    `Command failed: xcrun notarytool ${command} --keychain-profile private-profile\nError: ${diagnostic}\n`
  const missing = 'A timestamp was expected but was not found.'
  const timestamp = codesign('app', missing)
  const timedOut =
    'HTTPError(statusCode: nil, error: Error Domain=NSURLErrorDomain Code=-1001 "The request timed out.")'
  const timeout = notary(timedOut, 'history')

  it.each([
    [timestamp, 'timestamp'],
    [codesign('app', 'The timestamp service is not available.'), 'timestamp'],
    [codesign('/HTTP 401/app', 'The timestamp service is not available'), 'timestamp'],
    [codesign('/tmp/' + missing, 'permission denied'), undefined],
    [codesign('/tmp/The timestamp service is not available', 'permission denied'), undefined],
    [notary('/HTTP 503/app.zip: permission denied'), undefined],
    ['Apple answered In Progress for app (submission id):\n' + timeout, 'notary'],
    [timeout, 'notary'],
    ...[-1003, -1004, -1005, -1009].map((code): [string, string] => [
      notary(`Error Domain=NSURLErrorDomain Code=${code}`),
      'notary',
    ]),
    [notary('HTTP 500'), 'notary'],
    [notary('HTTPError(statusCode: Optional(503), error: nil)'), 'notary'],
    [notary('HTTP status code: 599'), 'notary'],
    [notary('HTTP 429'), undefined],
    [notary('HTTP 600'), undefined],
    [notary('NSURLErrorDomain Code=-10010'), undefined],
    [notary('NSURLErrorDomain Code=-1200'), undefined],
    ['gh: Bad Gateway (HTTP 502)', undefined],
    ['NSURLErrorDomain Code=-1001', undefined],
    ['codesign: invalid certificate', undefined],
    [notary('permission denied'), undefined],
    ['app: unexpected EOF', undefined],
    ['Apple answered Invalid for app (submission id):\n' + timeout, 'refused'],
    ['Apple answered Rejected for app (submission id):\n' + timestamp, 'refused'],
    [timeout + '\nHTTP status code: 401', 'refused'],
    [timeout + '\nHTTPError(statusCode: Optional(403))', 'refused'],
  ])('classifies %s', (message, expected) => {
    expect(appleFailure(message)).toBe(expected)
  })

  function clock() {
    const waits: number[] = []
    const logs: string[] = []
    return {
      waits,
      logs,
      sleep: async (ms: number) => {
        waits.push(ms / 60_000)
      },
      log: (line: string) => logs.push(line),
      setExitCode: () => {
        throw new Error('unexpected stop')
      },
    }
  }

  it.each([codesign('Rejected.dylib', missing), notary(timedOut, 'submit /Users/Invalid/app.zip')])(
    'retries despite the file name in %s',
    async (message) => {
      const timer = clock()
      let attempts = 0
      await retryAppleSign(
        tempDir(),
        async () => {
          if (++attempts === 1) throw new Error(message)
        },
        timer,
      )
      expect(timer.waits).toEqual([1])
    },
  )

  it('keeps arm64 through two timestamp failures and a history timeout', async () => {
    const work = tempDir()
    const timer = clock()
    let history = 0
    let arm = 0
    let intel = 0
    await retryAppleSign(
      work,
      async () => {
        if (++history === 3) throw new Error(timeout)
        await once(work, 'mac-arm64-installers', async () => {
          arm++
        })
        await once(work, 'mac-x64-signed', async () => {
          if (++intel <= 2) throw new Error(timestamp)
        })
      },
      timer,
    )
    expect([arm, intel, history]).toEqual([1, 3, 4])
    expect(timer.waits).toEqual([1, 2, 3])
    expect(timer.logs).toHaveLength(3)
    expect(timer.logs[0]).toMatch(/timestamp.*1 min.*24 min/i)
    expect(timer.logs[2]).toMatch(/notar.*3 min.*19 min/i)
    expect(timer.logs.join('')).not.toMatch(/private-profile|xcrun|app:/)
  })

  it.each([false, true])('keeps the id through an info timeout (lost submit: %s)', async (lost) => {
    const work = tempDir()
    const timer = clock()
    const zip = path.join(work, 'app.zip')
    writeFileSync(zip, 'app')
    let sent = 0
    const asked: string[] = []
    const apple = {
      submit: async () => {
        if (++sent === 1 && lost) throw new Error(notary('HTTP 502', 'submit app.zip'))
        return `id-${sent}`
      },
      notarized: (id: string) =>
        appleAnswer(id, async (command, submission) => {
          if (command === 'info') {
            asked.push(submission!)
            if (asked.length === 1) throw new Error(timeout.replace('history', 'info'))
          }
          return '{"status":"Accepted"}'
        }),
    }
    await retryAppleSign(work, () => notarize(work, 'app', zip, apple), timer)
    expect(sent).toBe(lost ? 2 : 1)
    expect(asked).toEqual([`id-${sent}`, `id-${sent}`])
    expect(timer.waits).toEqual(lost ? [1, 1] : [1])
  })

  it('still retries after an hour spent waiting for notarization', async () => {
    const timer = clock()
    let attempts = 0
    vi.useFakeTimers({ toFake: ['Date'] })
    try {
      vi.setSystemTime(0)
      await retryAppleSign(
        tempDir(),
        async () => {
          if (++attempts === 2) vi.setSystemTime(60 * 60_000)
          if (attempts < 3) throw new Error(timeout.replace('history', 'info'))
        },
        timer,
      )
    } finally {
      vi.useRealTimers()
    }
    expect(attempts).toBe(3)
    expect(timer.waits).toEqual([1, 2])
  })

  it('restarts the wait after completing a step', async () => {
    const work = tempDir()
    const timer = clock()
    let attempts = 0
    await retryAppleSign(
      work,
      async () => {
        if (++attempts === 3) await once(work, 'signed', async () => {})
        if (attempts < 5) throw new Error(timestamp)
      },
      timer,
    )
    expect(timer.waits).toEqual([1, 2, 1, 2])
  })

  it('stops after 25 minutes without progress and throws the last error', async () => {
    const work = tempDir()
    const timer = clock()
    let attempts = 0
    let last: Error | undefined
    let code = 0
    const sign = async () => {
      if (attempts >= 8) throw new Error('too many attempts')
      mkdirSync(path.join(work, `step-${++attempts}.partial`))
      writeFileSync(path.join(work, `step-${attempts}.submission.json`), '{}')
      last = new Error(`${timeout}Attempt ${attempts}`)
      throw last
    }
    const failure = await retryAppleSign(work, sign, {
      ...timer,
      setExitCode: (status) => {
        code = status
      },
    }).catch((error: unknown) => error)
    expect(failure).toBe(last)
    expect(attempts).toBe(8)
    expect(timer.waits).toEqual([1, 2, 3, 4, 5, 5, 5])
    expect(code).toBe(2)
  })

  it.each([
    ['codesign: invalid certificate', 1],
    [notary('permission denied', 'submit /HTTP 503/app.zip'), 1],
    [notary('HTTP 401'), 2],
    [notary('HTTP 403'), 2],
    ['Apple answered Invalid for app', 2],
    ['Apple answered Rejected for app', 2],
    ['disk image busy', 1],
  ] as const)('does not wait on %s', async (message, expected) => {
    const timer = clock()
    let code = 1
    const error = new Error(message)
    await expect(
      retryAppleSign(tempDir(), () => Promise.reject(error), {
        ...timer,
        setExitCode: (status) => {
          code = status
        },
      }),
    ).rejects.toBe(error)
    expect(timer.waits).toEqual([])
    expect(code).toBe(expected)
  })

  it('does not wait on a changed folder', async () => {
    const work = tempDir()
    const timer = clock()
    const step = () => once(work, 'step', async () => {})
    writeFileSync(path.join(await step(), 'file'), 'changed')
    await expect(
      retryAppleSign(
        work,
        async () => {
          await step()
        },
        timer,
      ),
    ).rejects.toThrow('changed since it was made')
    expect(timer.waits).toEqual([])
  })

  it('retries history through the sign command and stops on a 401', () => {
    const dir = tempDir()
    const trace = path.join(dir, 'calls')
    const preload = path.join(dir, 'timers.mjs')
    const stub = (name: string, script: string) =>
      writeFileSync(path.join(dir, name), `#!/bin/sh\n${script}\n`, { mode: 0o700 })
    stub(
      'security',
      `printf '  1) %s "Developer ID Application: Offline Signer (FAKE)"\\n' "$CSC_NAME"`,
    )
    stub(
      'xcrun',
      `
      [ "$1 $2" = "notarytool history" ] || exit 1
      if [ -f "$TRACE" ]; then
        echo 'Error: HTTP status code: 401' >&2
      else
        echo 'Error: ${timedOut}' >&2
      fi
      echo history >> "$TRACE"
      exit 1
    `,
    )
    writeFileSync(
      preload,
      `
      import { appendFileSync } from 'node:fs'
      import { syncBuiltinESMExports } from 'node:module'
      import timers from 'node:timers/promises'
      timers.setTimeout = async (ms) => appendFileSync(process.env.TRACE, ms + '\\n')
      syncBuiltinESMExports()
    `,
    )
    const result = spawnSync(
      process.execPath,
      ['--import', preload, 'tools/yuyu/release.mjs', 'sign', '1', path.join(dir, 'release')],
      {
        cwd: ROOT,
        env: { PATH: dir, TRACE: trace, CSC_NAME: 'F'.repeat(40), APPLE_KEYCHAIN_PROFILE: 'test' },
        timeout: 10_000,
        encoding: 'utf8',
      },
    )
    expect(result.status, result.stderr).toBe(2)
    expect(readFileSync(trace, 'utf8')).toBe('history\n60000\nhistory\n')
    expect(result.stdout + result.stderr).not.toContain('Offline Signer')
  })

  it.each([false, true])('exits the signing process during an outage (cancel: %s)', (cancel) => {
    const script = `
      import { runSigning } from './tools/yuyu/commands.mjs'
      import { retryAppleSign } from './tools/yuyu/release.mjs'
      const sign = async () => { throw new Error(${JSON.stringify(timestamp)}) }
      runSigning((setExitCode) => retryAppleSign(process.argv[1], sign, {
        setExitCode,
        sleep: ${cancel} ? undefined : async () => {},
        log: () => { if (${cancel}) setImmediate(() => process.kill(process.pid, 'SIGTERM')) },
      }))
    `
    const result = spawnSync(process.execPath, ['--input-type=module', '-e', script, tempDir()], {
      cwd: ROOT,
      env: {},
      timeout: 10_000,
      encoding: 'utf8',
    })
    expect(result.status, result.stderr).toBe(cancel ? 143 : 2)
  })

  it('stops the workflow on success or a final failure and retries other failures twice', () => {
    const { jobs } = parse(
      readFileSync(path.join(ROOT, '.github/workflows/sign-release.yml'), 'utf8'),
    ) as { jobs: Record<string, { steps: { name?: string; run?: string }[] }> }
    const script = jobs['sign-apple']!.steps.find((step) => step.name === 'Sign and notarize')!.run!
    const run = (code: number) => {
      const cwd = tempDir()
      const fakes = `
        security() { return 0; }
        node() { echo sign >> calls; return ${code}; }
        sleep() { echo "sleep $1" >> calls; }
      `
      const { status } = spawnSync('bash', ['-ec', fakes + script], { cwd, env: {} })
      return [status, readFileSync(path.join(cwd, 'calls'), 'utf8').trim().split('\n')]
    }
    expect(run(0)).toEqual([0, ['sign']])
    expect(run(2)).toEqual([2, ['sign']])
    expect(run(143)).toEqual([143, ['sign']])
    expect(run(1)).toEqual([1, ['sign', 'sleep 30', 'sign', 'sleep 30', 'sign']])
  })
})

describe('the files of a release', () => {
  const versions = versionsOf(VERSION)

  it('are the ones the README says are downloaded', () => {
    const readme = readFileSync(path.join(ROOT, 'tools/yuyu/README.md'), 'utf8')
    const section = readme.split('### What is downloaded, and from where')[1]!.split('\n##')[0]!
    const expand = (name: string): string[] => {
      const match = /^(.*?)\{([^{}]+)\}(.*)$/.exec(name)
      if (!match) return [name]
      return match[2]!.split(',').flatMap((one) => expand(`${match[1]}${one}${match[3]}`))
    }
    const named = section
      .split('#### Not part of a release')[0]!
      .split('\n')
      .filter((line) => line.startsWith('| `'))
      .flatMap((line) => [...line.split('|')[1]!.matchAll(/`([^`]+)`/g)])
      .flatMap((match) => expand(match[1]!))
      .map((name) =>
        name
          .replace('<v>', VERSION)
          .replace('<bridge>', versions.bridge)
          .replace('<extension>', versions.extension),
      )
    const extension = extensionNames(versions.extension)
    const files = [...releaseFiles(versions), ...HIGHLIGHTS, SUMS, ...extension]
    expect(named.sort()).toEqual(files.sort())
  })

  it('are built by a workflow without secrets that names each part once', () => {
    const text = readFileSync(path.join(ROOT, '.github/workflows/release.yml'), 'utf8')
    const workflow = parse(text)
    expect(Object.keys(workflow.on)).toEqual(['workflow_dispatch'])
    expect(workflow.permissions).toEqual({ contents: 'read' })
    expect(workflow['run-name']).toBe('Release ${{ inputs.version }}')
    expect(text).not.toMatch(/secrets\.|github\.token|GITHUB_TOKEN/)
    const uploaded: string[] = []
    for (const [name, job] of Object.entries<Job>(workflow.jobs)) {
      if (name === 'update') {
        expect(job.permissions).toEqual({ contents: 'read', actions: 'read' })
      } else {
        expect(job.permissions).toBeUndefined()
      }
      if (job.uses) {
        expect(job.uses).toMatch(/^\.\/\.github\/workflows\/[\w-]+\.yml$/)
        expect(job.secrets).toBeUndefined()
        // It holds no secrets either, and leaves no artifact that release.mjs would take for a part.
        const text = readFileSync(path.join(ROOT, job.uses), 'utf8')
        expect(text).not.toMatch(/secrets\./)
        for (const inner of Object.values<Job>(parse(text).jobs)) {
          for (const step of inner.steps ?? []) {
            if (!step.uses?.startsWith('actions/upload-artifact@')) continue
            expect(step.with!.name).not.toMatch(/^release-/)
          }
        }
        continue
      }
      const matrix = job.strategy?.matrix.include ?? [{}]
      for (const step of job.steps ?? []) {
        if (step.uses) expect(step.uses).toMatch(/@[0-9a-f]{40}$/)
        if (!step.uses?.startsWith('actions/upload-artifact@')) continue
        for (const row of matrix) {
          const name = step.with!.name!.replace(
            /\$\{\{ matrix\.(\w+) \}\}/,
            (_: string, key: string) => row[key] ?? '',
          )
          if (name !== 'release-') uploaded.push(name)
        }
      }
    }
    const parts = [...Object.keys(buildParts(versions)), 'build'].map(artifactName)
    expect(uploaded.sort()).toEqual(parts.sort())
  })
})

describe("the highlight's pictures", () => {
  const picture = (size = 100): Buffer =>
    Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), Buffer.alloc(size - 8)])

  /** A repository that has these files as the version's pictures. */
  function withPictures(names: readonly string[], content = picture()): string {
    const root = tempDir()
    const folder = highlightsFolder(VERSION, root)
    mkdirSync(folder, { recursive: true })
    for (const name of names) writeFileSync(path.join(folder, name), content)
    return root
  }

  it('are the ones the app asks for first', () => {
    const asked = (['en', 'zh'] as const).flatMap((lang) =>
      (['dark', 'light'] as const).map((theme) => highlightAssetNames(lang, theme)[0]),
    )
    expect(HIGHLIGHTS).toEqual(asked)
  })

  it('are optional, but come all or not at all, and alone', async () => {
    expect(await highlightsOf(VERSION, tempDir())).toEqual([])
    expect(await highlightsOf(VERSION, withPictures(HIGHLIGHTS))).toEqual(HIGHLIGHTS)
    const three = withPictures(HIGHLIGHTS.filter((name) => name !== 'highlight-zh-dark.png'))
    await expect(highlightsOf(VERSION, three)).rejects.toThrow('has no highlight-zh-dark.png')
    const more = withPictures([...HIGHLIGHTS, 'highlight-zh-dark.webp'])
    await expect(highlightsOf(VERSION, more)).rejects.toThrow('also has highlight-zh-dark.webp')
  })

  it('are refused where the app would not show them', async () => {
    const largest = picture(RELEASE_HIGHLIGHT_MAX_BYTES)
    expect(detectHighlightImageMime(largest)).toBe('image/png')
    await highlightsOf(VERSION, withPictures(HIGHLIGHTS, largest))
    const larger = withPictures(HIGHLIGHTS, picture(RELEASE_HIGHLIGHT_MAX_BYTES + 1))
    await expect(highlightsOf(VERSION, larger)).rejects.toThrow(`up to ${largest.length}`)
    for (const other of ['', 'RIFF1234WEBP', '<svg/>']) {
      const root = withPictures(HIGHLIGHTS, Buffer.from(other))
      await expect(highlightsOf(VERSION, root)).rejects.toThrow('is not a PNG')
    }
  })

  it('are whole for each version that has some in the repository', async () => {
    const all = path.dirname(highlightsFolder(VERSION))
    for (const version of existsSync(all) ? readdirSync(all) : []) {
      expect(await highlightsOf(version)).toEqual(HIGHLIGHTS)
    }
  })

  it("are main's in each job that takes its tools, also the ones it deleted", () => {
    const { jobs } = parse(
      readFileSync(path.join(ROOT, '.github/workflows/sign-release.yml'), 'utf8'),
    ) as { jobs: Record<string, { steps: { name?: string; run?: string }[] }> }
    const scripts = Object.values(jobs).flatMap(({ steps }) =>
      steps.filter(({ name }) => name === "Take this run's tools").map(({ run }) => run!),
    )
    expect(scripts).toHaveLength(4)
    expect(new Set(scripts).size).toBe(1)

    const root = withPictures(HIGHLIGHTS)
    const git = (...args: string[]): string =>
      execFileSync('git', ['-c', 'user.name=a', '-c', 'user.email=a@example.com', ...args], {
        cwd: root,
        encoding: 'utf8',
      }).trim()
    mkdirSync(path.join(root, 'tools/workflow'))
    for (const tool of ['yuyu', 'workflow']) writeFileSync(path.join(root, 'tools', tool, 'a'), '')
    git('init', '-q')
    git('remote', 'add', 'origin', root)
    git('add', '.')
    git('commit', '-qm', 'built')
    const built = git('rev-parse', 'HEAD')
    git('rm', '-rq', 'tools/yuyu/highlights')
    git('commit', '-qm', 'main')
    const main = git('rev-parse', 'HEAD')
    git('checkout', '-q', built)
    expect(existsSync(highlightsFolder(VERSION, root))).toBe(true)
    execFileSync('bash', ['-ec', scripts[0]!], {
      cwd: root,
      env: { ...process.env, GITHUB_SHA: main },
    })
    expect(existsSync(highlightsFolder(VERSION, root))).toBe(false)
    expect(existsSync(path.join(root, 'tools/yuyu/a'))).toBe(true)
  })

  it('are drafted with the release, which still has nothing else', async () => {
    const folder = tempDir()
    const release = path.join(folder, 'release')
    mkdirSync(release)
    const files = releaseFiles(versionsOf(VERSION))
    const put = async (names: string[]): Promise<void> => {
      for (const name of names) writeFileSync(path.join(release, name), `${name} of a release`)
      writeFileSync(path.join(release, SUMS), await sumsOf(release, names.toSorted()))
    }
    const check = () => checkRelease(folder, VERSION)
    await put(files)
    expect(await check()).toHaveLength(files.length + 1)

    await put([...files, ...HIGHLIGHTS])
    const whole = await check()
    expect(whole).toHaveLength(files.length + HIGHLIGHTS.length + 1)
    const { state, outside } = makeStandIns({ commit: COMMIT, version: VERSION, zips: {} })
    for (let time = 0; time < 2; time++) await draftRelease(SOURCE, whole, 'Notes', outside)
    const assets = state.assets[1]!.map((asset) => asset.name)
    expect(assets).toEqual(expect.arrayContaining(HIGHLIGHTS))
    expect(assets).toHaveLength(whole.length)
    await outside.upload(`v${VERSION}`, [path.join(ROOT, 'package.json')])
    await expect(checkAssets(1, whole, outside.api)).rejects.toThrow('differs in package.json')

    // Left out of the list, or one of them lost.
    const sums = readFileSync(path.join(release, SUMS), 'utf8')
    writeFileSync(path.join(release, SUMS), await sumsOf(release, files))
    await expect(check()).rejects.toThrow(`is not as its ${SUMS} lists it`)
    writeFileSync(path.join(release, SUMS), sums)
    rmSync(path.join(release, 'highlight-en-light.png'))
    await expect(check()).rejects.toThrow('has no highlight-en-light.png')
    for (const name of HIGHLIGHTS) rmSync(path.join(release, name), { force: true })
    await expect(check()).rejects.toThrow(`is not as its ${SUMS} lists it`)
  })
})

describe('a release that is published', () => {
  async function drafted() {
    const folder = tempDir()
    const release = path.join(folder, 'release')
    mkdirSync(release)
    const names = releaseFiles(versionsOf(VERSION))
    for (const name of names) writeFileSync(path.join(release, name), `${name} of a release`)
    writeFileSync(path.join(release, SUMS), await sumsOf(release, names.toSorted()))
    writeFileSync(path.join(folder, 'release.json'), JSON.stringify(SOURCE))
    const { state, outside } = makeStandIns({ commit: COMMIT, version: VERSION, zips: {} })
    state.releases.push({
      id: 9,
      tag_name: 'v0.0.9',
      draft: false,
      prerelease: false,
      latest: true,
    })
    await draftRelease(SOURCE, await checkRelease(folder, VERSION), 'Notes', outside)
    const ours = state.releases.find((one) => one.tag_name === `v${VERSION}`)!
    return { folder, state, outside, ours, older: state.releases[0]! }
  }

  it('is a prerelease first, so the latest release stays the one before', async () => {
    const { folder, outside, ours, older } = await drafted()
    for (let time = 0; time < 2; time++) await publishRelease(folder, outside)
    expect(ours).toMatchObject({ draft: false, prerelease: true })
    expect(ours.latest).toBeFalsy()
    expect(older.latest).toBe(true)
  })

  it('becomes the latest release once promoted, and again changes nothing', async () => {
    const { folder, state, outside, ours, older } = await drafted()
    await expect(promoteRelease(folder, outside)).rejects.toThrow('is not published')
    await publishRelease(folder, outside)
    const sent: unknown[] = []
    const send = outside.send
    outside.send = (...args) => (sent.push(args[2]), send(...args))
    for (let time = 0; time < 2; time++) await promoteRelease(folder, outside)
    expect(sent).toEqual([{ prerelease: false, make_latest: 'true' }])
    expect(ours).toMatchObject({ prerelease: false, latest: true })
    expect(older.latest).toBe(false)

    // A newer release that everyone has is not taken back.
    older.tag_name = 'v0.2.0'
    ours.latest = false
    older.latest = true
    await expect(promoteRelease(folder, outside)).rejects.toThrow('newer than v0.1.0')
    expect(state.releases.filter((one) => one.latest)).toEqual([older])
  })
})

describe.runIf(process.platform === 'darwin')('a whole release', () => {
  it('is rehearsed from the run to the publishing, with nothing sent twice', () => {
    const script = path.join(ROOT, 'tools/yuyu/release-rehearsal.mjs')
    const temp = tempDir()
    const output = execFileSync(process.execPath, [script], {
      encoding: 'utf8',
      env: { ...process.env, TMPDIR: temp },
    })
    expect(output).toContain('Kept programs-notarized from the run before')
    expect(output).toContain('Uploading 42 of 47 files to the draft')
    expect(output).toContain('The rehearsal passed')
    expect(execFileSync('ls', [temp], { encoding: 'utf8' })).not.toContain('yuyu-release')
  }, 300_000)
})
