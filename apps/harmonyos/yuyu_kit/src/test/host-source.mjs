// Runs the desktop host's own TypeScript inside these tests, so a request is judged by the code that
// will judge it on the computer. These tests install no packages: a package the host imports is replaced
// by a stand-in that modules may set up as they load, and that throws when a check calls it later.

import { existsSync, readFileSync } from 'node:fs';
import { registerHooks, stripTypeScriptTypes } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';

const LOADED = Symbol.for('host-source.loaded');
const src = new URL('../../../../../src/', import.meta.url).href;

function sourceFile(url) {
  const path = fileURLToPath(url);
  const found = [path, `${path}.ts`, `${path}/index.ts`].find((file) => /\.(ts|json)$/.test(file) && existsSync(file));
  return found && pathToFileURL(found).href;
}

/** A module with every name `parent` imports from `specifier`. */
function standIn(specifier, parent) {
  const names = new Set();
  const source = readFileSync(fileURLToPath(parent), 'utf8');
  for (const [, list, from] of source.matchAll(/\bimport\s+(?!type\b)[^;'"{]*\{([^}]*)\}\s*from\s*['"]([^'"]+)['"]/g)) {
    if (from !== specifier) continue;
    for (const name of list.replace(/\/\/.*$/gm, '').split(',').map((part) => part.trim())) {
      if (name !== '' && !name.startsWith('type ')) names.add(name.split(/\s+as\s+/)[0]);
    }
  }
  const code = `
const missing = new Proxy(function () {}, {
  get: (target, key) => typeof key === 'symbol' ? undefined : missing,
  apply: () => {
    if (globalThis[Symbol.for('host-source.loaded')]) throw new Error(${JSON.stringify(`${specifier} is not installed here`)});
    return missing;
  },
  construct: () => missing,
});
export default missing;
${[...names].map((name) => `export const ${name} = missing;`).join('\n')}`;
  return `data:text/javascript,${encodeURIComponent(code)}`;
}

/** The bundler lets a module import a JSON file's keys by name. */
function jsonModule(text) {
  const names = Object.keys(JSON.parse(text)).filter((key) => /^[a-zA-Z_$][\w$]*$/.test(key));
  return `const json = ${text};\nexport default json;\n${
    names.map((name, index) => `const v${index} = json.${name}; export { v${index} as ${name} };`).join('\n')}`;
}

registerHooks({
  resolve(specifier, context, next) {
    if (!context.parentURL?.startsWith(src) || specifier.startsWith('node:')) return next(specifier, context);
    const local = specifier.startsWith('@shared/') ? new URL(`shared/${specifier.slice(8)}`, src).href
      : specifier.startsWith('.') ? new URL(specifier, context.parentURL).href : undefined;
    if (local === undefined) {
      return { url: standIn(specifier, context.parentURL), format: 'module', shortCircuit: true };
    }
    const url = sourceFile(local);
    if (url === undefined) return next(specifier, context);
    return { url, format: 'module', shortCircuit: true };
  },
  load(url, context, next) {
    if (!url.startsWith(src) && !url.endsWith('.json')) return next(url, context);
    const text = readFileSync(fileURLToPath(url), 'utf8');
    const source = url.endsWith('.json') ? jsonModule(text) : stripTypeScriptTypes(text, { mode: 'transform' });
    return { format: 'module', source, shortCircuit: true };
  },
});

/** Imports one of the host's modules by its path under `src/`. */
export async function hostModule(path) {
  globalThis[LOADED] = false;
  try {
    return await import(src + path);
  } finally {
    globalThis[LOADED] = true;
  }
}
