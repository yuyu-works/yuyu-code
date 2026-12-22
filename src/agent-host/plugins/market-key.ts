import { createPublicKey, type KeyObject } from 'node:crypto'
import marketKeyConfig from './market-key.json'

const RAW_ED25519_PUBLIC_KEY = /^[A-Za-z0-9+/]{43}=$/
const REVIEW_FIXTURE_PUBLIC_KEY = 'LJWe5rIoE3RzINm5OLqiCcavoEGLHozRg4zoxIy4G2E='

/**
 * Decodes the pinned Marketplace plugin-review Ed25519 public key (standard Base64 of 32 bytes).
 * Returns `undefined` only for an explicit `null` in pre-rollout legacy builds; any malformed or
 * test key throws instead of silently falling back to unverified Marketplace installs.
 */
export function parseMarketPublicKey(raw: unknown): KeyObject | undefined {
  if (raw === null) return undefined
  if (typeof raw !== 'string' || !RAW_ED25519_PUBLIC_KEY.test(raw)) {
    throw new Error('Marketplace plugin public key must be null or 32-byte standard Base64.')
  }
  if (raw === REVIEW_FIXTURE_PUBLIC_KEY) {
    throw new Error('Marketplace plugin public key must not be the test fixture key.')
  }
  const bytes = Buffer.from(raw, 'base64')
  if (bytes.length !== 32 || bytes.toString('base64') !== raw) {
    throw new Error('Marketplace plugin public key must be canonical 32-byte standard Base64.')
  }
  const key = createPublicKey({
    key: { kty: 'OKP', crv: 'Ed25519', x: bytes.toString('base64url') },
    format: 'jwk',
  })
  if (key.type !== 'public' || key.asymmetricKeyType !== 'ed25519') {
    throw new Error('Marketplace plugin public key must be an Ed25519 public key.')
  }
  return key
}

// Pin the release key in market-key.json when the signed index and per-version review ship
// together. Only a build without a key supports the legacy Marketplace.
export const MARKET_PUBLIC_KEY: KeyObject | undefined = parseMarketPublicKey(
  marketKeyConfig.publicKey,
)
