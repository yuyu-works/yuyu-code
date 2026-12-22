// Strongly typed translators for `yuyu:teamInstances.*` and `yuyu:teamWorkspace.*` keys.
//
// Reads from the `yuyu` i18next namespace at runtime while validating every key
// against `src/shared/locales/en/yuyu.json` at compile time, keeping the global
// cross-namespace `i18next` resource union below TypeScript's instantiation limit.

import { useCallback } from 'react'
import { useTranslation } from 'react-i18next'
import type enYuyu from '@shared/locales/en/yuyu.json'
import { i18n as appI18n } from '@renderer/lib/i18n'

type TeamTree = (typeof enYuyu)['teamInstances']
type TeamWorkspaceTree = (typeof enYuyu)['teamWorkspace']

export type TeamTextKey = {
  [Section in keyof TeamTree]: {
    [Leaf in keyof TeamTree[Section]]: `teamInstances.${Section & string}.${Leaf & string}`
  }[keyof TeamTree[Section]]
}[keyof TeamTree]

export type TeamWorkspaceKey = {
  [Section in keyof TeamWorkspaceTree]: {
    [Leaf in keyof TeamWorkspaceTree[Section]]: `teamWorkspace.${Section & string}.${Leaf & string}`
  }[keyof TeamWorkspaceTree[Section]]
}[keyof TeamWorkspaceTree]

export type TeamTranslate = (key: TeamTextKey, values?: Record<string, string | number>) => string
export type TeamWorkspaceTranslate = (
  key: TeamWorkspaceKey,
  values?: Record<string, string | number>,
) => string

export function teamText(key: TeamTextKey, values?: Record<string, string | number>): string {
  const fn = appI18n.getFixedT(null, 'yuyu') as unknown as (
    k: string,
    opts?: Record<string, string | number>,
  ) => string
  return values ? fn(key, values) : fn(key)
}

export function teamWorkspaceText(
  key: TeamWorkspaceKey,
  values?: Record<string, string | number>,
): string {
  const fn = appI18n.getFixedT(null, 'yuyu') as unknown as (
    k: string,
    opts?: Record<string, string | number>,
  ) => string
  return values ? fn(key, values) : fn(key)
}

export function useTeamText(): {
  t: TeamTranslate
  i18n: ReturnType<typeof useTranslation<'yuyu'>>['i18n']
} {
  const { t, i18n } = useTranslation('yuyu')
  const translate = useCallback<TeamTranslate>(
    (key, values) => {
      const fn = t as unknown as (k: string, opts?: Record<string, string | number>) => string
      return values ? fn(key, values) : fn(key)
    },
    [t],
  )
  return { t: translate, i18n }
}

export function useTeamWorkspaceText(): {
  t: TeamWorkspaceTranslate
  i18n: ReturnType<typeof useTranslation<'yuyu'>>['i18n']
} {
  const { t, i18n } = useTranslation('yuyu')
  const translate = useCallback<TeamWorkspaceTranslate>(
    (key, values) => {
      const fn = t as unknown as (k: string, opts?: Record<string, string | number>) => string
      return values ? fn(key, values) : fn(key)
    },
    [t],
  )
  return { t: translate, i18n }
}
