/** What Installed can show: everything, or one kind of its filter row, in the order they stand. */
export const MARKETPLACE_INSTALLED_TABS = [
  'all',
  'mcp',
  'skills',
  'workflows',
  'plugins',
  'themes',
  'cards',
  'builtin',
] as const

/** Everything that is installed, or one kind of it. */
export type MarketplaceInstalledTab = (typeof MARKETPLACE_INSTALLED_TABS)[number]

/** Installed tabs of earlier versions that links may still name. */
export type MarketplaceInstalledTabLink =
  MarketplaceInstalledTab | 'overview' | 'commands' | 'avatars' | 'templates'

function isInstalledTab(value: unknown): value is MarketplaceInstalledTab {
  return (MARKETPLACE_INSTALLED_TABS as readonly unknown[]).includes(value)
}

/** Reads a stored Installed tab, falling back to everything. */
export function readMarketplaceInstalledTab(value: unknown): MarketplaceInstalledTab {
  return isInstalledTab(value) ? value : 'all'
}

/** The tab of Installed a link names now; null for one that no longer exists. */
export function installedTabOf(
  link: MarketplaceInstalledTabLink | undefined,
): MarketplaceInstalledTab | null {
  // Avatar packs stand with the themes, and the overview is Installed with no filter lit.
  if (link === 'avatars') return 'themes'
  if (link === 'overview' || link === 'templates') return 'all'
  return isInstalledTab(link) ? link : null
}
