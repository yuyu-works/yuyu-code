import { useEffect, useMemo, useState } from 'react'
import type { TeamFormFields, TeamFormScope } from '@shared/teams'
import { isWeb } from '@renderer/lib/platform'

// Like the composer, coalesce edits and flush the last words on page hide or unmount. Team text
// belongs in the encrypted account directory, never in the personal composer's localStorage.
function editorFor(scope: TeamFormScope) {
  const request = window.kettu?.teams?.formDraft
  if (!request || isWeb) return null
  let timer: ReturnType<typeof setTimeout> | undefined
  let pending: TeamFormFields | undefined
  const flush = () => {
    if (timer !== undefined) clearTimeout(timer)
    if (!pending) return
    void request({ ...scope, values: pending }).catch(() => null)
    pending = undefined
  }
  return {
    read: () => request(scope).catch(() => null),
    change(values: TeamFormFields) {
      pending = values
      if (timer !== undefined) clearTimeout(timer)
      timer = setTimeout(flush, 300)
    },
    discard(values: TeamFormFields) {
      flush()
      void request({ ...scope, values, discard: true }).catch(() => null)
    },
    flush,
  }
}

export function useTeamDraft(scope: TeamFormScope | null, initial: TeamFormFields = { name: '' }) {
  const key = scope && JSON.stringify(scope)
  const editor = useMemo(() => (key ? editorFor(JSON.parse(key) as TeamFormScope) : null), [key])
  const [previous, setPrevious] = useState(key)
  const [draft, setDraft] = useState<TeamFormFields | null>(null)
  // Never show even one frame of a different account's or publication's text.
  if (previous !== key) {
    setPrevious(key)
    setDraft(null)
  }
  useEffect(() => {
    if (!editor) return
    let current = true
    void editor.read().then((saved) => {
      // Reading the vault may take longer than it takes to start typing.
      if (current && saved) setDraft((typed) => typed ?? saved)
    })
    window.addEventListener('pagehide', editor.flush)
    window.addEventListener('beforeunload', editor.flush)
    return () => {
      current = false
      editor.flush()
      window.removeEventListener('pagehide', editor.flush)
      window.removeEventListener('beforeunload', editor.flush)
    }
  }, [editor])

  const values = draft ?? initial
  return {
    values,
    change(patch: Partial<TeamFormFields>) {
      const next = { ...values, ...patch }
      setDraft(next)
      editor?.change(next)
    },
    discard: () => editor?.discard(values),
  }
}
