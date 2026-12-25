import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import ts from 'typescript'
import { PLUGIN_SCRIPT_LIMIT_BYTES } from '@shared/plugin-host'

export class KitError extends Error {}

/** Only the selected source and the kit's own declarations exist to the compiler. */
export function compile(api: string, name: string, source: string): string {
  const options: ts.CompilerOptions = {
    target: ts.ScriptTarget.ES2022,
    lib: ['lib.es2022.d.ts'],
    module: ts.ModuleKind.CommonJS,
    strict: true,
    types: [],
    allowJs: true,
    checkJs: true,
    skipLibCheck: true,
    removeComments: true,
    outDir: '/build',
  }
  const files = new Map([
    ['/' + name, source],
    ['/index.d.ts', readFileSync(join(api, 'index.d.ts'), 'utf8')],
    ['/files.d.ts', readFileSync(join(api, 'files.d.ts'), 'utf8')],
    ['/v2.d.ts', readFileSync(join(api, 'v2.d.ts'), 'utf8')],
  ])
  const lib = dirname(ts.getDefaultLibFilePath(options))
  function read(path: string): string | undefined {
    if (/^\/lib\.[a-z0-9.]+\.d\.ts$/.test(path)) {
      if (!files.has(path)) files.set(path, readFileSync(join(lib, path.slice(1)), 'utf8'))
    }
    return files.get(path)
  }
  let js = ''
  const program = ts.createProgram([...files.keys()], options, {
    getCurrentDirectory: () => '/',
    getDefaultLibFileName: () => '/lib.es2022.d.ts',
    getCanonicalFileName: (file) => file,
    useCaseSensitiveFileNames: () => true,
    getNewLine: () => '\n',
    fileExists: (file) => read(file) !== undefined,
    readFile: read,
    getSourceFile(file, target) {
      const text = read(file)
      return text === undefined ? undefined : ts.createSourceFile(file, text, target)
    },
    writeFile(_file, text) {
      js = text
    },
  })
  const input = program.getSourceFile('/' + name)!
  if (
    ts.isExternalModule(input) ||
    input.referencedFiles.length ||
    input.typeReferenceDirectives.length
  ) {
    throw new KitError(name + ': use one script without imports or file references.')
  }
  const [error] = ts.getPreEmitDiagnostics(program)
  if (error) {
    const file = error.file ?? input
    const pos = file.getLineAndCharacterOfPosition(error.start ?? 0)
    const message = ts.flattenDiagnosticMessageText(error.messageText, ' ')
    throw new KitError(`${name}:${pos.line + 1}:${pos.character + 1} TS${error.code}: ${message}`)
  }
  program.emit(input)
  if (!js || Buffer.byteLength(js) > PLUGIN_SCRIPT_LIMIT_BYTES)
    throw new KitError(name + ': missing or oversized script.')
  return js
}
