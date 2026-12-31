import {
  mkdir,
  mkdtemp,
  open,
  readdir,
  readFile,
  realpath,
  rename,
  rm,
  utimes,
  writeFile,
} from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { customSkillFilesDigest } from '@shared/config-sync-bridge'
import type { MarketSkill } from '@shared/marketplace'
import { MarketSkillsService, skillsCatalogFile } from './skills'

/** Whether a rename is refused, as Windows does while something holds the folder open. */
const refuse = vi.hoisted(
  (): { when: (from: string, to: string) => boolean | Promise<boolean> } => ({
    when: () => false,
  }),
)

vi.mock('node:fs/promises', async (original) => {
  const fs = await original<typeof import('node:fs/promises')>()
  const refusing = async (from: string, to: string): Promise<void> => {
    if (await refuse.when(String(from), String(to))) {
      throw Object.assign(new Error(`EPERM: operation not permitted, rename '${from}'`), {
        code: 'EPERM',
      })
    }
    await fs.rename(from, to)
  }
  return { ...fs, rename: refusing, default: { ...fs, rename: refusing } }
})

let root: string
let kept: MarketSkill[]
let version: string
let clock: number
const week = 7 * 24 * 60 * 60 * 1000

beforeEach(async () => {
  root = await realpath(await mkdtemp(path.join(os.tmpdir(), 'kettu-skill-folders-')))
  kept = []
  clock = Date.UTC(2026, 11, 31)
  version = '1.0.0'
})

afterEach(async () => {
  refuse.when = () => false
  await rm(root, { recursive: true, force: true })
})

const market = (...inner: string[]) => path.join(root, 'marketplace', ...inner)
const text = (body: string) => `---\nname: alpha\ndescription: Alpha.\n---\n\n${body}\n`

function makeService(): MarketSkillsService {
  const log = () => {}
  return new MarketSkillsService({
    userDataPath: root,
    now: () => clock,
    file: skillsCatalogFile(root, log),
    log,
    platform: process.platform === 'win32' ? 'win32' : 'darwin',
    home: root,
    settings: () => kept,
    agents: () => [],
    configFolder: () => null,
    codexSkills: () => Promise.resolve(null),
    kettu: async (id) => ({
      listing: { id, kind: 'skill', slug: 'alpha', handle: 'made-up', version } as never,
      files: [{ path: 'SKILL.md', data: Buffer.from(text(`Version ${version}`)), sha256: '' }],
    }),
  })
}

/** Applies a synced custom skill as the sync does, its settings entry after its files. */
async function sync(
  service: MarketSkillsService,
  body: string,
  expectedSkillDigest?: string,
): Promise<string> {
  const applied = await service.syncUpsertCustomSkill({
    kind: 'custom',
    id: 'local:alpha',
    name: 'alpha',
    description: 'Alpha.',
    agents: 'all',
    on: true,
    files: [{ relativePath: 'SKILL.md', content: text(body) }],
    expectedSkillDigest,
  })
  const { id, name, description, agents, on } = applied
  kept = [{ id, name, description, agents, on, source: 'local', origin: '', version: null }]
  return applied.managedDir
}

const skillText = (dir: string) => readFile(path.join(dir, 'SKILL.md'), 'utf8')
async function history(): Promise<string[]> {
  const dir = market('skill-history')
  const entries = await readdir(dir).catch((): string[] => [])
  return Promise.all(
    entries.sort().map((name) => skillText(path.join(dir, name, 'previous', 'alpha'))),
  )
}

const intoPlace = (folder: string) => (from: string, to: string) =>
  to === folder && path.basename(from) === 'incoming'

