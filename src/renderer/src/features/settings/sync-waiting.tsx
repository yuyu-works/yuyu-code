// What Settings > Cloud sync asks and tells the user: what sync waits for and what it could not
// sync.

import { useTranslation } from 'react-i18next'
import { isConflictNoticeGroup, type SyncIssue } from '@shared/config-sync'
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
import { Dialog } from '@renderer/components/ui/dialog'
import { isWeb } from '@renderer/lib/platform'
import { useConfigSyncStore, useSyncDialogStore } from '@renderer/stores/config-sync'
import { ControlError, SetButton } from './controls'
import {
  SettingsDialogBody,
  SettingsDialogContent,
  SettingsDialogFooter,
  SettingsDialogHeader,
} from './settings-dialog'
import { syncWaitsFor, useSyncActionError } from './sync-text'

export function SyncWaitingRow() {
  const { t } = useTranslation('yuyu')
  const actionError = useSyncActionError('waiting')
  const waiting = useConfigSyncStore((s) => syncWaitsFor(s.state))
  const busy = useConfigSyncStore((s) => s.busy)
  const confirmSync = useConfigSyncStore((s) => s.confirmSync)
  const setEnabled = useConfigSyncStore((s) => s.setEnabled)
  const openKey = useSyncDialogStore((s) => s.openKey)
  if (!waiting) return null

  return (
    <div className="ui-sg-row">
      <span className="ui-sg-label">
        <b>{t(`sync.waiting.${waiting}.title`)}</b>
        <small>{t(`sync.waiting.${waiting}.body`)}</small>
      </span>
      <span className="ui-sg-control">
        <ControlError error={actionError} />
        <span className="ks-inline-actions ks-inline-actions--wrap">
          {waiting === 'key' ? (
            <>
              <SetButton variant="ghost" size="sm" onClick={() => openKey('handoff')}>
                {t('sync.waiting.key.handoff')}
              </SetButton>
              {!isWeb && (
                <SetButton variant="primary" size="sm" onClick={() => openKey('restore')}>
                  {t('sync.waiting.key.restore')}
                </SetButton>
              )}
            </>
          ) : (
            <>
              <SetButton
                variant="ghost"
                size="sm"
                disabled={busy !== null}
                onClick={() => void setEnabled(false).catch(() => {})}
              >
                {t(`sync.waiting.${waiting}.decline`)}
              </SetButton>
              <SetButton
                variant="primary"
                size="sm"
                loading={busy === `confirm:${waiting}`}
                disabled={busy !== null}
                onClick={() => void confirmSync(waiting).catch(() => {})}
              >
                {t(`sync.waiting.${waiting}.confirm`)}
              </SetButton>
            </>
          )}
        </span>
      </span>
    </div>
  )
}

export function SyncIssuesRow() {
  const { t } = useTranslation('yuyu')
  const count = useConfigSyncStore((s) => s.state?.issues?.length ?? 0)
  const openIssues = useSyncDialogStore((s) => s.openIssues)
  if (count === 0) return null

  return (
    <div className="ui-sg-row">
      <span className="ui-sg-label">
        <b>{t('sync.issues.title', { count })}</b>
        <small>{t('sync.issues.body')}</small>
      </span>
      <span className="ui-sg-control">
        <SetButton variant="secondary" size="sm" onClick={openIssues}>
          {t('sync.issues.open')}
        </SetButton>
      </span>
    </div>
  )
}

/** The limit an item passed here, before it was ever encrypted, depends on what it is. */
function reasonKeyOf(issue: SyncIssue) {
  if (issue.reason === 'read_failed' && !issue.itemId) return 'folder_failed'
  if (issue.reason !== 'too_large') return issue.reason
  if (issue.domain === 'commands-roles') return 'too_large_command'
  if (issue.domain === 'workflows') return 'too_large_workflow'
  return issue.domain === 'skills' ? 'too_large_skill' : 'too_large'
}

function SyncIssuesDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const { t } = useTranslation('yuyu')
  const issues = useConfigSyncStore((s) => s.state?.issues)

  return (
    <Dialog open={open} onOpenChange={(next) => !next && onClose()}>
      <SettingsDialogContent className="ks-dialog">
        <SettingsDialogHeader title={t('sync.issues.dialogTitle')}>
          {t('sync.issues.dialogBody')}
        </SettingsDialogHeader>
        <SettingsDialogBody>
          <div className="ks-peer-list">
            {(issues ?? []).map((issue) => (
              <div key={`${issue.domain}:${issue.itemId}:${issue.reason}`} className="ks-peer-row">
                <div>
                  <div className="ks-peer-row__name">
                    {isConflictNoticeGroup(issue.domain, issue.itemId)
                      ? t('sync.noticeTitle')
                      : t('sync.issues.line', {
                          domain: t(
                            `sync.domains.${issue.itemId.startsWith('role:') ? 'role' : issue.domain}`,
                          ),
                          title: issue.title,
                        }).trim()}
                  </div>
                  <div className="ks-peer-row__meta">
                    {t(`sync.issues.reasons.${reasonKeyOf(issue)}`)}
                  </div>
                </div>
              </div>
            ))}
          </div>
        </SettingsDialogBody>
        <SettingsDialogFooter>
          <SetButton variant="secondary" size="md" onClick={onClose}>
            {t('sync.issues.close')}
          </SetButton>
        </SettingsDialogFooter>
      </SettingsDialogContent>
    </Dialog>
  )
}

function SyncAccountDialog({
  resume,
  onClose,
}: {
  resume: (() => Promise<void>) | null
  onClose: () => void
}) {
  const { t } = useTranslation('yuyu')
  const busy = useConfigSyncStore((s) => s.busy)
  const confirmSync = useConfigSyncStore((s) => s.confirmSync)
  const setEnabled = useConfigSyncStore((s) => s.setEnabled)

  const decline = (): void => {
    onClose()
    void setEnabled(false).catch(() => {})
  }
  const merge = async (): Promise<void> => {
    try {
      await confirmSync('account')
      onClose()
      await resume?.()
    } catch {
      // The page shows the error.
      onClose()
    }
  }

  return (
    <AlertDialog open={resume !== null} onOpenChange={(next) => !next && decline()}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{t('sync.accountDialog.title')}</AlertDialogTitle>
          <AlertDialogDescription>{t('sync.accountDialog.body')}</AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>{t('sync.waiting.account.decline')}</AlertDialogCancel>
          <AlertDialogAction disabled={busy !== null} onClick={() => void merge()}>
            {t('sync.waiting.account.confirm')}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  )
}

export function SyncWaitingDialogs() {
  const dialog = useSyncDialogStore((s) => s.dialog)
  const close = useSyncDialogStore((s) => s.close)
  return (
    <>
      <SyncAccountDialog
        resume={dialog?.kind === 'account' ? dialog.resume : null}
        onClose={close}
      />
      <SyncIssuesDialog open={dialog?.kind === 'issues'} onClose={close} />
    </>
  )
}
