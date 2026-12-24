// Adding and removing the folders outside its project a routine may read, on its own page: picked
// in this computer's dialog, typed for another computer and in a browser.

import { useState } from 'react'
import { ROUTINE_READ_ROOTS_LIMIT } from '@shared/routines'
import { errorMessage } from '@renderer/lib/host'
import { isWeb } from '@renderer/lib/platform'

export interface ReadRootsEditor {
  /** Folders are typed here, not picked, and the field for one is open. */
  typing: boolean
  draft: string
  setDraft: (path: string) => void
  /** Another folder can be added now. */
  canAdd: boolean
  /** Opens the dialog, or opens and closes the field. */
  pick: () => void
  add: (path: string) => void
  cancel: () => void
  remove: (path: string) => void
}

export function useReadRoots({
  roots,
  hostId,
  onChange,
  onError,
}: {
  roots: readonly string[]
  hostId: string | null
  onChange: (roots: string[]) => void
  onError: (message: string | null) => void
}): ReadRootsEditor {
  const [typing, setTyping] = useState(false)
  const [draft, setDraft] = useState('')
  const [picking, setPicking] = useState(false)
  const typed = hostId !== null || isWeb
  const canAdd = !picking && roots.length < ROUTINE_READ_ROOTS_LIMIT

  const cancel = () => {
    setDraft('')
    setTyping(false)
  }
  const add = (path: string) => {
    const folder = path.trim()
    if (!folder) return
    if (!roots.includes(folder)) onChange([...roots, folder])
    cancel()
  }
  const pick = async () => {
    if (!canAdd) return
    if (typed) {
      setTyping((open) => !open)
      return
    }
    setPicking(true)
    onError(null)
    try {
      const picked = await window.kettu.dialogs.openProject()
      if (picked) add(picked)
    } catch (failure) {
      onError(errorMessage(failure))
    } finally {
      setPicking(false)
    }
  }

  return {
    typing: typed && typing,
    draft,
    setDraft,
    canAdd,
    pick: () => void pick(),
    add,
    cancel,
    remove: (path) => onChange(roots.filter((root) => root !== path)),
  }
}
