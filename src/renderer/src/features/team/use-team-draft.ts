import { useEffect, useMemo, useState } from 'react'
import type { TeamFormFields, TeamFormScope, TeamsApi } from '@shared/teams'
import { setPendingFlush } from '@renderer/lib/pending-flush'
import { isWeb } from '@renderer/lib/platform'

type Edit = { initial: TeamFormFields; edits: Partial<TeamFormFields> }
type Issue =
  | 'failed'
  | 'skipped'
  | 'review'
  | 'refresh'
  | 'readFailed'
  | 'deleteFailed'
  | 'projectReopen'
  | TeamFormFields
type Listener = {
  loaded: (fields: TeamFormFields | null) => void
  issue: (value: Issue | null) => void
  replace: (fields: TeamFormFields, edits?: Partial<TeamFormFields>) => void
}

const fieldsOf = (fields: Partial<TeamFormFields>) =>
  Object.keys(fields) as (keyof TeamFormFields)[]
const differs = (a: TeamFormFields, b: TeamFormFields) =>
  a.base?.version !== b.base?.version ||
  a.base?.digestHex !== b.base?.digestHex ||
  fieldsOf({ ...a, ...b }).some((key) => key !== 'base' && (a[key] ?? '') !== (b[key] ?? ''))

// A reopened editor waits for the last write, including a write delayed by the first read.
const writes = new Map<string, Promise<boolean>>()
// An unwritten edit already lives in the window's quit listener. Reconnect
// that listener to the same account and form when the user returns.
const detached = new Map<string, ReturnType<typeof createEditor>>()

function editorFor(key: string) {
  const request = window.kettu?.teams?.formDraft
  if (!request || isWeb) return null
  const previous = detached.get(key)
  return previous?.request === request ? previous : createEditor(key, request)
}

