import { stripPromptHeaders } from '@shared/prompt-headers'
import type { ThreadEntry } from '@shared/thread'
import { HostError } from '../errors'
import { t } from '../i18n'
import { withoutAhead } from '../session-updates'
import { opensTurn } from '../threads/model'
import { originText, restoredOrigins, type StoredOrigin } from '../threads/origins'
import { withoutCommands } from './prompt-sender'
import { sanitizeEntries } from './stored-entries'

const mismatch = (): HostError => new HostError('unavailable', t('session.reloadMismatch'))

/** The adapters already decode native commands. Strip host-only blocks before matching too. */
function clean(entry: ThreadEntry): ThreadEntry[] {
  if (entry.kind !== 'user') return [entry]
  const content = withoutCommands(entry.content).flatMap((part): typeof entry.content => {
    if (part.type !== 'text') return [part]
    const text = stripPromptHeaders(withoutAhead(part.text))
    // A handoff can itself quote an earlier handoff.
    const end = '</earlier_conversation>'
    const at = text.lastIndexOf(end)
    const body = /^\s*<earlier_conversation>/.test(text)
      ? at < 0
        ? ''
        : withoutAhead(text.slice(at + end.length).trimStart())
      : text
    return body.trim() ? [{ ...part, text: body }] : []
  })
  return content.length ? [{ ...entry, content }] : []
}

function messageKey(entry: ThreadEntry): string | null {
  if (entry.kind === 'user' && !entry.shown) {
    const text = originText(
      entry.content.map((part) =>
        part.type === 'text' && part.command ? { ...part, text: part.command.sent } : part,
      ),
    )
    return text ? 'user:' + text : null
  }
  if (entry.kind === 'agent' || entry.kind === 'thought') return entry.kind + ':' + entry.markdown
  return null
}

type Pair = { local: number; remote: number }

function note(map: Map<string, number>, key: string, pos: number): void {
  map.set(key, map.has(key) ? -1 : pos)
}

function ref(entry: ThreadEntry): string | undefined {
  return entry.kind === 'user' ? entry.agentRef : undefined
}

/** A turn can contain several prompts. Only fall back from item id to turn id if unambiguous. */
function anchors(
  saved: ThreadEntry[],
  replay: ThreadEntry[],
  start: number,
  aliases: ReadonlyMap<string, string>,
): Pair[] {
  const ids = new Map<string, number>()
  const refs = new Map<string, number>()
  const oldRefs = new Map<string, number>()
  for (const [i, entry] of saved.entries()) {
    const key = ref(entry)
    if (key) note(oldRefs, key, i)
  }
  for (const [i, entry] of replay.entries()) {
    if (!/^e:\d+$/.test(entry.id)) note(ids, entry.id, i)
    const key = ref(entry)
    if (key) {
      note(refs, key, i)
      const alias = aliases.get(key)
      if (alias) note(refs, alias, i)
    }
  }
  const pairs: Pair[] = []
  let previous = -1
  for (const [local, entry] of saved.entries()) {
    const key = ref(entry)
    let remote = ids.get(entry.id)
    if (key && oldRefs.get(key) === local) {
      const byRef = refs.get(key) ?? ids.get('m:' + key)
      if (byRef !== undefined && byRef >= 0) {
        if (remote !== undefined && remote !== byRef) throw mismatch()
        remote = byRef
      }
    }
    if (remote === undefined) continue
    const other = replay[remote]
    if (!other || other.kind !== entry.kind) throw mismatch()
    const nativeRef = ref(other)
    if (key && nativeRef && nativeRef !== key && aliases.get(nativeRef) !== key) throw mismatch()
    if (remote <= previous) throw mismatch()
    if (local < start) {
      previous = remote
      continue
    }
    // An earlier segment of this same native history matched. Until the first current
    // anchor, a missing row could still be a reply to that earlier segment.
    if (!pairs.length) pairs.push({ local: start - 1, remote: previous < 0 ? -1 : remote - 1 })
    pairs.push({ local, remote })
    previous = remote
  }
  if (!pairs.length) throw mismatch()
  pairs.push({ local: saved.length, remote: replay.length })
  return pairs
}

function texts(entries: ThreadEntry[], from: number, to: number): Map<string, number> {
  const positions = new Map<string, number>()
  for (let i = from; i < to; i++) {
    const key = messageKey(entries[i]!)
    if (key) note(positions, key, i)
  }
  return positions
}

/** Split a native gap at ordered, unique text matches. A repeated prompt may span
 * several of these matches. Protect the whole span from becoming new anchors. */
