import { useEffect, useState, type CSSProperties, type ReactNode } from 'react'
import { ImageNotFound01Icon } from '@hugeicons/core-free-icons'
import type { PageMedia } from '@shared/plugin-pages'
import { cn } from '@renderer/lib/utils'
import { Glyph } from '@renderer/features/shell/glyph'
import { usePage } from './page-context'

/** The image a reference stands for, once the host gives it; null while it has none. */
function useMediaUrl(ref: string | undefined): string | null | undefined {
  const page = usePage()
  const [url, setUrl] = useState<{ ref: string; url: string | null } | null>(null)
  useEffect(() => {
    if (!ref) return
    let live = true
    void page.mediaUrl(ref).then((found) => {
      if (live) setUrl({ ref, url: found })
    })
    return () => {
      live = false
    }
  }, [ref, page])
  if (!ref) return null
  return url?.ref === ref ? url.url : undefined
}

/**
 * An image at its own ratio: a placeholder of that shape until the host gives it, which stays a
 * placeholder when the host has none to give. The placeholder never takes a picture from the page.
 */
export function MediaThumb({
  media,
  className,
  style,
  fit = 'cover',
  missing,
  children,
}: {
  media: Pick<PageMedia, 'ref' | 'width' | 'height' | 'alt'>
  className?: string
  style?: CSSProperties
  fit?: 'cover' | 'contain'
  /** What the placeholder says when the image cannot be had; null for its icon alone. */
  missing?: ReactNode
  children?: ReactNode
}) {
  const url = useMediaUrl(media.ref)
  return (
    <span
      className={cn('kpp-thumb', className)}
      data-loading={url === undefined || undefined}
      style={{ aspectRatio: `${media.width} / ${media.height}`, ...style }}
    >
      {url ? (
        <img src={url} alt={media.alt ?? ''} draggable={false} data-fit={fit} />
      ) : url === null && missing !== undefined ? (
        <span className="kpp-thumb__missing">
          <Glyph icon={ImageNotFound01Icon} size={16} />
          {missing}
        </span>
      ) : null}
      {children}
    </span>
  )
}
