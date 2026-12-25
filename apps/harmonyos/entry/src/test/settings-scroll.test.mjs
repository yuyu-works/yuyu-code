import test from 'node:test';
import assert from 'node:assert/strict';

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
