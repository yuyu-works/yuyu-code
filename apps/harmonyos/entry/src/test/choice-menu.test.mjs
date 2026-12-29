import test from 'node:test';
import assert from 'node:assert/strict';
import {
  CHOICE_MENU_CHECK_MARK,
  choiceMenuAccessibilityText,
  choiceMenuItemKey,
  choiceMenuLabelInfo,
} from '../main/ets/state/ChoiceMenuModel.ts';

test('choiceMenuLabelInfo places the check mark only on chosen items', () => {
  assert.equal(choiceMenuLabelInfo(true), CHOICE_MENU_CHECK_MARK);
  assert.equal(choiceMenuLabelInfo(false), '');
});

test('choiceMenuAccessibilityText announces chosen state in English and Chinese', () => {
  assert.equal(choiceMenuAccessibilityText('Read & write', false, 'en'), 'Read & write');
  assert.equal(choiceMenuAccessibilityText('Read & write', true, 'en'), 'Read & write, selected');
  assert.equal(choiceMenuAccessibilityText('读写', false, 'zh-CN'), '读写');
  assert.equal(choiceMenuAccessibilityText('读写', true, 'zh-CN'), '读写，已选中');
});

test('choiceMenuItemKey changes when label, selection, or enabled state changes', () => {
  const base = choiceMenuItemKey({ key: 'k', label: 'A', selected: false, enabled: true, action: () => {} });
  const selected = choiceMenuItemKey({ key: 'k', label: 'A', selected: true, enabled: true, action: () => {} });
  const disabled = choiceMenuItemKey({ key: 'k', label: 'A', selected: false, enabled: false, action: () => {} });
  const renamed = choiceMenuItemKey({ key: 'k', label: 'B', selected: false, enabled: true, action: () => {} });

  assert.notEqual(base, selected);
  assert.notEqual(base, disabled);
  assert.notEqual(base, renamed);
  assert.equal(
    choiceMenuItemKey({ key: 'k', label: 'A', action: () => {} }),
    base,
  );
});
