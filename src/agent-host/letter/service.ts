// The letter on this host: asks YUYU.API with the keys stored here, takes the letter for its user
// and keeps what it learned. Nothing goes out unless a provider here is at YUYU.API's own address
// and its user lets sponsored things show; those without a key there hear of a letter from the
// signed list of providers. While there is no letter, or nobody answers, clients hear only that
// there is none. Credit that was taken outlives sponsored things being turned off: it shows, and is
// spent, by what was last said of it.

import { createHash } from 'node:crypto'
import path from 'node:path'
import { keyOriginsOf } from '@shared/yuyu/key-origins'
import {
  letterYear,
  type Letter,
  type LetterClaim,
  type LetterCredit,
  type LetterMark,
  type LetterOutcome,
  type LetterState,
  type ListedLetter,
} from '@shared/yuyu/letter'
import type { ProviderLibrary } from '../providers/library'
import type { Fetch } from '../proxy-fetch'
import { JsonFile, type LogFn } from '../storage'
import { askGift, readGift, type GiftReply, type KnownLetter, type LetterProvider } from './answer'

const MINUTE = 60_000
const HOUR = 60 * MINUTE
/** How soon a key is asked with again: by what it was told, or that it was told nothing. */
const REST = {
  credit: MINUTE / 3,
  letter: 10 * MINUTE,
  nothing: 6 * HOUR,
  failed: 30 * MINUTE,
  failedLetter: 5 * MINUTE,
}
/** More keys at one vendor than this are not asked with. */
const MAX_KEYS = 5

/** What YUYU.API last said to one provider's key. */
interface Answer {
  /** A digest of the address and key it was asked with: another key is asked anew. */
  by: string
  at: number
  letter: KnownLetter | null
  /** Why there is no letter for it. */
  none: 'ended' | 'unavailable' | null
  /** The last try got no answer, so what is known may be out of date. */
  failed: boolean
  /** The key is not good. */
  refused: boolean
}

/** A provider of the user's, with what its present key was told. */
interface Known {
  provider: LetterProvider
  answer: Answer | null
}

export interface LetterFile {
  version: 1
  answers: Record<string, Answer>
  marks: Record<string, { read: boolean; hidden: boolean }>
}

const emptyFile = (): LetterFile => ({ version: 1, answers: {}, marks: {} })

function fieldsOf(value: unknown): Record<string, unknown> {
  return typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : {}
}

const iso = (at: unknown): string | null =>
  typeof at === 'number' && Number.isFinite(at) ? new Date(at).toISOString() : null

/** Keeps what is whole; a damaged answer is forgotten and asked for again. */
export function parseLetterFile(data: Record<string, unknown>): LetterFile {
  const file = emptyFile()
  for (const [id, raw] of Object.entries(fieldsOf(data.answers))) {
    const { by, at, letter, none, failed, refused } = fieldsOf(raw)
    if (typeof by !== 'string' || typeof at !== 'number' || !Number.isFinite(at)) continue
    const kept = fieldsOf(letter)
    // Checked as the answer it once was, whose times are written out.
    const again = readGift({ ...kept, endsAt: iso(kept.endsAt), expiresAt: iso(kept.expiresAt) })
    if (letter !== null && again?.kind !== 'letter') continue
    file.answers[id] = {
      by,
      at,
      letter: again?.kind === 'letter' ? again.letter : null,
      none: none === 'ended' || none === 'unavailable' ? none : null,
      failed: failed === true,
      refused: refused === true,
    }
  }
  for (const [id, raw] of Object.entries(fieldsOf(data.marks))) {
    const { read, hidden } = fieldsOf(raw)
    if (letterYear(id) !== null) file.marks[id] = { read: read === true, hidden: hidden === true }
  }
  return file
}

export function letterFile(userDataPath: string, log: LogFn): JsonFile<LetterFile> {
  return new JsonFile<LetterFile>({
    file: path.join(userDataPath, 'state', 'letter.json'),
    version: 1,
    migrations: {},
    parse: parseLetterFile,
    empty: emptyFile,
    log,
  })
}

/** The providers whose requests go to YUYU.API with a key given for it. */
export function letterProviders(
  library: Pick<ProviderLibrary, 'listForHost' | 'getSecretKey'>,
  origins: ReadonlySet<string>,
): LetterProvider[] {
  return library.listForHost().flatMap(({ id, endpoints, authKind }) => {
    const origin = keyOriginsOf(endpoints).find((address) => origins.has(address))
    if (!origin || authKind === 'none') return []
    const key = library.getSecretKey(id)
    return key ? [{ id, origin, authKind, key }] : []
  })
}

const digest = ({ origin, authKind, key }: LetterProvider): string =>
  createHash('sha256').update(`${origin}\n${authKind}\n${key}`).digest('hex').slice(0, 16)

/** What is left to spend of a letter's credit; null when nothing is. */
function creditOf(letter: KnownLetter | null, now: number): LetterCredit | null {
  const { remaining, currency, expiresAt } = letter ?? {}
  if (!remaining || !currency || !expiresAt) return null
  return Number(remaining) > 0 && expiresAt > now ? { remaining, currency, expiresAt } : null
}

