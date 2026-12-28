import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const { SettingsScroll } = await import('../main/ets/state/SettingsScroll.ts');

test('a page of You opens at its top, and one gone back to is where it was left', () => {
  const scroll = new SettingsScroll();
  scroll.moved('none', 640);
  scroll.opened('language');
  assert.equal(scroll.offsetOf('language'), 0);
  scroll.moved('language', 120);
  assert.equal(scroll.offsetOf('none'), 640);

  scroll.opened('language');
  assert.equal(scroll.offsetOf('language'), 0);

  scroll.moved('none', -30);
  assert.equal(scroll.offsetOf('none'), 0);
  scroll.moved('none', 200);
  scroll.clear();
  assert.equal(scroll.offsetOf('none'), 0);
});

test("a computer's page is built anew when gone back to, and takes its place from outside it", () => {
  const read = (path) => readFileSync(new URL(`../main/ets/pages/${path}`, import.meta.url), 'utf8');
  const page = read('HostViewPage.ets');
  assert.match(page, /\.initialOffset\(\{ xOffset: 0, yOffset: this\.scroll\.offsetOf\(this\.routeId\) \}\)/);
  assert.match(page, /this\.scroll\.moved\(this\.routeId, /);
  const index = read('Index.ets');
  const built = index.slice(index.indexOf('      HostViewPage({'));
  assert.match(built.slice(0, built.indexOf('});')), /routeId: route\.id,\s+scroll: this\.hostViewScroll,/);
});
