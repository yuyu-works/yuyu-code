import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type CSSProperties,
  type ReactNode,
} from 'react'
import { Toggle } from '@base-ui/react/toggle'
import { ToggleGroup } from '@base-ui/react/toggle-group'
import { useTranslation } from 'react-i18next'
import { PET_CHOICES, type Pet, type PetChoice } from '@shared/settings'
import { framePosition, runAct, type PetAct } from '@renderer/features/session/pet/acts'
import { createBoat } from '@renderer/features/session/pet/boat'
import { createFigure, useFigure, usePetMotion } from '@renderer/features/session/pet/figure'
import { cellSize, watchScale } from '@renderer/features/session/pet/place'
import { petSheet } from '@renderer/features/session/pet/sheets'
import '@renderer/features/session/pet/pet.css'
import { useHostScope } from '@renderer/stores/host-scope'
import { usePrefersReducedMotion } from '@renderer/stores/settings'
import { ControlError, SettingSwitch } from './controls'
import { BlockLine } from './rows'
import { useApply } from './use-apply'

/** Whom the tile for a different pet each day shows, at half size. */
const SOME: readonly Exclude<Pet, 'yu'>[] = ['axo', 'bird', 'jelly', 'seal']

/** The switch for the pet on New session's composer and, while it is on, which one it is. */
export function PetRow({ text }: { text: ReactNode }) {
  const { t } = useTranslation('settings')
  const { useSettingsStore } = useHostScope()
  const showPet = useSettingsStore((s) => s.settings.appearance.showPet)
  const saved = useSettingsStore((s) => s.settings.appearance.pet)
  const [apply, error] = useApply()
  // The last one clicked on this computer, until its save is over.
  const [picked, setPicked] = useState<{ store: unknown; pet: PetChoice } | null>(null)
  const pet = picked?.store === useSettingsStore ? picked.pet : saved
  const pick = async (next: PetChoice) => {
    const mine = { store: useSettingsStore, pet: next }
    setPicked(mine)
    await apply({ appearance: { pet: next } })
    setPicked((now) => (now === mine ? null : now))
  }
  return (
    <>
      <BlockLine text={text}>
        <SettingSwitch
          label={t('appearance.showPet.name')}
          checked={showPet}
          onChange={(on) => apply({ appearance: { showPet: on } })}
        />
      </BlockLine>
      {showPet && (
        <ToggleGroup
          aria-label={t('appearance.pet.name')}
          value={[pet]}
          onValueChange={([next]) => {
            if (next && next !== pet) void pick(next as PetChoice)
          }}
          className="k-pets"
        >
          {PET_CHOICES.map((id) =>
            id === 'yu' ? (
              <BoatTile key={id} name={t('appearance.pet.options.yu')} />
            ) : (
              <PetTile key={id} id={id} name={t(`appearance.pet.options.${id}`)} />
            ),
          )}
        </ToggleGroup>
      )}
      <ControlError error={error} />
    </>
  )
}

/** One to pick, which does its own little act once while the pointer is on it. */
function BoatTile({ name }: { name: string }) {
  const still = usePrefersReducedMotion()
  const stage = useRef<HTMLSpanElement>(null)
  const [figure] = useState(createFigure)
  const [actor] = useState(() => createBoat(figure.sail))
  useFigure(figure, stage, true)
  useLayoutEffect(() => actor.setStill(still), [actor, still])
  usePetMotion(actor, true, true)

  return (
    <Toggle value="yu" className="k-pet" aria-label={name} onMouseEnter={actor.breeze}>
      <span className="k-pet__stage k-pet__boat" aria-hidden>
        <span ref={stage} className="kettu-pet" />
      </span>
      <b>{name}</b>
    </Toggle>
  )
}

function PetTile({ id, name }: { id: Exclude<PetChoice, 'yu'>; name: string }) {
  const still = usePrefersReducedMotion()
  const scale = useSyncExternalStore(watchScale, () => window.devicePixelRatio)
  const some = id === 'daily'
  const stage = useRef<HTMLSpanElement>(null)
  const stop = useRef<(() => void) | null>(null)
  useEffect(() => () => stop.current?.(), [])
  const show = (act: PetAct, frame: number) => {
    for (const figure of stage.current?.children ?? []) {
      ;(figure as HTMLElement).style.backgroundPosition = framePosition(act, frame)
    }
  }
  const play = () => {
    // One under way plays to its end, whether the pointer is still there or not.
    if (still || stop.current) return
    stop.current = runAct(
      'play',
      (frame) => show('play', frame),
      () => {
        stop.current = null
        show('sit', 0)
      },
    )
  }
  return (
    <Toggle value={id} className="k-pet" onMouseEnter={play}>
      <span
        ref={stage}
        className="k-pet__stage"
        data-some={some || undefined}
        style={{ '--cell': `${cellSize(scale, some ? 1 : 2)}px` } as CSSProperties}
        aria-hidden
      >
        {(some ? SOME : [id]).map((one) => (
          <i
            key={one}
            className="kettu-pet"
            style={{ backgroundImage: `url("${petSheet(one)}")` }}
          />
        ))}
      </span>
      <b>{name}</b>
    </Toggle>
  )
}
