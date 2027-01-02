// Data Lane `core:file-transfer` bidirectional streaming service:
// - `pull-file`: stream any host file (project-relative or absolute) with optional offset/length
//   and trailing SHA-256 verification frame; no extension whitelist or size limit.
// - `pull-archive`: stream one or more files/directories as a standard ZIP archive with zero
//   temporary disk copies and immediate cancellation on StreamCancel.
// - `push-file`: stream any file from a paired device directly into either the host's inbox or an
//   explicit target directory on the host using `.part` atomic writes. With `resume`, the part of an
//   upload whose connection was lost is kept a while, and the same upload goes on from it.
// - `hash-file`: the SHA-256 of a host file, to check a download that came in several pieces.
// `FileDownload` and `FileUpload` go on over a new connection from where the last one stopped. A host
// up to 0.2.0 answers downloads from an offset, but knows neither `resume` nor `hash-file`.

import { matchesVersion, type FileVersion } from '@shared/remote-desktop-files'
import {
  resolveFiles,
  receipt,
  type UploadReceipt,
  FILE_CHANGED,
  isClipboardRequest,
  fileStillSelected,
  clipboardPath,
} from './clipboard-files'
import { createHash, randomBytes, randomUUID, type Hash } from 'node:crypto'
import { constants as fsConstants } from 'node:fs'
import {
  link,
  lstat,
  mkdir,
  open,
  realpath,
  rename,
  rm,
  stat,
  type FileHandle,
} from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { isDirectoryReadError } from '@shared/files'
import { PortRequestError, portErrorCode, type PortError } from '@shared/port-rpc'
import { STREAM_READ_BYTES } from '@shared/remote/channel'
import type { LaneTarget } from '@shared/remote/data-lane'
import {
  formatCollisionFilename,
  INBOX_SEND_TIMEOUT_MS,
  sanitizeInboxFilename,
} from '@shared/remote/inbox'
import type { MuxStream } from '@shared/remote/stream-mux'
import { DEFAULT_INBOX_DIR_NAME, type RemoteInboxSettings } from '@shared/settings'
import { wholeJson } from '@shared/whole-text'
import type { LogFn } from '../agent-host/storage'
import type { DataLaneRouter, IncomingLaneRequest, OpenDataStreamOptions } from './data-lane'
import { askToReceive, type RequestInboxConfirmation } from './inbox'
import {
  runTransfer,
  transferFailureOf,
  TransferFailure,
  type TransferAttempt,
  type TransferRunOptions,
} from './transfer-run'
import {
  ZipArchiveError,
  buildZipInputTargets,
  collectZipEntries,
  isZipLimitError,
  isZipPermissionError,
  streamZipEntries,
  type ArchiveTargetSource,
  type ResolvedZipEntry,
} from './zip-stream'

const CHUNK_BYTES = STREAM_READ_BYTES
const MAX_CONTROL_FRAME_BYTES = 16 * 1024
const MAX_ARCHIVE_PATHS = 200
const MAX_COLLISION_ATTEMPTS = 10_000
/** How long the host keeps what it has of an upload whose connection was lost. */
const HELD_UPLOAD_MS = 10 * 60_000
const MAX_HELD_UPLOADS = 64
/** How often a transfer starts over, as for a file that changed, before it gives up. */
const MAX_STARTS_OVER = 3
/** An archive is made as it is sent and cannot go on midway, so only a young one changes routes. */
const ARCHIVE_MOVABLE_BYTES = 8 * 1024 * 1024
/** How long a transfer's speed is measured before its window is judged again. */
const WINDOW_LOOK_MS = 250
/** What a transfer may have on its way is at most this long a stretch of it. */
const WINDOW_MS = 500
/** The end the host takes for the user's, after which it keeps nothing. */
const CANCELLED: PortError = { code: 'unavailable', message: 'Cancelled by user' }
const O_NOFOLLOW = fsConstants.O_NOFOLLOW ?? 0
const UPLOAD_FILE_MODE = 0o600
const UPLOAD_RM_RETRY_OPTIONS = { force: true, maxRetries: 3, retryDelay: 50 } as const
const HARDLINK_UNSUPPORTED_CODES = new Set(['ENOTSUP', 'EOPNOTSUPP', 'ENOSYS', 'EXDEV'])
const HARDLINK_FALLBACK_CODES = new Set([
  ...HARDLINK_UNSUPPORTED_CODES,
  'EPERM',
  'EACCES',
  'EINVAL',
  'EMLINK',
])
const textEncoder = new TextEncoder()
const textDecoder = new TextDecoder()

export type FileTransferOpenStreamFn = (
  hostId: string,
  target: LaneTarget,
  meta?: Record<string, unknown>,
  options?: OpenDataStreamOptions,
) => Promise<MuxStream>

export type FileTransferMeta =
  | {
      op: 'pull-file'
      path: string
      projectPath?: string
      offset?: number
      length?: number
    }
  | {
      op: 'pull-archive'
      format?: 'zip'
      paths: string[]
      projectPath?: string
      archiveName?: string
    }
  | {
      op: 'push-file'
      transferId?: string
      filename: string
      sizeBytes: number
      sha256?: string
      targetDir?: string
      projectPath?: string
      overwrite?: 'rename' | 'replace'
      /** The sender can go on with this `transferId` after its connection is lost. */
      resume?: true
    }
  | { op: 'hash-file'; path: string; projectPath?: string }

export interface PullFileAck {
  ok: true
  filename: string
  sizeBytes: number
  offset: number
  length: number
  mtimeMs: number
}

export interface PullArchiveAck {
  ok: true
  archiveName: string
  entryCount: number
}

export interface PushFileAck {
  ok: true
  resumeOffset: number
  /** The host keeps what it has when the connection is lost. */
  resumable?: true
}

export interface HashFileResult {
  ok: true
  sha256: string
  sizeBytes: number
  mtimeMs: number
}

export interface PushFileDone {
  done: true
  savedPath: string
  savedName: string
  bytesWritten: number
  sha256: string
}

export interface TransferErrorFrame {
  ok?: false
  done?: false
  error: string
  message?: string
}

export interface TransferWriteHandle {
  write(
    buffer: Uint8Array,
    offset?: number,
    length?: number,
    position?: number | null,
  ): Promise<{ bytesWritten: number }>
  sync(): Promise<void>
  stat(): Promise<{ size: number }>
  close(): Promise<void>
}

const RENAME_FS = { lstat, open, rename, rm }
const DEFAULT_UPLOAD_FINALIZE_FS = { ...RENAME_FS, link }
export type UploadFinalizeFs = typeof DEFAULT_UPLOAD_FINALIZE_FS

export interface HostFileTransferServiceOptions {
  getInboxConfig: () => RemoteInboxSettings
  defaultInboxDir?: () => string
  /**
   * Asks the user about an upload into the inbox while `requireConfirm` is on; without it such an
   * upload is declined.
   */
  requestConfirmation?: RequestInboxConfirmation
  /** How long the user has to answer; no answer in time declines the upload. */
  confirmTimeoutMs?: number
  log?: LogFn
  /** Wraps the temporary `.part` FileHandle opened for incoming uploads, for tests. */
  wrapPartHandle?: (handle: FileHandle, partPath: string) => TransferWriteHandle
  /** Overrides filesystem operations used when finalizing uploaded files, for tests. */
  finalizeFs?: Partial<UploadFinalizeFs>
}

/** What the host has of an upload whose connection was lost. */
interface HeldUpload {
  partPath: string
  targetRoot: string
  sizeBytes: number
  sha256: string
  bytesWritten: number
  hasher: Hash
  /** The name under which the user agreed to it, so that going on with it asks nothing again. */
  agreedName: string | null
  timer: ReturnType<typeof setTimeout>
}

/** An upload that was saved, for a sender that lost its connection before it heard so. */
interface SavedUpload {
  targetRoot: string
  done: PushFileDone
  timer: ReturnType<typeof setTimeout>
}

const defaultInboxDir = (): string => path.join(os.homedir(), 'Downloads', DEFAULT_INBOX_DIR_NAME)

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v)
}

/** Whether two existing folders are one, also through links, mounts and other spellings. */
async function isSameFolder(a: string, b: string): Promise<boolean> {
  try {
    if ((await realpath(a)) === (await realpath(b))) return true
    const [first, second] = await Promise.all([
      stat(a, { bigint: true }),
      stat(b, { bigint: true }),
    ])
    return first.ino !== 0n && first.ino === second.ino && first.dev === second.dev
  } catch {
    return false
  }
}

function encodeNdjson(frame: unknown): Uint8Array<ArrayBuffer> {
  return textEncoder.encode(`${wholeJson(JSON.stringify(frame))}\n`)
}

function expandAbsoluteOrHomeHostPath(targetPath: string): string | null {
  if (!targetPath || targetPath.includes('\0')) return null
  const expanded =
    targetPath === '~'
      ? os.homedir()
      : targetPath.startsWith('~/') || targetPath.startsWith('~\\')
        ? path.join(os.homedir(), targetPath.slice(2))
        : targetPath
  return path.isAbsolute(expanded) ? path.normalize(expanded) : null
}

function hasUsableProjectPath(projectPath?: string): projectPath is string {
  return (
    typeof projectPath === 'string' &&
    projectPath.length > 0 &&
    !projectPath.includes('\0') &&
    projectPath.trim() !== ''
  )
}

