// The signed list can leave everybody on an old version, so these check what the tool that writes
// it refuses, and that a list gone wrong can be put right: the app's own update code reads each one.

import { execFileSync } from 'node:child_process'
import { generateKeyPairSync, sign, type KeyPairKeyObjectResult } from 'node:crypto'
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import type { CancellationToken, Provider } from 'electron-updater'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { UpdateChannel } from '@shared/updates'
import { change, main, nextSerial } from '../../../tools/yuyu/update-rollout.mjs'
import { sourcesProvider } from '../update-provider'
import * as client from '../update-sources'

const keys = vi.hoisted(() => ({ release: [] as string[], sources: [] as string[] }))

vi.mock('../update-sources', async (importOriginal) => {
  const actual = await importOriginal<typeof client>()
  return {
    ...actual,
    verifyUpdateFile: (name: string, file: Uint8Array, signature: Uint8Array) =>
      actual.verifyUpdateFile(name, file, signature, keys.release),
    verifySourceList: (envelope: unknown, minSerial: number) =>
      actual.verifySourceList(envelope, minSerial, keys.sources),
    parseSourceList: (body: string, minSerial: number) =>
      actual.parseSourceList(body, minSerial, keys.sources),
  }
})

const pemOf = ({ privateKey }: KeyPairKeyObjectResult): string =>
  privateKey.export({ type: 'pkcs8', format: 'pem' }).toString()
const rawOf = ({ publicKey }: KeyPairKeyObjectResult): string =>
  Buffer.from(publicKey.export({ format: 'jwk' }).x!, 'base64url').toString('base64')

const releaseKey = generateKeyPairSync('ed25519')
const sourcesKey = generateKeyPairSync('ed25519')
keys.release.push(rawOf(releaseKey))
keys.sources.push(rawOf(sourcesKey))

const D = client.DOWNLOADS_URL
const CN_MIRROR = 'https://yuyu-code-download.anzhiyu.site'
const G = client.GITHUB_SOURCE.url
const THREE_SOURCES = [
  { id: 'kettu', url: D },
  { id: 'cn-mirror', url: CN_MIRROR },
  { id: 'github', url: G },
]
const FEEDS = ['latest-mac.yml', 'latest.yml', 'latest-linux.yml', 'latest-linux-arm64.yml']
const NOW = 1_800_000_000_000

/** What both sources serve, by address. */
let online: Map<string, Buffer>
let latest: Record<string, string>

function publish(version: string, bases = [D, G]): void {
  for (const name of FEEDS) {
    const file = Buffer.from(`version: "${version}"\nfiles:\n  - url: app.zip\n    sha512: c2hh\n`)
    const signature = sign(null, client.updateFileMessage(name, file), releaseKey.privateKey)
    for (const base of bases) {
      online.set(`${base}/download/v${version}/${name}`, file)
      online.set(
        `${base}/download/v${version}/${name}.sig`,
        Buffer.from(`${signature.toString('base64')}\n`),
      )
    }
  }
}

function makeLatest(version: string, bases = [D, G]): void {
  for (const base of bases) {
    latest[base] = version
    for (const name of FEEDS) {
      online.set(
        `${base}/latest/download/${name}`,
        online.get(`${base}/download/v${version}/${name}`)!,
      )
    }
  }
}

/** Runs the tool; what it signs goes live, as the service's own command would put it. */
async function tool(line: string, key: string | undefined = pemOf(sourcesKey)): Promise<string> {
  const said: string[] = []
  let written = ''
  await main(line.split(' '), {
    client,
    fetch: async (url) => {
      if (`${url}`.startsWith(CN_MIRROR)) {
        throw new Error(`unexpected request to unreachable mirror: ${url}`)
      }
      const base = [D, G].find((one) => `${url}` === `${one}/latest`)
      if (base) {
        const location = `${base}/tag/v${latest[base]}`
        return new Response(null, { status: 302, headers: { location } })
      }
      const file = online.get(`${url}`)
      return file ? new Response(new Uint8Array(file)) : new Response(null, { status: 404 })
    },
    now: () => NOW,
    key,
    say: (text) => said.push(text),
    write: (text) => (written += text),
  })
  if (written) online.set(client.SOURCES_URL, Buffer.from(written))
  return said.join('\n')
}

