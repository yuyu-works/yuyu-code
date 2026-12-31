// Read-only company server information, sign-out, and remove confirmation (Section 8).

import { useCallback, useEffect, useState } from 'react'
import {
  ArrowDown01Icon,
  CheckmarkCircle02Icon,
  Copy01Icon,
  ServerStack01Icon,
  Tick02Icon,
} from '@hugeicons/core-free-icons'
import type { TeamRemovalTarget } from '@shared/teams'
import { useTeamText } from './team-i18n'
import { canShow } from '@renderer/app/history'
import { toast } from '@renderer/components/ui/toast'
import { isWeb } from '@renderer/lib/platform'
import { useTimedValue } from '@renderer/lib/use-timed-value'
import {
  removeSavedInstance,
  signInInstance,
  signOutInstance,
  useInstancesStore,
} from '@renderer/stores/instances'
import { useTeamsStore } from '@renderer/stores/teams'
import { goBack, openNewSession, useViewStore } from '@renderer/stores/view'
import { manageCopies } from './tasks/left'
import { RemoveQuestion } from './tasks/remove-question'
import {
  Button,
  FingerprintHex,
  Head,
  ServerAsideCards,
  TeamCard,
  TeamIcon,
  TeamItem,
  TeamLine,
  TeamMono,
  TeamPageLayout,
} from './team-parts'
import {
  companyAccountDisplayName,
  formatShortDate,
  friendlyIssuerName,
  isKeptSignIn,
} from './team-status-format'

export interface ServerInfoPageProps {
  instanceId: string
}

