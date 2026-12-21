import { generateKeyPairSync } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { MARKET_PUBLIC_KEY, parseMarketPublicKey } from './market-key'

const fixture = JSON.parse(
  readFileSync(new URL('./fixtures/plugin-review-v1.json', import.meta.url), 'utf8'),
) as { publicKey: string }

describe('marketplace plugin public key loader', () => {
  it('returns undefined for an explicit null and parses canonical 32-byte Ed25519 keys', () => {
    expect(parseMarketPublicKey(null)).toBeUndefined()
    const { publicKey } = generateKeyPairSync('ed25519')
    const raw = Buffer.from(`${publicKey.export({ format: 'jwk' }).x}`, 'base64url').toString(
      'base64',
    )
    const loaded = parseMarketPublicKey(raw)
    expect(loaded?.type).toBe('public')
    expect(loaded?.asymmetricKeyType).toBe('ed25519')
  })

  it('rejects malformed keys, non-canonical base64, and the test fixture key', () => {
    expect(() => parseMarketPublicKey(undefined)).toThrow(/public key/i)
    expect(() => parseMarketPublicKey('')).toThrow(/public key/i)
    expect(() => parseMarketPublicKey('not-base64')).toThrow(/public key/i)
    expect(() => parseMarketPublicKey(Buffer.alloc(31).toString('base64'))).toThrow(/public key/i)
    expect(() => parseMarketPublicKey(fixture.publicKey)).toThrow(/fixture/i)
    // Flip a non-canonical padding bit on a 44-char base64 string.
    const badPad = 'A'.repeat(42) + 'B='
    expect(() => parseMarketPublicKey(badPad)).toThrow(/canonical/i)
  })

  it('stays consistent with market-key.json in this checkout', () => {
    const config = JSON.parse(
      readFileSync(new URL('./market-key.json', import.meta.url), 'utf8'),
    ) as { publicKey: string | null }
    if (config.publicKey === null) {
      expect(MARKET_PUBLIC_KEY).toBeUndefined()
    } else {
      expect(MARKET_PUBLIC_KEY?.asymmetricKeyType).toBe('ed25519')
    }
  })
})
