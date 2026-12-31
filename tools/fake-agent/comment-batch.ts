// Fake-agent handler for artifact comment batches across all six artifact kinds (canvas, diagram,
// document, slides, sheet, web). Supports pace delays for Stop/reload testing and `ASK:` threads
// that ask the user a question without resolving.

import type { Turn } from './turn.ts'

export interface BatchCallResult {
  text: string
  value: Record<string, unknown>
  isError: boolean
}

export type BatchCall = (name: string, args: Record<string, unknown>) => Promise<BatchCallResult>

interface CommentRow {
  author: string
  text: string
}

interface ThreadRow {
  thread: string
  path?: string
  page?: string | null
  element?: {
    tag?: string | null
    offset?: number | null
    text?: string
    nodes?: string[]
  } | null
  comments: CommentRow[]
}

/** Extracts an artifact id and ordered unique thread ids from a comment-batch user prompt. */
export function parseCommentBatchPrompt(prompt: string): {
  artifactId: string
  threadIds: string[]
  paceMs: number
} | null {
  const art = /\b(art_[0-9A-HJKMNP-TV-Z]{26})\b/.exec(prompt)?.[1]
  if (!art) return null
  const threadIds = [
    ...new Set([...prompt.matchAll(/\b(thr_[0-9A-HJKMNP-TV-Z]{26})\b/g)].map((m) => m[1]!)),
  ]
  if (threadIds.length === 0) return null
  const paceMatch = /\bPACE=(\d{1,5})\b/i.exec(prompt)
  const paceMs = paceMatch ? Number(paceMatch[1]) : /\bSLOW\b/i.test(prompt) ? 900 : 180
  return { artifactId: art, threadIds, paceMs }
}

function shouldAskQuestion(thread: ThreadRow): boolean {
  const last = thread.comments.at(-1)
  if (!last || last.author !== 'user') return false
  const hasAgentReply = thread.comments.some((c) => c.author !== 'user')
  if (hasAgentReply) return false
  return /\bASK\s*:/i.test(last.text) || last.text.includes('问一下')
}

function requestedReplacement(body: string): string | null {
  const match =
    /(?:改成|改为|换成|change to|replace with)\s*[“"「『']?([^”"」』'\n]{1,60})[”"」』']?/i.exec(
      body,
    )
  return match?.[1]?.trim() ?? null
}

function writtenVersion(result: BatchCallResult, base: number): number | null {
  const version = result.value.version
  return !result.isError && typeof version === 'number' && version > base ? version : null
}

