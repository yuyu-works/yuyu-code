import { readFileSync, readdirSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { defineConfig } from 'vite'
import { standaloneThirdPartyNotices } from '../../build/third-party-notices.ts'

const root = fileURLToPath(new URL('../../../', import.meta.url))
const resolve = createRequire(import.meta.url).resolve
const api = join(root, 'packages/plugin-api')
const ts = dirname(resolve('typescript/package.json'))

export default defineConfig({
  root,
  publicDir: false,
  envDir: false,
  resolve: { alias: { '@shared': join(root, 'src/shared') } },
  ssr: { noExternal: true },
  plugins: [
    standaloneThirdPartyNotices(root, ['typescript']),
    {
      name: 'yuyu:plugin-kit',
      generateBundle() {
        const add = (fileName, file) =>
          this.emitFile({ type: 'asset', fileName, source: readFileSync(file) })
        add('quickjs.wasm', resolve('@jitl/quickjs-wasmfile-release-sync/wasm'))
        add('LICENSE', join(root, 'LICENSE'))
        for (const name of [
          'index.d.ts',
          'files.d.ts',
          'v2.d.ts',
          'testing.d.ts',
          'testing-fixtures.d.ts',
          'plugin.schema.json',
          'contract.json',
          'LICENSE',
          'kit.md',
        ]) {
          add('api/' + name, join(api, name))
        }
        for (const name of ['plugin.json', 'main.js', 'tests.json']) {
          add('template/' + name, join(api, 'compat/trial/image-studio', name))
        }
        for (const name of ['package.json', 'LICENSE.txt', 'ThirdPartyNoticeText.txt']) {
          add('node_modules/typescript/' + name, join(ts, name))
        }
        for (const name of readdirSync(join(ts, 'lib'))) {
          if (name === 'typescript.js' || /^lib\..*\.d\.ts$/.test(name)) {
            add('node_modules/typescript/lib/' + name, join(ts, 'lib', name))
          }
        }
      },
    },
  ],
  build: {
    ssr: true,
    outDir: join(root, 'out/plugin-kit'),
    emptyOutDir: true,
    reportCompressedSize: false,
    rolldownOptions: {
      input: join(root, 'src/agent-host/plugin-kit/cli.ts'),
      external: [/^node:/, 'typescript'],
      output: { format: 'cjs', entryFileNames: 'plugin.cjs' },
    },
  },
})
