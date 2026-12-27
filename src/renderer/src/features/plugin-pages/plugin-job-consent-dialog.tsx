// Dedicated host-owned cost confirmation dialog for platform 2 managed plugin jobs (`yuyu.jobs@1`).
// Mounted at the desktop shell root outside plugin pages; never shares a surface with session
// approvals, never offers "Always allow", defaults focus to Decline, enforces a 500 ms arm delay,
// and blocks key-repeat Enter.

import { useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import {
  PLUGIN_JOB_LIMITS,
  type PluginJobConsentAsk,
  type PluginJobConsentParam,
} from '@shared/plugin-jobs'
import { markHidden } from '@shared/hidden-text'
import { Dialog, DialogTitle } from '@renderer/components/ui/dialog'
import { Skeleton } from '@renderer/components/ui/skeleton'
import { SetButton } from '@renderer/features/settings/controls'
import { Clamp } from '@renderer/features/session/clamp'
import { SettingsDialogContent } from '@renderer/features/settings/settings-dialog'
import { SETTINGS_CORE_STYLES } from '@renderer/features/settings/settings-styles'
import { Glyph } from '@renderer/features/shell/glyph'
import { countdown } from '@renderer/lib/format'
import { errorCode, errorMessage, hostAt } from '@renderer/lib/host'
import { usePersistentStyles } from '@renderer/lib/persistent-styles'
import { useSeconds } from '@renderer/lib/use-now'
import { dismissPluginJobConsent, usePluginJobs } from '@renderer/stores/plugin-jobs'
import { usePluginLabel } from './entries'
import { PAGE_ICONS } from './page-icons'
import '../marketplace/marketplace-item.css'
import './plugin-pages.css'

// Past this a parameter takes a line of its own, where one taller than four lines folds.
const LONG_PARAMETER = 60
const PARAMETER_MAX_HEIGHT = 72

export function PluginJobConsentDialog() {
  const ask = usePluginJobs((state) => state.consents[0])
  return ask ? <LivePluginJobConsentCard key={ask.job} ask={ask} /> : null
}

function LivePluginJobConsentCard({ ask }: { ask: PluginJobConsentAsk }) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string>()
  const sending = useRef(false)
  const remaining = ask.expiresAt - useSeconds()

  useEffect(() => {
    if (remaining <= 0) dismissPluginJobConsent(ask.job)
  }, [ask.job, remaining])

  const onAnswer = async (allow: boolean, revealConfirmed: boolean) => {
    if (sending.current) return
    if (ask.expiresAt <= Date.now()) {
      dismissPluginJobConsent(ask.job)
      return
    }
    sending.current = true
    setBusy(true)
    setError(undefined)
    try {
      await hostAt(null, 'plugins.answerJobConsent', {
        job: ask.job,
        token: ask.token,
        allow,
        ...(ask.remoteMasked ? { revealConfirmed } : {}),
      })
      dismissPluginJobConsent(ask.job)
    } catch (reason) {
      const code = errorCode(reason)
      if (code === 'not_found') dismissPluginJobConsent(ask.job)
      else setError(errorMessage(reason))
    } finally {
      sending.current = false
      setBusy(false)
    }
  }

  return (
    <PluginJobConsentCard
      ask={ask}
      remainingMs={remaining}
      busy={busy}
      error={error}
      onAnswer={(allow, revealConfirmed) => void onAnswer(allow, revealConfirmed)}
    />
  )
}

export interface PluginJobConsentCardProps {
  ask?: PluginJobConsentAsk | null
  loading?: boolean
  remainingMs?: number
  busy?: boolean
  error?: string
  initialArmed?: boolean
  onAnswer: (allow: boolean, revealConfirmed: boolean) => void
}

/**
 * Isolated cost confirmation card rendered inside a protected top-layer shadow dialog.
 * Supports live, loading, empty, error, narrow, light/dark, and remote-masked states.
 */
