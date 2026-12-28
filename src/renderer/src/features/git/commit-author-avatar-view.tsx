import { memo, useMemo } from 'react'
import { AvatarPicture } from '@renderer/components/avatar-picture'
import { cn } from '@renderer/lib/utils'
import {
  extractAuthorInitials,
  pickAuthorPalette,
  useCommitAuthorAvatar,
  type UseCommitAuthorAvatarOptions,
} from './commit-author-avatar'

export interface CommitAuthorAvatarProps extends UseCommitAuthorAvatarOptions {
  name: string
  email: string
  size?: 18 | 20
  className?: string
}

export const CommitAuthorAvatar = memo(function CommitAuthorAvatar({
  name,
  email,
  size = 18,
  projectPath,
  commitOid,
  onRemote,
  isGitHubRepo,
  active = true,
  className,
}: CommitAuthorAvatarProps) {
  const picture = useCommitAuthorAvatar(email, {
    projectPath,
    commitOid,
    onRemote,
    isGitHubRepo,
    active,
  })
  const initials = useMemo(() => extractAuthorInitials(name, email), [name, email])
  const palette = useMemo(() => pickAuthorPalette(name, email), [name, email])
  const state = picture ? 'image' : picture === null ? 'initials' : 'loading'
  return (
    <span
      aria-hidden="true"
      data-author-avatar=""
      data-avatar-state={state}
      className={cn(
        'relative inline-flex shrink-0 items-center justify-center overflow-hidden rounded-full select-none after:pointer-events-none after:absolute after:inset-0 after:rounded-full after:ring-1 after:ring-inset after:ring-border-subtle',
        size === 20
          ? 'size-5 text-[calc(10px*var(--ui-scale))]'
          : 'size-4.5 text-[calc(9px*var(--ui-scale))]',
        picture && 'bg-subtle',
        className,
      )}
      style={
        state === 'initials'
          ? { backgroundColor: palette.backgroundColor, color: palette.color }
          : undefined
      }
    >
      <AvatarPicture picture={picture}>
        <span className="leading-none font-semibold">{initials}</span>
      </AvatarPicture>
    </span>
  )
})
