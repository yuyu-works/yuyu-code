// Shared layout and UI primitives for company server setup, certificate verification,
// server home/status screens, server info, and team invitations.

import { useEffect, useRef, useState, type ReactNode } from 'react'
import {
  Alert02Icon,
  ArrowDown01Icon,
  ArrowLeft01Icon,
  Cancel01Icon,
  CheckmarkCircle02Icon,
  Copy01Icon,
  CpuIcon,
  GitBranchIcon,
  GlobalIcon,
  InformationCircleIcon,
  LinkSquare02Icon,
  SecurityCheckIcon,
  Tick02Icon,
} from '@hugeicons/core-free-icons'
import type { IconSvgElement } from '@hugeicons/react'
import { closeUpProductName } from '@shared/yuyu/brand-text'
import { useTeamText } from './team-i18n'
import {
  fingerprintsMatch,
  formatCertificateFingerprintLines,
  isPageFingerprint,
  type CertificateTrustRecord,
  type EffectiveInstancePolicy,
  type InstancePolicyDocument,
  type SavedInstanceRecord,
} from '@shared/instances'
import { Icon } from '@renderer/components/affect/app-shell'
import { Button } from '@renderer/components/affect/button'
import { Spinner } from '@renderer/components/ui/spinner'
import { TurnDots } from '@renderer/features/session/turn-dots'
import { useCornered } from '@renderer/features/shell/corner'
import { CornerControlsSpace } from '@renderer/features/shell/top-bar'
import { Head, Notice, SettingsStyles } from '@renderer/features/routines/kit'
import {
  ControlError,
  Pill,
  SetInput,
  SettingSelect,
  Skel,
} from '@renderer/features/settings/controls'
import { GroupNote, RowFrame, RowText, Thing } from '@renderer/features/settings/rows'
import './team-pages.css'

export {
  Button,
  ControlError,
  GroupNote,
  Head,
  Icon,
  Notice,
  Pill,
  RowFrame,
  RowText,
  SetInput,
  SettingSelect,
  SettingsStyles,
  Skel,
  Thing,
}

export function TeamIcon({ icon, size = 14 }: { icon: IconSvgElement; size?: number }) {
  return <Icon icon={icon} size={size} />
}

export interface TeamPageLayoutProps {
  backLabel?: string
  onBack?: () => void
  glyph?: IconSvgElement | null
  title: ReactNode
  state?: ReactNode
  tone?: 'ok' | 'warn' | 'fail'
  actions?: ReactNode
  notice?: ReactNode
  aside?: ReactNode
  dock?: ReactNode
  wide?: boolean
  fadeKey?: string
  children: ReactNode
}

export function TeamPageLayout({
  backLabel,
  onBack,
  glyph,
  title,
  state,
  tone,
  actions,
  notice,
  aside,
  dock,
  wide,
  fadeKey,
  children,
}: TeamPageLayoutProps) {
  const cornered = useCornered()
  return (
    <div key={fadeKey} className="yy-team-page yy-team-page-fade">
      <SettingsStyles />
      <div className="k-scroll">
        <div className="k-routine">
          <header className="k-routine__bar app-region-drag" data-cornered={cornered || undefined}>
            {cornered && <CornerControlsSpace />}
            {backLabel && onBack && (
              <button type="button" className="k-back" onClick={onBack}>
                <TeamIcon icon={ArrowLeft01Icon} size={15} />
                {backLabel}
              </button>
            )}
            <span className="k-routine__title" data-first={backLabel ? undefined : ''}>
              {glyph && <TeamIcon icon={glyph} size={16} />}
              <span className="k-routine__name yy-team-name">{title}</span>
            </span>
            {state && (
              <span className="k-routine__state" data-tone={tone}>
                {state}
              </span>
            )}
            {actions && <span className="k-routine__acts">{actions}</span>}
          </header>
          <div className="k-routine__body ui-ss kettu-settings">
            {/* As wide as what it stands over. */}
            {aside || wide || !notice ? notice : <div className="yy-team-narrow">{notice}</div>}
            {aside ? (
              <div className="k-routine__grid">
                <div className="k-routine__form">{children}</div>
                <div className="yy-team-aside">{aside}</div>
              </div>
            ) : (
              <div className={wide ? 'k-routine__form' : 'k-routine__form yy-team-narrow'}>
                {children}
              </div>
            )}
          </div>
        </div>
      </div>
      {dock && (
        <div className="yy-team-dock-bar">
          <div className="yy-team-dock-inner">{dock}</div>
        </div>
      )}
    </div>
  )
}

