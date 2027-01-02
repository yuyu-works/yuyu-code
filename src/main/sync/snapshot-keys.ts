// The keys of the local snapshots, one per account and apart from the key of sync. One that the
// system's keychain no longer opens is set aside, not deleted, so sync goes on with a new one and
// older snapshots open again once the keychain is back.

import { createHash, randomBytes } from 'node:crypto'
import { readdir, rename } from 'node:fs/promises'
import { join } from 'node:path'
import { readJsonFile, UnreadFileError, writeFileAtomic } from '../json-file'
import type { IdentityCipher } from '../remote-identity'
import { SyncBackendError } from './cloud-backend'
import {
  generateMasterKey,
  isBase64MasterKey,
  parseStoredKeyFile,
  type StoredKeyFile,
} from './crypto'

const KEY_FILE_MODE = 0o600

export interface SnapshotKeys {
  /** The key for a new snapshot, made when there is none to use. */
  forWriting(accountId: string): Promise<Uint8Array>
  /**
   * The key in use, then those set aside, latest first. Changes nothing. Ends with an error when
   * the keychain is why one was left out.
   */
  forReading(accountId: string): AsyncIterable<Uint8Array>
}

/** The system's keychain is locked or missing, which says nothing about what it would open. */
function keychainUnavailable(): SyncBackendError {
  return new SyncBackendError('keyring_unavailable', 'The system keychain cannot be used now')
}

function bytesOf(base64: string): Uint8Array {
  return new Uint8Array(Buffer.from(base64, 'base64'))
}

export class SnapshotKeyFiles implements SnapshotKeys {
  /** Without a cipher the keys are kept in files only the user can read. */
  constructor(
    private readonly dir: string,
    private readonly cipher: IdentityCipher | null,
  ) {}

  async forWriting(accountId: string): Promise<Uint8Array> {
    const stem = this.stemOf(accountId)
    const path = join(this.dir, `${stem}.json`)
    const read = await readJsonFile(path)
    if (read.kind === 'failed') throw new UnreadFileError(path, read.reason)
    const file = read.kind === 'ok' ? parseStoredKeyFile(read.value) : null
    if (file) {
      const key = await this.open(file)
      if (key) return key
    }
    // Made first, so that a keychain that takes no key leaves the files as they are.
    const { key, record } = await this.make()
    if (read.kind !== 'missing') {
      const aside = `${stem}.aside-${Date.now()}-${randomBytes(4).toString('hex')}.json`
      await rename(path, join(this.dir, aside))
    }
    await writeFileAtomic(path, `${JSON.stringify(record, null, 2)}\n`, KEY_FILE_MODE)
    return key
  }

  async *forReading(accountId: string): AsyncGenerator<Uint8Array> {
    const stem = this.stemOf(accountId)
    const names = await readdir(this.dir).catch(() => [] as string[])
    const aside = names
      .filter((name) => name.startsWith(`${stem}.aside-`) && name.endsWith('.json'))
      .sort()
      .reverse()
    let unavailable: unknown
    for (const name of [`${stem}.json`, ...aside]) {
      const read = await readJsonFile(join(this.dir, name))
      const file = read.kind === 'ok' ? parseStoredKeyFile(read.value) : null
      if (!file) continue
      const key = await this.open(file).catch((error: unknown) => {
        unavailable = error
        return null
      })
      if (key) yield key
    }
    if (unavailable) throw unavailable
  }

  private stemOf(accountId: string): string {
    return `snapshot-key-${createHash('sha256').update(accountId).digest('hex').slice(0, 16)}`
  }

  /** The key in a file, or null when a keychain that works does not open this one. */
  private async open({ encrypted, masterKey }: StoredKeyFile): Promise<Uint8Array | null> {
    if (!encrypted) return bytesOf(masterKey)
    const first = await this.decrypt(masterKey)
    if (first) return first
    if (!(await this.works())) throw keychainUnavailable()
    // It may have been unlocked only just now.
    return this.decrypt(masterKey)
  }

  private async decrypt(stored: string): Promise<Uint8Array | null> {
    try {
      const { result } = await this.cipher!.decrypt(Buffer.from(stored, 'base64'))
      return isBase64MasterKey(result) ? bytesOf(result) : null
    } catch {
      return null
    }
  }

  /** Whether the keychain gives back what it is given now. */
  private async works(): Promise<boolean> {
    try {
      if (!this.cipher || !(await this.cipher.available())) return false
      const probe = randomBytes(16).toString('base64')
      const { result } = await this.cipher.decrypt(await this.cipher.encrypt(probe))
      return result === probe
    } catch {
      return false
    }
  }

  private async make(): Promise<{ key: Uint8Array; record: StoredKeyFile }> {
    const key = generateMasterKey()
    const plain = Buffer.from(key).toString('base64')
    try {
      if (!this.cipher || !(await this.cipher.available())) {
        return { key, record: { version: 1, masterKey: plain, encrypted: false, plainText: true } }
      }
      const sealed = await this.cipher.encrypt(plain)
      // A key that does not come back would lose every snapshot written with it.
      if ((await this.cipher.decrypt(sealed)).result !== plain) throw keychainUnavailable()
      const plainText = this.cipher.plainText()
      const masterKey = sealed.toString('base64')
      return { key, record: { version: 1, masterKey, encrypted: true, plainText } }
    } catch {
      throw keychainUnavailable()
    }
  }
}

export class InMemorySnapshotKeys implements SnapshotKeys {
  private readonly keys = new Map<string, Uint8Array>()

  async forWriting(accountId: string): Promise<Uint8Array> {
    const key = this.keys.get(accountId) ?? generateMasterKey()
    this.keys.set(accountId, key)
    return key
  }

  async *forReading(accountId: string): AsyncGenerator<Uint8Array> {
    const key = this.keys.get(accountId)
    if (key) yield key
  }
}