export function resolveHostPath(targetPath: string, projectPath?: string): string | null {
  if (!targetPath || targetPath.includes('\0')) return null
  const absolute = expandAbsoluteOrHomeHostPath(targetPath)
  if (absolute !== null) return absolute
  if (hasUsableProjectPath(projectPath)) {
    const root = path.resolve(projectPath)
    const resolved = path.resolve(root, targetPath)
    const rel = path.relative(root, resolved)
    if (rel === '..' || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel)) {
      return null
    }
    return resolved
  }
  return null
}

/**
 * When `rawPath` is relative to `projectPath`, verifies that its canonical realpath remains inside
 * `realpath(projectPath)` so symlinks cannot escape project or Bot-granted roots during downloads.
 */
export async function verifyProjectScopedRealPath(
  resolved: string,
  rawPath: string,
  projectPath?: string,
): Promise<{ ok: true; fsPath: string } | { ok: false; reason: 'not_found' | 'outside' }> {
  if (!hasUsableProjectPath(projectPath)) return { ok: true, fsPath: resolved }
  if (expandAbsoluteOrHomeHostPath(rawPath) !== null) {
    return { ok: true, fsPath: resolved }
  }
  let canonicalRoot: string
  let canonicalTarget: string
  try {
    canonicalRoot = await realpath(path.resolve(projectPath))
    canonicalTarget = await realpath(resolved)
  } catch (error) {
    const code = (error as NodeJS.ErrnoException | undefined)?.code
    if (code === 'ENOENT' || code === 'ENOTDIR') return { ok: false, reason: 'not_found' }
    return { ok: false, reason: 'outside' }
  }
  const win = process.platform === 'win32'
  const rootKey = win ? canonicalRoot.toLowerCase() : canonicalRoot
  const targetKey = win ? canonicalTarget.toLowerCase() : canonicalTarget
  const prefix = rootKey.endsWith(path.sep) ? rootKey : `${rootKey}${path.sep}`
  if (targetKey !== rootKey && !targetKey.startsWith(prefix)) {
    return { ok: false, reason: 'outside' }
  }
  return { ok: true, fsPath: canonicalTarget }
}

/**
 * Builds a short, fixed-length temporary `.part` path in the same directory as `destPath` so long
 * target filenames (e.g. 205–255 chars) never exceed filesystem path component limits.
 */
export function downloadPartPathFor(destPath: string): string {
  return path.join(path.dirname(destPath), `.kettu-dl-${randomBytes(8).toString('hex')}.part`)
}

export function defaultArchiveFilename(paths: readonly string[]): string {
  if (paths.length === 1) {
    const base = path.basename(paths[0]!.replace(/[\\/]+$/, ''))
    const safe = sanitizeInboxFilename(base || 'archive')
    if (safe) return `${safe}.zip`
  }
  return 'yuyu-archive.zip'
}

export class HostFileTransferService {
  private readonly getDefaultInboxDir: () => string
  // By device and transfer, so no other device goes on with an upload.
  private readonly receiving = new Map<string, { stop(): void; settled: Promise<void> }>()
  private readonly held = new Map<string, HeldUpload>()
  private readonly saved = new Map<string, SavedUpload>()
  private closed = false
  private readonly finalizeFs: UploadFinalizeFs
  private readonly finalizeLocks = new Map<string, Promise<void>>()

  constructor(private readonly options: HostFileTransferServiceOptions) {
    this.getDefaultInboxDir = options.defaultInboxDir ?? defaultInboxDir
    this.finalizeFs = { ...DEFAULT_UPLOAD_FINALIZE_FS, ...options.finalizeFs }
  }

  register(router: DataLaneRouter): () => void {
    return router.registerCore('file-transfer', (req) => this.handleIncoming(req))
  }

  /** Ends the uploads that can go on later, and drops what it keeps of them. */
  async close(): Promise<void> {
    this.closed = true
    const receiving = [...this.receiving.values()]
    for (const { stop } of receiving) stop()
    await Promise.all(receiving.map(({ settled }) => settled))
    for (const { timer } of this.saved.values()) clearTimeout(timer)
    this.saved.clear()
    await Promise.all([...this.held.keys()].map((key) => this.dropHeld(key)))
  }

  private async handleIncoming(request: IncomingLaneRequest): Promise<void> {
    const meta = isPlainObject(request.meta) ? resolveFiles(request.device.id, request.meta) : null
    if (!isPlainObject(meta) || typeof meta.op !== 'string') {
      request.reject({ code: 'invalid_params', message: 'file-transfer meta.op is required' })
      return
    }
    if (meta !== request.meta && !(await fileStillSelected(meta))) {
      request.reject(FILE_CHANGED)
      return
    }
    switch (meta.op) {
      case 'pull-file':
        await this.handlePullFile(request, meta)
        return
      case 'pull-archive':
        await this.handlePullArchive(request, meta)
        return
      case 'push-file':
        await this.handlePushFile(request, meta)
        return
      case 'hash-file':
        await this.handleHashFile(request, meta)
        return
      default:
        request.reject({
          code: 'invalid_params',
          message: `Unsupported file-transfer op: ${meta.op}`,
        })
    }
  }

  private async handlePullFile(
    request: IncomingLaneRequest,
    meta: Record<string, unknown>,
  ): Promise<void> {
    const rawPath = typeof meta.path === 'string' ? meta.path : ''
    const projectPath = typeof meta.projectPath === 'string' ? meta.projectPath : undefined
    const resolved = resolveHostPath(rawPath, projectPath)
    if (!resolved) {
      request.reject({ code: 'invalid_params', message: 'Invalid file path' })
      return
    }
    const scoped = await verifyProjectScopedRealPath(resolved, rawPath, projectPath)
    if (!scoped.ok) {
      request.reject(
        scoped.reason === 'not_found'
          ? { code: 'not_found', message: 'File not found' }
          : { code: 'invalid_params', message: 'File path escapes project root' },
      )
      return
    }
    const targetPath = scoped.fsPath
    const offset =
      typeof meta.offset === 'number' && Number.isSafeInteger(meta.offset) && meta.offset >= 0
        ? meta.offset
        : 0
    const requestedLen =
      typeof meta.length === 'number' && Number.isSafeInteger(meta.length) && meta.length >= 0
        ? meta.length
        : undefined

    let info
    try {
      info = await stat(targetPath)
    } catch {
      request.reject({ code: 'not_found', message: 'File not found' })
      return
    }
    if (info.isDirectory()) {
      request.reject({
        code: 'invalid_params',
        message: 'Target path is a directory',
        data: { reason: 'is_directory' },
      })
      return
    }
    if (!info.isFile()) {
      request.reject({ code: 'invalid_params', message: 'Target path is not a regular file' })
      return
    }
    if (offset > info.size) {
      request.reject({ code: 'invalid_params', message: 'offset exceeds file size' })
      return
    }
    const length = Math.min(requestedLen ?? info.size - offset, info.size - offset)

    let handle: FileHandle
    try {
      handle = await open(targetPath, 'r')
    } catch {
      request.reject({ code: 'forbidden', message: 'Unable to open file for reading' })
      return
    }

    if (meta !== request.meta && meta.expected) {
      const opened = await handle.stat().catch(() => null)
      if (!opened || !opened.isFile() || !matchesVersion(opened, meta.expected as FileVersion)) {
        await handle.close().catch(() => {})
        request.reject(FILE_CHANGED)
        return
      }
    }
    const stream = request.accept()
    let cancelled = false
    stream.onClose(() => {
      cancelled = true
    })

    try {
      const ack: PullFileAck = {
        ok: true,
        filename: path.basename(resolved),
        sizeBytes: info.size,
        offset,
        length,
        mtimeMs: info.mtimeMs,
      }
      await stream.write(encodeNdjson(ack))

      const buf = Buffer.allocUnsafe(CHUNK_BYTES)
      let remaining = length
      let pos = offset
      while (remaining > 0 && !cancelled && !stream.closed) {
        const toRead = Math.min(CHUNK_BYTES, remaining)
        const { bytesRead } = await handle.read(buf, 0, toRead, pos)
        if (cancelled || stream.closed) break
        if (bytesRead === 0) {
          throw new Error(
            `File ended early while reading (sent ${length - remaining} of ${length} bytes)`,
          )
        }
        const chunk = new Uint8Array(bytesRead)
        chunk.set(buf.subarray(0, bytesRead))
        await stream.write(chunk)
        pos += bytesRead
        remaining -= bytesRead
      }
      if (!cancelled && !stream.closed) {
        if (remaining !== 0) {
          throw new Error(
            `File ended early while reading (sent ${length - remaining} of ${length} bytes)`,
          )
        }
        await stream.end()
      }
    } catch (error) {
      if (!stream.closed) {
        void stream.cancel({
          code: 'internal',
          message:
            !isClipboardRequest(request.meta) && error instanceof Error
              ? error.message
              : 'File read failed',
        })
      }
    } finally {
      await handle.close().catch(() => {})
    }
  }

