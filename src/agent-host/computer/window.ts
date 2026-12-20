import { spawn } from 'node:child_process'
import type { ComputerFrame } from '@shared/computer-use'
import {
  COMPUTER_LIVE_MAX_FRAME_BYTES,
  COMPUTER_LIVE_MAX_SIDE,
  isComputerLiveReason,
  type ComputerLiveReason,
} from '@shared/remote/computer-live'
import type { LiveWindowTarget } from './service'

export interface WindowImage {
  jpeg: Uint8Array
  width: number
  height: number
  scale: number
}
export type CaptureWindow = (
  target: LiveWindowTarget,
  bounds: ComputerFrame['bounds'],
  signal: AbortSignal,
) => Promise<WindowImage | ComputerLiveReason>

// Read the dimensions from the JPEG itself before forwarding the helper's output.
function dimensionsMatch(bytes: Buffer, width: number, height: number): boolean {
  if (
    bytes.length < 12 ||
    bytes.readUInt16BE(0) !== 0xffd8 ||
    bytes.readUInt16BE(bytes.length - 2) !== 0xffd9
  )
    return false
  for (let at = 2; at + 9 < bytes.length;) {
    if (bytes[at] !== 0xff) return false
    const marker = bytes[at + 1]
    const size = bytes.readUInt16BE(at + 2)
    if (size < 2 || at + 2 + size > bytes.length) return false
    if (marker === 0xc0 || marker === 0xc2) {
      return (
        size >= 8 && bytes.readUInt16BE(at + 5) === height && bytes.readUInt16BE(at + 7) === width
      )
    }
    at += size + 2
  }
  return false
}

export function imageOf(value: unknown): WindowImage | ComputerLiveReason {
  if (!value || typeof value !== 'object') return 'capture_failed'
  const { width, height, scale, jpeg, reason } = value as Record<string, unknown>
  if (isComputerLiveReason(reason)) return reason
  if (
    typeof jpeg !== 'string' ||
    typeof width !== 'number' ||
    typeof height !== 'number' ||
    typeof scale !== 'number' ||
    !Number.isFinite(scale) ||
    scale <= 0 ||
    !Number.isInteger(width) ||
    !Number.isInteger(height) ||
    width <= 0 ||
    height <= 0 ||
    width > COMPUTER_LIVE_MAX_SIDE ||
    height > COMPUTER_LIVE_MAX_SIDE
  )
    return 'capture_failed'
  if (jpeg.length > (COMPUTER_LIVE_MAX_FRAME_BYTES * 4) / 3) return 'frame_too_large'
  const bytes = Buffer.from(jpeg, 'base64')
  if (!dimensionsMatch(bytes, width, height)) return 'capture_failed'
  return { width, height, scale, jpeg: bytes }
}

// The helper never receives window names, user data or image bytes on the command line.
function invoke(path: string, input: object, signal: AbortSignal): Promise<unknown> {
  return new Promise((resolve) => {
    if (signal.aborted) return resolve(null)
    const child = spawn(path, [], {
      stdio: ['pipe', 'pipe', 'ignore'],
      signal,
      timeout: 4000,
      killSignal: 'SIGKILL',
    })
    const chunks: Buffer[] = []
    let length = 0
    child.stdout.on('data', (part: Buffer) => {
      length += part.length
      if (length > (COMPUTER_LIVE_MAX_FRAME_BYTES * 4) / 3 + 1024) child.kill('SIGKILL')
      else chunks.push(part)
    })
    // Abort emits error before close. Keep the agent paused until the child has exited.
    let failure: ComputerLiveReason | undefined
    child.on('error', (err: NodeJS.ErrnoException) => {
      failure = err.code === 'ENOENT' ? 'capture_unsupported' : 'capture_failed'
    })
    child.stdin.on('error', () => child.kill())
    child.once('close', (code) => {
      if (failure) return resolve({ reason: failure })
      if (code !== 0 || signal.aborted) return resolve(null)
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')))
      } catch {
        resolve(null)
      }
    })
    child.stdin.end(JSON.stringify(input))
  })
}

export function windowCapture(path: string): CaptureWindow {
  return async ({ pid, windowId, appId, since }, bounds, signal) => {
    if (process.platform !== 'darwin') return 'capture_unsupported'
    return imageOf(
      await invoke(path, { op: 'capture', pid, windowId, appId, since, bounds }, signal),
    )
  }
}

export type WindowInput = { op: 'click'; x: number; y: number } | { op: 'type'; text: string }
export type SendWindowInput = (
  target: LiveWindowTarget,
  bounds: ComputerFrame['bounds'],
  scale: number,
  input: WindowInput,
  signal: AbortSignal,
) => Promise<ComputerLiveReason | null>

export function windowInput(path: string): SendWindowInput {
  return async ({ pid, windowId, appId, since }, bounds, scale, input, signal) => {
    if (process.platform !== 'darwin') return 'input_unsupported'
    const value = await invoke(
      path,
      { pid, windowId, appId, since, bounds, scale, ...input },
      signal,
    )
    if (value && typeof value === 'object') {
      if ('ok' in value && value.ok === true) return null
      if ('reason' in value && isComputerLiveReason(value.reason)) return value.reason
    }
    return 'input_unsupported'
  }
}

// A hidden window may be on a different Space. Only a positive accessibility
// observation of the same window is enough to call it minimized.
export function windowVisibility(path: string) {
  return async (
    { pid, windowId, appId, since }: LiveWindowTarget,
    bounds: ComputerFrame['bounds'],
    signal: AbortSignal,
  ): Promise<ComputerLiveReason> => {
    if (process.platform !== 'darwin') return 'not_visible'
    const value = await invoke(
      path,
      { op: 'visibility', pid, windowId, appId, since, bounds },
      signal,
    )
    if (
      value &&
      typeof value === 'object' &&
      'reason' in value &&
      (value.reason === 'minimized' ||
        value.reason === 'locked' ||
        value.reason === 'screen_recording')
    )
      return value.reason
    return 'not_visible'
  }
}
