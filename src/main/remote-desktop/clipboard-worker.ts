import { createHash } from 'node:crypto'
import { isMainThread, parentPort, workerData } from 'node:worker_threads'

// A Blob crosses threads by reference. Materialize its bytes once and transfer ownership back.
if (!isMainThread && parentPort && workerData instanceof Blob) {
  const port = parentPort
  void workerData.arrayBuffer().then((buffer) => {
    const bytes = new Uint8Array(buffer)
    const key = createHash('sha256').update(bytes).digest('hex')
    port.postMessage({ bytes, key }, [buffer])
  })
}

// Source tests import the module directly. The desktop bundle supplies the worker path.
export default ''
