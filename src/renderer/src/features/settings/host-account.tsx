// Pairing with the account's other computers: the list in Settings › Computers and the dialog
// that compares the 6-digit code both screens show.

import { useEffect, useRef, useState, type RefObject } from 'react'
import { RefreshIcon, Tick02Icon } from '@hugeicons/core-free-icons'
import { useTranslation } from 'react-i18next'
import {
  groupCodeOf,
  newPairGroup,
  type AccountComputer,
  type DiscoveredHost,
  type DiscoveredHosts,
  type PairTranscript,
} from '@shared/remote/discovery'
import { markHidden } from '@shared/hidden-text'
import type { HostPairingFailure, HostStatus } from '@shared/remote/hosts'
import type { Adding, Approval, PairProgress } from '@shared/yuyu/pair-approvals'
import { pairFailure, type PairFailure } from '@shared/yuyu/pair-link'
import { Icon } from '@renderer/components/affect/app-shell'
import { useRefresh } from '@renderer/components/refresh'
import { Dialog } from '@renderer/components/ui/dialog'
import { WaitDots } from '@renderer/features/session/turn-dots'
import { mediumAgo } from '@renderer/lib/format'
import { useNow } from '@renderer/lib/use-now'
import { signIn } from '@renderer/stores/account'
import { relayOrigin } from '@shared/remote/relay'
import { useSettingsStore } from '@renderer/stores/settings'
import { connectTo, loadDiscovered, useHostsStore } from '@renderer/stores/hosts'
import { approvals } from '@renderer/stores/pair-approvals'
import { Pill, SetButton } from './controls'
import { Added } from './host-added'
import { HostAccessChoice } from './two-way-pairing'
import { useHostAccess } from './use-two-way-pairing'
import { platformName } from './host-text'
import { closeRequest } from './pair-close'
import { isOwnFailure } from './pair-failure'
import { OwnFailureText, PairExpiredStep, PairQuestionStep } from './pair-steps'
import { relayHostName, relayNotAllowed } from './relay-text'
import { DeviceTile, HostIcon } from './remote-parts'
import { useOwnDiscoveryBlocked, useRereadDiscovered } from './use-discovered'
import { EmptyRow, ItemLine, PendingItemRow, RowLine, RowText, Thing } from './rows'
import {
  SettingsDialogBody,
  SettingsDialogContent,
  SettingsDialogFooter,
  SettingsDialogHeader,
} from './settings-dialog'

/** One of the account's hosts in Settings › Computers, with one-click Connect at its end. */
export function AccountHostRow({ host }: { host: DiscoveredHost }) {
  const { t } = useTranslation('settings')
  const ownRelays = useSettingsStore((s) => s.settings.remote.ownRelays)
  const ownLabel = (() => {
    if (!host.ownRelay) return null
    const origin = relayOrigin(host.ownRelay) ?? host.ownRelay
    const matched = ownRelays.find((entry) => (relayOrigin(entry.url) ?? entry.url) === origin)
    return matched?.name?.trim()
      ? `${matched.name.trim()} (${relayHostName(host.ownRelay)})`
      : relayHostName(host.ownRelay)
  })()
  return (
    <div className="ui-sg-row">
      <Thing
        mark={<DeviceTile icon={<HostIcon platform={host.platform} />} />}
        name={
          <>
            <span className="k-name">{markHidden(host.name)}</span>
            <Pill tone="success">{t('hosts.account.available')}</Pill>
            {host.ownRelay && <Pill>{t('remote.relay.combo.selfHostedBadge')}</Pill>}
          </>
        }
      >
        <ItemLine>
          {[
            platformName(host.platform),
            ownLabel
              ? t('hosts.account.discoveredViaOwn', { relay: ownLabel })
              : t('hosts.account.discoveredViaOfficial'),
          ]
            .filter(Boolean)
            .join(' \u00b7 ')}
        </ItemLine>
      </Thing>
      <span className="ui-sg-control">
        <SetButton
          variant="primary"
          size="sm"
          aria-label={t('hosts.account.connectTo', { name: markHidden(host.name) })}
          onClick={() => connectTo(host)}
        >
          {t('hosts.account.connect')}
        </SetButton>
      </span>
    </div>
  )
}

