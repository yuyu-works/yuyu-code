// A routine's settings, a line each: the name, the value, and what opens to change it, which is a
// menu to choose from or a panel to fill in; a yes or no is a switch on the line itself. What a
// setting is for stands in what the line opens, or in a tooltip where that has no room for it, and
// a screen reader hears it with the line.

import { useId, useRef, useState, type ReactElement, type ReactNode } from 'react'
import { Alert02Icon, ArrowDown01Icon, Tick02Icon } from '@hugeicons/core-free-icons'
import { Icon } from '@renderer/components/affect/app-shell'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from '@renderer/components/ui/dropdown-menu'
import {
  Popover,
  PopoverContent,
  PopoverDescription,
  PopoverTitle,
  PopoverTrigger,
} from '@renderer/components/ui/popover'
import { Tooltip, TooltipContent, TooltipTrigger } from '@renderer/components/ui/tooltip'
import { cn } from '@renderer/lib/utils'
import { Toggle } from './kit'
import { paragraph } from './rows-model'

/** Long enough that a pointer on its way down the lines brings up nothing. */
const TIP_DELAY = 700

function Face({
  title,
  danger,
  children,
}: {
  title: string
  danger?: boolean
  children: ReactNode
}) {
  return (
    <>
      <span>{title}</span>
      <b data-danger={danger || undefined}>{children}</b>
      <Icon icon={ArrowDown01Icon} size={13} />
    </>
  )
}

function Note({ id, children }: { id: string; children: ReactNode }) {
  return (
    <span id={id} className="sr-only">
      {children}
    </span>
  )
}

export interface ChoiceOption<T extends string> {
  value: T
  label: string
  /** What sets it apart from another of the same name, such as a Bot's handle. */
  hint?: string
  note?: string
  danger?: boolean
  disabled?: boolean
}

