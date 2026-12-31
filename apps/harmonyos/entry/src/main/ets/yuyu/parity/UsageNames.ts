import type { UsageLimitsCard } from '../../state/UsageLimitsModel';

export function usageHarness(id: string, reported?: string): string {
  const title = reported?.trim();
  if (title && !title.includes('@') && !title.includes('~')) return title;
  switch (id.split('~')[0]) {
    case 'codex': return 'Codex';
    case 'claude': case 'claude-code': return 'Claude Code';
    case 'gemini': case 'gemini-cli': return 'Gemini CLI';
    case 'antigravity': return 'Antigravity';
    case 'opencode': return 'OpenCode';
    case 'deveco': return 'DevEco Code';
    case 'kimi': return 'Kimi';
    case 'pi': return 'Pi';
    case 'cline': return 'Cline';
    default: return 'Agent';
  }
}

export function accountFamily(card: UsageLimitsCard): string {
  const place = card.places[0];
  return usageHarness(card.agentId, place?.harnessName === place?.agentName ? undefined : place?.harnessName);
}

export interface UsageAlias {
  group: string;
  digest: string;
  previous?: string;
}

interface Slot {
  group: string;
  digest: string;
  number: number;
}

// Only opaque identifiers and sequence numbers may be persisted. Never recycle a missing slot.
export class UsageNumbers {
  private slots: Map<string, Slot> = new Map();
  private high: Map<string, number> = new Map();

  constructor(saved: string) {
    if (!saved) return;
    try {
      const rows = JSON.parse(saved) as Slot[];
      for (const row of rows) {
        if (!Number.isSafeInteger(row.number) || row.number <= 0 || !/^[a-f0-9]{64}$/.test(row.digest)) continue;
        this.slots.set(row.digest, row);
        this.high.set(row.group, Math.max(this.high.get(row.group) ?? 0, row.number));
      }
    } catch {
      this.slots.clear();
      this.high.clear();
    }
  }

  labels(items: UsageAlias[]): Map<string, string> {
    const counts = new Map<string, number>();
    const labels = new Map<string, string>();
    const active = new Set(items.map(row => row.digest));
    const ambiguous = new Set<string>();
    const migrations = new Map<string, string>();
    for (const row of items) {
      if (!row.previous) continue;
      const first = migrations.get(row.previous);
      if (first && first !== row.digest) ambiguous.add(row.previous);
      migrations.set(row.previous, row.digest);
    }
    for (const item of items) {
      if (labels.has(item.digest)) continue;
      const group = item.group;
      counts.set(group, (counts.get(group) ?? 0) + 1);
      labels.set(item.digest, group);
      if (this.slots.has(item.digest)) continue;
      const old = item.previous && !active.has(item.previous) && !ambiguous.has(item.previous) ? this.slots.get(item.previous) : undefined;
      const number = old?.group === group ? old.number : (this.high.get(group) ?? 0) + 1;
      if (old?.group === group) this.slots.delete(old.digest);
      this.slots.set(item.digest, { group, digest: item.digest, number });
      this.high.set(group, Math.max(this.high.get(group) ?? 0, number));
    }
    for (const row of items) {
      if ((counts.get(row.group) ?? 0) > 1) labels.set(row.digest, row.group + ' ' + this.slots.get(row.digest)!.number);
    }
    return labels;
  }

  save(): string { return JSON.stringify(Array.from(this.slots.values())); }
}

// Shared by the open page and its nested account and reset views. Keys stay in process memory.
const displayed = new Map<string, string>();

const logNames = new Map<string, string>();

export function usageLogAlias(host: string, id: string): string {
  return logNames.get(JSON.stringify([host, id])) ?? displayed.get('history/' + id) ?? usageHarness(id);
}

export function publishUsageNames(aliases: Map<string, string>, cards: UsageLimitsCard[] = []): void {
  logNames.clear();
  for (const card of cards) {
    for (const place of card.places) {
      logNames.set(JSON.stringify([place.hostId, place.agentId]), aliases.get(card.key) ?? accountFamily(card));
    }
  }
  displayed.clear();
  aliases.forEach((name, key) => displayed.set(key, name));
}

export function usageAlias(card: UsageLimitsCard): string {
  return displayed.get(card.key) ?? accountFamily(card);
}