export function TeamCard({ className, children }: { className?: string; children: ReactNode }) {
  return <div className={className ? `ui-sg-card ${className}` : 'ui-sg-card'}>{children}</div>
}

export function TeamLine({
  title,
  note,
  children,
}: {
  title: ReactNode
  note?: ReactNode
  children?: ReactNode
}) {
  return <RowFrame text={<RowText name={title} description={note} />}>{children}</RowFrame>
}

/** A row in small gray type: nothing to list yet, or a hint beside its button. */
export function TeamQuiet({ text, children }: { text: ReactNode; children?: ReactNode }) {
  return (
    <RowFrame
      text={
        <span className="ui-sg-label">
          <small>{text}</small>
        </span>
      }
    >
      {children}
    </RowFrame>
  )
}

export function TeamItem({
  mark,
  name,
  badge,
  lines,
  children,
}: {
  mark: ReactNode
  name: ReactNode
  badge?: ReactNode
  lines?: ReactNode
  children?: ReactNode
}) {
  return (
    <div className="k-row">
      <div className="ui-sg-row">
        <Thing
          mark={mark}
          name={
            <>
              <span className="k-name">{name}</span>
              {badge}
            </>
          }
        >
          {lines && <small data-wrap="">{lines}</small>}
        </Thing>
        {children && <span className="ui-sg-control">{children}</span>}
      </div>
    </div>
  )
}

export function TeamSideCard({
  title,
  badge,
  note,
  children,
}: {
  title: string
  badge?: ReactNode
  note?: string
  children: ReactNode
}) {
  return (
    <aside className="ui-sg-card k-runs yy-team-side">
      <header className="k-runs__head">
        <b>{title}</b>
        {badge}
      </header>
      {children}
      {note && <p className="yy-team-side__note">{note}</p>}
    </aside>
  )
}

export type TeamMarkKind = 'ok' | 'done' | 'no' | 'bad' | 'warn' | 'info'

export interface TeamMarkEntry {
  kind: TeamMarkKind
  text: ReactNode
  note?: ReactNode
  glyph?: IconSvgElement
}

const MARK_DEFAULTS: Record<TeamMarkKind, { glyph: IconSvgElement; tone: string }> = {
  ok: { glyph: Tick02Icon, tone: 'ok' },
  done: { glyph: CheckmarkCircle02Icon, tone: 'ok' },
  no: { glyph: Cancel01Icon, tone: 'no' },
  bad: { glyph: Cancel01Icon, tone: 'bad' },
  warn: { glyph: Alert02Icon, tone: 'warn' },
  info: { glyph: InformationCircleIcon, tone: 'no' },
}

export function TeamMarks({ items }: { items: readonly TeamMarkEntry[] }) {
  return (
    <ul className="yy-team-marks">
      {items.map((item, idx) => {
        const meta = MARK_DEFAULTS[item.kind]
        return (
          <li key={idx} data-tone={meta.tone}>
            <TeamIcon icon={item.glyph ?? meta.glyph} size={14} />
            <span>
              {item.text}
              {item.note && <small>{item.note}</small>}
            </span>
          </li>
        )
      })}
    </ul>
  )
}

/**
 * Displays a SHA-256 certificate fingerprint in 4-char groups (8 groups per line on desktop),
 * with screen-reader pauses between groups and optional group-level diff highlighting.
 */
