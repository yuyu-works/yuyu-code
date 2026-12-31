import type { RemoteDesktopCursorShape } from '@shared/remote-desktop'
import {
  cursorState,
  parseCursorImage,
  type CursorImage,
  type CursorState,
} from '@shared/remote-desktop-cursor'

const keywords: Record<RemoteDesktopCursorShape, string> = {
  arrow: 'default',
  ibeam: 'text',
  pointingHand: 'pointer',
  crosshair: 'crosshair',
  resizeHorizontal: 'ew-resize',
  resizeVertical: 'ns-resize',
}

type Picture = NonNullable<ReturnType<typeof parseCursorImage>>
type CursorStyle = Pick<CSSStyleDeclaration, 'cursor'>

function nativeCursor(shape: RemoteDesktopCursorShape, picture?: Picture): string {
  const keyword = keywords[shape]
  if (!picture || typeof CSS === 'undefined' || !CSS.supports) return keyword
  const {
    image: { png, hotX, hotY },
    scale,
  } = picture
  const url = `url("data:image/png;base64,${png}")`
  const fallback = `${hotX} ${hotY}, ${keyword}`
  const scaled = `image-set(${url} ${scale}x) ${fallback}`
  if (CSS.supports('cursor', scaled)) return scaled
  if (scale !== 1) return keyword
  const plain = `${url} ${fallback}`
  return CSS.supports('cursor', plain) ? plain : keyword
}

export interface WatchedCursor extends CursorState {
  picture?: CursorImage
  transform?: string
}

export const hotspots: Record<RemoteDesktopCursorShape, [number, number]> = {
  arrow: [0.5, 0.5],
  pointingHand: [8, 2],
  ibeam: [7, 10],
  crosshair: [9, 9],
  resizeHorizontal: [10, 7],
  resizeVertical: [7, 10],
}

export class DesktopCursor {
  private readonly pictures = new Map<string, Picture>()
  private state: CursorState | undefined
  private style: CursorStyle | undefined
  private shape: RemoteDesktopCursorShape | undefined
  private picture: Picture | undefined

  attach(style: CursorStyle | undefined): void {
    if (this.style === style) return
    if (this.style) this.style.cursor = ''
    this.style = style
    this.shape = undefined
    this.paint()
  }

  add(value: CursorImage, images: boolean): void {
    const parsed = images && parseCursorImage(value)
    if (!parsed || this.pictures.has(parsed.image.id)) return
    this.pictures.set(parsed.image.id, parsed)
    if (this.pictures.size > 64) this.pictures.delete(this.pictures.keys().next().value!)
    this.paint()
  }

  receive(value: CursorState, images: boolean): void {
    const next = cursorState(value, images)
    if (!next) return
    this.state = next
    this.paint()
  }

  watched(previous?: WatchedCursor): WatchedCursor | undefined {
    const state = this.state
    if (!state) return
    const picture = state.image ? this.pictures.get(state.image)?.image : undefined
    if (
      previous &&
      previous.x === state.x &&
      previous.y === state.y &&
      previous.visible === state.visible &&
      previous.shape === state.shape &&
      previous.image === state.image &&
      previous.picture === picture
    )
      return previous
    const [x, y] = hotspots[state.shape]
    return {
      ...state,
      picture,
      transform: `translate(${state.x * 100}%, ${state.y * 100}%) translate(${-(picture?.hotX ?? x)}px, ${-(picture?.hotY ?? y)}px)`,
    }
  }

  /** React owns visibility and artwork. A move alone can go straight to the mounted overlay. */
  move(
    previous: WatchedCursor,
    next: WatchedCursor,
    style?: Pick<CSSStyleDeclaration, 'transform'>,
  ): boolean {
    if (
      !style ||
      // A shape change may still be waiting for React to commit its position.
      (style.transform && style.transform !== previous.transform) ||
      !previous.visible ||
      !next.visible ||
      !next.transform ||
      previous.shape !== next.shape ||
      previous.picture !== next.picture ||
      previous.image !== next.image
    )
      return false
    style.transform = next.transform
    return true
  }

  private paint(): void {
    if (!this.style) return
    const shape = this.state?.shape ?? 'arrow'
    const picture = this.state?.image ? this.pictures.get(this.state.image) : undefined
    if (shape === this.shape && picture === this.picture) return
    this.shape = shape
    this.picture = picture
    this.style.cursor = nativeCursor(shape, picture)
  }
}