/** Puts a list live that the tool would not have made, signed all the same. */
function signByHand(list: unknown, pair = sourcesKey): void {
  const bytes = Buffer.from(JSON.stringify(list))
  const signature = sign(null, bytes, pair.privateKey).toString('base64url')
  online.set(
    client.SOURCES_URL,
    Buffer.from(JSON.stringify({ payload: bytes.toString('base64url'), signature })),
  )
}

/** The serial the live list says it was made from, which only the service reads. */
const madeFrom = (): unknown => {
  const { payload } = JSON.parse(online.get(client.SOURCES_URL)!.toString()) as { payload: string }
  return (JSON.parse(Buffer.from(payload, 'base64url').toString()) as { after: unknown }).after
}

const live = (): client.SourceList => {
  const parsed = client.parseSourceList(online.get(client.SOURCES_URL)!.toString(), 0)
  if (!parsed.ok) throw new Error(parsed.reason)
  return parsed.list
}

/** An installed app, which keeps the last list it took, and the version a check finds for it. */
function install(current: string, channel: UpdateChannel = 'stable') {
  let kept: client.SignedSourceList | null = null
  let manual = false
  class Base {
    protected readonly executor = {
      downloadToBuffer: async (url: URL): Promise<Buffer> => {
        const file = online.get(`${url.origin}${url.pathname}`)
        if (file) return file
        throw Object.assign(new Error('404'), { statusCode: 404 })
      },
    }
    protected getDefaultChannelName(): string {
      return 'latest-mac'
    }
  }
  class Token {
    cancel(): void {}
    dispose(): void {}
  }
  const Sources = sourcesProvider(
    Base as unknown as typeof Provider,
    Token as unknown as typeof CancellationToken,
    {
      current,
      userAgent: 'test',
      log: { debug() {}, info() {}, warn() {}, error() {} },
      choice: () => 'auto',
      channel: () => channel,
      rolloutSeed: () => 'seed',
      manual: () => manual,
      cachedList: () => kept,
      saveList: (list) => (kept = list),
      checked: () => {},
      downloadSource: () => null,
      downloader: () => {},
    },
  )
  const provider = new Sources(null, null, {} as never)
  return async (asked = false): Promise<string> => {
    manual = asked
    return (await provider.getLatestVersion()).version
  }
}

const policy = (
  stable: Partial<client.StableChannelPolicy>,
  rest: Partial<client.ReleaseChannelsPolicy> = {},
): client.ReleaseChannelsPolicy => ({
  stable: {
    version: '0.2.0',
    fallbackVersion: null,
    rolloutPercent: 100,
    paused: false,
    ...stable,
  },
  beta: { version: null, paused: false },
  blockedVersions: [],
  ...rest,
})

beforeEach(() => {
  online = new Map()
  latest = {}
  for (const version of ['0.1.0', '0.2.0', '0.3.0', '0.4.0']) publish(version)
  makeLatest('0.2.0')
})

describe('a change to the rollout', () => {
  it('offers a new version with the last one everybody got behind it', () => {
    const first = change(null, 'stable', '0.2.0')
    expect(first).toEqual(policy({}))
    const some = change(first, 'stable', '0.3.0', '20')
    expect(some).toEqual(policy({ version: '0.3.0', fallbackVersion: '0.2.0', rolloutPercent: 20 }))
    // 0.3.0 never reached everybody, and was stopped: it is not what others fall back to.
    for (const stopped of [some, change(some, 'pause'), change(some, 'block', '0.3.0')]) {
      expect(change(stopped, 'stable', '0.4.0')?.stable).toEqual({
        version: '0.4.0',
        fallbackVersion: '0.2.0',
        rolloutPercent: 100,
        paused: false,
      })
    }
  })

  it('ends a beta that stable has caught up with, so pausing stable stops it', () => {
    const beta = change(policy({}), 'beta', '0.3.0')
    expect(beta?.beta.version).toBe('0.3.0')
    expect(change(beta, 'stable', '0.3.0')?.beta.version).toBeNull()
    expect(change(beta, 'stable', '0.2.1')?.beta.version).toBe('0.3.0')
  })

  it.each([
    ['stable', '0.2'],
    ['stable', 'v0.3.0'],
    ['stable', '0.3.0-beta.1'],
    ['stable', '0.03.0'],
    ['stable', undefined],
    ['stable', '0.2.0'],
    ['stable', '0.1.0'],
    ['stable', '0.5.0'],
    ['stable', '0.3.0', '101'],
    ['stable', '0.3.0', '20%'],
    ['stable', '0.3.0', '-1'],
    ['stable', '0.3.0', '2.5'],
    ['percent', undefined],
    ['percent', '1e2'],
    ['percent', '20', '20'],
    ['beta', '0.2.0'],
    ['beta', '0.5.0'],
    ['pause', 'android'],
    ['pause', 'beta'],
    ['block', '0.3.0'],
    ['off', 'stable'],
    ['Stable', '0.3.0'],
  ])('refuses %s %s %s', (action, value, percent?: string) => {
    expect(() =>
      change(policy({}, { blockedVersions: ['0.5.0'] }), action, value, percent),
    ).toThrow()
  })

  it('needs a stable version first', () => {
    for (const action of ['percent', 'beta', 'pause', 'resume', 'block', 'unblock']) {
      expect(() => change(null, action, '0.2.0')).toThrow('there is no rollout')
    }
  })
})

