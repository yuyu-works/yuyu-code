import { createCipheriv, randomBytes } from 'node:crypto'
import { mkdtemp, readdir, readFile, rename, rm, stat, truncate, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { PageToKeep } from '@shared/session-pages'
import type { IdentityCipher } from './remote-identity'
import { pageHostId, pageSessionId, pageToKeep, SessionPages } from './session-pages'

const HOST = 'a'.repeat(32)
const OTHER = 'b'.repeat(32)
const known = (id: string, extra: { removed?: boolean; account?: string } = {}) => ({
  id,
  removed: false,
  ...extra,
})

const cipher: IdentityCipher = {
  available: async () => true,
  plainText: () => false,
  encrypt: async (text) => Buffer.from(`sealed:${text}`),
  decrypt: async (data) => ({
    result: data.toString().slice('sealed:'.length),
    shouldReEncrypt: false,
  }),
}

let root: string
let dir: string
let clock: number
const warn = vi.fn()

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'kettu-pages-'))
  dir = join(root, 'session-pages')
  clock = 1_700_000_000_000
  warn.mockClear()
})
afterEach(() => rm(root, { recursive: true, force: true }))

async function open(
  options: {
    maxHostBytes?: number
    cipher?: IdentityCipher
    hosts?: ReturnType<typeof known>[]
  } = {},
): Promise<SessionPages> {
  const pages = new SessionPages({
    dir,
    cipher: options.cipher ?? cipher,
    log: { warn },
    maxHostBytes: options.maxHostBytes,
    now: () => (clock += 1000),
  })
  await pages.hostsChanged(options.hosts ?? [known(HOST), known(OTHER)])
  return pages
}

const page = (sessionId: string, more: Partial<PageToKeep> = {}): PageToKeep => ({
  sessionId,
  updatedAt: 1,
  running: false,
  waiting: false,
  viewed: true,
  text: `text of ${sessionId}`,
  ...more,
})

const files = async (hostId = HOST): Promise<string[]> =>
  (await readdir(join(dir, hostId)).catch(() => [])).map((name) => join(dir, hostId, name))

const ids = async (pages: SessionPages, hostId = HOST): Promise<string[]> =>
  (await pages.list(hostId)).map(({ sessionId }) => sessionId).sort()