  private async handleHashFile(
    request: IncomingLaneRequest,
    meta: Record<string, unknown>,
  ): Promise<void> {
    const resolved = resolveHostPath(
      typeof meta.path === 'string' ? meta.path : '',
      typeof meta.projectPath === 'string' ? meta.projectPath : undefined,
    )
    if (!resolved) {
      request.reject({ code: 'invalid_params', message: 'Invalid file path' })
      return
    }
    const info = await stat(resolved).catch(() => null)
    if (!info?.isFile()) {
      request.reject({ code: 'not_found', message: 'File not found' })
      return
    }
    const stream = request.accept()
    try {
      const sha256 = await hashFile(resolved, () => {
        if (stream.closed) throw new Error('Nobody waits for the checksum')
      })
      await stream.write(
        encodeNdjson({
          ok: true,
          sha256,
          sizeBytes: info.size,
          mtimeMs: info.mtimeMs,
        } satisfies HashFileResult),
      )
      await stream.end()
    } catch (error) {
      if (!stream.closed) {
        void stream.cancel({
          code: 'internal',
          message:
            !isClipboardRequest(request.meta) && error instanceof Error
              ? error.message
              : 'File read failed',
        })
      }
    }
  }

  private async handlePullArchive(
    request: IncomingLaneRequest,
    meta: Record<string, unknown>,
  ): Promise<void> {
    if (
      !Array.isArray(meta.paths) ||
      meta.paths.length === 0 ||
      meta.paths.length > MAX_ARCHIVE_PATHS
    ) {
      request.reject({ code: 'invalid_params', message: 'paths must be a non-empty array' })
      return
    }
    const projectPath = typeof meta.projectPath === 'string' ? meta.projectPath : undefined
    const targetSources: ArchiveTargetSource[] = []
    for (const raw of meta.paths) {
      if (typeof raw !== 'string') {
        request.reject({ code: 'invalid_params', message: 'Every path must be a string' })
        return
      }
      const resolved = resolveHostPath(raw, projectPath)
      if (!resolved) {
        request.reject({ code: 'invalid_params', message: `Invalid path: ${raw}` })
        return
      }
      const scoped = await verifyProjectScopedRealPath(resolved, raw, projectPath)
      if (!scoped.ok) {
        if (scoped.reason === 'outside') {
          request.reject({ code: 'invalid_params', message: `Path escapes project root: ${raw}` })
          return
        }
        continue
      }
      targetSources.push({ fsPath: scoped.fsPath, resolvedPath: resolved })
    }
    const targets = buildZipInputTargets(targetSources)

    const abort = new AbortController()
    let entries: ResolvedZipEntry[]
    try {
      entries = await collectZipEntries(targets, abort.signal)
    } catch (error) {
      if (error instanceof ZipArchiveError) {
        request.reject({
          code: isZipPermissionError(error)
            ? 'forbidden'
            : isZipLimitError(error)
              ? 'invalid_params'
              : 'internal',
          message: error.message,
          data: { archivePath: error.archivePath, errno: error.code },
        })
      } else {
        request.reject({
          code: isZipPermissionError(error) ? 'forbidden' : 'internal',
          message:
            error instanceof Error && error.message
              ? error.message
              : 'Unable to read files for archive',
        })
      }
      return
    }
    if (entries.length === 0) {
      request.reject({ code: 'not_found', message: 'No readable files found for archive' })
      return
    }

    const rawName =
      typeof meta.archiveName === 'string' ? sanitizeInboxFilename(meta.archiveName) : null
    const archiveName = rawName
      ? rawName.toLowerCase().endsWith('.zip')
        ? rawName
        : `${rawName}.zip`
      : defaultArchiveFilename(targets.map((t) => t.fsPath))

    const stream = request.accept()
    stream.onClose(() => abort.abort())

    try {
      const ack: PullArchiveAck = {
        ok: true,
        archiveName,
        entryCount: entries.length,
      }
      await stream.write(encodeNdjson(ack))
      for await (const chunk of streamZipEntries(entries, abort.signal)) {
        if (abort.signal.aborted || stream.closed) break
        await stream.write(chunk)
      }
      if (!abort.signal.aborted && !stream.closed) {
        await stream.end()
      }
    } catch (error) {
      if (!stream.closed) {
        const portError: PortError =
          error instanceof ZipArchiveError
            ? {
                code: isZipPermissionError(error)
                  ? 'forbidden'
                  : isZipLimitError(error)
                    ? 'invalid_params'
                    : 'internal',
                message: error.message,
                data: { archivePath: error.archivePath, errno: error.code },
              }
            : {
                code: isZipPermissionError(error) ? 'forbidden' : 'internal',
                message: error instanceof Error ? error.message : 'Archive stream failed',
              }
        void stream.cancel(portError)
      }
    }
  }

  private async handlePushFile(
    request: IncomingLaneRequest,
    meta: Record<string, unknown>,
  ): Promise<void> {
    const rawName = typeof meta.filename === 'string' ? sanitizeInboxFilename(meta.filename) : null
    if (!rawName) {
      request.reject({ code: 'invalid_params', message: 'Invalid filename' })
      return
    }
    const sizeBytes =
      typeof meta.sizeBytes === 'number' &&
      Number.isSafeInteger(meta.sizeBytes) &&
      meta.sizeBytes >= 0
        ? meta.sizeBytes
        : -1
    if (sizeBytes < 0) {
      request.reject({ code: 'invalid_params', message: 'Invalid sizeBytes' })
      return
    }
    const expectedSha256 =
      typeof meta.sha256 === 'string' && /^[a-f0-9]{64}$/i.test(meta.sha256)
        ? meta.sha256.toLowerCase()
        : null
    const overwrite: 'rename' | 'replace' = meta.overwrite === 'replace' ? 'replace' : 'rename'
    const ownTransferId =
      typeof meta.transferId === 'string' && /^[a-zA-Z0-9_-]{8,64}$/.test(meta.transferId)
        ? meta.transferId
        : null
    const transferId = ownTransferId ?? randomUUID()
    const key =
      meta.resume === true && ownTransferId && expectedSha256
        ? `${request.device.id}\0${ownTransferId}`
        : null

    const inboxConfig = this.options.getInboxConfig()
    const inboxRoot = inboxConfig.dir?.trim() || this.getDefaultInboxDir()
    let targetRoot: string
    const projectPath = typeof meta.projectPath === 'string' ? meta.projectPath : undefined
    if (typeof meta.targetDir === 'string' && meta.targetDir.length > 0) {
      const resolved = resolveHostPath(meta.targetDir, projectPath)
      if (!resolved) {
        request.reject({ code: 'invalid_params', message: 'Invalid targetDir' })
        return
      }
      targetRoot = resolved
    } else if (hasUsableProjectPath(projectPath)) {
      targetRoot = path.resolve(projectPath)
    } else {
      targetRoot = inboxRoot
    }

    try {
      await mkdir(targetRoot, { recursive: true })
      targetRoot = await realpath(targetRoot)
    } catch {
      request.reject({ code: 'forbidden', message: 'Unable to prepare target directory' })
      return
    }

    const askFirst = inboxConfig.requireConfirm && (await isSameFolder(targetRoot, inboxRoot))
    const upload = {
      transferId,
      targetRoot,
      sizeBytes,
      sha256: expectedSha256,
      rawName,
      overwrite,
      askFirst,
    }
    if (!key || !expectedSha256) {
      await this.receive(request, upload, null)
      return
    }

    // The connection this upload had may not know yet that it is gone.
    for (let last = this.receiving.get(key); last; last = this.receiving.get(key)) {
      last.stop()
      await last.settled
    }
    let settle!: () => void
    let stopped = false
    const receiving = {
      stop: () => {
        stopped = true
      },
      settled: new Promise<void>((resolve) => (settle = resolve)),
    }
    this.receiving.set(key, receiving)
    try {
      await this.receive(request, upload, {
        key,
        stopBy: (stop) => {
          receiving.stop = stop
          if (stopped) stop()
        },
      })
    } finally {
      this.receiving.delete(key)
      settle()
    }
  }