/** One of a few. */
export function Choice<T extends string>({
  title,
  value,
  options,
  head,
  warning,
  also,
  foot,
  footNote,
  onChange,
}: {
  title: string
  value: T
  options: readonly ChoiceOption<T>[]
  /** What is being chosen, over the options. */
  head?: string
  /** What to know about the option chosen now. */
  warning?: string | null
  /** What else changes with another option, such as a setting of its own line. */
  also?: string | null
  /** What to know about all of them, under the options. */
  foot?: ReactNode
  /** Plain text for screen readers when `foot` carries a control such as a button. */
  footNote?: string | null
  onChange: (value: T) => void
}) {
  const headId = useId()
  const noteId = useId()
  const picked = options.find((option) => option.value === value)
  const wide = options.some((option) => option.note !== undefined)
  const spokenFoot = footNote ?? (typeof foot === 'string' ? foot : null)
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        render={
          <button
            type="button"
            className="k-set__line"
            aria-describedby={head ? `${headId} ${noteId}` : noteId}
          />
        }
      >
        <Face title={title} danger={picked?.danger ?? false}>
          {picked?.label ?? value}
        </Face>
      </DropdownMenuTrigger>
      {head && <Note id={headId}>{head}</Note>}
      <Note id={noteId}>{paragraph([warning ?? null, also ?? null, spokenFoot])}</Note>
      <DropdownMenuContent align="end" className={wide ? 'w-80' : 'min-w-44'}>
        <DropdownMenuRadioGroup
          value={value}
          onValueChange={(next: T) => {
            if (next !== value) onChange(next)
          }}
        >
          {head && <DropdownMenuLabel>{head}</DropdownMenuLabel>}
          {options.map((option) => (
            <DropdownMenuRadioItem
              key={option.value}
              value={option.value}
              disabled={option.disabled}
              check={false}
              closeOnClick
              className="justify-between gap-3 py-1.5"
            >
              <span className="min-w-0">
                <span
                  className={cn(
                    'block truncate text-[12.5px] font-medium',
                    option.danger ? 'text-(--danger)' : 'text-primary',
                  )}
                >
                  {option.label}
                  {option.hint && (
                    <span className="ml-1.5 inline-block font-normal text-tertiary">
                      {option.hint}
                    </span>
                  )}
                </span>
                {option.note && (
                  <span className="block text-[11px] whitespace-normal text-tertiary">
                    {option.note}
                  </span>
                )}
              </span>
              {option.value === value && (
                <span className="shrink-0 text-(--control-on)">
                  <Icon icon={Tick02Icon} size={14} />
                </span>
              )}
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
        {(warning || also || foot) && (
          <div className="k-set__foot" aria-hidden>
            {warning && (
              <p data-warning="">
                <Icon icon={Alert02Icon} size={13} />
                {warning}
              </p>
            )}
            {also && <p>{also}</p>}
            {foot && <p>{foot}</p>}
          </div>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

/** The panel's width and the gaps beside it. */
const PANEL_ROOM = 500 + 12 + 12

/** What is filled in: a panel beside the settings, or under the line with no room there. */
export function Panel({
  title,
  value,
  note,
  children,
}: {
  title: string
  value: ReactNode
  note: string
  children: ReactNode
}) {
  const noteId = useId()
  const line = useRef<HTMLButtonElement>(null)
  const [beside, setBeside] = useState(true)
  return (
    <Popover
      onOpenChange={(open) => {
        const left = line.current?.getBoundingClientRect().left
        if (open && left !== undefined) setBeside(left >= PANEL_ROOM)
      }}
    >
      <PopoverTrigger
        render={
          <button ref={line} type="button" className="k-set__line" aria-describedby={noteId} />
        }
      >
        <Face title={title}>{value}</Face>
      </PopoverTrigger>
      <Note id={noteId}>{note}</Note>
      <PopoverContent
        side={beside ? 'left' : 'bottom'}
        align={beside ? 'start' : 'end'}
        sideOffset={beside ? 12 : 4}
        // Outside the shell, its colors come with its class.
        className="ui-as k-set__pop"
      >
        <header>
          <PopoverTitle>{title}</PopoverTitle>
          <PopoverDescription>{note}</PopoverDescription>
        </header>
        {children}
      </PopoverContent>
    </Popover>
  )
}

/** The line as the button of a menu made elsewhere, such as the project menu. */
export function MenuLine({
  title,
  value,
  note,
  children,
}: {
  title: string
  value: ReactNode
  note: string
  children: (trigger: ReactElement) => ReactNode
}) {
  const noteId = useId()
  return (
    <Tooltip>
      {children(
        <TooltipTrigger
          delay={TIP_DELAY}
          render={
            <button
              type="button"
              className="k-set__line"
              // The menu makes it a combobox, which its words give a value but no name.
              aria-label={title}
              aria-describedby={noteId}
            />
          }
        >
          <Face title={title}>{value}</Face>
        </TooltipTrigger>,
      )}
      <Note id={noteId}>{note}</Note>
      <TooltipContent side="left">{note}</TooltipContent>
    </Tooltip>
  )
}

/** A yes or no. */
export function SwitchLine({
  title,
  on,
  note,
  onChange,
}: {
  title: string
  on: boolean
  note: string
  onChange: (on: boolean) => void
}) {
  const noteId = useId()
  return (
    <Tooltip>
      <TooltipTrigger delay={TIP_DELAY} render={<label className="k-set__line" />}>
        <span>{title}</span>
        <Toggle on={on} label={title} describedBy={noteId} onChange={onChange} />
      </TooltipTrigger>
      <Note id={noteId}>{note}</Note>
      <TooltipContent side="left">{note}</TooltipContent>
    </Tooltip>
  )
}

/** A setting something else decides: what does, and nothing to open. */
export function LockedLine({ title, value, note }: { title: string; value: string; note: string }) {
  return (
    <Tooltip>
      <TooltipTrigger
        delay={TIP_DELAY}
        render={<div role="note" className="k-set__line" data-locked="" />}
      >
        <span>{title}</span>
        <b>{value}</b>
        <span className="sr-only">{note}</span>
      </TooltipTrigger>
      <TooltipContent side="left">{note}</TooltipContent>
    </Tooltip>
  )
}
