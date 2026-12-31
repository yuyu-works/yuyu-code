import { expect, it } from 'vitest'
import { ignoredPaths } from './ignored-files'

const nfc = 'caf\u00e9/build'
const nfd = 'cafe\u0301/build'

async function matches(platform: 'darwin' | 'linux', git: string, disk: string) {
  const configs = new Set([disk + '/.env', disk + '-other/.env.local'])
  const files = []
  for await (const file of ignoredPaths('.', [git + '/'], configs, platform)) files.push(file)
  return files
}

it('matches both accent spellings on macOS but yields only original names inside the folder', async () => {
  expect(await matches('darwin', nfc, nfd)).toEqual([nfd + '/.env'])
  expect(await matches('darwin', nfd, nfc)).toEqual([nfc + '/.env'])
})

it('keeps distinct names separate on Linux', async () => {
  expect(await matches('linux', nfc, nfd)).toEqual([])
  expect(await matches('linux', nfd, nfc)).toEqual([])
  expect(await matches('linux', nfd, nfd)).toEqual([nfd + '/.env'])
})