/**
 * One of the account's computers that cannot be connected from here now, and why: added already,
 * added but signed in to another account now, remote access off there, or offline since it was
 * last seen.
 */
export function AccountComputerRow({ computer }: { computer: AccountComputer }) {
  const { t } = useTranslation('settings')
  const now = useNow()
  const system = computer.platform ? platformName(computer.platform) : null
  const hint = computer.otherAccount
    ? t('hosts.account.computer.addedOtherAccountHint')
    : computer.state === 'remote_off'
      ? t('hosts.account.computer.remoteOffHint')
      : null
  const line =
    computer.state === 'offline' && computer.lastSeenAt !== undefined
      ? [system, t('hosts.account.computer.lastSeen', { ago: mediumAgo(computer.lastSeenAt, now) })]
          .filter(Boolean)
          .join(' · ')
      : system
  const end = computer.otherAccount ? (
    <Pill tone="warning">{t('hosts.account.computer.addedOtherAccount')}</Pill>
  ) : computer.state === 'added' ? (
    <Pill tone="success">{t('hosts.account.computer.added')}</Pill>
  ) : computer.state === 'remote_off' ? (
    <Pill tone="warning">{t('hosts.account.computer.remoteOff')}</Pill>
  ) : (
    <Pill>{t('hosts.state.offline')}</Pill>
  )
  return (
    <div className="ui-sg-row">
      <Thing
        mark={<DeviceTile icon={<HostIcon platform={computer.platform} />} />}
        name={<span className="k-name">{markHidden(computer.name)}</span>}
      >
        {hint ? <small data-wrap="">{hint}</small> : line && <ItemLine>{line}</ItemLine>}
      </Thing>
      <span className="ui-sg-control">{end}</span>
    </div>
  )
}

/** In place of the account's hosts: loading, none yet, signed out, or the relay out of reach. */
export function AccountHostsState({ discovered }: { discovered: DiscoveredHosts | null }) {
  const { t } = useTranslation('settings')
  const refresh = useRefresh()
  const blocked = useOwnDiscoveryBlocked()
  if (discovered === null) {
    return <PendingItemRow nameWidth={132} detailWidth={64} />
  }
  if (discovered.state === 'signed_out') {
    if (blocked) return <EmptyRow title={relayNotAllowed()} />
    return (
      <RowLine
        text={
          <RowText
            name={t('hosts.account.signedOut.title')}
            description={t('hosts.account.signedOut.body')}
          />
        }
      >
        <SetButton onClick={() => void signIn()}>{t('account.signIn')}</SetButton>
      </RowLine>
    )
  }
  if (discovered.state === 'unavailable') {
    return (
      <RowLine
        text={
          <RowText
            name={t('hosts.account.unavailable.title')}
            description={t('hosts.account.unavailable.body')}
          />
        }
      >
        <SetButton
          disabled={refresh.phase === 'turning'}
          icon={
            refresh.phase === 'turning' ? (
              <WaitDots className="size-3 text-current" />
            ) : (
              <Icon icon={RefreshIcon} size={14} />
            )
          }
          onClick={() => void refresh.run(loadDiscovered)}
        >
          {t('hosts.add.retry')}
        </SetButton>
      </RowLine>
    )
  }
  return <EmptyRow title={t('hosts.account.empty.title')} hint={t('hosts.account.empty.body')} />
}

/** The account group's heading actions: refresh button and the pairing dialog Connect opens. */
export function AccountHostsActions({ signedOut }: { signedOut: boolean }) {
  const { t } = useTranslation('settings')
  const refresh = useRefresh()
  const listed = useHostsStore((s) => (s.discovered?.state === 'ok' ? s.discovered.hosts : null))
  const refreshing = refresh.phase === 'turning'
  // Drawn only while Settings shows the list.
  useRereadDiscovered()
  return (
    <>
      {listed && listed.length > 1 && (
        <SetButton
          size="sm"
          aria-label={t('hosts.account.connectAllLabel', { count: listed.length })}
          onClick={() => connectTo(listed)}
        >
          {t('hosts.account.connectAll')}
        </SetButton>
      )}
      {!signedOut && (
        <SetButton
          size="sm"
          disabled={refreshing}
          icon={
            refreshing ? (
              <WaitDots className="size-3 text-current" />
            ) : (
              <Icon icon={refresh.phase === 'done' ? Tick02Icon : RefreshIcon} size={13} />
            )
          }
          onClick={() => void refresh.run(loadDiscovered)}
        >
          {refreshing ? t('hosts.account.refreshing') : t('hosts.account.refresh')}
        </SetButton>
      )}
      <ConnectHostDialog />
    </>
  )
}

