import { generateKeyPairSync, sign } from 'node:crypto'
import type { CancellationToken, Provider } from 'electron-updater'
import { describe, expect, it, vi } from 'vitest'
import type { UpdateChannel } from '@shared/updates'
import type { Logger } from './log'
import { logUpdaterError, sourcesProvider } from './update-provider'
import {
  GITHUB_SOURCE,
  rolloutBucket,
  type ReleaseChannelsPolicy,
  type SignedSourceList,
  type SourceChoice,
  type SourceRun,
} from './update-sources'

const releaseKeys = vi.hoisted(() => [] as string[])
const sourcesKeys = vi.hoisted(() => [] as string[])

// The provider checks signatures with the built-in keys; these tests sign with their own.
vi.mock('./update-sources', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./update-sources')>()
  return {
    ...actual,
    verifyUpdateFile: (name: string, file: Uint8Array, signature: Uint8Array) =>
      actual.verifyUpdateFile(name, file, signature, releaseKeys),
    verifySourceList: (envelope: unknown, minSerial: number) =>
      actual.verifySourceList(envelope, minSerial, sourcesKeys),
    parseSourceList: (body: string, minSerial: number) =>
      actual.parseSourceList(body, minSerial, sourcesKeys),
  }
})

const release = generateKeyPairSync('ed25519')
releaseKeys.push(
  Buffer.from(release.publicKey.export({ format: 'jwk' }).x!, 'base64url').toString('base64'),
)
const sourcesKey = generateKeyPairSync('ed25519')
sourcesKeys.push(
  Buffer.from(sourcesKey.publicKey.export({ format: 'jwk' }).x!, 'base64url').toString('base64'),
)

const NAME = 'latest-mac.yml'
const KETTU = 'https://yuyu-code-download.anzhiyu.com'
const CN_MIRROR = 'https://yuyu-code-download.anzhiyu.site'
const GITHUB = GITHUB_SOURCE.url

function updateFile(version: string): Buffer {
  return Buffer.from(
    `version: ${version}\nfiles:\n  - url: Kettu-${version}.zip\n    sha512: c2hh\n`,
  )
}

function signatureOf(file: Buffer): Buffer {
  const message = Buffer.concat([Buffer.from(`${NAME}\n`), file])
  return Buffer.from(`${sign(null, message, release.privateKey).toString('base64')}\n`)
}

/** What each source serves as its latest release; a source left out answers 404 to everything. */
function served(latest: Record<string, string>): Map<string, Buffer> {
  const files = new Map<string, Buffer>()
  for (const [base, version] of Object.entries(latest)) {
    const file = updateFile(version)
    files.set(`${base}/latest/download/${NAME}`, file)
    files.set(`${base}/download/v${version}/${NAME}`, file)
    files.set(`${base}/download/v${version}/${NAME}.sig`, signatureOf(file))
  }
  return files
}

class FakeToken {
  cancelled = false
  cancel(): void {
    this.cancelled = true
  }
  dispose(): void {}
}

const quiet: Logger = { debug() {}, info() {}, warn() {}, error() {} }

interface DownloadRequest {
  url: string
  headers: Record<string, string>
}

function signedSourcesPayload(
  channels?: ReleaseChannelsPolicy,
  serial = 1,
  sources: Array<{ id: string; url: string }> = [
    { id: 'kettu', url: KETTU },
    { id: 'github', url: GITHUB },
  ],
): Buffer {
  const doc = {
    serial,
    sources,
    connectTimeoutSeconds: 10,
    stallSeconds: 15,
    ...(channels ? { channels } : {}),
  }
  const bytes = Buffer.from(JSON.stringify(doc))
  return Buffer.from(
    JSON.stringify({
      payload: bytes.toString('base64url'),
      signature: sign(null, bytes, sourcesKey.privateKey).toString('base64url'),
    }),
  )
}

function addSignedVersion(files: Map<string, Buffer>, base: string, version: string): void {
  const file = updateFile(version)
  files.set(`${base}/download/v${version}/${NAME}`, file)
  files.set(`${base}/download/v${version}/${NAME}.sig`, signatureOf(file))
}

interface CheckOptions {
  choice?: SourceChoice
  channel?: UpdateChannel
  rolloutSeed?: string
  manual?: boolean
  resumeVersion?: string
  readyVersion?: string | null
  sourcesJson?: Buffer
  cachedList?: SignedSourceList | null
  fetch?: (url: string, init: RequestInit) => Promise<Response>
  failUrls?: RegExp[]
  strictQueryHosts?: Record<string, ReadonlySet<string>>
}

