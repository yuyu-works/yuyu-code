// The letter on the host against a stand-in for YUYU.API: every answer it can give, what clients
// hear of each, when nothing may be asked at all, and that no key gets out.

import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { LetterState, ListedLetter } from '@shared/yuyu/letter'
import { ProviderLibrary } from '../providers/library'
import { yuyuApiOrigins } from './marker'
import type { LetterProvider } from './answer'
import { letterFile, letterProviders, LetterService } from './service'

const NOW = Date.parse('2030-05-01T04:00:00Z')
const HOUR = 60 * 60 * 1000
const KEY = 'sk-personal-key-of-the-user'
const TEAM_KEY = 'sk-team-key-of-the-user'
const WWW = 'https://www.anzhiyu.com'
const CF = 'https://cf.anzhiyu.com'

/** A letter as the interface writes it, open until two days from now. */
const LETTER = {
  id: 'letter-2030',
  status: 'available',
  amount: '7.50',
  currency: 'CNY',
  validHours: 48,
  endsAt: new Date(NOW + 48 * HOUR).toISOString(),
  claimedAt: null,
  expiresAt: null,
  remaining: null,
}
const CLAIMED = {
  ...LETTER,
  status: 'claimed',
  claimedAt: new Date(NOW).toISOString(),
  expiresAt: new Date(NOW + 48 * HOUR).toISOString(),
  remaining: '7.50',
}

interface Asked {
  url: string
  method: string
  key: string | null
  body: unknown
}

type Turn = (asked: Asked) => Response | Promise<Response>

const reply = (body: unknown, status = 200): Response =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })
const offline = (): never => {
  throw new TypeError(`fetch failed for ${KEY}`)
}

let dir: string
let now: number
let asked: Asked[]
let logs: string[]
let heard: LetterState[]
let answer: Turn
let providers: LetterProvider[]
let listed: () => LetterProvider[]
let welcome: boolean
let inList: ListedLetter | null
const services: LetterService[] = []

function provider(overrides: Partial<LetterProvider> = {}): LetterProvider {
  return { id: 'fish', origin: WWW, authKind: 'bearer', key: KEY, ...overrides }
}

function start(): LetterService {
  const log = (_: string, message: string) => void logs.push(message)
  const service = new LetterService({
    file: letterFile(dir, log),
    providers: () => listed(),
    welcome: () => welcome,
    listed: () => inList,
    fetch: (async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
      const headers = new Headers(init?.headers)
      const request = {
        url: String(input),
        method: init?.method ?? 'GET',
        key: headers.get('Authorization') ?? headers.get('x-api-key'),
        body: typeof init?.body === 'string' ? (JSON.parse(init.body) as unknown) : null,
      }
      expect(init?.redirect).toBe('error')
      asked.push(request)
      return answer(request)
    }) as typeof fetch,
    changed: (state) => void heard.push(state),
    log,
    now: () => now,
  })
  services.push(service)
  return service
}

/** What clients see once every question asked has its answer. */
async function settled(service: LetterService, providerId: string | null = null) {
  await service.state(providerId)
  await (service as unknown as { asking: Promise<void> }).asking
  return service.state(providerId)
}

beforeEach(async () => {
  dir = await mkdtemp(path.join(os.tmpdir(), 'yuyu-letter-'))
  now = NOW
  asked = []
  logs = []
  heard = []
  providers = [provider()]
  listed = () => providers
  welcome = true
  inList = null
  answer = () => reply(LETTER)
})

afterEach(async () => {
  await Promise.all(services.splice(0).map((service) => service.stop()))
  // Whatever a test did, no key is ever told to a client or a log.
  const out = JSON.stringify([heard, logs])
  expect(out).not.toContain(KEY)
  expect(out).not.toContain(TEAM_KEY)
  await rm(dir, { recursive: true, force: true })
})

