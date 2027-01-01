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
  build: {
    ...build,
    outDir: resolve('out/memory'),
    rolldownOptions: {
      ...options,
      input: { ...input, profile: resolve('tools/memory/profile.mjs') },
    },
  },
}
