// Inject only into the disposable profiling build. The host captures console output.
export function traceReads() {
  return {
    name: 'trace-thread-reads',
    enforce: 'pre',
    transform(source, id) {
      if (!id.endsWith('/threads/store.ts')) return
      const call = (op) =>
        `process.stdout.write(JSON.stringify({ op: '${op}', sessionId, stack: new Error().stack })+'\\n');`
      const code = source
        .replace(
          "return this.request({ op: 'load'",
          call('load') + "return this.request({ op: 'load'",
        )
        .replace(
          "return this.read({ op: 'window'",
          call('window') + "return this.read({ op: 'window'",
        )
        .replace(
          "if (reply.encoding === 'thread-load')",
          `
          if (pending && ['load','window'].includes(pending.op)){
            const v = reply.value
            const chunks = v?.entryChunks
            const bytes = chunks ? chunks.reduce((s,c)=>s+c.length,0) : Buffer.byteLength(JSON.stringify(v?.entries ?? []))
            const left = v?.window?.left ?? v?.left ?? []
            const packed = v?.window?.idChunks
            const idBytes = packed ? packed.reduce((s,c)=>s+c.length,0) : Buffer.byteLength(JSON.stringify(left))
            process.stdout.write(JSON.stringify({op:pending.op,session:v?.sessionId,entries:v?.entryCount ?? v?.entries?.length,bytes,ids:packed ? undefined : left.length,idBytes})+'\\n')
          }
          if (reply.encoding === 'thread-load')`,
        )
        .replace(
          'const chunks = payload.entryChunks',
          'let elapsed=0; const chunks = payload.entryChunks',
        )
        .replace('const chunk = chunks[c]!', 'const t=performance.now(); const chunk = chunks[c]!')
        .replace(
          '    }\n  }\n  if (entries.length !== payload.entryCount)',
          `
           }
           elapsed+=performance.now()-t
          }
          process.stdout.write(JSON.stringify({session:payload.sessionId,elapsed})+'\\n')
          if (entries.length !== payload.entryCount)`,
        )
        .replace(
          'appendWindowIds(left, ids[i]!)',
          `
          const start=performance.now()
          appendWindowIds(left,ids[i])
          process.stdout.write(JSON.stringify({session:payload.sessionId,idsSoFar:left.length,idsMs:performance.now()-start})+'\\n')`,
        )
      if (
        !code.includes('const idBytes') ||
        !code.includes('elapsed+=') ||
        !code.includes(call('load')) ||
        !code.includes(call('window'))
      )
        throw new Error('Thread read probe did not match')
      return code
    },
  }
}
