// One team task at a time for an account on this computer, also between several copies of the app,
// each of which has a key of its own and so is another computer to the server.

import { createHash } from 'node:crypto'
import { createServer } from 'node:net'

/**
 * Takes the turn of `name`, or null while somebody has it. What it gives back ends the turn. The
 * system ends it with the process, so nothing is left over after a crash. Only Linux has names for
 * sockets that are no files, and only there a task runs on its own.
 */
export function takeComputerTurn(name: string): Promise<(() => void) | null> {
  const path = `\0yuyu-team-run-${createHash('sha256').update(name).digest('hex')}`
  return new Promise((resolve, reject) => {
    const server = createServer((socket) => socket.destroy())
    server.once('error', (error: NodeJS.ErrnoException) =>
      error.code === 'EADDRINUSE' ? resolve(null) : reject(error),
    )
    server.listen({ path, exclusive: true }, () => resolve(() => void server.close()))
  })
}
