// A routine's prompt among its settings: how it starts, and the whole of it, to read or to edit,
// in a dialog.

import { useEffect, useRef, useState } from 'react'
import { Alert02Icon, Copy01Icon, Tick02Icon } from '@hugeicons/core-free-icons'
import { useTranslation } from 'react-i18next'
import type { RoutineView } from '@shared/routines'
import { Icon } from '@renderer/components/affect/app-shell'
import { Dialog, DialogContent, DialogTitle } from '@renderer/components/ui/dialog'
import { promptPreview } from './detail-model'
import { Notice } from './kit'
import { PromptField } from './prompt-field'
import type { RoutineEdits } from './use-routine-edits'

const COPIED_MS = 1600

export function PromptCard({ routine, edits }: { routine: RoutineView; edits: RoutineEdits }) {
  const { t } = useTranslation('routines')
  const { prompt, promptUnsaved, promptError } = edits
  const [shown, setShown] = useState<'read' | 'edit' | null>(null)
  const [copied, setCopied] = useState(false)
  const timer = useRef<number | undefined>(undefined)
  useEffect(() => () => window.clearTimeout(timer.current), [])

  const copy = () => {
    void navigator.clipboard.writeText(prompt).then(
      () => {
        setCopied(true)
        window.clearTimeout(timer.current)
        timer.current = window.setTimeout(() => setCopied(false), COPIED_MS)
      },
      // The icon that stays as it was says that nothing was copied.
      () => {},
    )
  }

  return (
    <div className="k-rl__card k-set__prompt">
      <header>
        <span>
          {t('routine.prompt')}
          {promptUnsaved && <em>{t('detail.set.unsaved')}</em>}
        </span>
        <button
          type="button"
          className="ui-as-icon-btn"
          aria-label={t(copied ? 'routine.copiedPrompt' : 'routine.copyPrompt')}
          title={t(copied ? 'routine.copiedPrompt' : 'routine.copyPrompt')}
          data-copied={copied || undefined}
          onClick={copy}
        >
          <Icon icon={copied ? Tick02Icon : Copy01Icon} size={13} />
        </button>
        <button type="button" className="k-set__edit" onClick={() => setShown('edit')}>
          {t('routine.editPrompt')}
        </button>
      </header>
      <button
        type="button"
        className="k-set__text"
        aria-label={t('routine.expandPrompt')}
        onClick={() => setShown(promptUnsaved ? 'edit' : 'read')}
      >
        {promptPreview(prompt)}
      </button>
      <Dialog open={shown !== null} onOpenChange={(open) => !open && setShown(null)}>
        <DialogContent size="wide" className="ui-as k-set__sheet">
          <DialogTitle className="sr-only">{t('routine.prompt')}</DialogTitle>
          {promptError && (
            <Notice tone="red" mark={<Icon icon={Alert02Icon} size={16} />}>
              {promptError}
            </Notice>
          )}
          <PromptField
            isNew={false}
            value={prompt}
            savedValue={routine.prompt}
            initialEditing={shown === 'edit'}
            initialExpanded
            onChange={edits.editPrompt}
            onCommit={edits.savePrompt}
            onRevert={edits.revertPrompt}
            {...(shown === 'edit' ? { onFinish: () => setShown(null) } : {})}
          />
        </DialogContent>
      </Dialog>
    </div>
  )
}
