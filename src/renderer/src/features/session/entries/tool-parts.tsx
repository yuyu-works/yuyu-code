// The pieces of a tool call that its row, its waiting card and its settled card share.

import { Alert02Icon } from '@hugeicons/core-free-icons'
import { HugeiconsIcon } from '@hugeicons/react'
import { useTranslation } from 'react-i18next'
import { singleLineCommandPreview } from '@shared/command-preview'
import { markHidden } from '@shared/hidden-text'
import { markHiddenLines } from './approval-text'
import type { ToolContent } from '@shared/thread'
import { Tooltip, TooltipContent, TooltipTrigger } from '@renderer/components/ui/tooltip'
import { basename, dirname } from '@renderer/lib/format'
import { toolText } from '@renderer/lib/host-words'
import { Clamp } from '../clamp'
import { Markdown } from '../markdown'
import { CarriedImage } from '../media/carried-image'
import { CarriedMedia } from '../media/carried-media'
import { EntryIdContext, SessionIdContext } from '../media/grants'
import { LocalMedia } from '../media/local-media'
import { DiffBlock } from './diff-block'
import type { toolLabel } from './helpers'
import { isPathInsideProject } from './raw-params'

/** Paths keep their file name visible: only the folder part truncates. */
export function Target({ label }: { label: ReturnType<typeof toolLabel> }) {
  const target = label.target ?? ''
  const folder = label.kind === 'path' ? dirname(target) : ''
  const text =
    label.kind === 'path' ? (
      <span className="flex min-w-0 font-mono text-xs text-secondary">
        {/* An empty truncating span would put the row's baseline at its bottom edge. */}
        {folder && <span className="truncate">{folder}</span>}
        <span className="shrink-0">{basename(target)}</span>
      </span>
    ) : label.kind === 'command' ? (
      <span className="min-w-0 truncate font-mono text-xs text-secondary">
        {singleLineCommandPreview(target)}
      </span>
    ) : (
      <span className="min-w-0 truncate">{singleLineCommandPreview(target)}</span>
    )
  return (
    <Tooltip>
      <TooltipTrigger render={<span className="flex min-w-0" />}>{text}</TooltipTrigger>
      <TooltipContent className="max-w-[480px] font-mono text-meta break-all whitespace-pre-wrap">
        {target}
      </TooltipContent>
    </Tooltip>
  )
}

/** On the card of a request for access whose computer sent no list of it. */
export function UnlistedAccess() {
  const { t } = useTranslation('session')
  return (
    <p className="flex min-w-0 items-start gap-2 rounded-xl bg-warning-tint px-2.75 py-2.25 text-small leading-normal text-primary">
      <HugeiconsIcon
        icon={Alert02Icon}
        size={14}
        strokeWidth={1.9}
        aria-hidden
        className="mt-0.5 shrink-0 text-warning"
      />
      <span className="min-w-0">{t('permission.card.unlisted')}</span>
    </p>
  )
}

/** Warning banner shown when the host truncated a request's input at 64 KiB. */
export function TruncatedInputNotice({ args = false }: { args?: boolean }) {
  const { t } = useTranslation('session')
  return (
    <p
      data-truncated-input=""
      className="flex min-w-0 items-start gap-2 rounded-xl bg-warning-tint px-2.75 py-2.25 text-small leading-normal text-primary"
    >
      <HugeiconsIcon
        icon={Alert02Icon}
        size={14}
        strokeWidth={1.9}
        aria-hidden
        className="mt-0.5 shrink-0 text-warning"
      />
      <span className="min-w-0">
        {t(args ? 'permission.card.truncatedArgs' : 'permission.card.truncated')}
      </span>
    </p>
  )
}

