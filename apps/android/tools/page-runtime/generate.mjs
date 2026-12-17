// 打包主机端 artifact page runtime 到 Android assets/page-runtime.js
// 用法：node tools/page-runtime/generate.mjs <Kettu 仓库路径>
import { execFileSync } from 'node:child_process'
import { writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const kettu = resolve(process.argv[2] ?? '')
const out = join(fileURLToPath(new URL('../../app/src/main/assets/', import.meta.url)), 'page-runtime.js')
const { build } = createRequire(join(kettu, 'package.json'))('vite')

const built = await build({
  configFile: false,
  root: kettu,
  cacheDir: join(tmpdir(), 'kettu-page-runtime-android'),
  logLevel: 'warn',
  publicDir: false,
  build: {
    write: false,
    minify: true,
    target: 'es2022',
    lib: { entry: join(kettu, 'src/shared/artifact-runtime/runtime.ts'), formats: ['iife'], name: '__kettuRuntime' },
  },
})
const code = (Array.isArray(built) ? built[0] : built).output[0].code
if (/<\/script/i.test(code)) throw new Error('page-runtime 包含非法 </script')
const source = execFileSync('git', ['-C', kettu, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim()
writeFileSync(out, `// Built from KettuAI/Kettu ${source} by tools/page-runtime/generate.mjs.\n${code.trim()}\n`)
console.log(`已写入 ${out}`)
