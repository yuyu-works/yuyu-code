// Yuyu Code's name where the window shows it in a sentence or a title, in the language the
// interface shows now.

import { productName } from '@shared/yuyu/brand-text'
import { i18n } from './i18n'

/** 鱼鱼 Code while the interface is in Chinese, Yuyu Code otherwise. */
export function appName(): string {
  return productName(i18n.language)
}
