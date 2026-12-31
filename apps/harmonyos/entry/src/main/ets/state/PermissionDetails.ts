// Unknown and malformed truncation signals must also prevent a quick decision.
export function parseClippedDetails(value: unknown): string[] | undefined {
  if (value === null || value === undefined) return undefined;
  if (!Array.isArray(value)) return ['unknown'];
  return value.map((field: unknown): string => typeof field === 'string' ? field : 'unknown');
}
