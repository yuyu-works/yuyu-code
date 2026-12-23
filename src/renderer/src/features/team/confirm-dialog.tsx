// Asks before something that takes access away.

import { type ReactNode, useState } from 'react'
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@renderer/components/ui/alert-dialog'
import { useTeamWorkspaceText } from './team-i18n'

export interface ConfirmRequest {
  title: string
  body: string
  action: string
  run: () => void
}

export function useConfirmDialog(): {
  dialog: ReactNode
  confirm: (request: ConfirmRequest) => void
} {
  const { t } = useTeamWorkspaceText()
  // Kept after closing, so the words stay while the dialog fades.
  const [asked, setAsked] = useState<{ request: ConfirmRequest; open: boolean } | null>(null)
  const setOpen = (open: boolean) => setAsked((prev) => prev && { ...prev, open })
  const dialog = asked && (
    <AlertDialog open={asked.open} onOpenChange={setOpen}>
      <AlertDialogContent className="gap-3.5 px-5.5 data-[size=default]:sm:max-w-105">
        <AlertDialogHeader>
          <AlertDialogTitle>{asked.request.title}</AlertDialogTitle>
        </AlertDialogHeader>
        <AlertDialogDescription className="text-small text-tertiary">
          {asked.request.body}
        </AlertDialogDescription>
        <AlertDialogFooter className="pt-1">
          <AlertDialogCancel>{t('teamWorkspace.common.cancel')}</AlertDialogCancel>
          <AlertDialogAction
            variant="destructive"
            onClick={() => {
              setOpen(false)
              asked.request.run()
            }}
          >
            {asked.request.action}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  )
  return { dialog, confirm: (request) => setAsked({ request, open: true }) }
}
