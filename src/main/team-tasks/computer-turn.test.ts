import { expect, it, vi } from 'vitest'
import { generateUuidV4 } from '@shared/teams'
import { takeComputerTurn } from './computer-turn'

// Only there a task runs on its own.
it.runIf(process.platform === 'linux')('gives a turn to one at a time, by its name', async () => {
  const name = generateUuidV4()
  const release = await takeComputerTurn(name)
  expect(release).toBeTypeOf('function')
  expect(await takeComputerTurn(name)).toBeNull()
  const other = await takeComputerTurn(generateUuidV4())
  expect(other).toBeTypeOf('function')
  other!()
  release!()
  await vi.waitFor(async () => {
    const again = await takeComputerTurn(name)
    expect(again).toBeTypeOf('function')
    again!()
  })
})
