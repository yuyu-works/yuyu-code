// The pet that brought the letter, on the letter's edge while it is read.
import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties } from 'react'
import { useTranslation } from 'react-i18next'
import { quietPage, watchPage } from '@renderer/features/bots/yuyu/seen'
import { useSettingsStore } from '@renderer/stores/settings'
import { createPet } from '../pet/actor'
import { dayOf, holidayOn, petOn } from '../pet/days'
import { createFigure } from '../pet/figure'
import { cellSize } from '../pet/place'
import { useSkipped } from '../pet/skipped'
import '../pet/pet.css'

export function GuestPet({ still, cheers }: { still: boolean; cheers: boolean }) {
  const { i18n } = useTranslation()
  const shown = useSettingsStore((s) => s.settings.appearance.showPet)
  const choice = useSettingsStore((s) => s.settings.appearance.pet)
  const [day] = useState(() => dayOf(new Date()))
  const pet = petOn(
    choice,
    day,
    useSkipped((s) => (s.day === day ? s.turns : 0)),
  )
  const wear = holidayOn(day, i18n.language.startsWith('zh'))?.wear
  const box = useRef<HTMLDivElement>(null)
  const [figure] = useState(createFigure)
  const [actor] = useState(() => createPet({ draw: figure.draw, gone: () => {} }, pet))

  useLayoutEffect(() => {
    figure.wear(wear)
    figure.on(box.current)
    actor.setStill(still)
    actor.setPaused(false)
    // Climbs up onto it from behind.
    if (!still) actor.comeBack()
    const stop = watchPage(() => actor.setPaused(quietPage()))
    return () => {
      stop()
      actor.setPaused(true)
    }
  }, [actor, figure, still, wear])
  useEffect(() => {
    if (cheers) actor.pressed()
  }, [actor, cheers])

  if (!shown) return null
  return (
    <div
      ref={box}
      className="kettu-pet kettu-letter__guest"
      data-part="guest"
      style={{ '--cell': `${cellSize(window.devicePixelRatio)}px` } as CSSProperties}
      aria-hidden
    />
  )
}