/** The pairing dialog for the host Connect was chosen for in Settings › Hosts. */
function ConnectHostDialog() {
  const host = useHostsStore((s) => s.connecting)
  const active = useRef(false)
  // The dialog itself takes focus, so no button shows a ring nor is pressed by a stray Enter.
  const popup = useRef<HTMLDivElement>(null)
  // The host stays shown while the dialog closes; each opening starts afresh.
  const [shown, setShown] = useState(host)
  const [round, setRound] = useState(0)
  if (host !== null && host !== shown) {
    setShown(host)
    setRound((n) => n + 1)
  }
  return (
    <Dialog
      protected
      surface="sign-in"
      open={host !== null}
      onOpenChange={(next, details) => {
        if (next || closeRequest(active.current, details.reason) === 'stay') return
        connectTo(null)
      }}
    >
      <SettingsDialogContent ref={popup} initialFocus={popup} className="sm:max-w-110">
        {Array.isArray(shown) ? (
          <AccountPairAllFlow
            key={round}
            hosts={shown}
            open={host !== null}
            activeRef={active}
            onDone={() => connectTo(null)}
          />
        ) : (
          shown && (
            <AccountPairFlow
              key={round}
              host={shown}
              open={host !== null}
              activeRef={active}
              onDone={() => connectTo(null)}
            />
          )
        )}
      </SettingsDialogContent>
    </Dialog>
  )
}

/** Why pairing with one of the account's hosts added nothing. */
type AccountPairFailure = PairFailure | 'unavailable'

type AccountPairStep =
  | { kind: 'connecting' }
  | { kind: 'compare'; code: string; matched: boolean }
  | { kind: 'added'; host: HostStatus; updated?: true; discoveredAccount?: string }
  | { kind: 'failed'; reason: AccountPairFailure }

/** Failures worth trying again at once, rather than after something changes. */
const RETRY: ReadonlySet<AccountPairFailure> = new Set([
  'void',
  'unreachable',
  'busy',
  'host_offline',
])

/** Failures the account's hosts word apart from a pasted link's. */
const OWN_TEXT: ReadonlySet<AccountPairFailure> = new Set(['void', 'rejected', 'unreachable'])

/**
 * Pairing with one of the account's hosts, inside a dialog: main's question whether to, connecting,
 * then the code both screens show, which this computer's user says matches, then waiting for Add on
 * the host, and how it went. Leaving it ends a pairing the host has not added.
 */
