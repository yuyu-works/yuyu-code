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
  showingPendingModel,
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

test('showingPendingModel swaps only non-boolean model pending value and preserves reference when unchanged', () => {
  const modelChoices = [
    { value: 'claude-sonnet-4-6', name: 'Sonnet 4.6' },
    { value: 'claude-opus-4-6', name: 'Opus 4.6' },
  ];
  const effort = {
    id: 'thought_level',
    category: 'thought_level',
    name: 'Reasoning',
    type: 'select',
    value: 'high',
    choices: [
      { value: 'low', name: 'Low' },
      { value: 'high', name: 'High' },
    ],
  };
  const pendingMode = modeOption('default', { value: 'auto', wait: 'turn' });

  // No pending model -> returns the exact same array reference.
  const noPending = [
    { id: 'model', category: 'model', name: 'Model', type: 'select', value: 'claude-sonnet-4-6', choices: modelChoices },
    effort,
    pendingMode,
  ];
  assert.equal(showingPendingModel(noPending), noPending);

  // Model select with pending -> swaps value to pending.value, keeps pending, leaves other options untouched.
  const withPending = [
    {
      id: 'model',
      category: 'model',
      name: 'Model',
      type: 'select',
      value: 'claude-sonnet-4-6',
      choices: modelChoices,
      pending: { value: 'claude-opus-4-6', wait: 'turn' },
    },
    effort,
    pendingMode,
  ];
  const shown = showingPendingModel(withPending);
  assert.notEqual(shown, withPending);
  assert.equal(shown[0].value, 'claude-opus-4-6');
  assert.deepEqual(shown[0].pending, { value: 'claude-opus-4-6', wait: 'turn' });
  assert.equal(shown[1], effort);
  assert.equal(shown[2], pendingMode);
  assert.equal(shown[2].value, 'default');
  // Original option is not mutated.
  assert.equal(withPending[0].value, 'claude-sonnet-4-6');

  // Pending value outside choices is still surfaced so the UI does not flash back to the running model.
  const unlisted = [
    {
      id: 'model',
      category: 'model',
      name: 'Model',
      type: 'select',
      value: 'claude-sonnet-4-6',
      choices: modelChoices,
      pending: { value: 'claude-opus-next', wait: 'turn' },
    },
  ];
  const shownUnlisted = showingPendingModel(unlisted);
  assert.equal(shownUnlisted[0].value, 'claude-opus-next');
  assert.deepEqual(shownUnlisted[0].pending, { value: 'claude-opus-next', wait: 'turn' });

  // Boolean option categorized as model is ignored and returns original array reference.
  const boolModel = [
    {
      id: 'model-flag',
      category: 'model',
      name: 'Model flag',
      type: 'boolean',
      value: true,
      choices: [],
      pending: { value: 'false', wait: 'turn' },
    },
  ];
  assert.equal(showingPendingModel(boolModel), boolModel);

  // Pending permission mode alone is ignored and returns original array reference.
  const modeOnly = [pendingMode];
  assert.equal(showingPendingModel(modeOnly), modeOnly);
});
