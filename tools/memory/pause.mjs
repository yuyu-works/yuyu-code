// node --expose-gc --max-old-space-size=4096 tools/memory/pause.mjs
// Keep a mixed heap of independent tool results live across a full collection.
const entries = []
const mib = 1024 * 1024
while (process.memoryUsage().heapUsed < 1536 * mib) {
  for (let i = 0; i < 1024; i++) {
    const id = entries.length
    entries.push({
      id,
      kind: 'tool',
      content: [
        { type: 'markdown', markdown: JSON.parse(JSON.stringify(String(id).padEnd(2200, 'x'))) },
      ],
    })
  }
}
for (let i = 0; i < 3; i++) {
  const before = process.memoryUsage().heapUsed
  const start = performance.now()
  globalThis.gc()
  const elapsed = performance.now() - start
  console.log({ before, after: process.memoryUsage().heapUsed, elapsed, count: entries.length })
}
