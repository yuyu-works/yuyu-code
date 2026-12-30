// Words selected in a PDF's, a Word or a PowerPoint file's preview: the same Comment and Ask as a
// Markdown file's reading view, laid over the stage. The pages scroll under it, so a scroll drops
// them. A Bot's file column wraps its Markdown and code in one too, which scrolls with them.

import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { firstLineSelectionRect } from '@shared/selection-anchor'
import type { FilePassage } from './file-quote'
import {
  PassageActions,
  type PassageAgent,
  type PassageAt,
  type PassageComment,
} from './passage-actions'
import { cn } from '@renderer/lib/utils'
import { shouldShowSelectionActions } from './passage-send'

/** Chromium's `getSelection` on a shadow root, which the DOM types leave out. */
interface ShadowSelectableRoot extends ShadowRoot {
  getSelection?: () => Selection | null
}

interface SelectedPassage {
  passage: FilePassage
  at: PassageAt
  width: number
}

interface KeptSelectionComment extends SelectedPassage {
  text: string
}

const MAX_KEPT_DRAFTS = 32
const keptCommentDrafts = new Map<string, KeptSelectionComment>()

function readKeptDraft(draftKey: string | undefined): KeptSelectionComment | null {
  return draftKey ? (keptCommentDrafts.get(draftKey) ?? null) : null
}

function saveKeptDraft(draftKey: string, entry: KeptSelectionComment): void {
  keptCommentDrafts.delete(draftKey)
  keptCommentDrafts.set(draftKey, entry)
  if (keptCommentDrafts.size > MAX_KEPT_DRAFTS) {
    const oldest = keptCommentDrafts.keys().next().value
    if (oldest !== undefined) keptCommentDrafts.delete(oldest)
  }
}

/** Clears stashed selection comment drafts across files (used by tests). */
export function clearSelectionCommentDrafts(): void {
  keptCommentDrafts.clear()
}

