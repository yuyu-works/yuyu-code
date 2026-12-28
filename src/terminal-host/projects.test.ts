import { afterEach, describe, expect, it, vi } from 'vitest'
import { ProjectRegistry, type Canonicalize } from './projects'

const neverSettle = (): Promise<string> => new Promise<string>(() => {})

describe('ProjectRegistry (#12388)', () => {
  afterEach(() => {
    vi.useRealTimers()
  })

  it('matches healthy projects immediately without waiting for a hung sibling path', async () => {
    const canonicalize: Canonicalize = async (target) => {
      if (target === '/mnt/hung') return neverSettle()
      if (target === '/link/app') return '/real/app'
      return target
    }
    vi.useFakeTimers()
    const projects = new ProjectRegistry('linux', canonicalize, () => '/home/user', 2_000)
    projects.set(['/mnt/hung', '/work/good', '/link/app'])

    const matches = Promise.all([
      projects.match('/work/good'),
      projects.match('/real/app'),
      projects.match('/link/app'),
    ])
    await vi.advanceTimersByTimeAsync(0)
    const [direct, viaReal, viaLink] = await matches

    expect(direct).toEqual({ projectPath: '/work/good', cwd: '/work/good' })
    expect(viaReal).toEqual({ projectPath: '/link/app', cwd: '/real/app' })
    expect(viaLink).toEqual({ projectPath: '/link/app', cwd: '/real/app' })
    expect(vi.getTimerCount()).toBe(1) // The hung mount is still pending.
  })

  it('bounds canonicalize calls with a per-path timeout in match, home, folderIn, and unknown lookups', async () => {
    const canonicalize: Canonicalize = async (target) => {
      if (target.startsWith('/mnt/hung') || target === '/hung-home') return neverSettle()
      return target
    }
    vi.useFakeTimers()
    const projects = new ProjectRegistry('linux', canonicalize, () => '/hung-home', 40)
    projects.set(['/mnt/hung', '/work/good'])

    // Hung target in match(), hung home(), hung folderIn(), and unknown path with a hung sibling
    // all settle cleanly to null instead of hanging forever.
    const good = await projects.match('/work/good')
    expect(good).toEqual({ projectPath: '/work/good', cwd: '/work/good' })

    const pending = Promise.all([
      projects.match('/mnt/hung'),
      projects.home(),
      projects.folderIn(good!, '/mnt/hung/sub'),
      projects.match('/work/unknown'),
    ])
    await vi.advanceTimersByTimeAsync(40)
    const [hungMatch, hungHome, hungFolder, unknownMatch] = await pending
    expect(hungMatch).toBeNull()
    expect(hungHome).toBeNull()
    expect(hungFolder).toBeNull()
    expect(unknownMatch).toBeNull()

    // Once the hung sibling has timed out, further unknown lookups return immediately.
    const unknown = projects.match('/work/still-unknown')
    await vi.advanceTimersByTimeAsync(0)
    expect(await unknown).toBeNull()
    expect(vi.getTimerCount()).toBe(0)
  })

  it.each([true, false])(
    'accepts late paths only while the same list is active (%s)',
    async (keep) => {
      vi.useFakeTimers()
      const mounted = Promise.withResolvers<void>()
      const listed = Promise.withResolvers<void>()
      const registry = new ProjectRegistry('linux', async (path) => {
        if (path === '/drive') await mounted.promise
        if (path === '/drive/work') await listed.promise
        return path
      })
      registry.set(['/drive'])
      const opening = registry.match('/drive')
      await vi.advanceTimersByTimeAsync(3_001)
      expect(await registry.match('/unknown')).toBeNull()
      if (!keep) registry.set(['/other'])
      await vi.advanceTimersByTimeAsync(999)
      mounted.resolve()
      const project = await opening
      if (!keep) {
        expect(project).toBeNull()
        return
      }
      expect(project).toEqual({ projectPath: '/drive', cwd: '/drive' })
      const folder = registry.folderIn(project!, '/drive/work')
      await vi.advanceTimersByTimeAsync(4_000)
      listed.resolve()
      expect(await folder).toBe('/drive/work')
    },
  )

  it('stays responsive across repeated set() calls and ignores late rejections after timeout', async () => {
    const rejectLate: Array<(error: Error) => void> = []
    const canonicalize: Canonicalize = (target) => {
      if (target === '/mnt/hung') {
        return new Promise<string>((_, reject) => {
          rejectLate.push(reject)
        })
      }
      return Promise.resolve(target)
    }
    const projects = new ProjectRegistry('linux', canonicalize, () => '/home/user', 30)
    projects.set(['/mnt/hung', '/work/one'])
    expect(await projects.match('/work/one')).toEqual({
      projectPath: '/work/one',
      cwd: '/work/one',
    })

    // Re-sending the project list with the hung mount still present must not block new healthy paths.
    projects.set(['/mnt/hung', '/work/two'])
    expect(await projects.match('/work/two')).toEqual({
      projectPath: '/work/two',
      cwd: '/work/two',
    })
    expect(await projects.match('/work/one')).toBeNull()

    // Triggering a rejection after timeout must not produce an unhandled rejection.
    expect(rejectLate.length).toBeGreaterThanOrEqual(2)
    for (const reject of rejectLate) reject(new Error('ESTALE'))
    await new Promise<void>((resolve) => setImmediate(resolve))
  })

  it('matches case-insensitively on win32 and enforces folderIn boundaries', async () => {
    const projects = new ProjectRegistry(
      'win32',
      async (target) => target,
      () => 'C:\\Users\\dev',
    )
    projects.set(['C:\\Work\\App'])

    const matched = await projects.match('c:\\work\\app')
    expect(matched).toEqual({ projectPath: 'C:\\Work\\App', cwd: 'C:\\Work\\App' })
    expect(await projects.folderIn(matched!, 'sub\\dir')).toBe('C:\\Work\\App\\sub\\dir')
    expect(await projects.folderIn(matched!, '..\\Other')).toBeNull()
    expect(await projects.home()).toEqual({ projectPath: 'C:\\Users\\dev', cwd: 'C:\\Users\\dev' })
  })
})