function createEditor(key: string, request: NonNullable<TeamsApi['formDraft']>) {
  const scope = JSON.parse(key) as TeamFormScope
  let listener: Listener | undefined
  let lastEdit: Edit | undefined
  let issue: Issue | null = null
  const notify = (value: Issue | null) => {
    issue = value
    listener?.issue(value)
  }
  let reading: Promise<TeamFormFields | null> | undefined
  let loaded: TeamFormFields | null | undefined
  let confirmed: TeamFormFields | null = null
  let deletable: TeamFormFields | null = null
  // A remount can happen between the initial empty read and the first write.
  // Keep the original project attempt even if that read finishes after remount.
  const initialFields = () =>
    loaded ?? (scope.form === 'project' ? (confirmed ?? lastEdit?.initial ?? null) : null)
  let writing: Promise<boolean> | undefined
  let timer: ReturnType<typeof setTimeout> | undefined
  let pending: Edit | undefined
  let displayed: Partial<TeamFormFields> = {}
  let written: Partial<TeamFormFields> = {}
  let revision = 0
  const read = () => {
    if (reading) return reading
    const previous = writes.get(key)
    const result = previous ? previous.then(() => request(scope)) : request(scope)
    reading = result
    void result.then(
      (value) => {
        if (reading !== result) return
        loaded = value
        confirmed = value
        deletable = value
        listener?.loaded(initialFields())
      },
      () => {
        if (reading !== result) return
        reading = undefined
        listener?.loaded(initialFields())
        notify('failed')
      },
    )
    return result
  }
  const enqueue = (run: () => Promise<boolean>, retry?: Edit) => {
    const previous = writes.get(key)
    const result = (previous ? previous.then(run) : run()).catch(() => {
      notify('failed')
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
      else {
        lastEdit = undefined
        if (detached.get(key) === editor) detached.delete(key)
        setPendingFlush(flush, false)
      }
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
      if (!lastEdit) return true // Cancelled while waiting for the read or an earlier write.
      const before = { ...original, ...displayed, ...written }
      const values = { ...original, ...edit.edits }
      const touched = fieldsOf(edit.edits)
      // A late read (including a retry) is not the text the user edited.
      if (
        touched.some(
          (k) =>
            !Object.hasOwn(written, k) &&
            (original[k] ?? '') !== (before[k] ?? '') &&
            (original[k] ?? '') !== (values[k] ?? ''),
        )
      ) {
        notify(original)
        return false
      }
      const fields = touched.filter((k) => (values[k] ?? '') !== (before[k] ?? ''))
      if (fields.length) {
        const changed = Object.fromEntries(fields.map((k) => [k, before[k] ?? '']))
        const stored = await request({ ...scope, values, changed })
        if (!stored) {
          notify('skipped')
          return false
        }
        if (
          stored.attemptId !== values.attemptId ||
          fields.some((k) => (stored[k] ?? '') !== (values[k] ?? ''))
        ) {
          notify(stored)
          return false
        }
        confirmed = stored
        // A successful field save may return other edits this window has never shown.
        if (!differs(values, stored)) deletable = stored
        for (const key of fields) Object.assign(written, { [key]: stored[key] })
      }
      notify(null)
      return true
    }, edit)
  }
  const change = (initial: TeamFormFields, edits: Partial<TeamFormFields>) => {
    for (const field of fieldsOf(edits)) {
      if (!Object.hasOwn(displayed, field)) Object.assign(displayed, { [field]: initial[field] })
    }
    revision++
    pending = { initial, edits }
    lastEdit = pending
    setPendingFlush(flush, true)
    clearTimeout(timer)
    timer = setTimeout(flush, 300)
  }
  const replace = (fields: TeamFormFields) => {
    clearTimeout(timer)
    lastEdit = undefined
    issue = null
    pending = undefined
    writing = undefined
    displayed = {}
    written = {}
    loaded = fields
    confirmed = fields
    deletable = fields
    reading = Promise.resolve(fields)
    revision++
    listener?.replace(fields)
    setPendingFlush(flush, false)
  }
  const editor = {
    request,
    attach(next: Listener) {
      if (detached.get(key) === editor) detached.delete(key)
      listener = next
      if (lastEdit) next.replace(lastEdit.initial, lastEdit.edits)
      next.issue(issue)
      if (loaded !== undefined) next.loaded(initialFields())
      else void read()
      return () => {
        listener = undefined
        if (lastEdit) detached.set(key, editor)
      }
    },
    change,
    flush,
    retry() {
      if (pending) void flush()
      else
        void read().then(
          () => notify(null),
          () => {},
        )
    },
    resolve(fields: TeamFormFields, keep: boolean) {
      if (writing && !pending) return
      const edit = pending
      const before = { ...displayed, ...written }
      const local = Object.fromEntries(
        fieldsOf(edit?.edits ?? {})
          .filter((k) => (edit?.edits[k] ?? '') !== (before[k] ?? ''))
          .map((k) => [k, edit?.edits[k]]),
      )
      replace(fields)
      if (keep && edit) {
        listener?.replace(fields, local)
        change(fields, local)
      }
    },
    async projectAttempt(shown?: string) {
      const start = revision
      if (!(await flush()) || start !== revision || !listener) return
      const id = confirmed?.attemptId
      try {
        const latest = await request(scope)
        if (start !== revision || !listener) return
        // Another window may already have created the project and removed the file.
        // Only the manager can recognize that receipt for this confirmed attempt.
        if (id && id === shown && (!latest || latest.attemptId === id)) return id
        if (latest) replace(latest)
        notify('projectReopen')
      } catch {
        notify('projectReopen')
      }
    },
    async check(values: TeamFormFields, id: string) {
      const start = revision
      if (!(await flush()) || start !== revision || !listener) return false
      try {
        const latest = await request({ ...scope, preflight: { id, values } })
        if (start !== revision || !listener) return false
        if (!latest && (loaded || fieldsOf(written).length)) {
          notify('refresh')
          return false
        }
        if (latest && differs(values, latest)) {
          replace(latest)
          notify('review')
          return false
        }
        return true
      } catch {
        notify('readFailed')
        return false
      }
    },
    async discard(submitted?: TeamFormFields) {
      clearTimeout(timer)
      revision++
      const current = listener
      // Never adopt an unseen late read as the version to delete.
      if (loaded === undefined) reading = undefined
      lastEdit = undefined
      pending = undefined
      const ok = await enqueue(async () => {
        // Wait for any in-flight save before choosing the last complete draft we saw.
        const values = submitted ?? deletable
        return !values || !!(await request({ ...scope, values, discard: true }))
      })
      if (current !== listener) return false
      if (!ok && !submitted && deletable) {
        replace(deletable)
        notify('deleteFailed')
      }
      return ok
    },
  }
  return editor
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
    saved,
    issue,
    loading: editor !== null && saved === undefined,
    change(patch: Partial<TeamFormFields>) {
      const next = { ...edits, ...patch }
      setEdits(next)
      editor?.change(saved ?? initial, next)
    },
    retry: () => editor?.retry(),
    projectAttempt: () => editor?.projectAttempt(values.attemptId),
    resolve: (fields: TeamFormFields, keep: boolean) => editor?.resolve(fields, keep),
    check: (id: string) => editor?.check(values, id) ?? Promise.resolve(false),
    discard: () => editor?.discard(values),
    cancel: () => editor?.discard() ?? Promise.resolve(true),
  }
}