  /** Takes an upload's bytes, from where `resume` left off when it did, and saves the file. */
  private async receive(
    request: IncomingLaneRequest,
    upload: {
      transferId: string
      targetRoot: string
      sizeBytes: number
      sha256: string | null
      rawName: string
      overwrite: 'rename' | 'replace'
      /** Whether the user is asked before anything of it is taken. */
      askFirst: boolean
    },
    resume: { key: string; stopBy(stop: () => void): void } | null,
  ): Promise<void> {
    const { targetRoot, sizeBytes } = upload
    const clipboard = isClipboardRequest(request.meta)
    const saved = resume ? this.saved.get(resume.key) : undefined
    if (
      saved &&
      saved.targetRoot === targetRoot &&
      saved.done.sha256 === upload.sha256 &&
      saved.done.bytesWritten === sizeBytes
    ) {
      await this.answerSaved(request, saved.done)
      return
    }
    const held = resume ? await this.takeHeld(resume.key, upload) : null
    const partPath =
      held?.partPath ??
      path.join(targetRoot, `.kettu-upload-${upload.transferId}-${randomUUID()}.part`)
    const stream = request.accept()
    let aborted = false
    resume?.stopBy(() => {
      aborted = true
      void stream.cancel({ code: 'unavailable', message: 'Goes on over another connection' })
    })
    if (upload.askFirst && held?.agreedName !== upload.rawName) {
      const { requestConfirmation, confirmTimeoutMs } = this.options
      const answer = requestConfirmation
        ? await askToReceive(
            requestConfirmation,
            {
              transferId: upload.transferId,
              filename: upload.rawName,
              sizeBytes,
              sha256: upload.sha256 ?? '',
            },
            request.device,
            stream,
            confirmTimeoutMs ?? INBOX_SEND_TIMEOUT_MS,
          )
        : 'declined'
      if (held && answer !== 'accepted') {
        // A lost connection leaves the question open.
        if (resume && answer === 'cancelled' && !this.closed) this.hold(resume.key, held)
        else await rm(held.partPath, { force: true }).catch(() => {})
      }
      if (answer === 'cancelled') return
      if (answer === 'declined') {
        try {
          await stream.write(
            encodeNdjson({
              ok: false,
              error: 'declined',
              message: requestConfirmation
                ? 'Inbox transfer declined or timed out'
                : 'Host requires confirmation for inbox transfers',
            } satisfies TransferErrorFrame),
          )
          await stream.end()
        } catch {
          if (!stream.closed) void stream.cancel().catch(() => {})
        }
        return
      }
    }
    let handle: TransferWriteHandle | null = null
    const hasher = held?.hasher ?? createHash('sha256')
    let bytesWritten = held?.bytesWritten ?? 0
    let bytesReceived = bytesWritten
    let cancelled = false
    let writeError: { code: 'size_overflow' | 'disk_full' | 'io_error'; message: string } | null =
      null
    let remoteEnded = false
    let writeChain: Promise<void> = Promise.resolve()
    const window = new WideningWindow(stream)

    const closeHandle = async (): Promise<void> => {
      const active = handle
      handle = null
      await active?.close().catch(() => {})
    }

    try {
      handle = await openPartHandle(
        partPath,
        fsConstants.O_WRONLY | (held ? 0 : fsConstants.O_CREAT | fsConstants.O_EXCL) | O_NOFOLLOW,
        UPLOAD_FILE_MODE,
        this.options.wrapPartHandle,
      )

      let resolveStreamDone!: () => void
      const streamDone = new Promise<void>((resolve) => {
        resolveStreamDone = resolve
      })

      // Bind data and lifecycle listeners before sending the ack to avoid racing the first chunk.
      stream.onData((chunk) => {
        if (writeError || aborted || chunk.byteLength === 0) return
        bytesReceived += chunk.byteLength
        if (bytesReceived > sizeBytes) {
          writeError = {
            code: 'size_overflow',
            message: 'Received more bytes than declared sizeBytes',
          }
          resolveStreamDone()
          return
        }
        const copy = chunk.slice()
        writeChain = writeChain.then(async () => {
          if (writeError || aborted || !handle) return
          try {
            const written = await writeAll(handle, copy, bytesWritten)
            hasher.update(copy)
            bytesWritten += written
            stream.consume(copy.byteLength)
            window.moved(copy.byteLength)
          } catch (err) {
            const errno = portErrorCode(err)
            writeError = {
              code: errno === 'ENOSPC' ? 'disk_full' : 'io_error',
              message: clipboard
                ? 'File write failed'
                : err instanceof Error
                  ? err.message
                  : String(err),
            }
            resolveStreamDone()
          }
        })
      })
      stream.onEnd(() => {
        remoteEnded = true
        resolveStreamDone()
      })
      stream.onClose((err) => {
        if (err || !remoteEnded) aborted = true
        if (err?.message === CANCELLED.message) cancelled = true
        resolveStreamDone()
      })

      await stream.write(
        encodeNdjson({
          ok: true,
          resumeOffset: bytesWritten,
          ...(resume ? { resumable: true } : {}),
        } satisfies PushFileAck),
      )

      await streamDone
      await writeChain

      if (writeError) {
        const failedWrite: { code: 'size_overflow' | 'disk_full' | 'io_error'; message: string } =
          writeError
        await closeHandle()
        await rm(partPath, { force: true }).catch(() => {})
        if (!stream.closed && !stream.localEnded) {
          try {
            await stream.write(
              encodeNdjson({
                done: false,
                error: failedWrite.code,
                message: failedWrite.message,
              }),
            )
            await stream.end()
          } catch {
            // Fall through to cancel below if the stream cannot deliver the error frame.
          }
        }
        if (!stream.closed) {
          await stream
            .cancel({
              code: failedWrite.code === 'size_overflow' ? 'invalid_params' : 'internal',
              message: failedWrite.message,
            })
            .catch(() => {})
        }
        return
      }
      if (aborted) {
        await closeHandle()
        const agreedName = upload.askFirst ? upload.rawName : (held?.agreedName ?? null)
        const keep = !this.closed && !cancelled && (bytesWritten > 0 || agreedName !== null)
        if (resume && upload.sha256 && keep) {
          this.hold(resume.key, {
            partPath,
            targetRoot,
            sizeBytes,
            sha256: upload.sha256,
            bytesWritten,
            hasher,
            agreedName,
          })
          return
        }
        await rm(partPath, { force: true }).catch(() => {})
        return
      }
      if (bytesWritten !== sizeBytes) {
        await closeHandle()
        await rm(partPath, { force: true }).catch(() => {})
        await stream.write(
          encodeNdjson({ done: false, error: 'size_mismatch', message: 'Incomplete file upload' }),
        )
        await stream.end()
        return
      }
      const actualSha = hasher.digest('hex')
      if (upload.sha256 && actualSha !== upload.sha256) {
        await closeHandle()
        await rm(partPath, { force: true }).catch(() => {})
        await stream.write(
          encodeNdjson({ done: false, error: 'checksum_mismatch', message: 'SHA-256 mismatch' }),
        )
        await stream.end()
        return
      }

      try {
        const activeHandle = handle
        handle = null
        await finalizePartHandle(activeHandle, sizeBytes)
      } catch (err) {
        await rm(partPath, { force: true }).catch(() => {})
        await stream.write(
          encodeNdjson({
            done: false,
            error: 'io_error',
            message:
              !clipboard && err instanceof Error ? err.message : 'Failed to persist uploaded file',
          }),
        )
        await stream.end()
        return
      }

      let final: { savedName: string; savedPath: string }
      try {
        final = await this.finalizeUpload(partPath, targetRoot, upload.rawName, upload.overwrite)
      } catch (err) {
        await rm(partPath, UPLOAD_RM_RETRY_OPTIONS).catch(() => {})
        await stream.write(
          encodeNdjson({
            done: false,
            error: 'io_error',
            message:
              !clipboard && err instanceof Error ? err.message : 'Failed to finalize uploaded file',
          }),
        )
        await stream.end()
        return
      }
      const done: PushFileDone = {
        done: true,
        savedPath: final.savedPath,
        savedName: final.savedName,
        bytesWritten,
        sha256: actualSha,
      }
      if (resume) this.remember(resume.key, targetRoot, done)
      await stream.write(encodeNdjson(receipt(request.meta, done)))
      await stream.end()
    } catch (error) {
      await closeHandle()
      await rm(partPath, { force: true }).catch(() => {})
      if (!stream.closed) {
        void stream.cancel({
          code: 'internal',
          message: !clipboard && error instanceof Error ? error.message : 'Upload failed',
        })
      }
    }
  }

  /** Tells a sender that has every byte here already what became of its file. */
  private async answerSaved(request: IncomingLaneRequest, done: PushFileDone): Promise<void> {
    const stream = request.accept()
    stream.onData((chunk) => stream.consume(chunk.byteLength))
    const ack: PushFileAck = { ok: true, resumeOffset: done.bytesWritten, resumable: true }
    try {
      await stream.write(encodeNdjson(ack))
      await stream.write(encodeNdjson(receipt(request.meta, done)))
      await stream.end()
    } catch {
      // Its connection is gone as well; the next one asks again.
    }
  }

  /** Keeps what there is of an upload for the same device to go on with. */
  private hold(key: string, upload: Omit<HeldUpload, 'timer'>): void {
    if (this.held.size >= MAX_HELD_UPLOADS) void this.dropHeld(this.held.keys().next().value!)
    const timer = setTimeout(() => void this.dropHeld(key), HELD_UPLOAD_MS)
    timer.unref?.()
    this.held.set(key, { ...upload, timer })
  }

  /** What was kept of this very upload, if it is still what the disk has. */
  private async takeHeld(
    key: string,
    upload: { targetRoot: string; sizeBytes: number; sha256: string | null },
  ): Promise<HeldUpload | null> {
    const held = this.held.get(key)
    if (!held) return null
    const same =
      held.targetRoot === upload.targetRoot &&
      held.sizeBytes === upload.sizeBytes &&
      held.sha256 === upload.sha256 &&
      (await stat(held.partPath).catch(() => null))?.size === held.bytesWritten
    if (!same) {
      await this.dropHeld(key)
      return null
    }
    clearTimeout(held.timer)
    this.held.delete(key)
    return held
  }

  private async dropHeld(key: string): Promise<void> {
    const held = this.held.get(key)
    if (!held) return
    clearTimeout(held.timer)
    this.held.delete(key)
    await rm(held.partPath, { force: true }).catch(() => {})
  }

  private remember(key: string, targetRoot: string, done: PushFileDone): void {
    const timer = setTimeout(() => this.saved.delete(key), HELD_UPLOAD_MS)
    timer.unref?.()
    this.saved.set(key, { targetRoot, done, timer })
  }

