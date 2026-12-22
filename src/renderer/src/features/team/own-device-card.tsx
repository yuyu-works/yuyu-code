// What this computer shows until a team lets it in: who has to do something next, and what.

import { type ReactNode, useState } from 'react'
import {
  Alert02Icon,
  Call02Icon,
  Clock01Icon,
  Copy01Icon,
  SecurityCheckIcon,
  Tick02Icon,
} from '@hugeicons/core-free-icons'
import type { IconSvgElement } from '@hugeicons/react'
import type { TeamDetailSnapshot, TeamSasChallengeView, TeamSummary } from '@shared/teams'
import { QrCode } from '@renderer/features/settings/qr-code'
import { useNow } from '@renderer/lib/use-now'
import { openTeamDevices } from '@renderer/stores/view'
import { useTeamWorkspaceText } from './team-i18n'
import { Button, TeamCard, TeamFacts, TeamIcon, TeamMono } from './team-parts'
import { ownDeviceText, personName, timeLeftText } from './team-status-format'
import { otherOwnDevices } from './team-ui-model'

/** Stands in for what only the team's keys open, on a computer that does not have them yet. */
export function OwnDeviceGate({ summary }: { summary: TeamSummary }) {
  const { t } = useTeamWorkspaceText()
  return (
    <Step
      icon={SecurityCheckIcon}
      title={ownDeviceText(t, summary)}
      body={t('teamWorkspace.devices.gateBody')}
    >
      <div className="yy-team-buttons">
        <Button size="md" onClick={() => openTeamDevices(summary.teamId)}>
          {t('teamWorkspace.nav.goToDevices')}
        </Button>
      </div>
    </Step>
  )
}

export interface OwnDeviceCardProps {
  detail: TeamDetailSnapshot
  blocked: boolean
  onRequest: () => void
  /** Resolves with the safety code, or null when it could not be shown. */
  onReveal: (approverDeviceId: string) => Promise<string | null>
}

