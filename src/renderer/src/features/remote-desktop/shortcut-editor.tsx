import { useState, type KeyboardEvent, type RefObject } from 'react'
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

function CreateShortcut({
  os,
  send,
  add,
}: {
  os: ShortcutOS
  send?: (key: ShortcutKey) => void
  add?: (item: RemoteDesktopShortcut) => void
}) {
  const { t } = useTranslation('remoteDesktop')
  const { t: settings } = useTranslation('settings')
  const [name, setName] = useState('')
  const [recording, setRecording] = useState(false)
  const [code, setCode] = useState('')
  const [held, setHeld] = useState<RemoteDesktopModifier[]>([])
  const key = { code, modifiers: held }
  const symbol = (value: ShortcutKey) => shortcutSymbol(value, os, t('shortcuts.space'))
  const record = (event: KeyboardEvent<HTMLButtonElement>) => {
    if (!recording) return
    event.stopPropagation()
    event.preventDefault()
    if (event.repeat || event.nativeEvent.isComposing || event.keyCode === 229) return
    if (event.key === 'Escape') return setRecording(false)
    if (!isShortcutCode(event.code)) return
    setHeld(modifiers.filter((m) => event[`${m}Key`] || (!code && held.includes(m))))
    setCode(event.code)
    setRecording(false)
  }
  return (
    <>
      <Button
        variant="outline"
        className="h-12"
        aria-label={t('shortcuts.record')}
        data-shortcut-recorder={recording ? 'recording' : 'idle'}
        aria-pressed={recording}
        onClick={(event) => {
          event.currentTarget.focus()
          setRecording(!recording)
        }}
        onBlur={() => setRecording(false)}
        onKeyDown={record}
      >
        {recording
          ? settings('shortcuts.recording')
          : code
            ? symbol(key)
            : settings('shortcuts.clickToRecord')}
      </Button>
      <p className="text-small text-muted-foreground">{t('shortcuts.recordHint')}</p>
      <div className="grid grid-cols-4 gap-1.5">
        {modifiers.map((mod, i) => (
          <Button
            key={mod}
            variant={held.includes(mod) ? 'default' : 'outline'}
            size="sm"
            aria-pressed={held.includes(mod)}
            onClick={() => setHeld(modifiers.filter((m) => held.includes(m) !== (m === mod)))}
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
            onClick={() => setCode(value)}
          >
            {symbol({ code: value, modifiers: [] })}
          </Button>
        ))}
      </div>
      <Input
        placeholder={t('shortcuts.name')}
        aria-label={t('shortcuts.name')}
        value={name}
        onChange={(event) => setName([...event.target.value].slice(0, MAX_SHORTCUT_NAME).join(''))}
      />
      <div className="flex justify-end gap-2">
        <Button variant="outline" size="md" disabled={!code || !send} onClick={() => send?.(key)}>
          {t('shortcuts.tryIt')}
        </Button>
        <Button
          size="md"
          disabled={!code || !add}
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
  remove,
  move,
}: {
  item: RemoteDesktopShortcut
  os: ShortcutOS
  index: number
  remove(): void
  move(to: number): void
}) {
  const { t } = useTranslation('remoteDesktop')
  const { name, symbol } = shortcutText(item, os, t)
  const { ref, handleRef } = useSortable({ id: item.id, index })
  return (
    <li ref={ref} className="flex min-h-row items-center gap-2 rounded-lg">
      <button
        type="button"
        ref={handleRef}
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
        onClick={remove}
      >
        <Icon icon={Cancel01Icon} size={14} />
      </Button>
    </li>
  )
}

export function ShortcutEditor({
  settings,
  send,
  close,
  finalFocus,
}: {
  settings: ReturnType<typeof useShortcutSettings>
  send?: (key: ShortcutKey) => void
  close(): void
  finalFocus: RefObject<HTMLElement | null>
}) {
  const { t } = useTranslation('remoteDesktop')
  const { t: common } = useTranslation('common')
  const [creating, setCreating] = useState(false)
  const { os, items, update, local, error } = settings
  if (!os || !items) return null
  const available = SHORTCUT_IDS.filter((id) => !items.some((item) => item.id === id))
  const full = items.length >= MAX_SHORTCUTS
  const move = (from: number, to: number) => {
    if (!items[from] || !items[to] || from === to) return
    update(items.toSpliced(from, 1).toSpliced(to, 0, items[from]))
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
        {error && (
          <div role="alert" className="flex items-center justify-between text-destructive">
            {t('shortcuts.saveError')}
            <Button variant="outline" size="sm" onClick={() => update(items)}>
              {common('actions.retry')}
            </Button>
          </div>
        )}
        {full && (
          <p className="text-small text-muted-foreground">
            {t('shortcuts.limit', { count: MAX_SHORTCUTS })}
          </p>
        )}
        {creating ? (
          <CreateShortcut
            os={os}
            send={send}
            add={
              full
                ? undefined
                : (item) => {
                    update([...items, item])
                    setCreating(false)
                  }
            }
          />
        ) : (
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
                        os={os}
                        move={(to) => move(index, to)}
                        remove={() => update(items.toSpliced(index, 1))}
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
                        disabled={full}
                        onClick={() => update([...items, { id }])}
                      >
                        {name}
                      </Button>
                    )
                  })}
                </div>
              </div>
            )}
            <Button variant="outline" size="md" disabled={full} onClick={() => setCreating(true)}>
              <Icon icon={Add01Icon} size={14} />
              {t('shortcuts.create')}
            </Button>
          </>
        )}
      </DialogContent>
    </Dialog>
  )
}
