// Read-only renderer for cross-host proxied Bot deliverable artifacts (`page`, `document`,
// `sheet`, `slides`, `canvas`). Evaluates workbook formulas, formats currency/dates with Excel
// formats, draws charts, and clearly labels simplified slide previews with one-click export.

import { useEffect, useMemo, useState, type CSSProperties } from 'react'
import { Download04Icon, InformationCircleIcon } from '@hugeicons/core-free-icons'
import { useTranslation } from 'react-i18next'
import { ARTIFACT_ENTRY } from '@shared/artifact-files'
import { parseWorkbook, type Workbook } from '@shared/artifact-sheet'
import { parseDiagram } from '@shared/diagram/format'
import {
  parseDeck,
  slideTitleText,
  type Bullet,
  type Column,
  type Deck,
} from '@shared/artifact-slides'
import { CONTENT_ENTRIES, type ArtifactExportFormat } from '@shared/artifact-types'
import { WEB_ARTIFACT_FRAME_SANDBOX } from '@shared/artifacts'
import { Button } from '@renderer/components/ui/button'
import { Skeleton } from '@renderer/components/ui/skeleton'
import { Markdown } from '@renderer/features/session/markdown'
import { Glyph } from '@renderer/features/shell/glyph'
import { useDark } from '@renderer/hooks/use-dark'
import { PagePicture } from '@renderer/viewers/diagram/page-drawing'
import { SheetChartView } from '@renderer/viewers/sheet/chart'
import { drawingOf } from './use-diagram'
import { columnName, evaluateProxiedSheet, resolveProxiedCellTextColor } from './proxied-sheet-eval'
import { artifactProxyCacheKey, callArtifactFile, type ArtifactReadProxy } from './proxy'
import { readArtifactFailure, type ShownVersion, type ViewerError } from './use-artifact'