describe('replacing a synced custom skill', () => {
  const original = customSkillFilesDigest([{ relativePath: 'SKILL.md', content: text('One.') }])

  it('keeps a late save through the old handle outside the store for seven days', async () => {
    const service = makeService()
    const dir = await sync(service, 'One.')
    const file = await open(path.join(dir, 'SKILL.md'), 'r+')
    let saved = false
    try {
      refuse.when = async (from, to) => {
        if (to !== path.dirname(dir) || path.basename(from) !== 'incoming' || saved) return false
        saved = true
        await file.truncate(0)
        await file.writeFile(text('Last save.'))
        await file.sync()
        return true
      }
      await sync(service, 'Peer.', original)
    } finally {
      await file.close()
    }
    expect(saved).toBe(true)
    expect(await skillText(dir)).toBe(text('Peer.'))
    expect(await history()).toEqual([text('Last save.')])
    clock += week - 1
    await makeService().sync()
    expect(await history()).toEqual([text('Last save.')])
    clock += 2
    await service.sync()
    expect(await history()).toEqual([])
  })

  it('keeps the three newest displaced folders of each skill', async () => {
    const service = makeService()
    await sync(service, 'One.')
    for (const body of ['Two.', 'Three.', 'Four.', 'Five.']) {
      clock += 10
      await sync(service, body)
    }
    expect(await history()).toEqual(['Two.', 'Three.', 'Four.'].map(text))
    await makeService().sync()
    expect(await history()).toEqual(['Two.', 'Three.', 'Four.'].map(text))
    expect(await service.syncDeleteCustomSkill('local:alpha')).toBe(true)
    expect(await history()).toEqual([])
  })

  it('protects the active swap when cleanup runs before the old folder moves', async () => {
    const service = makeService()
    const dir = await sync(service, 'One.')
    let checked = false
    refuse.when = async (from, to) => {
      if (from !== path.dirname(dir) || checked) return false
      checked = true
      const pending = path.dirname(to)
      await utimes(pending, 1, 1)
      clock += week + 1
      await service.sync()
      expect(await skillText(path.join(pending, 'incoming', 'alpha'))).toBe(text('Peer.'))
      return false
    }
    await sync(service, 'Peer.', original)
    expect(checked).toBe(true)
    expect(await skillText(dir)).toBe(text('Peer.'))
    expect(await history()).toEqual([text('One.')])
  })

  it('recovers the newest interrupted swap after the old store was swept', async () => {
    const service = makeService()
    const dir = await sync(service, 'One.')
    const target = path.dirname(dir)
    const interrupt = async (host: MarketSkillsService, draft: string) => {
      await writeFile(path.join(dir, 'SKILL.md'), text(draft))
      const digest = customSkillFilesDigest([{ relativePath: 'SKILL.md', content: text(draft) }])
      refuse.when = (_, to) => to === target
      await expect(sync(host, 'Peer.', digest)).rejects.toThrow()
      refuse.when = () => false
    }
    await interrupt(service, 'First.')
    clock += 1000
    await mkdir(dir, { recursive: true })
    const next = makeService()
    await writeFile(path.join(dir, 'SKILL.md'), text('Second.'))
    await next.sync()
    await interrupt(next, 'Second.')
    clock += 60 * 60 * 1000
    expect(await readdir(market('skills'))).toEqual([])
    expect(await history()).toEqual(['First.', 'Second.'].map(text))
    await makeService().sync()
    expect(await skillText(dir)).toBe(text('Second.'))
  })

  it('still restores an interrupted replacement in the old format', async () => {
    const service = makeService()
    const dir = await sync(service, 'One.')
    const target = path.dirname(dir)
    await rename(
      target,
      market('skills', `.replaced-${path.basename(target)}-${clock}-111111111111`),
    )
    await makeService().sync()
    expect(await skillText(dir)).toBe(text('One.'))
  })

  it('takes the latest displaced folder from older checking directories', async () => {
    const service = makeService()
    const dir = await sync(service, 'One.')
    const target = path.dirname(dir)
    for (const [prefix, body] of [
      ['a', 'First.'],
      ['b', 'Latest.'],
    ] as const) {
      const id = prefix.repeat(8) + '-1234-1234-1234-123456789abc'
      const parent = market('skills', `.checking-${id}-${path.basename(target)}`)
      await mkdir(path.join(parent, 'previous', 'alpha'), { recursive: true })
      await writeFile(path.join(parent, 'previous', 'alpha', 'SKILL.md'), text(body))
      clock += 1000
      const at = new Date(clock)
      await utimes(parent, at, at)
    }
    await rm(target, { recursive: true })
    await makeService().sync()
    expect(await skillText(dir)).toBe(text('Latest.'))
  })

  it('leaves a removed skill empty after a completed publication', async () => {
    const service = makeService()
    const dir = await sync(service, 'One.')
    await sync(service, 'Two.', original)
    await rm(path.dirname(dir), { recursive: true })
    await makeService().sync()
    expect(await readdir(market('skills'))).toEqual([])
    expect(await history()).toEqual([text('One.')])
  })

  it('checks the displaced folder after a save during a rename retry', async () => {
    const service = makeService()
    const dir = await sync(service, 'One.')
    let saved = false
    refuse.when = async (from) => {
      if (from !== path.dirname(dir) || saved) return false
      saved = true
      const temp = path.join(root, 'saved.md')
      await writeFile(temp, text('Edited.'))
      await rename(temp, path.join(dir, 'SKILL.md'))
      return true
    }
    await expect(sync(service, 'Peer.', original)).rejects.toThrow('local_change')
    expect(saved).toBe(true)
    expect(await skillText(dir)).toBe(text('Edited.'))
    expect(await readdir(market('skills'))).toEqual([path.basename(path.dirname(dir))])
  })

  it.each(['blocked', 'recreated'])(
    'keeps both copies when rollback is %s after a concurrent edit',
    async (failure) => {
      const service = makeService()
      const dir = await sync(service, 'One.')
      const target = path.dirname(dir)
      let moved = ''
      refuse.when = async (from, to) => {
        if (from === target) {
          moved = to
          await writeFile(path.join(dir, 'SKILL.md'), text('My draft.'))
        }
        if (to !== target) return false
        if (failure === 'recreated') {
          await mkdir(dir, { recursive: true })
          await writeFile(path.join(dir, 'SKILL.md'), text('More edits.'))
          return false
        }
        return true
      }
      await expect(sync(service, 'Peer.', original)).rejects.toThrow()
      expect(await skillText(path.join(moved, 'alpha'))).toBe(text('My draft.'))
      const pending = path.dirname(moved)
      clock += 60 * 60 * 1000
      expect(await skillText(path.join(pending, 'incoming', 'alpha'))).toBe(text('Peer.'))
      await service.sync()
      refuse.when = () => false
      await makeService().sync()
      if (failure === 'blocked') {
        expect(await skillText(dir)).toBe(text('My draft.'))
      } else {
        expect(await skillText(dir)).toBe(text('More edits.'))
        expect(await skillText(path.join(moved, 'alpha'))).toBe(text('My draft.'))
        expect(await skillText(path.join(pending, 'incoming', 'alpha'))).toBe(text('Peer.'))
      }
    },
  )

  it('keeps the skill when the new files cannot be put in place', async () => {
    const service = makeService()
    const dir = await sync(service, 'One.')
    const folder = path.dirname(dir)
    refuse.when = intoPlace(folder)
    await expect(sync(service, 'Two.')).rejects.toThrow('EPERM')
    expect(await skillText(dir)).toBe(text('One.'))
    expect(await readdir(market('skills'))).toEqual([path.basename(folder)])

    refuse.when = () => false
    expect(await sync(service, 'Two.')).toBe(dir)
    expect(await skillText(dir)).toBe(text('Two.'))
    expect(await readdir(market('skills'))).toEqual([path.basename(folder)])
  })

  it('tries again when a rename is refused for a moment', async () => {
    const service = makeService()
    const dir = await sync(service, 'One.')
    let left = 2
    const last = intoPlace(path.dirname(dir))
    refuse.when = (from, to) => last(from, to) && left-- > 0
    await sync(service, 'Two.')
    expect(await skillText(dir)).toBe(text('Two.'))
  })

  it('keeps the copy it cannot put back, says where, and restores it at the next start', async () => {
    const service = makeService()
    const dir = await sync(service, 'One.')
    const folder = path.dirname(dir)
    refuse.when = (_, to) => to === folder
    const error = await sync(service, 'Two.').catch((reason: unknown) => reason as Error)
    const [copy, ...others] = await readdir(market('skill-history'))
    expect(others).toEqual([])
    const previous = market('skill-history', copy!, 'previous')
    expect((error as Error).message).toContain(previous)
    expect(await skillText(path.join(previous, 'alpha'))).toBe(text('One.'))
    await service.sync()
    expect(await readdir(market('skill-history'))).toEqual([copy])

    refuse.when = () => false
    await makeService().sync()
    expect(await skillText(dir)).toBe(text('One.'))
    expect(await readdir(market('skills'))).toEqual([path.basename(folder)])
  })

  it('brings no copy back for a skill that was deleted', async () => {
    const service = makeService()
    const dir = await sync(service, 'One.')
    const folder = path.dirname(dir)
    refuse.when = (_, to) => to === folder
    await expect(sync(service, 'Two.')).rejects.toThrow()
    refuse.when = () => false
    await service.syncDeleteCustomSkill('local:alpha')
    expect(await readdir(market('skills'))).toEqual([])
    await makeService().sync()
    expect(await readdir(market('skills'))).toEqual([])
    await sync(service, 'Three.')
    expect(await skillText(dir)).toBe(text('Three.'))
  })

  it('deletes a skill once the change under way is done, and leaves nothing of it', async () => {
    const service = makeService()
    const last = intoPlace(path.dirname(await sync(service, 'One.')))
    let left = 2
    const swapping = new Promise<void>((resolve) => {
      refuse.when = (from, to) => {
        if (!last(from, to)) return false
        resolve()
        return left-- > 0
      }
    })
    const change = sync(service, 'Two.')
    await swapping
    expect(await service.syncDeleteCustomSkill('local:alpha')).toBe(true)
    await change
    expect(await readdir(market('skills'))).toEqual([])
  })

  it('deletes a skill whose failed change still cannot be put back', async () => {
    const service = makeService()
    const folder = path.dirname(await sync(service, 'One.'))
    refuse.when = (_, to) => to === folder
    await expect(sync(service, 'Two.')).rejects.toThrow()
    expect(await service.syncDeleteCustomSkill('local:alpha')).toBe(true)
    expect(await readdir(market('skills'))).toEqual([])
  })
})

