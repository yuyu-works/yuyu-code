import { useEffect, useId, useState, type KeyboardEvent, type RefObject } from 'react'
import { DragDropProvider } from '@dnd-kit/react'
import { isSortable, useSortable } from '@dnd-kit/react/sortable'
import {
  Add01Icon,
  ArrowLeft01Icon,
  Cancel01Icon,
  DragDropVerticalIcon,
} from '@hugeicons/core-free-icons'
import { useTranslation } from 'react-i18next'
import type { RemoteDesktopModifier } from '@shared/remote-desktop'
import {
  isShortcutCode,
  MAX_SHORTCUT_NAME,
  MAX_SHORTCUTS,
  newShortcutId,
  SHORTCUT_IDS,
  shortcutSymbol,
  type RemoteDesktopShortcut,
  type ShortcutKey,
  type ShortcutOS,
} from '@shared/remote-desktop-shortcuts'
import { Icon } from '@renderer/components/affect/app-shell'
import { GlideList } from '@renderer/components/glide-list'
import { tabSensors } from '@renderer/components/tab-sensors'
import { Button } from '@renderer/components/ui/button'
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@renderer/components/ui/dialog'
import { Input } from '@renderer/components/ui/input'
import { Spinner } from '@renderer/components/ui/spinner'
import { needsLiteralControl } from '@renderer/stores/remote-desktop-shortcut-input'
import { shortcutText } from './shortcut-menu'
import type { useShortcutSettings } from './shortcut-settings'

const modifiers = ['ctrl', 'alt', 'shift', 'meta'] as const
const faces = { mac: ['⌃', '⌥', '⇧', '⌘'], windows: ['Ctrl', 'Alt', 'Shift', 'Win'] }
const special = [
  'Escape',
  'Tab',
  'Space',
  'Enter',
  'Backspace',
  'Delete',
  'ArrowUp',
  'ArrowDown',
  'ArrowLeft',
  'ArrowRight',
  ...Array.from({ length: 12 }, (_, i) => 'F' + (i + 1)),
]

type CustomShortcut = { name: string; key: ShortcutKey; submittedId?: string }
const emptyShortcut: CustomShortcut = { name: '', key: { code: '', modifiers: [] } }

