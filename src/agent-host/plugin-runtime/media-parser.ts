import { randomUUID } from 'node:crypto'
import type { HostToMain } from '@shared/host-control'
import { MEDIA_LIMITS, processedImage, type ProcessedImage } from '@shared/plugin-media'

/** Only the desktop parent can supply the isolated decoder. Never fall back to decoding here. */
export class MediaParser {
  private readonly waiting = new Map<string, (image: ProcessedImage | null) => void>()

  constructor(private readonly send: (message: HostToMain) => void) {}

  parse(bytes: Uint8Array, signal: AbortSignal): Promise<ProcessedImage | null> {
    if (signal.aborted || this.waiting.size >= MEDIA_LIMITS.transfers) return Promise.resolve(null)
    const id = randomUUID()
    return new Promise((resolve) => {
      const abort = () => {
        this.finish(id, null)
        try {
          this.send({ type: 'host:plugin-media-cancel', id })
        } catch {
          // The parent may already be gone. The local request has settled.
        }
      }
      const timer = setTimeout(abort, MEDIA_LIMITS.parseMs * MEDIA_LIMITS.transfers + 1000)
      timer.unref?.()
      this.waiting.set(id, (image) => {
        clearTimeout(timer)
        signal.removeEventListener('abort', abort)
        resolve(image)
      })
      signal.addEventListener('abort', abort, { once: true })
      try {
        this.send({ type: 'host:plugin-media-parse', id, bytes })
      } catch {
        this.finish(id, null)
      }
    })
  }

  finish(id: string, image: ProcessedImage | null): void {
    const settle = this.waiting.get(id)
    this.waiting.delete(id)
    settle?.(processedImage(image))
  }
}