async function applyKindEdit(
  call: BatchCall,
  artifactId: string,
  thread: ThreadRow,
  stepIndex: number,
): Promise<number | null> {
  const read = await call('read_artifact', { id: artifactId })
  if (read.isError || typeof read.value.head !== 'number') return null
  const type = typeof read.value.type === 'string' ? read.value.type : null
  const text = String(read.value.text ?? '')
  const currentHead = read.value.head
  const files = (read.value.files as { path: string }[] | undefined) ?? []
  const lastBody = thread.comments.at(-1)?.text ?? ''
  const wanted = requestedReplacement(lastBody)
  const note = `Applied comment ${stepIndex + 1}`

  if (type === 'document') {
    const marker = wanted
      ? `${wanted}`
      : `Revised for comment ${stepIndex + 1} (${thread.thread.slice(-4)})`
    const nextText = text.endsWith('\n') ? `${text}\n> ${marker}\n` : `${text}\n\n> ${marker}\n`
    const res = await call('update_artifact', {
      id: artifactId,
      base_version: currentHead,
      note,
      files: [{ path: 'document.md', content: nextText }],
    })
    return writtenVersion(res, currentHead)
  }

  if (type === 'slides') {
    try {
      const deck = JSON.parse(text) as { slides?: Record<string, unknown>[] }
      const slides = Array.isArray(deck.slides) ? deck.slides : []
      const pageNum = Number(/\d+/.exec(thread.page ?? '')?.[0] ?? 1)
      const idx = Math.max(0, Math.min(slides.length - 1, pageNum - 1))
      const slide = slides[idx]
      if (slide) {
        const suffix = wanted ?? `Updated #${stepIndex + 1}`
        if (typeof slide.title === 'string') {
          slide.title = wanted ?? `${slide.title.replace(/\s*\(v\d+\)$/, '')} (v${currentHead + 1})`
        } else {
          slide.notes = `${typeof slide.notes === 'string' ? slide.notes : ''} ${suffix}`.trim()
        }
        const res = await call('update_artifact', {
          id: artifactId,
          base_version: currentHead,
          note,
          files: [{ path: 'slides.json', content: JSON.stringify(deck, null, 2) }],
        })
        return writtenVersion(res, currentHead)
      }
    } catch {
      // Fall through cleanly.
    }
    return null
  }

  if (type === 'sheet') {
    try {
      const book = JSON.parse(text) as {
        sheets?: { name?: string; cells?: Record<string, unknown> }[]
      }
      const sheets = Array.isArray(book.sheets) ? book.sheets : []
      const targetSheet =
        sheets.find(
          (s) => s.name && thread.page && s.name.toLowerCase() === thread.page.toLowerCase(),
        ) ?? sheets[0]
      if (targetSheet) {
        targetSheet.cells ??= {}
        const cellRef =
          thread.element?.tag === 'cells' && thread.element.text
            ? thread.element.text.split(':')[0]!.toUpperCase()
            : 'C2'
        const prev = targetSheet.cells[cellRef]
        if (wanted) {
          targetSheet.cells[cellRef] =
            typeof prev === 'object' && prev !== null
              ? { ...(prev as Record<string, unknown>), v: wanted }
              : wanted
        } else if (
          typeof prev === 'object' &&
          prev !== null &&
          typeof (prev as { v?: unknown }).v === 'number'
        ) {
          const obj = prev as Record<string, unknown>
          targetSheet.cells[cellRef] = { ...obj, v: (obj.v as number) + 100 * (stepIndex + 1) }
        } else {
          targetSheet.cells[cellRef] = `Updated #${stepIndex + 1}`
        }
        const res = await call('update_artifact', {
          id: artifactId,
          base_version: currentHead,
          note,
          files: [{ path: 'workbook.json', content: JSON.stringify(book, null, 2) }],
        })
        return writtenVersion(res, currentHead)
      }
    } catch {
      // Fall through cleanly.
    }
    return null
  }

  if (type === 'diagram') {
    try {
      const dgm = JSON.parse(text) as {
        pages?: { id: string; nodes?: { id: string; label?: string; text?: string }[] }[]
      }
      const wantedIds = thread.element?.nodes ?? []
      let targetNode: { id: string; label?: string; text?: string } | undefined
      for (const p of dgm.pages ?? []) {
        const hit = p.nodes?.find((n) => wantedIds.includes(n.id))
        if (hit) {
          targetNode = hit
          break
        }
      }
      targetNode ??= dgm.pages?.[0]?.nodes?.[0]
      if (targetNode) {
        const nextLabel =
          wanted ??
          `${(targetNode.label ?? targetNode.text ?? targetNode.id).replace(/\s*\(v\d+\)$/, '')} (v${currentHead + 1})`
        if ('label' in targetNode || !('text' in targetNode)) targetNode.label = nextLabel
        else targetNode.text = nextLabel
        const res = await call('update_artifact', {
          id: artifactId,
          base_version: currentHead,
          note,
          files: [{ path: 'diagram.json', content: JSON.stringify(dgm, null, 2) }],
        })
        return writtenVersion(res, currentHead)
      }
    } catch {
      // Fall through cleanly.
    }
    return null
  }

  // Canvas or Web HTML file.
  if (thread.path && !files.some((f) => f.path === thread.path)) return null
  const hasCanvas = files.some((f) => f.path === 'canvas.json')
  const first = hasCanvas ? files.find((f) => f.path.endsWith('.html'))?.path : null
  const targetPath = thread.path ?? first ?? 'index.html'
  const fileRead =
    targetPath === 'index.html' && !hasCanvas
      ? read
      : await call('read_artifact', { id: artifactId, path: targetPath })
  if (fileRead.isError) return null
  const html = String(fileRead.value.text ?? '')
  const replacement = wanted
    ?.replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
  if (!html) return null
  const match = /<(h1|h2|p)([^>]*)>([^<]{1,120})<\/\1>/i.exec(html)
  const updatedHtml = match
    ? html.replace(
        match[0],
        () =>
          `<${match[1]}${match[2]}>${replacement ?? `${match[3]!.replace(/\s*\(v\d+\)$/, '')} (v${currentHead + 1})`}</${match[1]}>`,
      )
    : html.replace(
        /<\/body>/i,
        () =>
          `<p data-comment-edit="${stepIndex + 1}">${replacement ?? `Updated #${stepIndex + 1}`}</p></body>`,
      )
  if (updatedHtml === html) return null
  const res = await call('update_artifact', {
    id: artifactId,
    base_version: currentHead,
    note,
    files: [{ path: targetPath, content: updatedHtml }],
  })
  return writtenVersion(res, currentHead)
}

