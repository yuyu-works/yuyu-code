import { sanitizeInboxFilename } from './remote/inbox'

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
export type FileGrant = { token: string; paths: string[]; direction: 'upload' | 'download' }
export const grantToken = (value: unknown): value is string =>
  typeof value === 'string' && /^[0-9a-f]{32}$/.test(value)
export type FileAction = {
  type: 'clipboard.files'
  id: number
  action: 'done' | 'store' | 'show' | 'cancel'
}
export function parseFileAction(raw: Record<string, unknown>): FileAction | null {
  const { action, id } = raw
  return typeof id === 'number' &&
    Number.isSafeInteger(id) &&
    id > 0 &&
    id <= 0xffffffff &&
    (action === 'done' || action === 'store' || action === 'show' || action === 'cancel')
    ? { type: 'clipboard.files', id, action }
    : null
}
export type FileStatus = {
  type: 'clipboard.files'
  id: number
  status: 'ready' | 'done' | 'stored' | 'dropped' | 'folder' | 'failed'
  token?: string
}
export type PageFileRequest =
  | { op: 'inspect'; hostId: string }
  | { op: 'cancel'; token: string }
  | { op: 'transfer'; token: string; hostId: string; source?: string; offer: FileOffer }
export type FileResult = { offer: FileOffer; source: string } | 'folder' | 'done' | 'failed' | null
export type PageFileCall = (request: PageFileRequest, drop?: unknown[]) => Promise<FileResult>
export interface ClipFileHandler {
  offered(offer: FileOffer, id: number, paste: boolean): void
  want(id: number): void
  cancel(id: number): void
}