describe('asking about the letter', () => {
  it('tells what the interface said, asked with the user’s key at the provider’s own address', async () => {
    providers = [provider({ origin: CF })]
    const state = await settled(start())
    expect(asked).toEqual([
      { url: `${CF}/v1/yuyu-code/gift`, method: 'GET', key: `Bearer ${KEY}`, body: null },
    ])
    expect(state).toEqual({
      letter: {
        id: 'letter-2030',
        status: 'available',
        amount: '7.50',
        currency: 'CNY',
        validHours: 48,
        endsAt: NOW + 48 * HOUR,
        expiresAt: null,
      },
      connected: true,
      read: false,
      hidden: false,
      credits: {},
    })
    expect(heard.at(-1)).toEqual(state)
  })

  it.each([
    ['ended', { ...LETTER, status: 'ended' }, 200],
    ['not started', { ...LETTER, status: 'notStarted' }, 200],
    ['not for this key', { ...LETTER, status: 'unavailable' }, 200],
    ['a bare status', { status: 'ended' }, 200],
    ['a status from a later version', { ...LETTER, status: 'postponed' }, 200],
    ['a letter this version cannot draw', { ...LETTER, id: 'card-7' }, 200],
    ['an amount that is no amount', { ...LETTER, amount: '<b>7</b>' }, 200],
    ['no end', { ...LETTER, endsAt: null }, 200],
    ['claimed without what is left', { ...CLAIMED, remaining: null }, 200],
    ['no object', [LETTER], 200],
    ['a wrong key', { error: { code: 'invalid_api_key', message: KEY } }, 401],
    ['too often', { error: { code: 'rate_limited' } }, 429],
    ['a server from before the letter', { error: 'not found' }, 404],
    ['a server that is down', { error: 'oops' }, 503],
  ])('shows nothing for %s', async (_, body, status) => {
    answer = () => reply(body, status)
    const state = await settled(start())
    expect(state.letter).toBeNull()
    expect(state.credits).toEqual({})
    expect(asked).toHaveLength(1)
  })

  it('shows nothing when nobody answers, and none of the reason holds a key', async () => {
    answer = offline
    expect((await settled(start())).letter).toBeNull()
    answer = () => new Response(`<html>${KEY}</html>`, { status: 200 })
    now += HOUR
    expect((await settled(services[0]!)).letter).toBeNull()
    expect(logs).toHaveLength(2)
  })

  it('asks nobody without a provider there, or with sponsored things turned off', async () => {
    providers = []
    const service = start()
    expect(await settled(service)).toMatchObject({ letter: null, connected: false })
    providers = [provider()]
    welcome = false
    expect(await settled(service)).toMatchObject({ letter: null, connected: false })
    expect(asked).toEqual([])
  })

  it('takes a letter back once sponsored things are turned off', async () => {
    const service = start()
    expect((await settled(service)).letter).not.toBeNull()
    welcome = false
    service.refresh()
    await vi.waitFor(() => expect(heard.at(-1)?.letter).toBeNull())
    expect((await settled(service)).letter).toBeNull()
  })

  it('leaves credit that was taken once sponsored things are turned off, and asks no more', async () => {
    answer = () => reply({ ...CLAIMED, remaining: '4.20' })
    const service = start()
    await settled(service)
    welcome = false
    service.refresh()
    asked = []
    now += HOUR
    expect(await settled(service)).toEqual({
      letter: null,
      connected: false,
      read: false,
      hidden: false,
      credits: { fish: { remaining: '4.20', currency: 'CNY', expiresAt: NOW + 48 * HOUR } },
    })
    expect(await service.hasCredit('fish')).toBe(true)
    now = NOW + 48 * HOUR
    expect((await settled(service)).credits).toEqual({})
    expect(await service.hasCredit('fish')).toBe(false)
    expect(asked).toEqual([])
  })

  it.each([
    ['nothing', { status: 'notStarted' }, 6],
    ['a letter', LETTER, 1 / 6],
    ['a wrong key', null, 6],
  ])('rests between questions once it was told %s, over a restart too', async (_, body, hours) => {
    answer = () => (body ? reply(body) : reply({}, 401))
    const service = start()
    await settled(service)
    now += hours * HOUR - 1000
    await settled(service)
    expect(asked).toHaveLength(1)
    await service.stop()
    const again = start()
    await settled(again)
    expect(asked).toHaveLength(1)
    now += 2000
    await settled(again)
    expect(asked).toHaveLength(2)
  })

  it('asks anew at once with another key, and forgets what the old one was told', async () => {
    const service = start()
    answer = () => reply({ ...LETTER, status: 'unavailable' })
    await settled(service)
    providers = [provider({ key: 'sk-another-key' })]
    answer = () => reply(LETTER)
    expect((await settled(service)).letter?.status).toBe('available')
    expect(asked).toHaveLength(2)
  })

  it('tries the next key when one is not for it, starting with the provider in use', async () => {
    providers = [provider({ id: 'team', key: TEAM_KEY }), provider()]
    answer = ({ key }) =>
      reply(key === `Bearer ${KEY}` ? LETTER : { ...LETTER, status: 'unavailable' })
    expect((await settled(start())).letter?.status).toBe('available')
    expect(asked.map(({ key }) => key)).toEqual([`Bearer ${TEAM_KEY}`, `Bearer ${KEY}`])
    asked = []
    await rm(path.join(dir, 'state'), { recursive: true, force: true })
    await settled(start(), 'fish')
    expect(asked.map(({ key }) => key)).toEqual([`Bearer ${KEY}`])
  })

  it('asks again after a question that went wrong half-way', async () => {
    const service = start()
    listed = () => {
      throw new Error('the keys cannot be read')
    }
    await expect(settled(service)).rejects.toThrow('cannot be read')
    listed = () => providers
    expect((await settled(service)).letter?.status).toBe('available')
    expect(asked).toHaveLength(1)
  })

  it('takes the letter away when it ends, with no need to ask', async () => {
    answer = () => reply({ ...LETTER, endsAt: new Date(NOW + 60_000).toISOString() })
    const service = start()
    expect((await settled(service)).letter).not.toBeNull()
    now = NOW + 60_000
    expect((await settled(service)).letter).toBeNull()
    expect(asked).toHaveLength(1)
    // Nor does one it was told of before its user removed the provider stay longer.
    now = NOW
    providers = []
    expect((await settled(service)).letter).not.toBeNull()
    now = NOW + 60_000
    expect((await settled(service)).letter).toBeNull()
  })

  it('takes the letter away while nobody answers, and keeps what is left to spend', async () => {
    const service = start()
    await settled(service)
    now += HOUR
    answer = offline
    expect((await settled(service)).letter).toBeNull()

    answer = () => reply(CLAIMED)
    now += HOUR
    await settled(service)
    answer = offline
    now += HOUR
    const state = await settled(service)
    expect(state.letter).toBeNull()
    expect(state.credits).toEqual({
      fish: { remaining: '7.50', currency: 'CNY', expiresAt: NOW + 48 * HOUR },
    })
  })

  it('asks again soon after the credit was spent, as some may come back', async () => {
    answer = () => reply({ ...CLAIMED, remaining: '0.00' })
    const service = start()
    expect((await settled(service)).credits).toEqual({})
    answer = () => reply({ ...CLAIMED, remaining: '1.10' })
    now += HOUR / 6 + 1000
    expect((await settled(service)).credits.fish?.remaining).toBe('1.10')
  })

  it('says what is left until it is spent or lapses', async () => {
    answer = () => reply({ ...CLAIMED, remaining: '4.20' })
    const service = start()
    expect((await settled(service)).credits.fish?.remaining).toBe('4.20')
    answer = () => reply({ ...CLAIMED, remaining: '0.00' })
    now += HOUR
    expect((await settled(service)).credits).toEqual({})
    answer = () => reply(CLAIMED)
    now += 7 * HOUR
    expect((await settled(service)).credits.fish?.remaining).toBe('7.50')
    now = NOW + 48 * HOUR
    answer = offline
    expect((await settled(service)).credits).toEqual({})
  })
})

