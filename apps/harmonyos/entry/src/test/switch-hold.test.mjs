import assert from 'node:assert/strict';
import test from 'node:test';

const { SwitchHold } = await import('../main/ets/state/SwitchHold.ts');

test('a flip shows at once and holds until it is on', () => {
  const hold = new SwitchHold();
  assert.equal(hold.shows(true), true);
  assert.ok(hold.flip(false, true) > 0);
  assert.equal(hold.shows(true), false);
  hold.follow(false);
  assert.equal(hold.shows(false), false);
  // Nothing is held any more, so later news is shown.
  assert.equal(hold.shows(true), true);
});

test('what the system reports when data moves the switch is no flip', () => {
  const hold = new SwitchHold();
  // Data turned it off and the system's switch says so.
  assert.equal(hold.flip(false, false), 0);
  const round = hold.flip(true, false);
  assert.ok(round > 0);
  // Drawn as on because of the flip, it reports that too.
  assert.equal(hold.flip(true, false), 0);
  hold.over(round);
  assert.equal(hold.flip(false, false), 0);
});

test('a flip that was not saved goes back to what is on', () => {
  const hold = new SwitchHold();
  const round = hold.flip(false, true);
  hold.over(round);
  assert.equal(hold.shows(true), true);
});

test('the end of an older flip leaves the newer one', () => {
  const hold = new SwitchHold();
  const first = hold.flip(false, true);
  const second = hold.flip(true, true);
  hold.over(first);
  assert.equal(hold.shows(false), true);
  hold.over(second);
  assert.equal(hold.shows(false), false);
});

test('a save rolled back after it looked done is shown', () => {
  const hold = new SwitchHold();
  const round = hold.flip(false, true);
  hold.follow(false);
  hold.over(round);
  assert.equal(hold.shows(true), true);
});