export function AccountPairFlow({
  host,
  open,
  activeRef,
  onDone,
  onBack,
}: {
  host: DiscoveredHost
  open: boolean
  /** Whether a pairing is under way, so a click outside the dialog keeps it. */
  activeRef: RefObject<boolean>
  /** The dialog closes, on the host added if any. */
  onDone: (added: HostStatus | null) => void
  /** Back to where Connect was, as in Add host; the dialog closes without it. */
  onBack?: () => void
}) {
  const { t } = useTranslation(['settings', 'common'])
  const [approval, setApproval] = useState<Approval | null>(null)
  const [step, setStep] = useState<AccountPairStep>({ kind: 'connecting' })
  const adding = useRef<Adding | null>(null)
  const pairing = useRef<number | null>(null)
  const name = markHidden(host.name)

  const take = (state: PairProgress, pairId: number): void => {
    pairing.current = state.state === 'added' || state.state === 'failed' ? null : pairId
    if (state.state === 'compare') {
      setStep({ kind: 'compare', code: state.code, matched: state.matched })
    } else if (state.state === 'added') {
      setStep({
        kind: 'added',
        host: state.host,
        updated: state.updated,
        discoveredAccount: state.discoveredAccount,
      })
    } else if (state.state === 'failed') {
      setStep({ kind: 'failed', reason: pairFailure(state.reason) })
    } else if (state.state === 'confirm') {
      setStep((now) => (now.kind === 'compare' ? { ...now, matched: true } : now))
    }
  }

  /** The dialog closed: the question is answered no and the pairing ends. */
  const abandon = (): void => {
    adding.current?.close()
    pairing.current = null
  }

  const pair = (): void => {
    abandon()
    const started = approvals.begin('discovery', setApproval)
    adding.current = started
    started
      .pair(host.relayId, () => window.kettu.hosts.pairDiscovered(host.relayId, {}), take)
      .then(
        (refused) => {
          // A host no longer listed is as gone as one off the relay.
          const reason = refused === 'unavailable' ? 'unavailable' : 'host_offline'
          if (refused) setStep({ kind: 'failed', reason })
        },
        () => setStep({ kind: 'failed', reason: 'unreachable' }),
      )
  }

  useEffect(() => {
    if (!open) return
    pair()
    return abandon
    // One pairing for each opening; the handlers reach only refs and state setters.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open])

  const active = step.kind === 'connecting' || step.kind === 'compare'
  useEffect(() => {
    activeRef.current = active
    return () => {
      activeRef.current = false
    }
  }, [active, activeRef])

  const retry = (): void => {
    setApproval(null)
    setStep({ kind: 'connecting' })
    pair()
  }

  const match = (): void => {
    const pairId = pairing.current
    if (pairId === null || step.kind !== 'compare') return
    setStep({ ...step, matched: true })
    // A separate request on the paired channel asks both owners about two-way access.
    window.kettu.hosts.matchPairing(pairId, true, false).catch(() => {
      if (pairing.current === pairId) setStep({ kind: 'failed', reason: 'unreachable' })
    })
  }

  const cancel = (): void => {
    const pairId = pairing.current
    if (pairId !== null) void window.kettu.hosts.matchPairing(pairId, false).catch(() => {})
    abandon()
    if (onBack) onBack()
    else onDone(null)
  }

  const leave = onBack ?? (() => onDone(null))
  if (step.kind === 'connecting' && approval?.state !== 'agreed') {
    return approval?.state === 'expired' ? (
      <PairExpiredStep onAgain={retry} onClose={leave} />
    ) : (
      <PairQuestionStep
        asked={approval?.state === 'asking' ? approval.asked : null}
        about={{ kind: 'computers', hosts: [host] }}
        onAgree={() => adding.current?.agree()}
        onDecline={cancel}
      />
    )
  }
  if (step.kind === 'added') {
    return (
      <Added
        host={step.host}
        updated={step.updated}
        discoveredAccount={step.discoveredAccount}
        title={t('hosts.account.pair.title', { name })}
        onDone={() => onDone(step.host)}
      />
    )
  }

  const isHeadless = host.kind === 'daemon' || host.platform === 'linux'
  const failure = step.kind === 'failed' ? step.reason : null
  const code = step.kind === 'compare' ? step.code : null
  const matched = step.kind === 'compare' && step.matched
  const status =
    step.kind === 'connecting'
      ? t('hosts.account.pair.connecting', { name })
      : matched
        ? t('hosts.account.pair.waiting', { name })
        : null
  return (
    <>
      <SettingsDialogHeader title={t('hosts.account.pair.title', { name })} />
      <SettingsDialogBody>
        {failure && isOwnFailure(failure) ? (
          <OwnFailureText reason={failure} />
        ) : failure ? (
          <p role="alert" className="kettu-sd__error" data-selectable="">
            {failure === 'unavailable'
              ? t('hosts.keyFailed')
              : OWN_TEXT.has(failure)
                ? t(`hosts.account.failed.${failure as 'void' | 'rejected' | 'unreachable'}`, {
                    name,
                  })
                : t(`hosts.add.${failure}`)}
          </p>
        ) : (
          <>
            <PairCode code={code} />
            <div className="kettu-sd__pair-text">
              {step.kind === 'connecting' ? (
                <p>{t('hosts.account.pair.intro', { name })}</p>
              ) : matched ? (
                <>
                  <p>{t('hosts.account.pair.matched', { name })}</p>
                  {isHeadless && (
                    <p className="kettu-sd__hint">{t('hosts.account.pair.daemonHint')}</p>
                  )}
                </>
              ) : (
                <>
                  <p>{t('hosts.account.pair.check', { name })}</p>
                  <p className="kettu-sd__hint">{t('hosts.account.pair.differs')}</p>
                  {isHeadless && (
                    <p className="kettu-sd__hint">{t('hosts.account.pair.daemonHint')}</p>
                  )}
                </>
              )}
            </div>
          </>
        )}
      </SettingsDialogBody>
      <SettingsDialogFooter
        start={
          status && (
            <span role="status" className="kettu-sd__status">
              <WaitDots className="size-3" />
              {status}
            </span>
          )
        }
      >
        {failure ? (
          <>
            <SetButton size="md" variant="ghost" onClick={leave}>
              {onBack ? t('hosts.account.back') : t('common:actions.close')}
            </SetButton>
            {RETRY.has(failure) && (
              <SetButton size="md" variant="primary" onClick={retry}>
                {t('hosts.add.retry')}
              </SetButton>
            )}
          </>
        ) : (
          <>
            <SetButton size="md" variant="ghost" onClick={cancel}>
              {t('common:actions.cancel')}
            </SetButton>
            {!matched && (
              <SetButton size="md" variant="primary" disabled={code === null} onClick={match}>
                {t('hosts.account.pair.match')}
              </SetButton>
            )}
          </>
        )}
      </SettingsDialogFooter>
    </>
  )
}

/** One computer of a batch connected to under one code. */
interface BatchHost {
  host: DiscoveredHost
  pairId: number | null
  step: AccountPairStep
  transcript: PairTranscript | null
}

/**
 * Connecting to several of the account's hosts at once, after one question about them all: every
 * exchange starts together, under one batch, and both the batch's code and each computer's own
 * show. Codes match under the batch's code confirms every computer still waiting; each computer's
 * own button confirms only it, for one asked on its own window or by a device that cannot use them
 * all.
 */
export function AccountPairAllFlow({
  hosts,
  open,
  activeRef,
  onDone,
  onBack,
}: {
  hosts: DiscoveredHost[]
  open: boolean
  activeRef: RefObject<boolean>
  onDone: (added: HostStatus | null) => void
  onBack?: () => void
}) {
  const { t } = useTranslation(['settings', 'common'])
  const [requesting, setRequesting] = useState(false)
  const [batch, setBatch] = useState<BatchHost[]>(() =>
    hosts.map((host) => ({ host, pairId: null, step: { kind: 'connecting' }, transcript: null })),
  )
  const [group] = useState(() => newPairGroup(hosts.map((host) => host.relayId)))
  const [code, setCode] = useState<string | null>(null)
  const [approval, setApproval] = useState<Approval | null>(null)
  const adding = useRef<Adding | null>(null)

  const update = (relayId: string, state: PairProgress, named?: number): void =>
    setBatch((now) =>
      now.map((was) => {
        if (was.host.relayId !== relayId) return was
        const entry = { ...was, pairId: named ?? was.pairId }
        if (state.state === 'compare') {
          return {
            ...entry,
            step: { kind: 'compare', code: state.code, matched: state.matched },
            transcript: state.transcript ?? entry.transcript,
          }
        }
        if (state.state === 'added') {
          return {
            ...entry,
            pairId: null,
            step: {
              kind: 'added',
              host: state.host,
              updated: state.updated,
              discoveredAccount: state.discoveredAccount,
            },
          }
        }
        if (state.state === 'failed') {
          const reason = pairFailure(state.reason)
          return { ...entry, pairId: null, step: { kind: 'failed', reason } }
        }
        if (state.state === 'confirm' && entry.step.kind === 'compare') {
          return { ...entry, step: { ...entry.step, matched: true } }
        }
        return entry
      }),
    )

  useEffect(() => {
    if (!open) return
    const begun = approvals.begin('discovery', setApproval)
    adding.current = begun
    for (const { relayId } of hosts) {
      begun
        .pair(
          relayId,
          () => window.kettu.hosts.pairDiscovered(relayId, { group }),
          (state, pairId) => update(relayId, state, pairId),
        )
        .then(
          (refused) => {
            const reason = refused === 'unavailable' ? 'unavailable' : 'host_offline'
            if (refused) update(relayId, { state: 'failed', reason: reason as HostPairingFailure })
          },
          () => update(relayId, { state: 'failed', reason: 'unreachable' }),
        )
    }
    return () => begun.close()
    // One batch for each opening; the handlers reach only refs and state setters.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open])

  // The batch's code once every computer's exchange is known; a computer that failed voids it.
  const transcripts = batch.every(
    (entry) => entry.transcript !== null && entry.step.kind !== 'failed',
  )
    ? new Map(batch.map((entry) => [entry.host.relayId, entry.transcript!]))
    : null
  const transcriptKey = transcripts ? JSON.stringify([...transcripts]) : ''
  useEffect(() => {
    if (!transcripts) return
    let live = true
    void groupCodeOf(group.hosts, transcripts).then((worked) => {
      if (live) setCode(worked)
    })
    return () => {
      live = false
    }
    // The transcripts are read again only when one of them changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [transcriptKey, group])
  const shownCode = transcripts ? code : null

  const waiting = batch.filter((entry) => entry.step.kind === 'compare' && !entry.step.matched)
  const active = batch.some(
    (entry) => entry.step.kind === 'connecting' || entry.step.kind === 'compare',
  )
  useEffect(() => {
    activeRef.current = active
    return () => {
      activeRef.current = false
    }
  }, [active, activeRef])

  const matchOne = (entry: BatchHost): void => {
    const { pairId, step } = entry
    if (pairId === null || step.kind !== 'compare' || step.matched) return
    update(entry.host.relayId, { state: 'compare', code: step.code, matched: true })
    // A separate request on the paired channel asks both owners about two-way access.
    window.kettu.hosts.matchPairing(pairId, true, false).catch(() => {
      update(entry.host.relayId, { state: 'failed', reason: 'unreachable' })
    })
  }
  const matchAll = (): void => {
    for (const entry of waiting) matchOne(entry)
  }
  const cancel = (): void => {
    for (const entry of batch) {
      if (entry.pairId !== null) void window.kettu.hosts.matchPairing(entry.pairId, false, false)
    }
    if (onBack) onBack()
    else onDone(null)
  }

  const connecting = batch.some((entry) => entry.step.kind === 'connecting')
  if (connecting && approval?.state !== 'agreed') {
    return approval?.state === 'expired' ? (
      <PairExpiredStep onAgain={() => connectTo([...hosts])} onClose={() => onDone(null)} />
    ) : (
      <PairQuestionStep
        asked={approval?.state === 'asking' ? approval.asked : null}
        about={{ kind: 'computers', hosts }}
        onAgree={() => adding.current?.agree()}
        onDecline={cancel}
      />
    )
  }

  const hasHeadless = hosts.some((host) => host.kind === 'daemon' || host.platform === 'linux')
  const added = batch.filter((entry) => entry.step.kind === 'added').length
  const status = connecting ? t('hosts.account.pair.connecting') : null
  return (
    <>
      <SettingsDialogHeader
        title={
          active
            ? t('hosts.account.pairAll.title', { count: hosts.length })
            : added === hosts.length
              ? t('hosts.account.pairAll.added', { count: added })
              : added === 0
                ? t('hosts.account.pairAll.none')
                : t('hosts.account.pairAll.partial', { added, count: hosts.length })
        }
      />
      <SettingsDialogBody>
        {active && (
          <>
            <PairCode code={shownCode} />
            <div className="kettu-sd__pair-text">
              <p>
                {shownCode === null
                  ? t('hosts.account.pairAll.intro')
                  : waiting.length === 0
                    ? t('hosts.account.pairAll.matched')
                    : t('hosts.account.pairAll.check')}
              </p>
              {shownCode !== null && hasHeadless && (
                <p className="kettu-sd__hint">{t('hosts.account.pair.daemonHint')}</p>
              )}
            </div>
          </>
        )}
        <section aria-labelledby={active ? 'pair-all-each' : undefined} className="kettu-sd__field">
          {active && (
            <h3 id="pair-all-each" className="kettu-sd__label">
              {t('hosts.account.pairAll.each')}
            </h3>
          )}
          <ul className="kettu-sd__list kettu-sd__account">
            {batch.map((entry) => (
              <BatchRow key={entry.host.relayId} entry={entry} onMatch={() => matchOne(entry)} />
            ))}
          </ul>
        </section>
        {!active &&
          batch.map(
            ({ step }) =>
              step.kind === 'added' &&
              !step.updated && (
                <BatchAccess
                  key={step.host.id}
                  host={step.host}
                  discoveredAccount={step.discoveredAccount}
                  requesting={requesting}
                  setRequesting={setRequesting}
                />
              ),
          )}
      </SettingsDialogBody>
      <SettingsDialogFooter
        start={
          status && (
            <span role="status" className="kettu-sd__status">
              <WaitDots className="size-3" />
              {status}
            </span>
          )
        }
      >
        {active ? (
          <>
            <SetButton size="md" variant="ghost" onClick={cancel}>
              {t('common:actions.cancel')}
            </SetButton>
            {waiting.length > 0 && (
              <SetButton
                size="md"
                variant="primary"
                disabled={shownCode === null}
                onClick={matchAll}
              >
                {t('hosts.account.pair.match')}
              </SetButton>
            )}
          </>
        ) : (
          <SetButton size="md" variant="primary" onClick={() => onDone(null)}>
            {t('hosts.add.done')}
          </SetButton>
        )}
      </SettingsDialogFooter>
    </>
  )
}

function BatchAccess({
  host,
  discoveredAccount,
  requesting,
  setRequesting,
}: {
  host: HostStatus
  discoveredAccount?: string
  requesting: boolean
  setRequesting: (value: boolean) => void
}) {
  const { t } = useTranslation('settings')
  const access = useHostAccess(host, false, discoveredAccount)
  if (!access.eligible) return null
  // Each computer's request sits in its own choice, so it is clear which one it asks.
  return (
    <HostAccessChoice
      access={access}
      disabled={requesting}
      action={
        <SetButton
          disabled={requesting || !access.ready}
          onClick={() => {
            setRequesting(true)
            void access.send().finally(() => setRequesting(false))
          }}
        >
          {t('hosts.twoWay.request')}
        </SetButton>
      }
    />
  )
}

/** One computer of a batch: its own code with its own Codes match, or how it went. */
function BatchRow({ entry, onMatch }: { entry: BatchHost; onMatch: () => void }) {
  const { t } = useTranslation(['settings', 'yuyu'])
  const { host, step } = entry
  const line =
    step.kind === 'compare'
      ? `${step.code.slice(0, 3)} ${step.code.slice(3)}`
      : step.kind === 'added'
        ? null
        : step.kind === 'failed'
          ? step.reason === 'relay_not_allowed'
            ? relayNotAllowed()
            : isOwnFailure(step.reason)
              ? t(`yuyu:pair.failed.short.${step.reason}`)
              : t(
                  `hosts.account.pairAll.failed.${OWN_TEXT.has(step.reason) ? (step.reason as 'void') : 'other'}`,
                )
          : t('hosts.account.pairAll.state.connecting')
  return (
    <li className="kettu-sd__row">
      <DeviceTile icon={<HostIcon platform={host.platform} />} />
      <span className="ui-sg-label">
        <b className="k-name">{markHidden(host.name)}</b>
        {line && (
          <small className={step.kind === 'compare' ? 'kettu-sd__each-code' : undefined}>
            {line}
          </small>
        )}
      </span>
      {step.kind === 'compare' && !step.matched ? (
        <SetButton
          aria-label={t('hosts.account.pair.title', { name: markHidden(host.name) })}
          onClick={onMatch}
        >
          {t('hosts.account.pair.match')}
        </SetButton>
      ) : step.kind === 'compare' ? (
        <Pill>{t('hosts.account.pairAll.state.matched')}</Pill>
      ) : step.kind === 'added' ? (
        <Pill tone="success">{t('hosts.account.pairAll.state.added')}</Pill>
      ) : step.kind === 'failed' ? (
        <Pill tone="warning">{t('hosts.account.pairAll.state.failed')}</Pill>
      ) : (
        <WaitDots className="size-3" />
      )}
    </li>
  )
}

/** The six-digit code both screens show, in two groups of three; TurnDots until it is known. */
export function PairCode({ code }: { code: string | null }) {
  const { t } = useTranslation('settings')
  if (code === null) {
    return (
      <div className="kettu-sd__code" data-pending="">
        <WaitDots className="size-3.5" />
      </div>
    )
  }
  return (
    <div
      role="img"
      aria-label={t('hosts.account.codeLabel', { code: [...code].join(' ') })}
      className="kettu-sd__code"
    >
      <span aria-hidden>{code.slice(0, 3)}</span>
      <span aria-hidden>{code.slice(3)}</span>
    </div>
  )
}
