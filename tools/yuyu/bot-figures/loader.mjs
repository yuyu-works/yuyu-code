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

const RESERVED = new Set(
  (
    'await break case catch class const continue debugger default delete do else enum export extends ' +
    'false finally for function if implements import in instanceof interface let new null package ' +
    'private protected public return static super switch this throw true try typeof var void while with yield'
  ).split(' '),
)

// Use aliases so even a key named "data" or "arguments" needs no local binding of that name.
function jsonModule(source) {
  const value = JSON.parse(source)
  const lines = [`const data = JSON.parse(${JSON.stringify(source)})`, 'export default data']
  if (value && typeof value === 'object') {
    for (const key of Object.keys(value)) {
      if (!/^[$_\p{ID_Start}][$\u200C\u200D\p{ID_Continue}]*$/u.test(key) || RESERVED.has(key))
        continue
      const local = `item${lines.length}`
      lines.push(`const ${local} = data.${key}`, `export { ${local} as ${key} }`)
    }
  }
  return lines.join('\n')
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
          source: jsonModule(readFileSync(file, 'utf8')),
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
