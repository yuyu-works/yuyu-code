// The letter on New session's composer: in the pet's mouth, or there by itself while the pet is
// hidden or has no room. Unlike the pet it is a button, for the keyboard and for screen readers.
import {
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type CSSProperties,
  type RefObject,
} from 'react'
import { MailOpen01Icon, ViewOffSlashIcon } from '@hugeicons/core-free-icons'
import { useTranslation } from 'react-i18next'
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuTrigger,
} from '@renderer/components/ui/context-menu'
import { undoToast } from '@renderer/components/ui/toast'
import { Tooltip, TooltipContent, TooltipTrigger } from '@renderer/components/ui/tooltip'
import { quietPage, watchPage } from '@renderer/features/bots/yuyu/seen'
import { MenuGlyph } from '@renderer/features/shell/glyph'
import { subscribeWindowBlurred } from '@renderer/lib/page-visibility'
import {
  loadLetter,
  markLetter,
  openLetter,
  ownLetter,
  useLetterStore,
} from '@renderer/stores/letter'
import { usePrefersReducedMotion } from '@renderer/stores/settings'
import { cellSize, watchScale, type PetPlace } from '../pet/place'
import postUrl from '../../../assets/letter/post.png'
import { useLetter } from './use-letter'
import './post.css'

/** The envelope's cells, and where it is from the pet's picture: against its mouth. */
const CELLS = { width: 15, height: 11 }
const HELD = { left: -13, top: 17 }
/** Without the pet it stands on the composer's edge, as far from the corner as the pet would. */
const INSET = 24
const BEAT_MS = 550

export function PetLetter({
  place,
  aboard,
}: {
  place: PetPlace | null
  aboard?: (element: HTMLButtonElement | null) => void
}) {
  const { t } = useTranslation(['yuyu', 'common'])
  const letter = useLetter()
  const wanted = useLetterStore((s) => {
    const state = ownLetter(s)
    return !state?.hidden && (state?.letter?.status === 'available' || !state?.read)
  })
  const away = useLetterStore((s) => s.open !== null)
  const scale = useSyncExternalStore(watchScale, () => window.devicePixelRatio)
  const [menuOpen, setMenuOpen] = useState(false)
  const post = useRef<HTMLImageElement>(null)
  const paper = useRef<SVGSVGElement>(null)
  const picture = aboard ? paper : post
  const here = letter !== null && wanted
  useBeat(picture, here && !away && !aboard)

  useEffect(() => {
    const ask = () => void loadLetter(null, null)
    ask()
    return subscribeWindowBlurred((blurred) => {
      if (!blurred) ask()
    })
  }, [])
  useEffect(() => {
    if (!here) return
    // Ready before it is asked for, so that the envelope leaves with the click.
    const timer = setTimeout(() => void import('./letter-stage').catch(() => {}), 1500)
    return () => clearTimeout(timer)
  }, [here])

  if (!letter || !here) return null
  const cell = place?.cell ?? cellSize(scale)
  const left = aboard
    ? -80 - CELLS.width * cell
    : place
      ? place.left + HELD.left * cell
      : -INSET - CELLS.width * cell
  const top = place && !aboard ? place.top + HELD.top * cell : -CELLS.height * cell
  const open = () => openLetter(true, picture.current?.getBoundingClientRect() ?? null, !!aboard)
  const draw = () => void import('./art').then(({ readyArt }) => readyArt()).catch(() => {})
  const hide = () => {
    markLetter(letter.id, 'hidden')
    undoToast(
      {
        title: t('letter.post.hidden'),
        ...(place && { description: t('letter.post.hiddenHint') }),
      },
      { label: t('common:actions.undo'), onClick: () => markLetter(letter.id, 'shown') },
      { icon: ViewOffSlashIcon },
    )
  }
  return (
    <div className="kettu-letter-seat" data-away={away ? '' : undefined}>
      <ContextMenu open={menuOpen} onOpenChange={setMenuOpen}>
        <Tooltip disabled={menuOpen}>
          <TooltipTrigger
            ref={aboard}
            render={<ContextMenuTrigger render={<button type="button" />} />}
            className="kettu-letter-post focus-ring"
            data-letter-home=""
            aria-label={t('letter.post.label')}
            style={
              {
                '--cell': `${cell}px`,
                left,
                top,
                transformOrigin: aboard ? 'bottom right' : undefined,
              } as CSSProperties
            }
            onPointerEnter={draw}
            onFocus={draw}
            onClick={open}
          >
            {aboard ? (
              <svg ref={paper} viewBox="0 0 30 22" aria-hidden>
                <rect x=".5" y=".5" width="29" height="21" fill="var(--letter-paper-foot)" />
                <path d="M.5 21.5 15 9l14.5 12.5Z" fill="var(--letter-paper)" />
                <path d="M.5 21.5 15 9l14.5 12.5" fill="none" stroke="var(--letter-line)" />
                <path d="M.5.5H29.5L15 14Z" fill="var(--letter-paper)" />
                <path
                  d="M.5.5H29.5V21.5H.5Z M.5.5 15 14 29.5.5"
                  fill="none"
                  stroke="var(--letter-gilt)"
                  strokeOpacity=".55"
                  strokeWidth=".85"
                  strokeLinejoin="round"
                />
                <path d="M11.5 13 15 9.5 18.5 13 15 16.5Z" fill="var(--brand-boat-sail)" />
                <path d="M15 16.5V9.5l3.5 3.5Z" fill="var(--brand-boat-back)" />
              </svg>
            ) : (
              <img ref={post} src={postUrl} alt="" draggable={false} />
            )}
          </TooltipTrigger>
          <TooltipContent>{t('letter.post.label')}</TooltipContent>
        </Tooltip>
        <ContextMenuContent>
          <ContextMenuItem onClick={open}>
            <MenuGlyph icon={MailOpen01Icon} />
            {t('letter.post.open')}
          </ContextMenuItem>
          <ContextMenuItem onClick={hide}>
            <MenuGlyph icon={ViewOffSlashIcon} />
            {t('letter.post.hide')}
          </ContextMenuItem>
        </ContextMenuContent>
      </ContextMenu>
    </div>
  )
}

/** Bobs in steps, as the pet's own frames do, on one slow timer while someone can see it. */
function useBeat(post: RefObject<Element | null>, on: boolean) {
  const still = usePrefersReducedMotion()
  useEffect(() => {
    if (!on || still) {
      post.current?.parentElement?.removeAttribute('data-beat')
      return
    }
    let timer: ReturnType<typeof setInterval> | undefined
    let beat = 0
    const follow = (quiet: boolean) => {
      clearInterval(timer)
      if (quiet) return
      timer = setInterval(() => {
        beat = (beat + 1) % 4
        if (post.current) post.current.parentElement!.dataset.beat = String(beat)
      }, BEAT_MS)
    }
    follow(quietPage())
    const stop = watchPage(follow)
    return () => {
      clearInterval(timer)
      stop()
    }
  }, [post, on, still])
}
