// What a dialog that adds a computer shows from main's first question on: the
// question, the wait, the digits to compare, time running out and why nothing was added. The same
// steps serve links, short codes, SSH and the account's computers, in place of the dialog's form.
// A computer's name and addresses are its own word or the user's typing, so they are drawn as
// plain text and said to be unverified; links and codes are never shown here.

import { useEffect, useId, useRef, useState, type MouseEvent, type ReactNode } from 'react'
import { ArrowUpRight01Icon } from '@hugeicons/core-free-icons'
import { useTranslation } from 'react-i18next'
import { markHidden } from '@shared/hidden-text'
import { PAIRING_CONFIRM_TIMEOUT_MS } from '@shared/host-control'
import { addressText } from '@shared/remote/address'
import type { DiscoveredHost } from '@shared/remote/discovery'
import type { HostPairingFailure, HostReapproval } from '@shared/remote/hosts'
import { relayOrigin, type HostRelay } from '@shared/remote/relay'
import { parsePairingLink } from '@shared/remote/pairing'
import { fingerprintText, keyFingerprint } from '@shared/yuyu/key-fingerprint'
import type { PairQuestion } from '@shared/yuyu/pair-approvals'
import type { LinkTarget } from '@shared/yuyu/pair-link'
import { Icon } from '@renderer/components/affect/app-shell'
import { Trans } from '@renderer/components/trans'
import { WaitDots } from '@renderer/features/session/turn-dots'
import { countdown } from '@renderer/lib/format'
import { useSeconds } from '@renderer/lib/use-now'
import { useAccountStore } from '@renderer/stores/account'
import { useHostsStore } from '@renderer/stores/hosts'
import { LinkButton, Pill, SetButton } from './controls'
import { PairCode } from './host-account'
import { hostChainItemLabel, mainRelayOrigin, platformName } from './host-text'
import { buildHostRelayChain } from './relay-ui-model'
import { isOwnFailure, type OwnFailure } from './pair-failure'
import { relayNotAllowed } from './relay-text'
import { DeviceTile, HostIcon } from './remote-parts'
import { SettingsDialogBody, SettingsDialogFooter, SettingsDialogHeader } from './settings-dialog'
import type { LinkAdding } from './link-adding'

/** What the window knows of what it asks about, past what main names. */
export type QuestionAbout =
  | { kind: 'code' }
  | { kind: 'link'; target: LinkTarget }
  /** A new link for a computer known here by this name. */
  | { kind: 'relay'; target: LinkTarget; name: string }
  | { kind: 'ssh'; machines: { name: string; address: string }[] }
  | { kind: 'wsl'; distro: string }
  | { kind: 'computers'; hosts: DiscoveredHost[] }

/** A press this soon after a step appeared was meant for what stood there before it. */
const SETTLE_MS = 500

/** Longer text loses its middle, so the end of an address, which says whose it is, still shows. */
const SHOWN_CHARS = 64

function shortened(text: string): string {
  const chars = [...text]
  if (chars.length <= SHOWN_CHARS) return text
  return `${chars.slice(0, SHOWN_CHARS / 2).join('')}…${chars.slice(1 - SHOWN_CHARS / 2).join('')}`
}

/**
 * One step: its title, what it means and its buttons. It takes the focus itself, so it is read
 * out, and a stray Enter presses none of its buttons.
 */
function Step({
  title,
  lead,
  start,
  actions,
  children,
}: {
  title: string
  lead: ReactNode
  start?: ReactNode
  actions: ReactNode
  children?: ReactNode
}) {
  const leadId = useId()
  const frame = useRef<HTMLDivElement>(null)
  useEffect(() => frame.current?.focus(), [])
  return (
    <div
      ref={frame}
      role="group"
      tabIndex={-1}
      aria-label={title}
      aria-describedby={leadId}
      className="min-w-0 outline-none"
    >
      <SettingsDialogHeader title={title}>
        <span id={leadId}>{lead}</span>
      </SettingsDialogHeader>
      {children && <SettingsDialogBody>{children}</SettingsDialogBody>}
      <SettingsDialogFooter start={start}>{actions}</SettingsDialogFooter>
    </div>
  )
}

