// Pure count-word formatting helper for Bot screens.
// Follows the singular/plural string-pair pattern used in SessionStrings.ets.

/** Picks the singular template when count is 1 and the plural template otherwise, replacing `{n}`. */
export function formatBotCount(count: number, one: string, many: string): string {
  return (count === 1 ? one : many).replace('{n}', String(count));
}
