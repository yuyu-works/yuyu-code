import type { PushFileDone } from './file-transfer'
import { basename, dirname } from 'node:path'
import { lstat } from 'node:fs/promises'
import { matchesVersion, type FileGrant, type FileVersion } from '@shared/remote-desktop-files'

// Grants live on the host. Only an opaque per-device ticket crosses the network.
const grants = new Map<string, FileGrant>()
export function grantFiles(device: string, grant: FileGrant): () => void {
  const key = device + ':' + grant.token
  grants.set(key, grant)
  return () => {
    if (grants.get(key) === grant) grants.delete(key)
  }
}
export function resolveFiles(
  device: string,
  meta: Record<string, unknown>,
): Record<string, unknown> | null {
  const upload = meta.op === 'push-file'
  const target = upload ? meta.targetDir : meta.path
  if (typeof target !== 'string' || !target.startsWith('rd-clip:')) return meta
  const match = /^rd-clip:([0-9a-f]{32}):(\d{1,3})$/.exec(target)
  if (!match || (!upload && meta.op !== 'pull-file' && meta.op !== 'hash-file')) return null
  const grant = grants.get(device + ':' + match[1])
  const path = grant?.paths[Number(match[2])]
  if (!grant || !path || grant.direction !== (upload ? 'upload' : 'download')) return null
  if (upload && meta.filename !== basename(path)) return null
  return upload
    ? { ...meta, projectPath: undefined, targetDir: dirname(path), overwrite: 'rename' }
    : { ...meta, projectPath: undefined, path, expected: grant.versions?.[Number(match[2])] }
}

export function clipboardPath(path: unknown): boolean {
  return typeof path === 'string' && path.startsWith('rd-clip:')
}

export function isClipboardRequest(meta: Record<string, unknown> | undefined): boolean {
  return clipboardPath(meta?.op === 'push-file' ? meta.targetDir : meta?.path)
}

export async function fileStillSelected(meta: Record<string, unknown>): Promise<boolean> {
  if (!meta.expected || meta.op === 'push-file') return true
  const info = await lstat(String(meta.path)).catch(() => null)
  return !!info && info.isFile() && matchesVersion(info, meta.expected as FileVersion)
}

export const FILE_CHANGED = {
  code: 'forbidden',
  message: 'The selected file changed',
  data: { reason: 'changed' },
} as const

export type UploadReceipt = Omit<PushFileDone, 'savedPath'> & { savedPath?: string }

export function receipt(
  meta: Record<string, unknown> | undefined,
  done: PushFileDone,
): UploadReceipt {
  if (!isClipboardRequest(meta)) return done
  const { savedName, bytesWritten, sha256 } = done
  return { done: true, savedName, bytesWritten, sha256 }
}
