import { traceReads } from './trace.mjs'
import { resolve } from 'node:path'
import daemon from '../../vite.daemon.config.mts'

const build = daemon.build!
const options = build.rolldownOptions!
const input = options.input
if (!input || typeof input !== 'object' || Array.isArray(input)) {
  throw new Error('Expected named daemon entry points')
}
export default {
  ...daemon,
  plugins: [...(daemon.plugins ?? []), process.env.TRACE_READS && traceReads()],
  build: {
    ...build,
    outDir: resolve('out/memory'),
    rolldownOptions: {
      ...options,
      input: {
        ...input,
        reads: resolve('tools/memory/reads.mjs'),
        profile: resolve('tools/memory/profile.mjs'),
      },
    },
  },
}