export default function SelectionActions({
  path,
  draftKey,
  agent,
  canComment,
  commentDisabledReason = null,
  queued,
  onSelect,
  onComment,
  onAsk,
  flow = false,
  passageOf,
  children,
}: {
  /** The file as a quote names it. */
  path: string
  /** Optional owner+file scope that keeps an unfinished comment draft across switches. */
  draftKey?: string
  agent: PassageAgent | null
  canComment: boolean
  /** Shown when an open comment box can no longer send (e.g. host offline or Bot paused). */
  commentDisabledReason?: string | null
  queued: boolean
  onSelect?: (passage: FilePassage | null) => void
  onComment: PassageComment
  onAsk: (passage: FilePassage) => void
  /** The box is as tall as what it holds, instead of filling the stage. */
  flow?: boolean
  /** The passage a selected range is, for text whose lines are known; the words alone without it. */
  passageOf?: (range: Range) => FilePassage | null
  /** The stage, which fills the box, or the text in it. */
  children: ReactNode
}) {
  const box = useRef<HTMLDivElement>(null)
  const scopeKey = `${draftKey ?? ''}\0${path}`
  const [prevScope, setPrevScope] = useState(scopeKey)
  const [selected, setSelected] = useState<SelectedPassage | null>(() => {
    const kept = readKeptDraft(draftKey)
    return kept ? { passage: kept.passage, at: kept.at, width: kept.width } : null
  })
  // While a comment is written its words keep their place, though the focus took the selection.
  const [writing, setWriting] = useState(() => readKeptDraft(draftKey) !== null)
  const [initialDraft, setInitialDraft] = useState(() => readKeptDraft(draftKey)?.text ?? '')
  if (prevScope !== scopeKey) {
    const kept = readKeptDraft(draftKey)
    setPrevScope(scopeKey)
    setSelected(kept ? { passage: kept.passage, at: kept.at, width: kept.width } : null)
    setWriting(kept !== null)
    setInitialDraft(kept?.text ?? '')
  }
  const writingRef = useRef(writing)
  const onSelectRef = useRef(onSelect)
  const passageOfRef = useRef(passageOf)
  useLayoutEffect(() => {
    writingRef.current = writing
  }, [writing])
  useEffect(() => {
    onSelectRef.current = onSelect
    passageOfRef.current = passageOf
  })

  useEffect(() => {
    const root = box.current
    if (!root) return
    let frame = 0
    const read = () => {
      if (writingRef.current) return
      const selection = selectionIn(root)
      const range = selection?.rangeCount ? selection.getRangeAt(0) : null
      const inside = !!range && !range.collapsed && within(root, range.commonAncestorContainer)
      const text = inside ? (selection?.toString() ?? '').trim() : ''
      if (!range || text === '') {
        onSelectRef.current?.(null)
        return setSelected(null)
      }
      const passage = passageOfRef.current?.(range) ?? { lines: null, text }
      onSelectRef.current?.(passage)
      const rect = range.getBoundingClientRect()
      const firstLine = firstLineSelectionRect(range.getClientRects(), rect) ?? rect
      const origin = root.getBoundingClientRect()
      setSelected({
        passage,
        width: root.offsetWidth,
        at: {
          x: rect.left - origin.left,
          y: rect.top - origin.top,
          width: rect.width,
          height: rect.height,
          bar: {
            x: firstLine.left - origin.left,
            y: firstLine.top - origin.top,
            width: firstLine.width,
          },
          range: range.cloneRange(),
        },
      })
    }
    const later = () => {
      cancelAnimationFrame(frame)
      frame = requestAnimationFrame(read)
    }
    const changed = () => {
      // A selection that went away goes at once; a new one waits for the pointer.
      if (selectionIn(root)?.isCollapsed ?? true) later()
    }
    const scrolled = () => {
      if (!writingRef.current) setSelected(null)
    }
    // A drag often ends outside a narrow preview.
    document.addEventListener('mouseup', later)
    root.addEventListener('keyup', later)
    root.addEventListener('scroll', scrolled, true)
    document.addEventListener('selectionchange', changed)
    return () => {
      cancelAnimationFrame(frame)
      document.removeEventListener('mouseup', later)
      root.removeEventListener('keyup', later)
      root.removeEventListener('scroll', scrolled, true)
      document.removeEventListener('selectionchange', changed)
    }
  }, [])

  return (
    <div ref={box} className={cn(flow ? 'relative min-w-0 flex-none' : 'absolute inset-0')}>
      {children}
      {selected &&
        shouldShowSelectionActions({
          hasSelection: true,
          canComment,
          hasAgent: Boolean(agent),
          writing,
        }) && (
          <PassageActions
            key={`${scopeKey}\0${selected.passage.text}`}
            path={path}
            passage={selected.passage}
            at={selected.at}
            width={selected.width}
            agent={agent}
            canComment={canComment}
            commentDisabledReason={commentDisabledReason}
            queued={queued}
            initialWriting={writing}
            initialText={initialDraft}
            onDraftChange={(text) => {
              if (!draftKey) return
              if (text.trim()) {
                saveKeptDraft(draftKey, {
                  passage: selected.passage,
                  at: { ...selected.at, range: null },
                  width: selected.width,
                  text,
                })
              } else {
                keptCommentDrafts.delete(draftKey)
              }
            }}
            onComment={onComment}
            onAsk={(passage) => {
              window.getSelection()?.removeAllRanges()
              setSelected(null)
              onAsk(passage)
            }}
            onWriting={() => {
              writingRef.current = true
              setWriting(true)
            }}
            onClose={() => {
              if (draftKey) keptCommentDrafts.delete(draftKey)
              writingRef.current = false
              setWriting(false)
              setInitialDraft('')
              setSelected(null)
            }}
          />
        )}
    </div>
  )
}

/**
 * The selection as the previewed pages see it. Word's and PowerPoint's are drawn in a shadow root,
 * and outside it a selection of their words reads as collapsed at the root's host.
 */
function selectionIn(root: HTMLElement): Selection | null {
  const host = root.querySelector('[data-shadow-pages]')
  const shadow = host?.shadowRoot as ShadowSelectableRoot | null | undefined
  const inner = shadow?.getSelection?.()
  return inner?.rangeCount ? inner : window.getSelection()
}

/** Whether `node` is in `root`, also from inside a shadow root under it, as Word's pages are. */
function within(root: Node, node: Node | null): boolean {
  while (node) {
    if (root.contains(node)) return true
    const top = node.getRootNode()
    node = top instanceof ShadowRoot ? top.host : null
  }
  return false
}
