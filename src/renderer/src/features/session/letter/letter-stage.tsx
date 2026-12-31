// The letter over the whole window: sealed as the pet brought it, then unfolded to read and to
// take. moves.ts has how it moves; with less motion it is there to read at once. Loaded with the
// first letter that opens.
import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent,
  type MouseEvent,
  type PointerEvent,
} from 'react'
import { Dialog as DialogPrimitive } from '@base-ui/react/dialog'
import { Cancel01Icon } from '@hugeicons/core-free-icons'
import { useTranslation } from 'react-i18next'
import { letterYear } from '@shared/yuyu/letter'
import { Dialog, DialogPortal, DialogTitle } from '@renderer/components/ui/dialog'
import { PaneIcon, PanelButton } from '@renderer/features/shell/panel-button'
import { hasCaptionButtons } from '@renderer/lib/platform'
import { cn } from '@renderer/lib/utils'
import {
  awaitKey,
  closedLetter,
  closeLetter,
  enterKey,
  letterKeyPage,
  letterYearOf,
  markLetter,
  ownLetter,
  takeLetter,
  useLetterStore,
  type OpenLetter,
} from '@renderer/stores/letter'
import { usePrefersReducedMotion } from '@renderer/stores/settings'
import { openNewSession, useViewStore } from '@renderer/stores/view'
import { dropArt, readyArt, type Art } from './art'
import { GuestPet } from './guest-pet'
import { LetterSheet, type SheetState } from './letter-sheet'
import { createMoves, type Moves } from './moves'
import { createSparks } from './sparks'
import { dayAndTime, spoken } from './words'
import './letter.css'

/** What it waits at most for its year and its drawings, and how long taking it shows at least. */
const YEAR_MS = 400
const ART_MS = 1500
const TAKING_MS = 520

type Phase = 'coming' | 'sealed' | 'opening' | 'reading'

const pause = (ms: number) => new Promise<void>((done) => setTimeout(done, ms))
/** What comes in time, and null for what does not. */
const within = <T,>(ms: number, answer: Promise<T>): Promise<T | null> =>
  Promise.race([answer, pause(ms).then(() => null)])

export default function LetterStage() {
  const open = useLetterStore((s) => s.open)
  return (
    <Dialog
      open={open !== null}
      onOpenChange={(next) => {
        if (!next) closeLetter()
      }}
    >
      <DialogPortal>{open && <Stage key={open.nonce} open={open} />}</DialogPortal>
    </Dialog>
  )
}

