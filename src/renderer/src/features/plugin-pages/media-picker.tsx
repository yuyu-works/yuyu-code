// Reference images in the order they go to the service: the number on each is its place. They are
// put in order by dragging or with the keyboard, and removed one by one; the page sends the order
// the user left. Past the service's limit the extra ones are marked and nothing runs until they go.

import { DragDropProvider, type DragEndEvent } from '@dnd-kit/react'
import { isSortable, useSortable } from '@dnd-kit/react/sortable'
import {
  ArrowLeft01Icon,
  ArrowRight01Icon,
  Cancel01Icon,
  ImageAdd02Icon,
} from '@hugeicons/core-free-icons'
import { useTranslation } from 'react-i18next'
import type { PageMedia, PageMediaPicker } from '@shared/plugin-pages'
import { tabSensors } from '@renderer/components/tab-sensors'
import { Button } from '@renderer/components/ui/button'
import { Skeleton } from '@renderer/components/ui/skeleton'
import { Glyph } from '@renderer/features/shell/glyph'
import { useActionState, usePage } from './page-context'
import { MediaThumb } from './page-media'
import { pickedItems } from './media-picker-model'

type Picker = Omit<PageMediaPicker, 'type'>

function Thumb({
  item,
  index,
  count,
  over,
  reorderable,
  narrow,
  onMove,
  onRemove,
}: {
  item: PageMedia
  index: number
  count: number
  over: boolean
  reorderable: boolean
  narrow: boolean
  onMove(to: number): void
  onRemove(): void
}) {
  const { t } = useTranslation('plugin-pages')
  const { ref, handleRef, isDragging } = useSortable({
    id: item.ref,
    index,
    disabled: !reorderable,
  })
  const place = index + 1
  return (
    <li
      ref={ref}
      className="kpp-pick"
      data-over={over || undefined}
      data-dragging={isDragging || undefined}
    >
      <button
        ref={handleRef}
        type="button"
        className="kpp-pick__thumb"
        aria-label={t('media.item', { place, count })}
        aria-keyshortcuts={reorderable ? 'Alt+ArrowLeft Alt+ArrowRight Delete' : 'Delete'}
        onKeyDown={(event) => {
          if (event.key === 'Delete' || event.key === 'Backspace') {
            event.preventDefault()
            onRemove()
          } else if (reorderable && event.altKey && event.key === 'ArrowLeft' && index > 0) {
            event.preventDefault()
            onMove(index - 1)
          } else if (
            reorderable &&
            event.altKey &&
            event.key === 'ArrowRight' &&
            index < count - 1
          ) {
            event.preventDefault()
            onMove(index + 1)
          }
        }}
      >
        <MediaThumb media={item} missing={null} />
        <span className="kpp-pick__place" aria-hidden>
          {place}
        </span>
      </button>
      <button
        type="button"
        className="kpp-pick__remove"
        aria-label={t('media.remove', { place })}
        title={t('media.remove', { place })}
        onClick={onRemove}
      >
        <Glyph icon={Cancel01Icon} size={11} />
      </button>
      {narrow && reorderable && count > 1 && (
        <span className="kpp-pick__moves">
          <Button
            variant="quiet"
            size="icon-xs"
            aria-label={t('media.earlier', { place })}
            disabled={index === 0}
            onClick={() => onMove(index - 1)}
          >
            <Glyph icon={ArrowLeft01Icon} size={12} />
          </Button>
          <Button
            variant="quiet"
            size="icon-xs"
            aria-label={t('media.later', { place })}
            disabled={index === count - 1}
            onClick={() => onMove(index + 1)}
          >
            <Glyph icon={ArrowRight01Icon} size={12} />
          </Button>
        </span>
      )}
    </li>
  )
}

/** The images a picker holds, with Add when the page offers it. */
export function MediaStrip({ picker, compact }: { picker: Picker; compact?: boolean }) {
  const { t } = useTranslation('plugin-pages')
  const page = usePage()
  const items = pickedItems(picker, page.values[picker.id])
  const over = Math.max(0, items.length - picker.maxItems)
  const incoming = picker.add && page.picking?.action === picker.add ? page.picking.count : 0
  const add = useActionState(picker.add ?? '', !picker.add || items.length >= picker.maxItems)
  const set = (next: PageMedia[]) =>
    page.setValue(
      picker.id,
      next.map((item) => item.ref),
    )
  const remove = (gone: PageMedia[]) => {
    set(items.filter((item) => !gone.includes(item)))
    page.release(gone.map((item) => item.ref))
  }
  const move = (from: number, to: number) =>
    set(items.toSpliced(from, 1).toSpliced(to, 0, items[from]!))
  const dragEnded = (event: DragEndEvent) => {
    const source = event.operation.source ?? null
    if (event.canceled || !isSortable(source) || source.index === source.initialIndex) return
    move(source.initialIndex, source.index)
  }
  if (items.length === 0 && !picker.add) return null
  return (
    <div className="kpp-strip" data-compact={compact || undefined}>
      {items.length + incoming > 0 && (
        <DragDropProvider sensors={tabSensors} onDragEnd={dragEnded}>
          <ol className="kpp-strip__list" aria-label={t('media.list', { count: items.length })}>
            {items.map((item, i) => (
              <Thumb
                key={item.ref}
                item={item}
                index={i}
                count={items.length}
                over={i >= picker.maxItems}
                reorderable={picker.reorderable === true}
                narrow={page.widthClass === 'narrow'}
                onMove={(to) => move(i, to)}
                onRemove={() => remove([item])}
              />
            ))}
            {Array.from({ length: incoming }, (_, i) => (
              <li key={`incoming-${i}`} className="kpp-pick" aria-hidden>
                <Skeleton className="kpp-pick__incoming" />
              </li>
            ))}
          </ol>
        </DragDropProvider>
      )}
      {picker.add && (
        <span className="sr-only" role="status">
          {incoming > 0 && t('media.adding', { count: incoming })}
        </span>
      )}
      {!compact && picker.add && (
        <Button variant="outline" size="sm" disabled={add.disabled} onClick={add.press}>
          <Glyph icon={ImageAdd02Icon} size={14} data-icon="inline-start" />
          {t('media.add')}
        </Button>
      )}
      {over > 0 && (
        <p className="kpp-strip__over" role="status">
          <span>{t('media.over', { max: picker.maxItems, count: over })}</span>
          <Button variant="quiet" size="xs" onClick={() => remove(items.slice(picker.maxItems))}>
            {t('media.removeExtra', { count: over })}
          </Button>
        </p>
      )}
    </div>
  )
}
