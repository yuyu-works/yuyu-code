import { stripPromptHeaders } from '@shared/prompt-headers'
import type { ThreadEntry } from '@shared/thread'
import { HostError } from '../errors'
import { t } from '../i18n'
import { withoutAhead } from '../session-updates'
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
function anchors(saved: ThreadEntry[], replay: ThreadEntry[], start: number, aliases: ReadonlyMap<string,string>): Pair[] {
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

/** Only insert before a known match, after any local cards belonging to the preceding entry. */
export function fillHistory(
  saved: ThreadEntry[],
  native: ThreadEntry[],
  start: number,
  origins: readonly StoredOrigin[],
  aliases: ReadonlyMap<string,string> = new Map(),
): ThreadEntry[] {
  const replay = sanitizeEntries(native).flatMap(clean)
  const pairs = anchors(saved, replay, start, aliases)
  const entries = saved.slice(0, start)
  const ids = new Set(saved.map((entry) => entry.id))
  for (let i = 1; i < pairs.length; i++) {
    const left = pairs[i - 1]!
    const right = pairs[i]!
    let cursor = left.local + 1
    const from = left.remote + 1
    const local = texts(saved, cursor, right.local)
    const remote = texts(replay, from, right.remote)
    // A mapper may allocate a fresh local id for a plan or notice on every replay.
    // Without a native id or message text, an existing row of that kind is ambiguous.
    const gap = saved.slice(cursor, right.local)
    const localKinds = new Set(gap.map((entry) => entry.kind))
    const localRefs = new Set(gap.map(ref))
    const offset = entries.length
    let ambiguous = false
    let pending: ThreadEntry[] = []
    const flush = (at: number): void => {
      while (cursor < at) entries.push(saved[cursor++]!)
      // Even a stable reply would become a false anchor on the next read if its
      // prompt cannot be placed relative to a local prompt and its cards.
      if (!ambiguous) for (const entry of pending) entries.push(entry)
      ambiguous = false
      pending = []
      if (at < saved.length) entries.push(saved[cursor++]!)
    }
    for (let j = from; j < right.remote; j++) {
      const entry = replay[j]!
      const key = messageKey(entry)
      const nativeRef = ref(entry)
      const alias = nativeRef && aliases.get(nativeRef)
      if (alias && localRefs.has(alias)) {
        // A unique timestamp would already have matched as an anchor.
        ambiguous = true
        continue
      }
      if (!key && !ref(entry) && /^e:\d+$/.test(entry.id) && localKinds.has(entry.kind)) continue
      const pos = key ? local.get(key) : undefined
      if (key && pos !== undefined) {
        if (pos < 0 || remote.get(key) !== j) {
          ambiguous = true
          continue
        }
        if (!ref(entry) || !ref(saved[pos]!) || ref(entry) === ref(saved[pos]!)) {
          if (pos < cursor) {
            // Text matches crossed. Fall back to the two surrounding native anchors.
            entries.length = offset
            cursor = left.local + 1
            ambiguous = true
            break
          }
          flush(pos)
          continue
        }
      }
      if (ids.has(entry.id)) throw mismatch()
      pending.push(entry)
    }
    flush(right.local)
  }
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
