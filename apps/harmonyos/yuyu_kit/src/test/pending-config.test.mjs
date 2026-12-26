import assert from 'node:assert/strict';
import test from 'node:test';
import {
  applyOptimisticConfigPick,
  cancelPendingConfigValue,
  choiceForValue,
  choiceNameForValue,
  matchesPendingConfig,
  modeMenuPickAction,
  normalizePendingConfigWait,
  parsePendingConfig,
  showingConfigOptions,
} from '../main/ets/index.ts';

function modeOption(value = 'default', pending = undefined) {
  return {
    id: 'mode',
    category: 'mode',
    name: 'Permission mode',
    type: 'select',
    value,
    choices: [
      { value: 'default', name: 'Ask' },
      { value: 'auto', name: 'Auto' },
      { value: 'dangerously-skip-permissions', name: 'Full access' },
    ],
    ...(pending === undefined ? {} : { pending }),
  };
}

test('parsePendingConfig parses all three wait states and falls back unknown waits to turn', () => {
  assert.deepEqual(parsePendingConfig({ value: 'dangerously-skip-permissions', wait: 'turn' }), {
    value: 'dangerously-skip-permissions',
    wait: 'turn',
  });
  assert.deepEqual(parsePendingConfig({ value: 'dangerously-skip-permissions', wait: 'background' }), {
    value: 'dangerously-skip-permissions',
    wait: 'background',
  });
  assert.deepEqual(parsePendingConfig({ value: 'dangerously-skip-permissions', wait: 'restarting' }), {
    value: 'dangerously-skip-permissions',
    wait: 'restarting',
  });
  assert.deepEqual(parsePendingConfig({ value: 'dangerously-skip-permissions', wait: ' BACKground ' }), {
    value: 'dangerously-skip-permissions',
    wait: 'background',
  });
  assert.deepEqual(parsePendingConfig({ value: 'dangerously-skip-permissions', wait: 'future-wait' }), {
    value: 'dangerously-skip-permissions',
    wait: 'turn',
  });
  assert.deepEqual(parsePendingConfig({ value: 'dangerously-skip-permissions' }), {
    value: 'dangerously-skip-permissions',
    wait: 'turn',
  });
  assert.equal(normalizePendingConfigWait(42), 'turn');
});

test('parsePendingConfig ignores absent, null, or malformed pending payloads', () => {
  assert.equal(parsePendingConfig(undefined), undefined);
  assert.equal(parsePendingConfig(null), undefined);
  assert.equal(parsePendingConfig('background'), undefined);
  assert.equal(parsePendingConfig([]), undefined);
  assert.equal(parsePendingConfig({}), undefined);
  assert.equal(parsePendingConfig({ value: '   ', wait: 'background' }), undefined);
});

test('pending config helpers resolve choice names, match targets, and compute cancel values', () => {
  const waitingBackground = modeOption('default', {
    value: 'dangerously-skip-permissions',
    wait: 'background',
  });
  assert.equal(choiceForValue(waitingBackground, 'dangerously-skip-permissions')?.name, 'Full access');
  assert.equal(choiceNameForValue(waitingBackground, 'dangerously-skip-permissions'), 'Full access');
  assert.equal(choiceNameForValue(waitingBackground, 'custom-mode'), 'custom-mode');
  assert.equal(matchesPendingConfig(waitingBackground, 'dangerously-skip-permissions'), true);
  assert.equal(matchesPendingConfig(waitingBackground, 'default'), false);
  assert.equal(cancelPendingConfigValue(waitingBackground), 'default');

  const leavingFull = modeOption('dangerously-skip-permissions', {
    value: 'default',
    wait: 'turn',
  });
  assert.equal(cancelPendingConfigValue(leavingFull), 'dangerously-skip-permissions');

  const restarting = modeOption('default', {
    value: 'dangerously-skip-permissions',
    wait: 'restarting',
  });
  assert.equal(cancelPendingConfigValue(restarting), undefined);

  const plain = modeOption('default');
  assert.equal(cancelPendingConfigValue(plain), undefined);
});

test('showingConfigOptions and applyOptimisticConfigPick keep matching pending and clear stale pending on other picks', () => {
  const option = modeOption('default', {
    value: 'dangerously-skip-permissions',
    wait: 'background',
  });
  const samePick = showingConfigOptions([option], new Map([['mode', 'dangerously-skip-permissions']]));
  assert.equal(samePick[0].value, 'default');
  assert.deepEqual(samePick[0].pending, option.pending);
  assert.equal(applyOptimisticConfigPick(option, 'dangerously-skip-permissions'), option);

  const otherPick = showingConfigOptions([option], new Map([['mode', 'auto']]));
  assert.equal(otherPick[0].value, 'auto');
  assert.equal(otherPick[0].pending, undefined);

  const cancelPick = applyOptimisticConfigPick(option, 'default');
  assert.equal(cancelPick.value, 'default');
  assert.equal(cancelPick.pending, undefined);
});

test('modeMenuPickAction dismisses pending choice without sending and picks selected or other choices', () => {
  const option = modeOption('default', {
    value: 'dangerously-skip-permissions',
    wait: 'background',
  });
  assert.equal(modeMenuPickAction(option, 'dangerously-skip-permissions'), 'dismiss_pending');
  assert.equal(modeMenuPickAction(option, 'default'), 'pick');
  assert.equal(modeMenuPickAction(option, 'auto'), 'pick');
});
