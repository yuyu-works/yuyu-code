// Read-only renderer for cross-host proxied Bot deliverable artifacts (`page`, `document`,
// `sheet`, `slides`, `canvas`). Uses `artifacts.file` over the Bot Home Host proxy instead of
// opening a direct HTTP frame on an unreachable peer host.

import { useEffect, useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { ARTIFACT_ENTRY } from '@shared/artifact-files'
import { parseWorkbook, type CellInput, type Workbook } from '@shared/artifact-sheet'
import {
  parseDeck,
  slideTitleText,
  type Bullet,
  type Column,
  type Deck,
} from '@shared/artifact-slides'
import { CONTENT_ENTRIES } from '@shared/artifact-types'
import { WEB_ARTIFACT_FRAME_SANDBOX } from '@shared/artifacts'
import { Skeleton } from '@renderer/components/ui/skeleton'
import { Markdown } from '@renderer/features/session/markdown'
import { callArtifactFile, type ArtifactReadProxy } from './proxy'
import { readArtifactFailure, type ShownVersion, type ViewerError } from './use-artifact'

const A1_RE = /^([A-Z]+)(\d+)$/i

function colLettersToIndex(letters: string): number {
  let col = 0
  for (const ch of letters.toUpperCase()) {
    col = col * 26 + (ch.charCodeAt(0) - 64)
  }
  return col - 1
}

function colIndexToLetters(index: number): string {
  let n = index + 1
  let out = ''
  while (n > 0) {
    const rem = (n - 1) % 26
    out = String.fromCharCode(65 + rem) + out
    n = Math.floor((n - 1) / 26)
  }
  return out
}

function cellDisplay(input: CellInput | undefined): string {
  if (input === null || input === undefined) return ''
  if (typeof input === 'object') {
    if (input.v !== undefined && input.v !== null) return String(input.v)
    if (typeof input.f === 'string') return input.f
    return ''
  }
  return String(input)
}

export function ProxiedArtifactPreview({
  id,
  shown,
  title,
  proxy,
  file,
  onError,
}: {
  id: string
  shown: ShownVersion
  title: string
  proxy: ArtifactReadProxy
  file: string | null
  onError?: (error: ViewerError) => void
}) {
  const { t } = useTranslation('artifacts')
  const [content, setContent] = useState<{ key: string; text: string } | null>(null)
  const [activeSheet, setActiveSheet] = useState(0)
  const [activeCanvasIdx, setActiveCanvasIdx] = useState(0)

  const canvasPages = useMemo(() => shown.canvas?.pages ?? [], [shown.canvas])
  const targetPath = useMemo(() => {
    if (shown.type === 'document') return CONTENT_ENTRIES.document
    if (shown.type === 'sheet') return CONTENT_ENTRIES.sheet
    if (shown.type === 'slides') return CONTENT_ENTRIES.slides
    if (shown.canvas && canvasPages.length > 0) {
      const page = canvasPages[Math.min(activeCanvasIdx, canvasPages.length - 1)]
      return page?.file ?? ARTIFACT_ENTRY
    }
    return file && shown.paths.has(file) ? file : ARTIFACT_ENTRY
  }, [shown.type, shown.canvas, shown.paths, canvasPages, activeCanvasIdx, file])

  const useInlineHtml = !shown.type && targetPath === ARTIFACT_ENTRY && Boolean(shown.html)
  const loadKey = `${proxy.viaHostId ?? 'local'}:${proxy.hostId}:${id}@${shown.version}:${targetPath}`

  useEffect(() => {
    if (useInlineHtml) return
    let live = true
    void callArtifactFile(id, shown.version, targetPath, proxy)
      .then(({ bytes }) => {
        if (!live) return
        setContent({ key: loadKey, text: new TextDecoder().decode(bytes) })
      })
      .catch((reason: unknown) => {
        if (live) onError?.(readArtifactFailure(reason))
      })
    return () => {
      live = false
    }
  }, [id, shown.version, targetPath, proxy, useInlineHtml, loadKey, onError])

  const loadedText = useInlineHtml
    ? (shown.html ?? '')
    : content?.key === loadKey
      ? content.text
      : null

  if (loadedText === null) {
    return (
      <div className="flex flex-col gap-3 p-6">
        <Skeleton className="h-6 w-48" />
        <Skeleton className="h-44 w-full" />
        <Skeleton className="h-24 w-3/4" />
      </div>
    )
  }

  if (shown.type === 'document') {
    return (
      <div className="h-full w-full overflow-y-auto px-6 py-5">
        <div className="mx-auto max-w-[720px]">
          <Markdown markdown={loadedText} />
        </div>
      </div>
    )
  }

  if (shown.type === 'sheet') {
    return (
      <ProxiedSheetPreview
        raw={loadedText}
        activeSheet={activeSheet}
        onSelectSheet={setActiveSheet}
      />
    )
  }

  if (shown.type === 'slides') {
    return (
      <ProxiedSlidesPreview raw={loadedText} slideLabel={(n) => t('deck.slide', { number: n })} />
    )
  }

  return (
    <div className="flex h-full w-full flex-col">
      {shown.canvas && canvasPages.length > 1 && (
        <div className="flex items-center gap-1.5 overflow-x-auto border-b border-(--border-subtle) px-3 py-1.5">
          {canvasPages.map((page, index) => (
            <button
              key={page.id ?? `${page.group}.${page.index}`}
              type="button"
              className={
                index === activeCanvasIdx
                  ? 'rounded-md bg-(--bg-selected) px-2.5 py-1 text-small font-medium text-(--text-primary)'
                  : 'rounded-md px-2.5 py-1 text-small text-(--text-secondary) hover:bg-(--bg-hover)'
              }
              onClick={() => setActiveCanvasIdx(index)}
            >
              {page.name ?? t('canvas.page', { number: page.number })}
            </button>
          ))}
        </div>
      )}
      <iframe
        key={loadKey}
        srcDoc={loadedText}
        title={title}
        sandbox={WEB_ARTIFACT_FRAME_SANDBOX}
        allow=""
        referrerPolicy="no-referrer"
        className="min-h-0 w-full flex-1 border-0 bg-(--bg-surface)"
      />
    </div>
  )
}

function ProxiedSheetPreview({
  raw,
  activeSheet,
  onSelectSheet,
}: {
  raw: string
  activeSheet: number
  onSelectSheet: (index: number) => void
}) {
  const book = useMemo<Workbook | null>(() => {
    const parsed = parseWorkbook(raw)
    return 'book' in parsed ? parsed.book : null
  }, [raw])

  const index = book ? Math.min(activeSheet, Math.max(0, book.sheets.length - 1)) : 0
  const sheet = book?.sheets[index]

  const grid = useMemo(() => {
    if (!sheet) return { maxRow: 0, maxCol: 0, cells: new Map<string, string>() }
    let maxRow = 0
    let maxCol = 0
    const cells = new Map<string, string>()
    for (const [addr, val] of Object.entries(sheet.cells ?? {})) {
      const m = A1_RE.exec(addr)
      if (!m) continue
      const col = colLettersToIndex(m[1]!)
      const row = Number(m[2]!)
      if (row <= 0 || col < 0) continue
      maxRow = Math.max(maxRow, row)
      maxCol = Math.max(maxCol, col + 1)
      cells.set(`${row}:${col}`, cellDisplay(val))
    }
    return { maxRow: Math.min(maxRow, 500), maxCol: Math.min(maxCol, 50), cells }
  }, [sheet])

  if (!book || book.sheets.length === 0 || !sheet) {
    return (
      <pre className="h-full w-full overflow-auto p-4 text-small text-(--text-secondary)">
        {raw}
      </pre>
    )
  }

  return (
    <div className="flex h-full w-full flex-col">
      {book.sheets.length > 1 && (
        <div className="flex items-center gap-1.5 overflow-x-auto border-b border-(--border-subtle) px-3 py-1.5">
          {book.sheets.map((item, i) => (
            <button
              key={`${item.name}:${i}`}
              type="button"
              className={
                i === index
                  ? 'rounded-md bg-(--bg-selected) px-2.5 py-1 text-small font-medium text-(--text-primary)'
                  : 'rounded-md px-2.5 py-1 text-small text-(--text-secondary) hover:bg-(--bg-hover)'
              }
              onClick={() => onSelectSheet(i)}
            >
              {item.name}
            </button>
          ))}
        </div>
      )}
      <div className="min-h-0 flex-1 overflow-auto p-4">
        <table className="w-full border-collapse text-small">
          {grid.maxCol > 0 && (
            <thead>
              <tr className="border-b border-(--border-default) bg-(--bg-subtle)">
                <th className="w-10 border-r border-(--border-subtle) px-2 py-1 text-right text-caption font-normal text-(--text-tertiary)" />
                {Array.from({ length: grid.maxCol }, (_, cIdx) => (
                  <th
                    key={cIdx}
                    className="border-r border-(--border-subtle) px-2.5 py-1 text-left text-caption font-medium text-(--text-tertiary)"
                  >
                    {colIndexToLetters(cIdx)}
                  </th>
                ))}
              </tr>
            </thead>
          )}
          <tbody>
            {Array.from({ length: grid.maxRow }, (_, r) => {
              const rowNum = r + 1
              return (
                <tr key={rowNum} className="border-b border-(--border-subtle)">
                  <td className="border-r border-(--border-subtle) bg-(--bg-subtle) px-2 py-1.5 text-right text-caption text-(--text-tertiary)">
                    {rowNum}
                  </td>
                  {Array.from({ length: grid.maxCol }, (_, cIdx) => (
                    <td
                      key={cIdx}
                      className="border-r border-(--border-subtle) px-2.5 py-1.5 text-(--text-primary)"
                    >
                      {grid.cells.get(`${rowNum}:${cIdx}`) ?? ''}
                    </td>
                  ))}
                </tr>
              )
            })}
          </tbody>
        </table>
      </div>
    </div>
  )
}

function BulletList({ items }: { items: readonly Bullet[] }) {
  return (
    <ul className="mt-2 list-disc space-y-1 pl-5 text-small text-(--text-secondary)">
      {items.map((item, idx) =>
        typeof item === 'string' ? (
          <li key={idx}>{item}</li>
        ) : (
          <li key={idx}>
            <span>{item.text}</span>
            {item.bullets.length > 0 && (
              <ul className="mt-1 list-circle space-y-0.5 pl-4">
                {item.bullets.map((sub, subIdx) => (
                  <li key={subIdx}>{sub}</li>
                ))}
              </ul>
            )}
          </li>
        ),
      )}
    </ul>
  )
}

function SlideColumnView({ column }: { column: Column }) {
  return (
    <div className="min-w-0 flex-1">
      {column.heading && (
        <h4 className="text-small font-semibold text-(--text-primary)">{column.heading}</h4>
      )}
      {column.text && (
        <p className="mt-1 whitespace-pre-wrap text-small text-(--text-secondary)">{column.text}</p>
      )}
      {column.bullets && column.bullets.length > 0 && <BulletList items={column.bullets} />}
    </div>
  )
}

function ProxiedSlidesPreview({
  raw,
  slideLabel,
}: {
  raw: string
  slideLabel: (number: number) => string
}) {
  const deck = useMemo<Deck | null>(() => {
    const parsed = parseDeck(raw)
    return 'deck' in parsed ? parsed.deck : null
  }, [raw])

  if (!deck) {
    return (
      <pre className="h-full w-full overflow-auto p-4 text-small text-(--text-secondary)">
        {raw}
      </pre>
    )
  }

  return (
    <div className="flex h-full w-full flex-col gap-4 overflow-y-auto p-5">
      {deck.slides.map((slide, idx) => {
        const heading = slideTitleText(slide) ?? slideLabel(idx + 1)
        return (
          <article
            key={idx}
            className="rounded-lg border border-(--border-subtle) bg-(--bg-surface) p-5 shadow-xs"
          >
            <div className="mb-1 text-caption text-(--text-tertiary)">{slideLabel(idx + 1)}</div>
            <h3 className="text-base font-semibold text-(--text-primary)">{heading}</h3>
            {(slide.layout === 'title' || slide.layout === 'section') && slide.subtitle && (
              <p className="mt-1.5 text-small text-(--text-secondary)">{slide.subtitle}</p>
            )}
            {slide.layout === 'bullets' && slide.bullets.length > 0 && (
              <BulletList items={slide.bullets} />
            )}
            {slide.layout === 'two-column' && (
              <div className="mt-2.5 flex flex-col gap-4 sm:flex-row">
                <SlideColumnView column={slide.left} />
                <SlideColumnView column={slide.right} />
              </div>
            )}
            {slide.layout === 'quote' && (
              <blockquote className="mt-2 border-l-2 border-(--border-default) pl-3 text-small text-(--text-secondary)">
                <p>{slide.quote}</p>
                {slide.attribution && (
                  <footer className="mt-1 text-caption text-(--text-tertiary)">
                    — {slide.attribution}
                  </footer>
                )}
              </blockquote>
            )}
            {slide.layout === 'stats' && slide.stats.length > 0 && (
              <div className="mt-3 grid grid-cols-2 gap-3 sm:grid-cols-4">
                {slide.stats.map((stat, sIdx) => (
                  <div
                    key={sIdx}
                    className="rounded-md border border-(--border-subtle) bg-(--bg-subtle) px-3 py-2"
                  >
                    <div className="text-base font-semibold text-(--text-primary)">
                      {stat.value}
                    </div>
                    {stat.label && (
                      <div className="text-caption text-(--text-tertiary)">{stat.label}</div>
                    )}
                  </div>
                ))}
              </div>
            )}
            {slide.layout === 'table' && (
              <div className="mt-3 overflow-x-auto">
                <table className="w-full border-collapse text-small">
                  <thead>
                    <tr className="border-b border-(--border-default)">
                      {slide.columns.map((col, cIdx) => (
                        <th
                          key={cIdx}
                          className="px-2.5 py-1.5 text-left font-medium text-(--text-primary)"
                        >
                          {col}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {slide.rows.map((row, rIdx) => (
                      <tr key={rIdx} className="border-b border-(--border-subtle)">
                        {row.map((cell, cIdx) => (
                          <td key={cIdx} className="px-2.5 py-1.5 text-(--text-secondary)">
                            {cell}
                          </td>
                        ))}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
            {slide.notes && (
              <p className="mt-3 border-t border-(--border-subtle) pt-2 text-caption text-(--text-tertiary)">
                {slide.notes}
              </p>
            )}
          </article>
        )
      })}
    </div>
  )
}