describe('a Marketplace skill whose update was cut off', () => {
  const ID = 'kettu:lst-made-up'
  const add = (service: MarketSkillsService) =>
    service.add({ kind: 'kettu', id: 'lst-made-up' }, async (skill) => {
      kept = [skill]
    })

  /** Updates to `next`, stopped with the skill out of its place and nothing put back. */
  async function cutOff(service: MarketSkillsService, next: string): Promise<string> {
    const dir = service.managedSkillDir(kept[0]!)
    const folder = path.dirname(dir)
    version = next
    refuse.when = (_, to) => to === folder
    await expect(add(service)).rejects.toThrow()
    refuse.when = () => false
    await service.flush()
    expect(await readdir(market('skills'))).toEqual([])
    return dir
  }

  it('has the version its settings name again after a restart', async () => {
    const first = makeService()
    kept = [await add(first)]
    const dir = await cutOff(first, '2.0.0')
    const second = makeService()
    await second.sync()
    expect(await skillText(dir)).toBe(text('Version 1.0.0'))

    // The same with the backup of an earlier update, which goes back to be the backup.
    await add(second)
    expect(kept[0]!.version).toBe('2.0.0')
    await second.flush()
    await cutOff(second, '3.0.0')
    const third = makeService()
    await third.sync()
    expect(await skillText(dir)).toBe(text('Version 2.0.0'))
    expect(await readdir(market('skill-rollbacks'))).toEqual([path.basename(path.dirname(dir))])
    const back = await third.rollBackSkill(ID)
    expect(back.version).toBe('1.0.0')
    expect(await skillText(dir)).toBe(text('Version 1.0.0'))
  })

  it('does not take an earlier version for the one that is missing', async () => {
    const service = makeService()
    kept = [await add(service)]
    version = '2.0.0'
    await add(service)
    await service.flush()
    await rm(path.dirname(service.managedSkillDir(kept[0]!)), { recursive: true })
    await makeService().sync()
    expect(await readdir(market('skills'))).toEqual([])
    expect(await readdir(market('skill-rollbacks'))).toHaveLength(1)
  })

  it('leaves the folders of others in the store alone', async () => {
    const mine = market('skills', '.replaced-notes')
    await mkdir(mine, { recursive: true })
    await writeFile(path.join(mine, 'a.txt'), 'a')
    await rename(mine, market('skills', '.replaced-by-me'))
    await makeService().sync()
    expect(await readdir(market('skills', '.replaced-by-me'))).toEqual(['a.txt'])
  })
})
