import { randomBytes } from 'node:crypto'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

// Leave room for the trailing NUL in macOS's 104-byte sun_path.
const MAX_UNIX_SOCKET_PATH_BYTES = 100

/** A fresh Unix socket or Windows named pipe for one plugin launch. */
export function allocateNativePluginDataSocketPath(
  options: { platform?: NodeJS.Platform; socketDir?: string } = {},
): string {
  const platform = options.platform ?? process.platform
  const suffix = randomBytes(12).toString('hex')
  if (platform === 'win32') {
    return `\\\\.\\pipe\\kettu-np-${suffix}`
  }
  const fileName = `knp-${suffix.slice(0, 16)}.sock`
  if (options.socketDir) {
    const candidate = join(options.socketDir, fileName)
    if (Buffer.byteLength(candidate, 'utf8') <= MAX_UNIX_SOCKET_PATH_BYTES) {
      return candidate
    }
  }
  const fallback = join(tmpdir(), fileName)
  if (Buffer.byteLength(fallback, 'utf8') <= MAX_UNIX_SOCKET_PATH_BYTES) {
    return fallback
  }
  return join('/tmp', fileName)
}
