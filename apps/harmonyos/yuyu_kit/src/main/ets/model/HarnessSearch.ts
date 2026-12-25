// Searchable aliases for harness ids.
// Keep in sync with `HARNESS_SEARCH_ALIASES` in `src/shared/harness-list.ts`.

export const HARNESS_SEARCH_ALIASES: Record<string, string[]> = {
  doubao: ['豆包', 'doubao-cli', 'bytedance', '字节跳动', '字节'],
  trae: ['doubao', '豆包', 'bytedance', '字节跳动', '字节'],
};

export function harnessSearchAliases(agentOrHarnessId: string): string[] {
  const harness = agentOrHarnessId.split('~')[0];
  return HARNESS_SEARCH_ALIASES[harness] ?? [];
}

export function matchesHarnessSearch(harnessId: string, name: string, query: string): boolean {
  const needle = query.trim().toLowerCase();
  if (needle.length === 0) return true;
  if (name.toLowerCase().includes(needle) || harnessId.toLowerCase().includes(needle)) {
    return true;
  }
  const aliases = harnessSearchAliases(harnessId);
  for (let i = 0; i < aliases.length; i++) {
    if (aliases[i].toLowerCase().includes(needle)) return true;
  }
  return false;
}