export default function ServerInfoPage({ instanceId }: ServerInfoPageProps) {
  const { t, i18n } = useTeamText()
  const snapshot = useInstancesStore((s) => s.snapshot)
  const instance = snapshot?.instances.find((item) => item.id === instanceId) ?? null
  const session = instance ? (snapshot?.accounts[instance.id] ?? null) : null
  // The one in force is that of the server in use, which may be another by now.
  const policy = snapshot?.activeInstanceId === instanceId ? snapshot.effectivePolicy : null
  const teamsSnap = useTeamsStore((s) => s.snapshot)
  const myAccountId = session?.account?.id ?? null
  const [requested, request] = useState<Extract<TeamRemovalTarget, { of: 'server' }> | null>(null)
  const confirmRemove =
    requested?.instanceId === instanceId && requested.myAccountId === myAccountId ? requested : null
  const [removing, setRemoving] = useState(false)
  const [copiedFp, setCopiedFp] = useTimedValue(false, 1800)
  const [copiedId, setCopiedId] = useTimedValue(false, 1800)

  const leave = useCallback(() => {
    if (useViewStore.getState().history.back.length > 0) {
      goBack(canShow)
      return
    }
    openNewSession(null, null)
  }, [])

  useEffect(() => {
    const onKeyDown = (event: globalThis.KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented || event.isComposing) return
      event.preventDefault()
      if (confirmRemove) {
        request(null)
        return
      }
      leave()
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [confirmRemove, leave])

  if (!instance) {
    return (
      <TeamPageLayout
        backLabel={t('teamInstances.common.back')}
        onBack={leave}
        glyph={ServerStack01Icon}
        title={t('teamInstances.addServer.serverCard')}
      >
        <TeamCard>
          <div className="yy-team-status-hero">
            <p className="yy-team-status-hero__body">{t('teamInstances.home.emptyTitle')}</p>
          </div>
        </TeamCard>
      </TeamPageLayout>
    )
  }

  // One the app keeps going is signed in even while it waits, so signing out has to be here.
  const signedIn = session?.state === 'signed-in' || isKeptSignIn(session)
  const accountName = companyAccountDisplayName(session, t('teamInstances.account.companyAccount'))
  const oidc = instance.identityProviders.find((p) => p.type === 'oidc')
  const loginHost = oidc ? (URL.parse(oidc.issuer)?.host ?? oidc.issuer) : null
  // Removing the server deletes them, and an owner may have no other way back into the team.
  const ownTeams = teamsSnap?.teams.filter(
    (team) => team.instanceId === instance.id && team.myRole === 'owner',
  )
  const removeKeysText = ownTeams?.length
    ? t('teamInstances.info.removeKeysOwner', {
        teams: new Intl.ListFormat(i18n.language, { type: 'conjunction' }).format(
          ownTeams.map((team) => team.name),
        ),
      })
    : ownTeams && session?.account
      ? t('teamInstances.info.removeKeys')
      : t('teamInstances.info.removeKeysUnknown')

  const handleCopyFp = async () => {
    if (!instance.certificate?.sha256) return
    try {
      await navigator.clipboard.writeText(instance.certificate.sha256)
      setCopiedFp(true)
    } catch {
      // Ignore clipboard failures.
    }
  }

  const handleCopyId = async (id: string) => {
    try {
      await navigator.clipboard.writeText(id)
      setCopiedId(true)
    } catch {
      // Ignore clipboard failures.
    }
  }

  const handleRemove = async () => {
    if (!confirmRemove) return false
    const page = useViewStore.getState().main
    setRemoving(true)
    const ok = await removeSavedInstance(confirmRemove.instanceId, confirmRemove.myAccountId)
    setRemoving(false)
    if (ok && page === useViewStore.getState().main) {
      openNewSession(null, null)
    }
    return ok
  }

  return (
    <TeamPageLayout
      backLabel={t('teamInstances.common.back')}
      onBack={leave}
      glyph={ServerStack01Icon}
      title={instance.name}
      state={
        <span>
          {signedIn ? t('teamInstances.account.signedIn') : t('teamInstances.account.signedOut')}
        </span>
      }
      tone={signedIn ? 'ok' : undefined}
      aside={<ServerAsideCards server={instance} policy={policy} />}
    >
      <Head title={t('teamInstances.addServer.serverCard')} />
      <TeamCard>
        <TeamLine title={t('teamInstances.addServer.addressLabel')}>
          <TeamMono>{instance.origin}</TeamMono>
        </TeamLine>
        <TeamLine title={t('teamInstances.addServer.companyLabel')}>
          <span className="yy-team-val">{instance.name}</span>
        </TeamLine>
        {loginHost && (
          <TeamLine title={t('teamInstances.addServer.signInMethodLabel')}>
            <span className="yy-team-val">
              <span>{t('teamInstances.addServer.signInMethodValue')}</span>
              <TeamMono>{loginHost}</TeamMono>
            </span>
          </TeamLine>
        )}
      </TeamCard>

      {instance.certificate && (
        <>
          <Head title={t('teamInstances.addServer.certTrustedCard')} />
          <TeamCard>
            <TeamItem
              mark={<TeamIcon icon={CheckmarkCircle02Icon} size={20} />}
              name={
                instance.certificate.trustedBy === 'system'
                  ? t('teamInstances.info.certLineSystem')
                  : t('teamInstances.info.certLine', {
                      date: formatShortDate(instance.certificate.trustedAt, i18n.language),
                    })
              }
              lines={t('teamInstances.addServer.certTrustedNote', {
                issuer: friendlyIssuerName(instance.certificate.issuer),
                date: formatShortDate(instance.certificate.validTo, i18n.language),
              })}
            />
          </TeamCard>
        </>
      )}

      <Head title={t('teamInstances.info.accountCard')} />
      <TeamCard>
        <TeamLine
          title={
            signedIn
              ? t('teamInstances.info.accountSignedIn', { name: accountName })
              : t('teamInstances.info.accountSignedOut', { name: accountName })
          }
        >
          {signedIn ? (
            <Button
              size="md"
              variant="secondary"
              onClick={async () => {
                await signOutInstance(instance.id)
                openNewSession(null, null)
              }}
            >
              {t('teamInstances.account.signOut')}
            </Button>
          ) : !isWeb ? (
            <Button
              size="md"
              variant="secondary"
              onClick={() => void signInInstance(instance.id, { toast: true })}
            >
              {t('teamInstances.common.signIn')}
            </Button>
          ) : (
            <span className="yy-team-status-hero__sub">
              {t('teamInstances.addServer.webSignInNote', { server: instance.name })}
            </span>
          )}
        </TeamLine>
        {signedIn && session?.account?.id && (
          <TeamLine
            title={t('teamInstances.info.accountId')}
            note={t('teamInstances.info.accountIdNote')}
          >
            <span className="yy-team-val">
              <TeamMono>{session.account.id}</TeamMono>
              <Button
                size="sm"
                variant="secondary"
                icon={<TeamIcon icon={copiedId ? Tick02Icon : Copy01Icon} size={14} />}
                onClick={() => void handleCopyId(session.account!.id)}
              >
                {copiedId ? t('teamInstances.common.copied') : t('teamInstances.common.copy')}
              </Button>
            </span>
          </TeamLine>
        )}
      </TeamCard>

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
                <TeamMono>{instance.id}</TeamMono>
              </b>
              {instance.certificate && (
                <>
                  <span>{t('teamInstances.addServer.detailIssuer')}</span>
                  <b>{instance.certificate.issuer}</b>
                  <span>{t('teamInstances.addServer.detailValid')}</span>
                  <b>
                    {formatShortDate(instance.certificate.validFrom, i18n.language)} –{' '}
                    {formatShortDate(instance.certificate.validTo, i18n.language)}
                  </b>
                </>
              )}
              <span>{t('teamInstances.addServer.detailMinVersion')}</span>
              <b>{instance.minimumClientVersion}</b>
            </div>
            {!isWeb && instance.certificate?.sha256 && (
              <div className="yy-team-details__fp">
                <span className="yy-team-status-hero__sub">
                  {t('teamInstances.addServer.detailFullFp')}
                </span>
                <div className="yy-team-details__fp-row">
                  <FingerprintHex sha256={instance.certificate.sha256} />
                  <Button
                    size="sm"
                    variant="secondary"
                    icon={<TeamIcon icon={copiedFp ? Tick02Icon : Copy01Icon} size={14} />}
                    onClick={() => void handleCopyFp()}
                  >
                    {copiedFp ? t('teamInstances.common.copied') : t('teamInstances.common.copy')}
                  </Button>
                </div>
              </div>
            )}
          </div>
        </details>
      </TeamCard>

      {!instance.managedLocked && (
        <div className="mt-6">
          {!confirmRemove ? (
            <button
              type="button"
              className="yy-team-danger-link"
              onClick={() => request({ of: 'server', instanceId, myAccountId })}
            >
              {t('teamInstances.info.removeButton')}
            </button>
          ) : (
            <TeamCard>
              <div
                className="yy-team-remove-box"
                role="alertdialog"
                aria-labelledby="yy-remove-title"
                aria-describedby="yy-remove-body yy-remove-keys"
              >
                <b id="yy-remove-title">
                  {t('teamInstances.info.removeTitle', { server: instance.name })}
                </b>
                <p id="yy-remove-body">{t('teamInstances.info.removeBody')}</p>
                {!isWeb && (
                  <p id="yy-remove-keys" className="yy-team-remove-box__keys">
                    {removeKeysText}
                  </p>
                )}
                {manageCopies ? (
                  <RemoveQuestion
                    target={confirmRemove}
                    action={t('teamInstances.info.removeConfirm')}
                    onCancel={() => request(null)}
                    onAnswer={(answer) => {
                      request(null)
                      if (answer.ok) openNewSession(null, null)
                      else {
                        toast(t('teamInstances.info.removeFailed'), undefined, { tone: 'warning' })
                      }
                    }}
                  />
                ) : (
                  <div className="yy-team-buttons">
                    <Button
                      size="md"
                      variant="secondary"
                      disabled={removing}
                      onClick={() => request(null)}
                    >
                      {t('teamInstances.common.cancel')}
                    </Button>
                    <Button
                      size="md"
                      variant="destructive"
                      disabled={removing}
                      onClick={() => void handleRemove()}
                    >
                      {t('teamInstances.info.removeConfirm')}
                    </Button>
                  </div>
                )}
              </div>
            </TeamCard>
          )}
        </div>
      )}
    </TeamPageLayout>
  )
}
