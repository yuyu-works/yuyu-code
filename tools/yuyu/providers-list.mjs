// @ts-check
// Makes D/providers.json, the signed list of model providers that apps and daemons read each hour:
// the presets this checkout bundles under a number of their own, and a letter if there is one to
// tell of. It writes the list to the output and puts nothing online:
//
//   UPDATE_SIGNING_KEY="$(cat harnesses-current.pem)" \
//     node tools/yuyu/providers-list.mjs <number> [--letter <letter.json>] > providers.json
//
// The letter is checked by the app's own code, and the signature against the key apps have built
// in. No dependencies.

import { createPrivateKey, createPublicKey, sign, verify } from 'node:crypto'
import { readFileSync, realpathSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'
import { appCode } from './app-code.mjs'

/** @param {string} file @returns {any} */
const appJson = (file) =>
  JSON.parse(readFileSync(new URL(`../../${file}`, import.meta.url), 'utf8'))

/**
 * The next list: the bundled one with its new number, and the letter in YUYU.API's entry.
 * @param {any} bundled
 * @param {number} number
 * @param {unknown} [letter]
 */
export async function nextList(bundled, number, letter) {
  // An app keeps the list with the higher number, so one below its own would never be read.
  if (!Number.isSafeInteger(number) || number <= bundled.sequence) {
    throw new Error(`the number has to be above ${bundled.sequence}, which this version bundles`)
  }
  return {
    ...bundled,
    sequence: number,
    updatedAt: new Date().toISOString(),
    presets:
      letter === undefined
        ? bundled.presets
        : await withLetter(bundled.presets, /** @type {any} */ (letter)),
  }
}

/** @param {any[]} presets @param {any} letter */
async function withLetter(presets, letter) {
  const { readListedLetter } = await appCode('src/agent-host/letter/listed.ts')
  const read = readListedLetter(letter)
  if (!read) {
    throw new Error(
      'the app would not take this letter: it needs id, amount, currency, validHours, startsAt ' +
        'and endsAt, the times in UTC as 2030-05-01T04:00:00Z and the end after the start',
    )
  }
  if (read.endsAt <= Date.now()) throw new Error('the letter has ended already')
  // Everybody can read the list, so a note left in the letter's file must not get into it.
  const { id, amount, currency, validHours, startsAt, endsAt } = letter
  const told = { id, amount, currency, validHours, startsAt, endsAt }
  return presets.map((preset) => (preset.id === 'yuyu' ? { ...preset, letter: told } : preset))
}

/**
 * The list as the app reads it, signed with the key it takes it under and no other.
 * @param {unknown} list
 * @param {string} pem
 * @param {string} publicKey
 */
export function signedList(list, pem, publicKey) {
  const bytes = Buffer.from(JSON.stringify(list), 'utf8')
  const x = Buffer.from(publicKey, 'base64').toString('base64url')
  const current = createPublicKey({ key: { kty: 'OKP', crv: 'Ed25519', x }, format: 'jwk' })
  const signature = sign(null, bytes, createPrivateKey(pem))
  if (!verify(null, bytes, current, signature)) {
    throw new Error("the app's current harnesses key does not accept this key's signature")
  }
  return JSON.stringify({
    payload: bytes.toString('base64url'),
    signature: signature.toString('base64url'),
  })
}

if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const { values, positionals } = parseArgs({
      allowPositionals: true,
      options: { letter: { type: 'string' } },
    })
    const [number, ...rest] = positionals
    if (!number || rest.length > 0) {
      throw new Error('usage: providers-list.mjs <number> [--letter <letter.json>]')
    }
    const pem = process.env.UPDATE_SIGNING_KEY ?? ''
    if (!pem.trim()) throw new Error('UPDATE_SIGNING_KEY is not set')
    const letter = values.letter ? JSON.parse(readFileSync(values.letter, 'utf8')) : undefined
    const list = await nextList(
      appJson('src/agent-host/providers/presets.json'),
      Number(number),
      letter,
    )
    const signed = signedList(list, pem, appJson('src/main/update-keys.json').harnesses.current)
    process.stdout.write(`${signed}\n`)
    const about = letter
      ? `${letter.id} from ${letter.startsAt} until ${letter.endsAt}`
      : 'no letter'
    console.error(`List ${list.sequence}: ${list.presets.length} presets, ${about}`)
  } catch (error) {
    console.error(`providers-list: ${error instanceof Error ? error.message : error}`)
    process.exitCode = 1
  }
}