describe('the letter in the list of providers', () => {
  const START = NOW - HOUR
  const END = NOW + 48 * HOUR

  beforeEach(() => {
    providers = []
    const { id, amount, currency, validHours } = LETTER
    inList = { id, amount, currency, validHours, startsAt: START, endsAt: END }
  })

  it('comes to those without a key, and asks nobody', async () => {
    expect(await settled(start())).toEqual({
      letter: {
        id: 'letter-2030',
        status: 'available',
        amount: '7.50',
        currency: 'CNY',
        validHours: 48,
        endsAt: END,
        expiresAt: null,
      },
      connected: false,
      read: false,
      hidden: false,
      credits: {},
    })
    expect(asked).toEqual([])
  })

  it('comes when it starts, goes when it ends, and not with sponsored things off', async () => {
    const service = start()
    const there = async (at: number) => {
      now = at
      return (await settled(service)).letter !== null
    }
    expect(await there(START - 1)).toBe(false)
    expect(await there(START)).toBe(true)
    expect(await there(END - 1)).toBe(true)
    expect(await there(END)).toBe(false)
    now = NOW
    welcome = false
    expect(await there(NOW)).toBe(false)
    expect(asked).toEqual([])
  })

  it.each([
    ['ended', () => reply({ ...LETTER, status: 'ended' })],
    ['not for this key', () => reply({ ...LETTER, status: 'unavailable' })],
    ['that the key is wrong', () => reply({ error: { code: 'invalid_api_key' } }, 401)],
    ['nothing', offline],
  ])('is not looked at with a key, though the interface says %s', async (_, said) => {
    const service = start()
    expect((await settled(service)).letter).not.toBeNull()
    providers = [provider()]
    answer = said
    service.refresh()
    // Nor before the interface was asked.
    await vi.waitFor(() => expect(heard.at(-1)).toMatchObject({ letter: null, connected: true }))
    expect((await settled(service)).letter).toBeNull()
    expect(asked).toHaveLength(1)
  })

  it('is taken as the interface has it, once its user connected', async () => {
    const service = start()
    await settled(service)
    expect((await service.claim('letter-2030')).outcome).toBe('signIn')
    expect(asked).toEqual([])
    providers = [provider()]
    answer = ({ method }) =>
      reply(method === 'POST' ? { ...CLAIMED, amount: '9.00' } : { ...LETTER, amount: '9.00' })
    const claim = await service.claim('letter-2030')
    expect(claim).toMatchObject({ outcome: 'claimed', state: { letter: { amount: '9.00' } } })
    expect(asked.map(({ method }) => method)).toEqual(['GET', 'POST'])
  })

  it('is not offered anew to one who took it and removed the key', async () => {
    const service = start()
    providers = [provider()]
    answer = () => reply(CLAIMED)
    await settled(service)
    now += HOUR
    answer = offline
    await settled(service)
    providers = []
    expect((await settled(service)).letter?.status).not.toBe('available')
  })

  it('stays put away', async () => {
    const service = start()
    await settled(service)
    await service.mark('letter-2030', 'read')
    await service.mark('letter-2030', 'hidden')
    await service.stop()
    expect(await settled(start())).toMatchObject({ read: true, hidden: true, connected: false })
  })
})

