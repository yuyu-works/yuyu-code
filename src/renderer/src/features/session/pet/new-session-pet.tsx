// The pet on New session's composer: which one it is, where it sits and the menu on it; actor.ts has
// what it does. It is there for company only, so it stays out of the way of the keyboard and of
// screen readers, and Settings has all that its menu does.
import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type RefCallback,
} from 'react'
import { flushSync } from 'react-dom'
import {
  Exchange01Icon,
  MailOpen01Icon,
  Settings02Icon,
  ViewOffSlashIcon,
} from '@hugeicons/core-free-icons'
import { useTranslation } from 'react-i18next'
import type { PetChoice } from '@shared/settings'
import { onAppEvent } from '@renderer/app/events'
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuTrigger,
} from '@renderer/components/ui/context-menu'
import { toast, undoToast } from '@renderer/components/ui/toast'
import { Tooltip, TooltipContent, TooltipTrigger } from '@renderer/components/ui/tooltip'
import { quietPage, watchPage } from '@renderer/features/bots/yuyu/seen'
import { MenuGlyph } from '@renderer/features/shell/glyph'
import { errorMessage } from '@renderer/lib/host'
import { cn } from '@renderer/lib/utils'
import { openLetter, ownLetter, useLetterStore } from '@renderer/stores/letter'
import { usePrefersReducedMotion, useSettingsStore } from '@renderer/stores/settings'
import { openSettingsRow } from '@renderer/stores/view'
import { PetLetter } from '../letter/pet-letter'
import { useErrand, useLetter } from '../letter/use-letter'
import { createPet } from './actor'
import { dayOf, holidayOn, nextTurn, petOn } from './days'
import { createFigure } from './figure'
import { petPlace, watchScale, type PetPlace } from './place'
import { petSheet } from './sheets'
import { useSkipped } from './skipped'
import './pet.css'

export function NewSessionPet({
  draft,
  submitting,
  blocked,
}: {
  draft: string
  submitting: boolean
  /** Something else stands where the pet would sit. */
  blocked: boolean
}) {
  const { t, i18n } = useTranslation(['session', 'common', 'yuyu'])
  const letter = useLetter()
  const [choice, ask] = usePetChoice()
  const [day, setDay] = useState(() => dayOf(new Date()))
  const skipped = useSkipped((s) => (s.day === day ? s.turns : 0))
  const pet = petOn(choice.pet, day, skipped)
  const turn = nextTurn(choice.pet, skipped)
  const next = petOn(turn.choice, day, turn.skipped)
  const holiday = holidayOn(day, i18n.language.startsWith('zh'))
  const wear = holiday?.wear
  const still = usePrefersReducedMotion()
  /** Hidden from its own menu, and still on its way into the composer. */
  const [leaving, setLeaving] = useState(false)
  const [menuOpen, setMenuOpen] = useState(false)
  const [tipOpen, setTipOpen] = useState(false)
  const [seat, place] = usePetPlace()
  const seated = place !== null
  const box = useRef<HTMLDivElement>(null)
  const [figure] = useState(createFigure)
  const [actor] = useState(() =>
    createPet({ draw: figure.draw, gone: () => setLeaving(false) }, pet),
  )

  useLayoutEffect(() => figure.on(box.current), [figure, seated])
  useLayoutEffect(() => figure.wear(wear), [figure, wear])
  useLayoutEffect(() => actor.dress(pet), [actor, pet])
  useLayoutEffect(() => actor.setStill(still), [actor, still])
  useLayoutEffect(() => {
    if (!seated) return
    const follow = () => {
      const quiet = quietPage()
      // Not at midnight in front of someone, only when they come back.
      if (!quiet) setDay(dayOf(new Date()))
      actor.setPaused(quiet)
    }
    follow()
    const stop = watchPage(follow)
    return () => {
      stop()
      actor.setPaused(true)
    }
  }, [actor, seated])
  useEffect(
    () =>
      onAppEvent((event) => {
        if (event.kind === 'draft-edited' && event.draft === draft) actor.typed(event.empty)
      }),
    [actor, draft],
  )
  // Once the message has gone the page goes too, so still being here means it did not go.
  useEffect(() => {
    if (submitting) actor.sent()
    else actor.notSent()
  }, [actor, submitting])
  useErrand(actor)

  if (blocked) return null
  if (!(choice.showPet || leaving)) return <PetLetter place={null} />

  const swap = () => {
    actor.swap(next)
    if (turn.choice === 'daily') useSkipped.setState({ day, turns: turn.skipped })
    else void ask({ pet: turn.choice })
  }
  const readLetter = () => {
    const read = ownLetter(useLetterStore.getState())?.read === true
    openLetter(!read, box.current?.getBoundingClientRect() ?? null)
  }
  const comeBack = () => {
    // On the page first, so that all of its climb shows.
    flushSync(() => void ask({ showPet: true }))
    actor.comeBack()
  }
  const hide = () => {
    setLeaving(true)
    actor.leave()
    void ask({ showPet: false }).then((hidden) => {
      if (!hidden) actor.comeBack()
    })
    undoToast(
      { title: t('newSession.pet.hidden') },
      { label: t('common:actions.undo'), onClick: comeBack },
      { icon: ViewOffSlashIcon },
    )
  }

  return (
    <>
      <div ref={seat} className="kettu-pet-seat" aria-hidden="true">
        {place && (
          <ContextMenu
            open={menuOpen}
            onOpenChange={(open) => {
              setMenuOpen(open)
              // The next one's sheet, so that it is there when it climbs out.
              if (open) new Image().src = petSheet(next, wear)
            }}
          >
            <Tooltip disabled={!holiday} open={tipOpen && !menuOpen} onOpenChange={setTipOpen}>
              <div
                ref={box}
                className="kettu-pet"
                style={
                  {
                    '--cell': `${place.cell}px`,
                    left: place.left,
                    top: place.top,
                  } as CSSProperties
                }
              >
                <TooltipTrigger
                  delay={700}
                  render={<ContextMenuTrigger render={<span />} />}
                  className={cn('kettu-pet__hit', submitting && 'pointer-events-none')}
                  // The focus stays where it is, most often in the composer.
                  onMouseDown={(event) => event.preventDefault()}
                  onClick={() => {
                    if (!menuOpen) actor.pressed()
                  }}
                />
              </div>
              <TooltipContent anchor={box}>
                {holiday && t(`newSession.pet.greetings.${holiday.greeting}`)}
              </TooltipContent>
            </Tooltip>
            <ContextMenuContent>
              {letter && (
                <ContextMenuItem onClick={readLetter}>
                  <MenuGlyph icon={MailOpen01Icon} />
                  {t('yuyu:letter.post.again')}
                </ContextMenuItem>
              )}
              <ContextMenuItem onClick={swap}>
                <MenuGlyph icon={Exchange01Icon} />
                {t('newSession.pet.next')}
              </ContextMenuItem>
              <ContextMenuItem onClick={hide}>
                <MenuGlyph icon={ViewOffSlashIcon} />
                {t('newSession.pet.hide')}
              </ContextMenuItem>
              <ContextMenuSeparator />
              <ContextMenuItem onClick={() => openSettingsRow('appearance', null, 'show-pet')}>
                <MenuGlyph icon={Settings02Icon} />
                {t('newSession.pet.choose')}
              </ContextMenuItem>
            </ContextMenuContent>
          </ContextMenu>
        )}
      </div>
      <PetLetter place={place} />
    </>
  )
}

