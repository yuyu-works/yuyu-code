// The sign-in a company server renews, kept so that it survives a restart: the refresh token, the
// key that proves its requests, and whose and which server's it is. One record per server,
// encrypted by the system's keychain and replaced as a whole.

import { readdir, rm } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import type { SavedInstanceRecord } from '@shared/instances'
import { TEMPORARY_NAME } from '../atomic-write'
import { readJsonFile, writeFileAtomic } from '../json-file'
import { describeError, type Logger } from '../log'
import type { IdentityCipher } from '../remote-identity'
import { canProtectSecrets, openSecretJson } from '../secret-storage'
import { SEED_BYTES } from './session-proof'
import { ensureInstanceDataDir, instanceSessionFilePath } from './storage'

const VERSION = 1
const FILE_MODE = 0o600
const MAX_SEALED_CHARS = 16 * 1024
/** Windows refuses to delete a file while a scanner holds it. */
const REMOVE_TRIES = 5

export interface StoredSession {
  accountId: string
  /** The private key's 32-byte seed. */
  seed: Uint8Array
  refreshToken: string
  /** Unix ms when the server stops renewing and asks for the browser again. */
  endsAt: number
}

type InstanceRef = Pick<SavedInstanceRecord, 'id' | 'origin' | 'storageKey'>

function parseRecord(value: unknown, instance: InstanceRef): StoredSession | 'other' | null {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return null
  const raw = value as Record<string, unknown>
  if (typeof raw.instanceId !== 'string' || typeof raw.origin !== 'string') return null
  if (raw.instanceId !== instance.id || raw.origin !== instance.origin) return 'other'
  if (typeof raw.seed !== 'string') return null
  const seed = Buffer.from(raw.seed, 'base64')
  if (seed.length !== SEED_BYTES) return null
  if (typeof raw.accountId !== 'string' || !raw.accountId) return null
  if (typeof raw.refreshToken !== 'string' || !raw.refreshToken) return null
  if (typeof raw.endsAt !== 'number' || !Number.isFinite(raw.endsAt)) return null
  return {
    accountId: raw.accountId,
    seed,
    refreshToken: raw.refreshToken,
    endsAt: raw.endsAt,
  }
}

export class SessionStore {
  /** The last file change of each server, which the next one waits for. */
  private readonly queues = new Map<string, Promise<unknown>>()

  constructor(
    private readonly options: {
      userDataPath: string
      /** Null where nothing can encrypt, and then no sign-in is kept. */
      cipher: IdentityCipher | null
      log: Logger
    },
  ) {}

  /** Whether a sign-in could be kept here. If not, the server must not be asked for one to keep. */
  async canSave(): Promise<boolean> {
    return this.options.cipher !== null && (await canProtectSecrets(this.options.cipher))
  }

  /**
   * Runs the changes of a server's files one at a time, in the order they were asked for. A save
   * under way when the user signs out is therefore deleted, and never the last word.
   */
  exclusive<T>(storageKey: string, change: () => Promise<T>): Promise<T> {
    const run = (this.queues.get(storageKey) ?? Promise.resolve()).then(change, change)
    const settled = run.catch(() => undefined)
    this.queues.set(storageKey, settled)
    void settled.then(() => {
      if (this.queues.get(storageKey) === settled) this.queues.delete(storageKey)
    })
    return run
  }

  /** The kept sign-in, or null. A record that cannot be opened for now stays for the next start. */
  async read(instance: InstanceRef): Promise<StoredSession | null> {
    const path = this.path(instance.storageKey)
    const file = await readJsonFile(path)
    if (file.kind === 'missing') return null
    const envelope =
      file.kind === 'ok' ? (file.value as { version?: unknown; sealed?: unknown }) : null
    if (envelope?.version !== VERSION) {
      this.options.log.warn('Could not read the saved company sign-in')
      return null
    }
    const opened = await openSecretJson(this.options.cipher, envelope.sealed, MAX_SEALED_CHARS)
    if (opened.kind !== 'ok') {
      this.options.log.warn(`Could not open the saved company sign-in: ${opened.kind}`)
      return null
    }
    const session = parseRecord(opened.value, instance)
    if (session === 'other') {
      this.options.log.warn('Removed a saved company sign-in that belongs to another server')
      await this.remove(instance.storageKey)
      return null
    }
    return session
  }

  /**
   * Replaces the record. When that fails the old one goes too: the server has already taken its
   * token, and would treat it as stolen if the next start sent it again.
   */
  save(instance: InstanceRef, session: StoredSession): Promise<boolean> {
    const record = JSON.stringify({
      instanceId: instance.id,
      origin: instance.origin,
      accountId: session.accountId,
      seed: Buffer.from(session.seed).toString('base64'),
      refreshToken: session.refreshToken,
      endsAt: session.endsAt,
    })
    return this.exclusive(instance.storageKey, async () => {
      try {
        const cipher = this.options.cipher
        if (!cipher || !(await canProtectSecrets(cipher))) throw new Error('Keychain unavailable')
        const sealed = await cipher.encrypt(record)
        await ensureInstanceDataDir(this.options.userDataPath, instance.storageKey)
        await writeFileAtomic(
          this.path(instance.storageKey),
          `${JSON.stringify({ version: VERSION, sealed: sealed.toString('base64') })}\n`,
          FILE_MODE,
        )
        return true
      } catch (error) {
        this.options.log.warn(`Could not save the company sign-in: ${describeError(error)}`)
        await this.removeFiles(instance.storageKey)
        return false
      }
    })
  }

  /** Deletes the record, after any save still under way. */
  remove(storageKey: string): Promise<void> {
    return this.exclusive(storageKey, () => this.removeFiles(storageKey))
  }

  /** Resolves once every change asked for so far has reached the disk or failed. */
  async settled(): Promise<void> {
    await Promise.all(this.queues.values())
  }

  private path(storageKey: string): string {
    return instanceSessionFilePath(this.options.userDataPath, storageKey)
  }

  private async removeFiles(storageKey: string): Promise<void> {
    const path = this.path(storageKey)
    // A write cut short leaves its temporary file, which holds the same secrets.
    for (const file of [path, `${path}.tmp`, ...(await this.cutShort(path))]) {
      for (let attempt = 1; ; attempt++) {
        try {
          await rm(file, { force: true })
          break
        } catch (error) {
          if (attempt >= REMOVE_TRIES) {
            this.options.log.warn(`Could not delete the company sign-in: ${describeError(error)}`)
            break
          }
          await new Promise((resolve) => setTimeout(resolve, 20 * attempt))
        }
      }
    }
  }

  /** The temporary files of writes that never finished; earlier versions named them `<file>.tmp`. */
  private async cutShort(path: string): Promise<string[]> {
    const [folder, file] = [dirname(path), basename(path)]
    try {
      return (await readdir(folder))
        .filter((name) => name !== file && name.replace(TEMPORARY_NAME, '') === file)
        .map((name) => join(folder, name))
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
        this.options.log.warn(`Could not look for old company sign-ins: ${describeError(error)}`)
      }
      return []
    }
  }
}
