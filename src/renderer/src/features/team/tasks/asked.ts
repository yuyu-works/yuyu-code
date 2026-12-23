import { useState } from 'react'

/** What a dialog is about. It outlives the closing, so that the words stay while it fades. */
export function useAsked<T>() {
  const [asked, setAsked] = useState<{ about: T; open: boolean; key: number } | null>(null)
  return {
    asked,
    ask: (about: T) => setAsked((prev) => ({ about, open: true, key: (prev?.key ?? 0) + 1 })),
    close: () => setAsked((prev) => prev && { ...prev, open: false }),
  }
}
