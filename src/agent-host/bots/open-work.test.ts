// yuyu: Whether what the Bots still have to do could all be read. Nothing is archived on its own
// while it could not, since a chat whose work is still open has to stay.
import { mkdir, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { tempFolder } from '../testing/temp'
import { BotStorage } from './storage'

describe.each(['requests', 'handoffs'])('the ledger of the %s', (name) => {
  it.each<[string, string | null, boolean]>([
    ['not there yet', null, false],
    ['empty', `{ "version": 1, "${name}": [] }`, false],
    ['with an entry that does not parse', `{ "version": 1, "${name}": [{}] }`, true],
    ['without its list', '{ "version": 1 }', true],
    ['cut off', '{ "version": 1, ', true],
    ['with nothing in the file', '', true],
  ])('%s', async (_state, text, unread) => {
    const dir = await tempFolder('yuyu-open-work-')
    if (text !== null) {
      await mkdir(path.join(dir, 'state'))
      await writeFile(path.join(dir, 'state', `bots-${name}.json`), text)
    }
    const storage = new BotStorage(dir, () => {})
    await storage.loadRequests()
    await storage.loadHandoffLedger()
    expect(storage.workUnread).toBe(unread)
  })
})