function createProviderHarness(
  current: string,
  files: Map<string, Buffer>,
  options: CheckOptions = {},
) {
  const asked: DownloadRequest[] = []
  let savedList: SignedSourceList | null = options.cachedList ?? null
  const executor = {
    downloadToBuffer: async (
      url: URL,
      opts?: { headers?: Record<string, string> },
    ): Promise<Buffer> => {
      asked.push({ url: url.href, headers: opts?.headers ?? {} })
      if (options.failUrls?.some((pattern) => pattern.test(url.href))) {
        throw new Error(`Network unreachable: ${url.href}`)
      }
      const allowedParams = options.strictQueryHosts?.[url.origin]
      if (allowedParams) {
        for (const key of url.searchParams.keys()) {
          if (!allowedParams.has(key)) {
            throw Object.assign(new Error(`HttpError: 400 Bad Request ${url.href}`), {
              statusCode: 400,
            })
          }
        }
      }
      const cleanUrl = `${url.origin}${url.pathname}`
      if (
        cleanUrl === 'https://yuyu-code-download.anzhiyu.com/sources.json' &&
        options.sourcesJson
      ) {
        return options.sourcesJson
      }
      const file = files.get(cleanUrl)
      if (file) return file
      throw Object.assign(new Error(`HttpError: 404 Not Found ${url.href}`), { statusCode: 404 })
    },
  }
  class FakeProvider {
    protected readonly executor = executor
    protected getDefaultChannelName(): string {
      return 'latest-mac'
    }
  }
  let run: SourceRun | null = null
  const Sources = sourcesProvider(
    FakeProvider as unknown as typeof Provider,
    FakeToken as unknown as typeof CancellationToken,
    {
      current,
      userAgent: 'Kettu/test',
      log: quiet,
      choice: () => options.choice ?? 'auto',
      channel: () => options.channel ?? 'stable',
      rolloutSeed: () => options.rolloutSeed ?? '0123456789abcdef0123456789abcdef',
      manual: () => options.manual ?? false,
      resumeVersion: () => options.resumeVersion,
      readyVersion: () => options.readyVersion ?? null,
      now: () => 1_700_000_000_000,
      fetch: options.fetch,
      cachedList: () => savedList,
      saveList: (list) => {
        savedList = list
      },
      checked: (r) => {
        run = r
      },
      downloadSource: () => null,
      downloader: () => {},
    },
  )
  const provider = new Sources(null, null, {} as never)
  return {
    async runCheck() {
      run = null
      const info = await provider.getLatestVersion()
      return {
        version: info.version,
        files: info.files,
        source: (run as SourceRun | null)?.current.id ?? null,
        asked,
      }
    },
  }
}

async function check(current: string, files: Map<string, Buffer>, options: CheckOptions = {}) {
  return createProviderHarness(current, files, options).runCheck()
}

