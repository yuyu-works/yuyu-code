import { execFile } from 'node:child_process'
import { expect, it, vi } from 'vitest'
import { isMacScreenLocked } from './screen-lock'

vi.mock('node:child_process', () => ({ execFile: vi.fn() }))

it.each([
  ['<key>IOConsoleLocked</key>\n\t<true/>', true],
  ['<key>IOConsoleLocked</key>\n\t<false/>', false],
  // No word on the lock is not a word that there is none.
  ['<key>IOConsoleUsers</key>\n\t<array/>', null],
  ['', null],
])('reads from %j that the Mac is locked: %s', async (stdout, locked) => {
  vi.mocked(execFile).mockImplementationOnce(((
    _file: string,
    _args: string[],
    _options: object,
    done: (error: null, result: { stdout: string }) => void,
  ) => done(null, { stdout })) as never)
  await expect(isMacScreenLocked()).resolves.toBe(locked)
})
