import { basename, dirname } from 'node:path'
import type { FileGrant } from '@shared/remote-desktop-files'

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
    : { ...meta, projectPath: undefined, path }
}
