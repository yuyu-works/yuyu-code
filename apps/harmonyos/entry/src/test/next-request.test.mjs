// Places that go from one request to the next without leaving the page: what the first one drew must not stay.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { permissionHeadline, swarmLanePopoverKey } from '../../../yuyu_kit/src/main/ets/index.ts';

const source = (path) => readFileSync(new URL(`../main/ets/${path}`, import.meta.url), 'utf8');

/** The keys a list gives `items`, by the key function that follows `anchor` in the source. */
function keysOf(path, anchor, items, page = {}) {
  const from = source(path);
  const at = from.indexOf(anchor);
  assert.ok(at >= 0, `${anchor} is gone`);
  const key = /\n\s*\}, (\([^()]*\): string =>\s*[^;]*?)\);/.exec(from.slice(at))[1];
  return items.map((item) => new Function('swarmLanePopoverKey', `return ${stripTypeScriptTypes(`(${key})`)}`).call(page, swarmLanePopoverKey)(item, 0));
}

test('the lists of the dock are drawn anew for the next request', () => {
  const lists = [
    ['components/RequestDock.ets', 'ForEach(this.current()!.entry!.fileAccess!.paths', ['/demo/a.txt', '/demo/b.txt']],
    ['components/RequestDock.ets', 'ForEach(this.current()!.entry!.surfaceAccess!.browserUpload!.files', [{ name: 'a.txt' }, { name: 'b.txt' }]],
    ['components/RequestDock.ets', 'ForEach(planBuildOptions(', [{ optionId: 'go', label: 'Build' }, { optionId: 'go', label: 'Build it all' }]],
    ['components/McpChangeCards.ets', 'ForEach(this.entry.items', [{ title: 'one', from: false, to: true }, { title: 'one', from: true, to: false }]],
  ];
  for (const [path, anchor, items] of lists) assert.equal(new Set(keysOf(path, anchor, items)).size, 2, anchor);
});

test('the approval of a swarm member is drawn anew when it asks something else', () => {
  const task = (requestId, ask) => ({ id: 't', status: 'waiting', title: 'Tests', ask, approval: { requestId } });
  const keys = keysOf('components/SwarmLanesView.ets', 'ForEach(this.openedTaskList()',
    [task('r1', 'npm test'), task('r2', 'npm test'), task('r2', 'npm run build')], { askKey: (it) => `${it.id}\n${it.ask}` });
  assert.equal(new Set(keys).size, 3);
});

test('the next device that wants to pair takes the place of the one answered', () => {
  const index = source('pages/Index.ets');
  assert.match(index, /private PairingRequestOverlay\(\) \{/);
  assert.match(index, /request: this\.shownPairingRequest\(\),/);
  const from = index.indexOf('  private shownPairingRequest(');
  const method = index.slice(from, index.indexOf('\n  }\n', from) + 4);
  const page = new Function(`${stripTypeScriptTypes(`class Page { ${method} }`)}\nreturn new Page();`)();
  page.store = { frontPairingRequest: { key: 'one' } };
  assert.equal(page.shownPairingRequest().key, 'one');
  page.store.frontPairingRequest = { key: 'two' };
  assert.equal(page.shownPairingRequest().key, 'two');
  // Answered, and drawn once more before the sheet goes.
  page.store.frontPairingRequest = null;
  assert.equal(page.shownPairingRequest().key, 'two');
});

test('the panel of waiting requests is drawn anew when a request changes under the same name', () => {
  const sheet = source('components/RequestSheet.ets');
  const from = sheet.indexOf('  private revisionOf(');
  const method = sheet.slice(from, sheet.indexOf('\n  }\n', from) + 4);
  const page = new Function('needItemSummary', `${stripTypeScriptTypes(`class Sheet { ${method} }`)}\nreturn new Sheet();`)(
    (item) => permissionHeadline(item.request.entry.permission, '', false));
  Object.assign(page, {
    redraws: 0, answerIdOf: (item) => item.id, askStateFor() {}, taskViewFor() {}, activeRequestOf: (item) => item.request,
  });
  const permission = {
    requestId: 'r', toolKind: 'edit', actionKind: 'edit', title: 'Edit', summary: '', filePath: '/demo/a.txt',
    diff: { path: '/demo/a.txt', patch: 'one' }, options: [{ optionId: 'ok', label: 'Allow', kind: 'allow_once' }],
  };
  const key = (more) => page.revisionOf({ id: 'i', title: 's', request: { entry: { permission: { ...permission, ...more } } } });
  assert.equal(key({}), key({}));
  assert.notEqual(key({}), key({ diff: { path: '/demo/a.txt', patch: 'two' } }));
  assert.notEqual(key({}), key({ options: [{ optionId: 'ok', label: 'Allow', kind: 'allow_always' }] }));
});