function Fact({
  label,
  tag,
  mono,
  children,
}: {
  label: string
  tag?: 'unverified' | 'verified'
  mono?: boolean
  children: ReactNode
}) {
  const { t } = useTranslation('yuyu')
  return (
    <div className="kettu-sd__fact">
      <dt>{label}</dt>
      <dd className="gap-2">
        <span data-selectable="" className={mono ? 'k-mono min-w-0' : 'min-w-0'}>
          {children}
        </span>
        {tag && (
          <Pill tone={tag === 'verified' ? 'success' : 'neutral'} className="shrink-0 self-start">
            {t(`pair.facts.${tag}`)}
          </Pill>
        )}
      </dd>
    </div>
  )
}

/** Text from the other computer or a link, kept apart from the words around it. */
function Given({ text }: { text: string }) {
  const shown = markHidden(text)
  return <bdi title={shown}>{shortened(shown)}</bdi>
}

/** The first address, and how many more there are, which opens the rest. */
function Addresses({ list }: { list: string[] }) {
  const { t } = useTranslation('yuyu')
  const [all, setAll] = useState(false)
  return (
    <>
      {(all ? list : list.slice(0, 1)).map((address) => (
        <span key={address} className="k-mono block">
          <Given text={address} />
        </span>
      ))}
      {list.length > 1 && (
        <button
          type="button"
          aria-expanded={all}
          className="k-link"
          onClick={() => setAll((now) => !now)}
        >
          {all ? t('pair.facts.fewer') : t('pair.facts.more', { count: list.length - 1 })}
        </button>
      )}
    </>
  )
}

/** The relays a link names: ours by what they are, any other by its host, which nothing vouches for. */
function RelayFact({ relay }: { relay: HostRelay }) {
  const { t } = useTranslation(['settings', 'yuyu'])
  const nodes = useHostsStore((s) => s.status?.relayNodes ?? null)
  const chain = buildHostRelayChain(
    { relay, connection: { state: 'offline' } },
    nodes,
    mainRelayOrigin(nodes),
  )
  if (chain.length === 0) return null
  const names = chain.map((item) =>
    item.kind === 'own'
      ? t('hosts.via.ownRelayAt', { host: shortened(hostChainItemLabel(t, item)) })
      : hostChainItemLabel(t, item),
  )
  return (
    <Fact
      label={t('yuyu:pair.facts.relay')}
      tag={chain.some((item) => item.kind === 'own') ? 'unverified' : undefined}
    >
      {names.map((name) => (
        <bdi key={name} className="block">
          {name}
        </bdi>
      ))}
    </Fact>
  )
}

function LinkFacts({ target, name }: { target: LinkTarget; name?: string }) {
  const { t } = useTranslation('yuyu')
  return (
    <>
      {name && (
        <Fact label={t('pair.facts.computer')}>
          <Given text={name} />
        </Fact>
      )}
      {target.addresses.length > 0 && (
        <Fact label={t('pair.facts.address')} tag="unverified">
          <Addresses list={target.addresses.map(addressText)} />
        </Fact>
      )}
      {target.relay && <RelayFact relay={target.relay} />}
      <Fact label={t('pair.facts.fingerprint')} mono>
        {fingerprintText(target.id)}
      </Fact>
    </>
  )
}

/** The account a computer may sign in to with the add, masked by main. */
function AccountFact({ account }: { account: string | null }) {
  const { t } = useTranslation('yuyu')
  return <Fact label={t('pair.facts.account')}>{account ?? t('pair.facts.none')}</Fact>
}

const bytesOf = (base64: string): Uint8Array =>
  Uint8Array.from(atob(base64), (char) => char.charCodeAt(0))

