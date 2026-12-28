// The state of Add host's SSH tab: the config's machines, the queue that adds the checked ones
// at most three at a time, and the form for a machine typed by hand.

import { useEffect, useRef, useState } from 'react'
import type { TFunction } from 'i18next'
import { useTranslation } from 'react-i18next'
import {
  normalizeSshAddressTarget,
  parseIdentityFile,
  parseSshPort,
  sshTargetProblem,
  type HostPairingFailure,
  type HostPairingState,
  type HostStatus,
  type SshAddress,
  type SshConfigHost,
  type SshConfigHosts,
  type SshStep,
} from '@shared/remote/hosts'
import type { Adding, PairQuestion } from '@shared/yuyu/pair-approvals'
import { errorMessage } from '@renderer/lib/host'
import { approvals } from '@renderer/stores/pair-approvals'

/** `user@hostname`, the port when it is not 22, and the jump hosts. */
export function machineLine(t: TFunction<'settings'>, host: SshConfigHost): string {
  const at = `${host.user}@${host.hostname}${host.port === 22 ? '' : `:${host.port}`}`
  return host.proxyJump ? `${at} · ${t('hosts.add.ssh.config.via', { jump: host.proxyJump })}` : at
}

/** The machines whose alias, user, host name or jump hosts hold what the filter says. */
export function matchMachines(hosts: SshConfigHost[], query: string): SshConfigHost[] {
  const words = query.trim().toLowerCase()
  if (!words) return hosts
  return hosts.filter((host) =>
    [host.alias, host.user, host.hostname, host.proxyJump ?? ''].some((text) =>
      text.toLowerCase().includes(words),
    ),
  )
}

/** Why Add host shows no host: what pairing said, or what kept it from starting. */
export type AddHostFailure = HostPairingFailure | 'self' | 'unavailable'

/** Adding one machine over SSH: the steps it went through, the last one the current one. */
export type SshAddStep =
  | { kind: 'enter' }
  | { kind: 'working'; steps: SshStep[] }
  | { kind: 'failed'; steps: SshStep[]; reason: AddHostFailure; detail: string | null }
  | { kind: 'added'; host: HostStatus }

/** A machine of the config once Add took it: waiting for a free place, then as one address. */
export type SshRun = { kind: 'waiting' } | Exclude<SshAddStep, { kind: 'enter' }>

/** How many of the checked machines are added at once; the rest wait. */
const AT_ONCE = 3

export const stepsOf = (step: SshAddStep | SshRun | undefined): SshStep[] =>
  step?.kind === 'working' || step?.kind === 'failed' ? step.steps : []

/** The step a pairing state names, without the state's own field. */
function sshStep(state: Extract<HostPairingState, { state: 'ssh' }>): SshStep {
  switch (state.step) {
    case 'installing':
      return { step: state.step, version: state.version }
    case 'updating':
      return { step: state.step, from: state.from, to: state.to }
    default:
      return { step: state.step }
  }
}

/** A machine typed by hand, as the form holds it. */
export interface SshDraft {
  address: string
  port: string
  signIn: 'agent' | 'key'
  keyFile: string
}

export const draftOf = (address?: SshAddress): SshDraft => ({
  address: address?.target ?? '',
  port: address?.sshPort === undefined ? '' : String(address.sshPort),
  signIn: address?.identityFile ? 'key' : 'agent',
  keyFile: address?.identityFile ?? '',
})

/** What is wrong with each field of the form, apart from being left empty. */
export function draftProblems(draft: SshDraft): {
  address: boolean
  /** The address is an `ssh://` or bracketed IPv6 one, and its port is what is wrong. */
  addressPort: boolean
  port: boolean
  key: boolean
} {
  const address = draft.address.trim() === '' ? null : sshTargetProblem(draft.address)
  const normalized = address === null ? normalizeSshAddressTarget(draft.address) : null
  const port = draft.port.trim()
  const key = draft.keyFile.trim()
  const duplicatePort = port !== '' && normalized?.sshPort !== undefined
  return {
    address: address !== null,
    addressPort: address === 'port',
    port:
      duplicatePort ||
      (port !== '' && (!/^\d+$/.test(port) || parseSshPort(Number(port)) === null)),
    key: draft.signIn === 'key' && key !== '' && parseIdentityFile(key) === null,
  }
}

