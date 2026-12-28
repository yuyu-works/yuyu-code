// Shared Menu / MenuItem builders placing the chosen check mark at the trailing edge of the row
// with bilingual screen-reader announcements so every menu aligns its labels on the same start edge.

import {
  choiceMenuAccessibilityText,
  choiceMenuItemKey,
  choiceMenuLabelInfo,
} from '../state/ChoiceMenuModel';
import type { ChoiceMenuItem, ChoiceMenuOptions } from '../state/ChoiceMenuModel';

export {
  choiceMenuAccessibilityText,
  choiceMenuItemKey,
  choiceMenuLabelInfo,
};
export type { ChoiceMenuItem, ChoiceMenuOptions };

export function choiceMenuItemOptions(label: string, selected: boolean): MenuItemOptions {
  return selected
    ? { content: label, labelInfo: choiceMenuLabelInfo(true) }
    : { content: label };
}

@Builder
export function ChoiceMenuRows(options: ChoiceMenuOptions) {
  ForEach(options.items, (item: ChoiceMenuItem) => {
    MenuItem(choiceMenuItemOptions(item.label, item.selected === true))
      .enabled(item.enabled !== false)
      .accessibilityGroup(true, { accessibilityPreferred: true })
      .accessibilityText(choiceMenuAccessibilityText(item.label, item.selected === true, options.lang))
      .onClick((): void => {
        if (item.enabled !== false) {
          item.action();
        }
      });
  }, (item: ChoiceMenuItem): string => choiceMenuItemKey(item));
}

@Builder
export function ChoiceMenu(options: ChoiceMenuOptions) {
  Menu() {
    ChoiceMenuRows(options);
  }
}
