// The folders outside its project a routine may read, on its own page: the button that adds one, the
// field for its path where it is typed, and the list with a way to remove each.

import { Cancel01Icon, Folder01Icon, FolderAddIcon } from '@hugeicons/core-free-icons'
import { useTranslation } from 'react-i18next'
import { Icon } from '@renderer/components/affect/app-shell'
import { Button } from '@renderer/components/affect/button'
import { basename } from '@renderer/lib/format'
import { pageGlide } from '@renderer/lib/row-glide'
import type { ReadRootsEditor } from './use-read-roots'

const glideRoots = pageGlide('.k-roots__item')

export function AddReadRoot({ editor }: { editor: ReadRootsEditor }) {
  const { t } = useTranslation('routines')
  return (
    <button type="button" className="k-roots__add" disabled={!editor.canAdd} onClick={editor.pick}>
      <Icon icon={FolderAddIcon} size={14} />
      <span>{t('permission.readRoots.add')}</span>
    </button>
  )
}

export function ReadRootField({ editor }: { editor: ReadRootsEditor }) {
  const { t } = useTranslation('routines')
  if (!editor.typing) return null
  return (
    <form
      className="k-roots__form"
      onSubmit={(event) => {
        event.preventDefault()
        editor.add(editor.draft)
      }}
    >
      <input
        autoFocus
        type="text"
        className="ui-sg-input k-mono k-roots__input"
        value={editor.draft}
        placeholder={t('permission.readRoots.pathPlaceholder')}
        aria-label={t('permission.readRoots.name')}
        spellCheck={false}
        autoComplete="off"
        onChange={(event) => editor.setDraft(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === 'Escape') {
            event.preventDefault()
            event.stopPropagation()
            editor.cancel()
          } else if (event.key === 'Enter' && event.nativeEvent.isComposing) {
            event.preventDefault()
          }
        }}
      />
      <Button size="sm" variant="secondary" type="submit" disabled={!editor.draft.trim()}>
        {t('permission.readRoots.confirmAdd')}
      </Button>
      <Button size="sm" variant="ghost" type="button" onClick={editor.cancel}>
        {t('permission.readRoots.cancelAdd')}
      </Button>
    </form>
  )
}

export function ReadRootList({
  roots,
  editor,
}: {
  roots: readonly string[]
  editor: ReadRootsEditor
}) {
  const { t } = useTranslation('routines')
  if (roots.length === 0) return null
  return (
    <ul ref={glideRoots} className="k-roots__list" aria-label={t('permission.readRoots.name')}>
      {roots.map((folder) => (
        <li key={folder} className="k-roots__item">
          <span className="k-roots__icon" aria-hidden>
            <Icon icon={Folder01Icon} size={14} />
          </span>
          <span className="k-roots__text">
            <b>{basename(folder) || folder}</b>
            <small className="k-mono" title={folder}>
              {folder}
            </small>
          </span>
          <button
            type="button"
            className="k-roots__remove"
            aria-label={t('permission.readRoots.remove', { folder })}
            title={t('permission.readRoots.remove', { folder })}
            onClick={() => editor.remove(folder)}
          >
            <Icon icon={Cancel01Icon} size={13} />
          </button>
        </li>
      ))}
    </ul>
  )
}