  private async withDirectoryFinalizeLock<T>(root: string, fn: () => Promise<T>): Promise<T> {
    const key =
      process.platform === 'win32' || process.platform === 'darwin' ? root.toLowerCase() : root
    const prev = this.finalizeLocks.get(key) ?? Promise.resolve()
    let release!: () => void
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    const tail = prev.then(() => gate)
    this.finalizeLocks.set(key, tail)
    await prev
    try {
      return await fn()
    } finally {
      release()
      if (this.finalizeLocks.get(key) === tail) {
        this.finalizeLocks.delete(key)
      }
    }
  }
  private async finalizeUpload(
    partPath: string,
    root: string,
    safeName: string,
    overwrite: 'rename' | 'replace',
  ): Promise<{ savedName: string; savedPath: string }> {
    return this.withDirectoryFinalizeLock(root, async () => {
      if (overwrite === 'replace') {
        const dest = path.join(root, safeName)
        if (path.dirname(dest) !== root || path.basename(dest) !== safeName) {
          throw new Error('Resolved destination path escaped target directory')
        }
        await this.finalizeFs.rename(partPath, dest)
        return { savedName: safeName, savedPath: dest }
      }
      return commitUploadWithoutOverwrite(partPath, root, safeName, this.finalizeFs)
    })
  }
}

export async function commitUploadWithoutOverwrite(
  partPath: string,
  root: string,
  safeName: string,
  fsOps: typeof RENAME_FS & { link?: typeof link } = RENAME_FS,
): Promise<{ savedName: string; savedPath: string }> {
  // Clipboard batches reserve and rename. Ordinary uploads can try a hard link first.
  let tryLink = fsOps.link
  const flags = fsConstants.O_WRONLY | fsConstants.O_CREAT | fsConstants.O_EXCL | O_NOFOLLOW
  for (let i = 0; i < MAX_COLLISION_ATTEMPTS; i++) {
    const candidate = formatCollisionFilename(safeName, i)
    const dest = path.join(root, candidate)
    if (path.dirname(dest) !== root || path.basename(dest) !== candidate) {
      throw new Error('Resolved destination path escaped target directory')
    }

    if (tryLink) {
      try {
        await tryLink(partPath, dest)
        await fsOps.rm(partPath, UPLOAD_RM_RETRY_OPTIONS).catch(() => {})
        return { savedName: candidate, savedPath: dest }
      } catch (error) {
        const code = (error as NodeJS.ErrnoException | undefined)?.code
        if (code === 'EEXIST' || code === 'EISDIR') continue
        if (!code || !HARDLINK_FALLBACK_CODES.has(code)) throw error
        if (HARDLINK_UNSUPPORTED_CODES.has(code)) tryLink = undefined
      }
    }

    // Reserve the name exclusively before renaming on volumes without hard links.
    let placeholder: FileHandle
    try {
      placeholder = await fsOps.open(dest, flags, UPLOAD_FILE_MODE)
    } catch (openErr) {
      const openCode = (openErr as NodeJS.ErrnoException | undefined)?.code
      if (openCode === 'EEXIST' || openCode === 'EISDIR') continue
      if (openCode === 'EPERM' || openCode === 'EACCES') {
        const existing = await fsOps.lstat(dest).catch(() => null)
        if (existing) continue
      }
      throw openErr
    }
    try {
      await placeholder.close()
      await fsOps.rename(partPath, dest)
      return { savedName: candidate, savedPath: dest }
    } catch (renameErr) {
      await fsOps.rm(dest, UPLOAD_RM_RETRY_OPTIONS).catch(() => {})
      throw renameErr
    }
  }
  throw new Error('Too many filename collisions in target directory')
}

/**
 * Widens what a transfer may have on its way while that is worth less than `WINDOW_MS` of it,
 * since a distant route is idle between one window and the next. A slow route keeps its window, so
 * nothing else that shares it waits behind a longer queue.
 */
class WideningWindow {
  private since = performance.now()
  private bytes = 0

  constructor(private readonly stream: MuxStream) {}

  /** `bytes` arrived and were consumed. */
  moved(bytes: number): void {
    this.bytes += bytes
    const now = performance.now()
    const took = now - this.since
    if (took < WINDOW_LOOK_MS) return
    this.stream.widenWindow?.((this.bytes * WINDOW_MS) / took)
    this.since = now
    this.bytes = 0
  }
}

/** The SHA-256 of a file; `check` may throw to stop. */
async function hashFile(filePath: string, check: () => void): Promise<string> {
  const hasher = createHash('sha256')
  const handle = await open(filePath, 'r')
  try {
    const buf = Buffer.allocUnsafe(CHUNK_BYTES)
    for (;;) {
      check()
      const { bytesRead } = await handle.read(buf, 0, buf.length, null)
      if (bytesRead === 0) return hasher.digest('hex')
      hasher.update(buf.subarray(0, bytesRead))
    }
  } finally {
    await handle.close()
  }
}

function transferCancelledError(signal?: AbortSignal): Error {
  if (signal?.reason instanceof Error) return signal.reason
  return new PortRequestError(CANCELLED)
}

function throwIfAborted(signal?: AbortSignal): void {
  if (signal?.aborted) throw transferCancelledError(signal)
}

/** Writes all bytes of `data`, looping across short writes and failing on zero progress or invalid counts. */
export async function writeAll(
  handle: Pick<TransferWriteHandle, 'write'>,
  data: Uint8Array,
  startOffset?: number,
  signal?: AbortSignal,
): Promise<number> {
  if (startOffset !== undefined && (!Number.isSafeInteger(startOffset) || startOffset < 0)) {
    throw new RangeError(`Invalid write start offset: ${startOffset}`)
  }
  let written = 0
  while (written < data.byteLength) {
    throwIfAborted(signal)
    const remaining = data.byteLength - written
    const slice = written === 0 ? data : data.subarray(written)
    const result =
      startOffset !== undefined
        ? await handle.write(slice, 0, remaining, startOffset + written)
        : await handle.write(slice, 0, remaining)
    const bytesWritten = result?.bytesWritten
    if (!Number.isInteger(bytesWritten) || bytesWritten <= 0 || bytesWritten > remaining) {
      throw new Error(
        bytesWritten === 0
          ? `Short write made no progress (${written} of ${data.byteLength} bytes written)`
          : `Invalid bytesWritten (${bytesWritten}) while writing ${remaining} remaining bytes`,
      )
    }
    written += bytesWritten
  }
  return written
}

async function openPartHandle(
  partPath: string,
  flags: string | number,
  mode: number,
  wrapPartHandle?: (handle: FileHandle, partPath: string) => TransferWriteHandle,
): Promise<TransferWriteHandle> {
  const rawHandle = await open(partPath, flags, mode)
  if (!wrapPartHandle) return rawHandle
  try {
    return wrapPartHandle(rawHandle, partPath)
  } catch (err) {
    await rawHandle.close().catch(() => {})
    throw err
  }
}

/** Flushes a temporary `.part` handle, verifies its on-disk byte length, and closes it. */
async function finalizePartHandle(
  handle: TransferWriteHandle,
  expectedBytes: number,
  signal?: AbortSignal,
): Promise<void> {
  let closed = false
  try {
    throwIfAborted(signal)
    await handle.sync()
    throwIfAborted(signal)
    const { size: diskBytes } = await handle.stat()
    if (diskBytes !== expectedBytes) {
      throw new Error(
        `Persisted file size mismatch: expected ${expectedBytes} bytes on disk, found ${diskBytes}`,
      )
    }
    throwIfAborted(signal)
    closed = true
    await handle.close()
  } finally {
    if (!closed) {
      await handle.close().catch(() => {})
    }
  }
}

async function openTransferStream(
  openDataStream: FileTransferOpenStreamFn,
  hostId: string,
  meta: FileTransferMeta,
  signal?: AbortSignal,
  options?: Pick<OpenDataStreamOptions, 'relayOnly' | 'onLane'>,
): Promise<MuxStream> {
  throwIfAborted(signal)
  const openPromise = openDataStream(hostId, { kind: 'core', service: 'file-transfer' }, meta, {
    ...options,
    ...(signal ? { signal } : {}),
  })
  if (!signal) return openPromise

  let settled = false
  return new Promise<MuxStream>((resolve, reject) => {
    const cancelLateStream = (stream: MuxStream): void => {
      if (!stream.closed) {
        void stream.cancel(CANCELLED)
      }
    }
    const onAbort = (): void => {
      if (settled) return
      settled = true
      reject(transferCancelledError(signal))
    }
    signal.addEventListener('abort', onAbort, { once: true })
    openPromise.then(
      (stream) => {
        signal.removeEventListener('abort', onAbort)
        if (settled || signal.aborted) {
          cancelLateStream(stream)
          if (!settled) {
            settled = true
            reject(transferCancelledError(signal))
          }
          return
        }
        settled = true
        resolve(stream)
      },
      (err) => {
        signal.removeEventListener('abort', onAbort)
        if (settled) return
        settled = true
        reject(signal.aborted ? transferCancelledError(signal) : err)
      },
    )
  })
}

