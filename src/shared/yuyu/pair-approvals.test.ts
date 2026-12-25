import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { PAIRING_CONFIRM_TIMEOUT_MS } from '../host-control'
import { deviceId } from '../remote/device'
import type {
  AddConfirmation,
  AddDecision,
  HostPairingState,
  HostPairStart,
  HostReapproval,
  HostStatus,
  ReapprovalDecision,
} from '../remote/hosts'
import { encodePairing, PAIRING_URL } from '../remote/pairing'
import {
  pairApprovals,
  type Adding,
  type Approval,
  type PairApprovals,
  type PairingBridge,
} from './pair-approvals'
import {
  addByLink,
  addHostCopyKeys,
  pairDeviceOtherComputerKey,
  pairInput,
  type LinkRun,
  type LinkStep,
} from './pair-link'

const KEY = new Uint8Array(32).fill(7)
const LINK = `${PAIRING_URL}#${encodePairing({
  version: 1,
  hostKey: KEY,
  secret: new Uint8Array(32).fill(9),
  addresses: [{ host: '192.0.2.7', port: 47631 }],
})}`
const CODE = 'K7M9-P4X2'
const ACCOUNT = 'a***@e***.com'
const HOST = { id: 'host', name: 'Example' } as HostStatus

/** Waits out promises, the digest's on another thread among them, without moving the clock. */
const turn = (): Promise<void> => new Promise((resolve) => setImmediate(resolve))
async function until(done: () => boolean): Promise<void> {
  while (!done()) await turn()
}
const settle = async (): Promise<void> => {
  for (let turns = 0; turns < 5; turns++) await turn()
}

/** Main's side: questions with ids of their own, answered once or over after 60 seconds. */
class FakeMain implements PairingBridge {
  readonly asked: AddConfirmation[] = []
  readonly answers: AddDecision[] = []
  readonly again: ReapprovalDecision[] = []
  readonly closed: number[] = []
  /** What went ahead, in order: only ever after a yes. */
  readonly begun: string[] = []
  /** Holds every answer to a call back, so events beat it. */
  hold: Promise<void> | null = null
  private readonly pending = new Map<string, (approve: boolean) => boolean>()
  private readonly confirmListeners = new Set<(asked: AddConfirmation) => void>()
  private readonly pairingListeners = new Set<
    (event: { pairId: number; pairing: HostPairingState }) => void
  >()
  private ids = 0
  private pairs = 0

  onConfirmAdd(listener: (asked: AddConfirmation) => void): () => void {
    this.confirmListeners.add(listener)
    return () => this.confirmListeners.delete(listener)
  }
  onPairing(listener: (event: { pairId: number; pairing: HostPairingState }) => void): () => void {
    this.pairingListeners.add(listener)
    return () => this.pairingListeners.delete(listener)
  }

  async answerAdd(answer: AddDecision): Promise<boolean> {
    this.answers.push(answer)
    return this.pending.get(answer.approvalId)?.(answer.approve) ?? false
  }
  async answerReapproval(answer: ReapprovalDecision): Promise<boolean> {
    this.again.push(answer)
    return this.pending.get(answer.approvalId)?.(answer.approve) ?? false
  }
  async closePairing(pairId: number): Promise<void> {
    this.closed.push(pairId)
  }

  tell(pairId: number, pairing: HostPairingState): void {
    for (const listener of this.pairingListeners) listener({ pairId, pairing })
  }

  private open(give: (approvalId: string, expiresAt: number) => void): Promise<boolean> {
    const approvalId = `approval-${++this.ids}`
    const expiresAt = Date.now() + PAIRING_CONFIRM_TIMEOUT_MS
    return new Promise((resolve) => {
      const finish = (approve: boolean): boolean => {
        clearTimeout(timer)
        this.pending.delete(approvalId)
        resolve(approve && Date.now() < expiresAt)
        return true
      }
      const timer = setTimeout(() => finish(false), PAIRING_CONFIRM_TIMEOUT_MS)
      this.pending.set(approvalId, finish)
      give(approvalId, expiresAt)
    })
  }

  confirm(kind: AddConfirmation['kind'], targetLabel: string): Promise<boolean> {
    return this.open((approvalId, expiresAt) => {
      const asked = { approvalId, expiresAt, kind, targetLabel, accountLabel: ACCOUNT }
      this.asked.push(asked)
      for (const listener of this.confirmListeners) listener(asked)
    })
  }

