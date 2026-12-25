// Simulates atomic write failures for named file paths in tests now that atomic-write uses
// randomized temporary filenames instead of `<file>.tmp`.

import path from 'node:path'
import { vi, type MockInstance } from 'vitest'
import * as atomicWrite from '../atomic-write'

const blocked = new Set<string>()
let replaceSpy: MockInstance<typeof atomicWrite.replaceFile> | null = null
let tempSpy: MockInstance<typeof atomicWrite.writeTemporary> | null = null

const realReplace = atomicWrite.replaceFile
const realTemp = atomicWrite.writeTemporary

function keyOf(file: string): string {
  return path.resolve(file)
}

function blockedError(file: string): NodeJS.ErrnoException {
  return Object.assign(new Error(`EIO: blocked write to ${file}`), { code: 'EIO' })
}

function ensureSpies(): void {
  if (!replaceSpy) {
    replaceSpy = vi
      .spyOn(atomicWrite, 'replaceFile')
      .mockImplementation((file, contents, rename, mode) => {
        if (blocked.has(keyOf(file))) return Promise.reject(blockedError(file))
        return realReplace(file, contents, rename, mode)
      })
  }
  if (!tempSpy) {
    tempSpy = vi.spyOn(atomicWrite, 'writeTemporary').mockImplementation((file, contents, mode) => {
      if (blocked.has(keyOf(file))) return Promise.reject(blockedError(file))
      return realTemp(file, contents, mode)
    })
  }
}

/** Causes atomic writes to `files` to fail with EIO until the returned function is called. */
export function blockFileWrites(...files: string[]): () => void {
  ensureSpies()
  const keys = files.map(keyOf)
  for (const key of keys) blocked.add(key)
  return () => {
    for (const key of keys) blocked.delete(key)
  }
}

/** Releases all blocked file paths and restores atomic-write spies. */
export function clearBlockedFileWrites(): void {
  blocked.clear()
  replaceSpy?.mockRestore()
  replaceSpy = null
  tempSpy?.mockRestore()
  tempSpy = null
}
