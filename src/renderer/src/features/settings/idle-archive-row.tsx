// Settings > Conversations: archiving the sessions left without activity. The page tells how many
// go before a choice that archives more than the one in effect applies.

import { useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import {
  areIdleArchiveBackupFiles,
  asksBeforeIdleArchive,
  IDLE_ARCHIVE_DAYS,
  idleArchiveDialogMode,
  idleArchiveRowNote,
  skipsIdleArchiveConfirm,
  type IdleArchiveDays,
} from '@shared/idle-archive'
import { Dialog } from '@renderer/components/ui/dialog'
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
import { errorMessage } from '@renderer/lib/host'
import { useHostScope } from '@renderer/stores/host-scope'
import { resolveHostLabel } from '@renderer/stores/hosts'
import { useIdleArchivePause, useIdleArchivePauseStore } from '@renderer/stores/idle-archive-pause'
import { useIdleArchiveChoice } from './idle-archive-choice'
import { ControlError, SetButton, SettingSelect } from './controls'
import { PathActions, PathLine } from './places'
import {
  SettingsDialogBody,
  SettingsDialogContent,
  SettingsDialogFooter,
  SettingsDialogHeader,
} from './settings-dialog'
import { useApply } from './use-apply'

const OFF = 'off'

/** yuyu: Row description for auto-archive, naming unread records that hold it back. */
export function IdleArchiveDescription() {
  const { t } = useTranslation(['settings', 'yuyu', 'common'])
  const { hostId } = useHostScope()
  const current = useIdleArchiveChoice()
  const pause = useIdleArchivePause()
  const [filesOpen, setFilesOpen] = useState(false)
  const note = idleArchiveRowNote({
    days: current.days,
    confirmed: current.confirmed,
    pause,
  })
  if (note.kind !== 'paused' && filesOpen) setFilesOpen(false)
  if (note.kind === 'waiting') {
    return t('conversation.archiveInactive.waiting', { days: note.days })
  }
  if (note.kind !== 'paused') {
    return t('conversation.archiveInactive.description')
  }
  const allBackups = areIdleArchiveBackupFiles(note.files)
  return (
    <>
      {t('yuyu:idleArchive.paused', { count: note.files.length })}{' '}
      <button type="button" className="k-link" onClick={() => setFilesOpen(true)}>
        {t('yuyu:idleArchive.showFiles', { count: note.files.length })}
      </button>
      <Dialog open={filesOpen} onOpenChange={setFilesOpen}>
        <SettingsDialogContent>
          <SettingsDialogHeader
            title={t('yuyu:idleArchive.filesTitle', { count: note.files.length })}
          >
            {hostId === null
              ? allBackups
                ? t('yuyu:idleArchive.filesHint', { count: note.files.length })
                : t('yuyu:idleArchive.filesHintLive', { count: note.files.length })
              : allBackups
                ? t('yuyu:idleArchive.filesHintOn', {
                    count: note.files.length,
                    host: resolveHostLabel(hostId),
                  })
                : t('yuyu:idleArchive.filesHintLiveOn', {
                    count: note.files.length,
                    host: resolveHostLabel(hostId),
                  })}
          </SettingsDialogHeader>
          <SettingsDialogBody className="grid gap-1.5">
            {note.files.map((file) => (
              <PathLine key={file} path={file} actions={<PathActions path={file} />} />
            ))}
          </SettingsDialogBody>
          <SettingsDialogFooter>
            <SetButton onClick={() => setFilesOpen(false)}>{t('common:actions.close')}</SetButton>
          </SettingsDialogFooter>
        </SettingsDialogContent>
      </Dialog>
    </>
  )
}

export function IdleArchive() {
  const { t } = useTranslation(['settings', 'yuyu', 'common'])
  const { hostId, request } = useHostScope()
  const current = useIdleArchiveChoice()
  const [apply, error, clearError] = useApply()
  const [counting, setCounting] = useState(false)
  const [countError, setCountError] = useState<string | null>(null)
  const [asked, setAsked] = useState<{
    days: IdleArchiveDays
    count: number
    pausedFiles: readonly string[]
  } | null>(null)
  const [open, setOpen] = useState(false)
  // yuyu: It lets go of the focus while the host counts, so the question cannot give it back alone.
  const field = useRef<HTMLButtonElement>(null)

  const save = (days: IdleArchiveDays | null) =>
    void apply({ general: { archiveInactiveDays: days, archiveInactiveConfirmedDays: days } })

  const choose = async (days: IdleArchiveDays | null) => {
    setCountError(null)
    clearError()
    const asks = days === null ? 'no' : asksBeforeIdleArchive(current, days)
    if (days === null || asks === 'no') return save(days)
    setCounting(true)
    try {
      const result = await request('sessions.countInactive', { days })
      if (result.paused) {
        useIdleArchivePauseStore.getState().receive(hostId, result.paused)
      } else {
        useIdleArchivePauseStore.getState().clearIfPaused(hostId)
      }
      if (skipsIdleArchiveConfirm(asks, result)) return save(days)
      setAsked({ days, count: result.count, pausedFiles: result.paused?.files ?? [] })
      setOpen(true)
    } catch (e) {
      setCountError(errorMessage(e))
    } finally {
      setCounting(false)
    }
  }

  const { days } = current
  return (
    <>
      <ControlError error={countError ?? error} />
      {current.waiting && days !== null && (
        <SetButton loading={counting} onClick={() => void choose(days)}>
          {t('conversation.archiveInactive.review')}
        </SetButton>
      )}
      <SettingSelect
        ref={field}
        label={t('conversation.archiveInactive.name')}
        value={days === null ? OFF : String(days)}
        disabled={counting}
        options={[
          { value: OFF, label: t('conversation.archiveInactive.off') },
          ...IDLE_ARCHIVE_DAYS.map((value) => ({
            value: String(value),
            label: t('conversation.archiveInactive.days', { days: value }),
          })),
        ]}
        onChange={(value) =>
          void choose(IDLE_ARCHIVE_DAYS.find((item) => String(item) === value) ?? null)
        }
      />
      <AlertDialog protected surface="confirm" open={open} onOpenChange={setOpen}>
        <AlertDialogContent finalFocus={field}>
          <AlertDialogHeader>
            <AlertDialogTitle>
              {t('conversation.archiveInactive.dialogTitle', { days: asked?.days })}
            </AlertDialogTitle>
            <AlertDialogDescription>
              {(() => {
                const mode = idleArchiveDialogMode({
                  count: asked?.count ?? 0,
                  paused: asked ? { files: [...asked.pausedFiles] } : null,
                })
                if (mode.kind === 'paused') {
                  return t('yuyu:idleArchive.dialogPaused', {
                    count: mode.files.length,
                    days: asked?.days,
                  })
                }
                return mode.kind === 'count'
                  ? t('conversation.archiveInactive.dialogCount', { count: mode.count })
                  : t('conversation.archiveInactive.dialogNone')
              })()}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{t('common:actions.cancel')}</AlertDialogCancel>
            <AlertDialogAction
              onClick={() => {
                if (asked) save(asked.days)
                setOpen(false)
              }}
            >
              {t('conversation.archiveInactive.confirm')}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  )
}