describe('signing a list', () => {
  it('shows the change and writes nothing without the key', async () => {
    const said = await tool('stable 0.3.0 --percent 20 --from none', '')
    expect(said).toContain('0.3.0, 20%')
    expect(said).toContain('nothing is signed')
    expect(online.has(client.SOURCES_URL)).toBe(false)
  })

  it('takes only the key the app knows for lists', async () => {
    for (const pem of [pemOf(releaseKey), pemOf(generateKeyPairSync('ed25519'))]) {
      await expect(tool('stable 0.2.0 --from none', pem)).rejects.toThrow('signature')
    }
    await expect(tool('stable 0.2.0 --from none', 'x')).rejects.toThrow('not a PEM')
    expect(online.has(client.SOURCES_URL)).toBe(false)
  })

  it('offers only what every source has, signed and under its own name', async () => {
    await tool('stable 0.2.0 --from none')
    const before = online.get(client.SOURCES_URL)
    await expect(tool('stable 0.9.0')).rejects.toThrow('not published')
    publish('0.9.0', [D])
    await expect(tool('stable 0.9.0')).rejects.toThrow(`not published: ${G}`)
    online.set(`${D}/download/v0.3.0/latest.yml`, Buffer.from('version: "0.3.0"\n'))
    await expect(tool('beta 0.3.0')).rejects.toThrow('signature')
    for (const end of ['latest.yml', 'latest.yml.sig']) {
      online.set(`${D}/download/v0.3.0/${end}`, online.get(`${D}/download/v0.4.0/${end}`)!)
    }
    await expect(tool('stable 0.3.0')).rejects.toThrow('for 0.4.0, not 0.3.0')
    expect(online.get(client.SOURCES_URL)).toBe(before)
  })

  it('only ever raises the serial', async () => {
    expect(nextSerial(0, NOW)).toBe(NOW / 1000)
    expect(nextSerial(NOW / 1000, NOW)).toBe(NOW / 1000 + 1)
    expect(nextSerial(NOW, NOW)).toBe(NOW + 1)
    await tool('stable 0.2.0 --from none')
    const first = live().serial
    expect(madeFrom()).toBe(0)
    await tool('pause')
    expect(live().serial).toBe(first + 1)
    expect(madeFrom()).toBe(first)
    await expect(tool('pause')).rejects.toThrow('changes nothing')
    await expect(tool('off --from none')).rejects.toThrow('is live')
  })
})