describe('checking the sources in auto mode', () => {
  it('moves on to GitHub when the download service answers 404, as it does while lagging', async () => {
    const result = await check('0.1.20', served({ [GITHUB]: '0.1.23' }))
    expect(result).toMatchObject({ version: '0.1.23', source: 'github' })
  })

  it('moves on to GitHub when the download service offers an older release than this one', async () => {
    const result = await check('0.1.20', served({ [KETTU]: '0.1.19', [GITHUB]: '0.1.23' }))
    expect(result).toMatchObject({ version: '0.1.23', source: 'github' })
  })

  it('moves on to GitHub when the download service has no signature for its release', async () => {
    const files = served({ [KETTU]: '0.1.22', [GITHUB]: '0.1.23' })
    files.delete(`${KETTU}/download/v0.1.22/${NAME}.sig`)
    const result = await check('0.1.20', files)
    expect(result).toMatchObject({ version: '0.1.23', source: 'github' })
  })

  it('takes the download service release without asking GitHub', async () => {
    const result = await check('0.1.20', served({ [KETTU]: '0.1.22', [GITHUB]: '0.1.23' }))
    expect(result).toMatchObject({ version: '0.1.22', source: 'kettu' })
    expect(result.asked.some((req) => req.url.startsWith(GITHUB))).toBe(false)
  })

  it('adds cache-bypassing query and headers to mutable source lists and latest manifests', async () => {
    const result = await check('0.1.20', served({ [KETTU]: '0.1.22' }))
    const mutable = result.asked.filter(
      (req) => req.url.includes('/sources.json') || req.url.includes(`/latest/download/${NAME}`),
    )
    expect(mutable.length).toBeGreaterThanOrEqual(2)
    const allowed = new Set(['v', 't', '_'])
    for (const req of mutable) {
      const parsed = new URL(req.url)
      expect(parsed.searchParams.get('t')).toBeTruthy()
      expect(parsed.searchParams.has('noCache')).toBe(false)
      for (const key of parsed.searchParams.keys()) {
        expect(allowed.has(key)).toBe(true)
      }
      expect(req.headers['Cache-Control']).toBe('no-cache')
      expect(req.headers['Pragma']).toBe('no-cache')
    }
    const immutable = result.asked.filter((req) => req.url.includes('/download/v0.1.22/'))
    expect(immutable.length).toBeGreaterThanOrEqual(1)
    for (const req of immutable) {
      const parsed = new URL(req.url)
      expect(parsed.searchParams.has('t')).toBe(false)
      expect(parsed.searchParams.has('noCache')).toBe(false)
    }
  })

  it('falls through to GitHub when the download service matches the running version', async () => {
    const result = await check('0.1.37', served({ [KETTU]: '0.1.37', [GITHUB]: '0.1.39' }))
    expect(result).toMatchObject({ version: '0.1.39', source: 'github' })
  })

  it('falls through to GitHub when the download service matches the already-ready version', async () => {
    const result = await check('0.1.37', served({ [KETTU]: '0.1.38', [GITHUB]: '0.1.39' }), {
      readyVersion: '0.1.38',
    })
    expect(result).toMatchObject({ version: '0.1.39', source: 'github' })
  })

  it('keeps the lagging non-downgrade source when GitHub fails', async () => {
    const result = await check('0.1.37', served({ [KETTU]: '0.1.38' }), {
      readyVersion: '0.1.38',
      failUrls: [new RegExp(`^${GITHUB}`)],
    })
    expect(result).toMatchObject({ version: '0.1.38', source: 'kettu' })
  })

  it('checks all sources and picks the highest version on manual checks, keeping earlier equal source', async () => {
    const higher = await check('0.1.20', served({ [KETTU]: '0.1.22', [GITHUB]: '0.1.23' }), {
      manual: true,
    })
    expect(higher).toMatchObject({ version: '0.1.23', source: 'github' })

    const equal = await check('0.1.20', served({ [KETTU]: '0.1.23', [GITHUB]: '0.1.23' }), {
      manual: true,
    })
    expect(equal).toMatchObject({ version: '0.1.23', source: 'kettu' })
    expect(equal.asked.some((req) => req.url.startsWith(GITHUB))).toBe(true)

    const fallback = await check('0.1.20', served({ [KETTU]: '0.1.22' }), {
      manual: true,
      failUrls: [new RegExp(`^${GITHUB}`)],
    })
    expect(fallback).toMatchObject({ version: '0.1.22', source: 'kettu' })
  })

  it('uses the second mirror with ?t= when primary fails and the mirror only allows v, t, _ params', async () => {
    const threeSources = [
      { id: 'kettu', url: KETTU },
      { id: 'cn-mirror', url: CN_MIRROR },
      { id: 'github', url: GITHUB },
    ]
    const result = await check('0.1.20', served({ [CN_MIRROR]: '0.2.0', [GITHUB]: '0.2.0' }), {
      sourcesJson: signedSourcesPayload(undefined, 1, threeSources),
      failUrls: [new RegExp(`^${KETTU}/latest/`)],
      strictQueryHosts: { [CN_MIRROR]: new Set(['v', 't', '_']) },
    })
    expect(result).toMatchObject({ version: '0.2.0', source: 'cn-mirror' })
    expect(result.asked.some((req) => req.url.startsWith(GITHUB))).toBe(false)
    const mirrorManifestReq = result.asked.find((req) =>
      req.url.startsWith(`${CN_MIRROR}/latest/download/${NAME}`),
    )
    expect(mirrorManifestReq).toBeDefined()
    expect(new URL(mirrorManifestReq!.url).searchParams.get('t')).toBeTruthy()
    expect(new URL(mirrorManifestReq!.url).searchParams.has('noCache')).toBe(false)
  })

  it('never contacts primary or second mirror in github-only mode even with a cached three-source list', async () => {
    const threeSources = [
      { id: 'kettu', url: KETTU },
      { id: 'cn-mirror', url: CN_MIRROR },
      { id: 'github', url: GITHUB },
    ]
    const signed = signedSourcesPayload(undefined, 1, threeSources)
    const cached = JSON.parse(signed.toString('utf8')) as SignedSourceList
    const files = served({ [KETTU]: '0.2.0', [CN_MIRROR]: '0.2.0', [GITHUB]: '0.2.0' })

    const stable = await check('0.1.20', files, {
      choice: 'github',
      cachedList: cached,
      sourcesJson: signed,
    })
    expect(stable).toMatchObject({ version: '0.2.0', source: 'github' })
    expect(
      stable.asked.some((req) => req.url.startsWith(KETTU) || req.url.startsWith(CN_MIRROR)),
    ).toBe(false)
  })
})

