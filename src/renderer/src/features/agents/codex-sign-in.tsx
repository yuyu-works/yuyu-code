import { useCallback, useEffect, useId, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import type { AgentAuthMethod } from '@shared/agent-host'
import {
  CODEX_DEVICE_PAGE,
  codexRedirect,
  codexCallbackUrl,
  MAX_CODEX_CALLBACK_LENGTH,
} from '@shared/codex-login'
import { Button as ActionButton } from '@renderer/components/affect/button'
import { Button } from '@renderer/components/ui/button'
import { Checkbox } from '@renderer/components/ui/checkbox'
import { Input } from '@renderer/components/ui/input'
import { ProtectedSurface } from '@renderer/components/ui/protected-surface'
import { Spinner } from '@renderer/components/ui/spinner'
import { cn } from '@renderer/lib/utils'
import { openSignInPage, submitCodexCallback, type StartedSignIn } from '@renderer/stores/agents'

export function CodexSignIn({
  methods,
  started,
  busy,
  onStart,
  onCancel,
}: {
  methods: readonly AgentAuthMethod[]
  started: StartedSignIn | null
  busy: boolean
  onStart: (method: AgentAuthMethod) => void
  onCancel: () => void
}) {
  const { t } = useTranslation(['session', 'common'])
  if (!started) {
    return (
      <div className="flex w-full min-w-0 flex-col gap-2 text-left">
        <div className="flex flex-wrap gap-2">
          {methods
            .filter((m) => m.type === 'agent' && m.delegated)
            .map((method) => (
              <Button
                key={method.id}
                size="compact"
                variant={method.id === 'chat-gpt-device-code' ? 'default' : 'outline'}
                disabled={busy}
                onClick={() => onStart(method)}
              >
                {method.name}
              </Button>
            ))}
        </div>
        <p className="text-xs text-muted-foreground">{t('signIn.codex.deviceHint')}</p>
      </div>
    )
  }
  const { page, deviceCode, authorized } = started
  const finishing = authorized || started.callback === 'sent'
  const refused = !finishing && started.callback === 'refused'
  const startAgain = () => {
    const method = methods.find((m) => m.id === started.methodId)
    if (method) onStart(method)
    else onCancel()
  }
  return (
    <ProtectedSurface surface="sign-in" elevated className="w-full min-w-0">
      <div key={started.signInId} className="flex flex-col gap-2 text-left text-ui text-foreground">
        <div className="flex min-h-control flex-wrap items-center gap-2">
          <span
            role="status"
            className={cn(
              'flex min-w-0 flex-1 items-center gap-1.5 font-medium',
              refused && 'text-danger',
            )}
          >
            {!refused && <Spinner className="size-3" />}
            {t(
              finishing
                ? 'signIn.codex.finishing'
                : refused
                  ? 'signIn.codex.returnFailed'
                  : page
                    ? 'signIn.codex.wait'
                    : 'signIn.codex.start',
            )}
          </span>
          {!authorized && (
            <Button size="compact" variant="ghost" onClick={onCancel}>
              {t('common:actions.cancel')}
            </Button>
          )}
        </div>
        {page && !finishing && !refused && (
          <>
            <p className="text-xs text-muted-foreground">
              {t(deviceCode ? 'signIn.codex.instructions' : 'signIn.codex.browserHint')}
            </p>
            {deviceCode && <SignInValue value={deviceCode} code />}
            <SignInValue value={page} />
            {deviceCode && (
              <p className="text-xs text-muted-foreground">{t('signIn.codex.security')}</p>
            )}
          </>
        )}
        {page && !deviceCode ? (
          <BrowserCallback
            page={page}
            started={started}
            finishing={finishing}
            refused={refused}
            onStartAgain={startAgain}
          />
        ) : (
          finishing && (
            <div className="flex justify-end">
              <ActionButton loading>{t('signIn.codex.finish')}</ActionButton>
            </div>
          )
        )}
      </div>
    </ProtectedSurface>
  )
}

function BrowserCallback({
  page,
  started,
  finishing,
  refused,
  onStartAgain,
}: {
  page: string
  started: StartedSignIn
  finishing: boolean
  refused: boolean
  onStartAgain: () => void
}) {
  const { t } = useTranslation('session')
  const id = useId()
  const [address, setAddress] = useState('')
  const [autoFill, setAutoFill] = useState(false)
  const [status, setStatus] = useState<'idle' | 'reading' | 'unavailable' | 'invalid'>('idle')
  const revision = useRef(0)
  const redirect = codexRedirect(page)
  const callback = codexCallbackUrl(page, address)
  const asking = !finishing && !refused
  const fill = useCallback(async () => {
    const read = ++revision.current
    setAutoFill(false)
    setStatus('reading')
    try {
      const value = codexCallbackUrl(page, await navigator.clipboard.readText())
      if (revision.current !== read) return
      if (value) setAddress(value)
      setStatus(value ? 'idle' : 'invalid')
    } catch {
      if (revision.current === read) setStatus('unavailable')
    }
  }, [page])
  useEffect(() => {
    if (!autoFill || !asking) return
    const onReturn = () => void fill()
    window.addEventListener('focus', onReturn, { once: true })
    return () => window.removeEventListener('focus', onReturn)
  }, [autoFill, asking, fill])

  const submit = () => {
    if (!callback) return
    revision.current++
    setAutoFill(false)
    setAddress('')
    void submitCodexCallback(started, callback)
  }
  if (!redirect) return null
  const invalid = status === 'invalid' || (!!address.trim() && !callback)
  return (
    <div className={cn('flex min-w-0 flex-col gap-2', asking && 'border-t pt-2')}>
      {asking && (
        <>
          <label htmlFor={id} className="font-medium">
            {t('signIn.codex.callback')}
          </label>
          <p className="text-xs text-muted-foreground">{t('signIn.codex.returnHint')}</p>
          <Input
            id={id}
            type="password"
            autoComplete="off"
            spellCheck={false}
            dir="ltr"
            placeholder={redirect + '?…'}
            value={address}
            maxLength={MAX_CODEX_CALLBACK_LENGTH}
            aria-invalid={invalid}
            onPaste={(event) => {
              // Reject overlong pastes before the control can truncate them into a different URL.
              if (event.clipboardData.getData('text/plain').length <= MAX_CODEX_CALLBACK_LENGTH) {
                return
              }
              event.preventDefault()
              revision.current++
              setAutoFill(false)
              setStatus('invalid')
            }}
            onChange={(event) => {
              revision.current++
              setAutoFill(false)
              setStatus('idle')
              setAddress(event.target.value)
            }}
          />
          <label className="flex items-center gap-2 text-xs text-muted-foreground">
            <Checkbox
              checked={autoFill}
              onCheckedChange={setAutoFill}
              disabled={!!address || status === 'reading'}
            />
            {t('signIn.codex.autoFill')}
          </label>
          {(invalid || status === 'unavailable') && (
            <p role="alert" className="text-xs text-danger">
              {t(
                status === 'unavailable'
                  ? 'signIn.codex.pasteManually'
                  : 'signIn.codex.wrongCallback',
              )}
            </p>
          )}
        </>
      )}
      <div className="flex flex-wrap justify-end gap-1.5">
        {asking && (
          <Button
            size="compact"
            variant="outline"
            disabled={status === 'reading'}
            onClick={() => void fill()}
          >
            {status === 'reading' && <Spinner className="size-3" />}
            {t('signIn.codex.fill')}
          </Button>
        )}
        <ActionButton
          loading={finishing}
          disabled={asking && (!callback || invalid || status !== 'idle')}
          onClick={refused ? onStartAgain : submit}
        >
          {t(refused ? 'signIn.codex.again' : 'signIn.codex.submit')}
        </ActionButton>
      </div>
    </div>
  )
}

function SignInValue({ value, code = false }: { value: string; code?: boolean }) {
  const { t } = useTranslation(['session', 'common'])
  const [result, setResult] = useState<{ copied: boolean } | null>(null)
  useEffect(() => {
    if (!result?.copied) return
    const timer = setTimeout(() => {
      setResult((current) => (current === result ? null : current))
    }, 1600)
    return () => clearTimeout(timer)
  }, [result])
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(value)
      setResult({ copied: true })
    } catch {
      setResult({ copied: false })
    }
  }
  return (
    <div className="min-w-0 [contain:inline-size]">
      <div className="flex flex-wrap items-center gap-1.5 rounded-lg bg-muted py-1.5 pr-1.5 pl-2.5">
        <code
          data-selectable=""
          dir="ltr"
          className={
            code
              ? 'flex-auto select-all font-mono text-lg font-semibold tracking-wider whitespace-nowrap'
              : value === CODEX_DEVICE_PAGE
                ? 'min-w-0 flex-auto select-all font-mono text-xs wrap-anywhere'
                : 'min-w-0 grow basis-56 truncate select-all font-mono text-xs'
          }
        >
          {value}
        </code>
        <div className="flex flex-wrap gap-1.5">
          <Button size="compact" variant="outline" onClick={() => void copy()}>
            {result?.copied
              ? t('common:actions.copied')
              : t(code ? 'signIn.codex.copyCode' : 'signIn.codex.copyLink')}
          </Button>
          {!code && (
            <Button size="compact" onClick={() => openSignInPage(value)}>
              {t('signIn.codex.open')}
            </Button>
          )}
        </div>
      </div>
      {result?.copied === false && (
        <p role="alert" className="text-xs text-danger">
          {t('signIn.codex.fallback')}
        </p>
      )}
    </div>
  )
}
