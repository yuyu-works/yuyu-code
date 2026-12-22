// What YUYU.API answers about the letter, checked field by field: an answer this version cannot
// read counts as no answer, never as a letter.

import { letterYear, type Letter } from '@shared/yuyu/letter'
import type { Fetch } from '../proxy-fetch'
import { readLimited } from '../registry'

const GIFT_PATH = '/v1/yuyu-code/gift'
const ASK_MS = 10_000
const TAKE_MS = 20_000
const MAX_BYTES = 16 * 1024
const MAX_HOURS = 24 * 366
const AMOUNT = /^\d{1,7}(?:\.\d{1,2})?$/
const CURRENCY = /^[A-Z]{3}$/

/** A provider at YUYU.API, with the key its user stored for that address. */
export interface LetterProvider {
  id: string
  origin: string
  authKind: 'bearer' | 'x-api-key'
  key: string
}

/** A letter with what is left of its credit once it is taken. */
export interface KnownLetter extends Letter {
  remaining: string | null
}

export type GiftReply =
  | { kind: 'letter'; letter: KnownLetter }
  /** There is a clear answer, and it is no letter. */
  | { kind: 'none'; reason: 'ended' | 'unavailable' }
  | { kind: 'refused' }
  | { kind: 'limited' }
  | { kind: 'busy' }
  /** Nobody answered, or not in a way that says anything. */
  | { kind: 'failed'; reason: string }

type Fields = Record<string, unknown>

function fieldsOf(value: unknown): Fields | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Fields)
    : null
}

function amount(value: unknown): string | null {
  return typeof value === 'string' && AMOUNT.test(value) ? value : null
}

function time(value: unknown): number | null {
  const at = typeof value === 'string' ? Date.parse(value) : NaN
  return Number.isFinite(at) ? at : null
}

/** The reply a body with a 200 stands for; null when it cannot be read. */
export function readGift(body: unknown): GiftReply | null {
  const o = fieldsOf(body)
  if (!o) return null
  const { status } = o
  if (status === 'ended' || status === 'notStarted') return { kind: 'none', reason: 'ended' }
  if (status === 'unavailable') return { kind: 'none', reason: 'unavailable' }
  if (status !== 'available' && status !== 'claimed' && status !== 'soldOut') return null
  const holds = amount(o.amount)
  const endsAt = time(o.endsAt)
  const { id, currency, validHours } = o
  if (
    typeof id !== 'string' ||
    letterYear(id) === null ||
    holds === null ||
    endsAt === null ||
    typeof currency !== 'string' ||
    !CURRENCY.test(currency) ||
    !Number.isInteger(validHours) ||
    (validHours as number) < 1 ||
    (validHours as number) > MAX_HOURS
  ) {
    return null
  }
  const expiresAt = status === 'claimed' ? time(o.expiresAt) : null
  const remaining = status === 'claimed' ? amount(o.remaining) : null
  if (status === 'claimed' && (expiresAt === null || remaining === null)) return null
  const letter: KnownLetter = {
    id,
    status,
    amount: holds,
    currency,
    validHours: validHours as number,
    endsAt,
    expiresAt,
    remaining,
  }
  return { kind: 'letter', letter }
}

/**
 * Asks about the letter, or takes the one named. Only the provider's own address hears its key:
 * no redirect is followed. What goes wrong is told by its kind, never with the answer's text.
 */
export async function askGift(
  fetchFn: Fetch,
  provider: LetterProvider,
  take?: string,
): Promise<GiftReply> {
  try {
    const response = await fetchFn(`${provider.origin}${GIFT_PATH}`, {
      method: take ? 'POST' : 'GET',
      headers: {
        Accept: 'application/json',
        ...(provider.authKind === 'x-api-key'
          ? { 'x-api-key': provider.key }
          : { Authorization: `Bearer ${provider.key}` }),
        ...(take ? { 'Content-Type': 'application/json' } : {}),
      },
      ...(take ? { body: JSON.stringify({ id: take }) } : {}),
      redirect: 'error',
      signal: AbortSignal.timeout(take ? TAKE_MS : ASK_MS),
    })
    const text = await readLimited(response, MAX_BYTES)
    let body: unknown = null
    try {
      body = text === null ? null : (JSON.parse(text) as unknown)
    } catch {
      // Read below as an answer that says nothing.
    }
    if (response.status === 200) {
      return readGift(body) ?? { kind: 'failed', reason: 'an answer it cannot read' }
    }
    if (response.status === 401) return { kind: 'refused' }
    if (response.status === 429) return { kind: 'busy' }
    const code = fieldsOf(fieldsOf(body)?.error)?.code
    if (response.status === 403 && code === 'gift_limited') return { kind: 'limited' }
    // A server from before the letter has no such address.
    if (response.status === 404) return { kind: 'none', reason: 'ended' }
    return { kind: 'failed', reason: `HTTP ${response.status}` }
  } catch (error) {
    const slow = (error as Error)?.name === 'TimeoutError'
    return { kind: 'failed', reason: slow ? 'no answer in time' : 'no connection' }
  }
}