export function OwnDeviceCard({ detail, blocked, onRequest, onReveal }: OwnDeviceCardProps) {
  const { t } = useTeamWorkspaceText()
  const now = useNow()
  const [chosen, setChosen] = useState('')
  const [shown, setShown] = useState<{ requestId: string; code: string } | null>(null)
  const [copied, setCopied] = useState(false)

  const { summary, myPendingEnrollment: request } = detail
  const isOwner = summary.myRole === 'owner'
  const hasOther = otherOwnDevices(detail).length > 0

  if (!request) {
    const needsCode = isOwner && !hasOther
    return (
      <Step
        icon={SecurityCheckIcon}
        title={t('teamWorkspace.devices.approveTitle')}
        body={
          // What was never read says nothing about the devices this account has.
          summary.syncedAt === null
            ? null
            : needsCode
              ? t('teamWorkspace.devices.approveRecoverBody')
              : hasOther
                ? t('teamWorkspace.devices.approveOwnBody')
                : t('teamWorkspace.devices.approveAskBody')
        }
      >
        {!needsCode && (
          <div className="yy-team-buttons">
            <Button size="md" disabled={blocked} onClick={onRequest}>
              {t('teamWorkspace.devices.requestApprovalBtn')}
            </Button>
          </div>
        )}
      </Step>
    )
  }

  if (request.expired || request.sasTimedOut) {
    return (
      <Step
        icon={Alert02Icon}
        tone="warn"
        title={
          request.expired
            ? t('teamWorkspace.devices.requestExpiredTitle')
            : t('teamWorkspace.devices.sasTimedOutTitle')
        }
        body={
          request.expired
            ? t('teamWorkspace.devices.requestExpiredBody')
            : t('teamWorkspace.devices.sasTimedOutBody')
        }
      >
        <div className="yy-team-buttons">
          <Button size="md" disabled={blocked} onClick={onRequest}>
            {t('teamWorkspace.devices.requestAgainBtn')}
          </Button>
        </div>
      </Step>
    )
  }

  const askAgain = (
    <Button size="md" variant="secondary" disabled={blocked} onClick={onRequest}>
      {t('teamWorkspace.devices.requestAgainBtn')}
    </Button>
  )
  const { challenges } = request
  const nameOf = (c: TeamSasChallengeView) =>
    personName(
      t,
      detail,
      c.approverAccountId,
      c.approverName,
      'teamWorkspace.common.personOwnerOrAdmin',
    )
  const picked = request.lockedApproverDeviceId ?? chosen
  const approver = challenges.find((c) => c.approverDeviceId === picked) ?? challenges[0]
  const code = request.safetyCode ?? (shown?.requestId === request.requestId ? shown.code : null)

  if (approver) {
    const own = approver.approverAccountId === summary.myAccountId
    const name = nameOf(approver)
    const facts = [
      timeLeftText(t, approver.expiresAt, now),
      <span key="fp">
        {t('teamWorkspace.devices.approverFingerprint')}{' '}
        <TeamMono>{approver.approverFingerprint}</TeamMono>
      </span>,
    ]
    if (code) {
      return (
        <Step
          icon={Call02Icon}
          title={
            own
              ? t('teamWorkspace.devices.readOwnTitle')
              : t('teamWorkspace.devices.readTitle', { name })
          }
          body={own ? t('teamWorkspace.devices.readOwnBody') : t('teamWorkspace.devices.readBody')}
          facts={facts}
        >
          <div className="yy-team-sas-row px-0" aria-live="polite">
            {code.split(/[-\s]+/).map((group, idx) => (
              <span key={idx} className="yy-team-sas-group">
                {group}
              </span>
            ))}
          </div>
          <div className="yy-team-buttons">{askAgain}</div>
        </Step>
      )
    }
    return (
      <Step
        icon={Call02Icon}
        title={
          own
            ? t('teamWorkspace.devices.checkOwnTitle')
            : t('teamWorkspace.devices.checkTitle', { name })
        }
        body={own ? t('teamWorkspace.devices.checkOwnBody') : t('teamWorkspace.devices.checkBody')}
        facts={facts}
      >
        {challenges.length > 1 && !request.lockedApproverDeviceId && (
          <label className="grid justify-items-start gap-1.5">
            <span className="yy-team-status-hero__sub">
              {t('teamWorkspace.devices.approverSelectLabel')}
            </span>
            <select
              className="yy-team-select"
              value={approver.approverDeviceId}
              onChange={(e) => setChosen(e.target.value)}
            >
              {challenges.map((c) => (
                <option key={c.approverDeviceId} value={c.approverDeviceId}>
                  {`${nameOf(c)} · ${c.approverFingerprint.split(' ').slice(0, 2).join(' ')}`}
                </option>
              ))}
            </select>
          </label>
        )}
        <div className="yy-team-buttons">
          <Button
            size="md"
            disabled={blocked}
            onClick={async () => {
              const { requestId } = request
              const next = await onReveal(approver.approverDeviceId)
              if (next) setShown({ requestId, code: next })
            }}
          >
            {t('teamWorkspace.devices.sasRevealBtn')}
          </Button>
          {askAgain}
        </div>
      </Step>
    )
  }

  const facts = [
    timeLeftText(t, request.expiresAt, now),
    <span key="fp">
      {t('teamWorkspace.devices.fingerprint')} <TeamMono>{request.fingerprint}</TeamMono>
    </span>,
  ]

  if (hasOther) {
    const copy = async () => {
      try {
        await navigator.clipboard.writeText(request.qrPayload)
        setCopied(true)
        window.setTimeout(() => setCopied(false), 1800)
      } catch {
        // Ignore clipboard failures.
      }
    }
    return (
      <Step
        icon={Clock01Icon}
        title={t('teamWorkspace.devices.waitOwnTitle')}
        body={t('teamWorkspace.devices.waitOwnBody', { team: summary.name })}
        facts={facts}
      >
        <div className="yy-team-qr-wrap px-0">
          <div className="yy-team-qr-box">
            <QrCode text={request.qrPayload} label={t('teamWorkspace.devices.qrAriaLabel')} />
          </div>
          <div className="yy-team-buttons">
            <Button
              size="md"
              icon={<TeamIcon icon={copied ? Tick02Icon : Copy01Icon} size={14} />}
              onClick={() => void copy()}
            >
              {copied ? t('teamWorkspace.common.copied') : t('teamWorkspace.devices.copyCode')}
            </Button>
            {askAgain}
          </div>
        </div>
        <p className="yy-team-status-hero__sub">
          {isOwner ? t('teamWorkspace.devices.lostOwnOwner') : t('teamWorkspace.devices.lostOwn')}
        </p>
      </Step>
    )
  }

  return (
    <Step
      icon={Clock01Icon}
      title={
        request.hasLinkMac
          ? t('teamWorkspace.devices.waitLinkTitle')
          : t('teamWorkspace.devices.waitAskTitle')
      }
      body={
        request.hasLinkMac
          ? t('teamWorkspace.devices.waitLinkBody')
          : t('teamWorkspace.devices.waitAskBody')
      }
      facts={facts}
    >
      <div className="yy-team-buttons">{askAgain}</div>
    </Step>
  )
}

function Step({
  icon,
  tone,
  title,
  body,
  facts,
  children,
}: {
  icon: IconSvgElement
  tone?: 'warn'
  title: string
  body: string | null
  facts?: ReactNode[]
  children?: ReactNode
}) {
  return (
    <TeamCard>
      <div className="yy-team-status-hero">
        <div className="yy-team-status-hero__head" data-tone={tone} role="status">
          <TeamIcon icon={icon} size={18} />
          <h1 className="first-letter:uppercase">{title}</h1>
        </div>
        {body && <p className="yy-team-status-hero__body">{body}</p>}
        {children}
        {facts && (
          <p className="yy-team-status-hero__sub">
            <TeamFacts items={facts} />
          </p>
        )}
      </div>
    </TeamCard>
  )
}