function CreateShortcut({
  form: { name, key },
  change,
  os,
  literal,
  send,
  add,
}: {
  form: CustomShortcut
  change: (value: CustomShortcut) => void
  os: ShortcutOS
  literal: boolean
  send?: (key: ShortcutKey) => void
  add?: (item: RemoteDesktopShortcut) => void
}) {
  const { t } = useTranslation('remoteDesktop')
  const { t: settings } = useTranslation('settings')
  const description = useId()
  const [draft, setDraft] = useState<RemoteDesktopModifier[] | null>(null)
  const recording = draft !== null
  const { code, modifiers: held } = key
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
  const record = (event: KeyboardEvent<HTMLButtonElement>) => {
    if (!recording) return
    event.stopPropagation()
    event.preventDefault()
    if (event.repeat || event.nativeEvent.isComposing || event.keyCode === 229) return
    if (event.key === 'Escape') return setDraft(null)
    const next = modifiers.filter((m) => event[`${m}Key`] || (!code && held.includes(m)))
    if (!isShortcutCode(event.code)) return setDraft(next)
    change({ name, key: { code: event.code, modifiers: next } })
    setDraft(null)
  }
  return (
    <>
      <Button
        variant="outline"
        className="h-12"
        aria-label={t('shortcuts.record')}
        data-shortcut-recorder={recording ? 'recording' : 'idle'}
        aria-pressed={recording}
        aria-describedby={description}
        onClick={(event) => {
          event.currentTarget.focus()
          setDraft(recording ? null : [])
        }}
        onBlur={() => setDraft(null)}
        onKeyDown={record}
      >
        {recording
          ? settings('shortcuts.recording')
          : code
            ? symbol(key)
            : settings('shortcuts.clickToRecord')}
      </Button>
      <span id={description} className="sr-only" aria-live="polite">
        {recording
          ? t('shortcuts.recording', { keys })
          : code
            ? t('shortcuts.recorded', { keys })
            : settings('shortcuts.clickToRecord')}
      </span>
      <p className="text-small text-muted-foreground">{t('shortcuts.recordHint')}</p>
      <div className="grid grid-cols-4 gap-1.5">
        {modifiers.map((mod, i) => (
          <Button
            key={mod}
            variant={held.includes(mod) ? 'default' : 'outline'}
            size="sm"
            aria-pressed={held.includes(mod)}
            onClick={() => {
              const next = modifiers.filter((m) => held.includes(m) !== (m === mod))
              change({ name, key: { code, modifiers: next } })
            }}
          >
            {faces[os][i]}
          </Button>
        ))}
      </div>
      <div className="flex flex-wrap gap-1.5">
        {special.map((value) => (
          <Button
            key={value}
            variant={code === value ? 'default' : 'secondary'}
            size="sm"
            className="grow"
            aria-pressed={code === value}
            onClick={() => change({ name, key: { code: value, modifiers: held } })}
          >
            {symbol({ code: value, modifiers: [] })}
          </Button>
        ))}
      </div>
      <Input
        placeholder={t('shortcuts.name')}
        aria-label={t('shortcuts.name')}
        value={name}
        onChange={(event) =>
          change({ key, name: [...event.target.value].slice(0, MAX_SHORTCUT_NAME).join('') })
        }
      />
      {blocked && !recording && (
        <p className="text-small text-muted-foreground">{t('shortcuts.oldControl')}</p>
      )}
      <div
        className="flex justify-end gap-2"
        onPointerDownCapture={(event) => {
          if (recording) event.preventDefault()
        }}
      >
        <Button
          variant="outline"
          size="md"
          disabled={recording || blocked || !code || !send}
          onClick={() => !recording && !blocked && send?.(key)}
        >
          {t('shortcuts.tryIt')}
        </Button>
        <Button
          size="md"
          disabled={recording || !code || !add}
          onClick={() =>
            add?.({ id: newShortcutId(), key, ...(name.trim() ? { name: name.trim() } : {}) })
          }
        >
          {t('shortcuts.add')}
        </Button>
      </div>
    </>
  )
}

function Row({
  item,
  os,
  index,
  disabled,
  remove,
  move,
}: {
  item: RemoteDesktopShortcut
  os: ShortcutOS
  index: number
  disabled?: boolean
  remove(): void
  move(to: number): void
}) {
  const { t } = useTranslation('remoteDesktop')
  const { name, symbol } = shortcutText(item, os, t)
  const { ref, handleRef } = useSortable({ id: item.id, index, disabled })
  return (
    <li ref={ref} className="flex min-h-row items-center gap-2 rounded-lg">
      <button
        type="button"
        ref={handleRef}
        disabled={disabled}
        className="flex size-7 shrink-0 cursor-grab touch-none items-center justify-center rounded-md text-muted-foreground focus-ring"
        aria-label={t('shortcuts.reorder', { name: name ?? symbol })}
        aria-keyshortcuts="Alt+ArrowUp Alt+ArrowDown"
        onKeyDown={(event) => {
          if (!event.altKey || !['ArrowUp', 'ArrowDown'].includes(event.key)) return
          event.preventDefault()
          move(index + (event.key === 'ArrowUp' ? -1 : 1))
        }}
      >
        <Icon icon={DragDropVerticalIcon} size={15} />
      </button>
      <span className="min-w-0 flex-1 truncate" title={name}>
        {name ?? symbol}
      </span>
      {name && <span className="text-small text-muted-foreground">{symbol}</span>}
      <Button
        variant="ghost"
        size="icon-sm"
        aria-label={t('shortcuts.remove', { name: name ?? symbol })}
        disabled={disabled}
        onClick={remove}
      >
        <Icon icon={Cancel01Icon} size={14} />
      </Button>
    </li>
  )
}