describe('taking the letter', () => {
  it('takes it by the id it was told, once for many clicks', async () => {
    const service = start()
    await settled(service)
    asked = []
    answer = () => reply(CLAIMED)
    const claims = await Promise.all([
      service.claim('letter-2030'),
      service.claim('letter-2030'),
      service.claim('letter-2030'),
    ])
    expect(asked).toEqual([
      {
        url: `${WWW}/v1/yuyu-code/gift`,
        method: 'POST',
        key: `Bearer ${KEY}`,
        body: { id: 'letter-2030' },
      },
    ])
    for (const claim of claims) {
      expect(claim.outcome).toBe('claimed')
      expect(claim.state.letter).toMatchObject({ status: 'claimed', expiresAt: NOW + 48 * HOUR })
      expect(claim.state.credits.fish?.remaining).toBe('7.50')
    }
    expect((await service.claim('letter-2030')).outcome).toBe('claimed')
    expect(asked).toHaveLength(1)
  })

  it.each([
    ['soldOut', { ...LETTER, status: 'soldOut' }, 200, 'soldOut'],
    ['ended', { ...LETTER, status: 'ended' }, 200, null],
    ['ended', { ...LETTER, status: 'notStarted' }, 200, null],
    ['unavailable', { ...LETTER, status: 'unavailable' }, 200, null],
    ['limited', { error: { code: 'gift_limited' } }, 403, 'available'],
    ['busy', { error: { code: 'rate_limited' } }, 429, 'available'],
    ['signIn', { error: { code: 'invalid_api_key' } }, 401, 'available'],
  ])('says %s when that is the answer', async (outcome, body, status, left) => {
    const service = start()
    await settled(service)
    answer = () => reply(body, status)
    const claim = await service.claim('letter-2030')
    expect(claim.outcome).toBe(outcome)
    expect(claim.state.letter?.status ?? null).toBe(left)
    expect(claim.state.connected).toBe(outcome !== 'signIn')
    expect(asked.filter(({ method }) => method === 'POST')).toHaveLength(1)
  })

  it('asks before it says a letter was not taken, when the answer got lost', async () => {
    const service = start()
    await settled(service)
    let taken = false
    answer = ({ method }) => {
      if (method === 'POST') {
        taken = true
        return offline()
      }
      return reply(taken ? CLAIMED : LETTER)
    }
    expect((await service.claim('letter-2030')).outcome).toBe('claimed')
    expect(asked.map(({ method }) => method)).toEqual(['GET', 'POST', 'GET'])
  })

  it('can be tried again after nobody answered', async () => {
    const service = start()
    await settled(service)
    answer = offline
    expect((await service.claim('letter-2030')).outcome).toBe('offline')
    answer = ({ method }) => reply(method === 'POST' ? CLAIMED : LETTER)
    expect((await service.claim('letter-2030')).outcome).toBe('claimed')
  })

  it('finds out at the next start whether it was taken when the app quit half-way', async () => {
    const service = start()
    await settled(service)
    let release: (response: Response) => void = () => {}
    answer = () => new Promise<Response>((resolve) => (release = resolve))
    const claim = service.claim('letter-2030')
    await vi.waitFor(() => expect(asked.at(-1)?.method).toBe('POST'))
    // What a crash now leaves on the disk.
    await service.stop()
    answer = () => reply(CLAIMED)
    const next = start()
    expect((await settled(next)).letter?.status).toBe('claimed')
    expect(asked.at(-1)?.method).toBe('GET')
    release(reply(CLAIMED))
    await claim
  })

  it('asks its user to connect without a provider, and goes on once there is one', async () => {
    const service = start()
    await settled(service)
    providers = []
    service.refresh()
    const state = await settled(service)
    expect(state).toMatchObject({ connected: false, letter: { status: 'available' } })
    asked = []
    expect((await service.claim('letter-2030')).outcome).toBe('signIn')
    expect(asked).toEqual([])
    providers = [provider({ id: 'new', key: 'sk-brought-back' })]
    answer = ({ method }) => reply(method === 'POST' ? CLAIMED : LETTER)
    expect((await service.claim('letter-2030')).outcome).toBe('claimed')
    expect(asked.map(({ method, key }) => [method, key])).toEqual([
      ['GET', 'Bearer sk-brought-back'],
      ['POST', 'Bearer sk-brought-back'],
    ])
  })

  it('takes no letter with sponsored things turned off', async () => {
    const service = start()
    await settled(service)
    welcome = false
    asked = []
    expect((await service.claim('letter-2030')).outcome).toBe('signIn')
    expect(asked).toEqual([])
  })
})