export function FingerprintHex({
  sha256,
  compareTo,
  boxed = false,
}: {
  sha256: string
  compareTo?: string | null
  boxed?: boolean
}) {
  const lines = formatCertificateFingerprintLines(sha256)
  const compareLines = compareTo ? formatCertificateFingerprintLines(compareTo) : null
  const allGroups = lines.flatMap((line) => (line ? line.split(' ') : []))
  const spoken = allGroups.join(', ')

  return (
    <code className={boxed ? 'yy-team-hex yy-team-hex--box' : 'yy-team-hex'} aria-label={spoken}>
      {lines.map((line, lineIdx) => {
        if (!line) return null
        const groups = line.split(' ')
        const refGroups = compareLines?.[lineIdx]?.split(' ') ?? null
        return (
          <span key={lineIdx} className="yy-team-hex__line" aria-hidden="true">
            {groups.map((grp, grpIdx) => {
              const differs = Boolean(refGroups && refGroups[grpIdx] && refGroups[grpIdx] !== grp)
              return (
                <span
                  key={grpIdx}
                  className={
                    differs ? 'yy-team-hex__group yy-team-hex__group--diff' : 'yy-team-hex__group'
                  }
                >
                  {grp}
                </span>
              )
            })}
          </span>
        )
      })}
    </code>
  )
}

/** Asks for IT's fingerprint. It takes nothing copied from a page that shows the server's. */
export function ItFingerprintField({
  label,
  hint,
  value,
  matched,
  mismatchText,
  errorText,
  onChange,
  onEnter,
}: {
  label: string
  hint?: string
  value: string
  matched: boolean
  mismatchText?: string
  errorText?: string | null
  onChange: (value: string) => void
  onEnter?: () => void
}) {
  const { t } = useTeamText()
  const fieldRef = useRef<HTMLTextAreaElement | null>(null)
  const [fromPage, setFromPage] = useState(false)
  const mismatched = value.trim().length > 0 && !matched

  useEffect(() => {
    fieldRef.current?.focus()
  }, [])

  return (
    <>
      <div className="ui-sg-row">
        <span className="k-thing">
          <span className="k-mark" aria-hidden>
            <TeamIcon icon={SecurityCheckIcon} size={20} />
          </span>
          <span className="ui-sg-label k-lines">
            <b className="k-row-title">
              <span className="k-name">{label}</span>
              <span aria-live="polite">
                {matched && (
                  <span className="yy-team-fp-pill">
                    <Pill tone="success">{t('teamInstances.addServer.fpMatched')}</Pill>
                  </span>
                )}
                {mismatched && (
                  <span className="yy-team-fp-pill">
                    <Pill tone="attention">{t('teamInstances.addServer.fpMismatched')}</Pill>
                  </span>
                )}
              </span>
            </b>
            <small data-wrap="">{hint ?? t('teamInstances.addServer.itFpHint')}</small>
          </span>
        </span>
      </div>
      <textarea
        ref={fieldRef}
        className="k-prompt__textarea yy-team-paste"
        spellCheck={false}
        autoComplete="off"
        aria-label={label}
        placeholder={t('teamInstances.addServer.itFpPlaceholder')}
        value={value}
        onChange={(e) => {
          const refused = isPageFingerprint(e.target.value)
          setFromPage(refused)
          if (!refused) onChange(e.target.value)
        }}
        onKeyDown={(e) => {
          if (e.nativeEvent.isComposing || e.keyCode === 229) return
          if (e.key === 'Enter' && !e.shiftKey) {
            e.preventDefault()
            onEnter?.()
          }
        }}
      />
      {fromPage ? (
        <div className="yy-team-inline-error" role="alert">
          {t('teamInstances.addServer.fpFromPageHint')}
        </div>
      ) : (
        mismatched && (
          <div className="yy-team-inline-error">
            {mismatchText ?? t('teamInstances.addServer.fpMismatchHint')}
          </div>
        )
      )}
      {errorText && <div className="yy-team-inline-error">{errorText}</div>}
    </>
  )
}

export function TeamFace({ name, size = 22 }: { name: string; size?: number }) {
  return (
    <span className="ui-as-user__initials yy-team-face" style={{ width: size, height: size }}>
      {[...(name.trim() || '?')][0]!.toUpperCase()}
    </span>
  )
}

/** Small facts in a row, with a dot between those that are there. */
export function TeamFacts({ items }: { items: ReactNode[] }) {
  return items.filter(Boolean).map((item, idx) => (
    <span key={idx}>
      {idx > 0 && ' · '}
      {item}
    </span>
  ))
}