interface Choice {
  showPet: boolean
  pet: PetChoice
}

/**
 * The two settings, with what the menu asked for on top until the settings have it too, so that the
 * next turn starts from the last one. Asking resolves false when a change was not saved.
 */
function usePetChoice(): [Choice, (change: Partial<Choice>) => Promise<boolean>] {
  const showPet = useSettingsStore((s) => s.settings.appearance.showPet)
  const pet = useSettingsStore((s) => s.settings.appearance.pet)
  const [asked, setAsked] = useState<Partial<Choice>>({})
  const asking = useRef(0)
  const ask = async (change: Partial<Choice>) => {
    asking.current += 1
    setAsked((before) => ({ ...before, ...change }))
    try {
      await useSettingsStore.getState().update({ appearance: change })
      return true
    } catch (error) {
      toast(errorMessage(error))
      return false
    } finally {
      asking.current -= 1
      if (asking.current === 0) setAsked({})
    }
  }
  return [{ showPet, pet, ...asked }, ask]
}

/** The pet's place on the composer that `seat` goes in, kept as the window and the heading change. */
function usePetPlace(): [seat: RefCallback<HTMLElement>, place: PetPlace | null] {
  const [seat, setSeat] = useState<HTMLElement | null>(null)
  const [place, setPlace] = useState<PetPlace | null>(null)
  useLayoutEffect(() => {
    const composer = seat?.parentElement
    const page = composer?.parentElement
    const title = page?.querySelector('h1')
    if (!seat || !composer || !page || !title) return
    const words = document.createRange()
    let last: PetPlace | null | undefined
    const measure = () => {
      words.selectNodeContents(title)
      const now = petPlace({
        corner: seat.getBoundingClientRect(),
        width: composer.offsetWidth,
        titleRight: words.getBoundingClientRect().right,
        scale: window.devicePixelRatio,
        returning: last === null,
      })
      const same = now?.cell === last?.cell && now?.left === last?.left && now?.top === last?.top
      last = now
      if (!same) setPlace(now)
    }
    measure()
    const sizes = new ResizeObserver(measure)
    sizes.observe(composer)
    // Its padding follows the window's height, and moves the composer.
    sizes.observe(page, { box: 'border-box' })
    const text = new MutationObserver(measure)
    text.observe(title, { characterData: true, childList: true, subtree: true })
    const stopScale = watchScale(measure)
    return () => {
      sizes.disconnect()
      text.disconnect()
      stopScale()
      setPlace(null)
    }
  }, [seat])
  return [setSeat, place]
}
