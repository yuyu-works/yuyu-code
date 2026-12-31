import { EventEmitter } from 'node:events'
import { PassThrough } from 'node:stream'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { execFile, spawn } from 'node:child_process'
import { convertToPng } from './clipboard-png'
import { clipboardSequence } from './clipboard-sequence'
import { imageInfo, MAX_IMAGE_BYTES } from '@shared/remote-desktop-clip'

vi.mock('node:child_process', async (importOriginal) => ({
  ...(await importOriginal<typeof import('node:child_process')>()),
  spawn: vi.fn(),
  execFile: vi.fn(),
}))

describe('native clipboard helpers', () => {
  afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllGlobals()
  })
  it('retires a silent counter after 500 ms and ignores its late reply', async () => {
    vi.useFakeTimers()
    vi.stubGlobal('process', Object.create(process, { platform: { value: 'darwin' } }))
    const child = () =>
      Object.assign(new EventEmitter(), {
        stdin: new PassThrough(),
        stdout: new PassThrough(),
        kill: vi.fn(),
      })
    const old = child(),
      next = child()
    vi.mocked(spawn)
      .mockReturnValueOnce(old as never)
      .mockReturnValueOnce(next as never)
    const first = clipboardSequence()
    await vi.advanceTimersByTimeAsync(500)
    expect(old.kill).toHaveBeenCalledOnce()
    expect(await first).toBeNull()
    const pending = clipboardSequence()
    old.stdout.write('31\n')
    next.stdout.write('32\n')
    expect(await pending).toBe(32)
    next.emit('close')
  })
  it('allows a valid JPEG to expand above the wire limit only during PNG conversion', async () => {
    vi.stubGlobal('process', Object.create(process, { platform: { value: 'darwin' } }))
    const bytes = Uint8Array.of(255, 216, 255, 192, 0, 17, 8, 10, 40, 14, 16)
    expect(imageInfo(bytes)).toMatchObject({ width: 3600, height: 2600 })
    const output = Buffer.alloc(MAX_IMAGE_BYTES + 1)
    vi.mocked(execFile).mockImplementation(((
      _file: string,
      _args: string[],
      options: { maxBuffer: number },
      done: (err: unknown, data: Buffer) => void,
    ) => {
      done(
        options.maxBuffer < output.length ? { code: 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER' } : null,
        output,
      )
      return { stdin: new PassThrough() }
    }) as never)
    expect(await convertToPng(bytes)).toBe(output)
    expect(imageInfo(output)).toBe('large')
    bytes[7] = 60
    expect(imageInfo(bytes)).toBe('large')
    await expect(convertToPng(bytes)).rejects.toThrow()
    expect(execFile).toHaveBeenCalledOnce()
  })
})
