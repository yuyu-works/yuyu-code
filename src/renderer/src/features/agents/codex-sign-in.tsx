import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import type { AgentAuthMethod } from '@shared/agent-host'
import { CODEX_DEVICE_PAGE } from '@shared/codex-login'
import { Button } from '@renderer/components/ui/button'
import { ProtectedSurface } from '@renderer/components/ui/protected-surface'
import { Spinner } from '@renderer/components/ui/spinner'
import { openSignInPage, type StartedSignIn } from '@renderer/stores/agents'

export function CodexSignIn({
  methods,
  started,
  busy,
  onStart,
  onCancel,
}: {
  methods: AgentAuthMethod[]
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
            {deviceCode && (
              <p className="text-xs text-muted-foreground">{t('signIn.codex.security')}</p>
            )}
          </>
        )}
      </div>
    </ProtectedSurface>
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
