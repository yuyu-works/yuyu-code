import { useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import type { WorktreeInspection } from '@shared/git'
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@renderer/components/ui/alert-dialog'
import { Button } from '@renderer/components/ui/button'
import { DialogNote } from '@renderer/components/ui/dialog-parts'
import { errorCode, errorMessage } from '@renderer/lib/host'

interface Warning {
  token: string
  message: string
  answer: (yes: boolean) => void
}

/** One answer per warning, including when removing several worktrees along with their tasks. */
export function useHiddenWork() {
  const { t } = useTranslation(['sidebar', 'common'])
  const [warning, setWarning] = useState<Warning | null>(null)
  const cancel = useRef<HTMLButtonElement>(null)
  useEffect(() => () => warning?.answer(false), [warning])

  /** A successful removal can itself return null or void. Only a cancelled review returns no result. */
  async function reviewed<S extends WorktreeInspection, R>(
    state: S,
    remove: (shown: S) => Promise<R>,
  ): Promise<{ outcome: R } | null> {
    let shown = state
    for (;;) {
      try {
        return { outcome: await remove(shown) }
      } catch (error) {
        if (errorCode(error) !== 'conflict') throw error
        const token = (error as { data?: { hiddenWork?: unknown } }).data?.hiddenWork
        if (token === null) throw new Error(errorMessage(error), { cause: error })
        if (typeof token !== 'string' || !token) throw error
        const yes = await new Promise<boolean>((answer) =>
          setWarning({ token, message: errorMessage(error), answer }),
        )
        setWarning(null)
        if (!yes) return null
        shown = { ...state, hiddenWork: token }
      }
    }
  }

  const dialog = warning && (
    <AlertDialog
      key={warning.token}
      protected
      surface="confirm"
      open
      onOpenChange={(open) => !open && warning.answer(false)}
    >
      <AlertDialogContent initialFocus={cancel}>
        <AlertDialogHeader>
          <AlertDialogTitle>{t('worktree.remove')}</AlertDialogTitle>
          <AlertDialogDescription>{t('worktree.hiddenWork')}</AlertDialogDescription>
        </AlertDialogHeader>
        <DialogNote tone="danger">
          <div className="max-h-48 overflow-y-auto wrap-anywhere whitespace-pre-wrap">
            {warning.message}
          </div>
        </DialogNote>
        <AlertDialogFooter>
          <AlertDialogCancel ref={cancel}>{t('common:actions.cancel')}</AlertDialogCancel>
          <Button size="md" variant="destructive" onClick={() => warning.answer(true)}>
            {t('worktree.remove')}
          </Button>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  )
  return { reviewed, dialog }
}
