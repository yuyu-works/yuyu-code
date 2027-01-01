import { useId, useState, useRef, useLayoutEffect, type KeyboardEvent } from 'react'
import { Trans } from '@renderer/components/trans'
import { useTranslation } from 'react-i18next'
import type { RemoteDesktopModifier } from '@shared/remote-desktop'
import {
  isShortcutCode,
  isShortcutKey,
  MAX_SHORTCUT_NAME,
  recognizedShortcut,
  shortcutSymbol,
  type ShortcutOS,
  type ShortcutKey,
} from '@shared/remote-desktop-shortcuts'
import { SegmentedControl } from '@renderer/components/segmented-control'
import { Kbd } from '@renderer/components/ui/kbd'
import { Button } from '@renderer/components/ui/button'
import { Input } from '@renderer/components/ui/input'
import { needsLiteralControl } from '@renderer/stores/remote-desktop-shortcut-input'
import { isMac } from '@renderer/lib/platform'

const modifiers = ['ctrl', 'alt', 'shift', 'meta'] as const
const faces = {
  mac: { ctrl: '⌃', alt: '⌥', shift: '⇧', meta: '⌘' },
  windows: { ctrl: 'Ctrl', alt: 'Alt', shift: 'Shift', meta: 'Win' },
}
const pages = {
  letters: ['1234567890', 'QWERTYUIOP', 'ASDFGHJKL', 'ZXCVBNM'].map((row, i) =>
    Array.from(row, (c) => (i ? 'Key' : 'Digit') + c),
  ),
  functions: Array.from({ length: 4 }, (_, row) =>
    Array.from({ length: 6 }, (_, i) => 'F' + (row * 6 + i + 1)),
  ),
  special: [
    ['ArrowLeft', 'ArrowUp', 'ArrowDown', 'ArrowRight', 'Tab', 'Escape'],
    ['Space', 'Enter', 'Backspace', 'Delete'],
    ['Home', 'End', 'PageUp', 'PageDown', 'Insert'],
    ['Backquote', 'Minus', 'Equal', 'BracketLeft', 'BracketRight', 'Backslash'],
    ['Semicolon', 'Quote', 'Comma', 'Period', 'Slash'],
  ],
}
const keycap =
  'h-9 min-w-9 shrink-0 rounded-lg bg-surface px-2 text-base font-medium text-foreground shadow-outline'
type Page = keyof typeof pages