/** The fingerprint of the key `read` gives, empty until it is worked out or when there is none. */
function useFingerprint(from: string | null, read: (from: string) => Uint8Array | null): string {
  const [known, setKnown] = useState({ from, text: '' })
  useEffect(() => {
    let live = true
    const work = async (): Promise<void> => {
      const key = from === null ? null : read(from)
      const text = key ? await keyFingerprint(key) : ''
      if (live) setKnown({ from, text })
    }
    // Without one, its line says so or stays away.
    work().catch(() => {})
    return () => {
      live = false
    }
  }, [from, read])
  return known.from === from ? known.text : ''
}

const linkKey = (link: string): Uint8Array | null => parsePairingLink(link)?.hostKey ?? null

/** The fingerprint of the computer `link` pairs with, for this computer's own pairing window. */
export function LinkFingerprint({ link }: { link: string | null }) {
  const { t } = useTranslation('yuyu')
  const fingerprint = useFingerprint(link, linkKey)
  if (!fingerprint) return null
  return (
    <div className="kettu-sd__stack self-stretch">
      <dl className="kettu-sd__facts">
        <Fact label={t('pair.facts.fingerprint')} mono>
          {fingerprint}
        </Fact>
      </dl>
      <p className="kettu-sd__hint">{t('pair.window.compareKey')}</p>
    </div>
  )
}

function ComputerFacts({ host }: { host: DiscoveredHost }) {
  const { t } = useTranslation(['settings', 'yuyu'])
  const fingerprint = useFingerprint(host.publicKey, bytesOf)
  return (
    <>
      <Fact label={t('yuyu:pair.facts.computer')} tag="unverified">
        <Given text={host.name} />
      </Fact>
      <Fact label={t('yuyu:pair.facts.system')}>{platformName(host.platform)}</Fact>
      <Fact label={t('yuyu:pair.facts.relay')} tag={host.ownRelay ? 'unverified' : undefined}>
        {computerRelay(t, host)}
      </Fact>
      <Fact
        label={t('yuyu:pair.facts.fingerprint')}
        tag={fingerprint ? undefined : 'unverified'}
        mono
      >
        {fingerprint}
      </Fact>
    </>
  )
}

function computerRelay(
  t: ReturnType<typeof useTranslation<['settings', 'yuyu']>>['t'],
  host: DiscoveredHost,
): string {
  if (!host.ownRelay) return t('hosts.via.officialRelay')
  const origin = relayOrigin(host.ownRelay) ?? host.ownRelay
  return t('hosts.via.ownRelayAt', { host: shortened(URL.parse(origin)?.host ?? origin) })
}

/** Everything asked about together, each by its name and where it is. */
function Several({
  items,
}: {
  items: { key: string; mark?: ReactNode; name: string; line: string }[]
}) {
  const { t } = useTranslation('yuyu')
  return (
    <ul className="kettu-sd__machines">
      {items.map(({ key, mark, name, line }) => (
        <li key={key} className="kettu-sd__machine">
          <span className="kettu-sd__machine-line">
            {mark}
            <span className="kettu-sd__machine-text">
              <span className="ui-sg-label">
                <b className="k-name">
                  <Given text={name} />
                </b>
                <small>
                  <Given text={line} />
                </small>
              </span>
            </span>
            <Pill className="shrink-0">{t('pair.facts.unverified')}</Pill>
          </span>
        </li>
      ))}
    </ul>
  )
}

/** How long is left to answer. A timer is not read out as it runs. */
function Expires({ at }: { at: number }) {
  const { t } = useTranslation('settings')
  const now = useSeconds()
  return (
    <span role="timer" className="k-num">
      {t('remote.pair.expiresIn', { time: countdown(at - now) })}
    </span>
  )
}

function QuestionFooter({
  agree,
  ready,
  onAgree,
  onDecline,
}: {
  agree: string
  ready: boolean
  onAgree: () => void
  onDecline: () => void
}) {
  const { t } = useTranslation('common')
  const shownAt = useRef(0)
  useEffect(() => {
    shownAt.current = performance.now()
  }, [])
  const press = (event: MouseEvent): void => {
    if (event.timeStamp - shownAt.current >= SETTLE_MS) onAgree()
  }
  return (
    <>
      <SetButton variant="ghost" onClick={onDecline}>
        {t('actions.cancel')}
      </SetButton>
      <SetButton variant="primary" disabled={!ready} onClick={press}>
        {agree}
      </SetButton>
    </>
  )
}

