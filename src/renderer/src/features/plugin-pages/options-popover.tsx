// A run's settings folded into one line, opened as a popover: shapes for the aspect ratio, segments
// for counts and quality, pictures for styles, and one line at the foot that says which service
// runs it. A choice the service cannot take is greyed with its reason.

import { useState } from 'react'
import { ArrowDown01Icon, InformationCircleIcon } from '@hugeicons/core-free-icons'
import { useTranslation } from 'react-i18next'
import type { PageOption, PageOptionGroup, PageOptionsPopover } from '@shared/plugin-pages'
import { Popover, PopoverContent, PopoverTrigger } from '@renderer/components/ui/popover'
import { Glyph } from '@renderer/features/shell/glyph'
import { usePage } from './page-context'
import { Segments } from './page-fields'
import { MediaThumb } from './page-media'

type Options = Omit<PageOptionsPopover, 'type'>

function chosen(group: PageOptionGroup, value: unknown): PageOption | undefined {
  return group.options.find((option) => option.value === value)
}

/** The shape of a ratio, at most `size` on its long side. */
function Shape({ ratio, size = 14 }: { ratio?: [number, number]; size?: number }) {
  const [w, h] = ratio ?? [1, 1]
  const scale = size / Math.max(w, h)
  return (
    <span
      aria-hidden
      className="kpp-shape"
      style={{
        width: Math.max(4, Math.round(w * scale)),
        height: Math.max(4, Math.round(h * scale)),
      }}
    />
  )
}

function Group({ group }: { group: PageOptionGroup }) {
  const page = usePage()
  const value = String(page.values[group.id] ?? '')
  const set = (next: string) => page.setValue(group.id, next)
  if (group.kind === 'shape' || group.kind === 'picture') {
    return (
      <fieldset className="kpp-opts__group">
        <legend>{group.label}</legend>
        <div
          className="kpp-opts__tiles"
          data-kind={group.kind}
          role="radiogroup"
          aria-label={group.label}
        >
          {group.options.map((option) => (
            <button
              key={option.value}
              type="button"
              role="radio"
              aria-checked={value === option.value}
              disabled={option.disabled}
              title={option.disabled ? option.reason : undefined}
              className="kpp-opts__tile"
              onClick={() => set(option.value)}
            >
              {group.kind === 'shape' ? (
                <span className="kpp-opts__shape">
                  <Shape ratio={option.ratio} size={22} />
                </span>
              ) : option.image ? (
                <MediaThumb media={option.image} className="kpp-opts__picture" />
              ) : (
                <span className="kpp-opts__picture" data-none="" />
              )}
              <span className="kpp-opts__name">{option.label}</span>
              {option.hint && <small>{option.hint}</small>}
            </button>
          ))}
        </div>
        {group.note && <p className="kpp-opts__note">{group.note}</p>}
      </fieldset>
    )
  }
  return (
    <fieldset className="kpp-opts__group">
      <legend>{group.label}</legend>
      <Segments value={value} options={group.options} label={group.label} onChange={set} />
      {group.note && <p className="kpp-opts__note">{group.note}</p>}
    </fieldset>
  )
}

/** One line for the chosen settings, which opens them. */
export function OptionsButton({ options, label }: { options: Options; label?: string }) {
  const { t } = useTranslation('plugin-pages')
  const page = usePage()
  const [open, setOpen] = useState(false)
  const shapeGroup = options.groups.find((group) => group.kind === 'shape')
  const shape = shapeGroup && chosen(shapeGroup, page.values[shapeGroup.id])
  const summary = options.groups
    .map((group) => {
      const option = chosen(group, page.values[group.id])
      if (!option) return null
      return group.kind === 'shape' && option.hint ? `${option.label} ${option.hint}` : option.label
    })
    .filter(Boolean)
    .join(' · ')
  // Segments sit side by side when there is room; the shapes and pictures take a row each.
  const segments = options.groups.filter((group) => !group.kind || group.kind === 'segmented')
  const tiles = options.groups.filter((group) => group.kind === 'shape' || group.kind === 'picture')
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger
        render={
          <button
            type="button"
            className="kpp-chip"
            aria-label={t('options.open', { summary: summary || label || t('options.title') })}
          />
        }
      >
        {shape && <Shape ratio={shape.ratio} />}
        <span className="kpp-chip__text">{summary || label || t('options.title')}</span>
        <Glyph icon={ArrowDown01Icon} size={12} />
      </PopoverTrigger>
      <PopoverContent
        side="top"
        align="start"
        sideOffset={8}
        className="kpp-opts"
        data-narrow={page.widthClass === 'narrow' || undefined}
        aria-label={t('options.title')}
      >
        {options.changed && (
          <p className="kpp-opts__changed" role="status">
            {options.changed}
          </p>
        )}
        {tiles
          .filter((group) => group.kind === 'shape')
          .map((group) => (
            <Group key={group.id} group={group} />
          ))}
        {segments.length > 0 && (
          <div className="kpp-opts__row">
            {segments.map((group) => (
              <Group key={group.id} group={group} />
            ))}
          </div>
        )}
        {tiles
          .filter((group) => group.kind === 'picture')
          .map((group) => (
            <Group key={group.id} group={group} />
          ))}
        {options.note && (
          <p className="kpp-opts__foot">
            <Glyph icon={InformationCircleIcon} size={14} />
            <span>{options.note}</span>
          </p>
        )}
      </PopoverContent>
    </Popover>
  )
}
