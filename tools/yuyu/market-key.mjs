// @ts-check
// Release gate for the Marketplace plugin-review Ed25519 public key pinned in
// src/agent-host/plugins/market-key.json.
//
//   node tools/yuyu/market-key.mjs check [--allow-legacy-unkeyed-market]
//
// By default, official release packaging and signing refuse an empty key so an accidental revert
// or merge mistake can never silently ship an unverified build once signing is rolled out.
// Pre-rollout legacy-only builds must opt in explicitly via --allow-legacy-unkeyed-market.

import { createPublicKey } from 'node:crypto'
import { existsSync, readFileSync, realpathSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'
import { KETTU_KEYS } from './kettu-keys.mjs'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
export const MARKET_KEY_FILE = 'src/agent-host/plugins/market-key.json'
export const MARKET_KEY_MODULE = 'src/agent-host/plugins/market-key.ts'
const REVIEW_FIXTURE_FILE = 'src/agent-host/plugins/fixtures/plugin-review-v1.json'
const RAW_ED25519_PUBLIC_KEY = /^[A-Za-z0-9+/]{43}=$/

/** @param {string} root */
function fixturePublicKey(root) {
  const file = path.join(root, REVIEW_FIXTURE_FILE)
  if (!existsSync(file)) return null
  const parsed = JSON.parse(readFileSync(file, 'utf8'))
  return typeof parsed?.publicKey === 'string' ? parsed.publicKey : null
}

/**
 * Validates the raw `publicKey` field from market-key.json.
 * @param {unknown} raw
 * @param {{ fixtureKey?: string | null }} [options]
 * @returns {string | null}
 */
export function parseMarketPublicKeyRaw(raw, options = {}) {
  if (raw === null) return null
  if (typeof raw !== 'string' || !RAW_ED25519_PUBLIC_KEY.test(raw)) {
    throw new Error(`${MARKET_KEY_FILE} publicKey must be null or 32-byte standard Base64`)
  }
  const bytes = Buffer.from(raw, 'base64')
  if (bytes.length !== 32 || bytes.toString('base64') !== raw) {
    throw new Error(`${MARKET_KEY_FILE} publicKey is not canonical 32-byte standard Base64`)
  }
  if (options.fixtureKey && raw === options.fixtureKey) {
    throw new Error(`${MARKET_KEY_FILE} holds the test fixture public key`)
  }
  if (KETTU_KEYS.includes(raw)) {
    throw new Error(`${MARKET_KEY_FILE} holds one of Kettu's public keys`)
  }
  const key = createPublicKey({
    key: { kty: 'OKP', crv: 'Ed25519', x: bytes.toString('base64url') },
    format: 'jwk',
  })
  if (key.type !== 'public' || key.asymmetricKeyType !== 'ed25519') {
    throw new Error(`${MARKET_KEY_FILE} publicKey is not a valid Ed25519 public key`)
  }
  return raw
}

/**
 * Checks that the checkout wires market-key.json into MARKET_PUBLIC_KEY and holds a valid pinned
 * Ed25519 public key (unless `allowLegacyUnkeyed` is explicitly true for pre-rollout builds).
 * @param {{ root?: string, allowLegacyUnkeyed?: boolean }} [options]
 * @returns {string | null}
 */
export function checkMarketKey(options = {}) {
  const root = options.root ?? ROOT
  const allowLegacyUnkeyed = options.allowLegacyUnkeyed === true

  const keyFile = path.join(root, MARKET_KEY_FILE)
  if (!existsSync(keyFile)) {
    throw new Error(`${MARKET_KEY_FILE} is missing`)
  }
  let parsed
  try {
    parsed = JSON.parse(readFileSync(keyFile, 'utf8'))
  } catch {
    throw new Error(`${MARKET_KEY_FILE} is not valid JSON`)
  }
  if (
    !parsed ||
    typeof parsed !== 'object' ||
    Array.isArray(parsed) ||
    !Object.hasOwn(parsed, 'publicKey') ||
    Object.keys(parsed).some((key) => key !== 'publicKey')
  ) {
    throw new Error(`${MARKET_KEY_FILE} must be a JSON object with a single "publicKey" field`)
  }

  const moduleFile = path.join(root, MARKET_KEY_MODULE)
  if (!existsSync(moduleFile)) {
    throw new Error(`${MARKET_KEY_MODULE} is missing`)
  }
  const source = readFileSync(moduleFile, 'utf8')
  if (
    !source.includes('./market-key.json') ||
    !/export\s+const\s+MARKET_PUBLIC_KEY[\s\S]*parseMarketPublicKey\(\s*marketKeyConfig\.publicKey\s*,?\s*\)/.test(
      source,
    )
  ) {
    throw new Error(`${MARKET_KEY_MODULE} must load MARKET_PUBLIC_KEY from ${MARKET_KEY_FILE}`)
  }

  const publicKey = parseMarketPublicKeyRaw(parsed.publicKey, {
    fixtureKey: fixturePublicKey(root),
  })
  if (publicKey === null && !allowLegacyUnkeyed) {
    throw new Error(
      `${MARKET_KEY_FILE} has no Marketplace plugin public key pinned: pin the Ed25519 key ` +
        '(standard Base64 of 32 bytes) together with the signed index and per-version review, ' +
        'or pass --allow-legacy-unkeyed-market for a pre-rollout legacy-only release',
    )
  }
  return publicKey
}

function main() {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      'allow-legacy-unkeyed-market': { type: 'boolean', default: false },
    },
  })
  const [verb, ...rest] = positionals
  if (verb !== 'check' || rest.length > 0) {
    throw new Error('usage: node tools/yuyu/market-key.mjs check [--allow-legacy-unkeyed-market]')
  }
  const key = checkMarketKey({ allowLegacyUnkeyed: values['allow-legacy-unkeyed-market'] })
  console.log(
    key
      ? `Marketplace plugin public key pinned (${key.slice(0, 8)}...)`
      : 'Legacy pre-rollout build explicitly allowed without Marketplace plugin public key',
  )
}

const isMain =
  import.meta.main ?? realpathSync(process.argv[1] ?? '.') === fileURLToPath(import.meta.url)

if (isMain) {
  try {
    main()
  } catch (error) {
    console.error(error instanceof Error ? error.message : error)
    process.exitCode = 1
  }
}