const SAYS = {
  code: 'code',
  link: 'link',
  relay: 'relay',
  ssh: 'ssh',
  wsl: 'wsl',
  computers: 'link',
} as const

/** Main's question before it does anything: whether to go ahead with what `about` says. */
export function PairQuestionStep({
  asked,
  about,
  onAgree,
  onDecline,
}: {
  /** Null until main asks, right after the dialog opened. */
  asked: PairQuestion | null
  about: QuestionAbout
  onAgree: () => void
  onDecline: () => void
}) {
  const { t } = useTranslation(['settings', 'yuyu'])
  if (asked && 'reason' in asked) {
    return <ReapprovalStep asked={asked} onAgree={onAgree} onDecline={onDecline} />
  }
  const says = SAYS[about.kind]
  const count =
    about.kind === 'ssh'
      ? about.machines.length
      : about.kind === 'computers'
        ? about.hosts.length
        : 1
  const title =
    count > 1 && (says === 'ssh' || says === 'link')
      ? t(`yuyu:pair.ask.${says}.titleMany`, { count })
      : t(`yuyu:pair.ask.${says}.title`)
  const account = asked?.accountLabel ?? null
  const accountFact = <AccountFact account={account} />
  return (
    <Step
      title={title}
      lead={t(`yuyu:pair.ask.${says}.body`)}
      start={asked && <Expires at={asked.expiresAt} />}
      actions={
        <QuestionFooter
          agree={t(`yuyu:pair.ask.${says}.agree`)}
          ready={asked !== null}
          onAgree={onAgree}
          onDecline={onDecline}
        />
      }
    >
      {about.kind === 'link' || about.kind === 'relay' ? (
        <>
          <dl className="kettu-sd__facts">
            <LinkFacts
              target={about.target}
              name={about.kind === 'relay' ? about.name : undefined}
            />
            {accountFact}
          </dl>
          <p className="kettu-sd__hint">
            <span className="block">{t('yuyu:pair.ask.compareKey')}</span>
            {account && <span className="block">{t('yuyu:pair.ask.signsIn')}</span>}
          </p>
        </>
      ) : about.kind === 'computers' ? (
        <>
          {count > 1 && (
            <Several
              items={about.hosts.map((host) => ({
                key: host.relayId,
                mark: <DeviceTile icon={<HostIcon platform={host.platform} />} />,
                name: host.name,
                line: `${platformName(host.platform)} · ${computerRelay(t, host)}`,
              }))}
            />
          )}
          <dl className="kettu-sd__facts">
            {count === 1 && <ComputerFacts host={about.hosts[0]!} />}
            {accountFact}
          </dl>
        </>
      ) : about.kind === 'wsl' ? (
        <>
          <dl className="kettu-sd__facts">
            <Fact label={t('yuyu:pair.ask.wsl.distro')} tag="unverified" mono>
              <Given text={about.distro} />
            </Fact>
            {accountFact}
          </dl>
          {account && <p className="kettu-sd__hint">{t('yuyu:pair.ask.signsIn')}</p>}
        </>
      ) : about.kind === 'ssh' ? (
        <>
          {count > 1 && (
            <Several
              items={about.machines.map(({ name, address }) => ({
                key: name,
                name,
                line: address,
              }))}
            />
          )}
          <dl className="kettu-sd__facts">
            {count === 1 && (
              <Fact label={t('yuyu:pair.facts.address')} tag="unverified" mono>
                <Given text={about.machines[0]!.address} />
              </Fact>
            )}
            {accountFact}
          </dl>
          {account && <p className="kettu-sd__hint">{t('yuyu:pair.ask.signsIn')}</p>}
        </>
      ) : null}
    </Step>
  )
}

