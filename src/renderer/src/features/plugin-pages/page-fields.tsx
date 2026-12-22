// The fields a page may draw. Every one is plain text to the page: none is ever a password box,
// and text that looks like a key gets a warning before anything is sent.

import { useId, type ReactNode } from 'react'
import { Alert02Icon } from '@hugeicons/core-free-icons'
import { useTranslation } from 'react-i18next'
import {
  looksLikeSecretText,
  type PageNumberField,
  type PageOption,
  type PageSegmented,
  type PageSelect,
  type PageSwitch,
  type PageTextArea,
  type PageTextInput,
} from '@shared/plugin-pages'
import { Input } from '@renderer/components/ui/input'
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@renderer/components/ui/select'
import { Switch } from '@renderer/components/ui/switch'
import { Textarea } from '@renderer/components/ui/textarea'
import { ToggleGroup, ToggleGroupItem } from '@renderer/components/ui/toggle-group'
import { Tooltip, TooltipContent, TooltipTrigger } from '@renderer/components/ui/tooltip'
import { Glyph } from '@renderer/features/shell/glyph'
import { usePage } from './page-context'

/** Under a field whose text looks like an API key: say so, and where a key belongs. */
export function SecretHint({ text }: { text: string }) {
  const { t } = useTranslation('plugin-pages')
  if (!looksLikeSecretText(text)) return null
  return (
    <p className="kpp-secret" role="alert">
      <Glyph icon={Alert02Icon} size={14} />
      <span>{t('field.secret')}</span>
    </p>
  )
}

function Row({
  id,
  label,
  description,
  block,
  children,
}: {
  id: string
  label?: string
  description?: string
  block?: boolean
  children: ReactNode
}) {
  if (!label && !description)
    return (
      <div className="kpp-field" data-bare="">
        {children}
      </div>
    )
  return (
    <div className="kpp-field" data-block={block || undefined}>
      <span className="kpp-field__label">
        {label && <b id={`${id}-label`}>{label}</b>}
        {description && <small>{description}</small>}
      </span>
      <span className="kpp-field__control">{children}</span>
    </div>
  )
}

export function TextInputField({ node }: { node: PageTextInput }) {
  const page = usePage()
  const id = useId()
  const value = String(page.values[node.id] ?? '')
  return (
    <Row id={id} label={node.label} description={node.description} block>
      <Input
        data-kpp-field={node.id}
        // Plugins never get a masked box: a key belongs in the host's protected settings.
        type="text"
        value={value}
        maxLength={node.maxLength}
        placeholder={node.placeholder}
        aria-labelledby={node.label ? `${id}-label` : undefined}
        aria-label={node.label ? undefined : node.placeholder}
        autoComplete="off"
        spellCheck={false}
        onChange={(event) => page.setValue(node.id, event.target.value)}
      />
      <SecretHint text={value} />
    </Row>
  )
}

export function TextAreaField({ node }: { node: PageTextArea }) {
  const page = usePage()
  const id = useId()
  const value = String(page.values[node.id] ?? '')
  return (
    <Row id={id} label={node.label} description={node.description} block>
      <Textarea
        data-kpp-field={node.id}
        value={value}
        rows={node.rows ?? 3}
        maxLength={node.maxLength}
        placeholder={node.placeholder}
        aria-labelledby={node.label ? `${id}-label` : undefined}
        aria-label={node.label ? undefined : node.placeholder}
        autoComplete="off"
        onChange={(event) => page.setValue(node.id, event.target.value)}
      />
      <SecretHint text={value} />
    </Row>
  )
}

export function NumberFieldInput({ node }: { node: PageNumberField }) {
  const page = usePage()
  const id = useId()
  const value = page.values[node.id]
  return (
    <Row id={id} label={node.label} description={node.description}>
      <Input
        type="number"
        className="kpp-number"
        value={typeof value === 'number' ? value : ''}
        min={node.min}
        max={node.max}
        step={node.step}
        aria-labelledby={node.label ? `${id}-label` : undefined}
        onChange={(event) => {
          const next = event.target.valueAsNumber
          if (Number.isFinite(next)) page.setValue(node.id, next)
        }}
      />
    </Row>
  )
}

export function SwitchField({ node }: { node: PageSwitch }) {
  const page = usePage()
  const id = useId()
  return (
    <Row id={id} label={node.label} description={node.description}>
      <Switch
        checked={page.values[node.id] === true}
        onCheckedChange={(checked) => page.setValue(node.id, checked)}
        aria-labelledby={`${id}-label`}
      />
    </Row>
  )
}

/** An option that cannot be chosen says why, on hover and to a screen reader. */
function OptionReason({ option, children }: { option: PageOption; children: ReactNode }) {
  if (!option.disabled || !option.reason) return children
  return (
    <Tooltip>
      <TooltipTrigger render={<span className="kpp-option-wrap" />}>{children}</TooltipTrigger>
      <TooltipContent>{option.reason}</TooltipContent>
    </Tooltip>
  )
}

export function SelectField({ node }: { node: PageSelect }) {
  const page = usePage()
  const id = useId()
  return (
    <Row id={id} label={node.label} description={node.description}>
      <Select
        value={String(page.values[node.id] ?? '')}
        items={node.options.map(({ value, label }) => ({ value, label }))}
        onValueChange={(next) => {
          if (typeof next === 'string') page.setValue(node.id, next)
        }}
      >
        <SelectTrigger
          className="kpp-select"
          aria-labelledby={node.label ? `${id}-label` : undefined}
        >
          <SelectValue />
        </SelectTrigger>
        <SelectContent align="end">
          <SelectGroup>
            {node.options.map((option) => (
              <SelectItem key={option.value} value={option.value} disabled={option.disabled}>
                <span className="kpp-select__item">
                  <span>{option.label}</span>
                  {option.disabled && option.reason && <small>{option.reason}</small>}
                </span>
              </SelectItem>
            ))}
          </SelectGroup>
        </SelectContent>
      </Select>
    </Row>
  )
}

/** Segments for a few choices, as the settings draw them; a disabled one says why. */
export function Segments({
  value,
  options,
  label,
  onChange,
}: {
  value: string
  options: PageOption[]
  label?: string
  onChange(value: string): void
}) {
  return (
    <ToggleGroup
      variant="segmented"
      size="sm"
      spacing={0}
      className="kpp-segments"
      aria-label={label}
      value={[value]}
      onValueChange={(next: unknown[]) => {
        const chosen = next.find((item): item is string => typeof item === 'string')
        if (chosen) onChange(chosen)
      }}
    >
      {options.map((option) => (
        <OptionReason key={option.value} option={option}>
          <ToggleGroupItem value={option.value} disabled={option.disabled}>
            {option.label}
          </ToggleGroupItem>
        </OptionReason>
      ))}
    </ToggleGroup>
  )
}

export function SegmentedField({ node }: { node: PageSegmented }) {
  const page = usePage()
  const id = useId()
  return (
    <Row id={id} label={node.label} description={node.description}>
      <Segments
        value={String(page.values[node.id] ?? '')}
        options={node.options}
        label={node.label}
        onChange={(next) => page.setValue(node.id, next)}
      />
    </Row>
  )
}
