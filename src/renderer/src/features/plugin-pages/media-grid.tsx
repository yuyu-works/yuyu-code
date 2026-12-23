// The gallery grid: grouped by day with sticky date headers, true aspect-ratio placeholders,
// batch counts, missing thumbnail / original states, space warnings and cursor pagination.

import { Alert02Icon, Layers01Icon } from '@hugeicons/core-free-icons'
import { useTranslation } from 'react-i18next'
import type { PageButton, PageGridItem, PageMediaGrid } from '@shared/plugin-pages'
import { Button } from '@renderer/components/ui/button'
import { Spinner } from '@renderer/components/ui/spinner'
import { Glyph } from '@renderer/features/shell/glyph'
import { bytes as formatBytes } from '@renderer/lib/format'
import { useActionState, usePage } from './page-context'
import { PAGE_ICONS } from './page-icons'
import { MediaThumb } from './page-media'

const SPACE_WARN_RATIO = 0.8

function groupByDay(
  items: readonly PageGridItem[],
): { day: string | null; items: PageGridItem[] }[] {
  const groups: { day: string | null; items: PageGridItem[] }[] = []
  for (const item of items) {
    const day = item.day ?? null
    const last = groups.at(-1)
    if (last && last.day === day) last.items.push(item)
    else groups.push({ day, items: [item] })
  }
  return groups
}

function GridCard({ item, openAction }: { item: PageGridItem; openAction?: string }) {
  const { t } = useTranslation('plugin-pages')
  const open = useActionState(
    openAction ?? '',
    !openAction || item.state === 'originalMissing',
    item.id,
  )
  const missingNote =
    item.state === 'thumbnailMissing'
      ? t('grid.thumbnailMissing')
      : item.state === 'originalMissing'
        ? t('grid.originalMissing')
        : undefined
  const body = (
    <>
      <MediaThumb media={item} missing={missingNote ? <span>{missingNote}</span> : undefined}>
        {item.state === 'thumbnailMissing' && (
          <span className="kpp-grid__state" data-state="thumbnailMissing">
            {t('grid.thumbnailMissing')}
          </span>
        )}
        {item.state === 'originalMissing' && (
          <span className="kpp-grid__state" data-state="originalMissing">
            {t('grid.originalMissing')}
          </span>
        )}
        {item.batch && item.batch > 1 && (
          <span
            className="kpp-grid__batch"
            aria-label={t('grid.batchCount', { count: item.batch })}
          >
            <Glyph icon={Layers01Icon} size={11} />
            <span>{item.batch}</span>
          </span>
        )}
      </MediaThumb>
    </>
  )
  if (!openAction) {
    return (
      <div className="kpp-grid__item" data-kpp-focus={item.id}>
        {body}
      </div>
    )
  }
  return (
    <button
      type="button"
      className="kpp-grid__item kpp-grid__btn"
      data-kpp-focus={item.id}
      disabled={open.disabled}
      aria-label={item.alt || t('grid.openItem')}
      onClick={open.press}
    >
      {body}
    </button>
  )
}

function SpaceAction({ button }: { button: PageButton }) {
  const { t } = useTranslation('plugin-pages')
  const action = useActionState(button.action, button.disabled)
  const variant =
    button.variant === 'primary'
      ? 'default'
      : button.variant === 'danger'
        ? 'destructive-outline'
        : button.variant === 'quiet'
          ? 'quiet'
          : 'outline'
  const note = button.hint ?? (button.cost === 'maybe' ? t('summary.maybeCost') : undefined)
  const btn = (
    <Button size="xs" variant={variant} disabled={action.disabled} onClick={action.press}>
      {action.running ? (
        <Spinner className="size-3" />
      ) : (
        button.icon && <Glyph icon={PAGE_ICONS[button.icon]} size={13} data-icon="inline-start" />
      )}
      {button.label}
    </Button>
  )
  if (!note) return btn
  return (
    <span className="kpp-btn-wrap">
      {btn}
      <span className="kpp-btn-hint" data-cost={button.cost === 'maybe' || undefined}>
        {note}
      </span>
    </span>
  )
}

export function MediaGrid({ node }: { node: PageMediaGrid }) {
  const { t } = useTranslation('plugin-pages')
  const page = usePage()
  const next = useActionState(node.next ?? '', !node.next)
  const ratio = node.space && node.space.limit > 0 ? node.space.used / node.space.limit : 0
  const showSpace = Boolean(node.space && ratio >= SPACE_WARN_RATIO)
  const groups =
    node.groupBy === 'day' ? groupByDay(node.items) : [{ day: null, items: node.items }]
  return (
    <div className="kpp-grid-wrap" data-narrow={page.widthClass === 'narrow' || undefined}>
      {showSpace && node.space && (
        <div className="kpp-space" role="status">
          <span className="kpp-space__info">
            <Glyph icon={Alert02Icon} size={14} />
            <span>
              {t('grid.spaceNearLimit', {
                used: formatBytes(node.space.used),
                limit: formatBytes(node.space.limit),
              })}
            </span>
          </span>
          {node.spaceActions && node.spaceActions.length > 0 && (
            <span className="kpp-space__actions">
              {node.spaceActions.map((button) => (
                <SpaceAction key={button.action} button={button} />
              ))}
            </span>
          )}
        </div>
      )}
      {groups.map((group, gi) => (
        <section key={group.day ?? `g-${gi}`} className="kpp-grid-group">
          {group.day && <h3 className="kpp-grid__day">{group.day}</h3>}
          <div className="kpp-grid">
            {group.items.map((item) => (
              <GridCard key={item.id} item={item} openAction={node.open} />
            ))}
          </div>
        </section>
      ))}
      {node.next && (
        <div className="kpp-grid__more">
          <Button
            variant="outline"
            size="sm"
            disabled={next.disabled}
            onClick={() => page.run(node.next!, { next: true })}
          >
            {next.running && <Spinner className="size-3.5" />}
            {t('grid.loadMore')}
          </Button>
        </div>
      )}
    </div>
  )
}
