// @ts-check
// Runs the app's own TypeScript in a tool, without a build and on Node.js alone, so that what the
// tool checks is what the app does, also where a key is and no package may run.

import { readFileSync } from 'node:fs'
import { registerHooks, stripTypeScriptTypes } from 'node:module'
import { fileURLToPath } from 'node:url'

const ROOT = new URL('../../', import.meta.url)

let ready = false
function takeTypeScript() {
  if (ready) return
  ready = true
  registerHooks({
    resolve(specifier, context, next) {
      if (specifier.startsWith('@shared/')) {
        const file = `src/shared/${specifier.slice('@shared/'.length)}.ts`
        return next(new URL(file, ROOT).href, context)
      }
      const inApp = context.parentURL?.endsWith('.ts') && /^\.{1,2}\//.test(specifier)
      return next(inApp && !/\.\w+$/.test(specifier) ? `${specifier}.ts` : specifier, context)
    },
    load(url, context, next) {
      if (url.endsWith('.json'))
        return next(url, { ...context, importAttributes: { type: 'json' } })
      if (!url.endsWith('.ts')) return next(url, context)
      const source = stripTypeScriptTypes(readFileSync(fileURLToPath(url), 'utf8'), {
        mode: 'transform',
      })
      return { format: 'module', shortCircuit: true, source }
    },
  })
  // Node.js warns that taking types out is experimental.
  process.removeAllListeners('warning')
}

/**
 * A module of the app's that uses nothing but Node.js and others like it.
 * @param {string} file Its path in this repository
 * @returns {Promise<any>}
 */
export async function appCode(file) {
  takeTypeScript()
  return import(new URL(file, ROOT).href)
}