export type ShortcutFormValue = {
  id?: string
  name: string
  nameChanged: boolean
  key: ShortcutKey
}
export function ShortcutForm({
  form,
  change,
  os,
  literal,
  disabled,
  saving,
  cancel,
  save,
  remove,
}: {
  form: ShortcutFormValue
  change(value: ShortcutFormValue): void
  os: ShortcutOS
  literal: boolean
  disabled: boolean
  saving: boolean
  cancel(): void
  save(): void
  remove?: () => void
}) {
  const { t } = useTranslation('remoteDesktop')
  const { t: common } = useTranslation('common')
  const { name, key } = form
  // In the picker, a standalone Win is also the first step of a Win chord.
  const win = key.code === 'MetaLeft'
  const code = win ? '' : key.code
  const held: RemoteDesktopModifier[] = win ? ['meta'] : key.modifiers
  const [manual, setManual] = useState(false)
  const [page, setPage] = useState<Page>('letters')
  const [draft, setDraft] = useState<RemoteDesktopModifier[] | null>(key.code ? null : [])
  const partial = useRef<RemoteDesktopModifier[]>([])
  const pendingWin = useRef<string | null>(null)
  const recorder = useRef<HTMLButtonElement>(null)
  const recording = draft !== null
  const description = useId()
  const input = useId()
  const symbol = (value: ShortcutKey) => shortcutSymbol(value, os, t('shortcuts.space'))
  const blocked = !literal && needsLiteralControl(os, key)
  const spoken = {
    ctrl: 'Control',
    alt: os === 'mac' ? 'Option' : 'Alt',
    shift: 'Shift',
    meta: os === 'mac' ? 'Command' : 'Windows',
  }
  const keys = [
    ...(draft ?? held).map((mod) => spoken[mod]),
    ...(!recording && code
      ? [code === 'Space' ? t('shortcuts.space') : code.replace(/^(Key|Digit)/, '')]
      : []),
  ].join(' + ')

  useLayoutEffect(() => {
    if (!recording || typeof window === 'undefined') return
    recorder.current?.focus()
    const system = window.kettu.remoteDesktop.systemKeys
    system?.recording?.(true)
    const stop = () => setDraft(null)
    window.addEventListener('blur', stop)
    return () => {
      window.removeEventListener('blur', stop)
      system?.recording?.(false)
    }
  }, [recording])

  const choose = (next: ShortcutKey) => {
    const key =
      os === 'windows' && !next.code && next.modifiers.length === 1 && next.modifiers[0] === 'meta'
        ? { code: 'MetaLeft', modifiers: [] }
        : next
    partial.current = []
    pendingWin.current = null
    const known = recognizedShortcut(key, os)
    change({ ...form, key, name: form.nameChanged ? name : known ? t(`shortcuts.${known}`) : '' })
    setDraft(null)
  }
  const record = (event: KeyboardEvent<HTMLButtonElement>) => {
    if (!recording) return
    event.stopPropagation()
    const plain = !event.metaKey && !event.ctrlKey && !event.altKey
    if (plain && event.key === 'Tab') {
      setDraft(null)
      return
    }
    event.preventDefault()
    if (event.repeat) return
    pendingWin.current = null
    if (event.nativeEvent.isComposing || event.keyCode === 229) return
    if (plain && event.key === 'Escape') {
      partial.current = []
      setDraft(null)
      return
    }
    const next = modifiers.filter((m) => event[`${m}Key`])
    if (!isShortcutCode(event.code)) {
      if (
        os === 'windows' &&
        (event.code === 'MetaLeft' || event.code === 'MetaRight') &&
        !event.ctrlKey &&
        !event.altKey &&
        !event.shiftKey
      ) {
        pendingWin.current = event.code
      }
      partial.current = next
      setDraft(next)
      return
    }
    choose({ code: event.code, modifiers: next })
  }
  const release = (event: KeyboardEvent<HTMLButtonElement>) => {
    if (!recording || event.code !== pendingWin.current) return
    event.stopPropagation()
    event.preventDefault()
    choose({ code: 'MetaLeft', modifiers: [] })
  }
  const pick = () => {
    if (partial.current.length) choose({ code: '', modifiers: partial.current })
    setDraft(null)
    setManual(true)
    setPage(
      code.startsWith('F')
        ? 'functions'
        : pages.special.some((row) => row.includes(code))
          ? 'special'
          : 'letters',
    )
  }
  const label = t('shortcuts.pressKeys')
  return (
    <>
      <div className="grid gap-1.5">
        <span className="text-ui text-muted-foreground">{label}</span>
        <Button
          ref={recorder}
          variant="ghost"
          disabled={saving}
          className="h-19 w-full gap-[7px] overflow-x-auto rounded-[10px] bg-subtle shadow-[inset_0_0_0_1.5px_var(--ring)]"
          aria-label={t('shortcuts.record')}
          data-shortcut-recorder={recording ? 'recording' : 'idle'}
          aria-pressed={recording}
          aria-describedby={description}
          onClick={() => {
            setManual(false)
            partial.current = []
            pendingWin.current = null
            setDraft([])
          }}
          onBlur={() => setDraft(null)}
          onKeyDown={record}
          onKeyUp={release}
        >
          {(draft ?? held).map((m) => (
            <Kbd key={m} className={keycap}>
              {faces[os][m]}
            </Kbd>
          ))}
          {!recording && code && <Kbd className={keycap}>{symbol({ code, modifiers: [] })}</Kbd>}
          {!code && !draft?.length && !held.length && (
            <span className="text-muted-foreground">{t('shortcuts.record')}</span>
          )}
        </Button>
        <span id={description} className="sr-only" aria-live="polite">
          {recording
            ? t('shortcuts.recording', { keys })
            : key.code
              ? t('shortcuts.recorded', { keys })
              : label}
        </span>
        {!manual && (
          <p className="mt-0.5 text-small text-tertiary">
            <Trans
              t={t}
              i18nKey="shortcuts.recordHint"
              values={{ keys: isMac ? '⌘⇥' : 'Alt+Tab' }}
              components={{ strong: <strong className="font-semibold" /> }}
            />
          </p>
        )}
      </div>
      {manual && (
        <div className="grid gap-2">
          <span className="text-ui text-muted-foreground">{t('shortcuts.hold')}</span>
          <div className="grid grid-cols-4 gap-1.5">
            {(['meta', 'alt', 'ctrl', 'shift'] as const).map((mod) => (
              <Button
                key={mod}
                size="sm"
                variant={held.includes(mod) ? 'default' : 'outline'}
                className={os === 'mac' ? 'h-12 flex-col gap-1 px-1' : undefined}
                aria-label={spoken[mod]}
                disabled={saving}
                aria-pressed={held.includes(mod)}
                onClick={() =>
                  choose({
                    code,
                    modifiers: modifiers.filter((m) => held.includes(m) !== (m === mod)),
                  })
                }
              >
                <span>{faces[os][mod]}</span>
                {os === 'mac' && <span className="text-small">{spoken[mod]}</span>}
              </Button>
            ))}
          </div>
          <span className="text-ui text-muted-foreground">{t('shortcuts.press')}</span>
          <SegmentedControl
            aria-label={t('shortcuts.press')}
            value={page}
            onChange={setPage}
            wrap
            className="w-full"
            segments={(Object.keys(pages) as Page[]).map((value) => ({
              value,
              label: t(`shortcuts.${value}`),
              disabled: saving,
            }))}
          />
          <div className="grid gap-1">
            {pages[page].map((row) => (
              <div key={row[0]} className="flex justify-center gap-1">
                {row.map((value) => (
                  <Button
                    key={value}
                    size="sm"
                    className={
                      page === 'letters' ? 'min-w-0 max-w-8 flex-1 px-0' : 'min-w-0 grow px-1'
                    }
                    variant={code === value ? 'default' : 'outline'}
                    disabled={saving}
                    aria-pressed={code === value}
                    onClick={() => choose({ code: value, modifiers: held })}
                  >
                    {symbol({ code: value, modifiers: [] })}
                  </Button>
                ))}
              </div>
            ))}
          </div>
        </div>
      )}
      <div className="grid gap-1.5">
        <label className="text-ui text-muted-foreground" htmlFor={input}>
          {t('shortcuts.name')}
        </label>
        <Input
          id={input}
          className="h-8"
          value={name}
          disabled={saving}
          onChange={(event) =>
            change({
              ...form,
              name: [...event.target.value].slice(0, MAX_SHORTCUT_NAME).join(''),
              nameChanged: true,
            })
          }
        />
      </div>
      {blocked && !recording && (
        <p className="text-small text-muted-foreground">{t('shortcuts.oldControl')}</p>
      )}
      <div className="mt-1 flex flex-wrap items-center justify-end gap-2">
        {remove && (
          <Button variant="destructive" size="md" disabled={disabled} onClick={remove}>
            {t('shortcuts.delete')}
          </Button>
        )}
        {!manual && (
          <Button variant="outline" size="md" disabled={saving} onClick={pick}>
            {t('shortcuts.manual')}
          </Button>
        )}
        <span className="flex-1" />
        <Button variant="outline" size="md" onClick={cancel}>
          {common('actions.cancel')}
        </Button>
        <Button
          size="md"
          disabled={disabled || recording || !isShortcutKey(key, os)}
          onClick={save}
        >
          {t('shortcuts.saveButton')}
        </Button>
      </div>
    </>
  )
}