export function ShortcutEditor({
  settings,
  literal,
  send,
  close,
  finalFocus,
}: {
  settings: ReturnType<typeof useShortcutSettings>
  literal: boolean
  send?: (key: ShortcutKey) => void
  close(): void
  finalFocus: RefObject<HTMLElement | null>
}) {
  const { t } = useTranslation('remoteDesktop')
  const { t: common } = useTranslation('common')
  const [creating, setCreating] = useState(false)
  const [form, setForm] = useState(emptyShortcut)
  useEffect(() => {
    if (form.submittedId && settings.items?.some((item) => item.id === form.submittedId))
      setForm(emptyShortcut)
  }, [form.submittedId, settings.items])
  const { os, items = [], update, local, saving } = settings
  if (!os) return null
  const available = SHORTCUT_IDS.filter((id) => !items.some((item) => item.id === id))
  const full = items.length >= MAX_SHORTCUTS
  const canAdd = !!settings.items && !full && !saving
  const move = (from: number, to: number) => {
    if (!items[from] || !items[to] || from === to) return
    update({ kind: 'move', item: items[from], target: items[to].id, after: from < to })
  }
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) close()
      }}
    >
      <DialogContent size="confirm" showCloseButton finalFocus={finalFocus}>
        <DialogHeader>
          <DialogTitle className="flex items-center gap-1.5">
            {saving && <Spinner />}
            {creating && (
              <Button
                variant="ghost"
                size="icon-sm"
                aria-label={common('actions.back')}
                onClick={() => setCreating(false)}
              >
                <Icon icon={ArrowLeft01Icon} size={16} />
              </Button>
            )}
            {t(creating ? 'shortcuts.create' : 'shortcuts.title')}
          </DialogTitle>
        </DialogHeader>
        {local && <p className="text-small text-muted-foreground">{t('shortcuts.local')}</p>}
        {settings.items && settings.error === 'save' && (
          <p role="alert" className="text-small text-destructive">
            {t('shortcuts.saveError')}
          </p>
        )}
        {full && (
          <p className="text-small text-muted-foreground">
            {t('shortcuts.limit', { count: MAX_SHORTCUTS })}
          </p>
        )}
        {settings.error === 'read' ? (
          <Button variant="outline" onClick={settings.reload}>
            {t('shortcuts.loadError')}
          </Button>
        ) : !settings.items ? (
          <Spinner className="mx-auto" />
        ) : null}
        {creating ? (
          <CreateShortcut
            form={form}
            change={setForm}
            os={os}
            literal={literal}
            send={settings.items && send}
            add={
              !canAdd
                ? undefined
                : (item) => {
                    setForm({ ...form, submittedId: item.id })
                    update({ kind: 'add', item })
                    setCreating(false)
                  }
            }
          />
        ) : settings.items ? (
          <>
            {items.length > 0 && (
              <DragDropProvider
                sensors={tabSensors}
                onDragEnd={({ operation, canceled }) => {
                  const source = operation.source
                  if (
                    !canceled &&
                    isSortable(source) &&
                    source.id === items[source.initialIndex]?.id
                  )
                    move(source.initialIndex, source.index)
                }}
              >
                <GlideList rows="li" className="max-h-56 overflow-y-auto overscroll-contain">
                  <ol aria-label={t('shortcuts.title')}>
                    {items.map((item, index) => (
                      <Row
                        key={item.id}
                        item={item}
                        index={index}
                        disabled={saving}
                        os={os}
                        move={(to) => move(index, to)}
                        remove={() => update({ kind: 'remove', item })}
                      />
                    ))}
                  </ol>
                </GlideList>
              </DragDropProvider>
            )}
            {available.length > 0 && (
              <div className="grid gap-2 border-t pt-3">
                <h3 className="text-small font-medium text-muted-foreground">
                  {t('shortcuts.addPreset')}
                </h3>
                <div className="flex flex-wrap gap-1.5">
                  {available.map((id) => {
                    const { name, symbol } = shortcutText({ id }, os, t)
                    return (
                      <Button
                        key={id}
                        size="sm"
                        variant="secondary"
                        title={symbol}
                        disabled={!canAdd}
                        onClick={() => update({ kind: 'add', item: { id } })}
                      >
                        {name}
                      </Button>
                    )
                  })}
                </div>
              </div>
            )}
            <Button
              variant="outline"
              size="md"
              disabled={!canAdd}
              onClick={() => setCreating(true)}
            >
              <Icon icon={Add01Icon} size={14} />
              {t('shortcuts.create')}
            </Button>
          </>
        ) : null}
      </DialogContent>
    </Dialog>
  )
}
