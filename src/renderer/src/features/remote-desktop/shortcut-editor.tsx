import { useState, type RefObject } from 'react'
import { DragDropProvider } from '@dnd-kit/react'
import { isSortable, useSortable } from '@dnd-kit/react/sortable'
import {
  Add01Icon,
  PlusSignCircleIcon,
  MinusSignCircleIcon,
  DragDropVerticalIcon,
} from '@hugeicons/core-free-icons'
import { useTranslation } from 'react-i18next'
import {
  MAX_SHORTCUT_NAME,
  MAX_SHORTCUTS,
  newShortcutId,
  shortcutGroups,
  type RemoteDesktopShortcut,
  type ShortcutOS,
  type ShortcutEdit,
} from '@shared/remote-desktop-shortcuts'
import { Icon } from '@renderer/components/affect/app-shell'
import { GlideList } from '@renderer/components/glide-list'
import { tabSensors } from '@renderer/components/tab-sensors'
import { Button } from '@renderer/components/ui/button'
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@renderer/components/ui/dialog'
import { Spinner } from '@renderer/components/ui/spinner'
import { shortcutText } from './shortcut-text'
import { ShortcutForm, type ShortcutFormValue } from './shortcut-form'
import type { useShortcutSettings } from './shortcut-settings'
import './shortcut-editor.css'

const emptyShortcut: ShortcutFormValue = {
  name: '',
  nameChanged: false,
  key: { code: '', modifiers: [] },
}

