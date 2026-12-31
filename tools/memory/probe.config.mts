// MEMORY_PROBE=host or window. Run with pnpm exec vitest run -c tools/memory/probe.config.mts.
// Use a separate fork so only the workload and its dependencies are measured.
import base from '../../vitest.config.mts'

const probe = process.env.MEMORY_PROBE
if (probe !== 'window' && probe !== 'host') throw new Error('Set MEMORY_PROBE to host or window')

export default {
  ...base,
  test: {
    ...base.test,
    projects: undefined,
    pool: 'forks',
    execArgv: ['--expose-gc', '--max-old-space-size=4096'],
    environment: probe === 'window' ? 'happy-dom' : 'node',
    setupFiles: [
      'tools/testing/setup.mts',
      ...(probe === 'window' ? ['src/renderer/src/smoke/setup.ts'] : []),
    ],
    include: [`tools/memory/${probe}.mts`],
    testTimeout: 300_000,
  },
}
