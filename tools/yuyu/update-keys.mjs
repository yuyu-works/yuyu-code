// @ts-check
// Makes Yuyu Code's own update keys on the Mac that signs its releases: an Ed25519 pair for each key
// src/main/update-keys.json holds, release, sources and harnesses, each current and next. The app
// takes an update file, a source list or a harness manifest only with a signature under one of them.
//
//   node tools/yuyu/update-keys.mjs [new folder]
//   node tools/yuyu/update-keys.mjs --replace release-current [folder]
//
// The second replaces one key that is lost or leaked: a current key by its next one, which gets a
// new next key, or a next key by a new one. The other keys stay as they are.
//
// Each private key goes to a PKCS#8 PEM file of its own and is never printed. The public keys alone
// are printed, and kept beside them in update-keys.json, as src/main/update-keys.json holds them.
//
// The folder is ~/.yuyu-code-keys unless named, outside Desktop and Documents, which iCloud may
// sync. The keys are made in a new folder beside it that takes its name only once all six are
// written and checked, so a run that fails leaves nothing behind. No key is ever overwritten or
// deleted: the folder with a replaced key is renamed. Time Machine leaves the folder out, since it
// would copy the keys as they are. No dependencies.

import { execFileSync } from 'node:child_process'
import { createPrivateKey, createPublicKey, generateKeyPairSync } from 'node:crypto'
import {
  lstatSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { parseArgs } from 'node:util'

const NAMES = ['release', 'sources', 'harnesses'].flatMap((family) => [
  `${family}-current`,
  `${family}-next`,
])
const PUBLIC = 'update-keys.json'

/**
 * Checks that the keys go where the path says, and that no one else can put another folder there:
 * no link on the way, and each folder above writable by its owner alone, this user or root, or
 * sticky as /tmp is.
 * @param {string} parent
 */
function checkWay(parent) {
  const real = realpathSync(parent)
  if (real !== parent) throw new Error(`${parent} leads through a link: name ${real} instead`)
  for (let folder = parent; ; folder = dirname(folder)) {
    const { uid, mode } = lstatSync(folder)
    if ((uid !== 0 && uid !== process.getuid?.()) || (mode & 0o022 && !(mode & 0o1000)))
      throw new Error(`Others can change ${folder}: name a folder somewhere only you can`)
    if (folder === dirname(folder)) return
  }
}

/**
 * Checks that the new folder is open to its owner alone. An access control list, which a folder
 * takes over from the one above, lets others in whatever the mode says, and passes to each file.
 * @param {string} folder
 * @param {string} parent
 */
function checkPrivate(folder, parent) {
  if (lstatSync(folder).mode & 0o077) throw new Error(`Others can open ${folder}`)
  const listed = execFileSync('/bin/ls', ['-lde', folder], { encoding: 'utf8' })
  if (/^ \d+: /m.test(listed))
    throw new Error(`${parent} hands its access control list on to new folders: name another place`)
}

/** @param {import('node:crypto').KeyObject} key @returns {string} as update-keys.json holds it */
function publicHalf(key) {
  const { x } = createPublicKey(key).export({ format: 'jwk' })
  if (!x) throw new Error('A key has no public half')
  return Buffer.from(x, 'base64url').toString('base64')
}

/**
 * Writes a private key to its file, and reads it back as signing will.
 * @param {string} file
 * @param {string} pem
 * @returns {string} its public key
 */
function writeKey(file, pem) {
  // On the disk before the public key is printed.
  writeFileSync(file, pem, { flag: 'wx', mode: 0o600, flush: true })
  return publicHalf(createPrivateKey(readFileSync(file, 'utf8')))
}

function newKey() {
  return generateKeyPairSync('ed25519')
    .privateKey.export({ type: 'pkcs8', format: 'pem' })
    .toString()
}

/** @typedef {Record<string, Record<string, string>>} Keys the public keys, by family and slot */

/** Writes six new keys into the folder. @param {string} folder @returns {Keys} */
function makeKeys(folder) {
  /** @type {Keys} */
  const keys = {}
  for (const name of NAMES) {
    const [family, slot] = name.split('-')
    ;(keys[family] ??= {})[slot] = writeKey(join(folder, `${name}.pem`), newKey())
  }
  return keys
}

/**
 * Writes the keys of `old` into the folder with one of them replaced. A key `old` lacks, as when it
 * is kept in the backup alone, stays where it is, unless it has to take the replaced one's place.
 * @param {string} folder
 * @param {string} old
 * @param {string} replaced
 * @returns {Keys}
 */
function replaceKey(folder, old, replaced) {
  /** @type {Keys} */
  const keys = JSON.parse(readFileSync(join(old, PUBLIC), 'utf8'))
  const [family, slot] = replaced.split('-')
  for (const name of NAMES) {
    const [ofFamily, ofSlot] = name.split('-')
    const file = join(old, `${name}.pem`)
    const promoted = replaced === `${family}-current` && name === `${family}-next`
    if (name === replaced || !lstatSync(file, { throwIfNoEntry: false })) {
      if (promoted)
        throw new Error(`${name}.pem is to take over: put it back from the backup first`)
      continue
    }
    const to = promoted ? replaced : name
    if (writeKey(join(folder, `${to}.pem`), readFileSync(file, 'utf8')) !== keys[ofFamily][ofSlot])
      throw new Error(`${name}.pem is not the key ${PUBLIC} beside it names`)
  }
  if (slot === 'current') keys[family].current = keys[family].next
  keys[family].next = writeKey(join(folder, `${family}-next.pem`), newKey())
  return keys
}

/**
 * Has Time Machine leave the folder out, under any name it gets: with the mark `tmutil addexclusion`
 * puts on it, a property list of "com.apple.backupd", since that command can take 11 seconds.
 * @param {string} folder
 */
function keepFromBackups(folder) {
  const mark = '62706c6973743030 5f1011 636f6d2e6170706c652e6261636b757064 08'
  const end = `${'00'.repeat(6)}0101${'00'.repeat(7)}01${'00'.repeat(15)}1c`
  const value = (mark + end).replaceAll(' ', '')
  const name = 'com.apple.metadata:com_apple_backup_excludeItem'
  execFileSync('/usr/bin/xattr', ['-wx', name, value, folder])
  if (
    !execFileSync('/usr/bin/tmutil', ['isexcluded', folder], { encoding: 'utf8' }).includes(
      '[Excluded]',
    )
  )
    throw new Error(`Time Machine would copy ${folder}`)
}

/** @param {string} path */
function shellQuote(path) {
  return `'${path.replaceAll("'", "'\\''")}'`
}

/**
 * @param {string} making
 * @param {string} folder
 */
function replaceFolder(making, folder) {
  keepFromBackups(folder)
  const time = new Date().toISOString().replace(/\D/g, '').slice(0, 14)
  // Reserve an empty directory that only this rename may replace, even within the same second.
  const retired = mkdtempSync(`${folder}.until-${time}-`)
  try {
    renameSync(folder, retired)
  } catch (error) {
    rmdirSync(retired)
    throw error
  }
  try {
    renameSync(making, folder)
  } catch (error) {
    try {
      if (lstatSync(folder, { throwIfNoEntry: false }))
        throw new Error(`${folder} is occupied`, { cause: error })
      renameSync(retired, folder)
    } catch (restoreError) {
      console.error(`Could not restore the original keys from ${retired}. ${restoreError}`)
      console.error(`Once ${folder} no longer exists, restore the keys with this command`)
      console.error(`mv ${shellQuote(retired)} ${shellQuote(folder)}`)
    }
    throw error
  }
  console.error(`The keys as they were are in ${retired}.`)
}

function main() {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: { replace: { type: 'string' } },
  })
  const replaced = values.replace
  if (positionals.length > 1 || positionals[0] === '' || (replaced && !NAMES.includes(replaced)))
    throw new Error(
      `Usage: node tools/yuyu/update-keys.mjs [--replace <key>] [folder], a key being one of ${NAMES.join(', ')}`,
    )
  if (process.platform !== 'darwin') throw new Error('The keys are made on the Mac that signs')
  const folder = resolve(positionals[0] ?? join(homedir(), '.yuyu-code-keys'))
  const there = lstatSync(folder, { throwIfNoEntry: false })
  if (replaced && !there?.isDirectory()) throw new Error(`${folder} is not a folder of keys`)
  if (!replaced && there)
    throw new Error(`${folder} is already there, and no key is overwritten: name a new folder`)
  const parent = dirname(folder)
  checkWay(parent)
  const making = mkdtempSync(`${folder}.partial-`)
  /** @type {string} */
  let text
  try {
    checkPrivate(making, parent)
    keepFromBackups(making)
    const keys = replaced ? replaceKey(making, folder, replaced) : makeKeys(making)
    text = `${JSON.stringify(keys, null, 2)}\n`
    writeFileSync(join(making, PUBLIC), text, { flag: 'wx', mode: 0o600, flush: true })
    if (replaced) replaceFolder(making, folder)
    else renameSync(making, folder)
  } finally {
    rmSync(making, { recursive: true, force: true })
  }
  process.stdout.write(text)
  console.error(
    `The private keys are in ${folder}, which only you can open. Back them up as ` +
      'tools/yuyu/README.md says before the public keys go into src/main/update-keys.json.',
  )
}

try {
  main()
} catch (error) {
  console.error(error instanceof Error ? error.message : error)
  process.exitCode = 1
}
