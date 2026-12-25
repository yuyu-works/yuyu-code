// `remote/account.json`: the Kettu account a client signed in to and its refresh token, beside the
// host's private key and kept the same way: encrypted by the system where it can, and in a file
// only the user can read either way. The access token is never written down.

import { randomBytes, randomUUID } from 'node:crypto'
import { mkdir, open, readFile, rm, stat } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { normalizeDeviceId } from '@shared/account-api'
import { webCryptoPrimitives } from '@shared/remote/primitives'
import type { IdentityCipher } from '../remote-identity'
import { quarantineFile, readJsonFile, UnreadFileError, writeFileAtomic } from '../json-file'
import { forgetUnread } from '../unread-files'

const VERSION = 1
const DEVICE_ID_VERSION = 1
const FILE_MODE = 0o600
const MAX_STORED_CHARS = 8192

const deviceIdLoads = new Map<string, Promise<string>>()

export interface StoredProfile {
  id: string
  email: string
  name: string | null
  avatarUrl: string | null
}

export interface StoredAccount {
  profile: StoredProfile
  subscription: string
  /** A system ciphertext, a wrapped rotation, or the daemon's unencrypted token. */
  token: string
  encrypted: boolean
  /** Kept without the system's encryption, as on Linux without a keyring. */
  plainText: boolean
}

export function accountFile(dataPath: string): string {
  return join(dataPath, 'remote', 'account.json')
}

/** Path of the unencrypted stable installation identifier shared across sign-ins on this machine. */
export function accountDeviceIdFile(dataPath: string): string {
  return join(dataPath, 'remote', 'device-id.json')
}

function parseDeviceIdFile(raw: unknown): string | null {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return null
  const { version, deviceId } = raw as Record<string, unknown>
  if (version !== DEVICE_ID_VERSION) return null
  return normalizeDeviceId(deviceId)
}

/**
 * Reads or creates the stable installation identifier stored beside `account.json` without system
 * keychain encryption so upgrades, sign-outs, or keychain resets keep the same device identity.
 */
export function loadAccountDeviceId(
  dataPath: string,
  warn: (message: string) => void = () => {},
): Promise<string> {
  const path = accountDeviceIdFile(dataPath)
  const pending = deviceIdLoads.get(path)
  if (pending) return pending
  const load = (async (): Promise<string> => {
    const read = await readJsonFile(path)
    if (read.kind === 'failed') throw new UnreadFileError(path, read.reason)
    if (read.kind === 'ok') {
      const parsed = parseDeviceIdFile(read.value)
      if (parsed) return parsed
    }
    if (read.kind !== 'missing') {
      warn(
        `${path} is invalid${read.kind === 'unreadable' ? `: ${read.reason}` : ''}; generating a new device id`,
      )
      await quarantineFile(path).catch(() => undefined)
    }
    const created = randomUUID()
    await writeFileAtomic(
      path,
      `${JSON.stringify({ version: DEVICE_ID_VERSION, deviceId: created }, null, 2)}\n`,
      FILE_MODE,
    )
    return created
  })().catch((error: unknown) => {
    deviceIdLoads.delete(path)
    throw error
  })
  deviceIdLoads.set(path, load)
  return load
}

const isText = (value: unknown, max = 1024): value is string =>
  typeof value === 'string' && value.length > 0 && value.length <= max

const isNullableText = (value: unknown): value is string | null =>
  value === null || isText(value, 2048)

function parse(raw: unknown): StoredAccount | null {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return null
  const { version, profile, subscription, token, encrypted, plainText } = raw as Record<
    string,
    unknown
  >
  if (version !== VERSION || typeof encrypted !== 'boolean' || typeof plainText !== 'boolean') {
    return null
  }
  if (!isText(token, MAX_STORED_CHARS) || !isText(subscription, 64)) return null
  if (typeof profile !== 'object' || profile === null) return null
  const { id, email, name, avatarUrl } = profile as Record<string, unknown>
  if (!isText(id) || !isText(email) || !isNullableText(name) || !isNullableText(avatarUrl)) {
    return null
  }
  return {
    profile: { id, email, name, avatarUrl },
    subscription,
    token,
    encrypted,
    plainText,
  }
}

/**
 * The stored account, or null when none is; a file that is not one is moved aside. Rejects with an
 * `UnreadFileError` when it could not be read, which does not mean signed out.
 */
