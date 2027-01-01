import { Worker } from 'node:worker_threads'

// Database scans create short-lived rows in each isolate. Bound the nursery while leaving
// old space available for large history reads and imports.
export function databaseWorker(path: string, workerData: unknown): Worker {
  return new Worker(path, { workerData, resourceLimits: { maxYoungGenerationSizeMb: 16 } })
}