export function ProxiedArtifactPreview({
  id,
  shown,
  title,
  proxy,
  file,
  activeSheet: controlledSheet,
  onSelectSheet,
  onExportFormat,
  onError,
}: {
  id: string
  shown: ShownVersion
  title: string
  proxy: ArtifactReadProxy
  file: string | null
  activeSheet?: number
  onSelectSheet?: (index: number) => void
  onExportFormat?: (format: ArtifactExportFormat) => void
  onError?: (error: ViewerError) => void
}) {
  const { t } = useTranslation(['artifacts', 'yuyu'])
  const [content, setContent] = useState<{ key: string; text: string } | null>(null)
  const [localSheet, setLocalSheet] = useState(0)
  const [activeCanvasIdx, setActiveCanvasIdx] = useState(0)
  const activeSheet = controlledSheet ?? localSheet
  const selectSheet = onSelectSheet ?? setLocalSheet

  const canvasPages = useMemo(() => shown.canvas?.pages ?? [], [shown.canvas])
  const targetPath = useMemo(() => {
    if (shown.type === 'document') return CONTENT_ENTRIES.document
    if (shown.type === 'sheet') return CONTENT_ENTRIES.sheet
    if (shown.type === 'slides') return CONTENT_ENTRIES.slides
    if (shown.type === 'diagram') return CONTENT_ENTRIES.diagram
    if (shown.canvas && canvasPages.length > 0) {
      const page = canvasPages[Math.min(activeCanvasIdx, canvasPages.length - 1)]
      return page?.file ?? ARTIFACT_ENTRY
    }
    return file && shown.paths.has(file) ? file : ARTIFACT_ENTRY
  }, [shown.type, shown.canvas, shown.paths, canvasPages, activeCanvasIdx, file])

  const useInlineHtml = !shown.type && targetPath === ARTIFACT_ENTRY && Boolean(shown.html)
  const loadKey = `${artifactProxyCacheKey(proxy)}${id}@${shown.version}:${targetPath}`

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
        onSelectSheet={selectSheet}
        onExportXlsx={onExportFormat ? () => onExportFormat('xlsx') : undefined}
      />
    )
  }

  if (shown.type === 'slides') {
    return (
      <ProxiedSlidesPreview
        raw={loadedText}
        slideLabel={(n) => t('artifacts:deck.slide', { number: n })}
        onExportPptx={onExportFormat ? () => onExportFormat('pptx') : undefined}
      />
    )
  }

  if (shown.type === 'diagram') {
    return <ProxiedDiagramPreview raw={loadedText} />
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
              {page.name ?? t('artifacts:canvas.page', { number: page.number })}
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
  onExportXlsx,
}: {
  raw: string
  activeSheet: number
  onSelectSheet: (index: number) => void
  onExportXlsx?: () => void
}) {
  const { t } = useTranslation('yuyu')
  const dark = useDark()
  const book = useMemo<Workbook | null>(() => {
    const parsed = parseWorkbook(raw)
    return 'book' in parsed ? parsed.book : null
  }, [raw])

  const index = book ? Math.min(activeSheet, Math.max(0, book.sheets.length - 1)) : 0
  const sheet = book?.sheets[index]

  const evaluated = useMemo(() => (book ? evaluateProxiedSheet(book, index) : null), [book, index])

  if (!book || book.sheets.length === 0 || !sheet || !evaluated) {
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
      {(evaluated.hasUncalculatedFormulas ||
        evaluated.truncatedRows ||
        evaluated.truncatedCols) && (
        <div
          className="flex flex-wrap items-center justify-between gap-2 border-b border-(--border-subtle) bg-(--bg-subtle) px-3.5 py-2 text-small text-(--text-secondary)"
          role="status"
        >
          <span className="flex flex-wrap items-center gap-1.5">
            <Glyph icon={InformationCircleIcon} size={14} className="shrink-0 text-(--warning)" />
            <span>
              {[
                evaluated.truncatedRows && evaluated.truncatedCols
                  ? t('personalAgent.deliverables.sheetRowsAndColsTruncated', {
                      shownRows: evaluated.maxRow.toLocaleString(),
                      totalRows: evaluated.totalRows.toLocaleString(),
                      shownCols: evaluated.maxCol.toLocaleString(),
                      totalCols: evaluated.totalCols.toLocaleString(),
                    })
                  : evaluated.truncatedRows
                    ? t('personalAgent.deliverables.sheetRowsTruncated', {
                        shown: evaluated.maxRow.toLocaleString(),
                        total: evaluated.totalRows.toLocaleString(),
                      })
                    : evaluated.truncatedCols
                      ? t('personalAgent.deliverables.sheetColsTruncated', {
                          shown: evaluated.maxCol.toLocaleString(),
                          total: evaluated.totalCols.toLocaleString(),
                        })
                      : null,
                evaluated.hasUncalculatedFormulas
                  ? t('personalAgent.deliverables.sheetFormulaFallback')
                  : null,
              ]
                .filter(Boolean)
                .join(' ')}
            </span>
          </span>
          {onExportXlsx && (
            <Button type="button" variant="outline" size="xs" onClick={onExportXlsx}>
              <Glyph icon={Download04Icon} size={13} />
              {t('personalAgent.deliverables.exportExcel')}
            </Button>
          )}
        </div>
      )}
      <div className="min-h-0 flex-1 overflow-auto p-4">
        <table className="w-full border-collapse text-small">
          {evaluated.maxCol > 0 && (
            <thead>
              <tr className="border-b border-(--border-default) bg-(--bg-subtle)">
                <th className="w-10 border-r border-(--border-subtle) px-2 py-1 text-right text-caption font-normal text-(--text-tertiary)" />
                {Array.from({ length: evaluated.maxCol }, (_, cIdx) => {
                  const width = evaluated.colWidths.get(cIdx)
                  return (
                    <th
                      key={cIdx}
                      style={width ? { minWidth: `${Math.round(width)}px` } : undefined}
                      className="border-r border-(--border-subtle) px-2.5 py-1 text-left text-caption font-medium text-(--text-tertiary)"
                    >
                      {columnName(cIdx)}
                    </th>
                  )
                })}
              </tr>
            </thead>
          )}
          <tbody>
            {Array.from({ length: evaluated.maxRow }, (_, r) => {
              const rowNum = r + 1
              return (
                <tr key={rowNum} className="border-b border-(--border-subtle)">
                  <td className="border-r border-(--border-subtle) bg-(--bg-subtle) px-2 py-1.5 text-right text-caption text-(--text-tertiary)">
                    {rowNum}
                  </td>
                  {Array.from({ length: evaluated.maxCol }, (_, cIdx) => {
                    const key = `${rowNum}:${cIdx}`
                    if (evaluated.covered.has(key)) return null
                    const span = evaluated.merges.get(key)
                    const cell = evaluated.cellMap.get(key)
                    const align =
                      cell?.style.align ??
                      (cell?.kind === 'number'
                        ? 'right'
                        : cell?.kind === 'signal'
                          ? 'center'
                          : 'left')
                    const textColor = resolveProxiedCellTextColor(
                      cell?.style.color,
                      cell?.style.fill,
                      dark,
                    )
                    const cellStyle: CSSProperties = {
                      textAlign: align,
                      ...(cell?.style.bold ? { fontWeight: 600 } : {}),
                      ...(cell?.style.italic ? { fontStyle: 'italic' } : {}),
                      ...(textColor ? { color: textColor } : {}),
                      ...(cell?.style.fill ? { backgroundColor: cell.style.fill } : {}),
                      ...(cell?.style.wrap ? { whiteSpace: 'pre-wrap' } : { whiteSpace: 'nowrap' }),
                    }
                    return (
                      <td
                        key={cIdx}
                        rowSpan={span?.rowSpan}
                        colSpan={span?.colSpan}
                        style={cellStyle}
                        title={
                          cell?.uncalculated
                            ? t('personalAgent.deliverables.sheetFormulaFallback')
                            : undefined
                        }
                        className="border-r border-(--border-subtle) px-2.5 py-1.5 text-(--text-primary) tabular-nums"
                      >
                        {cell?.display ?? ''}
                      </td>
                    )
                  })}
                </tr>
              )
            })}
          </tbody>
        </table>
        {evaluated.charts.length > 0 && (
          <div className="mt-4 flex flex-col gap-4">
            {evaluated.charts.map((item, cIdx) => (
              <div
                key={cIdx}
                className="overflow-hidden rounded-lg border border-(--border-subtle) bg-(--bg-surface) p-3"
              >
                <SheetChartView
                  type={item.chart.type}
                  title={item.chart.title}
                  legend={item.chart.legend !== false}
                  data={item.data}
                  width={480}
                  height={260}
                />
              </div>
            ))}
          </div>
        )}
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
              <ul className="list-circle mt-1 space-y-0.5 pl-4">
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
  onExportPptx,
}: {
  raw: string
  slideLabel: (number: number) => string
  onExportPptx?: () => void
}) {
  const { t } = useTranslation('yuyu')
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
    <div className="flex h-full w-full flex-col">
      <div
        className="flex flex-wrap items-center justify-between gap-2 border-b border-(--border-subtle) bg-(--bg-subtle) px-3.5 py-2 text-small text-(--text-secondary)"
        role="status"
      >
        <span className="flex items-center gap-1.5">
          <Glyph icon={InformationCircleIcon} size={14} className="shrink-0" />
          <span>{t('personalAgent.deliverables.slidesOutlineNotice')}</span>
        </span>
        {onExportPptx && (
          <Button type="button" variant="outline" size="xs" onClick={onExportPptx}>
            <Glyph icon={Download04Icon} size={13} />
            {t('personalAgent.deliverables.exportPowerPoint')}
          </Button>
        )}
      </div>
      <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto p-5">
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
    </div>
  )
}

