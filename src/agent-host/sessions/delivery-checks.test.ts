import { describe, expect, it, vi } from 'vitest'
import type { SessionManagerDeps } from './deps'
import { DeliveryChecks } from './delivery-checks'

function setup() {
  let now = 1
  const fetch = vi.fn<(repo: string) => Promise<void>>(async () => {})
  const checks = new DeliveryChecks({
    now: () => now,
    platform: 'linux',
    git: () => ({ fetch }),
    diagnostics: { log: vi.fn() },
  } as unknown as SessionManagerDeps)
  const ask = (id: number, projectPath = '/repo', explain = false) =>
    checks.fetch(
      {
        projectPath,
        worktree: { path: '/trees/' + id, branch: 'work/' + id, base: 'main', baseOid: 'base' },
      },
      explain,
    )
  return { ask, checks, fetch, pass: (ms: number) => (now += ms) }
}

describe('delivery fetches', () => {
  it('fetches once for fifty different worktrees and measures the minute from launch', async () => {
    const { ask, fetch, pass } = setup()
    fetch.mockImplementationOnce(async () => {
      pass(30_000)
    })
    for (let i = 0; i < 50; i++) await ask(i)
    expect(fetch).toHaveBeenCalledTimes(1)
    pass(30_000)
    await ask(50)
    await ask(51, '/another')
    expect(fetch).toHaveBeenCalledTimes(3)
    expect(fetch.mock.calls).toEqual([['/repo'], ['/repo'], ['/another']])
  })

  it('shares the minute between local sweeps and incoming delivery questions', async () => {
    const { ask, checks, fetch, pass } = setup()
    await checks.fetchProject('/repo')
    await ask(1)
    expect(fetch).toHaveBeenCalledOnce()
    pass(60_000)
    await ask(2)
    await checks.fetchProject('/repo')
    expect(fetch).toHaveBeenCalledTimes(2)
    await ask(3, '/repo', true)
    expect(fetch).toHaveBeenCalledTimes(3)
  })

  it('refreshes a local sweep after newer work even inside the shared minute', async () => {
    const { ask, checks, fetch, pass } = setup()
    await ask(1)
    pass(10)
    await checks.fetchProject('/repo', false, 10)
    await checks.fetchProject('/repo', false, 11)
    await ask(2)
    expect(fetch).toHaveBeenCalledTimes(2)
  })

  it('joins even a long fetch, but a caller waiting for an explanation asks afresh', async () => {
    const { ask, fetch, pass } = setup()
    let finish!: () => void
    fetch.mockImplementationOnce(() => new Promise<void>((resolve) => (finish = resolve)))
    const first = ask(0)
    pass(90_000)
    const joined = vi.fn()
    const second = ask(1).then(joined)
    await ask(2, '/repo', true)
    expect(fetch).toHaveBeenCalledTimes(2)
    expect(joined).not.toHaveBeenCalled()
    finish()
    await Promise.all([first, second])
    expect(joined).toHaveBeenCalledOnce()
  })

  it('retries a failure but does not send a whole queue into an outage', async () => {
    const { ask, fetch, pass } = setup()
    fetch.mockRejectedValue(new Error('offline'))
    for (let i = 0; i < 50; i++) await ask(i)
    expect(fetch).toHaveBeenCalledTimes(2)
    pass(5_000)
    await ask(50)
    expect(fetch).toHaveBeenCalledTimes(3)
  })
})
