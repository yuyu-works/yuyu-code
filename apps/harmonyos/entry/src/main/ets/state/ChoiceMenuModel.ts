// Shared menu item model and accessibility helpers for single-choice, multi-select, and toggle menus.

export type ChoiceMenuLanguage = 'en' | 'zh-CN';

export interface ChoiceMenuItem {
  key: string;
  label: string;
  selected?: boolean;
  enabled?: boolean;
  action: () => void;
}

export interface ChoiceMenuOptions {
  items: ChoiceMenuItem[];
  lang: ChoiceMenuLanguage;
}

export const CHOICE_MENU_CHECK_MARK: string = '✓';

export function choiceMenuLabelInfo(selected: boolean): string {
  return selected ? CHOICE_MENU_CHECK_MARK : '';
}

export function choiceMenuAccessibilityText(label: string, selected: boolean, lang: ChoiceMenuLanguage): string {
  if (!selected) return label;
  return lang === 'zh-CN' ? `${label}，已选中` : `${label}, selected`;
}

export function choiceMenuItemKey(item: ChoiceMenuItem): string {
  return `${item.key}:${item.label}:${item.selected === true ? '1' : '0'}:${item.enabled !== false ? '1' : '0'}`;
}