/** Warning banner shown when an approval card contains marked hidden or bidi characters. */
export function HiddenTextNotice() {
  const { t } = useTranslation('session')
  return (
    <p
      data-hidden-text-notice=""
      className="flex min-w-0 items-start gap-2 rounded-xl bg-warning-tint px-2.75 py-2.25 text-small leading-normal text-primary"
    >
      <HugeiconsIcon
        icon={Alert02Icon}
        size={14}
        strokeWidth={1.9}
        aria-hidden
        className="mt-0.5 shrink-0 text-warning"
      />
      <span className="min-w-0">{t('permission.card.hiddenText')}</span>
    </p>
  )
}

/** The tallest an image shows in a tool call's details. */
const MEDIA_IMAGE_HEIGHT = 160

export function ContentBlock({
  sessionId,
  entryId,
  index,
  content,
  projectPath,
  full = false,
  fullKey,
  forceOpenNonce = 0,
  markHiddenText = false,
  scratch = false,
  gateOutsideDiffs = false,
}: {
  sessionId: string
  entryId: string
  /** Its place among the call's content, by which the viewer knows a picture. */
  index: number
  content: ToolContent
  projectPath: string
  full?: boolean
  fullKey?: string
  forceOpenNonce?: number
  markHiddenText?: boolean
  scratch?: boolean
  gateOutsideDiffs?: boolean
}) {
  const { t } = useTranslation('session')
  switch (content.type) {
    case 'markdown':
      return (
        <div data-selectable="" data-search-body="" className="min-w-0">
          <Clamp
            maxHeight={320}
            more={t('tool.showAll')}
            defaultOpen={full}
            resetKey={fullKey}
            contentKey={`${entryId}:${index}:${toolText(content)}`}
            forceOpenNonce={forceOpenNonce}
          >
            <div className="min-w-0">
              <Markdown
                markdown={markHiddenText ? markHiddenLines(toolText(content)) : toolText(content)}
                className="markdown-compact"
              />
            </div>
          </Clamp>
        </div>
      )
    case 'diff':
      return (
        <DiffBlock
          diff={content}
          projectPath={projectPath}
          full={full}
          fullKey={fullKey}
          forceOpenNonce={forceOpenNonce}
          countInFolds={Boolean(
            gateOutsideDiffs && !isPathInsideProject(content.path, projectPath, scratch),
          )}
        />
      )
    case 'ref': {
      if (content.ref.kind === 'image') {
        return (
          <CarriedImage
            sessionId={sessionId}
            entryId={entryId}
            index={index}
            image={content.ref}
            className="max-h-40 max-w-full self-start rounded-lg shadow-card"
          />
        )
      }
      if (content.ref.kind === 'audio' || content.ref.kind === 'video') {
        return (
          <CarriedMedia
            sessionId={sessionId}
            entryId={entryId}
            index={index}
            carried={content.ref}
          />
        )
      }
      const refLabel =
        content.ref.kind === 'link'
          ? content.ref.name || content.ref.uri
          : content.ref.kind === 'unsupported'
            ? content.ref.label
            : content.ref.kind === 'terminal' ||
                content.ref.kind === 'page' ||
                content.ref.kind === 'device' ||
                content.ref.kind === 'plugin'
              ? content.ref.name
              : content.ref.attachment.name
      return (
        <div data-search-body="" className="text-xs text-muted-foreground">
          {markHiddenText ? markHidden(refLabel) : refLabel}
        </div>
      )
    }
  }
}

/** Pictures a tool call made or read, under its details. */
export function ToolMedia({
  sessionId,
  entryId,
  media,
}: {
  sessionId: string
  entryId: string
  media: string[]
}) {
  if (media.length === 0) return null
  return (
    <SessionIdContext value={sessionId}>
      <EntryIdContext value={entryId}>
        <div className="flex flex-col items-start gap-3 empty:hidden">
          {media.map((path) => (
            <LocalMedia key={path} path={path} origin="tool" imageHeight={MEDIA_IMAGE_HEIGHT} />
          ))}
        </div>
      </EntryIdContext>
    </SessionIdContext>
  )
}