/**
 * Whether a computer signs in to the account again, after it was removed there or its request
 * lapsed. Its key answered for itself, so the fingerprint is verified; its name is not.
 */
function ReapprovalStep({
  asked,
  onAgree,
  onDecline,
}: {
  asked: HostReapproval
  onAgree: () => void
  onDecline: () => void
}) {
  const { t } = useTranslation('yuyu')
  return (
    <Step
      title={t('pair.ask.again.title')}
      lead={
        <>
          <span className="block">
            {t(
              asked.reason === 'request_revoked'
                ? 'pair.ask.again.removed'
                : 'pair.ask.again.expired',
            )}
          </span>
          <span className="block">{t('pair.ask.again.effect')}</span>
        </>
      }
      start={<Expires at={asked.expiresAt} />}
      actions={
        <QuestionFooter
          agree={t('pair.ask.again.agree')}
          ready
          onAgree={onAgree}
          onDecline={onDecline}
        />
      }
    >
      <dl className="kettu-sd__facts">
        <Fact label={t('pair.facts.computer')} tag="unverified">
          <Given text={asked.hostName} />
        </Fact>
        <Fact label={t('pair.facts.fingerprint')} tag="verified" mono>
          {fingerprintText(asked.hostFingerprint)}
        </Fact>
        <AccountFact account={asked.accountLabel} />
      </dl>
      {asked.paired && <p className="kettu-sd__hint">{t('pair.ask.again.paired')}</p>}
    </Step>
  )
}

/**
 * Nobody answered in time, which counts as a no. `onAgain` asks again; leaving goes back to what
 * the dialog showed before with `onBack`, and otherwise closes it.
 */
export function PairExpiredStep({
  onAgain,
  onBack,
  onClose,
}: {
  onAgain?: () => void
  onBack?: () => void
  onClose?: () => void
}) {
  const { t } = useTranslation(['settings', 'yuyu', 'common'])
  return (
    <Step
      title={t('yuyu:pair.expired.title')}
      lead={
        <span role="alert">
          {t('yuyu:pair.expired.body', { seconds: PAIRING_CONFIRM_TIMEOUT_MS / 1000 })}
        </span>
      }
      actions={
        <>
          <SetButton variant="ghost" onClick={onBack ?? onClose}>
            {t(onBack ? 'hosts.account.back' : 'common:actions.close')}
          </SetButton>
          {onAgain && (
            <SetButton variant="primary" onClick={onAgain}>
              {t('yuyu:pair.expired.again')}
            </SetButton>
          )}
        </>
      }
    />
  )
}

/** Where to look after a failure that may have left a sign-in or a pairing behind. */
function FailureHelp({ reason }: { reason: HostPairingFailure }) {
  const { t } = useTranslation(['settings', 'yuyu'])
  const status = useAccountStore((s) => s.status)
  if (reason !== 'unconfirmed' && reason !== 'conflict' && reason !== 'device_limit') return null
  return (
    <>
      {reason === 'unconfirmed' && (
        <>
          <p className="kettu-sd__text">{t('yuyu:pair.failed.checkAccount')}</p>
          <p className="kettu-sd__text">
            <Trans
              t={t}
              i18nKey="yuyu:pair.failed.checkThere"
              components={{ code: <code className="k-code" /> }}
            />
          </p>
        </>
      )}
      {status?.state === 'signed-in' && (
        <div>
          <LinkButton
            href={`${status.manageUrl}devices/`}
            icon={<Icon icon={ArrowUpRight01Icon} size={14} />}
          >
            {t('account.devices.manage')}
          </LinkButton>
        </div>
      )}
    </>
  )
}

/** Why one of those failed and where to look after it, under another dialog's fields. */
export function OwnFailureText({ reason }: { reason: OwnFailure }) {
  const { t } = useTranslation('yuyu')
  return (
    <div role="alert" className="kettu-sd__stack">
      <p className="kettu-sd__error">
        {reason === 'relay_not_allowed' ? relayNotAllowed() : t(`pair.failed.${reason}`)}
      </p>
      <FailureHelp reason={reason} />
    </div>
  )
}

