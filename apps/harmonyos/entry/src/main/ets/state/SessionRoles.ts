import type { ConfigChoice, RoleSuggests, SessionConfig, YuyuRole } from '../../../../../yuyu_kit/src/main/ets/index';
import type { AttachmentDraft } from './AttachmentDraft';
import type { DraftOptions } from './ComposerDrafts';
import { harnessIdOf, isBooleanOption, optionTakes } from '../../../../../yuyu_kit/src/main/ets/index';

export interface SessionRole {
  hostId: string;
  role: YuyuRole;
  hints: RoleSuggests;
}

/** Something a workflow handed in, by its link. */
export interface CarriedDocument {
  link: string;
  name: string;
}

/** What a new conversation goes on with: the results of a workflow, and the user's own draft before them. */
export interface CarriedWork {
  /** The computer the documents are on. */
  hostId: string;
  documents: CarriedDocument[];
  /** What the box held at first, to tell when the user has written something else. */
  offered: string;
  /** The part of it that was being written already, which stays the draft until this is sent. */
  before: string;
}

// A starter from the marketplace lives only as long as its navigation entry.
export interface SessionTrial {
  id: number;
  text: string;
  carried?: CarriedWork;
  box?: AttachmentDraft;
  changed?: () => void;
  closed?: boolean;
  starting?: boolean;
}

// Route choices survive a pane rebuild even if an empty composer has no saved options.
export interface SessionRoleDraft {
  owner: string;
  revision?: number;
  selected?: SessionRole;
  options?: DraftOptions;
  draftEffortId?: string;
  needsProject?: boolean;
  trial?: SessionTrial;
}

export function chooseSessionRole(hostId: string, role: YuyuRole): SessionRole {
  return { hostId, role, hints: role.suggests };
}

function roleBaseName(ref: string): string {
  const colon = ref.indexOf(':');
  return colon > 0 ? ref.slice(colon + 1) : ref;
}

// Always qualify a role ref by origin so host resolution cannot shift to a newly added same-named role.
export function sessionRoleRef(role: YuyuRole): string {
  if (role.ref.indexOf(':') > 0) return role.ref;
  if (role.origin.kind === 'plugin') {
    const qualifier = typeof role.origin.name === 'string' ? role.origin.name.trim() : '';
    return qualifier.length > 0 ? `${qualifier}:${role.ref}` : role.ref;
  }
  return `user:${role.ref}`;
}

export function currentSessionRole(selected: SessionRole | null, hostId: string, roles: YuyuRole[]): SessionRole | null {
  if (selected === null || selected.hostId !== hostId) return null;
  const previous = selected.role;
  const name = roleBaseName(previous.ref);
  const role = roles.find((r: YuyuRole): boolean => roleBaseName(r.ref) === name &&
    r.origin.kind === previous.origin.kind && r.origin.id === previous.origin.id &&
    r.origin.name === previous.origin.name);
  // Re-read the suggestions even when the reference is unchanged. Manual picks live in the draft.
  return role === undefined ? null : chooseSessionRole(hostId, role);
}

export function roleAgent(wanted: string | undefined, agents: string[]): string | undefined {
  if (!wanted) return undefined;
  return agents.find((id: string): boolean => id === wanted) ??
    agents.find((id: string): boolean => harnessIdOf(id) === wanted);
}

// Keep a manual choice even when a later config gives the option a different id.
export function withManualOption(selected: SessionRole | null, category: string): SessionRole | null {
  if (selected === null) return null;
  const hints: RoleSuggests = {
    model: category === 'model' ? undefined : selected.hints.model,
    effort: category === 'thought_level' ? undefined : selected.hints.effort,
  };
  return { hostId: selected.hostId, role: selected.role, hints };
}

type Picks = Map<string, string | boolean>;

function suggest(options: SessionConfig[], picks: Picks, category: string, wanted?: string): boolean {
  const key = wanted?.trim().toLowerCase();
  if (!key) return false;
  const option = options.find((o: SessionConfig): boolean => o.category === category && !isBooleanOption(o));
  if (option === undefined) return false;
  const manual = picks.get(option.id);
  if (manual !== undefined && optionTakes(option, manual)) return false;
  const choice = option.choices.find((c: ConfigChoice): boolean => c.value.toLowerCase() === key) ??
    option.choices.find((c: ConfigChoice): boolean => c.name.toLowerCase() === key);
  if (choice === undefined) return false;
  picks.set(option.id, choice.value);
  return true;
}

// Resolve hints against the latest options without persisting them as the user's own picks.
// The model may change the available efforts, so resolve it first.
export function roleConfig(selected: SessionRole, picks: Picks, resolve: (picks: Picks) => SessionConfig[],
  allowModel: boolean, cachedLevels?: Set<string>): SessionConfig[] {
  const effective = new Map<string, string | boolean>(picks);
  let options = resolve(effective);
  const switched = allowModel && suggest(options, effective, 'model', selected.hints.model);
  if (switched) options = resolve(effective);
  const level = options.find((o: SessionConfig): boolean => o.category === 'thought_level');
  if (level === undefined) return options;
  const manual = effective.get(level.id);
  if (manual !== undefined && optionTakes(level, manual)) return options;
  if (suggest(options, effective, 'thought_level', selected.hints.effort)) return resolve(effective);
  if (!switched) return options;

  // An incompatible pick must not hide the prepared level or turn a cached default into a pick.
  const base = new Map<string, string | boolean>(picks);
  base.delete(level.id);
  const original = resolve(base).find((o: SessionConfig): boolean => o.category === 'thought_level');
  if (original && optionTakes(level, original.value)) {
    effective.set(level.id, original.value);
    return resolve(effective);
  }
  cachedLevels?.add(level.id);
  return options;
}
