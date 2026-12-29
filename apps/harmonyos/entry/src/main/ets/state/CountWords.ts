// Singular/plural count formatting helper for localized UI copy.

export function formatCount(count: number, one: string, many: string): string {
  const template = count === 1 ? one : many;
  const text = String(count);
  return template
    .replace(/\{n\}/g, text)
    .replace(/\{count\}/g, text)
    .replace(/%d/g, text);
}
