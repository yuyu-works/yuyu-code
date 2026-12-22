// The copies of shared files the app keeps until they are sent (#408): whole, or not there at all.

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';

import * as kit from '../../../yuyu_kit/src/main/ets/index.ts';

const SOURCE = stripTypeScriptTypes(readFileSync(new URL('../main/ets/state/OfflineShareStore.ets', import.meta.url), 'utf8'))
  .replace(/^import[\s\S]*?;\r?\n/gm, '').replace(/^export /gm, '');

/** Copies a file another app shares: `size` is what the system says of it, `parts` what can be read. */
async function stage(size, ...parts) {
  const copies = new Map();
  const rest = [...parts];
  const deps = {
    ...kit,
    util: { generateRandomUUID: () => 'token' },
    fileUri: { getUriFromPath: (path) => `file://${path}` },
    preferences: { getPreferencesSync: () => ({ getSync: () => '' }) },
    fileIo: {
      OpenMode: { READ_ONLY: 0, READ_WRITE: 2, CREATE: 64, TRUNC: 512 },
      accessSync: () => true,
      listFileSync: () => [],
      unlinkSync: (path) => copies.delete(path),
      close: async () => {},
      open: async (path, mode) => {
        if (mode !== 0) copies.set(path, '');
        return { fd: path };
      },
      stat: async (fd) => ({ size: copies.has(fd) ? copies.get(fd).length : size }),
      read: async (_fd, buffer) => {
        const part = Buffer.from(rest.shift() ?? '');
        new Uint8Array(buffer).set(part);
        return part.length;
      },
      write: async (fd, buffer, options) => {
        copies.set(fd, copies.get(fd) + Buffer.from(buffer, 0, options.length).toString());
        return options.length;
      },
    },
  };
  const store = new Function(...Object.keys(deps),
    `${SOURCE}\nreturn { initializeOfflineShares, stageSharedFileUri };`)(...Object.values(deps));
  store.initializeOfflineShares({ filesDir: '/files' });
  return { staged: await store.stageSharedFileUri('file://other.app/quote.txt', 'quote.txt'), copies: [...copies.values()] };
}

test('a shared file is copied to its end, and a part of it never passes for the file', async () => {
  const whole = { stagedUri: 'file:///files/shared-intake/token-quote.txt', sizeBytes: 5, oversized: false };
  assert.deepEqual(await stage(5, 'quo', 'te'), { staged: whole, copies: ['quote'] });
  // Some apps share files whose size the system cannot tell.
  assert.deepEqual(await stage(0, 'quo', 'te'), { staged: whole, copies: ['quote'] });
  assert.deepEqual(await stage(9, 'quo', 'te'), { staged: null, copies: [] });
});