  reapproval(pairId: number): Promise<boolean> {
    return this.open((approvalId, expiresAt) => this.tell(pairId, revoked(approvalId, expiresAt)))
  }

  private async started(kind: AddConfirmation['kind'], target: string): Promise<HostPairStart> {
    // A call reaches main a while after it was made, as over IPC.
    await turn()
    if (!(await this.confirm(kind, target))) return { kind: 'unavailable' }
    this.begun.push(`${kind} ${target}`)
    const pairId = ++this.pairs
    await this.hold
    return { kind: 'pairing', pairId }
  }

  readonly pair = async (_: string, hostId?: string): Promise<HostPairStart> =>
    this.started(hostId === undefined ? 'link' : 'relay_update', await deviceId(KEY))
  readonly addSsh = (target: string, batch = false): Promise<HostPairStart> =>
    this.started(batch ? 'ssh_batch' : 'ssh', target)
  readonly pairDiscovered = (relayId: string): Promise<HostPairStart> =>
    this.started('discovery', relayId)
  readonly redeemShortCode = async () => {
    await turn()
    if (!(await this.confirm('short_code', ''))) {
      return { ok: false, reason: 'unreachable' } as const
    }
    this.begun.push('short_code')
    return { ok: true, link: LINK, expiresAt: Date.now() + 60_000, redemptionId: 'r' } as const
  }
}

const revoked = (approvalId: string, expiresAt: number): HostReapproval => ({
  state: 'reapproval_required',
  reason: 'request_revoked',
  approvalId,
  expiresAt,
  hostName: 'Example',
  hostFingerprint: 'f'.repeat(32),
  accountLabel: ACCOUNT,
  paired: false,
  signedIn: false,
})

/** An entry under way, whatever it adds: what its dialog heard, and its buttons. */
interface Entry extends Pick<Adding, 'agree' | 'decline' | 'close'> {
  heard: string[]
}

let main: FakeMain
let approvals: PairApprovals
let strays: { adding: Adding; approval: Approval }[]

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
  main = new FakeMain()
  strays = []
  approvals = pairApprovals(main, (adding, approval) => strays.push({ adding, approval }))
})
afterEach(() => {
  vi.useRealTimers()
})

function byLink(text: string, hostId?: string): Entry & LinkRun & { steps: LinkStep[] } {
  const heard: string[] = []
  const steps: LinkStep[] = []
  const run = addByLink({
    approvals,
    calls: { pair: main.pair, redeemShortCode: main.redeemShortCode },
    input: pairInput(text)!,
    hostId,
    show: (step) => {
      steps.push(step)
      heard.push(step.kind)
    },
  })
  return { heard, steps, ...run }
}

function byCalls(
  kind: 'ssh' | 'ssh_batch' | 'discovery',
  targets: string[],
  start: (target: string) => Promise<HostPairStart>,
): Entry {
  const heard: string[] = []
  const adding = approvals.begin(kind, (approval) => heard.push(approval.state))
  for (const target of targets) {
    void adding.pair(
      target,
      () => start(target),
      (progress) => heard.push(progress.state),
    )
  }
  return { heard, agree: adding.agree, decline: adding.decline, close: adding.close }
}

const MACHINES = ['dev-box', 'staging', 'gpu-1', 'gpu-2']
const COMPUTERS = ['a'.repeat(26), 'b'.repeat(26), 'c'.repeat(26)]

const ENTRIES: { name: string; kind: AddConfirmation['kind']; asks: number; open: () => Entry }[] =
  [
    { name: 'a pasted link', kind: 'link', asks: 1, open: () => byLink(LINK) },
    { name: 'a short code', kind: 'short_code', asks: 1, open: () => byLink(CODE) },
    {
      name: 'a new link for a known computer',
      kind: 'relay_update',
      asks: 1,
      open: () => byLink(LINK, 'host'),
    },
    {
      name: 'an SSH address',
      kind: 'ssh',
      asks: 1,
      open: () => byCalls('ssh', ['me@192.0.2.7:2222'], (target) => main.addSsh(target)),
    },
    {
      name: 'machines of the SSH config',
      kind: 'ssh_batch',
      asks: MACHINES.length,
      open: () => byCalls('ssh_batch', MACHINES, (target) => main.addSsh(target, true)),
    },
    {
      name: 'a computer of the account',
      kind: 'discovery',
      asks: 1,
      open: () => byCalls('discovery', COMPUTERS.slice(0, 1), main.pairDiscovered),
    },
    {
      name: 'several computers of the account',
      kind: 'discovery',
      asks: COMPUTERS.length,
      open: () => byCalls('discovery', COMPUTERS, main.pairDiscovered),
    },
  ]