function parsePullFileAck(rawHeader: unknown): PullFileAck {
  if (!isPlainObject(rawHeader) || rawHeader.ok !== true) {
    throw new Error(
      isPlainObject(rawHeader) && typeof rawHeader.message === 'string'
        ? rawHeader.message
        : 'Remote file pull rejected',
    )
  }
  if (
    typeof rawHeader.length !== 'number' ||
    !Number.isSafeInteger(rawHeader.length) ||
    rawHeader.length < 0
  ) {
    throw new Error('Remote file pull ACK missing valid length')
  }
  return rawHeader as unknown as PullFileAck
}

/** Reads the first NDJSON control line from a MuxStream and preserves any trailing binary bytes. */
async function readFirstFrameAndRemainder<T>(
  stream: MuxStream,
  parseHeader: (raw: unknown) => T,
  onBodyChunk: (chunk: Uint8Array) => Promise<void>,
  onDone: () => void,
  onAbort: (err: Error) => void,
): Promise<T> {
  return new Promise((resolve, reject) => {
    let headerSettled = false
    let failed = false
    let headerBuf = new Uint8Array(0)
    let chain: Promise<void> = Promise.resolve()
    const window = new WideningWindow(stream)

    const fail = (err: Error): void => {
      if (failed) return
      failed = true
      if (!headerSettled) {
        headerSettled = true
        reject(err)
      } else {
        onAbort(err)
      }
    }

    stream.onData((chunk) => {
      chain = chain.then(async () => {
        try {
          if (failed) return
          if (!headerSettled) {
            const merged = new Uint8Array(headerBuf.length + chunk.length)
            merged.set(headerBuf)
            merged.set(chunk, headerBuf.length)
            const nl = merged.indexOf(10)
            if (nl < 0) {
              if (merged.length > MAX_CONTROL_FRAME_BYTES) {
                fail(new Error('Control frame exceeded limit'))
                return
              }
              headerBuf = merged
              return
            }
            const line = textDecoder.decode(merged.subarray(0, nl))
            const rest = merged.subarray(nl + 1)
            let parsed: T
            try {
              const raw = JSON.parse(line) as unknown
              parsed = parseHeader(raw)
            } catch (err) {
              fail(err instanceof Error ? err : new Error('Malformed control frame'))
              return
            }
            headerSettled = true
            resolve(parsed)
            if (rest.length > 0) {
              await onBodyChunk(rest)
            }
            return
          }
          await onBodyChunk(chunk)
        } catch (err) {
          fail(err instanceof Error ? err : new Error(String(err)))
        } finally {
          stream.consume(chunk.byteLength)
          window.moved(chunk.byteLength)
        }
      })
    })

    stream.onEnd(() => {
      void chain.then(() => {
        if (failed) return
        if (!headerSettled) {
          fail(new Error('Stream ended before control header'))
          return
        }
        onDone()
      })
    })

    stream.onClose((error) => {
      if (error || !stream.remoteEnded) {
        if (failed) return
        failed = true
        const err = new PortRequestError(
          error ?? { code: 'unavailable', message: 'Transfer cancelled' },
        )
        void chain.then(() => {
          if (!headerSettled) {
            headerSettled = true
            reject(err)
          } else {
            onAbort(err)
          }
        })
      }
    })
  })
}

export interface PullTransferProgress {
  bytesReceived: number
  totalBytes: number | null
}

/** Ends `stream` once the attempt is over, telling the host whether another one follows. */
function endWithAttempt(stream: MuxStream, attempt: TransferAttempt): () => void {
  const end = (): void => {
    if (stream.closed) return
    void stream.cancel(
      attempt.moving()
        ? { code: 'unavailable', message: 'Goes on over another connection' }
        : CANCELLED,
    )
  }
  if (attempt.signal.aborted) end()
  else attempt.signal.addEventListener('abort', end, { once: true })
  return () => attempt.signal.removeEventListener('abort', end)
}

function cancelAfter(stream: MuxStream, error: unknown): void {
  if (stream.closed) return
  void stream.cancel({
    code: 'unavailable',
    message: error instanceof Error ? error.message : 'Transfer failed',
  })
}

/** The file at the other end is not the one this transfer began with. */
class SourceChanged extends Error {}

/**
 * A download into `destPath`. What has arrived waits in a file beside it, so `run` after a failure
 * goes on from there; `discard` gives that up.
 */
export class FileDownload {
  private readonly partPath: string
  private handle: TransferWriteHandle | null = null
  private hasher = createHash('sha256')
  private written = 0
  /** The file as the host first described it. */
  private source: PullFileAck | null = null
  private pieces = 0
  private startsOver = 0

  constructor(
    private readonly openDataStream: FileTransferOpenStreamFn,
    private readonly hostId: string,
    private readonly params: { path: string; projectPath?: string; destPath: string },
  ) {
    this.partPath = downloadPartPathFor(params.destPath)
  }

  async run(
    options: TransferRunOptions &
      Pick<HostFileTransferServiceOptions, 'wrapPartHandle'> & {
        onProgress?: (progress: PullTransferProgress) => void
      } = {},
  ): Promise<{ filename: string; bytesWritten: number; sha256: string }> {
    const { signal } = options
    this.startsOver = 0
    try {
      throwIfAborted(signal)
      const sha256 = await runTransfer((attempt) => this.attempt(attempt, options), options)
      const handle =
        this.handle ??
        (await openPartHandle(
          this.partPath,
          fsConstants.O_RDWR | O_NOFOLLOW,
          0o644,
          options.wrapPartHandle,
        ))
      this.handle = null
      await finalizePartHandle(handle, this.written, signal)
      throwIfAborted(signal)
      await rename(this.partPath, this.params.destPath)
      return { filename: this.source!.filename, bytesWritten: this.written, sha256 }
    } finally {
      await this.handle?.close().catch(() => {})
      this.handle = null
    }
  }

  async discard(): Promise<void> {
    await this.reset()
    await rm(this.partPath, { force: true }).catch(() => {})
  }

  private async attempt(
    attempt: TransferAttempt,
    options: Parameters<FileDownload['run']>[0] & object,
  ): Promise<string> {
    for (;;) {
      try {
        if (!this.source || this.written < this.source.sizeBytes) await this.pull(attempt, options)
        return await this.verify(attempt, options)
      } catch (error) {
        if (
          clipboardPath(this.params.path) &&
          error instanceof PortRequestError &&
          isPlainObject(error.data) &&
          error.data.reason === 'changed'
        )
          throw new TransferFailure('changed', error.message)
        if (!(error instanceof SourceChanged)) throw error
        if (++this.startsOver > MAX_STARTS_OVER) {
          throw new TransferFailure('changed', error.message, { cause: error })
        }
        await this.reset()
      }
    }
  }

  /** Receives from where the last piece ended to the end of the file. */
  private async pull(
    attempt: TransferAttempt,
    options: Parameters<FileDownload['run']>[0] & object,
  ): Promise<void> {
    const { signal } = attempt
    const offset = this.written
    let stream: MuxStream
    try {
      stream = await openTransferStream(
        this.openDataStream,
        this.hostId,
        {
          op: 'pull-file',
          path: this.params.path,
          ...(this.params.projectPath ? { projectPath: this.params.projectPath } : {}),
          ...(offset > 0 ? { offset } : {}),
        },
        options.signal,
        attempt.open,
      )
    } catch (error) {
      // The file is shorter now than what came of it.
      if (offset > 0 && portErrorCode(error) === 'invalid_params') {
        throw new SourceChanged('The file changed on the host')
      }
      throw error
    }
    const letGo = endWithAttempt(stream, attempt)
    try {
      throwIfAborted(signal)
      if (!this.handle) {
        await mkdir(path.dirname(this.params.destPath), { recursive: true })
        this.handle = await openPartHandle(
          this.partPath,
          offset > 0
            ? fsConstants.O_RDWR | O_NOFOLLOW
            : fsConstants.O_WRONLY | fsConstants.O_CREAT | fsConstants.O_EXCL | O_NOFOLLOW,
          0o644,
          options.wrapPartHandle,
        )
      }
      const handle = this.handle
      throwIfAborted(signal)

      let length = 0
      let doneResolve!: () => void
      let doneReject!: (err: Error) => void
      const finished = new Promise<void>((res, rej) => {
        doneResolve = res
        doneReject = rej
      })
      finished.catch(() => {})
      const report = (): void =>
        options.onProgress?.({ bytesReceived: this.written, totalBytes: offset + length })
      attempt.opened(() => ({
        moved: this.written - offset,
        left: this.source ? this.source.sizeBytes - this.written : null,
        movable: true,
      }))

      await readFirstFrameAndRemainder(
        stream,
        (rawHeader) => {
          const ack = parsePullFileAck(rawHeader)
          const { source } = this
          if (
            source &&
            (ack.offset !== offset ||
              ack.sizeBytes !== source.sizeBytes ||
              ack.mtimeMs !== source.mtimeMs)
          ) {
            throw new SourceChanged('The file changed on the host')
          }
          this.source ??= { ...ack, sizeBytes: ack.length }
          length = ack.length
          this.pieces++
          attempt.started()
          return ack
        },
        async (chunk) => {
          throwIfAborted(signal)
          if (this.written - offset + chunk.byteLength > length) {
            throw new Error(`Remote file download exceeded declared length (${length} bytes)`)
          }
          await writeAll(handle, chunk, this.written, signal)
          this.hasher.update(chunk)
          this.written += chunk.byteLength
          report()
        },
        () => doneResolve(),
        (err) => doneReject(err),
      )
      report()
      await finished
      throwIfAborted(signal)
      if (this.written - offset !== length) {
        throw new Error(
          `Incomplete remote file download: received ${this.written - offset} of ${length} bytes`,
        )
      }
      // Half-close local sending direction so both endpoints release the logical stream slot.
      await stream.end()
      throwIfAborted(signal)
    } catch (error) {
      cancelAfter(stream, clipboardPath(this.params.path) ? undefined : error)
      throw error
    } finally {
      letGo()
    }
  }