export interface LetterDeps {
  file: JsonFile<LetterFile>
  providers: () => LetterProvider[]
  /** Whether its user lets sponsored things show. */
  welcome: () => boolean
  /** What the signed list of providers tells of a letter. */
  listed: () => ListedLetter | null
  fetch: Fetch
  changed: (state: LetterState) => void
  log: LogFn
  now?: () => number
}

export class LetterService {
  private data: LetterFile = emptyFile()
  private loaded: Promise<void> | null = null
  /** The questions in turn; each asks only with the keys that are due. */
  private asking: Promise<void> = Promise.resolve()
  private taking: Promise<LetterClaim> | null = null
  private told = ''
  private later: ReturnType<typeof setTimeout> | null = null

  constructor(private readonly deps: LetterDeps) {}

  private now(): number {
    return (this.deps.now ?? Date.now)()
  }

  private load(): Promise<void> {
    this.loaded ??= this.deps.file.load().then(
      (data) => {
        this.data = data
      },
      (error: unknown) =>
        this.deps.log('warn', `Could not read the letter's record: ${(error as Error).message}`),
    )
    return this.loaded
  }

  /**
   * What is known now. Asks behind it once the last answer has grown old, first with the key of
   * `providerId`, the provider in use.
   */
  async state(providerId: string | null): Promise<LetterState> {
    await this.load()
    void this.ask(providerId)
    return this.tell()
  }

  /** Whether a provider has credit to spend, by the record: asks nobody. */
  async hasCredit(providerId: string): Promise<boolean> {
    await this.load()
    return Object.hasOwn(this.view().credits, providerId)
  }

  private known(): Known[] {
    return this.deps
      .providers()
      .slice(0, MAX_KEYS)
      .map((provider) => {
        const answer = this.data.answers[provider.id]
        return { provider, answer: answer?.by === digest(provider) ? answer : null }
      })
  }

  /** Those to ask about a letter: nobody once sponsored things are turned off. */
  private askable(): Known[] {
    return this.deps.welcome() ? this.known() : []
  }

  private view(): LetterState {
    const now = this.now()
    const credits: Record<string, LetterCredit> = {}
    for (const { provider, answer } of this.known()) {
      // Neither a lapse in the connection nor sponsored things turned off takes credit away.
      const credit = creditOf(answer?.letter ?? null, now)
      if (credit) credits[provider.id] = credit
    }
    const known = this.askable()
    const good = known.filter(({ answer }) => !answer?.refused)
    const connected = good.length > 0
    // Without a key to ask with, the letter it was told of stays until it ends.
    const answers = connected
      ? good.map(({ answer }) => answer)
      : Object.values(this.deps.welcome() ? this.data.answers : {})
    const letters = answers.flatMap((answer) =>
      answer?.letter && !answer.failed && answer.letter.endsAt > now ? [answer.letter] : [],
    )
    const found =
      letters.find(({ status }) => status === 'claimed') ??
      letters.find(({ status }) => status === 'available') ??
      letters[0] ??
      (known.length === 0 ? this.listed(now) : null)
    if (!found) return { letter: null, connected, read: false, hidden: false, credits }
    const { id, status, amount, currency, validHours, endsAt, expiresAt } = found
    const letter = { id, status, amount, currency, validHours, endsAt, expiresAt }
    const { read, hidden } = this.data.marks[id] ?? { read: false, hidden: false }
    return { letter, connected, read, hidden, credits }
  }

  /** The letter for those who have no key to ask with: with one, only YUYU.API's answer counts. */
  private listed(now: number): Letter | null {
    const listed = this.deps.welcome() ? this.deps.listed() : null
    if (!listed || now < listed.startsAt || now >= listed.endsAt) return null
    // One that was taken, or sold out, before its user removed the key is not offered again.
    const over = Object.values(this.data.answers).some(
      ({ letter }) => letter?.id === listed.id && letter.status !== 'available',
    )
    return over ? null : { ...listed, status: 'available', expiresAt: null }
  }

  /** What clients see now, told to all of them when it changed. */
  private tell(): LetterState {
    const state = this.view()
    const said = JSON.stringify(state)
    if (said !== this.told) {
      this.told = said
      this.deps.changed(state)
    }
    return state
  }

  private restOf({ letter, failed }: Answer): number {
    if (failed) return letter ? REST.failedLetter : REST.failed
    if (letter?.status === 'available') return REST.letter
    if (creditOf(letter, this.now())) return REST.credit
    // Until it lapses, credit that was spent may still come back.
    return (letter?.expiresAt ?? 0) > this.now() ? REST.letter : REST.nothing
  }

  /** Asks with one key after another until one has the letter; `again` tries failed ones anew. */
  private ask(first: string | null, again = false): Promise<void> {
    this.asking = this.asking
      .then(() => this.askInTurn(first, again))
      // One that went wrong must not hold up those after it.
      .catch((error: unknown) =>
        this.deps.log('warn', `Could not ask about the letter: ${(error as Error).message}`),
      )
    return this.asking
  }

