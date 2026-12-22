// Full-page company server setup & certificate verification (Sections 2, 3, 4, 6, 9, 11).
// Progressive flow: Address -> Check certificate (frame b1) -> Sign in in browser.

import { useCallback, useEffect, useRef, useState, type KeyboardEvent } from 'react'
import {
  Alert02Icon,
  ArrowDown01Icon,
  Certificate01Icon,
  CheckmarkCircle02Icon,
  Copy01Icon,
  RefreshIcon,
  SecurityCheckIcon,
  ServerStack01Icon,
  Shield01Icon,
  Tick02Icon,
} from '@hugeicons/core-free-icons'
import { useTeamText } from './team-i18n'
import {
  fingerprintsMatch,
  markPageFingerprint,
  MAX_COMPANY_SERVERS,
  normalizeFingerprintInput,
  OFFICIAL_INSTANCE_ID,
  type ServerProbeResult,
} from '@shared/instances'
import { canShow } from '@renderer/app/history'
import { isWeb } from '@renderer/lib/platform'
import {
  applyInstancesSnapshot,
  cancelInstanceSignIn,
  signInInstance,
  switchActiveInstance,
  useInstancesStore,
} from '@renderer/stores/instances'
import {
  goBack,
  openNewSession,
  openSettings,
  openTeamInvite,
  useViewStore,
} from '@renderer/stores/view'
import {
  BrowserSignInCard,
  Button,
  CertChangedPanel,
  FingerprintHex,
  Head,
  ItFingerprintField,
  Pill,
  ServerAsideCards,
  TeamCard,
  TeamCardSkeleton,
  TeamIcon,
  TeamItem,
  TeamLine,
  TeamMono,
  TeamPageLayout,
} from './team-parts'
import { formatShortDate, friendlyIssuerName } from './team-status-format'

export interface AddServerPageProps {
  initialUrl?: string
  returnToInvite?: string
}

type Step = 'address' | 'verify' | 'signing-in'

function extractHost(raw: string | null | undefined): string {
  if (!raw) return ''
  const trimmed = raw.trim()
  const parsed = URL.parse(trimmed) ?? URL.parse(`https://${trimmed}`)
  return parsed?.host ?? trimmed
}