describe('signed channel policy, rollout bucketing, circuit-breaker, and beta discovery', () => {
  it.each([
    ['0.1.82', '0.1.82'],
    ['0.1.83', '0.1.81'],
  ])('resumes only the requested version when %s is at zero rollout', async (version, expected) => {
    const sourcesJson = signedSourcesPayload({
      stable: { version, fallbackVersion: '0.1.81', rolloutPercent: 0, paused: false },
      beta: { version: null, paused: false },
      blockedVersions: [],
    })
    const result = await check('0.1.81', served({ [KETTU]: version }), {
      resumeVersion: '0.1.82',
      sourcesJson,
    })
    expect(result.version).toBe(expected)
  })

  it('enforces local rollout bucketing without bypassing onto GitHub, while manual checks bypass rollout', async () => {
    const seed = '11111111111111111111111111111111'
    const bucket = rolloutBucket(seed, '0.2.0')
    const files = served({ [KETTU]: '0.2.0', [GITHUB]: '0.2.0' })
    const sourcesJson = signedSourcesPayload({
      stable: {
        version: '0.2.0',
        fallbackVersion: '0.1.20',
        rolloutPercent: bucket,
        paused: false,
      },
      beta: { version: '0.2.1', paused: false },
      blockedVersions: [],
    })

    // Auto check outside bucket stays on current version and never asks GitHub.
    const held = await check('0.1.20', files, {
      channel: 'stable',
      rolloutSeed: seed,
      manual: false,
      sourcesJson,
    })
    expect(held.version).toBe('0.1.20')
    expect(held.source).toBeNull()
    expect(held.asked.some((req) => req.url.startsWith(GITHUB))).toBe(false)
    expect(held.asked.some((req) => req.url.includes('/latest/download/'))).toBe(false)
    // Rollout seed is strictly local and never leaks into headers or URLs.
    expect(JSON.stringify(held.asked)).not.toContain(seed)

    // Manual check bypasses rollout percentage and fetches pinned target version.
    const manual = await check('0.1.20', files, {
      channel: 'stable',
      rolloutSeed: seed,
      manual: true,
      sourcesJson,
    })
    expect(manual).toMatchObject({ version: '0.2.0', source: 'kettu' })
    expect(manual.asked.some((req) => req.url.includes('/download/v0.2.0/'))).toBe(true)
    expect(manual.asked.some((req) => req.url.includes('/latest/download/'))).toBe(false)
    expect(JSON.stringify(manual.asked)).not.toContain(seed)
  })

  it('enforces paused and blocked versions on both auto and manual checks without falling through to GitHub', async () => {
    const files = served({ [KETTU]: '0.2.0', [GITHUB]: '0.2.0' })
    addSignedVersion(files, KETTU, '0.1.25')

    const pausedJson = signedSourcesPayload({
      stable: {
        version: '0.2.0',
        fallbackVersion: '0.1.25',
        rolloutPercent: 100,
        paused: true,
      },
      beta: { version: null, paused: true },
      blockedVersions: [],
    })
    const pausedManual = await check('0.1.20', files, {
      channel: 'stable',
      manual: true,
      sourcesJson: pausedJson,
    })
    expect(pausedManual).toMatchObject({ version: '0.1.25', source: 'kettu' })
    expect(pausedManual.asked.some((req) => req.url.startsWith(GITHUB))).toBe(false)

    const blockedJson = signedSourcesPayload({
      stable: {
        version: '0.2.0',
        fallbackVersion: '0.1.20',
        rolloutPercent: 100,
        paused: false,
      },
      beta: { version: '0.2.0', paused: false },
      blockedVersions: ['0.2.0'],
    })
    const blockedManual = await check('0.1.20', files, {
      channel: 'stable',
      manual: true,
      sourcesJson: blockedJson,
    })
    expect(blockedManual.version).toBe('0.1.20')
    expect(blockedManual.source).toBeNull()
    expect(blockedManual.asked.some((req) => req.url.startsWith(GITHUB))).toBe(false)
  })

  it('fails over across sources for the pinned policy target version without reading /latest', async () => {
    const files = new Map<string, Buffer>()
    addSignedVersion(files, GITHUB, '0.2.0')
    addSignedVersion(files, GITHUB, '0.2.5')
    const sourcesJson = signedSourcesPayload({
      stable: {
        version: '0.2.0',
        fallbackVersion: '0.1.9',
        rolloutPercent: 100,
        paused: false,
      },
      beta: { version: '0.2.5', paused: false },
      blockedVersions: [],
    })

    // Primary mirror has no 0.2.0 file; fails over to GitHub for pinned v0.2.0 only.
    const result = await check('0.1.20', files, {
      channel: 'stable',
      sourcesJson,
    })
    expect(result).toMatchObject({ version: '0.2.0', source: 'github' })
    expect(result.asked.some((req) => req.url.includes(`${GITHUB}/download/v0.2.0/`))).toBe(true)
    expect(result.asked.some((req) => req.url.includes('/latest/download/'))).toBe(false)
  })

  it('reads beta/latest/download on non-GitHub sources when signed sources.json lacks channels', async () => {
    const files = new Map<string, Buffer>()
    const betaFile = updateFile('0.2.1')
    files.set(`${KETTU}/beta/latest/download/${NAME}`, betaFile)
    files.set(`${KETTU}/download/v0.2.1/${NAME}`, betaFile)
    files.set(`${KETTU}/download/v0.2.1/${NAME}.sig`, signatureOf(betaFile))

    const result = await check('0.1.20', files, {
      channel: 'beta',
      sourcesJson: signedSourcesPayload(),
    })
    expect(result).toMatchObject({ version: '0.2.1', source: 'kettu' })
    expect(result.asked.some((req) => req.url.includes('/beta/latest/download/'))).toBe(true)
  })

  it('uses conditional ETag GitHub Releases discovery in GitHub-only beta mode and verifies Ed25519', async () => {
    const files = new Map<string, Buffer>()
    addSignedVersion(files, GITHUB, '0.2.3')
    const apiRequests: Array<{ url: string; ifNoneMatch: string | null }> = []
    let callCount = 0
    const apiFetch = async (url: string, init: RequestInit): Promise<Response> => {
      callCount++
      const headers = new Headers(init.headers)
      apiRequests.push({ url, ifNoneMatch: headers.get('if-none-match') })
      if (callCount === 1) {
        return new Response(
          JSON.stringify([
            { tag_name: 'v0.2.9', draft: true, prerelease: true },
            { tag_name: 'v0.2.3', draft: false, prerelease: true },
            { tag_name: 'v0.2.1', draft: false, prerelease: false },
          ]),
          {
            status: 200,
            headers: { etag: 'W/"beta-etag-1"', 'content-type': 'application/json' },
          },
        )
      }
      return new Response(null, { status: 304, headers: { etag: 'W/"beta-etag-1"' } })
    }

    const cachedWithChannels = JSON.parse(
      signedSourcesPayload({
        stable: { version: '0.1.20', fallbackVersion: null, rolloutPercent: 0, paused: true },
        beta: { version: null, paused: true },
        blockedVersions: ['0.2.3'],
      }).toString('utf8'),
    ) as SignedSourceList

    const harness = createProviderHarness('0.1.20', files, {
      choice: 'github',
      channel: 'beta',
      cachedList: cachedWithChannels,
      fetch: apiFetch,
    })

    const first = await harness.runCheck()
    expect(first).toMatchObject({ version: '0.2.3', source: 'github' })
    expect(first.asked.some((req) => req.url.startsWith(KETTU))).toBe(false)
    // yuyu: our repository, GITHUB_REPOSITORY
    expect(apiRequests[0]).toEqual({
      url: 'https://api.github.com/repos/yuyu-works/yuyu-code/releases?per_page=10',
      ifNoneMatch: null,
    })

    const second = await harness.runCheck()
    expect(second).toMatchObject({ version: '0.2.3', source: 'github' })
    expect(apiRequests[1]).toEqual({
      url: 'https://api.github.com/repos/yuyu-works/yuyu-code/releases?per_page=10',
      ifNoneMatch: 'W/"beta-etag-1"',
    })
  })
})

describe('logUpdaterError', () => {
  it('logs a manifest with no files as a warning and other failures as errors', () => {
    const logger = { warn: vi.fn(), error: vi.fn() }
    logUpdaterError(logger, 'latest-mac.yml lists no files with their checksums')
    logUpdaterError(logger, 'connection reset')
    expect(logger.warn).toHaveBeenCalledTimes(1)
    expect(logger.error).toHaveBeenCalledWith('connection reset')
  })
})
