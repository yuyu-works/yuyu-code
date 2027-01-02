// Snapshots are kept encrypted on this computer. Their key is one of its own: it is never synced,
// and a new recovery code or a cloud reset leaves it alone, so older snapshots still open.

import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto'
import { syncErrorText, type SyncBackupSnapshot } from '@shared/config-sync'
import { SyncBackendError, syncErrorKind } from './cloud-backend'
import {
  generateMasterKey,
  SYNC_AUTH_TAG_BYTES,
  SYNC_IV_BYTES,
  type AccountKeyStore,
} from './crypto'

const SEAL_VERSION = 1
const CIPHER = 'aes-256-gcm'

/** The encrypted part of a snapshot's file, each field in base64. */
export interface SealedState {
  version: typeof SEAL_VERSION
  iv: string
  tag: string
  data: string
}

/** A snapshot that is there and cannot be opened. Nothing may be restored from it. */
export class SnapshotUnreadableError extends Error {
  constructor(cause?: unknown) {
    const message = 'This snapshot cannot be read, and nothing was changed'
    super(syncErrorText('sync_snapshot_unreadable', message), { cause })
    this.name = 'SnapshotUnreadableError'
  }
}

function parseSealed(value: unknown): { iv: Buffer; tag: Buffer; data: Buffer } | null {
  const { version, iv, tag, data } = (value ?? {}) as Partial<Record<keyof SealedState, unknown>>
  if (version !== SEAL_VERSION) return null
  if (typeof iv !== 'string' || typeof tag !== 'string' || typeof data !== 'string') return null
  const bytes = {
    iv: Buffer.from(iv, 'base64'),
    tag: Buffer.from(tag, 'base64'),
    data: Buffer.from(data, 'base64'),
  }
  // Node.js would take a shorter tag too, which is easier to forge.
  const isWhole = bytes.iv.length === SYNC_IV_BYTES && bytes.tag.length === SYNC_AUTH_TAG_BYTES
  return isWhole ? bytes : null
}

/** Binds the ID, and what else the file says in the open, such as the domains a restore covers. */
function boundTo(snapshot: SyncBackupSnapshot): Buffer {
  return Buffer.from(JSON.stringify(['yuyu-sync-snapshot', SEAL_VERSION, snapshot]), 'utf8')
}

export class SnapshotSeal {
  constructor(
    private readonly keys: AccountKeyStore,
    private readonly accountId: string,
  ) {}

  /** The key for a new snapshot, made when there is none. One that cannot be read stays as it is. */
  async keyForWriting(): Promise<Uint8Array> {
    try {
      const known = await this.keys.loadKey(this.accountId)
      if (known) return known.masterKey
      await this.keys.saveKey(this.accountId, generateMasterKey())
      // Read back, since a snapshot sealed with a key that was not kept would be lost.
      const saved = await this.keys.loadKey(this.accountId)
      if (saved) return saved.masterKey
    } catch (error) {
      throw new SyncBackendError(
        'write_failed',
        `The key of the snapshots could not be used: ${syncErrorKind(error)}`,
      )
    }
    throw new SyncBackendError('write_failed', 'The key of the snapshots was not kept')
  }

  seal(key: Uint8Array, snapshot: SyncBackupSnapshot, state: string): SealedState {
    const iv = randomBytes(SYNC_IV_BYTES)
    const cipher = createCipheriv(CIPHER, key, iv, { authTagLength: SYNC_AUTH_TAG_BYTES })
    cipher.setAAD(boundTo(snapshot))
    const data = Buffer.concat([cipher.update(state, 'utf8'), cipher.final()])
    return {
      version: SEAL_VERSION,
      iv: iv.toString('base64'),
      tag: cipher.getAuthTag().toString('base64'),
      data: data.toString('base64'),
    }
  }

  async open(snapshot: SyncBackupSnapshot, sealed: unknown): Promise<string> {
    const parts = parseSealed(sealed)
    if (!parts) throw new SnapshotUnreadableError()
    try {
      const key = await this.keys.loadKey(this.accountId)
      if (!key) throw new Error('The key of the snapshots is missing')
      const decipher = createDecipheriv(CIPHER, key.masterKey, parts.iv, {
        authTagLength: SYNC_AUTH_TAG_BYTES,
      })
      decipher.setAAD(boundTo(snapshot))
      decipher.setAuthTag(parts.tag)
      return Buffer.concat([decipher.update(parts.data), decipher.final()]).toString('utf8')
    } catch (error) {
      throw new SnapshotUnreadableError(error)
    }
  }
}
