import type { ReactNode } from 'react'

/** Stands in a sentence for the part of it that is drawn rather than written. */
const SLOT = '\uE001'

/**
 * A translated sentence with an element in it, wherever the language puts it: `say` gets what to
 * pass as that part's value. Unlike markup in the text, it takes any name the user chose.
 */
export function withPart(say: (slot: string) => string, part: ReactNode): ReactNode {
  const [before, after] = say(SLOT).split(SLOT)
  return (
    <>
      {before}
      {part}
      {after}
    </>
  )
}
