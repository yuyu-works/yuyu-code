import { useCallback, useEffect, useId, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import type { AgentAuthMethod } from '@shared/agent-host'
import {
  CODEX_DEVICE_PAGE,
  codexRedirect,
  codexCallbackUrl,
  MAX_CODEX_CALLBACK_LENGTH,
} from '@shared/codex-login'
import { Button } from '@renderer/components/ui/button'
import { Checkbox } from '@renderer/components/ui/checkbox'
import { Input } from '@renderer/components/ui/input'
import { ProtectedSurface } from '@renderer/components/ui/protected-surface'
import { Spinner } from '@renderer/components/ui/spinner'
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
  const { page, deviceCode } = started
  return (
    <ProtectedSurface surface="sign-in" elevated className="w-full min-w-0">
      <div key={started.signInId} className="flex flex-col gap-2 text-left text-ui text-foreground">
        <div className="flex flex-wrap items-center gap-2">
          <span role="status" className="flex flex-1 items-center gap-1.5 font-medium">
            <Spinner className="size-3" />
            {t(page ? 'signIn.codex.wait' : 'signIn.codex.start')}
          </span>
          <Button size="compact" variant="ghost" onClick={onCancel}>
            {t('common:actions.cancel')}
          </Button>
        </div>
        {page && (
          <>
            <p className="text-xs text-muted-foreground">
              {t(deviceCode ? 'signIn.codex.instructions' : 'signIn.codex.browserHint')}
            </p>
            {deviceCode && <SignInValue value={deviceCode} code />}
            <SignInValue value={page} />
            {!deviceCode && <BrowserCallback page={page} started={started} />}
            {deviceCode && (
              <p className="text-xs text-muted-foreground">{t('signIn.codex.security')}</p>
            )}
          </>
        )}
      </div>
    </ProtectedSurface>
  )
}

function BrowserCallback({ page, started }: { page: string; started: StartedSignIn }) {
  const { t } = useTranslation('session')
  const id = useId()
  const [address, setAddress] = useState('')
  const [autoFill, setAutoFill] = useState(false)
  const [status, setStatus] = useState<
    'idle' | 'reading' | 'unavailable' | 'invalid' | 'sending' | 'sent' | 'failed'
  >('idle')
  const revision = useRef(0)
  const redirect = codexRedirect(page)
  const callback = codexCallbackUrl(page, address)
  const locked = status === 'sending' || status === 'sent' || status === 'failed'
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
    if (!autoFill) return
    const onReturn = () => void fill()
    window.addEventListener('focus', onReturn, { once: true })
    return () => window.removeEventListener('focus', onReturn)
  }, [autoFill, fill])

  const submit = async () => {
    if (!callback || locked) return
    revision.current++
    setAutoFill(false)
    setStatus('sending')
    setAddress('')
    const sent = await submitCodexCallback(started, callback).catch(() => false)
    setStatus(sent ? 'sent' : 'failed')
  }
  if (!redirect) return null
  if (locked)
    return (
      <p
        role="status"
        className={status === 'failed' ? 'text-xs text-danger' : 'text-xs text-muted-foreground'}
      >
        {t(status === 'failed' ? 'signIn.codex.returnFailed' : 'signIn.codex.returning')}
      </p>
    )
  const invalid = status === 'invalid' || (!!address.trim() && !callback)
  return (
    <div className="flex min-w-0 flex-col gap-2 border-t pt-2">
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
          if (event.clipboardData.getData('text/plain').length <= MAX_CODEX_CALLBACK_LENGTH) return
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
            status === 'unavailable' ? 'signIn.codex.pasteManually' : 'signIn.codex.wrongCallback',
          )}
        </p>
      )}
      <div className="flex flex-wrap justify-end gap-1.5">
        <Button
          size="compact"
          variant="outline"
          disabled={status === 'reading'}
          onClick={() => void fill()}
        >
          {status === 'reading' && <Spinner className="size-3" />}
          {t('signIn.codex.fill')}
        </Button>
        <Button
          size="compact"
          disabled={!callback || invalid || status !== 'idle'}
          onClick={() => void submit()}
        >
          {t('signIn.codex.submit')}
        </Button>
      </div>
    </div>
  )
}

function SignInValue({ value, code = false }: { value: string; code?: boolean }) {
  const { t } = useTranslation(['session', 'common'])
  const [result, setResult] = useState<'copied' | 'failed' | null>(null)
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(value)
      setResult('copied')
      setTimeout(() => setResult(null), 1600)
    } catch {
      setResult('failed')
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
            {result === 'copied'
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
      {result === 'failed' && (
        <p role="alert" className="text-xs text-danger">
          {t('signIn.codex.fallback')}
        </p>
      )}
    </div>
  )
}
