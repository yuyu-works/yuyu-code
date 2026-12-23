import { useState } from 'react'

/** Whether `value` has changed since the component mounted: a fade between values skips the first. */
export function useSwapped(value: string): boolean {
  const [seen, setSeen] = useState({ value, swapped: false })
  if (seen.value !== value) setSeen({ value, swapped: true })
  return seen.swapped
}