export default function AddServerPage({ initialUrl, returnToInvite }: AddServerPageProps) {
  const { t, i18n } = useTeamText()
  const snapshot = useInstancesStore((s) => s.snapshot)
  const managedLockedOrigin = snapshot?.effectivePolicy.lockedInstanceOrigin ?? null
  const isManagedFirstRun = Boolean(
    managedLockedOrigin && (!snapshot?.instances.length || initialUrl === managedLockedOrigin),
  )

  const [step, setStep] = useState<Step>('address')
  const [configMode, setConfigMode] = useState(false)
  const [address, setAddress] = useState(initialUrl ?? managedLockedOrigin ?? '')
  const [probing, setProbing] = useState(false)
  const [probeSlow, setProbeSlow] = useState(false)
  const [probe, setProbe] = useState<ServerProbeResult | null>(null)
  const [expectedFp, setExpectedFp] = useState('')
  const [saving, setSaving] = useState(false)
  const [saveError, setSaveError] = useState<string | null>(null)
  const [copiedFp, setCopiedFp] = useState(false)
  const [copiedDetails, setCopiedDetails] = useState(false)
  const [signingInId, setSigningInId] = useState<string | null>(null)
  const [offline, setOffline] = useState(
    typeof navigator !== 'undefined' && navigator.onLine === false,
  )

  const addressInputRef = useRef<HTMLInputElement | null>(null)
  const probeSeqRef = useRef(0)
  const autoProbedRef = useRef(false)

  useEffect(() => {
    const onOnline = () => setOffline(false)
    const onOffline = () => setOffline(true)
    window.addEventListener('online', onOnline)
    window.addEventListener('offline', onOffline)
    return () => {
      window.removeEventListener('online', onOnline)
      window.removeEventListener('offline', onOffline)
    }
  }, [])

  // Focus address input on Step 1.
  useEffect(() => {
    if (step === 'address' && !configMode) {
      addressInputRef.current?.focus()
    }
  }, [step, configMode])

  // Track >10s slow probe hint.
  useEffect(() => {
    if (!probing) return
    const timer = window.setTimeout(() => setProbeSlow(true), 10_000)
    return () => window.clearTimeout(timer)
  }, [probing])

  const leave = useCallback(() => {
    if (returnToInvite) {
      openTeamInvite(returnToInvite)
      return
    }
    if (useViewStore.getState().history.back.length > 0) {
      goBack(canShow)
      return
    }
    openNewSession(null, null)
  }, [returnToInvite])

  const goBackToAddress = useCallback(() => {
    probeSeqRef.current++
    setProbing(false)
    setProbeSlow(false)
    setStep('address')
    setSaveError(null)
  }, [])

  const runProbe = useCallback(
    async (raw?: string, keepFingerprint = false) => {
      const target = (raw ?? address).trim()
      if (!target) return
      const api = window.kettu?.instances
      if (!api) return
      const seq = ++probeSeqRef.current
      setProbing(true)
      setProbeSlow(false)
      setSaveError(null)
      try {
        const result = await api.probe(target)
        if (probeSeqRef.current !== seq) return
        setProbe(result)
        // Never auto-fill the IT fingerprint field when a server's certificate changed;
        // replacement must always be verified out-of-band by a human.
        if (result.comparison !== 'changed-mismatch' && result.importedFingerprint) {
          setExpectedFp(result.importedFingerprint)
        } else if (!keepFingerprint) {
          setExpectedFp('')
        }
        const badCert =
          result.comparison === 'invalid-hostname' ||
          result.comparison === 'invalid-expired' ||
          result.comparison === 'invalid-not-yet-valid' ||
          result.comparison === 'changed-mismatch'
        setStep(result.ok || badCert ? 'verify' : 'address')
      } catch (error) {
        if (probeSeqRef.current !== seq) return
        setStep('address')
        setProbe({
          ok: false,
          normalizedOrigin: null,
          certificate: null,
          previousCertificate: null,
          comparison: null,
          discovery: null,
          existingInstanceId: null,
          clientVersion: snapshot?.clientVersion ?? '0.0.0',
          versionSupported: false,
          policyEvaluation: null,
          errorCode: 'unreachable',
          errorDetail: error instanceof Error ? error.message : String(error),
        })
      } finally {
        if (probeSeqRef.current === seq) {
          setProbing(false)
        }
      }
    },
    [address, snapshot?.clientVersion],
  )

  useEffect(() => {
    const prefill = initialUrl ?? (isManagedFirstRun ? managedLockedOrigin : null)
    if (prefill && !autoProbedRef.current) {
      autoProbedRef.current = true
      void runProbe(prefill)
    }
  }, [initialUrl, isManagedFirstRun, managedLockedOrigin, runProbe])

  // Watch browser sign-in completion on Step 3.
  const signingInInstance = signingInId
    ? (snapshot?.instances.find((item) => item.id === signingInId) ?? null)
    : null
  const signingInSession = signingInId ? (snapshot?.accounts[signingInId] ?? null) : null

  useEffect(() => {
    if (step !== 'signing-in' || !signingInId) return
    if (signingInSession?.state === 'signed-in') {
      if (returnToInvite) {
        openTeamInvite(returnToInvite)
      } else {
        openNewSession(null, null)
      }
    }
  }, [returnToInvite, signingInId, signingInSession?.state, step])

  const cert = probe?.certificate ?? null
  const discovery = probe?.discovery ?? null
  const comparison = probe?.comparison ?? null
  const policyEval = probe?.policyEvaluation ?? null
  const existingSaved = probe?.existingInstanceId
    ? (snapshot?.instances.find((item) => item.id === probe.existingInstanceId) ?? null)
    : null
  const isAlreadyAddedClean = Boolean(
    existingSaved &&
    probe?.ok &&
    comparison !== 'changed-mismatch' &&
    comparison !== 'invalid-hostname' &&
    comparison !== 'invalid-expired' &&
    comparison !== 'invalid-not-yet-valid',
  )
  const isCertInvalid =
    comparison === 'invalid-hostname' ||
    comparison === 'invalid-expired' ||
    comparison === 'invalid-not-yet-valid'
  const isCertChanged = comparison === 'changed-mismatch'
  const needsManualPin =
    !isWeb && Boolean(cert) && (comparison === 'untrusted-new' || comparison === 'changed-mismatch')
  const normalizedExpectedFp = normalizeFingerprintInput(expectedFp)
  const fpMatches = Boolean(
    cert && normalizedExpectedFp && fingerprintsMatch(expectedFp, cert.sha256),
  )
  const fpMismatch = Boolean(expectedFp.trim().length > 0 && !fpMatches)

  const canTrust = Boolean(
    step === 'verify' &&
    probe?.ok &&
    discovery &&
    probe.normalizedOrigin &&
    probe.versionSupported &&
    !isCertInvalid &&
    policyEval?.blockedReason === null &&
    (!needsManualPin || fpMatches) &&
    !probing &&
    !saving,
  )

  const handleTrustAndProceed = useCallback(async () => {
    if (!canTrust || !probe?.normalizedOrigin || !discovery) return
    const api = window.kettu?.instances
    if (!api) return
    setSaving(true)
    setSaveError(null)
    try {
      const result = await api.trustAndAdd({
        origin: probe.normalizedOrigin,
        instanceId: discovery.instanceId,
        ...(needsManualPin && normalizedExpectedFp ? { expectedSha256: normalizedExpectedFp } : {}),
        ...(isCertChanged ? { confirmedCertificateChange: true } : {}),
        activate: true,
      })
      if (!result.ok) {
        // A check holds for ten minutes. Do it again, so that trying again can work.
        if (result.code === 'not-probed') await runProbe(probe.normalizedOrigin, true)
        setSaveError(t('teamInstances.addServer.errTrustFailed'))
        return
      }
      applyInstancesSnapshot(result.snapshot)
      if (returnToInvite) {
        if (result.instance.mode === 'self-hosted' && !isWeb) {
          setSigningInId(result.instance.id)
          setStep('signing-in')
          void signInInstance(result.instance.id)
          return
        }
        openTeamInvite(returnToInvite)
        return
      }
      if (result.instance.mode === 'self-hosted' && !isWeb) {
        setSigningInId(result.instance.id)
        setStep('signing-in')
        void signInInstance(result.instance.id)
        return
      }
      openNewSession(null, null)
    } catch {
      setSaveError(t('teamInstances.addServer.errTrustFailed'))
    } finally {
      setSaving(false)
    }
  }, [
    canTrust,
    discovery,
    isCertChanged,
    needsManualPin,
    normalizedExpectedFp,
    probe,
    returnToInvite,
    runProbe,
    t,
  ])

  // Esc cancels probe / returns to previous step / closes page.
  useEffect(() => {
    const onKeyDown = (event: globalThis.KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented || event.isComposing) return
      event.preventDefault()
      if (probing) {
        probeSeqRef.current++
        setProbing(false)
        return
      }
      if (step === 'signing-in' && signingInId) {
        void cancelInstanceSignIn(signingInId)
        setStep('verify')
        return
      }
      if (step === 'verify' && !isManagedFirstRun) {
        goBackToAddress()
        return
      }
      leave()
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [goBackToAddress, isManagedFirstRun, leave, probing, signingInId, step])

  const onAddressKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.nativeEvent.isComposing || event.keyCode === 229) return
    if (event.key === 'Enter') {
      event.preventDefault()
      if (address.trim() && !probing) void runProbe()
    }
  }

  const handleCopyFingerprint = async () => {
    if (!cert?.sha256) return
    try {
      await navigator.clipboard.writeText(
        needsManualPin ? markPageFingerprint(cert.sha256) : cert.sha256,
      )
      setCopiedFp(true)
      window.setTimeout(() => setCopiedFp(false), 1800)
    } catch {
      // Ignore clipboard failures.
    }
  }

  const handleCopyCertDetails = async () => {
    const lines = [
      `Server: ${serverTitle}`,
      `Address: ${probe?.normalizedOrigin ?? address}`,
      ...(probe?.previousCertificate?.sha256
        ? [`Previously trusted SHA-256: ${probe.previousCertificate.sha256}`]
        : []),
      ...(cert?.sha256 ? [`Received SHA-256: ${cert.sha256}`] : []),
      ...(cert?.subject ? [`Subject: ${cert.subject}`] : []),
      ...(cert?.issuer ? [`Issuer: ${cert.issuer}`] : []),
      ...(cert?.validTo ? [`Valid until: ${cert.validTo}`] : []),
    ]
    try {
      await navigator.clipboard.writeText(markPageFingerprint(lines.join('\n')))
      setCopiedDetails(true)
      window.setTimeout(() => setCopiedDetails(false), 1800)
    } catch {
      // Ignore clipboard failures.
    }
  }

  const oidcProvider = discovery?.identityProviders.find((p) => p.type === 'oidc')
  const loginHost = oidcProvider
    ? (URL.parse(oidcProvider.issuer)?.host ?? oidcProvider.issuer)
    : extractHost(discovery?.endpoints.account ?? probe?.normalizedOrigin)
  const targetHost = extractHost(probe?.normalizedOrigin ?? address)
  // The name a server reports is its own word until the user trusts it: only the Company row shows it.
  const serverTitle = existingSaved?.name ?? targetHost

  const notReached = probe?.errorCode === 'unreachable' || probe?.errorCode === 'timeout'
  const probeInlineError = (() => {
    if (!probe || probe.ok) return null
    if (offline && notReached) return t('teamInstances.addServer.errOffline')
    switch (probe.errorCode) {
      case 'server-limit':
        return t('teamInstances.addServer.errServerLimit', { limit: MAX_COMPANY_SERVERS })
      case 'official-service':
        return t('teamInstances.addServer.errOfficialService')
      case 'has-path':
        return t('teamInstances.addServer.errHasPath')
      case 'http-not-allowed':
        return t('teamInstances.addServer.errHttp')
      case 'invalid-config':
        return t('teamInstances.addServer.errBadConfig')
      case 'invalid-url':
        return t('teamInstances.addServer.errNotUrl')
      case 'timeout':
        return t('teamInstances.addServer.errTimeout', { host: targetHost })
      case 'redirect-refused':
        return t('teamInstances.addServer.errRedirect')
      case 'invalid-discovery':
        return t('teamInstances.addServer.errNotServer')
      case 'origin-mismatch':
        return t('teamInstances.addServer.errOriginMismatch')
      case 'managed-mismatch':
        return t('teamInstances.addServer.errManagedMismatch')
      default:
        return t('teamInstances.addServer.errUnreachable', { host: targetHost })
    }
  })()

  const isWebCertError = Boolean(
    isWeb && probe && !probe.ok && probe.errorCode === 'unreachable' && !offline,
  )

  const headerState = (() => {
    if (probing) return { text: t('teamInstances.addServer.stateConnecting'), tone: undefined }
    if (step === 'address') {
      return { text: t('teamInstances.addServer.stateNotConnected'), tone: undefined }
    }
    if (step === 'signing-in') {
      return { text: t('teamInstances.account.signingIn'), tone: undefined }
    }
    if (
      isCertInvalid ||
      isCertChanged ||
      (discovery && !probe?.versionSupported) ||
      policyEval?.blockedReason
    ) {
      return { text: t('teamInstances.addServer.stateAttention'), tone: 'fail' as const }
    }
    return { text: t('teamInstances.addServer.stateNotSignedIn'), tone: undefined }
  })()

  const pageTitle = isManagedFirstRun
    ? t('teamInstances.addServer.managedTitle')
    : t('teamInstances.addServer.title')

  // Full-page Section 6 blockers discovered during probe (invalid cert, cert changed, upgrade, policy).
  const hasFullPageBlocker = Boolean(
    step === 'verify' &&
    (isCertChanged ||
      isCertInvalid ||
      (discovery && !probe?.versionSupported) ||
      (discovery && policyEval?.blockedReason)),
  )

  const showAside = Boolean(
    step === 'verify' && discovery && !hasFullPageBlocker && !isAlreadyAddedClean,
  )

  const dock = (() => {
    if (step === 'signing-in' || hasFullPageBlocker) return undefined
    if (step === 'address') {
      if (isAlreadyAddedClean && existingSaved) {
        return (
          <>
            <span className="yy-team-dock-note">
              {t('teamInstances.addServer.alreadyAddedTitle', { server: existingSaved.name })}
            </span>
            <span className="yy-team-dock-actions">
              <Button size="md" variant="secondary" onClick={leave}>
                {t('teamInstances.common.cancel')}
              </Button>
              <Button
                size="md"
                onClick={async () => {
                  await switchActiveInstance(existingSaved.id)
                  openNewSession(null, null)
                }}
              >
                {t('teamInstances.addServer.openServer', { server: existingSaved.name })}
              </Button>
            </span>
          </>
        )
      }
      return (
        <>
          <span className="yy-team-dock-note">{t('teamInstances.addServer.step1DockNote')}</span>
          <span className="yy-team-dock-actions">
            <Button size="md" variant="secondary" onClick={leave}>
              {t('teamInstances.common.cancel')}
            </Button>
            <Button size="md" disabled={probing || !address.trim()} onClick={() => void runProbe()}>
              {probing
                ? t('teamInstances.addServer.stateConnecting')
                : notReached
                  ? t('teamInstances.common.retry')
                  : t('teamInstances.common.next')}
            </Button>
          </span>
        </>
      )
    }

    if (step === 'verify' && isAlreadyAddedClean && existingSaved) {
      return (
        <>
          <span className="yy-team-dock-note">
            {t('teamInstances.addServer.alreadyAddedTitle', { server: existingSaved.name })}
          </span>
          <span className="yy-team-dock-actions">
            <Button size="md" variant="secondary" onClick={goBackToAddress}>
              {t('teamInstances.addServer.changeAddress')}
            </Button>
            <Button
              size="md"
              onClick={async () => {
                await switchActiveInstance(existingSaved.id)
                openNewSession(null, null)
              }}
            >
              {t('teamInstances.addServer.openServer', { server: existingSaved.name })}
            </Button>
          </span>
        </>
      )
    }

    return (
      <>
        <span className="yy-team-dock-note">
          {saveError ? (
            <span className="yy-team-dock-error" role="alert">
              {saveError}
            </span>
          ) : (
            t('teamInstances.addServer.step2DockNote')
          )}
          {needsManualPin && (
            <>
              <br />
              {t('teamInstances.browserSignIn.notPrivateNote')}
            </>
          )}
        </span>
        <span className="yy-team-dock-actions">
          <Button size="md" variant="secondary" onClick={leave}>
            {t('teamInstances.common.cancel')}
          </Button>
          <Button size="md" disabled={!canTrust} onClick={() => void handleTrustAndProceed()}>
            {returnToInvite
              ? t('teamInstances.addServer.trustAndContinueInvite')
              : t('teamInstances.addServer.trustAndSignIn')}
          </Button>
        </span>
      </>
    )
  })()

  return (
    <TeamPageLayout
      backLabel={t('teamInstances.common.back')}
      onBack={step === 'verify' && !isManagedFirstRun ? goBackToAddress : leave}
      glyph={ServerStack01Icon}
      title={pageTitle}
      state={<span>{headerState.text}</span>}
      tone={headerState.tone}
      aside={
        showAside && discovery ? (
          <ServerAsideCards
            egress={discovery.egress}
            recovery={discovery.recovery}
            allowedModelEndpoints={policyEval?.allowedModelEndpoints ?? []}
            allowedGitHosts={policyEval?.allowedGitHosts ?? []}
          />
        ) : undefined
      }
      dock={dock}
    >
      {isManagedFirstRun && step === 'verify' && !hasFullPageBlocker && (
        <p className="yy-team-status-hero__sub mb-3">{t('teamInstances.addServer.managedSub')}</p>
      )}

      {/* Step 1: Enter server address or paste IT config text */}
      {step === 'address' && (
        <>
          <Head title={t('teamInstances.addServer.serverCard')} />
          <TeamCard>
            {!configMode ? (
              <div className="k-row">
                <div className="ui-sg-row">
                  <span className="ui-sg-label">
                    <b>{t('teamInstances.addServer.addressLabel')}</b>
                    <small>
                      {t('teamInstances.addServer.addressHint')}{' '}
                      <button
                        type="button"
                        className="yy-team-inline-link"
                        onClick={() => setConfigMode(true)}
                      >
                        {t('teamInstances.addServer.haveConfigLink')}
                      </button>
                    </small>
                  </span>
                  <span className="ui-sg-control yy-team-input-row">
                    <input
                      ref={addressInputRef}
                      type="url"
                      inputMode="url"
                      autoComplete="off"
                      spellCheck={false}
                      className="ui-sg-input k-input"
                      placeholder={t('teamInstances.addServer.addressPlaceholder')}
                      aria-label={t('teamInstances.addServer.addressLabel')}
                      value={address}
                      onChange={(e) => setAddress(e.target.value)}
                      onKeyDown={onAddressKeyDown}
                    />
                  </span>
                </div>
                {probeInlineError && !probing && (
                  <div className="yy-team-inline-error" role="alert">
                    {probeInlineError}
                  </div>
                )}
              </div>
            ) : (
              <div className="k-row">
                <div className="ui-sg-row">
                  <span className="ui-sg-label">
                    <b>{t('teamInstances.addServer.configLabel')}</b>
                    <small>
                      {t('teamInstances.addServer.configHint')}{' '}
                      <button
                        type="button"
                        className="yy-team-inline-link"
                        onClick={() => setConfigMode(false)}
                      >
                        {t('teamInstances.addServer.backToAddressLink')}
                      </button>
                    </small>
                  </span>
                </div>
                <textarea
                  className="k-prompt__textarea yy-team-paste"
                  placeholder={t('teamInstances.addServer.configPlaceholder')}
                  aria-label={t('teamInstances.addServer.configLabel')}
                  value={address}
                  onChange={(e) => setAddress(e.target.value)}
                />
                {probeInlineError && !probing && (
                  <div className="yy-team-inline-error" role="alert">
                    {probeInlineError}
                  </div>
                )}
              </div>
            )}
          </TeamCard>

          {isWebCertError && !probing && (
            <TeamCard className="mt-4">
              <div className="yy-team-status-hero">
                <div className="yy-team-status-hero__head" data-tone="warn">
                  <TeamIcon icon={Alert02Icon} size={18} />
                  <h1>
                    {t('teamInstances.addServer.webCertUntrustedTitle', { server: targetHost })}
                  </h1>
                </div>
                <p className="yy-team-status-hero__body">
                  {t('teamInstances.addServer.webCertUntrustedBody')}
                </p>
                <div className="yy-team-buttons">
                  <Button size="md" onClick={() => window.location.reload()}>
                    {t('teamInstances.common.reload')}
                  </Button>
                </div>
              </div>
            </TeamCard>
          )}

          {probing && (
            <div className="mt-4 grid gap-3">
              <p className="yy-team-status-hero__sub">
                {probeSlow
                  ? t('teamInstances.addServer.slowLine', { host: targetHost })
                  : t('teamInstances.addServer.connectingLine', { host: targetHost })}
              </p>
              <TeamCardSkeleton rows={3} />
              <TeamCardSkeleton rows={3} />
            </div>
          )}
        </>
      )}

      {/* Step 2: Blocker states (Section 6) */}
      {step === 'verify' && isCertChanged && cert && probe?.previousCertificate && (
        <CertChangedPanel
          serverName={serverTitle}
          previousSha256={probe.previousCertificate.sha256}
          currentSha256={cert.sha256}
          expectedFp={expectedFp}
          onExpectedFpChange={setExpectedFp}
          saving={saving}
          errorText={saveError}
          onTrustNew={() => void handleTrustAndProceed()}
          onNotNow={leave}
          onCopyDetails={() => void handleCopyCertDetails()}
          copiedDetails={copiedDetails}
        />
      )}

      {step === 'verify' && isCertInvalid && cert && (
        <TeamCard>
          <div className="yy-team-status-hero">
            <div className="yy-team-status-hero__head" data-tone="bad">
              <TeamIcon icon={Alert02Icon} size={18} />
              <h1>
                {comparison === 'invalid-hostname'
                  ? t('teamInstances.home.certWrongHostTitle')
                  : comparison === 'invalid-expired'
                    ? t('teamInstances.home.certExpiredTitle', { server: serverTitle })
                    : t('teamInstances.home.certNotYetValidTitle', { server: serverTitle })}
              </h1>
            </div>
            <p className="yy-team-status-hero__body">
              {comparison === 'invalid-hostname'
                ? t('teamInstances.home.certWrongHostBody', {
                    certHost: cert.dnsNames[0] ?? cert.subject,
                    host: targetHost,
                  })
                : comparison === 'invalid-expired'
                  ? t('teamInstances.home.certExpiredBody', {
                      date: formatShortDate(cert.validTo, i18n.language),
                    })
                  : t('teamInstances.home.certNotYetValidBody')}
            </p>
            <div className="yy-team-buttons">
              {comparison === 'invalid-hostname' ? (
                <Button size="md" onClick={goBackToAddress}>
                  {t('teamInstances.addServer.changeAddress')}
                </Button>
              ) : (
                <Button
                  size="md"
                  icon={<TeamIcon icon={RefreshIcon} size={14} />}
                  onClick={() => void runProbe()}
                >
                  {t('teamInstances.common.retry')}
                </Button>
              )}
              <Button size="md" variant="secondary" onClick={() => void handleCopyCertDetails()}>
                {copiedDetails
                  ? t('teamInstances.common.copied')
                  : t('teamInstances.common.copyDetails')}
              </Button>
            </div>
          </div>
        </TeamCard>
      )}

      {step === 'verify' &&
        !isCertInvalid &&
        !isCertChanged &&
        discovery &&
        !probe?.versionSupported && (
          <TeamCard>
            <div className="yy-team-status-hero">
              <div className="yy-team-status-hero__head" data-tone="warn">
                <TeamIcon icon={Alert02Icon} size={18} />
                <h1>{t('teamInstances.home.upgradeTitle')}</h1>
              </div>
              <p className="yy-team-status-hero__body">
                {t('teamInstances.home.upgradeBody', {
                  server: serverTitle,
                  minimum: policyEval?.minimumClientVersion ?? discovery.minimumClientVersion,
                  current: probe?.clientVersion ?? '',
                })}
              </p>
              {policyEval && !policyEval.allowPublicUpdates && (
                <p className="yy-team-status-hero__sub">
                  {t('teamInstances.home.upgradeManagedNote')}
                </p>
              )}
              <div className="yy-team-buttons">
                {policyEval?.allowPublicUpdates ? (
                  <Button size="md" onClick={() => openSettings('about')}>
                    {t('teamInstances.common.checkForUpdates')}
                  </Button>
                ) : (
                  <Button
                    size="md"
                    onClick={async () => {
                      await switchActiveInstance(OFFICIAL_INSTANCE_ID)
                      openNewSession(null, null)
                    }}
                  >
                    {t('teamInstances.common.backToMyComputer')}
                  </Button>
                )}
              </div>
            </div>
          </TeamCard>
        )}

      {step === 'verify' &&
        !isCertInvalid &&
        !isCertChanged &&
        discovery &&
        probe?.versionSupported &&
        policyEval?.blockedReason && (
          <TeamCard>
            <div className="yy-team-status-hero">
              <div className="yy-team-status-hero__head" data-tone="bad">
                <TeamIcon icon={Shield01Icon} size={18} />
                <h1>
                  {policyEval.blockedReason === 'policy-unsupported-capability'
                    ? t('teamInstances.home.policyCapabilityTitle')
                    : t('teamInstances.home.policyUpdateTitle', { server: serverTitle })}
                </h1>
              </div>
              <p className="yy-team-status-hero__body">
                {policyEval.blockedReason === 'policy-unsupported-capability'
                  ? t('teamInstances.home.policyCapabilityBody')
                  : t('teamInstances.home.policyUpdateBody')}
              </p>
              <div className="yy-team-buttons">
                <Button size="md" onClick={() => void runProbe()}>
                  {t('teamInstances.common.checkAgain')}
                </Button>
              </div>
              <details className="yy-team-details yy-team-details--inline">
                <summary>{t('teamInstances.common.details')}</summary>
                <div className="yy-team-details__body">
                  {t('teamInstances.home.reasonCodeLabel')}:{' '}
                  <TeamMono>{policyEval.blockedReason}</TeamMono>
                </div>
              </details>
            </div>
          </TeamCard>
        )}

      {/* Step 2: Frame b1 server & certificate verification */}
      {step === 'verify' && discovery && !hasFullPageBlocker && (
        <>
          <Head title={t('teamInstances.addServer.serverCard')} />
          <TeamCard>
            <TeamLine title={t('teamInstances.addServer.addressLabel')}>
              <span className="yy-team-val">
                <TeamMono>{probe?.normalizedOrigin ?? address}</TeamMono>
                {!isManagedFirstRun && (
                  <button type="button" className="yy-team-inline-link" onClick={goBackToAddress}>
                    {t('teamInstances.addServer.changeAddress')}
                  </button>
                )}
              </span>
            </TeamLine>
            <TeamLine
              title={t('teamInstances.addServer.companyLabel')}
              note={
                needsManualPin
                  ? t('teamInstances.addServer.companyNoteFingerprint')
                  : t('teamInstances.addServer.companyNoteTrusted')
              }
            >
              <span className="yy-team-val">{discovery.name}</span>
            </TeamLine>
            <TeamLine
              title={t('teamInstances.addServer.signInMethodLabel')}
              note={t('teamInstances.addServer.signInMethodNote')}
            >
              <span className="yy-team-val">
                <span>{t('teamInstances.addServer.signInMethodValue')}</span>
                {loginHost && <TeamMono>{loginHost}</TeamMono>}
              </span>
            </TeamLine>
          </TeamCard>

          {cert && (
            <>
              <Head
                title={
                  needsManualPin
                    ? t('teamInstances.addServer.certCardSelfSigned')
                    : t('teamInstances.addServer.certTrustedCard')
                }
                note={needsManualPin ? t('teamInstances.addServer.certSelfSignedNote') : undefined}
              />
              <TeamCard>
                {needsManualPin ? (
                  <>
                    <TeamItem
                      mark={<TeamIcon icon={Certificate01Icon} size={20} />}
                      name={t('teamInstances.addServer.serverFpLabel')}
                      lines={<FingerprintHex sha256={cert.sha256} />}
                    />
                    <div className="k-row">
                      <div className="ui-sg-row">
                        <span className="k-thing">
                          <span className="k-mark" aria-hidden>
                            <TeamIcon icon={SecurityCheckIcon} size={20} />
                          </span>
                          <span className="ui-sg-label k-lines">
                            <b className="k-row-title">
                              <span className="k-name">
                                {t('teamInstances.addServer.itFpLabel')}
                              </span>
                              <span aria-live="polite">
                                {fpMatches && (
                                  <span className="yy-team-fp-pill">
                                    <Pill tone="success">
                                      {t('teamInstances.addServer.fpMatched')}
                                    </Pill>
                                  </span>
                                )}
                                {fpMismatch && (
                                  <span className="yy-team-fp-pill">
                                    <Pill tone="attention">
                                      {t('teamInstances.addServer.fpMismatched')}
                                    </Pill>
                                  </span>
                                )}
                              </span>
                            </b>
                            <small data-wrap="">{t('teamInstances.addServer.itFpHint')}</small>
                          </span>
                        </span>
                      </div>
                      <ItFingerprintField
                        label={t('teamInstances.addServer.itFpLabel')}
                        value={expectedFp}
                        mismatched={fpMismatch}
                        onChange={setExpectedFp}
                        onEnter={() => {
                          if (canTrust) void handleTrustAndProceed()
                        }}
                      />
                    </div>
                    <div className="k-row">
                      <details className="yy-team-details">
                        <summary className="yy-team-details__summary">
                          <span>{t('teamInstances.addServer.noFpSummary')}</span>
                          <TeamIcon icon={ArrowDown01Icon} size={14} />
                        </summary>
                        <div className="yy-team-details__rows">
                          <p className="yy-team-details__body">
                            {t('teamInstances.addServer.noFpBody')}
                          </p>
                        </div>
                      </details>
                    </div>
                    <TeamLine
                      title={t('teamInstances.addServer.certHostValidityLabel')}
                      note={t('teamInstances.addServer.certHostValidityNote', {
                        host: targetHost,
                        date: formatShortDate(cert.validTo, i18n.language),
                      })}
                    >
                      <Pill tone="success">{t('teamInstances.addServer.certOk')}</Pill>
                    </TeamLine>
                  </>
                ) : (
                  <TeamItem
                    mark={<TeamIcon icon={CheckmarkCircle02Icon} size={20} />}
                    name={t('teamInstances.addServer.certTrustedTitle')}
                    lines={t('teamInstances.addServer.certTrustedNote', {
                      issuer: friendlyIssuerName(cert.issuer),
                      date: formatShortDate(cert.validTo, i18n.language),
                    })}
                  >
                    <Pill tone="success">{t('teamInstances.addServer.certOk')}</Pill>
                  </TeamItem>
                )}
              </TeamCard>
            </>
          )}

          {/* Collapsed technical Details at the bottom of the left column (Section 3) */}
          <TeamCard className="mt-4">
            <details className="yy-team-details">
              <summary className="yy-team-details__summary">
                <span>{t('teamInstances.common.details')}</span>
                <TeamIcon icon={ArrowDown01Icon} size={14} />
              </summary>
              <div className="yy-team-details__rows">
                <div className="yy-team-details__kv">
                  <span>{t('teamInstances.addServer.detailServerId')}</span>
                  <b>
                    <TeamMono>{discovery.instanceId}</TeamMono>
                  </b>
                  {cert && (
                    <>
                      <span>{t('teamInstances.addServer.detailIssuer')}</span>
                      <b>{cert.issuer}</b>
                      <span>{t('teamInstances.addServer.detailValid')}</span>
                      <b>
                        {formatShortDate(cert.validFrom, i18n.language)} –{' '}
                        {formatShortDate(cert.validTo, i18n.language)}
                      </b>
                    </>
                  )}
                  {loginHost && (
                    <>
                      <span>{t('teamInstances.addServer.detailSignInService')}</span>
                      <b>
                        <TeamMono>{loginHost}</TeamMono>
                      </b>
                    </>
                  )}
                  <span>{t('teamInstances.addServer.detailMinVersion')}</span>
                  <b>{discovery.minimumClientVersion}</b>
                </div>
                {!isWeb && cert?.sha256 && (
                  <div className="yy-team-details__fp">
                    <span className="yy-team-status-hero__sub">
                      {t('teamInstances.addServer.detailFullFp')}
                    </span>
                    <div className="yy-team-details__fp-row">
                      <FingerprintHex sha256={cert.sha256} />
                      <Button
                        size="sm"
                        variant="secondary"
                        icon={<TeamIcon icon={copiedFp ? Tick02Icon : Copy01Icon} size={14} />}
                        onClick={() => void handleCopyFingerprint()}
                      >
                        {copiedFp
                          ? t('teamInstances.common.copied')
                          : t('teamInstances.common.copy')}
                      </Button>
                    </div>
                  </div>
                )}
              </div>
            </details>
          </TeamCard>
        </>
      )}

      {/* Step 3: Waiting for company sign-in in browser (Section 4) */}
      {step === 'signing-in' && signingInInstance && (
        <>
          {signingInSession?.failure === 'timeout' || signingInSession?.failure === 'service' ? (
            <TeamCard>
              <div className="yy-team-status-hero">
                <div className="yy-team-status-hero__head" data-tone="warn">
                  <TeamIcon icon={Alert02Icon} size={18} />
                  <h1>
                    {signingInSession.failure === 'timeout'
                      ? t('teamInstances.browserSignIn.timeoutTitle')
                      : t('teamInstances.browserSignIn.rejectedTitle')}
                  </h1>
                </div>
                <p className="yy-team-status-hero__body">
                  {signingInSession.failure === 'timeout'
                    ? t('teamInstances.browserSignIn.timeoutBody')
                    : t('teamInstances.browserSignIn.rejectedBody', {
                        server: signingInInstance.name,
                      })}
                </p>
                <div className="yy-team-buttons">
                  <Button size="md" onClick={() => void signInInstance(signingInInstance.id)}>
                    {t('teamInstances.common.retry')}
                  </Button>
                  <Button size="md" variant="secondary" onClick={leave}>
                    {t('teamInstances.common.cancel')}
                  </Button>
                </div>
              </div>
            </TeamCard>
          ) : signingInSession?.failure === 'disabled' ? (
            <TeamCard>
              <div className="yy-team-status-hero">
                <div className="yy-team-status-hero__head" data-tone="bad">
                  <TeamIcon icon={Alert02Icon} size={18} />
                  <h1>
                    {t('teamInstances.home.disabledTitle', { server: signingInInstance.name })}
                  </h1>
                </div>
                <p className="yy-team-status-hero__body">{t('teamInstances.home.disabledBody')}</p>
                <div className="yy-team-buttons">
                  <Button
                    size="md"
                    onClick={async () => {
                      await switchActiveInstance(OFFICIAL_INSTANCE_ID)
                      openNewSession(null, null)
                    }}
                  >
                    {t('teamInstances.common.backToMyComputer')}
                  </Button>
                </div>
              </div>
            </TeamCard>
          ) : (
            <BrowserSignInCard
              loginHost={loginHost}
              certificate={signingInInstance.certificate}
              signInUrl={signingInSession?.signInUrl}
              startedAt={signingInSession?.signInStartedAt}
              openFailed={signingInSession?.failure === 'local'}
              onOpenAgain={() => {
                if (signingInSession?.signInUrl) {
                  window.open(signingInSession.signInUrl, '_blank', 'noreferrer')
                } else {
                  void signInInstance(signingInInstance.id)
                }
              }}
              onCancel={() => {
                void cancelInstanceSignIn(signingInInstance.id)
                setStep('verify')
              }}
            />
          )}
        </>
      )}
    </TeamPageLayout>
  )
}