/** Every question main asked got exactly this one answer. */
function expectAnswers(approve: boolean): void {
  expect(main.answers).toEqual(main.asked.map(({ approvalId }) => ({ approvalId, approve })))
}

describe.each(ENTRIES)('adding $name', ({ kind, asks, open }) => {
  const opened = async (): Promise<Entry> => {
    const entry = open()
    await until(() => main.asked.length === asks && entry.heard.length > 0)
    expect(main.asked.every((asked) => asked.kind === kind)).toBe(true)
    expect(entry.heard).toEqual(['asking'])
    expect(main.begun).toEqual([])
    return entry
  }

  it('goes ahead on one yes', async () => {
    const entry = await opened()
    entry.agree()
    entry.agree()
    await until(() => main.begun.length === asks)
    expectAnswers(true)
  })

  it('does nothing on Cancel', async () => {
    const entry = await opened()
    entry.decline()
    entry.agree()
    await settle()
    expectAnswers(false)
    expect(main.begun).toEqual([])
  })

  it('does nothing when its dialog closes', async () => {
    const entry = await opened()
    entry.close()
    entry.agree()
    await settle()
    expectAnswers(false)
    expect(main.begun).toEqual([])
  })
})

it('does nothing once its time is up, and asks afresh on another try', async () => {
  const first = byLink(LINK)
  await until(() => first.heard.length > 0)
  await vi.advanceTimersByTimeAsync(PAIRING_CONFIRM_TIMEOUT_MS)
  expect(first.heard).toEqual(['asking', 'expired'])
  const second = byLink(LINK)
  await until(() => second.heard.length > 0)
  first.agree()
  second.agree()
  await until(() => main.begun.length === 1)
  expect(main.answers).toEqual([
    { approvalId: 'approval-1', approve: false },
    { approvalId: 'approval-2', approve: true },
  ])
})

it('asks twice for a short code, and shows neither it nor the link', async () => {
  const entry = byLink(CODE)
  await until(() => entry.heard.length === 1)
  entry.agree()
  await until(() => main.asked.length === 2)
  expect(main.asked.map((asked) => asked.kind)).toEqual(['short_code', 'link'])
  expect(entry.heard).toEqual(['asking', 'looking_up', 'asking'])
  expect(main.begun).toEqual(['short_code'])
  const shown = JSON.stringify(entry.steps)
  expect(shown).not.toContain(CODE)
  expect(shown).not.toContain(LINK.split('#')[1])
  entry.agree()
  await until(() => main.begun.length === 2)
  expectAnswers(true)
})

it.each(['ssh_failed', 'wsl_failed'] as const)(
  'maps %s to a link connection failure',
  async (reason) => {
    const entry = byLink(LINK)
    await until(() => entry.heard.length === 1)
    entry.agree()
    await until(() => main.begun.length === 1)
    main.tell(1, { state: 'failed', reason })
    await until(() => entry.heard.at(-1) === 'failed')
    expect(entry.steps.at(-1)).toMatchObject({ kind: 'failed', reason: 'unreachable' })
  },
)

it('redeems the short code and asks both questions again after a connection failure', async () => {
  const first = byLink(CODE)
  await until(() => first.heard.length === 1)
  first.agree()
  await until(() => main.asked.length === 2)
  first.agree()
  await until(() => main.begun.length === 2)
  main.tell(1, { state: 'failed', reason: 'unreachable' })
  await until(() => first.heard.at(-1) === 'failed')
  const input = first.input()
  first.close()
  const retry = byLink('link' in input ? input.link : input.code)
  await until(() => main.asked.length === 3)
  expect(main.asked[2]!.kind).toBe('short_code')
  retry.agree()
  await until(() => main.asked.length === 4)
  expect(main.asked[3]!.kind).toBe('link')
  expect(main.begun.length).toBe(3)
  retry.agree()
  await until(() => main.begun.length === 4)
  main.tell(2, { state: 'added', host: HOST })
  await until(() => retry.heard.at(-1) === 'added')
  expectAnswers(true)
})

