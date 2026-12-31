import type { RemoteTransferFailure } from './remote/transfers'
import { sanitizeInboxFilename } from './remote/inbox'

// A late transport event for a retired clipboard job must never enter the ordinary tray.
export const CLIP_JOB_PREFIX = 'rd-clip-'
export const FILE_CAPABILITY = 'clipboard.files'
export const ASK_FILE_BYTES = 500 * 1024 * 1024
export interface FileOffer {
  kind: 'files'
  count: number
  names: string[]
  total: number
}
export function parseFileOffer(raw: unknown): FileOffer | null {
  if (!raw || typeof raw !== 'object') return null
  const { kind, names, count, total } = raw as FileOffer
  if (
    kind !== 'files' ||
    !Array.isArray(names) ||
    !names.length ||
    names.length > 128 ||
    count !== names.length ||
    !Number.isSafeInteger(total) ||
    total < 0 ||
    names.some((name) => !sanitizeInboxFilename(name))
  )
    return null
  const offer: FileOffer = { kind, names, count, total }
  if (
    new Set(names.map((n) => n.normalize().toLowerCase())).size !== count ||
    new TextEncoder().encode(JSON.stringify(offer)).length > 4096
  )
    return null
  return offer
}
export type FileVersion = { size: number; mtimeMs: number }
export const matchesVersion = (info: FileVersion, expected: FileVersion) =>
  info.size === expected.size && info.mtimeMs === expected.mtimeMs
export type FileGrant = {
  token: string
  paths: string[]
  direction: 'upload' | 'download'
  versions?: FileVersion[]
}
export const grantToken = (value: unknown): value is string =>
  typeof value === 'string' && /^[0-9a-f]{32}$/.test(value)
export type FileAction = {
  type: 'clipboard.files'
  id: number
  action: 'done' | 'store' | 'show' | 'cancel' | 'refresh'
}
export function parseFileAction(raw: Record<string, unknown>): FileAction | null {
  const { action, id } = raw
  return typeof id === 'number' &&
    Number.isSafeInteger(id) &&
    id > 0 &&
    id <= 0xffffffff &&
    (action === 'done' ||
      action === 'store' ||
      action === 'show' ||
      action === 'cancel' ||
      action === 'refresh')
    ? { type: 'clipboard.files', id, action }
    : null
}
type FileOutcome = { failure?: RemoteTransferFailure; savedCount?: number }
export type FileStatus = FileOutcome & {
  type: 'clipboard.files'
  id: number
  status: 'ready' | 'done' | 'stored' | 'dropped' | 'folder' | 'failed'
  token?: string
}
export type PageFileRequest =
  | { op: 'inspect'; hostId: string; paste?: boolean }
  | { op: 'cancel'; token: string }
  | { op: 'retry'; token: string }
  | ({ op: 'settle'; token: string; success: boolean | null } & FileOutcome)
  | {
      op: 'transfer'
      token: string
      hostId: string
      source?: string
      drop?: boolean
      offer: FileOffer
      expected?: number | null
    }
export type FileSelection = { offer: FileOffer; source: string }
export type FileResult =
  | FileSelection
  | { failure: RemoteTransferFailure; updated?: FileSelection }
  | 'folder'
  | 'pasteAgain'
  | 'downloaded'
  | 'done'
  | 'failed'
  | 'cancelled'
  | null
export type FileProgress = (retry: 'connection_lost' | 'unreachable' | null) => void
export type PageFileCall = (
  request: PageFileRequest,
  drop?: unknown[],
  progress?: FileProgress,
) => Promise<FileResult>
export interface ClipFileHandler {
  readonly activeBatch?: boolean
  offered(offer: FileOffer, id: number, paste: boolean): void
  want(id: number): void
  cancel(id: number): void
}