export function TeamMono({ children }: { children: ReactNode }) {
  return <code className="yy-team-mono">{children}</code>
}

export function TeamCardSkeleton({ rows = 3 }: { rows?: number }) {
  return (
    <TeamCard className="yy-team-skel-card">
      {Array.from({ length: rows }, (_, idx) => (
        <div key={idx} className="grid gap-1.5">
          <Skel width={idx === 0 ? 180 : 140} />
          <Skel width={idx === 0 ? 280 : 220} />
        </div>
      ))}
    </TeamCard>
  )
}

/** Shared right-column explanation cards (Internet use + Who can recover team content). */
export function ServerAsideCards({
  server: { egress, recovery, policy: serverPolicy },
  policy,
}: {
  server: Pick<SavedInstanceRecord, 'egress' | 'recovery'> & {
    policy?: InstancePolicyDocument | null
  }
  /** What is in force at this server, or null while that is not known. */
  policy: EffectiveInstancePolicy | null
}) {
  const { t } = useTeamText()
  const addresses = (
    list: 'allowedModelEndpoints' | 'allowedGitHosts',
    text: string,
    glyph: IconSvgElement,
  ): TeamMarkEntry[] => {
    const allowed = policy?.[list]
    // Settings that cannot be read do not say that nothing is allowed.
    if (!allowed || policy.blockedReason === 'managed-policy-unreadable') return []
    if (allowed.length) return [{ kind: 'info', text, note: allowed.join(', '), glyph }]
    // The server allows some, so this computer has a list too.
    const note = serverPolicy?.[list]?.length
      ? t('teamInstances.addServer.internetNoneInCommon')
      : t('teamInstances.addServer.internetNoneAllowed')
    return [{ kind: 'warn', text, note, glyph }]
  }
  const internetItems: TeamMarkEntry[] = [
    egress === 'internal'
      ? {
          kind: 'no',
          text: t('teamInstances.addServer.internetOffTitle'),
          note: t('teamInstances.addServer.internetOffNote'),
          glyph: GlobalIcon,
        }
      : {
          kind: 'info',
          text: t('teamInstances.addServer.internetOnTitle'),
          note: t('teamInstances.addServer.internetOnNote'),
          glyph: GlobalIcon,
        },
    ...addresses(
      'allowedModelEndpoints',
      t('teamInstances.addServer.internetModelsLabel'),
      CpuIcon,
    ),
    ...addresses('allowedGitHosts', t('teamInstances.addServer.internetGitLabel'), GitBranchIcon),
  ]

  const recoveryItems: TeamMarkEntry[] =
    recovery === 'company-optional'
      ? [
          {
            kind: 'info',
            text: t('teamInstances.addServer.recoveryTeamChoiceTitle'),
            note: t('teamInstances.addServer.recoveryTeamChoiceNote'),
          },
          {
            kind: 'ok',
            text: t('teamInstances.addServer.recoveryPersonalTitle'),
            note: t('teamInstances.addServer.recoveryPersonalNote'),
          },
        ]
      : [
          {
            kind: 'ok',
            text: t('teamInstances.addServer.recoveryMembersTitle'),
            note: t('teamInstances.addServer.recoveryMembersNote'),
          },
          {
            kind: 'ok',
            text: t('teamInstances.addServer.recoveryPersonalTitle'),
            note: t('teamInstances.addServer.recoveryPersonalNote'),
          },
        ]

  return (
    <>
      <TeamSideCard
        title={t('teamInstances.addServer.internetCardTitle')}
        badge={
          <Pill tone={egress === 'internal' ? 'neutral' : 'primary'}>
            {egress === 'internal'
              ? t('teamInstances.addServer.internetOffBadge')
              : t('teamInstances.addServer.internetOnBadge')}
          </Pill>
        }
      >
        <TeamMarks items={internetItems} />
      </TeamSideCard>
      <TeamSideCard
        title={t('teamInstances.addServer.recoveryCardTitle')}
        badge={
          <Pill tone={recovery === 'company-optional' ? 'neutral' : 'success'}>
            {recovery === 'company-optional'
              ? t('teamInstances.addServer.recoveryTeamChoiceBadge')
              : t('teamInstances.addServer.recoveryMembersBadge')}
          </Pill>
        }
      >
        <TeamMarks items={recoveryItems} />
      </TeamSideCard>
    </>
  )
}

