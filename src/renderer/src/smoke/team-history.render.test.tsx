import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { TeamDetailSnapshot, TeamsSnapshot } from '@shared/teams'
import { back, canShow, forward } from '@renderer/app/history'
import { openServer, openTeam } from '@renderer/features/team/team-landing'
import { applyTeamsSnapshot, resetTeams, useTeamsStore } from '@renderer/stores/teams'
import * as view from '@renderer/stores/view'
import { useSessionsStore } from '@renderer/stores/sessions'
import { seedStores } from './fixtures'

vi.mock('@renderer/stores/view', async (original) => {
  const real = await original<typeof view>()
  return { ...real, registerTeamStepListener: vi.fn(real.registerTeamStepListener) }
})
vi.mock('@renderer/stores/git', async (original) => ({
  ...(await original<typeof import('@renderer/stores/git')>()),
  showProjects: vi.fn(),
}))

const { useViewStore } = view
const { kettu } = window
const initial = useViewStore.getState()
const [selectsTeam] = vi.mocked(view.registerTeamStepListener).mock.calls[0]!

beforeEach(seedStores)
afterEach(() => {
  view.registerTeamStepListener(selectsTeam)
  resetTeams()
  useViewStore.setState(initial, true)
  Object.defineProperty(window, 'kettu', { configurable: true, value: kettu })
})

const MOVES = ['back', 'forward', 'jump-back', 'jump-forward'] as const
const ACTIONS = [
  ...MOVES,
  ...MOVES,
  'session',
  'settings',
  'close-settings',
  'overview',
  'team',
  'team',
  'computer',
  'leave',
] as const
interface Action {
  kind: (typeof ACTIONS)[number]
  n: number
  /** Followed by the next action before main has answered. */
  quick: boolean
}

function random(seed: number): (below: number) => number {
  let state = seed + 1
  return (below) => {
    state = (Math.imul(state, 1_664_525) + 1_013_904_223) >>> 0
    return Math.floor((state / 2 ** 32) * below)
  }
}

function actionsOf(seed: number): Action[] {
  const pick = random(seed)
  return Array.from({ length: 18 }, () => {
    const kind = ACTIONS[pick(ACTIONS.length)]!
    return { kind, n: pick(8), quick: MOVES.some((move) => move === kind) && pick(3) === 0 }
  })
}

const isMove = ({ kind }: Action) => MOVES.some((move) => move === kind)

/** Main's side: the teams of the account and the selected one, told to the window on each change. */
function fakeMain(count: number) {
  const ids = ['Harbor', 'Lotus'].slice(0, count)
  const left = new Set<string>()
  let active: string | null = null
  const detail = (teamId: string) =>
    ({
      summary: {
        teamId,
        name: teamId,
        instanceId: 'server',
        myAccountId: 'owner',
        myDeviceStatus: 'approved',
        connection: 'online',
        syncedAt: 1,
        lockState: { level: 'none' },
        method4Confirmation: null,
      },
      members: [],
      projects: [],
      invites: [],
      devices: [],
    }) as unknown as TeamDetailSnapshot
  const snapshot = (): TeamsSnapshot => {
    const details = ids.filter((id) => !left.has(id)).map(detail)
    return {
      activeTeamId: active,
      teams: details.map(({ summary }) => summary),
      byTeamId: Object.fromEntries(details.map((one) => [one.summary.teamId, one])),
      teamLists: {},
      keyringAvailable: true,
      isWebShrinkOnly: false,
    }
  }
  return {
    ids,
    left,
    snapshot,
    async setActiveTeam(id: string | null) {
      active = id && ids.includes(id) && !left.has(id) ? id : null
      applyTeamsSnapshot(snapshot())
      return snapshot()
    },
    leave(id: string) {
      left.add(id)
      if (active === id) active = null
      applyTeamsSnapshot(snapshot())
    },
  }
}

const settle = async () => {
  for (let i = 0; i < 12; i++) await Promise.resolve()
}

