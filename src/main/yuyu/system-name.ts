// Yuyu Code's name where Windows shows it among its own words, as the installer names the
// shortcuts: in the system's language, whatever language the interface is in.

import { app } from 'electron'
import { productName } from '@shared/yuyu/brand-text'

/** The Chinese name on a system whose first language is Chinese, the English one otherwise. */
export function systemAppName(): string {
  return productName(app.getPreferredSystemLanguages()[0] ?? app.getLocale())
}