function ProxiedDiagramPreview({ raw }: { raw: string }) {
  const [pageIdx, setPageIdx] = useState(0)
  const parsed = useMemo(() => parseDiagram(raw), [raw])
  if ('problems' in parsed || parsed.diagram.pages.length === 0) {
    return (
      <pre className="h-full w-full overflow-auto p-4 text-small text-(--text-secondary)">
        {raw}
      </pre>
    )
  }
  const { pages } = parsed.diagram
  const current = pages[Math.min(pageIdx, pages.length - 1)]!
  const drawing = drawingOf(current)
  return (
    <div className="flex h-full w-full flex-col">
      {pages.length > 1 && (
        <div className="flex items-center gap-1.5 overflow-x-auto border-b border-(--border-subtle) px-3 py-1.5">
          {pages.map((page, index) => (
            <button
              key={page.id}
              type="button"
              className={
                index === pageIdx
                  ? 'rounded-md bg-(--bg-selected) px-2.5 py-1 text-small font-medium text-(--text-primary)'
                  : 'rounded-md px-2.5 py-1 text-small text-(--text-secondary) hover:bg-(--bg-hover)'
              }
              onClick={() => setPageIdx(index)}
            >
              {page.name}
            </button>
          ))}
        </div>
      )}
      <div className="flex min-h-0 flex-1 items-center justify-center overflow-auto p-6">
        <PagePicture drawing={drawing} title={current.name} />
      </div>
    </div>
  )
}