  private async askInTurn(first: string | null, again: boolean): Promise<void> {
    const known = this.askable().sort(
      (a, b) => Number(b.provider.id === first) - Number(a.provider.id === first),
    )
    for (const { provider, answer } of known) {
      const rest = answer ? this.restOf(answer) : 0
      const wait = answer && !(again && answer.failed) ? answer.at + rest - this.now() : 0
      // A clock that was set back must not keep an answer for good.
      if (wait <= 0 || wait > rest) {
        this.keep(provider, await askGift(this.deps.fetch, provider))
      } else if (rest === REST.credit) {
        this.askLater(first, wait)
      }
      const now = this.data.answers[provider.id]
      if (now?.letter && !now.failed && !now.refused) break
    }
    this.tell()
  }

  /** What is left is asked for once more when it was asked for too soon. */
  private askLater(first: string | null, wait: number): void {
    this.later ??= setTimeout(() => {
      this.later = null
      void this.ask(first)
    }, wait)
    this.later.unref?.()
  }

  private keep(provider: LetterProvider, reply: GiftReply): void {
    const by = digest(provider)
    const before = this.data.answers[provider.id]
    const answer: Answer = {
      by,
      at: this.now(),
      letter: before?.by === by ? before.letter : null,
      none: null,
      failed: false,
      refused: false,
    }
    if (reply.kind === 'letter') {
      answer.letter = reply.letter
    } else if (reply.kind === 'none') {
      answer.letter = null
      answer.none = reply.reason
    } else if (reply.kind === 'refused') {
      answer.refused = true
    } else {
      answer.failed = true
    }
    if (reply.kind === 'failed') {
      this.deps.log('info', `YUYU.API did not say whether there is a letter: ${reply.reason}`)
    }
    this.saveAnswer(provider, answer)
  }

  private saveAnswer(provider: LetterProvider, answer: Answer): void {
    const here = new Set(this.deps.providers().map(({ id }) => id))
    const kept = Object.entries(this.data.answers).filter(
      // What a provider that is gone was told matters only while its letter lasts.
      ([id, { letter }]) => here.has(id) || (letter && letter.endsAt > this.now()),
    )
    this.save({ ...this.data, answers: { ...Object.fromEntries(kept), [provider.id]: answer } })
  }

  private save(next: LetterFile): void {
    this.data = next
    this.deps.file.save(next)
  }

  /** Takes the letter once, however often it is asked for meanwhile. */
  claim(id: string): Promise<LetterClaim> {
    this.taking ??= this.take(id)
      .then((outcome) => ({ outcome, state: this.tell() }))
      .finally(() => {
        this.taking = null
      })
    return this.taking
  }

  private async take(id: string): Promise<LetterOutcome> {
    await this.load()
    await this.ask(null, true)
    const known = this.askable()
    const holding = known.filter(({ answer }) => answer?.letter?.id === id && !answer.refused)
    if (holding.some(({ answer }) => answer?.letter?.status === 'claimed')) return 'claimed'
    const source = holding.find(({ answer }) => answer?.letter?.status === 'available')
    if (!source?.answer) {
      if (holding.length > 0) return 'soldOut'
      if (known.every(({ answer }) => answer?.refused)) return 'signIn'
      if (known.some(({ answer }) => answer?.failed)) return 'offline'
      return known.some(({ answer }) => answer?.none === 'ended') ? 'ended' : 'unavailable'
    }
    const { provider, answer } = source
    // Until the answer is in, nobody knows whether it was taken: also not the app's next start.
    this.saveAnswer(provider, { ...answer, at: 0 })
    let reply = await askGift(this.deps.fetch, provider, id)
    if (reply.kind === 'failed') {
      // It may have been taken all the same, so ask before saying it was not.
      reply = await askGift(this.deps.fetch, provider)
    }
    if (reply.kind === 'limited' || reply.kind === 'busy') {
      // Neither says anything new about the letter.
      this.saveAnswer(provider, { ...answer, at: this.now() })
      return reply.kind
    }
    this.keep(provider, reply)
    if (reply.kind === 'none') return reply.reason
    if (reply.kind === 'refused') return 'signIn'
    if (reply.kind === 'failed' || reply.letter.status === 'available') return 'offline'
    return reply.letter.status
  }

  async mark(id: string, mark: LetterMark): Promise<void> {
    await this.load()
    const before = this.data.marks[id] ?? { read: false, hidden: false }
    const after =
      mark === 'read' ? { ...before, read: true } : { ...before, hidden: mark === 'hidden' }
    this.save({ ...this.data, marks: { ...this.data.marks, [id]: after } })
    this.tell()
  }

  /** The user's providers changed, or whether sponsored things show. */
  refresh(): void {
    void this.loaded?.then(() => this.tell())
  }

  stop(): Promise<void> {
    if (this.later) clearTimeout(this.later)
    return this.deps.file.flush()
  }
}
