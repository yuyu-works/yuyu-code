// Draws a Bot avatar's SVG once, outside the app's own page, and hands back a PNG. A drawing has a
// time limit: one that takes longer loses its page, which ends the work, and the avatar shows the
// default figure instead.

import { createHash } from 'node:crypto'
import { AVATAR_PACK_MAX_IMAGE_BASE64_CHARS, validateAvatarSvg } from '@shared/avatar-packs'

/** The page drawings are made in, which `close` ends whatever it is doing. */
export interface DrawingPage {
  /** Settles once the page can draw. */
  ready: Promise<unknown>
  /** The drawing as a PNG `data:` URL; null for a source the page cannot read. */
  draw(source: string): Promise<string | null>
  close(): void
}

const SVG_PREFIX = 'data:image/svg+xml;base64,'
const PNG_PREFIX = 'data:image/png;base64,'
export const AVATAR_SOURCE_MAX_CHARS = SVG_PREFIX.length + AVATAR_PACK_MAX_IMAGE_BASE64_CHARS

/** How long one avatar may take to draw. */
export const DRAW_LIMIT_MS = 2_000
/** How long the page may take to open, which is not the avatar's doing. */
export const OPEN_LIMIT_MS = 10_000
/** How long the page stays open for the next drawing. */
export const IDLE_MS = 2_000
/** How long an avatar that could not be drawn is not tried again. */
export const REFUSED_MS = 5 * 60_000
const KEPT = 300

interface Kept {
  picture: string | null
  /** When a refusal ends; a picture stays. */
  until: number
}

class LimitError extends Error {}

async function within<T>(work: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new LimitError(`took longer than ${ms} ms`)), ms)
  })
  try {
    return await Promise.race([work, late])
  } finally {
    clearTimeout(timer)
  }
}

export class AvatarDrawings {
  private readonly kept = new Map<string, Kept>()
  private readonly drawing = new Map<string, Promise<string | null>>()
  private page: DrawingPage | null = null
  private idle: ReturnType<typeof setTimeout> | undefined
  private queue: Promise<unknown> = Promise.resolve()

  constructor(
    private readonly open: () => DrawingPage,
    private readonly warn: (message: string) => void,
  ) {}

  /** The SVG `data:` URL as a PNG one; null when it is none, or could not be drawn in time. */
  async draw(source: string): Promise<string | null> {
    if (source.length > AVATAR_SOURCE_MAX_CHARS || !source.startsWith(SVG_PREFIX)) return null
    if (validateAvatarSvg(Buffer.from(source.slice(SVG_PREFIX.length), 'base64')) !== null) {
      return null
    }
    const key = createHash('sha256').update(source).digest('hex')
    const kept = this.kept.get(key)
    if (kept && kept.until > Date.now()) return kept.picture
    let drawing = this.drawing.get(key)
    if (!drawing) {
      // One at a time, so a drawing's limit counts no other's work.
      drawing = this.queue
        .then(() => this.drawNext(source, key))
        .finally(() => this.drawing.delete(key))
      this.queue = drawing
      this.drawing.set(key, drawing)
    }
    return drawing
  }

  private async drawNext(source: string, key: string): Promise<string | null> {
    clearTimeout(this.idle)
    let opened = false
    try {
      const page = (this.page ??= this.open())
      await within(page.ready, OPEN_LIMIT_MS)
      opened = true
      const drawn = await within(page.draw(source), DRAW_LIMIT_MS)
      const picture = drawn?.startsWith(PNG_PREFIX) ? drawn : null
      this.keep(key, picture)
      this.idle = setTimeout(() => this.close(), IDLE_MS)
      return picture
    } catch (error) {
      // The page may still be at work, so the next drawing gets another one.
      this.close()
      if (opened && error instanceof LimitError) this.keep(key, null)
      this.warn(`An avatar was not drawn: ${(error as Error).message}`)
      return null
    }
  }

  private keep(key: string, picture: string | null): void {
    this.kept.delete(key)
    this.kept.set(key, { picture, until: picture ? Infinity : Date.now() + REFUSED_MS })
    if (this.kept.size > KEPT) this.kept.delete(this.kept.keys().next().value!)
  }

  private close(): void {
    clearTimeout(this.idle)
    const page = this.page
    this.page = null
    page?.close()
  }
}
