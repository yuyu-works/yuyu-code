// The viewer's Share button and the popover its panel opens in. The button says who can open the
// page once others can. Main holds the accounts and makes every request.

import { useEffect, useRef, useState } from 'react'
import { Alert02Icon, Globe02Icon, LockPasswordIcon, Share08Icon } from '@hugeicons/core-free-icons'
import { CONTACT_EMAIL } from '@shared/yuyu/brand'
import { useTranslation } from 'react-i18next'
import type { ShareAccess } from '@shared/sharing'
import { Icon, Popover } from '@renderer/components/affect/app-shell'
import { Button } from '@renderer/components/affect/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '@renderer/components/ui/tooltip'
import { useSharePanel } from '@renderer/stores/sharing'
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@renderer/components/ui/alert-dialog'
import { artifactSharing } from './artifact-host'
import { ArtifactHostScope } from './artifact-host-scope'
import { SharePanel } from './share-panel'
import { useShare, type ShareProps } from './use-share'
import './viewer.css'

/** An address as people read it: without `https://` and the trailing slash. */
function shortAddress(url: string): string {
  return url.replace(/^https?:\/\//, '').replace(/\/$/, '')
}

interface ShareButtonProps extends ShareProps {
  /** The artifact's title, which Unpublish asks about when a page is taken down. */
  title?: string
  /** Opened from elsewhere, as a card's menu does: the panel alone, where it is put. */
  open?: boolean
  onOpenChange?: (open: boolean) => void
  /** Keep the Share trigger button visible even when `open` is controlled externally. */
  showButton?: boolean
  /** Its icon alone, where the bar has no room for its word. */
  compact?: boolean
  /** Told who else can open the page, null for nobody, where another control says it. */
  onOthers?: (others: SharedWith) => void
}

/** Who besides the user can open a page, at the widest it may stand. */
export type SharedWith = Exclude<ShareAccess, 'private'> | null

/** Publishing happens on the artifact's host, with that host's accounts. */
export function ShareButton(props: ShareButtonProps) {
  // A card can keep its popover mounted after the user changes spaces.
  if (!useSharePanel(artifactSharing(props.id), props.id)) return null
  return (
    <ArtifactHostScope id={props.id}>
      {/* Another artifact in the same viewer starts afresh: nothing typed or said carries over. */}
      <ShareButtonBody key={props.id} {...props} />
    </ArtifactHostScope>
  )
}

function ShareButtonBody({
  open: asked,
  onOpenChange,
  showButton,
  compact = false,
  onOthers,
  ...props
}: ShareButtonProps) {
  const { t } = useTranslation('artifacts')
  const { t: own } = useTranslation('yuyu')
  const [shownHere, setShownHere] = useState(false)
  const open = asked ?? shownHere
  const setOpen = onOpenChange ?? setShownHere
  const [askingPublic, setAskingPublic] = useState(false)
  const [confirming, setConfirming] = useState(false)
  const trigger = useRef<HTMLButtonElement>(null)
  const renderTrigger = showButton ?? asked === undefined
  const share = useShare(props, open, () => setOpen(true))
  const close = (): void => {
    setOpen(false)
    share.closed()
  }
  // A page already online opens to everyone at once, so that is asked first.
  const guardedShare = {
    ...share,
    setAccess: (next: ShareAccess): void => {
      if (share.page && next === 'public' && share.access !== 'public') {
        setOpen(false)
        setAskingPublic(true)
        return
      }
      share.setAccess(next)
    },
  }

  const makePublic = (): void => {
    setAskingPublic(false)
    setOpen(true)
    share.setAccess('public')
  }

  const askUnpublish = (): void => {
    setOpen(false)
    setConfirming(true)
  }

  const unpublish = (): void => {
    setConfirming(false)
    share.stop()
  }

  const takenDown = share.page?.takenDown === true
  // Only who else can open it is worth a word; a private page reads as Share.
  const others =
    !takenDown && (share.page || share.pending) && share.access !== 'private' ? share.access : null
  useEffect(() => onOthers?.(others), [others, onOthers])
  const word = takenDown
    ? own('sharing.takenDown')
    : others
      ? t(`share.access.${others}`)
      : t('share.button')
  // With no room for the word, the icon says it, as on the artifact's card.
  const mark = takenDown
    ? Alert02Icon
    : others === 'public'
      ? Globe02Icon
      : others === 'code'
        ? LockPasswordIcon
        : Share08Icon
  return (
    <>
      <span className="ui-as-anchor k-share">
        {renderTrigger && (
          // A button of its own with and without the word: one that changed would glide to its width.
          <Tooltip key={compact ? 'icon' : 'word'}>
            <TooltipTrigger
              render={
                <Button
                  ref={trigger}
                  variant="secondary"
                  size="sm"
                  aria-label={others ? t('share.openShared', { access: word }) : t('share.button')}
                  aria-expanded={open}
                  icon={compact ? <Icon icon={mark} size={14} /> : undefined}
                  data-compact={compact || undefined}
                  onClick={() => (open ? close() : setOpen(true))}
                />
              }
            >
              {compact ? null : (
                // As wide as its longest word, so the buttons beside it never move.
                <span className="k-share-word">
                  <span>
                    <Icon icon={takenDown ? Alert02Icon : Share08Icon} size={14} />
                    {word}
                  </span>
                  {[t('share.button'), t('share.access.code'), t('share.access.public')].map(
                    (other) => (
                      <span key={other} aria-hidden>
                        <Icon icon={Share08Icon} size={14} />
                        {other}
                      </span>
                    ),
                  )}
                </span>
              )}
            </TooltipTrigger>
            <TooltipContent>
              {others ? t('share.openShared', { access: word }) : t('share.button')}
            </TooltipContent>
          </Tooltip>
        )}
        <Popover open={open} onClose={close} align="end" className="ui-as-menu k-share__pop">
          {takenDown && share.page ? (
            <>
              <h2 className="k-share__title">
                <Icon icon={Alert02Icon} size={15} />
                {own('sharing.takenDown')}
              </h2>
              <p className="k-share__meta">
                {own('sharing.takenDownBody', { email: CONTACT_EMAIL })}
              </p>
              <p className="k-share__meta" dir="ltr">
                {shortAddress(share.page.url)}
              </p>
              {share.canManage && (
                <div className="k-share__foot">
                  <span />
                  <Button variant="ghost" size="sm" onClick={askUnpublish}>
                    {t('share.unpublishAsk')}
                  </Button>
                </div>
              )}
            </>
          ) : (
            <SharePanel
              share={guardedShare}
              onSettings={() => {
                close()
                share.toSettings()
              }}
            />
          )}
        </Popover>
      </span>
      <AlertDialog
        protected
        surface="publish"
        open={askingPublic}
        onOpenChange={(next) => !next && setAskingPublic(false)}
      >
        <AlertDialogContent finalFocus={trigger}>
          <AlertDialogHeader>
            <AlertDialogTitle>{own('sharing.public.title')}</AlertDialogTitle>
            <AlertDialogDescription>{own('sharing.public.body')}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{t('share.cancel')}</AlertDialogCancel>
            <AlertDialogAction onClick={makePublic}>
              {own('sharing.public.agree')}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
      <AlertDialog
        protected
        surface="publish"
        open={confirming}
        onOpenChange={(next) => !next && setConfirming(false)}
      >
        <AlertDialogContent finalFocus={trigger}>
          <AlertDialogHeader>
            <AlertDialogTitle>
              {t('share.unpublishTitle', { title: props.title ?? '' })}
            </AlertDialogTitle>
            <AlertDialogDescription>{t('share.unpublishDescription')}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{t('share.cancel')}</AlertDialogCancel>
            <AlertDialogAction variant="destructive" onClick={unpublish}>
              {t('share.unpublish')}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  )
}
