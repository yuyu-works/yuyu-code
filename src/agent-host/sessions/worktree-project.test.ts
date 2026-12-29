import { expect, it } from 'vitest'
import type { Platform } from '@shared/platform'
import { isInside, pathKey } from '../paths'
import type { SessionRecord } from '../storage'
import { worktreeProjectLookup } from './worktree-records'

type RecordPaths = Pick<SessionRecord, 'projectPath' | 'worktree'>

// The original single-folder scan, including its first-match rule.
function scan(records: RecordPaths[], folder: string, platform: Platform): string | null {
  const key = pathKey(folder, platform)
  for (const { projectPath, worktree } of records) {
    if (!worktree || worktree.path === '') continue
    if (pathKey(worktree.path, platform) === key) return projectPath
    if (worktree.cwd && pathKey(worktree.cwd, platform) === key) return projectPath
    if (worktree.repositories && worktree.repositories.length > 0) {
      if (isInside(folder, worktree.path, platform)) return projectPath
      if (
        worktree.repositories.some(
          (repo) => pathKey(repo.path, platform) === key || isInside(folder, repo.path, platform),
        )
      ) {
        return projectPath
      }
    }
  }
  return null
}

function record(projectPath: string, path: string, ...roots: string[]): RecordPaths {
  const base = 'main'
  const baseOid = 'a'.repeat(40)
  return {
    projectPath,
    worktree: {
      path,
      branch: 'topic',
      base,
      baseOid,
      repositories: roots.map((root) => ({ path: root, repo: projectPath, base, baseOid })),
    },
  }
}

it.each(['linux', 'win32'] as const)('matches the original worktree scan on %s', (platform) => {
  const root = platform === 'win32' ? 'C:/Work' : '/Work'
  const records: RecordPaths[] = [{ projectPath: root }, record(root, '', root)]
  const folders: string[] = []
  for (let i = 0; i < 40; i++) {
    const tree = `${root}/task${i}`
    const repo = `${root}/repo${i}`
    const cwd = `${root}/cwd${i}`
    const session = record(`project${i}`, tree, repo, `${tree}/linked`)
    session.worktree!.cwd = cwd
    if (i % 2 === 0) session.worktree!.removed = 'worktree'
    if (i % 3 === 0) delete session.worktree!.repositories
    if (i % 3 === 1) session.worktree!.repositories = []
    const nested = record(`nested${i}`, `${tree}/inner`, `${repo}/inner`)
    if (i % 2 === 0) records.push(session, nested)
    else records.push(nested, session)
    for (const path of [tree, repo, cwd, `${tree}/linked`, `${tree}/inner`, `${repo}/inner`]) {
      for (const suffix of ['', '/', '/file', '/..notes', 'x', '/a/../b', '/inner', '/inner/x']) {
        folders.push(path + suffix)
      }
      folders.push(path.toUpperCase(), path.toLowerCase() + '/child')
    }
  }
  const lookup = worktreeProjectLookup(records, platform)
  expect(folders.map(lookup)).toEqual(folders.map((folder) => scan(records, folder, platform)))
})

it('keeps separate first matches for a root and for its descendants', () => {
  const records = [record('single', '/a/b'), record('multi', '/a/b', '/repo')]
  const lookup = worktreeProjectLookup(records, 'linux')
  expect(lookup('/a/b')).toBe('single')
  expect(lookup('/a/b/..notes')).toBe('multi')
  expect(lookup('/a/bc')).toBeNull()
})

it('uses platform roots, preserves exact-only paths and does not reuse an earlier read', () => {
  const records = [
    record('share', '//Server/Share', '//server/other/repo'),
    record('drive', 'D:/', 'C:/repo'),
    record('later', 'd:/deep/sub'),
    record('single', 'E:/Only'),
  ]
  const folders = [
    '//server/share',
    '\\\\SERVER\\SHARE\\..notes',
    '//server/other/repo/a',
    '//server/others/repo/a',
    'D:/',
    'd:/deep/sub',
    'D:/deep',
    'C:/repo/child',
    'E:/only',
    'E:/only/child',
    'file:///D:/deep',
    'file:///E:/only',
  ]
  const lookup = worktreeProjectLookup(records, 'win32')
  expect(folders.map(lookup)).toEqual(folders.map((folder) => scan(records, folder, 'win32')))
  records[3]!.worktree!.path = 'E:/moved'
  const next = worktreeProjectLookup(records, 'win32')
  expect(next('E:/only')).toBeNull()
  expect(next('E:/moved')).toBe('single')
  expect(worktreeProjectLookup([record('root', '/', '/a')], 'linux')('/..notes')).toBe('root')
})
