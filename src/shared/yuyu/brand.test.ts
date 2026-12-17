import { describe, expect, it } from 'vitest'
import { parseRelayInfo, RELAY_PROTOCOL, trustedRelay } from '@shared/remote/relay'
import { RELAY_URL, SERVICE_DOMAINS, siteUrl, sitePrefix } from './brand'
import { isRelayName } from './relays'

describe('siteUrl', () => {
  it('puts Chinese pages at the root and English ones under /en', () => {
    expect(sitePrefix('zh-CN')).toBe('')
    expect(sitePrefix('en')).toBe('/en')
    expect(siteUrl('/signin/app/', 'zh-CN')).toBe('https://code.anzhiyu.com/signin/app/')
    expect(siteUrl('/signin/app/')).toBe('https://code.anzhiyu.com/en/signin/app/')
  })
})

describe('the project relay', () => {
  it('sends the token only to the relays named after it, not the rest of its domain', () => {
    expect(trustedRelay(RELAY_URL, RELAY_URL)).toBe(true)
    expect(trustedRelay('https://hk.yuyu-code-relay.anzhiyu.com', RELAY_URL)).toBe(true)
    expect(trustedRelay('https://yuyu-code-relay-hk.anzhiyu.com', RELAY_URL)).toBe(true)
    expect(trustedRelay('http://hk.yuyu-code-relay.anzhiyu.com', RELAY_URL)).toBe(false)
    expect(trustedRelay('http://yuyu-code-relay-hk.anzhiyu.com', RELAY_URL)).toBe(false)
    for (const other of [
      'https://anzhiyu.com',
      'https://www.anzhiyu.com',
      'https://code.anzhiyu.com',
      'https://yuyu-code-push.anzhiyu.com',
      'https://yuyu-code-relay-.anzhiyu.com',
      'https://yuyu-code-relay-hk.other.anzhiyu.com',
      'https://evilyuyu-code-relay.anzhiyu.com',
      'https://yuyu-code-relay.anzhiyu.com.example.com',
    ]) {
      expect(trustedRelay(other, RELAY_URL), other).toBe(false)
    }
    // A trailing dot names the same host, and does not widen it.
    const dotted = 'https://yuyu-code-relay.anzhiyu.com.'
    expect(trustedRelay('https://hk.yuyu-code-relay.anzhiyu.com.', dotted)).toBe(true)
    expect(trustedRelay('https://yuyu-code-relay-hk.anzhiyu.com.', dotted)).toBe(true)
    expect(trustedRelay('https://www.anzhiyu.com.', dotted)).toBe(false)
  })

  it('names each service host, not the domain they share', () => {
    expect(SERVICE_DOMAINS).toEqual([
      'code.anzhiyu.com',
      'yuyu-code-relay.anzhiyu.com',
      'yuyu-code-push.anzhiyu.com',
      'yuyu-code-download.anzhiyu.com',
      'yuyu-code-app.anzhiyu.com',
      'yuyu-code-connectors.anzhiyu.com',
    ])
  })
})

describe('the name a relay answers GET /v1 with', () => {
  const answer = (relay: unknown) => ({
    relay,
    protocol: RELAY_PROTOCOL,
    regions: [],
    features: [],
  })

  it("takes the project's, yuyu, and that of Kettu's own relay program, kettu", () => {
    expect(parseRelayInfo(answer('yuyu'))?.relay).toBe('yuyu')
    expect(parseRelayInfo(answer('kettu'))?.relay).toBe('kettu')
  })

  it('takes no other name', () => {
    for (const relay of ['Yuyu', 'KETTU', 'yuyu-code', 'kettu-relay', '', null, undefined, 1]) {
      expect(isRelayName(relay)).toBe(false)
      expect(parseRelayInfo(answer(relay))).toBeNull()
    }
  })
})