/** Why something stopped, with what to do next. */
export function StopCard({
  tone,
  title,
  body,
  children,
}: {
  tone: 'warn' | 'bad'
  title: string
  body: string
  children?: ReactNode
}) {
  return (
    <TeamCard>
      <div className="yy-team-status-hero">
        <div className="yy-team-status-hero__head" data-tone={tone}>
          <TeamIcon icon={Alert02Icon} size={18} />
          <h1>{title}</h1>
        </div>
        <p className="yy-team-status-hero__body">{body}</p>
        {children && <div className="yy-team-buttons">{children}</div>}
      </div>
    </TeamCard>
  )
}

/** Browser sign-in waiting view (Section 4): uses TurnDots, no primary CTA, 60s trouble helper. */
export function BrowserSignInCard({
  official = false,
  loginHost,
  certificate,
  signInUrl,
  startedAt,
  openFailed,
  onOpenAgain,
  onCancel,
}: {
  /** For the user's own account rather than a company's. */
  official?: boolean
  loginHost: string
  /** How this computer trusts the server. A browser may warn unless the system trusts it too. */
  certificate?: CertificateTrustRecord | null
  signInUrl?: string | null
  startedAt?: number | null
  openFailed?: boolean
  onOpenAgain: () => void
  onCancel: () => void
}) {
  const { t } = useTeamText()
  const [copiedUrl, setCopiedUrl] = useState(false)
  const [showTrouble, setShowTrouble] = useState(() =>
    startedAt ? Date.now() - startedAt >= 60_000 : false,
  )

  useEffect(() => {
    if (openFailed || showTrouble) return
    const elapsed = startedAt ? Date.now() - startedAt : 0
    const delay = Math.max(0, 60_000 - elapsed)
    const timer = window.setTimeout(() => setShowTrouble(true), delay)
    return () => window.clearTimeout(timer)
  }, [openFailed, showTrouble, startedAt])

  const handleCopyUrl = async () => {
    if (!signInUrl) return
    try {
      await navigator.clipboard.writeText(signInUrl)
      setCopiedUrl(true)
      window.setTimeout(() => setCopiedUrl(false), 1800)
    } catch {
      // Ignore clipboard failures.
    }
  }

  if (openFailed) {
    return (
      <TeamCard>
        <div className="yy-team-status-hero">
          <div className="yy-team-status-hero__head" data-tone="warn">
            <TeamIcon icon={Alert02Icon} size={18} />
            <h1>{t('teamInstances.browserSignIn.cantOpenTitle')}</h1>
          </div>
          <p className="yy-team-status-hero__body">
            {t('teamInstances.browserSignIn.cantOpenBody')}
          </p>
          {signInUrl && <TeamMono>{signInUrl}</TeamMono>}
          <div className="yy-team-buttons">
            {signInUrl && (
              <Button
                size="md"
                icon={<TeamIcon icon={copiedUrl ? Tick02Icon : Copy01Icon} size={14} />}
                onClick={() => void handleCopyUrl()}
              >
                {copiedUrl
                  ? t('teamInstances.common.copied')
                  : t('teamInstances.common.copyAddress')}
              </Button>
            )}
            <Button size="md" variant="secondary" onClick={onCancel}>
              {t('teamInstances.common.cancel')}
            </Button>
          </div>
        </div>
      </TeamCard>
    )
  }

  return (
    <TeamCard>
      <div className="yy-team-status-hero">
        <div className="yy-team-status-hero__head">
          <TurnDots phase="working" className="text-(--accent)" />
          <h1>
            {official
              ? t('teamInstances.account.signingIn')
              : t('teamInstances.browserSignIn.title')}
          </h1>
        </div>
        <p className="yy-team-status-hero__body">
          {closeUpProductName(t('teamInstances.browserSignIn.body', { login: loginHost }))}
        </p>
        <div className="yy-team-buttons">
          <Button
            size="md"
            variant="secondary"
            icon={<TeamIcon icon={LinkSquare02Icon} size={14} />}
            onClick={onOpenAgain}
          >
            {t('teamInstances.browserSignIn.openAgain')}
          </Button>
          <Button size="md" variant="secondary" onClick={onCancel}>
            {t('teamInstances.common.cancel')}
          </Button>
        </div>
        {showTrouble && !official && (
          <details className="yy-team-details yy-team-details--inline">
            <summary>{t('teamInstances.browserSignIn.troubleSummary')}</summary>
            {certificate && certificate.trustedBy !== 'system' && (
              <p className="yy-team-details__body">
                {t('teamInstances.browserSignIn.notPrivateNote')}
              </p>
            )}
            <p className="yy-team-details__body">{t('teamInstances.browserSignIn.troubleBody')}</p>
          </details>
        )}
      </div>
    </TeamCard>
  )
}

