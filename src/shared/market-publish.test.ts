import { describe, expect, it } from 'vitest'
import {
  isWithdrawn,
  publisherNameProblem,
  type MineVersion,
  LISTING_DESCRIPTION_CHARS,
  LISTING_LINE_CHARS,
  isPublishedReadyForAccount,
  lineLength,
  lineProblem,
  marketAccountIdentity,
  sameMarketAccount,
  suggestedPublisherName,
  type MarketAccount,
  type MarketPublished,
} from './market-publish'

const fits = 'x'.repeat(LISTING_LINE_CHARS)
const over = 'x'.repeat(LISTING_LINE_CHARS + 1)

describe('lineLength', () => {
  it('counts characters, not UTF-16 units', () => {
    expect(lineLength('abc')).toBe(3)
    expect(lineLength('写提交说明')).toBe(5)
    // One emoji is two UTF-16 units but one character to the person typing it.
    expect(lineLength('a\u{1F600}b')).toBe(3)
    expect('a\u{1F600}b'.length).toBe(4)
  })

  it('counts nothing for an empty text', () => {
    expect(lineLength('')).toBe(0)
  })
})

describe('lineProblem', () => {
  it('lets a line of the limit through and stops one past it', () => {
    expect(lineProblem(fits)).toBeNull()
    expect(lineProblem(over)).toBe('long')
  })

  it('counts a line of emoji by characters', () => {
    const emoji = '\u{1F600}'.repeat(LISTING_LINE_CHARS)
    expect(emoji.length).toBe(LISTING_LINE_CHARS * 2)
    expect(lineProblem(emoji)).toBeNull()
    expect(lineProblem(`${emoji}\u{1F600}`)).toBe('long')
  })

  it('ignores the spaces around a line', () => {
    expect(lineProblem(`  ${fits}  `)).toBeNull()
  })

  it('refuses an empty line and a line break', () => {
    expect(lineProblem('')).toBe('empty')
    expect(lineProblem('   ')).toBe('empty')
    expect(lineProblem('one\ntwo')).toBe('multiline')
    expect(lineProblem('one\r\ntwo')).toBe('multiline')
  })

  it('keeps a longer line that is listed already until it is edited', () => {
    const listed = 'y'.repeat(LISTING_DESCRIPTION_CHARS)
    expect(lineProblem(listed, listed)).toBeNull()
    // The first edit has to bring it to the limit, however little it changes.
    expect(lineProblem(listed.slice(1), listed)).toBe('long')
    expect(lineProblem(listed.slice(0, LISTING_LINE_CHARS), listed)).toBeNull()
  })

  it('does not keep a line that was never listed', () => {
    expect(lineProblem(over, null)).toBe('long')
    expect(lineProblem(over, fits)).toBe('long')
  })

  it('does not keep an empty or multi-line line either', () => {
    expect(lineProblem('', '')).toBe('empty')
    expect(lineProblem('a\nb', 'a\nb')).toBe('multiline')
  })

  it('takes another limit when asked', () => {
    expect(lineProblem('abcd', null, 3)).toBe('long')
    expect(lineProblem('abc', null, 3)).toBeNull()
  })
})

const ALICE: MarketAccount = { name: 'Alice', email: 'alice@example.com' }
const BOB: MarketAccount = { name: 'Bob', email: 'bob@example.com' }

function makePublished(account: MarketAccount | null): MarketPublished {
  return {
    account,
    mine: null,
    error: null,
    drafts: [],
    origins: {},
  }
}

describe('sameMarketAccount', () => {
  it('matches identical accounts and case-insensitive emails', () => {
    expect(sameMarketAccount(ALICE, { name: 'Alice', email: 'alice@example.com' })).toBe(true)
    expect(sameMarketAccount(ALICE, { name: 'Alice Renamed', email: '  ALICE@example.com ' })).toBe(
      true,
    )
    expect(sameMarketAccount(null, null)).toBe(true)
    expect(sameMarketAccount(undefined, undefined)).toBe(true)
  })

  it('distinguishes signed-out, unknown, and different accounts', () => {
    expect(sameMarketAccount(undefined, null)).toBe(false)
    expect(sameMarketAccount(undefined, ALICE)).toBe(false)
    expect(sameMarketAccount(null, ALICE)).toBe(false)
    expect(sameMarketAccount(ALICE, null)).toBe(false)
    expect(sameMarketAccount(ALICE, BOB)).toBe(false)
    expect(sameMarketAccount({ name: 'A', email: '' }, { name: 'B', email: '' })).toBe(false)
  })
})