export async function readAccount(
  path: string,
  warn: (message: string) => void,
): Promise<StoredAccount | null> {
  const read = await readJsonFile(path)
  if (read.kind === 'missing') return null
  if (read.kind === 'failed') throw new UnreadFileError(path, read.reason)
  if (read.kind === 'ok') {
    const version = (read.value as { version?: unknown } | null)?.version
    if (typeof version === 'number' && version > VERSION) {
      warn(`${path} is from a newer version of Kettu; signed out until signing in again`)
      return null
    }
  }
  const stored = read.kind === 'ok' ? parse(read.value) : null
  if (stored) return stored
  warn(`${path} is invalid${read.kind === 'unreadable' ? `: ${read.reason}` : ''}; signed out`)
  warn(`Moved the invalid file to ${await quarantineFile(path)}`)
  return null
}

type StoredToken = Pick<StoredAccount, 'token' | 'encrypted' | 'plainText'>
export type SealRotation = (token: string) => Promise<StoredToken>

/** The refresh token kept as the system can keep it. */
export async function sealToken(token: string, cipher: IdentityCipher): Promise<StoredToken> {
  const encrypted = await cipher.available()
  return {
    token: encrypted ? (await cipher.encrypt(token)).toString('base64') : token,
    encrypted,
    plainText: !encrypted || cipher.plainText(),
  }
}

// A colon cannot occur in the base64 ciphertext of a directly sealed token.
const WRAPPED = 'rotation-v1:'
const NONCE_BYTES = 12

/**
 * The server spends the old token on receipt. Secure a one-use key before sending it, so
 * even a keyring that locks during the request cannot strand the replacement in memory.
 */
export async function prepareRotation(
  cipher: IdentityCipher,
  accountId: string,
): Promise<SealRotation> {
  // Only the daemon opts out. The desktop cipher throws if protection is unavailable.
  if (!(await cipher.available())) return (token) => sealToken(token, cipher)
  if (cipher.plainText()) throw new Error('System keyring unavailable')
  const key = randomBytes(32)
  const encoded = key.toString('base64')
  const wrapped = await cipher.encrypt(encoded)
  if (cipher.plainText() || (await cipher.decrypt(wrapped)).result !== encoded) {
    throw new Error('System keyring unavailable')
  }
  const aes = await webCryptoPrimitives.aesGcm(key)
  return async (token) => {
    // Keep the existing file format whenever the keyring is still available.
    const direct = await sealToken(token, cipher).catch(() => null)
    if (direct && !direct.plainText) return direct
    const nonce = randomBytes(NONCE_BYTES)
    const body = await aes.seal(nonce, Buffer.from(token), Buffer.from(WRAPPED + accountId))
    return {
      token:
        WRAPPED +
        wrapped.toString('base64') +
        ':' +
        Buffer.concat([nonce, body]).toString('base64'),
      encrypted: true,
      plainText: false,
    }
  }
}

export async function openToken(stored: StoredAccount, cipher: IdentityCipher): Promise<string> {
  if (!stored.encrypted) return stored.token
  if (stored.token.startsWith(WRAPPED)) {
    const [wrapped, payload, extra] = stored.token.slice(WRAPPED.length).split(':')
    if (!wrapped || !payload || extra !== undefined) throw new Error('Invalid token envelope')
    const { result } = await cipher.decrypt(Buffer.from(wrapped, 'base64'))
    const key = Buffer.from(result, 'base64')
    if (key.length !== 32) throw new Error('Invalid rotation key')
    const aes = await webCryptoPrimitives.aesGcm(key)
    const data = Buffer.from(payload, 'base64')
    const token = await aes.open(
      data.subarray(0, NONCE_BYTES),
      data.subarray(NONCE_BYTES),
      Buffer.from(WRAPPED + stored.profile.id),
    )
    return Buffer.from(token).toString()
  }
  const { result } = await cipher.decrypt(Buffer.from(stored.token, 'base64'))
  return result
}

export async function writeAccount(path: string, stored: StoredAccount): Promise<void> {
  const file = { version: VERSION, ...stored }
  await writeFileAtomic(path, `${JSON.stringify(file, null, 2)}\n`, FILE_MODE)
  forgetUnread(path)
}

export type AccountPeekResult =
  | { kind: 'ok'; account: StoredAccount }
  | { kind: 'missing' }
  | { kind: 'newer-version' }
  | { kind: 'unreadable' }

/**
 * Reads the stored account without quarantining on transient read errors, for re-checking whether
 * another process rotated or removed the refresh token before a refresh attempt.
 */