/** What the window shows and both lists of the history, without times and generated pane ids. */
function shown(): string {
  const { main, settings, history } = useViewStore.getState()
  return JSON.stringify({ main, settings, history }, (key, value: unknown) =>
    key === 'at' || key === 'focus' || key === 'id' ? undefined : value,
  )
}

/**
 * Plays the actions in a fresh window. `follows`: with the history selecting teams. Without it, the
 * selection is only ever what the user chose, and just the pages of teams left are passed over.
 */
async function play(actions: Action[], count: number, follows: boolean) {
  const main = fakeMain(count)
  Object.defineProperty(window, 'kettu', { configurable: true, value: { ...kettu, teams: main } })
  view.registerTeamStepListener(follows ? selectsTeam : () => {})
  resetTeams('owner')
  applyTeamsSnapshot(main.snapshot())
  useViewStore.setState(initial, true)
  view.placeNewSession(null, null)
  useViewStore.setState({ history: { back: [], forward: [] } })
  const sessions = useSessionsStore.getState().byId
  const can: typeof canShow = follows
    ? canShow
    : (place) => ('teamId' in place ? !main.left.has(place.teamId) : canShow(place))
  const log: {
    shown: string
    active: string | null
    page: string | null
    moved: boolean
    chose: boolean
  }[] = []
  for (const [at, action] of actions.entries()) {
    const { kind, n } = action
    const team = main.ids[n % main.ids.length]
    const { history } = useViewStore.getState()
    const chose = kind === 'computer' || (kind === 'team' && !!team && !main.left.has(team))
    if (kind === 'back') {
      if (follows) back()
      else view.goBack(can)
    } else if (kind === 'forward') {
      if (follows) forward()
      else view.goForward(can)
    } else if (kind === 'jump-back' || kind === 'jump-forward') {
      const direction = kind === 'jump-back' ? 'back' : 'forward'
      const step = history[direction].at(-1 - n)
      if (step) view.goTo(direction, step, can)
    } else if (kind === 'session') {
      const id = ['running', 'waiting'][n % 2]!
      view.openSession(id, sessions[id]!.projectPath)
    } else if (kind === 'settings') view.openSettings(n % 2 ? 'about' : 'general')
    else if (kind === 'close-settings') view.closeSettings()
    else if (kind === 'overview') view.openOverview()
    else if (kind === 'computer') await openServer('official')
    else if (team && !main.left.has(team)) {
      if (kind === 'team') await openTeam(team)
      else if (kind === 'leave' && n < 3) main.leave(team)
    }
    const now = useViewStore.getState()
    const other = kind.endsWith('back') ? 'forward' : 'back'
    const moved = isMove(action) && now.history[other].length > history[other].length
    if (!action.quick || at === actions.length - 1) await settle()
    log.push({
      shown: shown(),
      active: useTeamsStore.getState().snapshot?.activeTeamId ?? null,
      page: 'teamId' in now.main ? now.main.teamId : null,
      moved,
      chose,
    })
  }
  return log
}

it.each([0, 1, 2])(
  'goes through the history as without teams, but for the team selected with its page (%i teams)',
  async (count) => {
    let followed = 0
    for (let seed = 0; seed < 500; seed++) {
      const actions = actionsOf(seed)
      const plain = await play(actions, count, false)
      const actual = await play(actions, count, true)
      let byHistory: string | null = null
      for (const [at, { kind, quick }] of actions.entries()) {
        const where = `seed ${seed}, step ${at} (${kind})`
        const now = actual[at]!
        const before = plain[at]!
        expect(now.shown, where).toBe(before.shown)
        if (now.moved) byHistory = now.page
        else if (now.chose) byHistory = null
        if (quick && at < actions.length - 1) continue
        if (now.moved && now.page) expect(now.active, where).toBe(now.page)
        if (now.active !== before.active) {
          expect(now.active, where).toBe(byHistory)
          expect(byHistory, where).not.toBeNull()
          followed++
        }
      }
    }
    if (count) expect(followed).toBeGreaterThan(50)
    else expect(followed).toBe(0)
  },
)
