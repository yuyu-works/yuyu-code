// What the pet and the envelope it holds both go by.
import { useEffect, useRef } from 'react'
import type { Letter } from '@shared/yuyu/letter'
import { useClock } from '@renderer/lib/use-now'
import { ownLetter, useLetterStore } from '@renderer/stores/letter'
import type { PetActor } from '../pet/actor'

const HOP_MS = 400

/** The letter that is there to open, or null. */
export function useLetter(): Letter | null {
  const letter = useLetterStore((s) => ownLetter(s)?.letter ?? null)
  const over = useClock((now) => letter !== null && letter.endsAt <= now)
  return over ? null : letter
}

/** The pet goes along with its letter, and climbs out again once that is put away. */
export function useErrand(actor: PetActor, shown = true): void {
  const away = useLetterStore((s) => s.open !== null)
  const gone = useRef(false)
  useEffect(() => {
    if (!away) {
      if (gone.current && shown) actor.comeBack()
      gone.current = false
      return
    }
    if (!shown) return
    gone.current = true
    actor.pressed()
    const timer = setTimeout(() => actor.leave(), HOP_MS)
    return () => clearTimeout(timer)
  }, [actor, away, shown])
}
