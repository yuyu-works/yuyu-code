// What a model row in New session's model menu shows that the model alone decides: its speed,
// quality and cost bars, its vendor's mark and its name split from its qualifier. 1:1 port of
// Kettu for iOS ModelMenu.swift (ModelRating, ModelVendor, ModelMenu.split).

import type { ConfigChoice } from './DomainModels';

export interface ModelRating {
  speed: number;
  quality: number;
  cost: number;
}

interface ModelFamily {
  pattern: RegExp;
  speed: number;
  quality: number;
  cost: number;
}

const FAMILIES: ModelFamily[] = [
  { pattern: /fable/i, speed: 1, quality: 5, cost: 5 },
  { pattern: /opus/i, speed: 2, quality: 5, cost: 4 },
  { pattern: /sonnet/i, speed: 4, quality: 4, cost: 3 },
  { pattern: /haiku/i, speed: 5, quality: 3, cost: 1 },
  { pattern: /\bsol\b|-sol\b/i, speed: 2, quality: 5, cost: 4 },
  { pattern: /astra/i, speed: 1, quality: 5, cost: 5 },
  { pattern: /terra/i, speed: 3, quality: 4, cost: 3 },
  { pattern: /luna/i, speed: 5, quality: 3, cost: 2 },
  // A vendor's fast tier, such as Gemini Flash, before the vendor's own row.
  { pattern: /flash|lite|turbo/i, speed: 5, quality: 3, cost: 1 },
  // Before the mini row, which their names contain.
  { pattern: /gemini/i, speed: 3, quality: 5, cost: 3 },
  { pattern: /minimax/i, speed: 3, quality: 4, cost: 1 },
  { pattern: /nano/i, speed: 5, quality: 2, cost: 1 },
  { pattern: /mini/i, speed: 5, quality: 3, cost: 1 },
  { pattern: /deepseek/i, speed: 3, quality: 4, cost: 1 },
  { pattern: /kimi|\bk2\b/i, speed: 3, quality: 4, cost: 2 },
  { pattern: /qwen/i, speed: 3, quality: 4, cost: 2 },
  { pattern: /glm/i, speed: 3, quality: 4, cost: 2 },
  { pattern: /grok/i, speed: 3, quality: 4, cost: 3 },
  { pattern: /gpt-?oss/i, speed: 4, quality: 3, cost: 1 },
  { pattern: /codex/i, speed: 3, quality: 4, cost: 3 },
  { pattern: /gpt-?\d/i, speed: 3, quality: 4, cost: 3 },
  { pattern: /\bo[134]\b/i, speed: 2, quality: 5, cost: 4 },
];

function clamp(level: number): number {
  return Math.min(5, Math.max(1, level));
}

/** The family's rating; an older version rates a step lower, a long context costs a step more. */
export function modelRatingOf(value: string, name: string, group?: string): ModelRating | null {
  const text = `${value} ${name}`;
  const found = FAMILIES.find((family: ModelFamily): boolean => family.pattern.test(text));
  if (found === undefined) return null;
  const older = group !== undefined && /older/i.test(group);
  const long = /\b1m\b|1m context|\[1m\]/i.test(text);
  return {
    speed: found.speed,
    quality: clamp(found.quality - (older ? 1 : 0)),
    cost: clamp(found.cost + (long ? 1 : 0)),
  };
}

/** A row's rating: the agent's Default takes the bars of the model its description names. */
export function modelRating(choice: ConfigChoice): ModelRating | null {
  const isDefault = choice.value.toLowerCase() === 'default' || choice.name.toLowerCase().startsWith('default');
  if (!isDefault) return modelRatingOf(choice.value, choice.name, choice.group);
  if (choice.description === undefined) return null;
  return modelRatingOf(choice.description, choice.description);
}

interface VendorFamily {
  pattern: RegExp;
  agents: string[];
}

const VENDORS: VendorFamily[] = [
  { pattern: /claude|\bfable\b|\bopus\b|\bsonnet\b|\bhaiku\b/i, agents: ['claude-code'] },
  { pattern: /deepseek/i, agents: ['deepseek'] },
  { pattern: /gemini|gemma/i, agents: ['antigravity', 'gemini'] },
  { pattern: /kimi|moonshot/i, agents: ['kimi'] },
  { pattern: /\bglm|zhipu/i, agents: ['glm'] },
  { pattern: /grok/i, agents: ['grok'] },
  { pattern: /minimax/i, agents: ['minimax'] },
  { pattern: /qwen/i, agents: ['qwen'] },
  { pattern: /mistral|devstral|codestral|magistral/i, agents: ['mistral-vibe'] },
  { pattern: /\bmuse\b/i, agents: ['muse'] },
  { pattern: /gpt|openai|codex|\bo[1-9]\b|\bastra\b|\bsol\b|\bterra\b|\bluna\b/i, agents: ['codex'] },
];

/**
 * The harness whose mark is a model's vendor's, by the model's name and then its id: the
 * session's own when it is one of the vendor's agents, else the vendor's main one, else the
 * session's agent. OpenAI's models take Codex's mark and Google's Antigravity's.
 */
export function modelVendorMark(choice: ConfigChoice, agentId: string): string {
  const own = agentId.split('~')[0];
  const name = choice.name.split(/\s+[·(]/)[0] ?? choice.name;
  const texts: string[] = [name, choice.value];
  for (const text of texts) {
    const found = VENDORS.find((vendor: VendorFamily): boolean => vendor.pattern.test(text));
    if (found !== undefined) {
      return found.agents.includes(own) ? agentId : found.agents[0];
    }
  }
  return agentId;
}

export interface SplitName {
  name: string;
  line: string | null;
}

/**
 * A row's name without what qualifies it, which leads the line under it: "Opus 5.5 (1M context)"
 * is Opus 5.5 over "1M context", and "Default (recommended)" fits as Default.
 */
export function splitModelName(choice: ConfigChoice): SplitName {
  const name = choice.name;
  const at = /\s+(?:·|\()/.exec(name);
  if (at === null) return { name, line: choice.description ?? null };
  let rest = name.substring(at.index).trim();
  if (rest.startsWith('·')) rest = rest.substring(1).trim();
  if (rest.startsWith('(') && rest.endsWith(')')) rest = rest.substring(1, rest.length - 1);
  const qualifier = rest.length > 0 ? rest.charAt(0).toUpperCase() + rest.substring(1) : '';
  const parts: string[] = [];
  if (qualifier.length > 0) parts.push(qualifier);
  if (choice.description !== undefined && choice.description.length > 0) parts.push(choice.description);
  return { name: name.substring(0, at.index), line: parts.length > 0 ? parts.join(' · ') : null };
}

/** The models under their headings, in the order the agent lists them. */
export interface ModelGroup {
  name: string;
  items: ConfigChoice[];
}

export function groupModels(items: ConfigChoice[]): ModelGroup[] {
  const order: string[] = [];
  const by: Map<string, ConfigChoice[]> = new Map();
  for (const item of items) {
    const name = item.group ?? '';
    if (!by.has(name)) order.push(name);
    const list = by.get(name) ?? [];
    list.push(item);
    by.set(name, list);
  }
  return order.map((name: string): ModelGroup => ({ name, items: by.get(name) ?? [] }));
}
