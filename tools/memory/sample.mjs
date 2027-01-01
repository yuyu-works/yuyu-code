// --import in the host and each worker. Never inherit the caller's environment in the host.
import { renameSync, writeFileSync } from 'node:fs'
import { syncBuiltinESMExports } from 'node:module'
import { basename } from 'node:path'
import { monitorEventLoopDelay, PerformanceObserver } from 'node:perf_hooks'
import sqlite from 'node:sqlite'
import { writeHeapSnapshot } from 'node:v8'
import { BroadcastChannel, threadId, parentPort } from 'node:worker_threads'

const root = process.env.SAMPLE_ROOT
if (!root) throw new Error('Run through the synthetic host benchmark')
const channel = new BroadcastChannel('memory')
channel.unref()
const name = basename(process.argv[1], '.cjs') + '-' + threadId
const connections = new Set()
const opened = []
sqlite.DatabaseSync = class extends sqlite.DatabaseSync {
  constructor(path, options) {
    super(path, { ...options, allowExtension: true })
    this.loadExtension(root + '/cache.so')
    this.enableLoadExtension(false)
    opened.push(basename(path))
    connections.add(new WeakRef(this))
  }
}
syncBuiltinESMExports()
const delays = monitorEventLoopDelay({ resolution: 2 })
delays.enable()
let maxGC = 0
new PerformanceObserver((list) => {
  for (const entry of list.getEntries()) maxGC = Math.max(maxGC, entry.duration)
}).observe({ entryTypes: ['gc'] })
function measure({ data }) {
  const cache = []
  for (const ref of connections) {
    const db = ref.deref()
    if (db?.isOpen)
      cache.push([basename(db.location()), db.prepare('SELECT cache_bytes() AS n').get().n])
    else connections.delete(ref)
  }
  const info = {
    name,
    stage: data,
    ...process.memoryUsage(),
    peakKiB: process.resourceUsage().maxRSS,
    cpu: process.cpuUsage(),
    delay: delays.max / 1e6,
    maxGC,
    cache,
    opened,
    ops: Object.fromEntries(ops),
  }
  maxGC = 0
  delays.reset()
  ops.clear()
  if (data === 'snapshot') writeHeapSnapshot(root + '/' + name + '.heapsnapshot')
  const path = root + '/' + data + '-' + name + '.json'
  writeFileSync(path + '.tmp', JSON.stringify(info))
  renameSync(path + '.tmp', path)
}
channel.onmessage = measure
if (threadId === 0)
  process.on('message', (msg) => {
    if (msg.type === 'sample') {
      channel.postMessage(msg.stage)
      measure({ data: msg.stage })
    }
  })

const ops = new Map()
parentPort?.on('message', ({ op }) => {
  ops.set(op, (ops.get(op) ?? 0) + 1)
})