describe('what is kept', () => {
  it('remembers over a restart that a letter was read or put away', async () => {
    const service = start()
    await settled(service)
    await service.mark('letter-2030', 'read')
    await service.mark('letter-2030', 'hidden')
    await service.stop()
    const again = start()
    expect(await settled(again)).toMatchObject({ read: true, hidden: true })
    await again.mark('letter-2030', 'shown')
    expect(await settled(again)).toMatchObject({ read: true, hidden: false })
  })

  it('knows right after a restart who has credit to spend, and asks nobody', async () => {
    answer = () => reply(CLAIMED)
    const before = start()
    await settled(before)
    await before.stop()
    asked = []
    expect(await start().hasCredit('fish')).toBe(true)
    expect(await start().hasCredit('other')).toBe(false)
    welcome = false
    expect(await start().hasCredit('fish')).toBe(true)
    now = NOW + 48 * HOUR
    expect(await start().hasCredit('fish')).toBe(false)
    expect(asked).toEqual([])
  })

  it('keeps no key on the disk, and asks again when its file is damaged', async () => {
    const service = start()
    await settled(service)
    await service.stop()
    const file = path.join(dir, 'state', 'letter.json')
    const text = await readFile(file, 'utf8')
    expect(text).toContain('letter-2030')
    expect(text).not.toContain(KEY)
    await writeFile(file, text.replace('"7.50"', '"a lot"'))
    asked = []
    expect((await settled(start())).letter?.amount).toBe('7.50')
    expect(asked).toHaveLength(1)
  })
})

describe('the keys that may be asked with', () => {
  it('are those stored for YUYU.API’s own addresses', async () => {
    const library = new ProviderLibrary({ userDataPath: dir, saveSecretKey: async () => {} })
    await library.load()
    const add = (name: string, chat: string, apiKey: string | null) =>
      library.create({ name, endpoints: { chat }, ...(apiKey ? { apiKey } : {}) })
    const www = await add('www', `${WWW}/v1`, KEY)
    const cf = await add('cf', `${CF}/v1`, TEAM_KEY)
    await add('other', 'https://relay.example.test/v1', 'sk-other-1234567890')
    await add('look-alike', 'https://www.anzhiyu.com.example.test/v1', 'sk-look-1234567890')
    await add('plain', 'http://www.anzhiyu.com/v1', 'sk-plain-1234567890')
    await add('no key', `${WWW}/v1`, null).catch(() => null)
    expect(letterProviders(library, yuyuApiOrigins())).toEqual([
      { id: www.id, origin: WWW, authKind: 'bearer', key: KEY },
      { id: cf.id, origin: CF, authKind: 'bearer', key: TEAM_KEY },
    ])
    // Typed over with another address, the key stays for the old one and goes nowhere.
    await library.update(www.id, { endpoints: { chat: 'https://relay.example.test/v1' } })
    expect(letterProviders(library, yuyuApiOrigins()).map(({ id }) => id)).toEqual([cf.id])
  })
})
