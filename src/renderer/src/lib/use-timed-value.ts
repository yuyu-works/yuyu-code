import { useCallback, useEffect, useState } from 'react'

/** Each update gets its full duration, even when the same value is shown twice. */
export function useTimedValue<T>(fallback: T, durationMs: number): [T, (value: T) => void] {
  const [active, setActive] = useState<{ value: T } | null>(null)
  const show = useCallback((value: T) => setActive({ value }), [])
  // An async action finishing after unmount cannot start a timer from an effect.
  useEffect(() => {
    if (!active) return
    const timer = setTimeout(() => {
      setActive((current) => (current === active ? null : current))
    }, durationMs)
    return () => clearTimeout(timer)
  }, [active, durationMs])
  return [active ? active.value : fallback, show]
}
