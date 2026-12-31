// Full-page New Team creation flow (Frame A2):
// Name -> server choice -> recovery policy (+ company key fingerprint) -> mandatory YTRK 4-group confirmation.

import { TEAM_INSTANCES } from '@shared/yuyu/features'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import {
  Alert02Icon,
  Building03Icon,
  Key01Icon,
  RefreshIcon,
  Shield01Icon,
  UserGroupIcon,
} from '@hugeicons/core-free-icons'
import { companyFingerprintDigits, OFFICIAL_INSTANCE_ID } from '@shared/instances'
import type { CreateTeamResult, PreparedRecoveryCode, TeamRecoveryMode } from '@shared/teams'
import { productName } from '@shared/yuyu/brand-text'
import { canShow } from '@renderer/app/history'
import { Spinner } from '@renderer/components/ui/spinner'
import { isWeb } from '@renderer/lib/platform'
import { cancelSignIn, signIn, useAccountStore } from '@renderer/stores/account'
import { cancelInstanceSignIn, signInInstance, useInstancesStore } from '@renderer/stores/instances'
import { selectActiveTeam, syncAllTeams, useTeamsStore } from '@renderer/stores/teams'
import {
  goBack,
  openNewSession,
  openTeamMembers,
  openTeamServerAdd,
  useViewStore,
} from '@renderer/stores/view'
import { TeamUpdateNotice } from './team-connection'
import { useTeamDraft } from './use-team-draft'
import { TeamDraftNotice } from './team-draft-notice'
import { RecoveryCodeConfirmPanel } from './recovery-code-panel'
import { buildConfirmedGroups, recoveryAnswersMatch } from './team-ui-model'
import { formatTeamError, useTeamText, useTeamWorkspaceText } from './team-i18n'
import {
  companyLoginHost,
  companySignInProblem,
  isSignInOpen,
  ownSignInProblem,
} from './server-sign-in'
import { keyringHelpText } from './team-status-format'
import {
  BrowserSignInCard,
  Button,
  ItFingerprintField,
  SetInput,
  SettingSelect,
  StopCard,
  TeamCard,
  TeamCardSkeleton,
  TeamIcon,
  TeamLine,
  TeamMarks,
  TeamPageLayout,
  TeamSideCard,
} from './team-parts'

export interface TeamCreatePageProps {
  initialInstanceId?: string
}