  /** The checksum of what arrived, held against the host's when it came in several pieces. */
  private async verify(
    attempt: TransferAttempt,
    options: Parameters<FileDownload['run']>[0] & object,
  ): Promise<string> {
    const sha256 = this.hasher.copy().digest('hex')
    const clipboard = clipboardPath(this.params.path)
    if (!clipboard && this.pieces < 2) return sha256
    options.onPhase?.('verifying')
    let stream: MuxStream
    try {
      stream = await openTransferStream(
        this.openDataStream,
        this.hostId,
        {
          op: 'hash-file',
          path: this.params.path,
          ...(this.params.projectPath ? { projectPath: this.params.projectPath } : {}),
        },
        options.signal,
        attempt.open,
      )
    } catch (error) {
      // A host up to 0.2.0 cannot say; each piece came from a file of the same size and time.
      if (!clipboard && portErrorCode(error) === 'invalid_params') return sha256
      throw error
    }
    const letGo = endWithAttempt(stream, attempt)
    try {
      attempt.opened(() => ({ moved: 0, left: 0, movable: false }))
      const result = await readFirstFrameAndRemainder(
        stream,
        parseHashFileResult,
        async () => {},
        () => {},
        () => {},
      )
      await stream.end().catch(() => {})
      const { sizeBytes, mtimeMs } = this.source!
      if (
        clipboard &&
        (result.sizeBytes !== sizeBytes || result.mtimeMs !== mtimeMs || result.sha256 !== sha256)
      )
        throw new TransferFailure('changed', 'The selected file changed')
      if (result.sizeBytes !== sizeBytes || result.mtimeMs !== mtimeMs) {
        throw new SourceChanged('The file changed on the host')
      }
      if (result.sha256 !== sha256) {
        throw new TransferFailure('corrupt', 'The download does not match the file on the host')
      }
      return sha256
    } catch (error) {
      cancelAfter(stream, clipboardPath(this.params.path) ? undefined : error)
      throw error
    } finally {
      letGo()
    }
  }

  private async reset(): Promise<void> {
    await this.handle?.close().catch(() => {})
    this.handle = null
    await rm(this.partPath, { force: true }).catch(() => {})
    this.hasher = createHash('sha256')
    this.written = 0
    this.source = null
    this.pieces = 0
  }
}

function parseHashFileResult(raw: unknown): HashFileResult {
  if (!isPlainObject(raw) || raw.ok !== true || typeof raw.sha256 !== 'string') {
    throw new Error('Malformed checksum answer')
  }
  return raw as unknown as HashFileResult
}

export type RemoteTransferTargetKind = 'file' | 'directory' | 'unknown'

/** Returns true when a `pull-file` rejection indicates the remote path is a directory. */
export function isPullFileDirectoryError(error: unknown): boolean {
  if (isDirectoryReadError(error)) return true
  if (error instanceof PortRequestError) {
    return error.code === 'invalid_params' && error.message === 'Target path is not a regular file'
  }
  return false
}

/**
 * Probes whether a remote transfer path is a regular file or a directory using a zero-byte
 * `pull-file` request so no file data is transferred and older hosts remain supported.
 */
export async function probeRemoteFileTarget(
  openDataStream: FileTransferOpenStreamFn,
  hostId: string,
  params: { path: string; projectPath?: string },
  options?: { signal?: AbortSignal },
): Promise<RemoteTransferTargetKind> {
  const signal = options?.signal
  let stream: MuxStream
  try {
    stream = await openTransferStream(
      openDataStream,
      hostId,
      {
        op: 'pull-file',
        path: params.path,
        ...(params.projectPath ? { projectPath: params.projectPath } : {}),
        offset: 0,
        length: 0,
      },
      signal,
    )
  } catch (error) {
    return isPullFileDirectoryError(error) ? 'directory' : 'unknown'
  }

  const onAbortSignal = (): void => {
    if (!stream.closed) {
      void stream.cancel({ code: 'unavailable', message: 'Probe cancelled' })
    }
  }
  if (signal?.aborted) {
    onAbortSignal()
    return 'unknown'
  }
  signal?.addEventListener('abort', onAbortSignal, { once: true })

  try {
    let doneResolve!: () => void
    let doneReject!: (err: Error) => void
    const finished = new Promise<void>((res, rej) => {
      doneResolve = res
      doneReject = rej
    })
    finished.catch(() => {})

    await readFirstFrameAndRemainder(
      stream,
      (rawHeader) => parsePullFileAck(rawHeader),
      async () => {},
      () => doneResolve(),
      (err) => doneReject(err),
    )
    await finished
    await stream.end()
    return 'file'
  } catch {
    if (!stream.closed) {
      void stream.cancel({ code: 'unavailable', message: 'Probe closed' })
    }
    return 'unknown'
  } finally {
    signal?.removeEventListener('abort', onAbortSignal)
  }
}

/** Pulls any remote file over Data Lane directly into `destPath` on local disk. */
export async function pullRemoteFileToPath(
  openDataStream: FileTransferOpenStreamFn,
  hostId: string,
  params: { path: string; projectPath?: string; destPath: string },
  options?: Parameters<FileDownload['run']>[0],
): Promise<{ filename: string; bytesWritten: number; sha256: string }> {
  const download = new FileDownload(openDataStream, hostId, params)
  try {
    return await download.run(options)
  } catch (error) {
    await download.discard()
    throw error
  }
}

/** Pulls one or more remote files/directories as a streaming ZIP directly into `destPath`. */
export async function pullRemoteArchiveToPath(
  openDataStream: FileTransferOpenStreamFn,
  hostId: string,
  params: { paths: string[]; projectPath?: string; archiveName?: string; destPath: string },
  options: TransferRunOptions &
    Pick<HostFileTransferServiceOptions, 'wrapPartHandle'> & {
      onProgress?: (progress: PullTransferProgress) => void
    } = {},
): Promise<{ archiveName: string; entryCount: number; bytesWritten: number }> {
  let starts = 0
  let received = 0
  return runTransfer(async (attempt) => {
    // The host makes the archive as it sends it, so another connection begins another archive.
    if (++starts > MAX_STARTS_OVER + 1) {
      throw new TransferFailure('connection_lost', 'The connection was lost too often')
    }
    received = 0
    const { signal } = attempt
    const stream = await openTransferStream(
      openDataStream,
      hostId,
      {
        op: 'pull-archive',
        format: 'zip',
        paths: params.paths,
        ...(params.projectPath ? { projectPath: params.projectPath } : {}),
        ...(params.archiveName ? { archiveName: params.archiveName } : {}),
      },
      options.signal,
      attempt.open,
    )
    const letGo = endWithAttempt(stream, attempt)
    attempt.opened(() => ({
      moved: received,
      left: null,
      movable: starts === 1 && received < ARCHIVE_MOVABLE_BYTES,
    }))

    const partPath = downloadPartPathFor(params.destPath)
    let handle: TransferWriteHandle | null = null
    let partOpened = false
    let renamed = false
    try {
      throwIfAborted(signal)
      await mkdir(path.dirname(params.destPath), { recursive: true })
      throwIfAborted(signal)
      handle = await openPartHandle(
        partPath,
        fsConstants.O_WRONLY | fsConstants.O_CREAT | fsConstants.O_EXCL | O_NOFOLLOW,
        0o644,
        options.wrapPartHandle,
      )
      partOpened = true
      throwIfAborted(signal)

      let doneResolve!: () => void
      let doneReject!: (err: Error) => void
      const finished = new Promise<void>((res, rej) => {
        doneResolve = res
        doneReject = rej
      })
      finished.catch(() => {})

      const ack = await readFirstFrameAndRemainder(
        stream,
        (rawHeader) => {
          if (!isPlainObject(rawHeader) || rawHeader.ok !== true) {
            throw new Error(
              isPlainObject(rawHeader) && typeof rawHeader.message === 'string'
                ? rawHeader.message
                : 'Remote archive pull rejected',
            )
          }
          attempt.started()
          return rawHeader as unknown as PullArchiveAck
        },
        async (chunk) => {
          throwIfAborted(signal)
          await writeAll(handle!, chunk, received, signal)
          received += chunk.byteLength
          options.onProgress?.({ bytesReceived: received, totalBytes: null })
        },
        () => doneResolve(),
        (err) => doneReject(err),
      )
      await finished
      throwIfAborted(signal)
      // Half-close local sending direction so both endpoints release the logical stream slot.
      await stream.end()
      throwIfAborted(signal)
      const completed = handle
      handle = null
      await finalizePartHandle(completed, received, signal)
      throwIfAborted(signal)
      await rename(partPath, params.destPath)
      renamed = true
      return { archiveName: ack.archiveName, entryCount: ack.entryCount, bytesWritten: received }
    } catch (error) {
      cancelAfter(stream, error)
      throw error
    } finally {
      letGo()
      await handle?.close().catch(() => {})
      if (!renamed && partOpened) await rm(partPath, { force: true }).catch(() => {})
    }
  }, options)
}

