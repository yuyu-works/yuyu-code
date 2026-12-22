import assert from 'node:assert/strict';
import test from 'node:test';
import { DesktopKeyboardMap, DesktopKeyRepeat, desktopKeyRepeats } from '../main/ets/state/RemoteDesktopKeyboard.ts';
import { RemoteDesktopWheel, WHEEL_REACH, wheelSpeed } from '../main/ets/state/RemoteDesktopWheel.ts';

test('the wheel scrolls the way it is pushed, faster the further it goes', () => {
  assert.equal(wheelSpeed(0), 0);
  assert.equal(wheelSpeed(4), 0);
  let last = 0;
  for (let y = 6; y <= WHEEL_REACH; y++) {
    const speed = wheelSpeed(y);
    assert.ok(speed > last);
    assert.equal(wheelSpeed(-y), -speed);
    last = speed;
  }
  assert.equal(wheelSpeed(500), last);
});

test('a wheel held up keeps scrolling up in whole pixels and stops when let go', t => {
  t.mock.timers.enable({ apis: ['setInterval'] });
  const steps = [];
  const wheel = new RemoteDesktopWheel(y => steps.push(y));
  // Taking hold of the thumb off its middle does not move it.
  assert.equal(wheel.start(10), 0);
  t.mock.timers.tick(300);
  assert.deepEqual(steps, []);
  assert.equal(wheel.move(-10), -20);
  t.mock.timers.tick(3000);
  assert.ok(steps.every(y => Number.isInteger(y) && y < 0));
  assert.ok(Math.abs(steps.reduce((a, b) => a + b, 0) - wheelSpeed(-20) * 3) <= 1);
  assert.equal(wheel.move(-300), -WHEEL_REACH);
  wheel.stop();
  const count = steps.length;
  assert.equal(wheel.move(30), 0);
  t.mock.timers.tick(1000);
  assert.equal(steps.length, count);
  // A finger that lands away from the thumb pulls it there.
  assert.equal(wheel.start(30), 30);
  wheel.stop();
});

test('a held key repeats until it is let go', t => {
  t.mock.timers.enable({ apis: ['setInterval'] });
  let sent = 0;
  const repeat = new DesktopKeyRepeat();
  repeat.start(() => sent++);
  assert.equal(sent, 1);
  t.mock.timers.tick(700);
  assert.equal(sent, 11);
  repeat.stop();
  t.mock.timers.tick(700);
  assert.equal(sent, 11);
  assert.deepEqual(['Backspace', 'ArrowUp', 'Escape', 'Enter', 'Tab'].map(desktopKeyRepeats),
    [true, true, false, false, false]);
});

const key = (code, action, ...modifiers) => ({ kind: 'key', code, action, modifiers });

test('Ctrl+C and Command+C on an external keyboard both copy on either computer', () => {
  for (const [mac, own, code] of [[true, 'meta', 'Meta'], [false, 'ctrl', 'Control']]) {
    for (const [held, side] of [['ctrl', 'ControlLeft'], ['meta', 'MetaRight']]) {
      const map = new DesktopKeyboardMap();
      const sent = code + (side.endsWith('Left') ? 'Left' : 'Right');
      assert.deepEqual(map.apply(key(side, 'down', held), mac), key(sent, 'down', own));
      assert.deepEqual(map.apply(key('KeyC', 'down', held, 'shift'), mac), key('KeyC', 'down', own, 'shift'));
      assert.deepEqual(map.apply(key(side, 'up'), mac), key(sent, 'up'));
    }
    assert.deepEqual(new DesktopKeyboardMap().apply(key('KeyA', 'down', 'alt'), mac), key('KeyA', 'down', 'alt'));
  }
});

test('Ctrl and Command held together stay two keys, and each goes up as it went down', () => {
  for (const mac of [true, false]) {
    for (const order of [['ControlLeft', 'MetaLeft'], ['MetaLeft', 'ControlLeft']]) {
      const map = new DesktopKeyboardMap();
      const downs = order.map((code, i) => map.apply(key(code, 'down', ...(i ? ['meta', 'ctrl'] : [])), mac).code);
      assert.deepEqual([...downs].sort(), ['ControlLeft', 'MetaLeft']);
      assert.deepEqual(map.apply(key('KeyF', 'down', 'meta', 'ctrl'), mac), key('KeyF', 'down', 'meta', 'ctrl'));
      assert.deepEqual(order.map(code => map.apply(key(code, 'up'), mac).code), downs);
    }
  }
});
