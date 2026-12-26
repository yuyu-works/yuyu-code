import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  AVATAR_SOURCE_MAX_CHARS,
  AvatarDrawings,
  DRAW_LIMIT_MS,
  IDLE_MS,
  OPEN_LIMIT_MS,
  REFUSED_MS,
  type DrawingPage,
} from './avatar-drawings'

const source = (inner: string): string =>
  `data:image/svg+xml;base64,${Buffer.from(
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 8 8">${inner}</svg>`,
  ).toString('base64')}`
const SMALL = source('<circle cx="4" cy="4" r="3"/>')
const OTHER = source('<rect width="8" height="8"/>')
const SLOW = source('<path d="M0 0h8v8z"/>')
const PNG = 'data:image/png;base64,AAAA'

let pages: (DrawingPage & { drawn: string[]; closed: boolean })[]
let ready: () => Promise<unknown>
let draw: (source: string) => Promise<string | null>
let drawings: AvatarDrawings
const warn = vi.fn()

beforeEach(() => {
  vi.useFakeTimers()
  warn.mockClear()
  pages = []
  ready = () => Promise.resolve()
  draw = (asked) => (asked === SLOW ? new Promise(() => {}) : Promise.resolve(PNG))
  drawings = new AvatarDrawings(() => {
    const page = {
      drawn: [] as string[],
      closed: false,
      ready: ready(),
      draw: (asked: string) => {
        page.drawn.push(asked)
        return draw(asked)
      },
      close: () => {
        page.closed = true
      },
    }
    pages.push(page)
    return page
  }, warn)
})

afterEach(() => vi.useRealTimers())

describe('AvatarDrawings', () => {
  it('draws small images in one page, each once, and closes it when idle', async () => {
    expect(await Promise.all([SMALL, SMALL, OTHER].map((s) => drawings.draw(s)))).toEqual([
      PNG,
      PNG,
      PNG,
    ])
    expect(await drawings.draw(SMALL)).toBe(PNG)
    expect(pages.map((page) => page.drawn)).toEqual([[SMALL, OTHER]])
    expect(pages[0]!.closed).toBe(false)
    await vi.advanceTimersByTimeAsync(IDLE_MS)
    expect(pages[0]!.closed).toBe(true)
  })

  it('ends a drawing at its limit and draws the next one in another page', async () => {
    const slow = drawings.draw(SLOW)
    const next = drawings.draw(SMALL)
    await vi.advanceTimersByTimeAsync(DRAW_LIMIT_MS - 1)
    expect(pages[0]!.closed).toBe(false)
    await vi.advanceTimersByTimeAsync(1)
    expect(pages[0]!.closed).toBe(true)
    expect(await slow).toBeNull()
    expect(await next).toBe(PNG)
    expect(pages.map((page) => page.drawn)).toEqual([[SLOW], [SMALL]])
    expect(warn).toHaveBeenCalledOnce()

    // It is not started again right away, only once the refusal ends.
    expect(await drawings.draw(SLOW)).toBeNull()
    expect(pages).toHaveLength(2)
    await vi.advanceTimersByTimeAsync(REFUSED_MS)
    draw = () => Promise.resolve(PNG)
    expect(await drawings.draw(SLOW)).toBe(PNG)
  })

  it('holds a page that does not open against no avatar', async () => {
    ready = () => new Promise(() => {})
    const first = drawings.draw(SMALL)
    await vi.advanceTimersByTimeAsync(OPEN_LIMIT_MS)
    expect(await first).toBeNull()
    expect(pages[0]!.closed).toBe(true)
    ready = () => Promise.resolve()
    expect(await drawings.draw(SMALL)).toBe(PNG)
  })

  it('opens no page for what is not an avatar SVG, and passes on nothing but a PNG', async () => {
    for (const refused of [
      PNG,
      'https://example.com/a.svg',
      source('<script>1</script>'),
      SMALL + 'A'.repeat(AVATAR_SOURCE_MAX_CHARS),
    ]) {
      expect(await drawings.draw(refused)).toBeNull()
    }
    expect(pages).toHaveLength(0)
    draw = () => Promise.resolve('data:text/html,x')
    expect(await drawings.draw(SMALL)).toBeNull()
  })
})