export function PluginJobConsentCard({
  ask,
  loading = false,
  remainingMs,
  busy = false,
  error,
  initialArmed = false,
  onAnswer,
}: PluginJobConsentCardProps) {
  const { t } = useTranslation('yuyu')
  usePersistentStyles(SETTINGS_CORE_STYLES)
  const [armedJob, setArmedJob] = useState<string | null>(null)
  const [revealedJob, setRevealedJob] = useState<string | null>(null)
  const declineRef = useRef<HTMLButtonElement>(null)
  const label = usePluginLabel(ask?.pluginId)
  const plugin = ask && label(ask.pluginTitle, ask.source)
  const jobKey = ask?.job ?? null
  const armed = initialArmed || (jobKey !== null && armedJob === jobKey)
  const revealed = jobKey !== null && revealedJob === jobKey
  const remaining = remainingMs ?? (ask ? Math.max(0, ask.expiresAt - ask.createdAt) : 0)

  useEffect(() => {
    if (initialArmed || !jobKey) return
    const timer = setTimeout(() => setArmedJob(jobKey), PLUGIN_JOB_LIMITS.consentArmMs)
    return () => clearTimeout(timer)
  }, [jobKey, initialArmed])

  useEffect(() => {
    declineRef.current?.focus()
  }, [jobKey])

  const needsReveal = Boolean(ask?.remoteMasked && !revealed)
  const canConfirm = Boolean(ask) && !loading && !busy && armed && !needsReveal && remaining > 0

  const handleDecline = () => {
    if (busy) return
    onAnswer(false, revealed)
  }

  const handleConfirm = () => {
    if (!canConfirm) return
    onAnswer(true, revealed)
  }

  return (
    <Dialog
      protected
      surface="plugin-cost-consent"
      open
      onOpenChange={(open) => {
        if (!open) handleDecline()
      }}
    >
      <SettingsDialogContent
        className="mx-sheet-dialog mx-plugin-consent kpp-cost-dialog"
        onKeyDown={(event) => {
          if (event.key === 'Enter' && event.repeat) event.preventDefault()
        }}
      >
        <header className="mx-sheet-head">
          <div className="mx-sheet-head__text col-span-full">
            <DialogTitle className="mx-sheet-head__title">
              {plugin
                ? t('pluginJobs.consent.titleWithPlugin', { plugin: plugin.name })
                : t('pluginJobs.consent.title')}
            </DialogTitle>
            {plugin && (
              <p className="mx-sheet-head__sub" data-selectable="">
                <bdi>{plugin.source}</bdi> · <bdi>{markHidden(ask.hostLabel)}</bdi>
              </p>
            )}
          </div>
        </header>

        <div className="mx-sheet-body kpp-cost-body">
          {loading ? (
            <div
              className="kpp-cost-skel"
              aria-busy="true"
              aria-label={t('pluginJobs.consent.loading')}
            >
              <Skeleton className="kpp-skel-line" />
              <Skeleton className="kpp-skel-line" data-short="" />
              <Skeleton className="kpp-cost-skel__box" />
              <Skeleton className="kpp-skel-line" />
            </div>
          ) : !plugin ? (
            <div className="kpp-cost-empty">
              <Glyph icon={PAGE_ICONS.info} size={16} />
              <span>{t('pluginJobs.consent.empty')}</span>
            </div>
          ) : (
            <>
              <div className="kpp-cost-facts">
                <dl className="kpp-cost-dl">
                  <div className="kpp-cost-dl__row">
                    <dt>{t('pluginJobs.consent.fields.plugin')}</dt>
                    <dd>
                      <bdi>{plugin.name}</bdi>
                    </dd>
                  </div>
                  <div className="kpp-cost-dl__row">
                    <dt>{t('pluginJobs.consent.fields.target')}</dt>
                    <dd className="kpp-cost-mono" dir="ltr">
                      {ask.target}
                    </dd>
                  </div>
                  {ask.model !== null && (
                    <div className="kpp-cost-dl__row">
                      <dt>{t('pluginJobs.consent.fields.model')}</dt>
                      <dd className="kpp-cost-mono" dir="ltr">
                        {ask.model}
                      </dd>
                    </div>
                  )}
                  <div className="kpp-cost-dl__row">
                    <dt>{t('pluginJobs.consent.fields.requests')}</dt>
                    <dd>{t('pluginJobs.consent.requestCount', { count: ask.requestCount })}</dd>
                  </div>
                  <div className="kpp-cost-dl__row">
                    <dt>{t('pluginJobs.consent.fields.maxOutputs')}</dt>
                    <dd>
                      {ask.maxOutputs !== null
                        ? t('pluginJobs.consent.outputCount', { count: ask.maxOutputs })
                        : ask.parameters.length > 0
                          ? t('pluginJobs.consent.outputCountInParameters')
                          : t('pluginJobs.consent.outputCountUnknown')}
                    </dd>
                  </div>
                  <div className="kpp-cost-dl__row kpp-cost-dl__row--cost">
                    <dt>{t('pluginJobs.consent.fields.cost')}</dt>
                    <dd className="kpp-cost-charge">
                      <Glyph icon={PAGE_ICONS.alert} size={14} />
                      <span>
                        {ask.costKnown && ask.costText
                          ? ask.costText
                          : t('pluginJobs.consent.costUnknown')}
                      </span>
                    </dd>
                  </div>
                  {ask.parameters.length > 0 && (
                    <div className="kpp-cost-dl__row">
                      <dt>{t('pluginJobs.consent.fields.parameters')}</dt>
                      <dd className="kpp-cost-params">
                        {ask.parameters.map((param, index) => (
                          <ConsentParameter key={index} {...param} />
                        ))}
                      </dd>
                    </div>
                  )}
                </dl>
              </div>

              {ask.remoteMasked ? (
                <div className="kpp-cost-masked">
                  <div className="kpp-cost-masked__head">
                    <p className="kpp-cost-masked__note">
                      {t('pluginJobs.consent.remoteMaskedNotice')}
                    </p>
                    <SetButton
                      type="button"
                      variant="ghost"
                      disabled={busy}
                      onClick={() => setRevealedJob((prev) => (prev === jobKey ? null : jobKey))}
                    >
                      {revealed
                        ? t('pluginJobs.consent.hideContent')
                        : t('pluginJobs.consent.revealContent')}
                    </SetButton>
                  </div>
                  {revealed && <ConsentPromptAndRefs ask={ask} />}
                </div>
              ) : (
                <ConsentPromptAndRefs ask={ask} />
              )}

              {needsReveal && (
                <p className="kpp-cost-reveal-hint">{t('pluginJobs.consent.revealRequired')}</p>
              )}

              {error && (
                <div className="mx-errbox" role="alert">
                  <span className="mx-errbox__ic">
                    <Glyph icon={PAGE_ICONS.alert} size={16} />
                  </span>
                  <div className="mx-errbox__body">
                    <p>{error || t('pluginJobs.consent.errorFallback')}</p>
                  </div>
                </div>
              )}
            </>
          )}
        </div>

        <div className="mx-sheet-foot kpp-cost-foot">
          <div className="mx-sheet-foot__note kpp-cost-foot__meta">
            {ask && (
              <span className="kpp-cost-countdown">
                {t('pluginJobs.consent.expires', { time: countdown(remaining) })}
              </span>
            )}
            <span className="kpp-cost-once-note">
              {!armed && ask ? t('pluginJobs.consent.arming') : t('pluginJobs.consent.footerNote')}
            </span>
          </div>
          <div className="mx-sheet-foot__acts">
            <SetButton
              ref={declineRef}
              autoFocus
              variant="ghost"
              disabled={busy}
              onClick={handleDecline}
            >
              {t('pluginJobs.consent.decline')}
            </SetButton>
            <SetButton
              variant="primary"
              disabled={!canConfirm}
              loading={busy}
              onClick={handleConfirm}
            >
              {busy ? t('pluginJobs.consent.submitting') : t('pluginJobs.consent.confirmOnce')}
            </SetButton>
          </div>
        </div>
      </SettingsDialogContent>
    </Dialog>
  )
}

