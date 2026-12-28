import { cjkFontKey, isFontFamilyName, MAX_FONT_FAMILY_CHARS, type UserFontRole } from './settings'
import type { CatalogEntry } from './settings-catalog'

/** A face of the user's own for one kind of text; empty goes back to the theme's. */
export function userFont(role: UserFontRole): CatalogEntry {
  return {
    section: 'appearance',
    row: `font-${role}`,
    group: 'appearance.groups.text',
    name: `appearance.fonts.${role}.name`,
    description: `appearance.fonts.${role}.description`,
    keywords: 'appearance.fonts.keywords',
    part: 'desktop',
    access: 'change',
    kind: 'text',
    chars: MAX_FONT_FAMILY_CHARS,
    check: (value) => value === '' || isFontFamilyName(value),
    get: (file) => file.appearance.fonts[role] ?? null,
    patch: (value, file) => {
      const fonts = { ...file.appearance.fonts }
      if (value === '' || value === null) delete fonts[role]
      else fonts[role] = String(value)
      return { appearance: { fonts } }
    },
  }
}

/** An optional Chinese face for one kind of text; empty falls back to the system Chinese face. */
export function userCjkFont(role: UserFontRole): CatalogEntry {
  const key = cjkFontKey(role)
  return {
    section: 'appearance',
    row: `font-${role}-cjk`,
    group: 'appearance.groups.text',
    name: `appearance.fonts.${role}.cjkName`,
    description: `appearance.fonts.${role}.cjkDescription`,
    keywords: 'appearance.fonts.cjkKeywords',
    part: 'desktop',
    access: 'change',
    kind: 'text',
    chars: MAX_FONT_FAMILY_CHARS,
    check: (value) => value === '' || isFontFamilyName(value),
    get: (file) => file.appearance.fonts[key] ?? null,
    patch: (value, file) => {
      const fonts = { ...file.appearance.fonts }
      if (value === '' || value === null) delete fonts[key]
      else fonts[key] = String(value)
      return { appearance: { fonts } }
    },
  }
}
