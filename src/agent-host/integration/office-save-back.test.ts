import { readFile, stat, truncate, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { expect, it, onTestFinished } from 'vitest'
import { DISK_FILE_BYTES } from '@shared/artifact-files'
import { startTestHost } from '../testing/harness'

it('passes the selected Office head and confirmed disk copy through the host', async () => {
  const host = await startTestHost()
  onTestFinished(() => host.stop())
  const window = host.connect()
  const { path: projectPath } = await window.request('projects.add', { path: host.project })
  const file = path.join(projectPath, 'data.csv')
  const original = 'A,B\n1,2\n'
  await writeFile(file, original)
  const { id } = await window.request('artifacts.openOfficeFile', {
    projectPath,
    path: 'data.csv',
    sync: false,
  })
  await window.request('artifacts.restoreVersion', { id, version: 1, baseVersion: 1 })
  const selected = { id, version: 1, expectedHead: 2, sync: true }
  await expect(
    window.request('artifacts.saveBack', { ...selected, expectedHead: 1, sync: false }),
  ).rejects.toMatchObject({ code: 'invalid_params' })

  // A selected version alone never confirms replacement of the current disk copy.
  const external = 'A,B\nexternal,edit\n'
  await writeFile(file, external)
  await expect(
    window.request('artifacts.saveBack', { ...selected, replace: true }),
  ).rejects.toMatchObject({ code: 'invalid_params' })
  expect(await readFile(file, 'utf8')).toBe(external)

  await truncate(file, DISK_FILE_BYTES + 1)
  const { mtimeMs: mtime, size } = await stat(file)
  const confirmedStamp = { mtime, size }
  await expect(window.request('artifacts.saveBack', selected)).rejects.toMatchObject({
    code: 'conflict',
    data: { currentStamp: confirmedStamp },
  })
  await expect(
    window.request('artifacts.saveBack', { ...selected, replace: true, confirmedStamp }),
  ).resolves.toEqual({ path: 'data.csv' })
  expect(await readFile(file, 'utf8')).toBe(original)
})
