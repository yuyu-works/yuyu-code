import assert from 'node:assert/strict';
import test from 'node:test';
import { RemoteDesktopOrientation, RemoteDesktopStatusBar } from '../main/ets/state/RemoteDesktopOrientation.ts';

function setup(current) {
  const win = { current, writes: [] };
  const orientation = new RemoteDesktopOrientation({
    follow: 'follow', portrait: 'portrait', landscape: 'landscape',
    read: () => win.current,
    write: value => { win.current = value; win.writes.push(value); },
  });
  return { win, orientation };
}

test('the desktop page follows the phone and gives back the orientation it found', () => {
  // 0 is window.Orientation.UNSPECIFIED, which a window has until something sets another one.
  for (const found of [0, 8]) {
    const { win, orientation } = setup(found);
    orientation.enter();
    assert.deepEqual(win.writes, ['follow']);
    orientation.leave();
    orientation.leave();
    assert.deepEqual(win.writes, ['follow', found]);
  }
});

test('turning the screen by hand still gives back the first orientation', () => {
  const { win, orientation } = setup(0);
  orientation.enter();
  orientation.turn(true);
  // Every new window size enters again. That must not undo the button.
  orientation.enter();
  assert.equal(win.current, 'landscape');
  orientation.turn(false);
  orientation.leave();
  assert.deepEqual(win.writes, ['follow', 'landscape', 'portrait', 0]);
});

test('an app lock gives the orientation back and unlocking follows the phone again', () => {
  const { win, orientation } = setup(0);
  orientation.enter();
  orientation.turn(true);
  orientation.leave();
  assert.equal(win.current, 0);
  orientation.enter();
  assert.equal(win.current, 'follow');
  orientation.leave();
  assert.equal(win.current, 0);
});

test('an orientation that cannot be read is left alone', () => {
  const { win, orientation } = setup(undefined);
  orientation.enter();
  orientation.turn(true);
  orientation.leave();
  assert.deepEqual(win.writes, []);
});

test('the window hears about the status bar only when it changes', () => {
  const writes = [];
  const bar = new RemoteDesktopStatusBar(shown => writes.push(shown));
  bar.hide(false);
  assert.deepEqual(writes, []);
  // Turning the phone changes the width and the height one after the other.
  for (let i = 0; i < 6; i++) bar.hide(true);
  assert.deepEqual(writes, [false]);
  bar.hide(false);
  bar.hide(false);
  assert.deepEqual(writes, [false, true]);
});
