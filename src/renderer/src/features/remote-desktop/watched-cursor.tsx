import { Touch03Icon } from '@hugeicons/core-free-icons'
import type { RemoteDesktopCursorShape } from '@shared/remote-desktop'
import { Icon } from '@renderer/components/affect/app-shell'
import type { WatchedCursor } from './desktop-cursor'

export function ViewerCursor({ cursor }: { cursor: WatchedCursor }) {
  const { picture, transform, shape } = cursor
  return (
    <span className="k-rd-cursor" style={{ transform }} aria-hidden>
      {picture ? (
        <img
          alt=""
          width={picture.width}
          height={picture.height}
          src={`data:image/png;base64,${picture.png}`}
          draggable={false}
        />
      ) : (
        <CursorGlyph shape={shape} />
      )}
    </span>
  )
}

function CursorGlyph({ shape }: { shape: RemoteDesktopCursorShape }) {
  if (shape === 'pointingHand') return <Icon icon={Touch03Icon} size={20} />
  if (shape === 'ibeam') {
    return (
      <svg width="14" height="20" viewBox="0 0 14 20" fill="none" aria-hidden>
        <path
          d="M4 2H10M4 18H10M7 2V18"
          stroke="currentColor"
          strokeWidth="1.6"
          strokeLinecap="round"
        />
      </svg>
    )
  }
  if (shape === 'crosshair') {
    return (
      <svg width="18" height="18" viewBox="0 0 18 18" fill="none" aria-hidden>
        <path d="M9 2V16M2 9H16" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
      </svg>
    )
  }
  if (shape === 'resizeHorizontal') {
    return (
      <svg width="20" height="14" viewBox="0 0 20 14" fill="none" aria-hidden>
        <path
          d="M2 7H18M5 4L2 7L5 10M15 4L18 7L15 10"
          stroke="currentColor"
          strokeWidth="1.5"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      </svg>
    )
  }
  if (shape === 'resizeVertical') {
    return (
      <svg width="14" height="20" viewBox="0 0 14 20" fill="none" aria-hidden>
        <path
          d="M7 2V18M4 5L7 2L10 5M4 15L7 18L10 15"
          stroke="currentColor"
          strokeWidth="1.5"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      </svg>
    )
  }
  return (
    <svg width="18" height="22" viewBox="0 0 18 22" fill="none" aria-hidden>
      <path
        d="M2 2L15.5 11.4L9.2 12.6L6.4 18.6L2 2Z"
        fill="var(--bg-surface)"
        stroke="currentColor"
        strokeWidth="1.5"
        strokeLinejoin="round"
      />
    </svg>
  )
}