function Row({
  item,
  os,
  index,
  disabled,
  toggle,
  edit,
  move,
}: {
  item: RemoteDesktopShortcut
  os: ShortcutOS
  index: number
  disabled?: boolean
  toggle(): void
  edit(): void
  move(to: number): void
}) {
  const { t } = useTranslation('remoteDesktop')
  const { name, symbol } = shortcutText(item, os, t)
  const { ref, handleRef } = useSortable({ id: item.id, index, disabled: disabled || !item.hand })
  return (
    <li
      ref={item.hand ? ref : undefined}
      data-hand={item.hand ? '' : undefined}
      className="k-rd-shortcut-row flex min-h-row items-center gap-1 rounded-lg"
    >
      <Button
        size="icon-sm"
        variant="ghost"
        className="k-rd-shortcut-toggle text-muted-foreground"
        disabled={disabled}
        onClick={toggle}
        aria-description={item.hand ? undefined : t('shortcuts.keep')}
        title={item.hand ? t('shortcuts.remove', { name: name ?? symbol }) : t('shortcuts.keep')}
        aria-label={item.hand ? t('shortcuts.remove', { name: name ?? symbol }) : (name ?? symbol)}
      >
        <Icon icon={item.hand ? MinusSignCircleIcon : PlusSignCircleIcon} size={15} />
      </Button>
      <Button
        variant="ghost"
        size="md"
        className="k-rd-shortcut-edit min-w-0 flex-1 justify-between px-1.5 font-normal text-foreground"
        disabled={disabled}
        onClick={edit}
      >
        <span className="k-rd-shortcut-name min-w-0 truncate" title={name ?? symbol}>
          {name ?? symbol}
        </span>
        {name ? (
          <span className="k-rd-shortcut-symbol shrink-0 text-small text-tertiary">{symbol}</span>
        ) : (
          <span className="k-rd-shortcut-symbol k-rd-shortcut-symbol--empty" aria-hidden="true" />
        )}
      </Button>
      {item.hand && (
        <button
          type="button"
          ref={handleRef}
          disabled={disabled}
          className="k-rd-shortcut-drag flex size-7 shrink-0 cursor-grab touch-none items-center justify-center rounded-md text-muted-foreground focus-ring"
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
      )}
    </li>
  )
}
export function ShortcutEditor({
  settings,
  literal,
  create,
  locked,
  close,
  finalFocus,
}: {
  settings: ReturnType<typeof useShortcutSettings>
  literal: boolean
  create: boolean
  locked?: boolean
  close(): void
  finalFocus: RefObject<HTMLElement | null>
}) {
  const { t } = useTranslation('remoteDesktop')
  const [form, setForm] = useState<ShortcutFormValue | null>(create ? emptyShortcut : null)
  const [draft, setDraft] = useState(emptyShortcut)
  const { os, items, update, local, saving, error } = settings
  if (!os) return null
  const { hand, others } = shortcutGroups(items ?? [], os)
  const full = hand.length + others.length >= MAX_SHORTCUTS
  const busy = !items || !!saving
  const saveDisabled = busy || !!locked
  const move = (from: number, to: number) => {
    if (locked || !hand[from] || !hand[to] || from === to) return
    update({ kind: 'move', id: hand[from].id, target: hand[to].id, after: from < to })
  }
  const back = () => {
    settings.clearValidation?.()
    if (create) close()
    else setForm(null)
  }
  function apply(edit: ShortcutEdit) {
    if (locked) return
    update(edit, () => {
      if (edit.kind === 'add') setDraft(emptyShortcut)
      back()
    })
  }
  const row = (item: RemoteDesktopShortcut, index: number) => (
    <Row
      key={item.id}
      item={item}
      index={index}
      disabled={saveDisabled}
      os={os}
      toggle={() => !locked && update({ kind: item.hand ? 'unpin' : 'pin', id: item.id })}
      edit={() => {
        const { name, key } = shortcutText(item, os, t)
        setForm({ id: item.id, name: name ?? '', nameChanged: !!item.key, key })
      }}
      move={(to) => move(index, to)}
    />
  )
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) close()
      }}
    >
      <DialogContent
        size="confirm"
        className="gap-4 overflow-y-auto p-5 sm:max-w-100"
        showCloseButton={!form}
        finalFocus={finalFocus}
      >
        <DialogHeader>
          <DialogTitle className="flex items-center gap-1.5">
            {saving && <Spinner />}
            {t(!form ? 'shortcuts.title' : form.id ? 'shortcuts.editTitle' : 'shortcuts.create')}
          </DialogTitle>
        </DialogHeader>
        {local && <p className="text-small text-muted-foreground">{t('shortcuts.local')}</p>}
        {items && error === 'save' && (
          <p role="alert" className="text-small text-destructive">
            {t('shortcuts.saveError')}
          </p>
        )}
        {form && error === 'duplicate' && (
          <p role="alert" className="text-small text-destructive">
            {t('shortcuts.duplicate')}
          </p>
        )}
        {(full || error === 'full') && !form?.id && (
          <p className="text-small text-muted-foreground">{t('shortcuts.limit')}</p>
        )}
        {error === 'read' ? (
          <Button variant="outline" onClick={settings.reload}>
            {t('shortcuts.loadError')}
          </Button>
        ) : !items ? (
          <Spinner className="mx-auto" />
        ) : null}
        {form ? (
          <ShortcutForm
            form={form}
            change={(value) => {
              settings.clearValidation?.()
              setForm(value)
            }}
            os={os}
            literal={literal}
            disabled={saveDisabled || (!form.id && full)}
            saving={!!saving}
            cancel={() => {
              if (!form.id) setDraft(form)
              back()
            }}
            save={() => {
              const name = [...form.name.trim()].slice(0, MAX_SHORTCUT_NAME).join('')
              const item = {
                id: newShortcutId(),
                key: form.key,
                ...(name ? { name } : {}),
              }
              apply(
                form.id
                  ? { kind: 'edit', id: form.id, item, nameChanged: form.nameChanged }
                  : { kind: 'add', item, nameChanged: form.nameChanged },
              )
            }}
            remove={form.id ? () => apply({ kind: 'delete', id: form.id! }) : undefined}
          />
        ) : items ? (
          <>
            <GlideList
              rows="li"
              className="k-rd-shortcut-list max-h-[min(55vh,26rem)] overflow-y-auto overscroll-contain"
            >
              <h3 className="mb-1 text-small font-medium text-tertiary">{t('shortcuts.hand')}</h3>
              <DragDropProvider
                sensors={tabSensors}
                onDragEnd={({ operation, canceled }) => {
                  const source = operation.source
                  if (
                    !canceled &&
                    isSortable(source) &&
                    source.id === hand[source.initialIndex]?.id
                  )
                    move(source.initialIndex, source.index)
                }}
              >
                <ol aria-label={t('shortcuts.hand')}>{hand.map(row)}</ol>
              </DragDropProvider>
              <h3 className="mt-2 mb-1 border-t pt-3 text-small font-medium text-tertiary">
                {t('shortcuts.others')}
              </h3>
              <ol aria-label={t('shortcuts.others')}>{others.map(row)}</ol>
            </GlideList>
            <div className="flex justify-end">
              <Button size="md" disabled={saveDisabled || full} onClick={() => setForm(draft)}>
                <Icon icon={Add01Icon} size={14} />
                {t('shortcuts.add')}
              </Button>
            </div>
          </>
        ) : null}
      </DialogContent>
    </Dialog>
  )
}