function Stage({ open }: { open: OpenLetter }) {
  const { t } = useTranslation(['yuyu', 'common'])
  const closing = useLetterStore((s) => s.closing)
  const online = useLetterStore((s) => ownLetter(s)?.connected === true)
  const still = usePrefersReducedMotion()
  const root = useRef<HTMLDivElement>(null)
  const behind = useRef<HTMLCanvasElement>(null)
  const front = useRef<HTMLCanvasElement>(null)
  const moves = useRef<Moves | null>(null)
  const alive = useRef(false)
  /** Once the letter shows, nothing more may move its text. */
  const unfolded = useRef(false)
  const keyPage = useRef<string | null>(null)
  const [phase, setPhase] = useState<Phase>(open.sealed && !still ? 'coming' : 'reading')
  /** Nothing shows before there is all of it. */
  const [waiting, setWaiting] = useState(true)
  const [art, setArt] = useState<Art | null>(null)
  const [state, setState] = useState<SheetState>({
    letter: open.letter,
    year: null,
    connected: open.connected,
    busy: null,
    trouble: null,
    fresh: false,
  })
  const { letter, connected, busy, fresh } = state
  const change = (next: Partial<SheetState>) => setState((before) => ({ ...before, ...next }))
  const amount = spoken(t, letter.amount, letter.currency)
  const reading = phase === 'reading'

  useLayoutEffect(() => {
    alive.current = true
    const stage = createMoves(root.current!, createSparks(behind.current!, front.current!))
    moves.current = stage
    const sizes = new ResizeObserver(() => stage.fit())
    sizes.observe(root.current!)
    for (const sheet of root.current!.querySelectorAll('[data-part=sheet]')) sizes.observe(sheet)
    return () => {
      alive.current = false
      sizes.disconnect()
      stage.stop()
      dropArt()
    }
  }, [])

  // Once: what has to be there first, and then the letter's way in.
  const [begin] = useState(() => async () => {
    const year = letterYearOf(open.letter.id).then((found) => {
      if (alive.current && !unfolded.current) change({ year: found })
    })
    const drawing = phase === 'coming' && open.from ? readyArt().catch(() => null) : null
    const [drawn] = await Promise.all([drawing && within(ART_MS, drawing), within(YEAR_MS, year)])
    if (!alive.current) return
    setArt(drawn)
    if (!drawn) {
      unfolded.current = true
      setPhase('reading')
    }
    setWaiting(false)
  })
  useEffect(() => void begin(), [begin])
  useLayoutEffect(() => {
    if (waiting) return
    const stage = moves.current!
    stage.fit()
    if (still) return
    if (!art || !open.from) return void stage.arrive(open.from)
    const flight = open.fromBoat ? { ...art, steps: [art.whole] } : art
    void stage.come(flight, open.from).then(() => {
      if (alive.current) setPhase((now) => (now === 'coming' ? 'sealed' : now))
    })
    // eslint-disable-next-line react-hooks/exhaustive-deps -- its way in, once
  }, [waiting])

  useEffect(() => {
    if (waiting) return
    const focus = (selector: string) =>
      root.current?.querySelector<HTMLElement>(selector)?.focus({ preventScroll: true })
    if (phase === 'sealed') focus('[data-part=seal]')
    if (phase !== 'reading') return
    markLetter(open.letter.id, 'read')
    focus('[data-main]')
    if (!still) moves.current?.shine()
    if (open.take) void take()
    // eslint-disable-next-line react-hooks/exhaustive-deps -- what it does on entering a phase
  }, [phase, waiting])

  useEffect(() => {
    if (!connected) void letterKeyPage().then((page) => (keyPage.current = page))
  }, [connected])
  // A key can also come from another window, or another device, while the letter is still open.
  useEffect(() => {
    if (busy === 'connecting' && online) void take()
    // eslint-disable-next-line react-hooks/exhaustive-deps -- when it becomes connected
  }, [busy, online])
  useEffect(() => {
    if (!fresh) return
    root.current?.querySelector<HTMLElement>('[data-main]')?.focus({ preventScroll: true })
    if (!still) void moves.current?.stamp()
    // eslint-disable-next-line react-hooks/exhaustive-deps -- when it was taken
  }, [fresh])

  useEffect(() => {
    if (!closing) return
    const home = still ? null : homeOf(letter.status === 'claimed')
    const chip = home?.matches('[data-letter-credit]') ? home : null
    chip?.animate([{ opacity: 0 }, { opacity: 0 }], 560)
    void (still ? Promise.resolve() : moves.current!.leave(home?.getBoundingClientRect() ?? null))
      // The chip pops up as the letter lands on it.
      .then(() => {
        if (alive.current) closedLetter()
        chip?.animate(
          [
            { opacity: 0, transform: 'scale(0.6)' },
            { opacity: 1, transform: 'none' },
          ],
          { duration: 420, easing: 'cubic-bezier(0.34, 1.5, 0.64, 1)' },
        )
      })
    // eslint-disable-next-line react-hooks/exhaustive-deps -- when it is put away
  }, [closing])

  async function take() {
    if (busy === 'taking') return
    change({ busy: 'taking', connected: true, trouble: null })
    const [claim] = await Promise.all([takeLetter(letter.id), pause(still ? 0 : TAKING_MS)])
    if (!alive.current) return
    const { outcome } = claim
    if (outcome === 'claimed') {
      const now = 'state' in claim ? claim.state.letter : null
      const until = now?.expiresAt ?? Date.now() + letter.validHours * 3_600_000
      change({
        busy: null,
        fresh: true,
        letter: { ...letter, ...now, status: 'claimed', expiresAt: until },
      })
    } else if (outcome === 'soldOut') {
      change({ busy: null, letter: { ...letter, status: 'soldOut' } })
    } else {
      change({
        busy: null,
        trouble: outcome,
        ...(outcome === 'signIn' && { connected: false }),
      })
    }
  }
  const actions = {
    take: () => void take(),
    connect: () => {
      awaitKey(letter)
      if (!keyPage.current) return enterKey()
      window.open(keyPage.current, '_blank', 'noopener,noreferrer')
      change({ busy: 'connecting', connected: false, trouble: null })
    },
    enterKey,
    start: () => {
      const { settings, main } = useViewStore.getState()
      if (settings.open || main.kind !== 'new') openNewSession(null, null)
      closeLetter()
    },
    putAway: closeLetter,
  }
  const unseal = () => {
    if (phase !== 'sealed') return
    unfolded.current = true
    setPhase('opening')
    root.current?.focus({ preventScroll: true })
    void moves.current!.unseal().then(() => {
      if (alive.current) setPhase('reading')
    })
  }

  const busyMoving = phase === 'coming' || phase === 'opening'
  /** What a screen reader hears as it arrives, opens and is taken. */
  const said = (): string => {
    if (waiting || busyMoving) return ''
    if (phase === 'sealed') return t('letter.said.arrived')
    if (fresh && letter.expiresAt) {
      return t('letter.said.taken', { amount, time: dayAndTime(letter.expiresAt) })
    }
    if (state.trouble === 'ended') return t('letter.ended', { amount })
    if (letter.status !== open.letter.status) return t('letter.soldOut', { amount })
    return letter.status === 'soldOut'
      ? t('letter.said.openedBare')
      : t('letter.said.opened', { amount })
  }
  const onPointerDown = (event: PointerEvent) => {
    if (busyMoving && !closing && event.button === 0) moves.current?.hurry()
  }
  const onKeyDown = (event: KeyboardEvent) => {
    if (busyMoving && (event.key === 'Enter' || event.key === ' ')) moves.current?.hurry()
  }
  // Beside the letter, on the sky.
  const onClick = (event: MouseEvent) => {
    if (busyMoving || (event.target as Element).closest('[data-part=tilt], button')) return
    closeLetter()
  }
  useLean(root, !still && !waiting, !reading)

  return (
    <DialogPrimitive.Popup
      ref={root}
      data-overlay-layer=""
      initialFocus={root}
      finalFocus={() =>
        document.querySelector<HTMLElement>('[data-letter-home]') ??
        document.querySelector<HTMLElement>('[data-composer] .cm-content') ??
        true
      }
      className="kettu-letter app-region-no-drag"
      data-phase={phase}
      data-waiting={waiting ? '' : undefined}
      data-still={still ? '' : undefined}
      style={{ '--letter-paper-grain': art?.grain ?? 'none' } as CSSProperties}
      onPointerDown={onPointerDown}
      onKeyDown={onKeyDown}
      onClick={onClick}
    >
      <DialogTitle className="sr-only">{t('letter.title')}</DialogTitle>
      <div className="kettu-letter__sky" data-part="sky" />
      <canvas ref={behind} className="kettu-letter__sparks" aria-hidden />
      <div className="kettu-letter__room">
        <div className="kettu-letter__scene" data-part="scene">
          {!reading && <div className="kettu-letter__shadow" data-part="shadow" />}
          <div className="kettu-letter__tilt" data-part="tilt">
            {!reading && <Drawing part="back" of={art?.back} />}
            <div
              className="kettu-letter__letter"
              data-part="letter"
              data-rest={reading ? '' : undefined}
            >
              <LetterSheet state={state} actions={actions} />
              {!reading && (
                <div className="kettu-letter__flip" data-part="flip" aria-hidden>
                  <div className="kettu-letter__face kettu-letter__face--inner">
                    <LetterSheet state={state} actions={actions} copy />
                  </div>
                  <div className="kettu-letter__paper kettu-letter__face kettu-letter__face--outer">
                    <div className="kettu-letter__to">
                      {t('letter.to')}
                      <small>{letterYear(letter.id)}</small>
                    </div>
                  </div>
                  <div className="kettu-letter__shade" data-part="shade" />
                </div>
              )}
              {reading && !waiting && <GuestPet still={still} cheers={fresh} />}
            </div>
            {!reading && (
              <>
                <Drawing part="pocket" of={art?.pocket} />
                <div className="kettu-letter__layer kettu-letter__layer--flap" data-part="flap">
                  <Drawing part="lining" of={art?.lining} />
                  <Drawing part="outside" of={art?.flap} />
                </div>
                <div className="kettu-letter__sheen" data-part="sheen" />
                <button
                  type="button"
                  className="kettu-letter__seal"
                  data-part="seal"
                  aria-label={t('letter.seal')}
                  onClick={unseal}
                >
                  {art?.seal.map((piece, n) => (
                    <Drawing key={n} part={`seal-${n}`} of={piece} />
                  ))}
                </button>
              </>
            )}
          </div>
        </div>
        <i className="kettu-letter__end" data-part="end" />
      </div>
      {!reading && (
        <p className="kettu-letter__hint" data-part="hint">
          {t('letter.hint')}
        </p>
      )}
      <div className="kettu-letter__flight" data-part="flight" aria-hidden />
      <canvas ref={front} className="kettu-letter__sparks" data-front="" aria-hidden />
      <div
        data-theme="dark"
        className={cn(
          'kettu-letter__band app-region-drag',
          hasCaptionButtons ? 'kettu-letter__band--window h-(--title-row)' : 'h-top-bar',
        )}
      >
        <PanelButton label={t('common:actions.close')} shortcut="Esc" onClick={closeLetter}>
          <PaneIcon icon={Cancel01Icon} size={16} />
        </PanelButton>
      </div>
      <p className="sr-only" aria-live="polite">
        {said()}
      </p>
    </DialogPrimitive.Popup>
  )
}