describe('SessionPages', () => {
  it('keeps pages over a restart, unreadable on disk and to other users', async () => {
    const pages = await open()
    expect(await pages.save(HOST, page('s1', { updatedAt: 7.5 }))).toBe(true)

    const [file] = await files()
    expect((await readFile(file!)).includes('text of s1')).toBe(false)
    if (process.platform !== 'win32') {
      expect((await stat(file!)).mode & 0o777).toBe(0o600)
      expect((await stat(join(dir, 'key'))).mode & 0o777).toBe(0o600)
      expect((await stat(dir)).mode & 0o777).toBe(0o700)
      expect((await stat(join(dir, HOST))).mode & 0o777).toBe(0o700)
    }
    const again = await open()
    expect(await again.list(HOST)).toEqual([
      { sessionId: 's1', updatedAt: 7.5, running: false, waiting: false },
    ])
    expect(await again.read(HOST, 's1')).toBe('text of s1')
    expect(await again.read(OTHER, 's1')).toBeNull()
  })

  it('keeps whether a page was running or waiting across a restart', async () => {
    const pages = await open()
    const state = { ...page('s1', { updatedAt: 7.5 }), running: true, waiting: true } as PageToKeep
    expect(await pages.save(HOST, state)).toBe(true)

    const expected = [{ sessionId: 's1', updatedAt: 7.5, running: true, waiting: true }]
    expect(await pages.list(HOST)).toEqual(expected)
    expect(await (await open()).list(HOST)).toEqual(expected)
  })

  it('reads a page kept before its state was recorded', async () => {
    const pages = await open()
    expect(await pages.save(HOST, page('legacy', { updatedAt: 7.5 }))).toBe(true)
    const key = Buffer.from(
      (await readFile(join(dir, 'key'))).toString().slice('sealed:'.length),
      'base64',
    )
    const header = Buffer.alloc(12)
    Buffer.from('YYP1').copy(header)
    header.writeDoubleBE(7.5, 4)
    const iv = randomBytes(12)
    const cipher = createCipheriv('aes-256-gcm', key, iv)
    cipher.setAAD(Buffer.concat([Buffer.from(`${HOST}/legacy/`), header]))
    const body = Buffer.concat([cipher.update('earlier page', 'utf8'), cipher.final()])
    const data = Buffer.concat([header, iv, cipher.getAuthTag(), body])
    const file = join(dir, HOST, `${Buffer.from('legacy').toString('hex')}.page`)
    await writeFile(file, data)

    const again = await open()
    expect(await again.list(HOST)).toContainEqual({
      sessionId: 'legacy',
      updatedAt: 7.5,
      running: false,
      waiting: false,
    })
    expect(await again.read(HOST, 'legacy')).toBe('earlier page')
  })

  it('keeps nothing without a keyring to protect the key', async () => {
    const pages = await open({ cipher: { ...cipher, available: async () => false } })
    expect(await pages.save(HOST, page('s1'))).toBe(false)
    expect(await pages.read(HOST, 's1')).toBeNull()
    expect(await files()).toEqual([])
  })

  it('takes a damaged, swapped or unknown file for none, and deletes it', async () => {
    const pages = await open()
    for (const id of ['cut', 'half', 'plain', 'swapped', 'good']) await pages.save(HOST, page(id))
    const at = (id: string): string => join(dir, HOST, `${Buffer.from(id).toString('hex')}.page`)
    await truncate(at('cut'), 5)
    await truncate(at('half'), 50)
    await writeFile(at('plain'), '{"v":1}')
    await rename(at('swapped'), at('other'))
    await writeFile(join(dir, HOST, 'left.tmp'), 'x')

    const again = await open()
    for (const id of ['cut', 'half', 'plain', 'swapped', 'other']) {
      expect(await again.read(HOST, id)).toBeNull()
    }
    expect(await again.read(HOST, 'good')).toBe('text of good')
    await again.flush()
    expect(await files()).toEqual([at('good')])
    expect(warn).not.toHaveBeenCalled()
  })

  it('deletes what was looked at longest ago first when a host is full', async () => {
    const text = 'x'.repeat(1000)
    const pages = await open({ maxHostBytes: 3500 })
    for (const id of ['a', 'b', 'c']) await pages.save(HOST, page(id, { text }))
    await pages.read(HOST, 'a')
    await pages.save(HOST, page('d', { text }))
    expect(await ids(pages)).toEqual(['a', 'c', 'd'])
    // The order holds after a restart, and another host has room of its own.
    const again = await open({ maxHostBytes: 3500 })
    await again.save(OTHER, page('z', { text }))
    await again.save(HOST, page('e', { text }))
    expect(await ids(again)).toEqual(['a', 'd', 'e'])
    expect(await ids(again, OTHER)).toEqual(['z'])
  })

  it('never lets a page read ahead take the place of one looked at', async () => {
    const text = 'x'.repeat(1000)
    const pages = await open({ maxHostBytes: 3500 })
    for (const id of ['a', 'b']) await pages.save(HOST, page(id, { text }))
    await pages.save(HOST, page('ahead', { text, viewed: false, updatedAt: 1 }))
    expect(await pages.save(HOST, page('newer', { text, viewed: false, updatedAt: 2 }))).toBe(true)
    expect(await ids(pages)).toEqual(['a', 'b', 'newer'])
    expect(await pages.save(HOST, page('older', { text, viewed: false, updatedAt: 1 }))).toBe(false)
    await pages.save(HOST, page('c', { text }))
    expect(await ids(pages)).toEqual(['a', 'b', 'c'])
  })

  it('deletes the pages of a host that went, the one being written too', async () => {
    const pages = await open()
    await pages.save(HOST, page('s1'))
    const writing = pages.save(HOST, page('s2'))
    const gone = pages.hostsChanged([known(HOST, { removed: true }), known(OTHER)])
    const late = pages.save(HOST, page('s3'))
    await Promise.all([writing, gone])
    expect(await late).toBe(false)
    expect(await readdir(dir)).not.toContain(HOST)
    expect(await pages.read(HOST, 's1')).toBeNull()
  })

  it('deletes at launch what a host removed meanwhile left, but nothing while hosts are unknown', async () => {
    await (await open()).save(HOST, page('s1'))
    const again = new SessionPages({ dir, cipher, log: { warn } })
    await again.hostsChanged(null)
    expect(await again.read(HOST, 's1')).toBe('text of s1')
    expect(await again.save(HOST, page('s2'))).toBe(false)
    await again.hostsChanged([known(OTHER)])
    expect(await readdir(dir)).not.toContain(HOST)
  })

  it('deletes the page of a session, the one being written too', async () => {
    const pages = await open()
    void pages.save(HOST, page('s1'))
    await pages.remove(HOST, ['s1', 'none'])
    expect(await files()).toEqual([])
  })

  it('deletes the pages of an account signed out of, and keeps none until it is back', async () => {
    const hosts = [known(HOST, { account: 'me' }), known(OTHER)]
    const pages = await open({ hosts })
    await pages.save(HOST, page('s1'))
    await pages.save(OTHER, page('s2'))
    const writing = pages.save(HOST, page('s3'))
    await pages.signedOutOf('me')
    await writing
    expect(await readdir(dir)).not.toContain(HOST)
    expect(await ids(pages, OTHER)).toEqual(['s2'])

    const again = await open({ hosts })
    expect(await again.save(HOST, page('s1'))).toBe(false)
    await again.signedIn('me')
    expect(await again.save(HOST, page('s1'))).toBe(true)
  })

  it('takes only checked arguments from the window', () => {
    expect(() => pageHostId('../x')).toThrow()
    expect(() => pageSessionId('../x')).toThrow()
    expect(() => pageToKeep(null)).toThrow()
    expect(() => pageToKeep({ ...page('s1'), sessionId: 'a/b' })).toThrow()
    expect(() => pageToKeep({ ...page('s1'), updatedAt: NaN })).toThrow()
    expect(() => pageToKeep({ ...page('s1'), text: 1 })).toThrow()
    expect(pageToKeep({ ...page('s1'), more: 1 })).toEqual(page('s1'))
  })
})