function textGaps(
  saved: ThreadEntry[],
  replay: ThreadEntry[],
  left: Pair,
  right: Pair,
  aliases: ReadonlyMap<string, string>,
): [Pair, Pair][] {
  if (right.remote === left.remote + 1) return []
  if (right.local === left.local + 1) return [[left, right]]
  const local = texts(saved, left.local + 1, right.local)
  const remote = texts(replay, left.remote + 1, right.remote)
  const pairs = [left]
  const ambiguous = new Set<string>()
  for (const [key, j] of remote) {
    const pos = local.get(key)
    if (pos === undefined) continue
    if (j < 0 || pos < 0) {
      ambiguous.add(key)
      continue
    }
    const a = ref(saved[pos]!)
    const b = ref(replay[j]!)
    if (a && b && a !== b) continue
    if (pos <= pairs.at(-1)!.local) return []
    pairs.push({ local: pos, remote: j })
  }
  pairs.push(right)
  const localRefs = new Set(saved.slice(left.local + 1, right.local).map(ref))
  const first = new Map<string, number>()
  const until = new Map<number, number>()
  const mark = (key: string, i: number) => {
    const from = first.get(key) ?? i
    first.set(key, from)
    until.set(from, i)
  }
  for (let i = 1; i < pairs.length; i++) {
    const before = pairs[i - 1]!
    const after = pairs[i]!
    for (let k = before.local + 1; k < after.local; k++) {
      const key = messageKey(saved[k]!)
      if (key && ambiguous.has(key)) mark(key, i)
    }
    for (let j = before.remote + 1; j < after.remote; j++) {
      const entry = replay[j]!
      const key = messageKey(entry)
      if (key && ambiguous.has(key)) mark(key, i)
      const nativeRef = ref(entry)
      const alias = nativeRef && aliases.get(nativeRef)
      if (alias && localRefs.has(alias)) mark('alias:' + alias, i)
    }
  }
  // Merge overlapping spans without rescanning the rows for each duplicate.
  let through = 0
  const result: [Pair, Pair][] = []
  for (let i = 1; i < pairs.length; i++) {
    through = Math.max(through, until.get(i) ?? 0)
    if (through < i) result.push([pairs[i - 1]!, pairs[i]!])
  }
  return result
}

/** A display-only report opens a local turn but cannot have a native reply.
 * Finish the matched turn before it even if a follow-up now bounds the gap. */
function continuationPosition(local: ThreadEntry[], start: number): number | null {
  const report = local.findIndex((entry) => entry.kind === 'user' && entry.shown)
  if (report < 0) return start + local.length
  // An unmatched prompt, reply or turn end makes the continuation ambiguous.
  const uncertain = local.some((entry) =>
    entry.kind === 'user' ? !entry.shown : entry.kind === 'agent' || entry.kind === 'turn_end',
  )
  return uncertain ? null : start + report
}

/** Insert after local cards belonging to the preceding entry. */
export function fillHistory(
  saved: ThreadEntry[],
  native: ThreadEntry[],
  start: number,
  origins: readonly StoredOrigin[],
  aliases: ReadonlyMap<string, string> = new Map(),
): ThreadEntry[] {
  const replay = sanitizeEntries(native).flatMap(clean)
  const pairs = anchors(saved, replay, start, aliases)
  const entries = saved.slice(0, start)
  const ids = new Set(saved.map((entry) => entry.id))
  let cursor = start
  for (let i = 1; i < pairs.length; i++) {
    const gaps = textGaps(saved, replay, pairs[i - 1]!, pairs[i]!, aliases)
    for (const [left, right] of gaps) {
      const local = saved.slice(left.local + 1, right.local)
      // The synthetic left edge at start - 1 identifies no turn to finish.
      let position = left.local >= start ? continuationPosition(local, left.local + 1) : right.local
      // A mapper may allocate a fresh local id for a plan or notice on every replay.
      const kinds = new Set(local.map((entry) => entry.kind))
      for (let j = left.remote + 1; j < right.remote; j++) {
        const entry = replay[j]!
        if (position !== right.local && opensTurn(entry, replay[j - 1] ?? null))
          position = right.local
        // Do not split an ambiguous continuation with new anchors on the next read.
        if (position === null) break
        while (cursor < position) entries.push(saved[cursor++]!)
        if (!messageKey(entry) && !ref(entry) && /^e:\d+$/.test(entry.id) && kinds.has(entry.kind))
          continue
        if (ids.has(entry.id)) throw mismatch()
        entries.push(entry)
      }
    }
  }
  while (cursor < saved.length) entries.push(saved[cursor++]!)
  const restored = restoredOrigins(entries, origins, ids)
  return entries.map((entry) => {
    const origin = !ids.has(entry.id) && restored.get(entry.id)
    return origin ? { ...entry, ...origin } : entry
  })
}

/** Removing all insertions must recover the exact original objects in their original order. */
export function preservesHistory(saved: ThreadEntry[], entries: ThreadEntry[]): boolean {
  const ids = new Set(saved.map((entry) => entry.id))
  const original = entries.filter((entry) => ids.has(entry.id))
  return (
    new Set(entries.map((entry) => entry.id)).size === entries.length &&
    original.length === saved.length &&
    original.every((entry, i) => entry === saved[i])
  )
}
