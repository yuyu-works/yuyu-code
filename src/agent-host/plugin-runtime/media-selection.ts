import { constants } from 'node:fs'
import { lstat, open, realpath } from 'node:fs/promises'
import { isAbsolute, resolve } from 'node:path'
import { PluginCallError } from '@shared/plugin-host'
import { MEDIA_LIMITS } from '@shared/plugin-media'

export function checkSizes(sizes: readonly number[]): void {
  if (!Array.isArray(sizes) || sizes.length === 0 || sizes.length > MEDIA_LIMITS.items) {
    throw new PluginCallError('too_large', 'Invalid number of images')
  }
  let total = 0
  for (const size of sizes) {
    if (
      !Number.isSafeInteger(size) ||
      size <= 0 ||
      size > MEDIA_LIMITS.fileBytes ||
      (total += size) > MEDIA_LIMITS.batchBytes
    ) {
      throw new PluginCallError('too_large', 'Invalid image size')
    }
  }
}

export type PullImageChunk = (
  index: number,
  offset: number,
  limit: number,
  signal: AbortSignal,
) => Promise<Uint8Array>

export async function readImage(
  size: number,
  index: number,
  pull: PullImageChunk,
  check: () => void,
  signal: AbortSignal,
): Promise<Uint8Array> {
  check()
  const bytes = new Uint8Array(size)
  let offset = 0
  while (offset < size) {
    check()
    const limit = Math.min(size - offset, MEDIA_LIMITS.chunkBytes)
    // A disconnected peer may never settle its read. Stop retaining the partial image now.
    const stopped = Promise.withResolvers<null>()
    const abort = () => stopped.resolve(null)
    signal.addEventListener('abort', abort, { once: true })
    let chunk: Uint8Array | null
    try {
      chunk = await Promise.race([pull(index, offset, limit, signal), stopped.promise])
    } finally {
      signal.removeEventListener('abort', abort)
    }
    check()
    if (!(chunk instanceof Uint8Array) || !chunk.byteLength) {
      throw new PluginCallError('invalid_params', 'Incomplete image')
    }
    if (chunk.byteLength > limit) throw new PluginCallError('too_large', 'Unexpected chunk size')
    bytes.set(chunk, offset)
    offset += chunk.byteLength
  }
  return bytes
}

// Only trusted local picker results reach this function. Never accept a script or peer path.
export async function selectedImages(
  selection: readonly (string | Uint8Array)[],
  check: () => void,
  signal: AbortSignal,
) {
  if (!Array.isArray(selection) || !selection.length || selection.length > MEDIA_LIMITS.items) {
    throw new PluginCallError('too_large', 'Invalid number of images')
  }
  const inputs = []
  for (const item of selection) {
    check()
    if (item instanceof Uint8Array) {
      checkSizes([item.byteLength])
      inputs.push({ size: item.byteLength, read: async () => new Uint8Array(item) })
      continue
    }
    if (typeof item !== 'string' || !isAbsolute(item)) throw new Error('Invalid selection')
    const before = await lstat(item)
    if (!before.isFile()) throw new Error('Expected a regular file')
    const path = await realpath(item)
    const expected = resolve(item)
    if (
      process.platform === 'win32'
        ? path.toLowerCase() !== expected.toLowerCase()
        : path !== expected
    )
      throw new Error('Indirect path')
    inputs.push({
      size: before.size,
      read: async () => {
        check()
        const file = await open(
          path,
          constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0),
        )
        try {
          const stat = await file.stat()
          if (
            !stat.isFile() ||
            stat.dev !== before.dev ||
            stat.ino !== before.ino ||
            stat.size !== before.size
          )
            throw new Error('Selection changed')
          const bytes = await readImage(
            stat.size,
            0,
            async (_, offset, limit) => {
              const chunk = new Uint8Array(limit)
              const { bytesRead } = await file.read(chunk, 0, limit, offset)
              return chunk.subarray(0, bytesRead)
            },
            check,
            signal,
          )
          const after = await file.stat()
          if (after.size !== stat.size || after.mtimeMs !== stat.mtimeMs)
            throw new Error('Selection changed')
          return bytes
        } finally {
          await file.close()
        }
      },
    })
  }
  checkSizes(inputs.map((input) => input.size))
  return inputs
}