describe('what installed apps do', () => {
  it('follow a rollout through its steps', async () => {
    await tool('stable 0.2.0 --from none')
    publish('0.3.0')
    makeLatest('0.3.0')
    const app = install('0.1.0')
    const tester = install('0.1.0', 'beta')
    expect(await app()).toBe('0.2.0')
    await tool('beta 0.3.0')
    expect([await app(), await tester()]).toEqual(['0.2.0', '0.3.0'])
    await tool('stable 0.3.0 --percent 0')
    expect([await app(), await app(true)]).toEqual(['0.2.0', '0.3.0'])
    await tool('percent 100')
    expect(await app()).toBe('0.3.0')
    await tool('pause')
    expect([await app(), await app(true), await tester()]).toEqual(['0.2.0', '0.2.0', '0.2.0'])
    await tool('resume')
    expect(await app()).toBe('0.3.0')
    await tool('block 0.3.0')
    expect([await app(true), await tester()]).toEqual(['0.2.0', '0.2.0'])
    await tool('stable 0.4.0')
    expect(await app()).toBe('0.4.0')
    // Nobody goes back.
    expect(await install('0.4.0')()).toBe('0.4.0')
  })

  it('stop at the last good release when the latest is bad and there was no list', async () => {
    makeLatest('0.3.0')
    expect(await install('0.1.0')()).toBe('0.3.0')
    await tool('stable 0.2.0 --from none')
    expect([await install('0.1.0')(), await install('0.2.0')(true)]).toEqual(['0.2.0', '0.2.0'])
    // 0.3.0 is still the latest release, so ending the rollout would let it out again.
    await expect(tool('off')).rejects.toThrow('off 0.3.0')
    makeLatest('0.4.0')
    await expect(tool('off 0.3.0')).rejects.toThrow('is 0.4.0, not 0.3.0')
    expect(await tool('off 0.4.0')).toContain('everyone is offered the latest release, 0.4.0')
    expect(await install('0.2.0')()).toBe('0.4.0')
  })

  it.each([
    ['stable 0.3.0 --percent 5', 'pause'],
    ['stable 0.3.0 --percent 5', 'block 0.3.0'],
    ['stable 0.3.0', 'pause'],
    ['beta 0.3.0', 'pause beta'],
    ['beta 0.3.0', 'block 0.3.0'],
  ])('are not given a version that was stopped, with %s and %s, by off', async (offer, stop) => {
    await tool('stable 0.2.0 --from none')
    makeLatest('0.3.0')
    await tool(offer)
    await tool(stop)
    const app = install('0.2.0')
    for (const off of ['off', 'off 0.3.0']) {
      await expect(tool(off)).rejects.toThrow('0.3.0 is stopped')
    }
    // Either source is enough to let it out.
    makeLatest('0.4.0', [G])
    await expect(tool('off 0.4.0')).rejects.toThrow('0.3.0 is stopped')
    expect(await app()).toBe('0.2.0')
    makeLatest('0.4.0')
    await tool('stable 0.4.0')
    await tool('off')
    expect(await app()).toBe('0.4.0')
  })

  it('are all given a version by off once everyone is offered it, or when it is named', async () => {
    await tool('stable 0.2.0 --from none')
    makeLatest('0.3.0')
    await tool('stable 0.3.0 --percent 20')
    await expect(tool('off')).rejects.toThrow('not everyone was offered it yet')
    const some = online.get(client.SOURCES_URL)!
    await tool('off 0.3.0')
    expect(live().channels).toBeUndefined()
    online.set(client.SOURCES_URL, some)
    await tool('percent 100')
    await tool('off')
    expect(live().channels).toBeUndefined()
  })
})