/**
 * Full-page Certificate Changed comparator (Section 6):
 * Three aligned rows (previously trusted, current received with diff highlights, and IT new
 * fingerprint input). Zero skip checkboxes — continues only when pasted fingerprint matches.
 */
export function CertChangedPanel({
  serverName,
  previousSha256,
  currentSha256,
  expectedFp,
  onExpectedFpChange,
  saving,
  errorText,
  onTrustNew,
  onNotNow,
  onCopyDetails,
  copiedDetails,
}: {
  serverName: string
  previousSha256: string
  currentSha256: string
  expectedFp: string
  onExpectedFpChange: (value: string) => void
  saving: boolean
  errorText?: string | null
  onTrustNew: () => void
  onNotNow?: () => void
  onCopyDetails: () => void
  copiedDetails: boolean
}) {
  const { t } = useTeamText()
  const matches = fingerprintsMatch(expectedFp, currentSha256)

  return (
    <>
      <TeamCard>
        <div className="yy-team-status-hero">
          <div className="yy-team-status-hero__head" data-tone="bad">
            <TeamIcon icon={Alert02Icon} size={18} />
            <h1>{t('teamInstances.home.certChangedTitle', { server: serverName })}</h1>
          </div>
          <p className="yy-team-status-hero__body">{t('teamInstances.home.certChangedBody')}</p>
        </div>
      </TeamCard>

      <TeamCard className="mt-4">
        <TeamLine title={t('teamInstances.home.certChangedPrev')}>
          <FingerprintHex sha256={previousSha256} boxed />
        </TeamLine>
        <TeamLine title={t('teamInstances.home.certChangedNow')}>
          <FingerprintHex sha256={currentSha256} compareTo={previousSha256} boxed />
        </TeamLine>
        <div className="k-row">
          <ItFingerprintField
            label={t('teamInstances.home.certChangedInput')}
            value={expectedFp}
            matched={matches}
            errorText={errorText}
            onChange={onExpectedFpChange}
            onEnter={() => {
              if (matches && !saving) onTrustNew()
            }}
          />
          <div className="k-row">
            <details className="yy-team-details">
              <summary className="yy-team-details__summary">
                <span>{t('teamInstances.addServer.noFpSummary')}</span>
                <TeamIcon icon={ArrowDown01Icon} size={14} />
              </summary>
              <div className="yy-team-details__rows">
                <p className="yy-team-details__body">{t('teamInstances.addServer.noFpBody')}</p>
              </div>
            </details>
          </div>
        </div>
      </TeamCard>

      <div className="mt-4 flex flex-wrap items-center justify-end gap-2">
        <Button size="md" variant="secondary" onClick={onCopyDetails}>
          {copiedDetails ? t('teamInstances.common.copied') : t('teamInstances.common.copyDetails')}
        </Button>
        {onNotNow && (
          <Button size="md" variant="secondary" onClick={onNotNow}>
            {t('teamInstances.common.notNow')}
          </Button>
        )}
        <Button size="md" disabled={!matches || saving} onClick={onTrustNew}>
          {saving ? <Spinner className="size-3.5" /> : t('teamInstances.home.certChangedCta')}
        </Button>
      </div>
    </>
  )
}
