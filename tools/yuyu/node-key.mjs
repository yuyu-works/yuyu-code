// @ts-check
// Makes the key that signs the relay's SHA256SUMS for the nodes' install script, and signs with it.
// The script, services/relay/install-node.sh, runs as root on other people's servers and takes
// nothing without this signature.
//
//   node tools/yuyu/node-key.mjs
//   node tools/yuyu/node-key.mjs sign <SHA256SUMS> [--key <pem>]
//
// The first makes an ECDSA P-256 pair, on the Mac that signs releases: the private half goes to
// ~/.yuyu-code-node-key/node-install.pem and is never printed, the public half into the script of
// this checkout and into the nodes' launcher. It never overwrites a key; when there is one it only
// puts its public half there. The second writes SHA256SUMS.sig beside the file. P-256 and not
// Ed25519, since the openssl command of Debian 11, Ubuntu 20.04 and RHEL 8 cannot check an Ed25519
// signature.

import { execFileSync } from 'node:child_process'
import { createPrivateKey, createPublicKey, generateKeyPairSync, sign, verify } from 'node:crypto'
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  writeFileSync,
} from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'

export const INSTALL_NODE = fileURLToPath(
  new URL('../../services/relay/install-node.sh', import.meta.url),
)
// What the script installs holds the same key, and checks every later version with it.
const LAUNCHER_KEY = fileURLToPath(
  new URL('../../services/relay/internal/launch/key.pem', import.meta.url),
)
const KEY_FILE = join(homedir(), '.yuyu-code-node-key', 'node-install.pem')
const BLOCK = /^node_key='(-----BEGIN PUBLIC KEY-----\n[^']*-----END PUBLIC KEY-----)'$/m

/** @param {string} pem @returns {string} the public half as the script holds it */
function publicHalf(pem) {
  const key = createPrivateKey(pem)
  if (key.asymmetricKeyType !== 'ec' || key.asymmetricKeyDetails?.namedCurve !== 'prime256v1')
    throw new Error('the node key is not an ECDSA P-256 key')
  return createPublicKey(key).export({ type: 'spki', format: 'pem' }).toString().trim()
}

/** The public key in the script, or null while it has none. @param {string} script */
export function scriptKey(script) {
  const key = BLOCK.exec(script)?.[1]
  if (!key) throw new Error('install-node.sh has no place for its key')
  return key.includes('no key yet') ? null : key
}

/** The script with this key's public half in it. @param {string} script @param {string} pem */
export const withKey = (script, pem) => script.replace(BLOCK, () => `node_key='${publicHalf(pem)}'`)

/**
 * Signs a SHA256SUMS, with the key the script checks and no other.
 * @param {Buffer} sums
 * @param {string} pem
 * @param {string} [script]
 */
export function signSums(sums, pem, script = readFileSync(INSTALL_NODE, 'utf8')) {
  const key = publicHalf(pem)
  if (scriptKey(script) !== key) throw new Error('install-node.sh holds another key than this one')
  const signature = sign('sha256', sums, pem)
  if (!verify('sha256', sums, key, signature)) throw new Error('the signature does not verify')
  return signature
}

function makeKey() {
  const folder = join(KEY_FILE, '..')
  mkdirSync(folder, { recursive: true, mode: 0o700 })
  chmodSync(folder, 0o700)
  if (process.platform === 'darwin') {
    // Time Machine would copy the key as it is.
    execFileSync('/usr/bin/tmutil', ['addexclusion', folder])
  }
  if (!existsSync(KEY_FILE)) {
    const { privateKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' })
    const pem = privateKey.export({ type: 'pkcs8', format: 'pem' })
    writeFileSync(KEY_FILE, pem, { flag: 'wx', mode: 0o600, flush: true })
  }
  if (lstatSync(KEY_FILE).mode & 0o077) throw new Error(`Others can read ${KEY_FILE}`)
  const pem = readFileSync(KEY_FILE, 'utf8')
  const key = publicHalf(pem)
  const script = readFileSync(INSTALL_NODE, 'utf8')
  const held = scriptKey(script)
  if (held && held !== key)
    throw new Error(`install-node.sh already holds another key than ${KEY_FILE}`)
  writeFileSync(INSTALL_NODE, withKey(script, pem))
  writeFileSync(LAUNCHER_KEY, `${key}\n`)
  console.log(key)
  console.error(
    `The private key is in ${KEY_FILE}, which only you can open: back it up encrypted. ` +
      'The public key is in services/relay/install-node.sh and in ' +
      'services/relay/internal/launch/key.pem: commit both files.',
  )
}

function main() {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: { key: { type: 'string' } },
  })
  if (positionals.length === 0 && !values.key) return makeKey()
  const [verb, file, ...rest] = positionals
  if (verb !== 'sign' || !file || rest.length > 0)
    throw new Error('usage: node tools/yuyu/node-key.mjs [sign <SHA256SUMS> [--key <pem>]]')
  const pem = readFileSync(values.key ?? KEY_FILE, 'utf8')
  writeFileSync(`${file}.sig`, signSums(readFileSync(file), pem))
  console.log(`${file}.sig`)
}

// Before Node.js 22.18 and 24.2, the entry point is identified by its real path.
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