function ConsentParameter({ label, value }: PluginJobConsentParam) {
  const { t } = useTranslation('yuyu')
  const length = label.length + value.length
  const text = (
    <>
      <span className="kpp-cost-chip__k">{label}:</span> {value}
    </>
  )
  if (length <= LONG_PARAMETER && !value.includes('\n')) {
    return <span className="kpp-cost-chip">{text}</span>
  }
  return (
    <div className="kpp-cost-chip" data-long="" data-selectable="">
      <Clamp
        maxHeight={PARAMETER_MAX_HEIGHT}
        more={t('pluginJobs.consent.showAll', { count: length })}
        buttonClassName="-mx-1.5"
      >
        {text}
      </Clamp>
    </div>
  )
}

function ConsentPromptAndRefs({ ask }: { ask: PluginJobConsentAsk }) {
  const { t } = useTranslation('yuyu')
  return (
    <div className="kpp-cost-payload">
      <section className="kpp-cost-section">
        <h3 className="kpp-cost-section__title">{t('pluginJobs.consent.fields.prompt')}</h3>
        {ask.prompt ? (
          <p className="kpp-cost-prompt" data-selectable="">
            {ask.prompt}
          </p>
        ) : (
          <p className="kpp-cost-muted">{t('pluginJobs.consent.noPrompt')}</p>
        )}
      </section>
      <section className="kpp-cost-section">
        <h3 className="kpp-cost-section__title">{t('pluginJobs.consent.fields.refs')}</h3>
        {ask.thumbnails.length > 0 ? (
          <div className="kpp-cost-thumbs">
            {ask.thumbnails.map((thumb) => (
              <figure key={thumb.index} className="kpp-cost-thumb">
                <img
                  src={thumb.dataUrl}
                  width={thumb.width}
                  height={thumb.height}
                  alt={t('pluginJobs.consent.refLabel', {
                    index: thumb.index,
                    width: thumb.width,
                    height: thumb.height,
                  })}
                  className="kpp-cost-thumb__img"
                />
                <figcaption className="kpp-cost-thumb__cap">
                  {thumb.width}×{thumb.height}
                </figcaption>
              </figure>
            ))}
          </div>
        ) : (
          <p className="kpp-cost-muted">{t('pluginJobs.consent.noRefs')}</p>
        )}
      </section>
    </div>
  )
}
