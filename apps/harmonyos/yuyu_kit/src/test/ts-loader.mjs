// Minimal Node.js ESM resolve hook so ArkTS extensionless relative imports (e.g. './BaseEncoding')
// resolve cleanly to '.ts' files during Node test execution without adding build tooling.

import { register } from 'node:module';
import { Socket } from 'node:net';

// Transports are injected. Fail a real dial before even resolving a hostname.
function offline() {
  throw new Error('HarmonyOS unit tests require an in-memory transport');
}
Socket.prototype.connect = offline;
globalThis.fetch = offline;
globalThis.WebSocket = offline;

// A failed test can leave a retry loop alive after the runner's per-test timeout.
setTimeout(() => {
  throw new Error('HarmonyOS tests did not finish within 90 seconds');
}, 90_000).unref();

const kitEntryUrl = new URL('../main/ets/index.ts', import.meta.url).href;

const hookSource = `
import { existsSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, resolve as resolvePath } from 'node:path';

const KIT_ENTRY_URL = ${JSON.stringify(kitEntryUrl)};

export async function resolve(specifier, context, nextResolve) {
  if (specifier === '@yuyu/kit') {
    return { url: KIT_ENTRY_URL, shortCircuit: true };
  }
  if ((specifier.startsWith('./') || specifier.startsWith('../')) && !specifier.endsWith('.js') && !specifier.endsWith('.mjs') && !specifier.endsWith('.json') && !specifier.endsWith('.ts')) {
    const parentDir = dirname(fileURLToPath(context.parentURL));
    const tsCandidate = resolvePath(parentDir, specifier + '.ts');
    if (existsSync(tsCandidate)) {
      return { url: pathToFileURL(tsCandidate).href, shortCircuit: true };
    }
  }
  return nextResolve(specifier, context);
}
`;

register('data:text/javascript,' + encodeURIComponent(hookSource), import.meta.url);