/** Handles one comment batch end-to-end, honoring cancellation on Stop. */
export async function runCommentBatch(
  turn: Turn,
  call: BatchCall,
  parsed: { artifactId: string; threadIds: string[]; paceMs: number },
): Promise<{ reply: string; cancelled: boolean }> {
  const { artifactId, threadIds, paceMs } = parsed
  const commentsRes = await call('read_comments', { id: artifactId })
  if (commentsRes.isError) return { reply: 'Could not read comments.', cancelled: false }
  const rawThreads = (commentsRes.value.threads as ThreadRow[] | undefined) ?? []
  const byId = new Map(rawThreads.map((t) => [t.thread, t]))
  let head: number | null = null

  let fixed = 0
  let asked = 0

  for (let i = 0; i < threadIds.length; i++) {
    if (turn.signal.aborted) return { reply: 'Stopped.', cancelled: true }
    const tid = threadIds[i]!
    const thread = byId.get(tid)
    if (!thread) continue

    if (paceMs > 0) {
      await turn.sleep(paceMs)
      if (turn.signal.aborted) return { reply: 'Stopped.', cancelled: true }
    }

    if (shouldAskQuestion(thread)) {
      const rep = await call('reply_comment', {
        id: artifactId,
        thread: tid,
        text: 'Before I change this part, should I keep the current unit or drop it?',
      })
      if (!rep.isError) asked += 1
      continue
    }

    // Share versions in large batches to stay within the write limit. An explicit
    // replacement always needs its own write.
    const shouldWriteVersion =
      threadIds.length <= 3 ||
      i === 0 ||
      i === Math.floor(threadIds.length / 2) ||
      requestedReplacement(thread.comments.at(-1)?.text ?? '') !== null
    if (shouldWriteVersion) {
      const next = await applyKindEdit(call, artifactId, thread, i)
      if (turn.signal.aborted) return { reply: 'Stopped.', cancelled: true }
      if (next === null) continue
      head = next
    }
    if (head === null) continue

    const lastBody = thread.comments.at(-1)?.text ?? ''
    const wanted = requestedReplacement(lastBody)
    const rep = await call('reply_comment', {
      id: artifactId,
      thread: tid,
      text: wanted ? `Updated to "${wanted}".` : `Updated as requested (v${head}).`,
    })
    if (turn.signal.aborted) return { reply: 'Stopped.', cancelled: true }
    if (rep.isError) continue
    const res = await call('resolve_comment', { id: artifactId, thread: tid })
    if (!res.isError) fixed += 1
  }

  const parts: string[] = []
  if (fixed > 0) parts.push(`${fixed} updated in v${head}`)
  if (asked > 0) parts.push(`${asked} waiting for your answer`)
  const remaining = threadIds.length - fixed - asked
  if (remaining > 0) parts.push(`${remaining} not updated`)
  return {
    reply: parts.length > 0 ? `Done: ${parts.join(', ')}.` : 'No matching comments found.',
    cancelled: false,
  }
}
