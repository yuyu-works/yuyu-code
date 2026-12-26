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
  const plain = `${url} ${fallback}`
  return CSS.supports('cursor', plain) ? plain : keyword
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

  receive(value: CursorState, images: boolean): CursorState | undefined {
    const next = cursorState(value, images)
    if (!next) return
    this.state = next
    this.paint()
    return this.state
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