it('does not reuse a list confirmation to override a revoked request', async () => {
  const entry = byCalls('ssh_batch', MACHINES, (target) => main.addSsh(target, true))
  await until(() => main.asked.length === MACHINES.length)
  entry.agree()
  await until(() => main.begun.length === MACHINES.length)
  expect(await main.reapproval(1)).toBe(false)
  expect(main.again.map((a) => a.approve)).toEqual([false])
})

it('keeps a WSL distribution separate from an SSH target with the same name', async () => {
  const stop = approvals.listen()
  const ssh = byCalls('ssh', ['Ubuntu'], (target) => main.addSsh(target))
  const wsl = main.confirm('wsl', 'Ubuntu')
  await until(() => strays.length > 0 && ssh.heard.includes('asking'))
  expect(strays[0]!.approval).toMatchObject({ state: 'asking', asked: { kind: 'wsl' } })
  strays[0]!.adding.decline()
  expect(await wsl).toBe(false)
  ssh.agree()
  await until(() => main.begun.length === 1)
  expect(main.begun).toEqual(['ssh Ubuntu'])
  ssh.close()
  stop()
})

it('shows a question nothing asked for on its own', async () => {
  const stop = approvals.listen()
  void main.addSsh('elsewhere')
  await until(() => strays.length > 0)
  expect(strays[0]!.approval).toMatchObject({ state: 'asking', asked: { kind: 'ssh' } })
  stop()
  await settle()
  expectAnswers(false)
})

describe('signing in again', () => {
  /** The pairing under way, agreed to, and main's second question before the answer to the call. */
  const asked = async (): Promise<{ entry: Entry; taken: Promise<boolean> }> => {
    let release = (): void => {}
    main.hold = new Promise((resolve) => (release = resolve))
    const entry = byLink(LINK)
    await until(() => entry.heard.length > 0)
    entry.agree()
    await until(() => main.begun.length === 1)
    const taken = main.reapproval(1)
    await settle()
    expect(main.again).toEqual([])
    release()
    await until(() => entry.heard.at(-1) === 'asking')
    return { entry, taken }
  }

  it('goes ahead on a yes of its own', async () => {
    const { entry, taken } = await asked()
    entry.agree()
    expect(await taken).toBe(true)
    expect(main.again).toEqual([{ pairId: 1, approvalId: 'approval-2', approve: true }])
    main.tell(1, { state: 'added', host: HOST })
    expect(entry.heard.slice(-2)).toEqual(['signing_in', 'added'])
  })

  it.each(['decline', 'close'] as const)('ends the pairing on %s', async (no) => {
    const { entry, taken } = await asked()
    entry[no]()
    entry.agree()
    expect(await taken).toBe(false)
    expect(main.again).toEqual([{ pairId: 1, approvalId: 'approval-2', approve: false }])
    expect(main.closed).toEqual([1])
  })
})

describe('Local mode pairing input and copy selection', () => {
  it('rejects 8-character short codes when allowShortCode is false and keeps full links', () => {
    expect(pairInput('K7M9-P4X2')).toEqual({ code: 'K7M9-P4X2' })
    expect(pairInput('K7M9-P4X2', { allowShortCode: false })).toBeNull()
    expect(pairInput(LINK, { allowShortCode: false })).toEqual({ link: LINK })
  })

  it('switches Add device and Add computer copy keys when cloud services are off', () => {
    expect(pairDeviceOtherComputerKey(false)).toBe('remote.pair.otherComputer')
    expect(pairDeviceOtherComputerKey(true)).toBe('remote.pair.otherComputerLocal')
    expect(addHostCopyKeys(false)).toEqual({
      hint: 'hosts.add.hint',
      label: 'hosts.add.label',
      placeholder: 'hosts.add.placeholder',
      invalid: 'hosts.add.invalid',
    })
    expect(addHostCopyKeys(true)).toEqual({
      hint: 'hosts.add.hintLocal',
      label: 'hosts.add.labelLocal',
      placeholder: 'hosts.add.placeholderLocal',
      invalid: 'hosts.add.invalidLocal',
    })
  })
})
