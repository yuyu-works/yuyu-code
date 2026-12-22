// The letter in the signed list of providers: whole or not there at all, never at the cost of a
// preset, and passed on only once it is known which providers and keys there are.

import { generateKeyPairSync, sign } from 'node:crypto'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ProviderLibrary } from '../providers/library'
import { loadBundledProviderManifest, readProviderManifestDocument } from '../providers/manifest'
import bundled from '../providers/presets.json'

const LETTER = {
  id: 'letter-2030',
  amount: '7.50',
  currency: 'CNY',
  validHours: 48,
  startsAt: '2030-05-01T04:00:00Z',
  endsAt: '2030-05-03T04:00:00Z',
}
const READ = {
  ...LETTER,
  startsAt: Date.parse(LETTER.startsAt),
  endsAt: Date.parse(LETTER.endsAt),
}

/** The next list after the bundled one, with a letter in one preset's entry. */
const listWith = (letter: unknown, id = 'yuyu') => ({
  ...bundled,
  sequence: bundled.sequence + 1,
  presets: bundled.presets.map((preset) => (preset.id === id ? { ...preset, letter } : preset)),
})

function read(document: unknown) {
  const manifest = readProviderManifestDocument(document)
  if (typeof manifest === 'string') throw new Error(manifest)
  return manifest
}

describe('the letter in the list', () => {
  it('is read with its times', () => {
    expect(read(listWith(LETTER)).letter).toEqual(READ)
    const exact = { ...LETTER, endsAt: '2030-05-03T03:59:59.999Z', later: 'a field of its own' }
    expect(read(listWith(exact)).letter).toEqual({ ...READ, endsAt: READ.endsAt - 1 })
  })

  it.each<[string, unknown]>([
    ...Object.keys(LETTER).map((name): [string, unknown] => [
      `no ${name}`,
      { ...LETTER, [name]: undefined },
    ]),
    ['a letter this version cannot draw', { ...LETTER, id: 'card-7' }],
    ['an amount that is a number', { ...LETTER, amount: 7.5 }],
    ['an amount that is no amount', { ...LETTER, amount: '<b>7</b>' }],
    ['a currency that is none', { ...LETTER, currency: 'yuan' }],
    ['hours that are text', { ...LETTER, validHours: '48' }],
    ['no hours at all', { ...LETTER, validHours: 0 }],
    ['a time without its zone', { ...LETTER, endsAt: '2030-05-03T04:00:00' }],
    ['a time of another zone', { ...LETTER, endsAt: '2030-05-03T12:00:00+08:00' }],
    ['a date alone', { ...LETTER, endsAt: '2030-05-03' }],
    ['a day that does not exist', { ...LETTER, startsAt: '2030-02-30T04:00:00Z' }],
    ['a time that is a number', { ...LETTER, startsAt: READ.startsAt }],
    ['an end at its start', { ...LETTER, endsAt: LETTER.startsAt }],
    ['an end before its start', { ...LETTER, startsAt: '2030-05-04T04:00:00Z' }],
    ['text in its place', 'letter-2030'],
    ['a list in its place', [LETTER]],
    ['nothing in its place', null],
  ])('is not there with %s, and every preset is', (_, letter) => {
    const manifest = read(listWith(letter))
    expect(manifest.letter).toBeUndefined()
    expect(manifest.presets).toHaveLength(bundled.presets.length)
    expect(manifest.presets).toEqual(loadBundledProviderManifest().presets)
  })

  it('counts at the entry of YUYU.API alone, and the app brings none of its own', () => {
    expect(read(listWith(LETTER, 'deepseek')).letter).toBeUndefined()
    expect(bundled.presets.filter((preset) => 'letter' in preset)).toEqual([])
    expect(loadBundledProviderManifest().letter).toBeUndefined()
  })
})

describe('the letter a library passes on', () => {
  let dir: string
  const { publicKey, privateKey } = generateKeyPairSync('ed25519')
  const manifestKeys = [
    Buffer.from(publicKey.export({ format: 'jwk' }).x!, 'base64url').toString('base64'),
  ]

  function signed(document: unknown): string {
    const bytes = Buffer.from(JSON.stringify(document))
    return JSON.stringify({
      payload: bytes.toString('base64url'),
      signature: sign(null, bytes, privateKey).toString('base64url'),
    })
  }

  function open(answer: () => Response): ProviderLibrary {
    return new ProviderLibrary({
      userDataPath: dir,
      saveSecretKey: async () => {},
      manifestKeys,
      fetch: (async () => answer()) as typeof fetch,
    })
  }
  const unasked = (): never => {
    throw new Error('it asked')
  }

  beforeEach(async () => {
    dir = await mkdtemp(path.join(os.tmpdir(), 'yuyu-listed-'))
  })
  afterEach(() => rm(dir, { recursive: true, force: true }))

  it('comes with the list it downloads, is kept with it and never reaches a window', async () => {
    const library = open(() => new Response(signed(listWith(LETTER))))
    await library.load()
    library.setSecretKeys({})
    expect(library.listedLetter()).toBeNull()
    const told = vi.fn()
    library.onChange(told)
    expect(await library.refreshManifest()).toBe(true)
    expect(told).toHaveBeenCalled()
    expect(library.listedLetter()).toEqual(READ)
    const shown = await library.presets()
    expect(shown.presets).toHaveLength(bundled.presets.length)
    expect(JSON.stringify(shown)).not.toContain('letter-2030')

    const again = open(unasked)
    await again.load()
    again.setSecretKeys({})
    expect(again.listedLetter()).toEqual(READ)
  })

  it('waits until the keys were read, and stays away when the providers cannot be', async () => {
    const first = open(() => new Response(signed(listWith(LETTER))))
    await first.load()
    await first.refreshManifest()
    expect(first.listedLetter()).toBeNull()
    first.setSecretKeys({})
    expect(first.listedLetter()).toEqual(READ)

    // Written by a later version, so nobody knows whether YUYU.API is among them.
    const file = path.join(dir, 'state', 'providers.json')
    await mkdir(path.dirname(file), { recursive: true })
    await writeFile(file, JSON.stringify({ version: 99, providers: [] }))
    const next = open(unasked)
    await next.load()
    next.setSecretKeys({})
    expect(next.listedLetter()).toBeNull()
  })
})
