// Lets Node import the renderer's TypeScript and TSX straight from src, as the desktop app's
// bundler would: the @renderer and @shared aliases, imports without an extension, JSON modules,
// and stylesheets, which only the page needs, as empty modules. `stub` swaps a module for another
// by its specifier and importer, for the parts that only work in a page.
import { existsSync, readFileSync, statSync } from 'node:fs'
import { registerHooks } from 'node:module'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import ts from 'typescript'

export const ROOT = fileURLToPath(new URL('../../../', import.meta.url))

const ALIASES = [
  ['@shared/', 'src/shared/'],
  ['@renderer/', 'src/renderer/src/'],
]
const ENDINGS = ['', '.ts', '.tsx', '/index.ts', '/index.tsx']
const EMPTY = 'data:text/javascript,export default {}'

function find(target) {
  for (const ending of ENDINGS) {
    const file = target + ending
    if (existsSync(file) && statSync(file).isFile()) return pathToFileURL(file).href
  }
  return null
}

/** @param {(specifier: string, importer: string) => string | null} [stub] */
export function useRendererSources(stub = () => null) {
  registerHooks({
    resolve(specifier, context, next) {
      const importer = context.parentURL?.startsWith('file:')
        ? fileURLToPath(context.parentURL)
        : ''
      const swapped = importer && stub(specifier, importer)
      if (swapped) return { url: swapped, shortCircuit: true }
      let target = null
      for (const [prefix, dir] of ALIASES) {
        if (specifier.startsWith(prefix)) target = join(ROOT, dir, specifier.slice(prefix.length))
      }
      if (!target && importer && /^\.\.?\//.test(specifier))
        target = resolve(dirname(importer), specifier)
      if (target?.endsWith('.css')) return { url: EMPTY, shortCircuit: true }
      const url = target && find(target)
      return url ? { url, shortCircuit: true } : next(specifier, context)
    },
    load(url, context, next) {
      if (!url.startsWith('file:')) return next(url, context)
      const file = fileURLToPath(url)
      if (file.endsWith('.json')) {
        return {
          format: 'module',
          source: `export default ${readFileSync(file, 'utf8')}`,
          shortCircuit: true,
        }
      }
      if (!/\.tsx?$/.test(file)) return next(url, context)
      const { outputText } = ts.transpileModule(readFileSync(file, 'utf8'), {
        fileName: file,
        compilerOptions: {
          module: ts.ModuleKind.ESNext,
          target: ts.ScriptTarget.ES2022,
          jsx: ts.JsxEmit.ReactJSX,
          verbatimModuleSyntax: true,
        },
      })
      return { format: 'module', source: outputText, shortCircuit: true }
    },
  })
}
