import type { ReactNode } from 'react'
import type { AccountProfile } from '@shared/account'
import { useAccountPicture, type Picture } from '@renderer/lib/use-avatar'
import { Skeleton } from './ui/skeleton'

export function AvatarPicture({
  picture,
  children,
  className = 'size-full rounded-full object-cover',
}: {
  picture: Picture
  children?: ReactNode
  className?: string
}) {
  if (picture === null) return children
  if (!picture) return <Skeleton aria-hidden render={<span />} className={className} />
  if (picture.src.startsWith('data:')) {
    return (
      <img key={picture.src} src={picture.src} className={className} alt="" draggable={false} />
    )
  }
  // Hosted account images can be cross-origin and uncacheable. Reuse the decoded pixels
  // without reading them back or issuing another request when a menu opens offline.
  return (
    <canvas
      aria-hidden
      className={className}
      width={192}
      height={192}
      ref={(node) => {
        if (!node) return
        const { naturalWidth: w, naturalHeight: h } = picture
        const side = Math.min(w, h)
        const context = node.getContext('2d')
        if (!context) return
        context.clearRect(0, 0, node.width, node.height)
        context.drawImage(
          picture,
          (w - side) / 2,
          (h - side) / 2,
          side,
          side,
          0,
          0,
          node.width,
          node.height,
        )
      }}
    />
  )
}

export function AccountPicture({
  account,
  children,
  className,
}: {
  account: AccountProfile | null
  children: ReactNode
  className?: string
}) {
  const picture = useAccountPicture(account)
  return (
    <AvatarPicture picture={picture} className={className}>
      {children}
    </AvatarPicture>
  )
}