export default function TeamCreatePage({ initialInstanceId }: TeamCreatePageProps) {
  const { t: ty, i18n } = useTeamText()
  const { t: ts } = useTranslation('settings')
  const instancesSnap = useInstancesStore((s) => s.snapshot)
  const instancesLoaded = useInstancesStore((s) => s.loaded)
  const officialStatus = useAccountStore((s) => s.status)
  const teamsSnap = useTeamsStore((s) => s.snapshot)
  const teamsLoaded = useTeamsStore((s) => s.loaded)
  const syncing = useTeamsStore((s) => s.syncing)

  const signedInServers = useMemo(() => {
    const list: Array<{
      id: string
      name: string
      /** Where to ask whether the company offers recovery now, and with which key. */
      companyOrigin?: string
      companyKeyFp?: string
    }> = []
    if (
      officialStatus?.state === 'signed-in' &&
      (instancesSnap?.effectivePolicy.allowPersonalSpace ?? true) &&
      (instancesSnap?.effectivePolicy.allowPublicEgress ?? true)
    ) {
      list.push({
        id: OFFICIAL_INSTANCE_ID,
        name: productName(i18n.language),
      })
    }
    for (const inst of instancesSnap?.instances ?? []) {
      if (instancesSnap?.accounts[inst.id]?.state === 'signed-in') {
        list.push({
          id: inst.id,
          name: inst.name,
          companyOrigin: inst.origin,
          companyKeyFp: inst.companyRecoveryKey?.fingerprint,
        })
      }
    }
    return list
  }, [i18n.language, instancesSnap, officialStatus?.state])

  const [signInTriedId, setSignInTriedId] = useState<string | null>(null)
  const [selectedServerId, setSelectedServerId] = useState<string>(
    initialInstanceId ?? signedInServers[0]?.id ?? '',
  )
  const [recoveryMode, setRecoveryMode] = useState<TeamRecoveryMode>('members-only')
  const [itFp, setItFp] = useState('')
  const [prepared, setPrepared] = useState<PreparedRecoveryCode | null>(null)
  const [answers, setAnswers] = useState<Record<number, string>>({})
  const [preparing, setPreparing] = useState(false)
  const [submitting, setSubmitting] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [earlier, setEarlier] = useState<CreateTeamResult | null>(null)
  const warningRef = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (earlier) warningRef.current?.scrollIntoView?.({ block: 'nearest' })
  }, [earlier])
  const nameInputRef = useRef<HTMLInputElement | null>(null)

  const currentServer = useMemo(
    () => signedInServers.find((s) => s.id === selectedServerId) ?? signedInServers[0] ?? null,
    [selectedServerId, signedInServers],
  )
  const updateRequired =
    currentServer &&
    (teamsSnap?.creationUpdates?.includes(currentServer.id) ||
      teamsSnap?.teamLists[currentServer.id] === 'update-required')
  const myAccountId =
    currentServer?.id === OFFICIAL_INSTANCE_ID
      ? officialStatus?.state === 'signed-in'
        ? officialStatus.account.id
        : null
      : currentServer && instancesSnap?.accounts[currentServer.id]?.account?.id
  const draft = useTeamDraft(
    currentServer && myAccountId && teamsLoaded && teamsSnap?.keyringAvailable
      ? { form: 'team', instanceId: currentServer.id, myAccountId }
      : null,
  )
  const { name } = draft.values
  const hosted = !TEAM_INSTANCES || currentServer?.id === OFFICIAL_INSTANCE_ID
  const { t } = useTeamWorkspaceText(hosted)
  const { companyOrigin, companyKeyFp } = currentServer ?? {}
  const effectiveRecoveryMode: TeamRecoveryMode = companyKeyFp ? recoveryMode : 'members-only'
  const itFpDigits = companyFingerprintDigits(itFp)
  const itFpMatches =
    itFpDigits !== null && itFpDigits === companyFingerprintDigits(companyKeyFp ?? '')
  const recoveryReady = effectiveRecoveryMode === 'members-only' || itFpMatches

  // The company may offer recovery only now, or have changed its key since this server was added.
  useEffect(() => {
    if (companyOrigin && !isWeb) {
      void window.kettu?.instances?.probe(companyOrigin).catch(() => undefined)
    }
  }, [companyOrigin])

  const leave = useCallback(() => {
    if (!submitting && prepared?.draftToken) {
      void window.kettu?.teams?.cancelRecoveryDraft(prepared.draftToken)
    }
    if (useViewStore.getState().history.back.length > 0) {
      goBack(canShow)
      return
    }
    openNewSession(null, null)
  }, [prepared, submitting])

  useEffect(() => {
    nameInputRef.current?.focus()
  }, [])

  useEffect(() => {
    const onKeyDown = (event: globalThis.KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented || event.isComposing) return
      event.preventDefault()
      leave()
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [leave])

  const isWebBlocked = isWeb || teamsSnap?.isWebShrinkOnly === true
  const keyringUnavailable = teamsLoaded && teamsSnap !== null && !teamsSnap.keyringAvailable

  const handleGenerateCode = async () => {
    const api = window.kettu?.teams
    if (!api) return
    setPreparing(true)
    setError(null)
    try {
      const res = await api.prepareRecoveryCode(3)
      if (!res.ok || !res.data) {
        setError(formatTeamError(t, res.ok ? 'service' : res))
        return
      }
      setEarlier(null)
      setPrepared(res.data)
      setAnswers({})
    } catch {
      setError(t('teamWorkspace.create.errCreateFailed'))
    } finally {
      setPreparing(false)
    }
  }

  const canCreate =
    !updateRequired &&
    Boolean(currentServer) &&
    name.trim().length > 0 &&
    recoveryReady &&
    prepared !== null &&
    recoveryAnswersMatch(prepared, answers) &&
    !submitting

  const openCreatedTeam = async (teamId: string, page = useViewStore.getState().main) => {
    if (page !== useViewStore.getState().main) return
    setSubmitting(true)
    try {
      await syncAllTeams()
      if (page !== useViewStore.getState().main) return
      if (!(await selectActiveTeam(teamId))) {
        setError(formatTeamError(t, 'service'))
        return
      }
      if (page === useViewStore.getState().main) openTeamMembers(teamId)
    } finally {
      setSubmitting(false)
    }
  }

  const handleCreate = async () => {
    if (!canCreate || !currentServer || !prepared) return
    const api = window.kettu?.teams
    if (!api) return
    const page = useViewStore.getState().main
    setSubmitting(true)
    setEarlier(null)
    setError(null)
    try {
      const res = await api.createTeam({
        instanceId: currentServer.id,
        name: name.trim(),
        recoveryMode: effectiveRecoveryMode,
        ...(effectiveRecoveryMode === 'company' && itFpDigits
          ? { verifiedCompanyFingerprint: itFpDigits }
          : {}),
        recoveryDraftToken: prepared.draftToken,
        confirmedGroups: buildConfirmedGroups(prepared, answers),
      })
      if (!res.ok || !res.data) {
        if (!res.ok && res.code === 'client_upgrade_required') return
        setError(
          !res.ok && res.code === 'network'
            ? t('teamWorkspace.create.retryCreate')
            : formatTeamError(t, res.ok ? 'service' : res),
        )
        return
      }
      if (res.data.previous) {
        // An earlier submission may have used a different name from the one still being edited.
        if (res.data.previous.usedCurrentCode && res.data.previous.name === name.trim())
          draft.discard()
        setEarlier(res.data)
        if (res.data.previous.usedCurrentCode) {
          setPrepared(null)
          setAnswers({})
        }
        return
      }
      draft.discard()
      await openCreatedTeam(res.data.teamId, page)
    } catch {
      setError(t('teamWorkspace.create.errCreateFailed'))
    } finally {
      setSubmitting(false)
    }
  }

  const aside = (
    <>
      <TeamSideCard title={t('teamWorkspace.create.asideServerSees')}>
        <TeamMarks
          items={[
            { kind: 'info', text: t('teamWorkspace.create.asideServerSees1') },
            { kind: 'info', text: t('teamWorkspace.create.asideServerSees3') },
            { kind: 'info', text: t('teamWorkspace.create.asideServerSees2') },
          ]}
        />
      </TeamSideCard>
      <TeamSideCard title={t('teamWorkspace.create.asideServerHides')}>
        <TeamMarks
          items={[
            { kind: 'ok', text: t('teamWorkspace.create.asideServerHides1') },
            { kind: 'ok', text: t('teamWorkspace.create.asideServerHides2') },
          ]}
        />
      </TeamSideCard>
    </>
  )

  if ((TEAM_INSTANCES && !instancesLoaded) || !teamsLoaded) {
    return (
      <TeamPageLayout
        backLabel={t('teamWorkspace.common.back')}
        onBack={leave}
        glyph={UserGroupIcon}
        title={t('teamWorkspace.create.title')}
      >
        <TeamCardSkeleton rows={4} />
      </TeamPageLayout>
    )
  }

  if (isWebBlocked) {
    return (
      <TeamPageLayout
        backLabel={t('teamWorkspace.common.back')}
        onBack={leave}
        glyph={UserGroupIcon}
        title={t('teamWorkspace.create.title')}
      >
        <TeamCard>
          <div className="yy-team-status-hero">
            <div className="yy-team-status-hero__head" data-tone="warn">
              <TeamIcon icon={Shield01Icon} size={18} />
              <h1>{t('teamWorkspace.common.desktopOnlyTitle')}</h1>
            </div>
            <p className="yy-team-status-hero__body">{t('teamWorkspace.common.desktopOnlyBody')}</p>
            <div className="yy-team-buttons">
              <Button size="md" variant="secondary" onClick={leave}>
                {t('teamWorkspace.common.back')}
              </Button>
            </div>
          </div>
        </TeamCard>
      </TeamPageLayout>
    )
  }

  if (keyringUnavailable) {
    return (
      <TeamPageLayout
        backLabel={t('teamWorkspace.common.back')}
        onBack={leave}
        glyph={UserGroupIcon}
        title={t('teamWorkspace.create.title')}
        tone="fail"
      >
        <TeamCard>
          <div className="yy-team-status-hero">
            <div className="yy-team-status-hero__head" data-tone="bad">
              <TeamIcon icon={Alert02Icon} size={18} />
              <h1>{t('teamWorkspace.common.keyringUnavailableTitle')}</h1>
            </div>
            <p className="yy-team-status-hero__body">{keyringHelpText(t)}</p>
            <div className="yy-team-buttons">
              <Button
                size="md"
                disabled={syncing}
                icon={<TeamIcon icon={RefreshIcon} size={14} />}
                onClick={() => void syncAllTeams()}
              >
                {t('teamWorkspace.common.retry')}
              </Button>
              <Button size="md" variant="secondary" onClick={leave}>
                {t('teamWorkspace.common.back')}
              </Button>
            </div>
          </div>
        </TeamCard>
      </TeamPageLayout>
    )
  }

  if (signedInServers.length === 0) {
    const policy = instancesSnap?.effectivePolicy
    const officialAllowed =
      (policy?.allowPersonalSpace ?? true) && (policy?.allowPublicEgress ?? true)
    const company = instancesSnap?.instances ?? []
    const waiting = company.find(({ id }) => isSignInOpen(instancesSnap?.accounts[id]))
    const session = waiting && instancesSnap?.accounts[waiting.id]
    const tried = company.find(({ id }) => id === signInTriedId)
    const problem = tried
      ? companySignInProblem(
          ty,
          tried,
          instancesSnap?.accounts[tried.id],
          instancesSnap?.clientVersion ?? '',
        )
      : signInTriedId === OFFICIAL_INSTANCE_ID
        ? ownSignInProblem(ty, ts, officialStatus)
        : null
    // Where something has to be done first, signing in again would only fail again.
    const signInChoices = problem?.fix ? company.filter(({ id }) => id !== signInTriedId) : company
    // Until the sign-in has begun, an account still tells of an earlier failure.
    const signInTo = (id: string) => {
      const begun = id === OFFICIAL_INSTANCE_ID ? signIn() : signInInstance(id)
      void begun.then(() => setSignInTriedId(id))
    }
    return (
      <TeamPageLayout
        backLabel={t('teamWorkspace.common.back')}
        onBack={leave}
        glyph={UserGroupIcon}
        title={t('teamWorkspace.create.title')}
      >
        {waiting || officialStatus?.state === 'signing-in' ? (
          <BrowserSignInCard
            official={!waiting}
            loginHost={waiting ? companyLoginHost(waiting) : productName(i18n.language)}
            certificate={waiting?.certificate}
            signInUrl={session?.signInUrl}
            startedAt={session?.signInStartedAt}
            openFailed={session?.failure === 'local'}
            onOpenAgain={() => {
              if (session?.signInUrl) {
                window.open(session.signInUrl, '_blank', 'noreferrer')
              } else {
                signInTo(waiting?.id ?? OFFICIAL_INSTANCE_ID)
              }
            }}
            onCancel={() => void (waiting ? cancelInstanceSignIn(waiting.id) : cancelSignIn())}
          />
        ) : (
          <TeamCard>
            <div className="yy-team-status-hero">
              <div className="yy-team-status-hero__head">
                <TeamIcon icon={Building03Icon} size={18} />
                <h1>{t('teamWorkspace.create.noServerTitle')}</h1>
              </div>
              <p className="yy-team-status-hero__body">{t('teamWorkspace.create.noServerBody')}</p>
              <div className="yy-team-buttons">
                {signInChoices.map((instance) => (
                  <Button key={instance.id} size="md" onClick={() => signInTo(instance.id)}>
                    {t('teamWorkspace.create.noServerSignInTo', { server: instance.name })}
                  </Button>
                ))}
                {officialAllowed && (
                  <Button
                    size="md"
                    variant={company.length > 0 ? 'secondary' : 'primary'}
                    onClick={() => signInTo(OFFICIAL_INSTANCE_ID)}
                  >
                    {t('teamWorkspace.create.noServerSignIn')}
                  </Button>
                )}
                {TEAM_INSTANCES && !policy?.managedLocked && (
                  <Button size="md" variant="secondary" onClick={() => openTeamServerAdd()}>
                    {ty('teamInstances.addServer.title')}
                  </Button>
                )}
              </div>
            </div>
          </TeamCard>
        )}
        {problem && !waiting && (
          <div className="mt-4">
            <StopCard tone="warn" title={problem.title} body={problem.body}>
              {problem.fix && (
                <Button size="md" onClick={problem.fix.run}>
                  {problem.fix.text}
                </Button>
              )}
            </StopCard>
          </div>
        )}
      </TeamPageLayout>
    )
  }

  return (
    <TeamPageLayout
      backLabel={t('teamWorkspace.common.back')}
      onBack={leave}
      glyph={UserGroupIcon}
      title={t('teamWorkspace.create.title')}
      aside={aside}
      notice={
        earlier?.previous && (
          <div ref={warningRef} role="alert">
            <StopCard
              tone="warn"
              title={t('teamWorkspace.create.previousTitle')}
              body={t(
                earlier.previous.usedCurrentCode
                  ? 'teamWorkspace.create.previousCurrentCode'
                  : 'teamWorkspace.create.previousOtherCode',
                { name: earlier.previous.name },
              )}
            >
              <Button
                size="md"
                disabled={submitting}
                onClick={() => void openCreatedTeam(earlier.teamId)}
              >
                {t('teamWorkspace.create.openPrevious', { name: earlier.previous.name })}
              </Button>
            </StopCard>
          </div>
        )
      }
      dock={
        <>
          <span className="yy-team-dock-note" role="status">
            {!name.trim()
              ? t('teamWorkspace.create.nextName')
              : !recoveryReady
                ? t('teamWorkspace.create.nextCompanyKey')
                : !prepared
                  ? t('teamWorkspace.create.nextCode')
                  : !recoveryAnswersMatch(prepared, answers)
                    ? t('teamWorkspace.create.nextVerify')
                    : t('teamWorkspace.create.nextReady')}
          </span>
          <span className="yy-team-dock-actions">
            <Button
              size="md"
              variant="secondary"
              disabled={submitting}
              onClick={() => {
                draft.discard()
                leave()
              }}
            >
              {t('teamWorkspace.common.cancel')}
            </Button>
            <Button size="md" disabled={!canCreate} onClick={() => void handleCreate()}>
              {submitting ? <Spinner className="size-3.5" /> : t('teamWorkspace.create.submit')}
            </Button>
          </span>
        </>
      }
    >
      <TeamCard>
        <TeamLine
          title={t('teamWorkspace.create.nameLabel')}
          note={t('teamWorkspace.create.nameHint')}
        >
          <SetInput
            ref={nameInputRef}
            type="text"
            aria-label={t('teamWorkspace.create.nameLabel')}
            placeholder={t('teamWorkspace.create.namePlaceholder')}
            value={name}
            disabled={submitting}
            onChange={(e) => draft.change({ name: e.target.value })}
          />
        </TeamLine>

        <TeamLine
          title={t('teamWorkspace.create.serverLabel')}
          note={signedInServers.length > 1 ? t('teamWorkspace.create.serverHint') : undefined}
        >
          {signedInServers.length > 1 ? (
            <SettingSelect
              label={t('teamWorkspace.create.serverLabel')}
              value={currentServer?.id ?? ''}
              options={signedInServers.map((srv) => ({ value: srv.id, label: srv.name }))}
              disabled={submitting}
              onChange={setSelectedServerId}
            />
          ) : (
            <span className="yy-team-val">{currentServer?.name}</span>
          )}
        </TeamLine>

        {!hosted && (
          <>
            <TeamLine title={t('teamWorkspace.create.recoveryLabel')} />
            <div className="yy-team-radio-group" role="radiogroup">
              <label
                className="yy-team-radio-option"
                data-checked={effectiveRecoveryMode === 'members-only'}
              >
                <input
                  type="radio"
                  name="team-recovery-mode"
                  checked={effectiveRecoveryMode === 'members-only'}
                  onChange={() => setRecoveryMode('members-only')}
                />
                <span className="yy-team-radio-option__text">
                  <b>{t('teamWorkspace.create.recoveryMembersTitle')}</b>
                  <small>{t('teamWorkspace.create.recoveryMembersNote')}</small>
                </span>
              </label>
              {companyKeyFp && (
                <label
                  className="yy-team-radio-option"
                  data-checked={effectiveRecoveryMode === 'company'}
                >
                  <input
                    type="radio"
                    name="team-recovery-mode"
                    checked={effectiveRecoveryMode === 'company'}
                    onChange={() => setRecoveryMode('company')}
                  />
                  <span className="yy-team-radio-option__text">
                    <b>{t('teamWorkspace.create.recoveryCompanyTitle')}</b>
                    <small>{t('teamWorkspace.create.recoveryCompanyNote')}</small>
                  </span>
                </label>
              )}
            </div>
          </>
        )}
        {effectiveRecoveryMode === 'company' && (
          <div className="k-row">
            <ItFingerprintField
              label={t('teamWorkspace.create.companyKeyFpLabel')}
              hint={t('teamWorkspace.create.companyKeyFpHint')}
              value={itFp}
              matched={itFpMatches}
              mismatchText={t('teamWorkspace.create.companyKeyFpMismatch')}
              onChange={setItFp}
            />
          </div>
        )}
      </TeamCard>

      {!prepared ? (
        <TeamCard className="mt-4">
          <TeamLine
            title={t('teamWorkspace.create.recoveryCodeTitle')}
            note={t('teamWorkspace.create.recoveryCodeBody')}
          >
            <Button
              size="md"
              disabled={preparing || submitting}
              icon={<TeamIcon icon={Key01Icon} size={14} />}
              onClick={() => void handleGenerateCode()}
            >
              {preparing ? (
                <Spinner className="size-3.5" />
              ) : (
                t('teamWorkspace.create.generateCode')
              )}
            </Button>
          </TeamLine>
        </TeamCard>
      ) : (
        <RecoveryCodeConfirmPanel
          prepared={prepared}
          answers={answers}
          onAnswerChange={(idx, val) => setAnswers((prev) => ({ ...prev, [idx]: val }))}
          onSubmitReady={() => void handleCreate()}
        />
      )}

      <TeamDraftNotice draft={draft} />
      {updateRequired && <TeamUpdateNotice />}
      {!updateRequired && error && (
        <div className="yy-team-banner mt-4" data-tone="bad" role="alert">
          <TeamIcon icon={Alert02Icon} size={16} />
          <div className="yy-team-banner__content">{error}</div>
        </div>
      )}
    </TeamPageLayout>
  )
}
