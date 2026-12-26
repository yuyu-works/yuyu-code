import type { RemoteServer } from './server'

/** A confirmation can still revoke a grant after the connection has left the server. */
export class PairingHandoff {
  private readonly pending = new Set<Promise<unknown>>()

  track<T>(work: Promise<T>): Promise<T> {
    this.pending.add(work)
    const done = () => this.pending.delete(work)
    void work.then(done, done)
    return work
  }

  async drain(): Promise<void> {
    // A closing connection can start a rollback while its approval is being written.
    while (this.pending.size) await Promise.allSettled(this.pending)
  }

  async reset(
    server: RemoteServer,
    connections: Iterable<{ cancelConfirmation(): void }>,
  ): Promise<void> {
    const { devices, activity, twoWay, pairing, discovery } = server.options
    // Staged return devices are absent from list(). Cancel them before the first await.
    twoWay?.cancel()
    pairing.stop()
    discovery?.stop()
    for (const connection of connections) connection.cancelConfirmation()
    await this.drain()
    for (const device of devices.list()) await server.removeDevice(device.id, 'reset')
    await devices.clearRemoved()
    // Keep the writer and its retry alive until the empty snapshot is on disk.
    if (!(await devices.flushWritten())) throw new Error('Could not clear paired devices')
    const [written] = await Promise.all([devices.release(), activity.flush()])
    if (!written) throw new Error('Could not finish writing paired devices')
  }
}
