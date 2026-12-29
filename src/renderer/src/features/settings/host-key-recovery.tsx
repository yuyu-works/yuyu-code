import { useEffect, useLayoutEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import type { DeviceKeyPrompt } from '@shared/remote/hosts'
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
import { useHostsStore } from '@renderer/stores/hosts'
import { DangerButton, SetButton } from './controls'
import { GroupNote } from './rows'

export function HostKeyRecovery() {
  const { t } = useTranslation(['settings', 'common'])
  const failed = useHostsStore((s) => s.status?.keyFailed === true)
  const resettable = useHostsStore((s) => s.status?.keyResettable === true)
  const [prompt, setPrompt] = useState<DeviceKeyPrompt | null>(null)
  const [busy, setBusy] = useState<'retry' | 'reset' | null>(null)
  const [notice, setNotice] = useState<'failed' | 'reset' | null>(null)
  const { setDeviceKeyView, retryDeviceKey, answerDeviceKeyReset } = window.kettu.hosts

  useLayoutEffect(() => {
    if (!failed || !setDeviceKeyView) return
    void setDeviceKeyView(true).catch(() => setNotice('failed'))
    return () => {
      void setDeviceKeyView(false).catch(() => {})
    }
  }, [failed, setDeviceKeyView])

  useEffect(() => {
    if (!prompt) return
    const dismiss = () => setPrompt(null)
    window.addEventListener('blur', dismiss)
    const timer = setTimeout(
      () => {
        setPrompt(null)
        setNotice('failed')
      },
      Math.max(0, prompt.expiresAt - Date.now()),
    )
    return () => {
      window.removeEventListener('blur', dismiss)
      clearTimeout(timer)
    }
  }, [prompt])

  if (!failed)
    return notice === 'reset' ? <GroupNote>{t('hosts.recovery.success')}</GroupNote> : null

  const run = async (action: 'retry' | 'reset', approve?: boolean) => {
    if (!retryDeviceKey || !answerDeviceKeyReset || busy) return
    setBusy(action)
    setNotice(null)
    setPrompt(null)
    try {
      const result =
        prompt && approve !== undefined
          ? await answerDeviceKeyReset({ approvalId: prompt.approvalId, approve })
          : await retryDeviceKey(action === 'reset')
      if (typeof result === 'object') setPrompt(result)
      else if (result === 'reset' || result === 'failed') setNotice(result)
    } catch {
      setNotice('failed')
    } finally {
      setBusy(null)
    }
  }

  return (
    <>
      <GroupNote>
        <span className="k-danger">
          {resettable ? t('hosts.recovery.locked') : t('hosts.recovery.unavailable')}
        </span>
      </GroupNote>
      {retryDeviceKey && answerDeviceKeyReset && (
        <div className="flex flex-wrap items-center gap-2">
          <SetButton loading={busy === 'retry'} disabled={!!busy} onClick={() => void run('retry')}>
            {t('hosts.recovery.retry')}
          </SetButton>
          {resettable && (
            <DangerButton
              busy={busy === 'reset'}
              disabled={!!busy}
              onClick={() => void run('reset')}
            >
              {t('hosts.recovery.reset')}
            </DangerButton>
          )}
        </div>
      )}
      {notice === 'failed' && (
        <GroupNote>
          <span role="alert">{t('hosts.recovery.failed')}</span>
        </GroupNote>
      )}
      <AlertDialog
        protected
        surface="confirm"
        open={!!prompt}
        onOpenChange={(open) => {
          if (!open && prompt) void run('reset', false)
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t('hosts.recovery.title')}</AlertDialogTitle>
            <AlertDialogDescription>{t('hosts.recovery.body')}</AlertDialogDescription>
            {!!prompt?.names.length && (
              <ul
                className="max-h-40 overflow-y-auto text-ui wrap-anywhere"
                aria-label={t('hosts.recovery.affected')}
              >
                {prompt.names.map((name, i) => (
                  <li key={i}>
                    <bdi>{name}</bdi>
                  </li>
                ))}
              </ul>
            )}
            {prompt?.incomplete && <p className="text-ui">{t('hosts.recovery.incomplete')}</p>}
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{t('common:actions.cancel')}</AlertDialogCancel>
            <AlertDialogAction variant="destructive" onClick={() => void run('reset', true)}>
              {t('hosts.recovery.confirm')}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  )
}