describe('a list gone wrong', () => {
  const stuck = (over: object = {}) => ({
    serial: 5,
    sources: [{ id: 'kettu', url: D }],
    connectTimeoutSeconds: 10,
    stallSeconds: 15,
    channels: policy({ version: '9.9.9' }),
    ...over,
  })

  it('that the app refuses changes nothing for it', async () => {
    await tool('stable 0.2.0 --from none')
    const app = install('0.1.0')
    expect(await app()).toBe('0.2.0')
    for (const body of ['', '<html>', '{}']) {
      online.set(client.SOURCES_URL, Buffer.from(body))
      expect(await app()).toBe('0.2.0')
    }
    signByHand(stuck({ serial: NOW }), releaseKey)
    expect(await app()).toBe('0.2.0')
    // The tool takes no such list as its start, but makes a new one.
    await expect(tool('pause')).rejects.toThrow('refuses')
    await tool('stable 0.3.0 --from none')
    expect(await app()).toBe('0.3.0')
  })

  it('that names a version nobody has is put right by the next one', async () => {
    const app = install('0.1.0')
    signByHand(stuck())
    await expect(app()).rejects.toThrow()
    await tool('off')
    expect(await app()).toBe('0.2.0')
  })

  it('that has the highest serial there can be is still replaced', async () => {
    const app = install('0.1.0')
    signByHand(stuck({ serial: Number.MAX_SAFE_INTEGER, channels: policy({ paused: true }) }))
    expect(await app()).toBe('0.1.0')
    await tool('resume')
    expect(live().serial).toBe(Number.MAX_SAFE_INTEGER)
    expect(await app()).toBe('0.2.0')
  })

  it('that leads to servers that are gone still reaches GitHub, and the next one ours', async () => {
    const app = install('0.1.0')
    const gone = [{ id: 'gone', url: 'https://gone.example' }]
    signByHand(stuck({ sources: gone, channels: policy({}) }))
    expect(await app()).toBe('0.2.0')
    await tool('percent 50')
    expect(live().sources).toEqual(THREE_SOURCES)
  })

  it('that was taken off the server is still kept by the app, until a new one', async () => {
    const app = install('0.1.0')
    signByHand(stuck({ channels: policy({ paused: true }) }))
    expect(await app()).toBe('0.1.0')
    online.delete(client.SOURCES_URL)
    expect(await app()).toBe('0.1.0')
    await expect(tool('off')).rejects.toThrow('--from none')
    await tool('off --from none')
    expect(await app()).toBe('0.2.0')
  })

  it('that was forgotten at a release holds people back, which show tells', async () => {
    await tool('stable 0.2.0 --from none')
    await expect(tool('show')).resolves.toContain('0.2.0, 100%')
    await tool('pause')
    await expect(tool('show')).resolves.toContain('Stable is paused')
    await tool('resume')
    await tool('percent 20')
    await expect(tool('show')).resolves.toContain('20% are')
    await tool('percent 100')
    const app = install('0.1.0')
    makeLatest('0.3.0')
    expect(await app()).toBe('0.2.0')
    await expect(tool('show')).rejects.toThrow('the latest release is 0.3.0')
    await tool('stable 0.3.0')
    expect(await app()).toBe('0.3.0')
    await expect(tool('show')).resolves.toContain('0.3.0, 100%')
  })
})

describe('the command itself', () => {
  const dirs: string[] = []
  afterEach(() => {
    for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
  })

  it('runs on Node.js alone, where the key is', () => {
    const root = fileURLToPath(new URL('../../../', import.meta.url))
    const dir = mkdtempSync(path.join(os.tmpdir(), 'yuyu-update-rollout-'))
    dirs.push(dir)
    for (const file of [
      'tools/yuyu/update-rollout.mjs',
      'tools/yuyu/app-code.mjs',
      'src/main/update-sources.ts',
      'src/shared/updates.ts',
      'src/shared/yuyu/brand.ts',
    ]) {
      mkdirSync(path.dirname(path.join(dir, file)), { recursive: true })
      copyFileSync(path.join(root, file), path.join(dir, file))
    }
    const pair = (raw: string) => ({ current: raw, next: raw })
    writeFileSync(
      path.join(dir, 'src/main/update-keys.json'),
      JSON.stringify({ release: pair(keys.release[0]!), sources: pair(keys.sources[0]!) }),
    )
    // Stands in for the network, with 0.2.0 published and no list.
    const files = Object.fromEntries([...online].map(([url, file]) => [url, file.toString()]))
    const network = path.join(dir, 'network.mjs')
    writeFileSync(
      network,
      `const files = ${JSON.stringify(files)}
globalThis.fetch = async (url) => new Response(files[url] ?? null, { status: url in files ? 200 : 404 })`,
    )
    const run = (env: NodeJS.ProcessEnv): string =>
      execFileSync(
        process.execPath,
        [
          '--import',
          pathToFileURL(network).href,
          path.join(dir, 'tools/yuyu/update-rollout.mjs'),
          ...'stable 0.2.0 --from none'.split(' '),
        ],
        { encoding: 'utf8', stdio: 'pipe', env: { ...process.env, NODE_OPTIONS: '', ...env } },
      )
    expect(run({})).toBe('')
    const parsed = client.parseSourceList(run({ SOURCES_KEY: pemOf(sourcesKey) }), 1)
    expect(parsed.ok && parsed.list.channels).toEqual(policy({}))
    expect(parsed.ok && parsed.list.sources).toEqual(THREE_SOURCES)
  })
})