/** A bitmap in its place on the envelope. */
function Drawing({ part, of }: { part: string; of: HTMLCanvasElement | undefined }) {
  return (
    <span
      className="kettu-letter__layer"
      data-part={part}
      ref={(place) => {
        if (place && of) place.replaceChildren(of)
      }}
      aria-hidden
    />
  )
}

/** Where a letter that is put away goes: into the composer's credit once taken, or to the pet. */
function homeOf(taken: boolean): HTMLElement | null {
  const places = [
    ...(taken ? ['[data-letter-credit]'] : []),
    '[data-letter-home]',
    '.kettu-pet-seat .kettu-pet',
  ]
  for (const place of places) {
    const found = document.querySelector<HTMLElement>(place)
    if (found && !found.closest('[inert]')) return found
  }
  return null
}

/**
 * The envelope turns a little after the pointer, and light runs over it. The letter lies flat to
 * be read, since text blurs on a turned page: there only the ticket's foil follows.
 */
function useLean(root: { current: HTMLElement | null }, on: boolean, turns: boolean) {
  const turning = useRef(turns)
  const wake = useRef(() => {})
  useEffect(() => {
    turning.current = turns
    wake.current()
  }, [turns])
  useEffect(() => {
    const stage = root.current
    if (!stage || !on) return
    let pointer = [0, 0]
    /** Across, down, and how much of it the page takes on. */
    let now = [0, 0, turning.current ? 1 : 0]
    let frame = 0
    const set = (part: string, values: Record<string, string>) => {
      for (const element of stage.querySelectorAll<HTMLElement>(part)) {
        for (const [name, value] of Object.entries(values)) element.style.setProperty(name, value)
      }
    }
    const step = () => {
      const aim = [...pointer, turning.current ? 1 : 0]
      const far = Math.max(...now.map((at, axis) => Math.abs(aim[axis]! - at)))
      now = far < 0.004 ? aim : now.map((at, axis) => at + (aim[axis]! - at) * 0.12)
      const [x, y, share] = now as [number, number, number]
      set('[data-part=tilt]', {
        transform: share
          ? `perspective(1300px) rotateX(${-y * 7 * share}deg) rotateY(${x * 9 * share}deg)`
          : 'none',
      })
      set('[data-part=sheen]', { '--light-x': `${50 + x * 60}%`, '--light-y': `${45 + y * 70}%` })
      set('.kettu-letter__foil', { '--foil-x': `${50 + x * 15}%`, '--foil-y': `${50 + y * 15}%` })
      // eslint-disable-next-line yuyu/one-beat -- eases tilt toward the pointer target and stops once settled (now === aim)
      frame = now === aim ? 0 : requestAnimationFrame(step)
    }
    wake.current = () => {
      if (!frame) frame = requestAnimationFrame(step)
    }
    const follow = (event: globalThis.PointerEvent) => {
      if (event.pointerType === 'touch') return
      const { left, top, width, height } = stage.getBoundingClientRect()
      pointer = [((event.clientX - left) / width) * 2 - 1, ((event.clientY - top) / height) * 2 - 1]
      wake.current()
    }
    stage.addEventListener('pointermove', follow)
    return () => {
      stage.removeEventListener('pointermove', follow)
      cancelAnimationFrame(frame)
      wake.current = () => {}
    }
  }, [root, on])
}
