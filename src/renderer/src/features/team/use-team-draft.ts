import { useEffect, useMemo, useState } from 'react'
import type { TeamFormFields, TeamFormScope } from '@shared/teams'
import { setPendingFlush } from '@renderer/lib/pending-flush'
import { isWeb } from '@renderer/lib/platform'

type Edit = { initial: TeamFormFields; edits: Partial<TeamFormFields> }
type Issue = 'failed' | 'skipped' | 'review' | TeamFormFields
type Listener = {
  loaded: (fields: TeamFormFields | null) => void
  issue: (value: Issue | null) => void
  replace: (fields: TeamFormFields, edits?: Partial<TeamFormFields>) => void
}

const fieldsOf = (fields: Partial<TeamFormFields>) =>
  Object.keys(fields) as (keyof TeamFormFields)[]
const differs = (a: TeamFormFields, b: TeamFormFields) =>
  fieldsOf({ ...a, ...b }).some((key) => (a[key] ?? '') !== (b[key] ?? ''))

// A reopened editor waits for the last write, including a write delayed by the first read.
const writes = new Map<string, Promise<boolean>>()

function editorFor(key: string) {
  const request = window.kettu?.teams?.formDraft
  if (!request || isWeb) return null
  const scope = JSON.parse(key) as TeamFormScope
  let listener: Listener | undefined
  let reading: Promise<TeamFormFields | null> | undefined
  let writing: Promise<boolean> | undefined
  let timer: ReturnType<typeof setTimeout> | undefined
  let pending: Edit | undefined
  let written: Partial<TeamFormFields> = {}
  let revision = 0
  const read = () => {
    if (reading) return reading
    const previous = writes.get(key)
    const result = previous ? previous.then(() => request(scope)) : request(scope)
    reading = result
    void result.then(
      (value) => {
        if (reading === result) listener?.loaded(value)
      },
      () => {
        if (reading !== result) return
        reading = undefined
        listener?.loaded(null)
        listener?.issue('failed')
      },
    )
    return result
  }
  const enqueue = (run: () => Promise<boolean>, retry?: Edit) => {
    const previous = writes.get(key)
    const result = (previous ? previous.then(run) : run()).catch(() => {
      listener?.issue('failed')
      return false
    })
    writing = result
    writes.set(key, result)
    void result.then((ok) => {
      if (writes.get(key) === result) writes.delete(key)
      if (writing !== result || pending) return
      // A failed autosave is still work. Retry the same revision on quit without
      // invalidating the warning the user already acknowledged.
      if (!ok && retry) pending = retry
      else setPendingFlush(flush, false)
    })
    return result
  }
  const flush = (): Promise<boolean> => {
    clearTimeout(timer)
    if (!pending) return writing ?? Promise.resolve(true)
    const edit = pending
    pending = undefined
    const saved = read()
    return enqueue(async () => {
      const original = (await saved) ?? edit.initial
      const before = { ...original, ...written }
      const values = { ...original, ...edit.edits }
      const fields = fieldsOf(edit.edits).filter((k) => (values[k] ?? '') !== (before[k] ?? ''))
      if (fields.length) {
        const changed = Object.fromEntries(fields.map((k) => [k, before[k] ?? '']))
        const stored = await request({ ...scope, values, changed })
        if (!stored) {
          listener?.issue('skipped')
          return false
        }
        if (fields.some((k) => (stored[k] ?? '') !== (values[k] ?? ''))) {
          listener?.issue(stored)
          return false
        }
        // The other window's fields have not been displayed in this editor.
        written = edit.edits
      }
      listener?.issue(null)
      return true
    }, edit)
  }
  const change = (initial: TeamFormFields, edits: Partial<TeamFormFields>) => {
    revision++
    pending = { initial, edits }
    setPendingFlush(flush, true)
    clearTimeout(timer)
    timer = setTimeout(flush, 300)
  }
  const replace = (fields: TeamFormFields) => {
    clearTimeout(timer)
    pending = undefined
    writing = undefined
    written = {}
    reading = Promise.resolve(fields)
    revision++
    listener?.replace(fields)
    setPendingFlush(flush, false)
  }
  return {
    attach(next: Listener) {
      listener = next
      void read().then(next.loaded, () => {})
      return () => {
        listener = undefined
      }
    },
    change,
    flush,
    retry() {
      if (pending) void flush()
      else
        void read().then(
          () => listener?.issue(null),
          () => {},
        )
    },
    resolve(fields: TeamFormFields, keep: boolean) {
      if (writing && !pending) return
      const edit = pending
      const local = Object.fromEntries(
        fieldsOf(edit?.edits ?? {})
          .filter((k) => edit?.edits[k] !== written[k])
          .map((k) => [k, edit?.edits[k]]),
      )
      replace(fields)
      if (keep && edit) {
        listener?.replace(fields, local)
        change(fields, local)
      }
    },
    async check(values: TeamFormFields) {
      const start = revision
      if (!(await flush()) || start !== revision || !listener) return false
      try {
        const latest = await request(scope)
        if (start !== revision || !listener) return false
        if (latest && differs(values, latest)) {
          replace(latest)
          listener.issue('review')
          return false
        }
        return true
      } catch {
        listener?.issue('failed')
        return false
      }
    },
    discard(values: TeamFormFields) {
      clearTimeout(timer)
      revision++
      pending = undefined
      void enqueue(async () => {
        await request({ ...scope, values, discard: true })
        return true
      })
    },
  }
}

export function useTeamDraft(scope: TeamFormScope | null, initial: TeamFormFields = { name: '' }) {
  const key = scope && JSON.stringify(scope)
  const editor = useMemo(() => (key ? editorFor(key) : null), [key])
  const [previous, setPrevious] = useState(key)
  const [saved, setSaved] = useState<TeamFormFields | null>()
  const [edits, setEdits] = useState<Partial<TeamFormFields>>({})
  const [issue, setIssue] = useState<Issue | null>(null)
  // Never show even one frame of a different account's or publication's text.
  if (previous !== key) {
    setPrevious(key)
    setSaved(undefined)
    setEdits({})
    setIssue(null)
  }
  useEffect(() => {
    if (!editor) return
    const detach = editor.attach({
      loaded: setSaved,
      issue: setIssue,
      replace(fields, edits = {}) {
        setSaved(fields)
        setEdits(edits)
        setIssue(null)
      },
    })
    window.addEventListener('pagehide', editor.flush)
    window.addEventListener('beforeunload', editor.flush)
    return () => {
      detach()
      void editor.flush()
      window.removeEventListener('pagehide', editor.flush)
      window.removeEventListener('beforeunload', editor.flush)
    }
  }, [editor])

  const values = { ...(saved ?? initial), ...edits }
  return {
    values,
    issue,
    loading: editor !== null && saved === undefined,
    change(patch: Partial<TeamFormFields>) {
      const next = { ...edits, ...patch }
      setEdits(next)
      editor?.change(initial, next)
    },
    retry: () => editor?.retry(),
    resolve: (fields: TeamFormFields, keep: boolean) => editor?.resolve(fields, keep),
    check: () => editor?.check(values) ?? Promise.resolve(true),
    discard: () => editor?.discard(values),
  }
}
