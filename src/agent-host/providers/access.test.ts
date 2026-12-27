import { createHash } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import type { ModelProvider } from '@shared/providers'
import { providerAccess } from './access'

const KEY = 'sk-test-fixture-000000'
const PROVIDER = {
  endpoints: { chat: 'https://relay.example.com/v1', gemini: 'https://relay.example.com/v1beta' },
  authKind: 'bearer',
  headers: { 'X-Tenant': 'header-fixture', 'X-Team': 'a' },
} satisfies Pick<ModelProvider, 'endpoints' | 'authKind' | 'headers'>

const print = (
  changes: Partial<
    typeof PROVIDER | Pick<ModelProvider, 'authKind' | 'headers' | 'endpoints'>
  > = {},
  key: string | null = KEY,
  protocol: 'chat' | 'gemini' = 'chat',
) => providerAccess({ ...PROVIDER, ...changes }, protocol, key).print

describe('providerAccess', () => {
  it('changes with the key, the address, the way to sign in and the headers', () => {
    const before = print()
    expect(print({}, 'sk-test-fixture-111111')).not.toBe(before)
    expect(print({}, null)).not.toBe(before)
    expect(print({ endpoints: { chat: 'https://relay.example.com/v2' } })).not.toBe(before)
    expect(print({ endpoints: {} })).not.toBe(before)
    expect(print({ authKind: 'x-api-key' })).not.toBe(before)
    expect(print({ headers: { ...PROVIDER.headers, 'X-Team': 'b' } })).not.toBe(before)
    expect(print({ headers: { 'X-Tenant': 'header-fixture' } })).not.toBe(before)
  })

  it('stays the same for what no request of the protocol carries', () => {
    const before = print()
    expect(print()).toBe(before)
    expect(print({ headers: { 'X-Team': 'a', 'X-Tenant': 'header-fixture' } })).toBe(before)
    const { chat } = PROVIDER.endpoints
    expect(print({ endpoints: { chat, anthropic: 'https://relay.example.com' } })).toBe(before)
    // A key kept while authentication is off goes to Gemini alone.
    const off = { authKind: 'none' } as const
    expect(print(off, KEY)).toBe(print(off, null))
    expect(print(off, KEY, 'gemini')).not.toBe(print(off, null, 'gemini'))
  })

  it('gives away neither the key nor a digest of it that can be checked against', () => {
    const shown = JSON.stringify(providerAccess(PROVIDER, 'chat', KEY))
    expect(shown).not.toContain(KEY)
    expect(shown).not.toContain('header-fixture')
    const { chat } = PROVIDER.endpoints
    const sent = Object.entries(PROVIDER.headers).sort(([a], [b]) => (a < b ? -1 : 1))
    for (const text of [KEY, JSON.stringify([chat, 'bearer', KEY, sent])]) {
      expect(shown).not.toContain(createHash('sha256').update(text).digest('base64'))
    }
  })
})
