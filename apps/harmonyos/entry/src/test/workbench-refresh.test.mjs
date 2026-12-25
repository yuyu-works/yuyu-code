// The workbench counts the changed files again when the computer says the folder's git state
// changed. That event only reaches the store, so the workbench follows the status kept there.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';

const source = readFileSync(new URL('../main/ets/components/SessionWorkbenchSheet.ets', import.meta.url), 'utf8');

/** The grid's methods from `followOnline` up to `aboutToDisappear`, on a plain object. */
function grid(store) {
  const body = source.slice(source.indexOf('  followOnline(): void {'), source.indexOf('  aboutToDisappear(): void {'));
  const Grid = new Function(`${stripTypeScriptTypes(`class Grid {\n${body}\n}`)}\nreturn Grid;`)();
  return Object.assign(new Grid(), {
    store, changesRead: 0, changesOf: '', online: true, changedFiles: undefined, statusSeen: undefined,
    resolvedHostId: () => 'h1', resolvedFolder: () => '/demo',
  });
}

test('the count is read again when the git status in the store changed, and only then', async () => {
  let files = ['a'];
  let reads = 0;
  const store = {
    gitStatusByKey: { 'h1\n/demo': { files: 1 } },
    hostOnline: () => true,
    gitChangesDetailed: async () => { reads++; return files; },
  };
  const page = grid(store);
  await page.readChanges();
  assert.equal(page.changedFiles, 1);

  page.followOnline();
  store.gitStatusByKey = { ...store.gitStatusByKey, 'h2\n/demo': { files: 9 } };
  page.followOnline();
  assert.equal(reads, 1);

  files = ['a', 'b'];
  store.gitStatusByKey = { ...store.gitStatusByKey, 'h1\n/demo': { files: 2 } };
  page.followOnline();
  await new Promise((resolve) => setTimeout(resolve));
  assert.equal(page.changedFiles, 2);
  page.followOnline();
  assert.equal(reads, 2);
});