describe('the second mirror in signed lists', () => {
  it('writes three sources while keeping BUILT_IN_SOURCES at two and prints them in show', async () => {
    expect(client.BUILT_IN_SOURCES.sources).toEqual([
      { id: 'kettu', url: D },
      { id: 'github', url: G },
    ])
    const noListShown = await tool('show')
    expect(noListShown).toContain('2 (built-in):')
    expect(noListShown).toContain(D)
    expect(noListShown).toContain(G)

    await tool('stable 0.2.0 --from none')
    expect(live().sources).toEqual(THREE_SOURCES)

    const shown = await tool('show')
    expect(shown).toContain('sources  3:')
    expect(shown).toContain(`cn-mirror (${CN_MIRROR})`)
  })

  it('re-signs when only sources change, reports the count change, and rejects a repeat', async () => {
    const twoSources = [
      { id: 'kettu', url: D },
      { id: 'github', url: G },
    ]
    signByHand({
      serial: 10,
      sources: twoSources,
      connectTimeoutSeconds: 10,
      stallSeconds: 15,
      channels: policy({}),
    })

    const preview = await tool('percent 100', '')
    expect(preview).toContain('sources  2:')
    expect(preview).toContain('sources  3:')
    expect(preview).toContain(`cn-mirror (${CN_MIRROR})`)
    expect(preview).toContain('Sources changed from 2 to 3; rollout unchanged.')
    expect(live().sources).toEqual(twoSources)

    const signedSaid = await tool('percent 100')
    expect(signedSaid).toContain('Sources changed from 2 to 3; rollout unchanged.')
    expect(live().sources).toEqual(THREE_SOURCES)
    expect(live().channels).toEqual(policy({}))
    await expect(tool('percent 100')).rejects.toThrow('that changes nothing')

    // Removing an extra source without changing the rollout also works and reports the count drop.
    signByHand({
      serial: live().serial + 1,
      sources: [
        { id: 'kettu', url: D },
        { id: 'cn-mirror', url: CN_MIRROR },
        { id: 'extra', url: 'https://extra.example' },
        { id: 'github', url: G },
      ],
      connectTimeoutSeconds: 10,
      stallSeconds: 15,
      channels: policy({}),
    })
    const shrinkPreview = await tool('percent 100', '')
    expect(shrinkPreview).toContain('Sources changed from 4 to 3; rollout unchanged.')
    await tool('percent 100')
    expect(live().sources).toEqual(THREE_SOURCES)
    await expect(tool('percent 100')).rejects.toThrow('that changes nothing')

    // Updating sources with no rollout active (off) also works once, then rejects a repeat.
    signByHand({
      serial: live().serial + 1,
      sources: twoSources,
      connectTimeoutSeconds: 10,
      stallSeconds: 15,
    })
    const offPreview = await tool('off', '')
    expect(offPreview).toContain('Sources changed from 2 to 3; rollout unchanged.')
    await tool('off')
    expect(live().sources).toEqual(THREE_SOURCES)
    expect(live().channels).toBeUndefined()
    await expect(tool('off')).rejects.toThrow('that changes nothing')
  })

  it('signs without ever contacting the second mirror when it is unreachable', async () => {
    let mirrorAttempts = 0
    const runWithBlockedMirror = async (line: string): Promise<string> => {
      const said: string[] = []
      let written = ''
      await main(line.split(' '), {
        client,
        fetch: async (url) => {
          if (`${url}`.startsWith(CN_MIRROR)) {
            mirrorAttempts++
            throw new Error('connect ECONNREFUSED')
          }
          const base = [D, G].find((one) => `${url}` === `${one}/latest`)
          if (base) {
            return new Response(null, {
              status: 302,
              headers: { location: `${base}/tag/v${latest[base]}` },
            })
          }
          const file = online.get(`${url}`)
          return file ? new Response(new Uint8Array(file)) : new Response(null, { status: 404 })
        },
        now: () => NOW,
        key: pemOf(sourcesKey),
        say: (text) => said.push(text),
        write: (text) => (written += text),
      })
      if (written) online.set(client.SOURCES_URL, Buffer.from(written))
      return said.join('\n')
    }

    await runWithBlockedMirror('stable 0.2.0 --from none')
    await runWithBlockedMirror('stable 0.3.0 --percent 20')
    await runWithBlockedMirror('percent 100')
    await runWithBlockedMirror('show')
    makeLatest('0.3.0')
    await runWithBlockedMirror('off')
    expect(mirrorAttempts).toBe(0)
    expect(live().sources).toEqual(THREE_SOURCES)
  })
})