export async function peekAccount(path: string): Promise<AccountPeekResult> {
  const read = await readJsonFile(path)
  if (read.kind === 'missing') return { kind: 'missing' }
  if (read.kind !== 'ok') return { kind: 'unreadable' }
  const version = (read.value as { version?: unknown } | null)?.version
  if (typeof version === 'number' && version > VERSION) return { kind: 'newer-version' }
  const stored = parse(read.value)
  return stored ? { kind: 'ok', account: stored } : { kind: 'unreadable' }
}

const REFRESH_LOCK_RETRY_MS = 50
const REFRESH_LOCK_WAIT_MS = 35_000
const REFRESH_LOCK_STALE_MS = 180_000

const inProcessRefreshLocks = new Map<string, Promise<void>>()

function refreshLockKey(path: string): string {
  const resolved = resolve(path)
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved
}

function isPidRunning(pid: number): boolean {
  if (!Number.isSafeInteger(pid) || pid <= 0) return false
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EPERM'
  }
}

async function isStaleRefreshLock(lockPath: string): Promise<boolean> {
  try {
    const raw = await readFile(lockPath, 'utf8')
    const parsed = JSON.parse(raw) as { pid?: unknown; createdAt?: unknown }
    // A long refresh can outlive the age heuristic. Never reclaim a live writer's lock.
    if (typeof parsed.pid === 'number') return !isPidRunning(parsed.pid)
    if (
      typeof parsed.createdAt === 'number' &&
      Date.now() - parsed.createdAt >= REFRESH_LOCK_STALE_MS
    ) {
      return true
    }
    return false
  } catch {
    const info = await stat(lockPath).catch(() => null)
    if (!info) return true
    return Date.now() - info.mtimeMs >= REFRESH_LOCK_STALE_MS
  }
}

function sleepUnref(ms: number): Promise<void> {
  return new Promise((resolveSleep) => {
    const timer = setTimeout(resolveSleep, ms)
    timer.unref?.()
  })
}

async function acquireRefreshLockFile(lockPath: string, owner: string): Promise<boolean> {
  const deadline = Date.now() + REFRESH_LOCK_WAIT_MS
  try {
    await mkdir(dirname(lockPath), { recursive: true })
  } catch {
    return false
  }
  while (Date.now() < deadline) {
    try {
      const handle = await open(lockPath, 'wx', FILE_MODE)
      try {
        await handle.writeFile(
          JSON.stringify({ pid: process.pid, owner, createdAt: Date.now() }),
          'utf8',
        )
      } finally {
        await handle.close()
      }
      return true
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code
      if (code !== 'EEXIST') return false
      if (await isStaleRefreshLock(lockPath)) {
        try {
          await rm(lockPath, { force: true })
          continue
        } catch {
          // An undeletable stale lock must also back off and observe the deadline.
        }
      }
      const remaining = deadline - Date.now()
      if (remaining > 0) await sleepUnref(Math.min(REFRESH_LOCK_RETRY_MS, remaining))
    }
  }
  return false
}

async function releaseRefreshLockFile(lockPath: string, owner: string): Promise<void> {
  try {
    const raw = await readFile(lockPath, 'utf8')
    const parsed = JSON.parse(raw) as { owner?: unknown }
    if (parsed.owner !== owner) return
  } catch {
    return
  }
  await rm(lockPath, { force: true }).catch(() => undefined)
}

/**
 * Serializes refresh-token exchanges targeting the same `account.json` both in-process and across
 * separate local processes (e.g. daemon + CLI) so two callers never spend the same refresh token.
 */
export async function withAccountRefreshLock<T>(
  path: string,
  work: () => Promise<T>,
  requireLock = false,
): Promise<T> {
  const key = refreshLockKey(path)
  const previous = inProcessRefreshLocks.get(key) ?? Promise.resolve()
  let release!: () => void
  const current = new Promise<void>((resolveLock) => {
    release = resolveLock
  })
  const queued = previous.then(() => current)
  inProcessRefreshLocks.set(key, queued)
  await previous
  const lockPath = `${path}.refresh.lock`
  const owner = randomUUID()
  let acquiredFile = false
  try {
    acquiredFile = await acquireRefreshLockFile(lockPath, owner)
    if (!acquiredFile && requireLock) throw new Error('Could not lock local account state')
    return await work()
  } finally {
    if (acquiredFile) await releaseRefreshLockFile(lockPath, owner)
    release()
    if (inProcessRefreshLocks.get(key) === queued) inProcessRefreshLocks.delete(key)
  }
}

export async function removeAccount(path: string): Promise<void> {
  await rm(path, { force: true })
}