/** Every NDJSON frame the host sends on a stream, one at a time. */
class HostFrames {
  private readonly frames: unknown[] = []
  private error: Error | null = null
  private wake: (() => void) | null = null
  private text = ''

  constructor(stream: MuxStream) {
    const decoder = new TextDecoder()
    stream.onData((chunk) => {
      this.text += decoder.decode(chunk, { stream: true })
      stream.consume(chunk.byteLength)
      for (let nl = this.text.indexOf('\n'); nl >= 0; nl = this.text.indexOf('\n')) {
        const line = this.text.slice(0, nl).trim()
        this.text = this.text.slice(nl + 1)
        if (!line) continue
        try {
          this.frames.push(JSON.parse(line))
        } catch (error) {
          this.error = error instanceof Error ? error : new Error('Malformed server frame')
        }
      }
      this.wake?.()
    })
    stream.onClose((error) => {
      this.error ??= new PortRequestError(
        error ?? { code: 'unavailable', message: 'Upload cancelled' },
      )
      this.wake?.()
    })
  }

  async next(): Promise<unknown> {
    while (this.frames.length === 0) {
      if (this.error) throw this.error
      await new Promise<void>((resolve) => (this.wake = resolve))
      this.wake = null
    }
    return this.frames.shift()
  }
}

/** An upload of a local file; `run` after a failure goes on from what the host kept of it. */
export class FileUpload {
  private transferId = randomUUID()
  private sha256 = ''
  /** The file as it was when its checksum was taken. */
  private source: { size: number; mtimeMs: number } | null = null
  /** Whether the host said it keeps what it has when the connection is lost. */
  private resumable = false
  private startsOver = 0

  constructor(
    private readonly openDataStream: FileTransferOpenStreamFn,
    private readonly hostId: string,
    private readonly params: {
      localPath: string
      expected?: FileVersion
      filename?: string
      targetDir?: string
      projectPath?: string
      overwrite?: 'rename' | 'replace'
    },
  ) {}

  run(
    options: TransferRunOptions & {
      onProgress?: (progress: { bytesSent: number; totalBytes: number }) => void
    } = {},
  ): Promise<UploadReceipt> {
    this.startsOver = 0
    return runTransfer(async (attempt) => {
      for (;;) {
        try {
          return await this.push(attempt, options)
        } catch (error) {
          if (!(error instanceof SourceChanged)) throw error
          if (++this.startsOver > MAX_STARTS_OVER) {
            throw new TransferFailure('changed', error.message, { cause: error })
          }
          this.source = null
        }
      }
    }, options)
  }

  /** Takes the checksum of the file, unless it is the one this upload began with. */
  private async prepare(signal: AbortSignal | undefined): Promise<number> {
    const { localPath, expected } = this.params
    const info = expected ? await lstat(localPath) : await stat(localPath)
    if (expected && (!info.isFile() || !matchesVersion(info, expected)))
      throw new TransferFailure('changed', 'The selected file changed')
    if (!info.isFile()) throw new Error('Only regular files can be pushed')
    if (this.source?.size !== info.size || this.source.mtimeMs !== info.mtimeMs) {
      this.sha256 = await hashFile(this.params.localPath, () => throwIfAborted(signal))
      if (expected && !matchesVersion(await lstat(localPath), expected))
        throw new TransferFailure('changed', 'The selected file changed')
      this.source = { size: info.size, mtimeMs: info.mtimeMs }
      this.resumable = false
    } else {
      // Reusing the checksum skips the read that normally checks access before connecting.
      const file = await open(localPath, 'r')
      await file.close()
    }
    // A host that keeps nothing may still be removing the last part under the old name.
    if (!this.resumable) this.transferId = randomUUID()
    return info.size
  }

  /** Whether the local file is still the one whose checksum the host has. */
  private async unchanged(): Promise<boolean> {
    const info = await stat(this.params.localPath)
    return info.size === this.source?.size && info.mtimeMs === this.source.mtimeMs
  }

  private async push(
    attempt: TransferAttempt,
    options: Parameters<FileUpload['run']>[0] & object,
  ): Promise<UploadReceipt> {
    const { params } = this
    throwIfAborted(options.signal)
    const size = await this.prepare(options.signal).catch((error: unknown) => {
      const first = !this.source && !options.retry
      if (first || options.signal?.aborted || error instanceof TransferFailure) throw error
      throw new TransferFailure(transferFailureOf(error), 'Could not read the source file', {
        cause: error,
      })
    })
    const stream = await openTransferStream(
      this.openDataStream,
      this.hostId,
      {
        op: 'push-file',
        transferId: this.transferId,
        filename: params.filename ?? path.basename(params.localPath),
        sizeBytes: size,
        sha256: this.sha256,
        resume: true,
        ...(params.targetDir ? { targetDir: params.targetDir } : {}),
        ...(params.projectPath ? { projectPath: params.projectPath } : {}),
        ...(params.overwrite ? { overwrite: params.overwrite } : {}),
      },
      options.signal,
      attempt.open,
    )
    const letGo = endWithAttempt(stream, attempt)
    const { signal } = attempt
    const frames = new HostFrames(stream)
    // What the host has taken, rather than what waits in this computer's buffers.
    const credit = stream.sendCredit
    let sent = 0
    let offset = 0
    let allSent = false
    attempt.opened(() => {
      const moved = Math.max(0, sent - Math.max(0, credit - stream.sendCredit))
      return { moved, left: size - offset - moved, movable: this.resumable }
    })
    try {
      throwIfAborted(signal)
      const ack = await frames.next()
      if (!isPlainObject(ack) || ack.ok !== true) {
        throw new Error(
          isPlainObject(ack) && typeof ack.message === 'string' ? ack.message : 'Upload rejected',
        )
      }
      this.resumable = ack.resumable === true
      const kept = ack.resumeOffset
      offset =
        this.resumable && typeof kept === 'number' && Number.isSafeInteger(kept) && kept > 0
          ? Math.min(kept, size)
          : 0
      attempt.started()
      options.onProgress?.({ bytesSent: offset, totalBytes: size })

      const file = await open(params.localPath, 'r')
      try {
        if (params.expected && !matchesVersion(await file.stat(), params.expected))
          throw new TransferFailure('changed', 'The selected file changed')
        const chunkBuf = Buffer.allocUnsafe(CHUNK_BYTES)
        while (offset + sent < size) {
          throwIfAborted(signal)
          const want = Math.min(CHUNK_BYTES, size - offset - sent)
          const { bytesRead } = await file.read(chunkBuf, 0, want, offset + sent)
          if (bytesRead === 0) throw new SourceChanged('The file got shorter while it was sent')
          await sendChunk(stream, Uint8Array.from(chunkBuf.subarray(0, bytesRead)), signal)
          sent += bytesRead
          options.onProgress?.({ bytesSent: offset + sent, totalBytes: size })
        }
      } finally {
        await file.close()
      }
      throwIfAborted(signal)
      allSent = true
      await stream.end()

      const done = await frames.next()
      if (isPlainObject(done) && done.done === true) return done as unknown as UploadReceipt
      const message =
        isPlainObject(done) && typeof done.message === 'string' ? done.message : 'Upload failed'
      const code = isPlainObject(done) ? done.error : null
      if (code === 'size_mismatch' || code === 'checksum_mismatch') {
        if (!(await this.unchanged())) throw new SourceChanged('The file changed while it was sent')
        throw new TransferFailure('corrupt', message)
      }
      throw new TransferFailure(code === 'disk_full' ? 'disk_full' : 'failed', message)
    } catch (error) {
      cancelAfter(stream, clipboardPath(params.targetDir) ? undefined : error)
      // Sent again, a file this host may have saved already would be there twice.
      if (allSent && !this.resumable && !signal.aborted && !(error instanceof TransferFailure)) {
        throw new TransferFailure(
          'connection_lost',
          error instanceof Error ? error.message : 'Upload failed',
          { cause: error },
        )
      }
      throw error
    } finally {
      letGo()
    }
  }
}

/** Writes to a stream whose connection may go, which then reads as one lost. */
async function sendChunk(stream: MuxStream, data: Uint8Array, signal: AbortSignal): Promise<void> {
  try {
    await stream.write(data, { signal })
  } catch (error) {
    if (signal.aborted || error instanceof PortRequestError) throw error
    throw new PortRequestError({
      code: 'unavailable',
      message: error instanceof Error ? error.message : 'The connection was lost',
    })
  }
}

/** Pushes any local file directly to a remote host's targetDir (or default inbox) over Data Lane. */
export async function pushLocalFileToRemote(
  openDataStream: FileTransferOpenStreamFn,
  hostId: string,
  params: ConstructorParameters<typeof FileUpload>[2],
  options?: Parameters<FileUpload['run']>[0],
): Promise<PushFileDone> {
  const done = await new FileUpload(openDataStream, hostId, params).run(options)
  if (!done.savedPath) throw new Error('Missing upload destination')
  return { ...done, savedPath: done.savedPath }
}