describe('isPublishedReadyForAccount', () => {
  it('rejects null published, signed-out snapshots, and mismatched accounts', () => {
    expect(isPublishedReadyForAccount(ALICE, null)).toBe(false)
    expect(isPublishedReadyForAccount(ALICE, makePublished(null))).toBe(false)
    expect(isPublishedReadyForAccount(null, makePublished(null))).toBe(false)
    expect(isPublishedReadyForAccount(null, makePublished(ALICE))).toBe(false)
    expect(isPublishedReadyForAccount(undefined, makePublished(ALICE))).toBe(false)
    expect(isPublishedReadyForAccount(BOB, makePublished(ALICE))).toBe(false)
  })

  it('accepts published snapshots matching the current signed-in account', () => {
    expect(isPublishedReadyForAccount(ALICE, makePublished(ALICE))).toBe(true)
    expect(
      isPublishedReadyForAccount(
        { name: 'Alice', email: 'ALICE@EXAMPLE.COM' },
        makePublished(ALICE),
      ),
    ).toBe(true)
  })
})

describe('marketAccountIdentity', () => {
  it('returns a safe signed-out identity when account is null or undefined', () => {
    expect(marketAccountIdentity(null)).toEqual({
      signedIn: false,
      name: null,
      email: null,
      initial: null,
      avatar: null,
    })
    expect(marketAccountIdentity(undefined)).toEqual({
      signedIn: false,
      name: null,
      email: null,
      initial: null,
      avatar: null,
    })
  })

  it('derives name and uppercase initial with safe fallbacks', () => {
    expect(marketAccountIdentity({ name: '  alice ', email: 'a@example.com' })).toEqual({
      signedIn: true,
      name: 'alice',
      email: 'a@example.com',
      initial: 'A',
      avatar: null,
    })
    expect(marketAccountIdentity({ name: null, email: 'bob@example.com' })).toEqual({
      signedIn: true,
      name: 'bob@example.com',
      email: 'bob@example.com',
      initial: 'B',
      avatar: null,
    })
    expect(marketAccountIdentity({ name: '   ', email: '   ' })).toEqual({
      signedIn: true,
      name: null,
      email: '   ',
      initial: null,
      avatar: null,
    })
  })
})

describe('publisherNameProblem', () => {
  it('refuses digits and hyphens alone, which would publish a phone or account number', () => {
    expect(publisherNameProblem('12345678')).toBe('handleDigits')
    expect(publisherNameProblem('138-0013-8000')).toBe('handleDigits')
    expect(publisherNameProblem('7')).toBe('handleDigits')
  })

  it('takes a name with a letter, and refuses a shape a handle cannot have', () => {
    expect(publisherNameProblem('ada42')).toBeNull()
    expect(publisherNameProblem('42-ada')).toBeNull()
    expect(publisherNameProblem('-ada')).toBe('handleInvalid')
    expect(publisherNameProblem('')).toBe('handleInvalid')
  })
})

describe('suggestedPublisherName', () => {
  const unnamed: MarketAccount = { name: null, email: 'ada.king@example.com' }

  it('offers nothing to an account without a name, so no part of its email goes public', () => {
    expect(suggestedPublisherName(unnamed, { ...unnamed, name: '  ' })).toBe('')
    expect(suggestedPublisherName(null, undefined)).toBe('')
  })

  it('shapes the first account name there is, and drops one that cannot be a publisher name', () => {
    expect(suggestedPublisherName(unnamed, { ...unnamed, name: ' Ada King! ' })).toBe('ada-king')
    expect(suggestedPublisherName({ name: `${'a'.repeat(31)} b` })).toBe('a'.repeat(31))
    expect(suggestedPublisherName({ name: '138 0013 8000' })).toBe('')
    expect(suggestedPublisherName({ name: '张三' })).toBe('')
  })
})

describe('isWithdrawn', () => {
  const version = (status: MineVersion['status']) => ({ status }) as MineVersion

  it('is so once nothing but withdrawn versions is left', () => {
    expect(isWithdrawn({ current: null, versions: [version('withdrawn')] })).toBe(true)
  })

  it('is not while a version is live or waits for review', () => {
    const withdrawn = version('withdrawn')
    expect(isWithdrawn({ current: '1.0.0', versions: [version('live'), withdrawn] })).toBe(false)
    expect(isWithdrawn({ current: null, versions: [version('held'), withdrawn] })).toBe(false)
    expect(isWithdrawn({ current: null, versions: [] })).toBe(false)
  })
})