/** Failures the same link may get past, rather than a new one. */
const AGAIN: ReadonlySet<HostPairingFailure> = new Set(['unreachable', 'device_limit'])

/** Every step of adding by a link or a code but the form and the computer added. */
export function LinkAddingStep({
  adding,
  name,
  onClose,
}: {
  adding: LinkAdding
  /** The known computer a new link is for. */
  name?: string
  onClose: () => void
}) {
  const { t } = useTranslation(['settings', 'yuyu', 'common'])
  const { step } = adding
  const cancel = (
    <SetButton variant="ghost" onClick={() => adding.back()}>
      {t('common:actions.cancel')}
    </SetButton>
  )
  const waiting = (text: string): ReactNode => (
    <span role="status" className="kettu-sd__status">
      <WaitDots className="size-3" />
      {text}
    </span>
  )
  const facts = (target: LinkTarget): ReactNode => (
    <dl className="kettu-sd__facts">
      <LinkFacts target={target} name={name} />
    </dl>
  )
  switch (step.kind) {
    case 'form':
    case 'added':
      return null
    case 'asking':
      return (
        <PairQuestionStep
          key={step.asked.approvalId}
          asked={step.asked}
          about={
            step.target === null
              ? { kind: 'code' }
              : name === undefined
                ? { kind: 'link', target: step.target }
                : { kind: 'relay', target: step.target, name }
          }
          onAgree={adding.agree}
          onDecline={adding.decline}
        />
      )
    case 'looking_up':
      return (
        <Step
          key={step.kind}
          title={t('yuyu:pair.looking.title')}
          lead={t('yuyu:pair.looking.body')}
          start={waiting(t('yuyu:pair.looking.title'))}
          actions={cancel}
        />
      )
    case 'connecting':
    case 'signing_in': {
      const says = step.kind === 'connecting' ? 'connecting' : 'signingIn'
      return (
        <Step
          key={step.kind}
          title={t(`yuyu:pair.${says}.title`)}
          lead={t(`yuyu:pair.${says}.body`)}
          start={waiting(t(`yuyu:pair.${says}.title`))}
          actions={cancel}
        >
          {facts(step.target)}
        </Step>
      )
    }
    case 'comparing':
      return (
        <Step
          key={step.kind}
          title={step.code ? t('yuyu:pair.compare.title') : t('hosts.add.confirmTitle')}
          lead={t(step.code ? 'yuyu:pair.compare.body' : 'yuyu:pair.compare.noCode')}
          start={waiting(t('yuyu:pair.compare.waiting'))}
          actions={cancel}
        >
          {step.code && <PairCode code={step.code} />}
        </Step>
      )
    case 'expired':
      return <PairExpiredStep key={step.kind} onAgain={adding.again} onBack={() => adding.back()} />
    case 'failed': {
      const { reason } = step
      return (
        <Step
          key={step.kind}
          title={t(name === undefined ? 'yuyu:pair.failed.title' : 'yuyu:pair.failed.relayTitle')}
          lead={
            <span role="alert">
              {reason === 'relay_not_allowed'
                ? relayNotAllowed()
                : reason === 'unreachable' || isOwnFailure(reason)
                  ? t(`yuyu:pair.failed.${reason}`)
                  : t(`hosts.add.${reason}`, { name: markHidden(name ?? '') })}
            </span>
          }
          actions={
            <>
              <SetButton variant="ghost" onClick={onClose}>
                {t('common:actions.close')}
              </SetButton>
              {AGAIN.has(reason) ? (
                <SetButton variant="primary" onClick={adding.again}>
                  {t('yuyu:pair.failed.again')}
                </SetButton>
              ) : (
                <SetButton variant="primary" onClick={() => adding.back(true)}>
                  {t('hosts.add.newLink')}
                </SetButton>
              )}
            </>
          }
        >
          <FailureHelp reason={reason} />
          {facts(step.target)}
        </Step>
      )
    }
  }
}
