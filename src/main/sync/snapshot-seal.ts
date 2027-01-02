// Snapshots are kept encrypted on this computer. Their key is one of its own: it is never synced,
// and a new recovery code or a cloud reset leaves it alone, so older snapshots still open. One set
// aside is tried too, see `snapshot-keys.ts`.

import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto'
import { syncErrorText, type SyncBackupSnapshot } from '@shared/config-sync'
import { SyncBackendError, syncErrorKind } from './cloud-backend'
import { SYNC_AUTH_TAG_BYTES, SYNC_IV_BYTES } from './crypto'
import type { SnapshotKeys } from './snapshot-keys'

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
    const isLocked = cause instanceof SyncBackendError && cause.code === 'keyring_unavailable'
    super(syncErrorText(isLocked ? cause.code : 'sync_snapshot_unreadable', message), { cause })
    this.name = 'SnapshotUnreadableError'
  }
}

interface SealedParts {
  iv: Buffer
  tag: Buffer
  data: Buffer
}

function parseSealed(value: unknown): SealedParts | null {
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

/** What was sealed, or null when this is another key or anything was changed since. */
function openWith(key: Uint8Array, { iv, tag, data }: SealedParts, bound: Buffer): string | null {
  const decipher = createDecipheriv(CIPHER, key, iv, { authTagLength: SYNC_AUTH_TAG_BYTES })
  decipher.setAAD(bound)
  decipher.setAuthTag(tag)
  try {
    return Buffer.concat([decipher.update(data), decipher.final()]).toString('utf8')
  } catch {
    return null
  }
}

export class SnapshotSeal {
  constructor(
    private readonly keys: SnapshotKeys,
    private readonly accountId: string,
  ) {}

  async keyForWriting(): Promise<Uint8Array> {
    try {
      return await this.keys.forWriting(this.accountId)
    } catch (error) {
      if (error instanceof SyncBackendError) throw error
      const message = `The key of the snapshots could not be used: ${syncErrorKind(error)}`
      throw new SyncBackendError('write_failed', message)
    }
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
      for await (const key of this.keys.forReading(this.accountId)) {
        const state = openWith(key, parts, boundTo(snapshot))
        if (state !== null) return state
      }
    } catch (error) {
      throw new SnapshotUnreadableError(error)
    }
    throw new SnapshotUnreadableError()
  }
}
