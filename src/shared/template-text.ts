import type { Locale } from './locale'
import type { TemplateParams } from './message-templates'
import type { PermissionOption } from './thread'

export function templateText(_template: unknown, _locale: Locale): string | null {
  return null
}

export function codedText<T extends string | null | undefined>(
  text: T,
  _code: string | null | undefined,
  _params: TemplateParams | undefined,
  _locale: Locale,
): string | T {
  return text
}

export function noticeTemplateText(
  _notice: object,
  _locale: Locale,
): { title: string | null; description: string | null } {
  return { title: null, description: null }
}

export function ruleText(_rule: PermissionOption['ruleMeta'], _locale: Locale): string | null {
  return null
}

export function alertText<T extends object>(alert: T, _locale: Locale): T {
  return alert
}
