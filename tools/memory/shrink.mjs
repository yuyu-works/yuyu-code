// Count successful PRAGMAs on the thread connections, not the search or Bot databases.
import { DatabaseSync } from 'node:sqlite'
import { workerData } from 'node:worker_threads'

const exec = DatabaseSync.prototype.exec
DatabaseSync.prototype.exec = function (sql) {
  const result = exec.call(this, sql)
  if (sql === 'PRAGMA shrink_memory' && this.location() === workerData.file) {
    Atomics.add(workerData.counters, workerData.reader ? 1 : 0, 1)
  }
  return result
}