/** The address the form gives, or null while a field is missing or wrong. */
export function draftAddress(draft: SshDraft): SshAddress | null {
  const normalized = normalizeSshAddressTarget(draft.address)
  const problems = draftProblems(draft)
  if (!normalized || problems.port || problems.key) return null
  const port = draft.port.trim()
  const key = draft.keyFile.trim()
  if (draft.signIn === 'key' && !key) return null
  const sshPort = port ? Number(port) : normalized.sshPort
  return {
    target: normalized.target,
    ...(sshPort !== undefined ? { sshPort } : {}),
    ...(draft.signIn === 'key' ? { identityFile: key } : {}),
  }
}

/** The command that logs in as Kettu does, for the user to try in a terminal. */
export function sshCommand(address: SshAddress): string {
  const quote = (text: string): string =>
    /^[\w./:@%+=,-]+$/.test(text) ? text : `'${text.replace(/'/g, `'\\''`)}'`
  return [
    'ssh',
    ...(address.sshPort === undefined ? [] : ['-p', String(address.sshPort)]),
    ...(address.identityFile === undefined ? [] : ['-i', quote(address.identityFile)]),
    address.target,
  ].join(' ')
}

/** A machine as a question names it: the alias or address typed, and where that leads. */
export interface SshMachine {
  name: string
  address: string
}

/** What main asks before it logs in anywhere, about every machine one Add took. */
export interface SshQuestion {
  asked: PairQuestion
  machines: SshMachine[]
  adding: Adding
}

/** The machines one Add took, under one question. */
interface SshRound {
  adding: Adding
  aliases: string[]
  /** Those being added now. */
  running: Set<string>
  /** Its question has a yes; until then the list shows them as before. */
  agreed: boolean
}

export interface SshAdding {
  /** The config's machines, or null while they are first read. */
  config: SshConfigHosts | null
  read: () => Promise<void>
  checked: ReadonlySet<string>
  setChecked: (alias: string, on: boolean) => void
  runs: Readonly<Record<string, SshRun>>
  /** Adds the checked machines, in the list's order. */
  addChecked: () => void
  retry: (alias: string) => void
  view: 'list' | 'manual'
  setView: (view: 'list' | 'manual') => void
  draft: SshDraft
  setDraft: (draft: SshDraft) => void
  manual: SshAddStep
  /** The address being added by hand, or the last one tried. */
  manualAddress: SshAddress | null
  startManual: () => void
  /** Something is being added, which a click outside the dialog should not end. */
  busy: boolean
  /** The question waiting longest for an answer. */
  question: SshQuestion | null
  /** A question nobody answered in time, until it is asked again or put away. */
  expired: { again: () => void; dismiss: () => void } | null
}

/**
 * The SSH tab's state, kept by Add host so switching tabs leaves it going. The config is read
 * the first time the tab shows, and again only on Refresh. Add host closing ends what is being
 * added.
 */
export function useSshAdding({
  open,
  active,
  prefill,
}: {
  open: boolean
  active: boolean
  prefill?: SshAddress
}): SshAdding {
  const { t } = useTranslation('settings')
  const [config, setConfig] = useState<SshConfigHosts | null>(null)
  const [checked, setCheckedSet] = useState<ReadonlySet<string>>(new Set())
  const [runs, setRuns] = useState<Readonly<Record<string, SshRun>>>({})
  const [view, setView] = useState<'list' | 'manual'>(prefill ? 'manual' : 'list')
  const [draft, setDraftState] = useState(() => draftOf(prefill))
  const [manual, setManual] = useState<SshAddStep>({ kind: 'enter' })
  const [manualAddress, setManualAddress] = useState<SshAddress | null>(null)
  const [questions, setQuestions] = useState<SshQuestion[]>([])
  const [askAgain, setAskAgain] = useState<{ run: () => void } | null>(null)
  const readRound = useRef(0)
  const asked = useRef(false)

  // One set of handlers for the dialog's life: they reach only these locals and state setters.
  const [engine] = useState(() => {
    const rounds = new Set<SshRound>()
    let queue: { round: SshRound; alias: string }[] = []
    let running = 0
    let byHand: Adding | null = null

    const setRun = (alias: string, next: (now: SshRun | undefined) => SshRun): void => {
      setRuns((now) => ({ ...now, [alias]: next(now[alias]) }))
      // A machine that says how its add goes has no checkbox.
      setCheckedSet((now) => new Set([...now].filter((checked) => checked !== alias)))
    }

    /** Starts what main asks about first. `ended` hears a no, and `again` is for one too late. */
    const begin = (
      kind: 'ssh' | 'ssh_batch',
      machines: SshMachine[],
      { agreed, ended, again }: { agreed?: () => void; ended: () => void; again: () => void },
    ): Adding => {
      const adding = approvals.begin(kind, (approval) => {
        setQuestions((now) => [
          ...now.filter((question) => question.adding !== adding),
          ...(approval.state === 'asking' ? [{ asked: approval.asked, machines, adding }] : []),
        ])
        if (approval.state === 'agreed') agreed?.()
        else if (approval.state !== 'asking') ended()
        if (approval.state === 'expired') setAskAgain({ run: again })
      })
      return adding
    }

    const startRow = (round: SshRound, alias: string): void => {
      running++
      round.running.add(alias)
      if (round.agreed) setRun(alias, () => ({ kind: 'working', steps: [] }))
      const ended = (run: (now: SshRun | undefined) => SshRun): void => {
        setRun(alias, run)
        if (round.running.delete(alias)) running--
        pump()
      }
      const failed = (reason: AddHostFailure, detail: string | null = null): void =>
        ended((now) => ({ kind: 'failed', steps: stepsOf(now), reason, detail }))
      round.adding
        .pair(
          alias,
          () => window.kettu.hosts.addSsh({ target: alias }, 'batch'),
          (state) => {
            if (state.state === 'added') ended(() => ({ kind: 'added', host: state.host }))
            else if (state.state === 'failed') failed(state.reason, state.detail)
            else if (state.state === 'ssh') {
              const step = sshStep(state)
              setRun(alias, (now) => ({ kind: 'working', steps: [...stepsOf(now), step] }))
            }
          },
        )
        .then(
          (refused) => {
            if (refused) failed(refused === 'unavailable' ? 'unavailable' : 'ssh_failed')
          },
          () => failed('ssh_failed'),
        )
    }

    function pump(): void {
      while (running < AT_ONCE && queue.length > 0) {
        const { round, alias } = queue.shift()!
        startRow(round, alias)
      }
    }

    /** Adds these under one question. */
    const addAll = (hosts: { alias: string; address: string }[]): void => {
      const aliases = hosts.map((host) => host.alias)
      const [first, ...rest] = aliases
      if (first === undefined) return
      const round: SshRound = {
        aliases,
        running: new Set(),
        agreed: false,
        adding: begin(
          'ssh_batch',
          hosts.map(({ alias, address }) => ({ name: alias, address })),
          {
            agreed: () => {
              if (round.agreed) return
              round.agreed = true
              for (const alias of aliases) {
                const run: SshRun = round.running.has(alias)
                  ? { kind: 'working', steps: [] }
                  : { kind: 'waiting' }
                setRun(alias, () => run)
              }
            },
            ended: () => drop(round),
            again: () => addAll(hosts),
          },
        ),
      }
      rounds.add(round)
      queue.push(...rest.map((alias) => ({ round, alias })))
      // The first goes at once, however many are being added, as its call is what asks.
      startRow(round, first)
      pump()
    }

    /** A no ends the machines of its question still to be added, which can be checked again. */
    const drop = (round: SshRound): void => {
      rounds.delete(round)
      queue = queue.filter((row) => row.round !== round)
      running -= round.running.size
      round.running.clear()
      setRuns((now) =>
        Object.fromEntries(
          Object.entries(now).filter(
            ([alias, run]) =>
              !round.aliases.includes(alias) || run.kind === 'added' || run.kind === 'failed',
          ),
        ),
      )
      pump()
    }

    const startManual = (address: SshAddress): void => {
      byHand?.close()
      const label = address.target + (address.sshPort === undefined ? '' : `:${address.sshPort}`)
      setManualAddress(address)
      setManual({ kind: 'working', steps: [] })
      const failed = (reason: AddHostFailure, detail: string | null = null): void =>
        setManual((now) => ({ kind: 'failed', steps: stepsOf(now), reason, detail }))
      const adding = begin('ssh', [{ name: label, address: label }], {
        ended: () => setManual({ kind: 'enter' }),
        again: () => startManual(address),
      })
      byHand = adding
      adding
        .pair(
          label,
          () => window.kettu.hosts.addSsh(address),
          (state) => {
            if (state.state === 'added') setManual({ kind: 'added', host: state.host })
            else if (state.state === 'failed') failed(state.reason, state.detail)
            else if (state.state === 'ssh') {
              const step = sshStep(state)
              setManual((now) => ({ kind: 'working', steps: [...stepsOf(now), step] }))
            }
          },
        )
        .then(
          (refused) => {
            if (refused === 'invalid') setManual({ kind: 'enter' })
            else if (refused) failed(refused)
          },
          () => failed('ssh_failed'),
        )
    }

    return {
      addAll,
      startManual,
      abandon: (): void => {
        for (const round of rounds) round.adding.close()
        rounds.clear()
        queue = []
        running = 0
        byHand?.close()
      },
    }
  })

  useEffect(() => {
    if (open) return engine.abandon
  }, [open, engine])

  const read = async (): Promise<void> => {
    const round = ++readRound.current
    let result: SshConfigHosts
    try {
      result = await window.kettu.hosts.sshConfig()
    } catch (error) {
      const detail = errorMessage(error)
      result = { state: 'failed', reason: 'unreadable', path: '~/.ssh/config', detail }
    }
    if (round === readRound.current) setConfig(result)
  }

  useEffect(() => {
    if (!active || asked.current) return
    asked.current = true
    void read()
  }, [active])

  const listed = config?.state === 'ok' ? config.hosts : []
  const addAll = (wanted: (host: SshConfigHost) => boolean): void =>
    engine.addAll(
      listed.filter(wanted).map((host) => ({ alias: host.alias, address: machineLine(t, host) })),
    )
  const busy =
    manual.kind === 'working' ||
    Object.values(runs).some((run) => run.kind === 'waiting' || run.kind === 'working')
  return {
    config,
    read,
    checked,
    setChecked: (alias, on) =>
      setCheckedSet((now) => {
        const next = new Set(now)
        if (on) next.add(alias)
        else next.delete(alias)
        return next
      }),
    runs,
    addChecked: () => addAll((host) => checked.has(host.alias)),
    retry: (alias) => addAll((host) => host.alias === alias),
    view,
    setView,
    draft,
    setDraft: (next) => {
      setDraftState(next)
      // A changed address goes back to asking, without what the last try said.
      if (manual.kind === 'failed') setManual({ kind: 'enter' })
    },
    manual,
    manualAddress,
    startManual: () => {
      const address = draftAddress(draft)
      if (address) engine.startManual(address)
    },
    busy,
    question: questions[0] ?? null,
    expired: askAgain && {
      again: () => {
        setAskAgain(null)
        askAgain.run()
      },
      dismiss: () => setAskAgain(null),
    },
  }
}
