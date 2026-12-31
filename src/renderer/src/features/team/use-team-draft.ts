import { useEffect, useMemo, useState } from 'react'
import type { TeamFormFields, TeamFormScope } from '@shared/teams'
import { setPendingFlush } from '@renderer/lib/pending-flush'
import { isWeb } from '@renderer/lib/platform'

// A reopened editor must read after the last write, even if the previous page
// left before its initial read finished. The key includes the account and server.
const writes = new Map<string, Promise<boolean>>()

function editorFor(key: string) {
  const request = window.kettu?.teams?.formDraft
  if (!request || isWeb) return null
  const scope = JSON.parse(key) as TeamFormScope
  let reading: Promise<TeamFormFields | null> | undefined
  const read = () => {
    const previous = writes.get(key)
    return (reading ??= previous ? previous.then(() => request(scope)) : request(scope))
  }
  let timer: ReturnType<typeof setTimeout> | undefined
  let pending: { initial: TeamFormFields; edits: Partial<TeamFormFields> } | undefined
  let written: Partial<TeamFormFields> = {}
  let writing: Promise<boolean> | undefined
  const send = (write: () => Promise<unknown>) => {
    const previous = writes.get(key)
    const result = (previous ? previous.then(write) : write()).then(
      () => true,
      () => false,
    )
    writing = result
    writes.set(key, result)
    setPendingFlush(flush, true)
    void result.then(() => {
      if (writes.get(key) === result) writes.delete(key)
      if (writing === result && !pending) setPendingFlush(flush, false)
    })
    return result
  }
  const flush = (): Promise<boolean> => {
    if (timer !== undefined) clearTimeout(timer)
    if (!pending) return writing ?? Promise.resolve(true)
    const { initial, edits } = pending
    pending = undefined
    const saved = read()
    return send(async () => {
      const values = { ...((await saved) ?? initial), ...edits }
      // Earlier edits stay visible here, but must not undo a later save in another window.
      const fields = Object.keys(edits) as Array<keyof TeamFormFields>
      const changed = fields.filter((key) => edits[key] !== written[key])
      if (!changed.length) return
      await request({ ...scope, values, changed })
      written = edits
    })
  }
  return {
    read,
    change(initial: TeamFormFields, edits: Partial<TeamFormFields>) {
      pending = { initial, edits }
      setPendingFlush(flush, true)
      if (timer !== undefined) clearTimeout(timer)
      timer = setTimeout(flush, 300)
    },
    discard(values: TeamFormFields) {
      void flush()
      void send(() => request({ ...scope, values, discard: true }))
    },
    flush,
  }
}

export function useTeamDraft(scope: TeamFormScope | null, initial: TeamFormFields = { name: '' }) {
  const key = scope && JSON.stringify(scope)
  const editor = useMemo(() => (key ? editorFor(key) : null), [key])
  const [previous, setPrevious] = useState(key)
  const [saved, setSaved] = useState<TeamFormFields | null>()
  const [edits, setEdits] = useState<Partial<TeamFormFields>>({})
  // Never show even one frame of a different account's or publication's text.
  if (previous !== key) {
    setPrevious(key)
    setSaved(undefined)
    setEdits({})
  }
  useEffect(() => {
    if (!editor) return
    let current = true
    void editor
      .read()
      .catch(() => null)
      .then((fields) => {
        if (current) setSaved(fields)
      })
    window.addEventListener('pagehide', editor.flush)
    window.addEventListener('beforeunload', editor.flush)
    return () => {
      current = false
      void editor.flush()
      window.removeEventListener('pagehide', editor.flush)
      window.removeEventListener('beforeunload', editor.flush)
    }
  }, [editor])

  const values = { ...(saved ?? initial), ...edits }
  return {
    values,
    loading: editor !== null && saved === undefined,
    change(patch: Partial<TeamFormFields>) {
      const next = { ...edits, ...patch }
      setEdits(next)
      editor?.change(initial, next)
    },
    discard: () => editor?.discard(values),
  }
}
