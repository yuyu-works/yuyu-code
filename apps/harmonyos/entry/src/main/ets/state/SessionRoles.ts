import type { ConfigChoice, RoleSuggests, SessionConfig, YuyuRole } from '../../../../../yuyu_kit/src/main/ets/index';
import type { AttachmentDraft } from './AttachmentDraft';
import type { DraftOptions } from './ComposerDrafts';
import { harnessIdOf, isBooleanOption } from '../../../../../yuyu_kit/src/main/ets/index';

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
  needsProject?: boolean;
  trial?: SessionTrial;
}

export function chooseSessionRole(hostId: string, role: YuyuRole): SessionRole {
  return { hostId, role, hints: role.suggests };
}

export function currentSessionRole(selected: SessionRole | null, hostId: string, roles: YuyuRole[]): SessionRole | null {
  if (selected === null || selected.hostId !== hostId) return null;
  const previous = selected.role;
  const role = roles.find((r: YuyuRole): boolean => r.ref === previous.ref &&
    r.origin.kind === previous.origin.kind && r.origin.id === previous.origin.id);
  return role === undefined ? null : { hostId, role, hints: selected.hints };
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
  if (option === undefined || picks.has(option.id)) return false;
  const choice = option.choices.find((c: ConfigChoice): boolean => c.value.toLowerCase() === key) ??
    option.choices.find((c: ConfigChoice): boolean => c.name.toLowerCase() === key);
  if (choice === undefined) return false;
  picks.set(option.id, choice.value);
  return true;
}

// Resolve hints against the latest options without persisting them as the user's own picks.
// The model may change the available efforts, so resolve it first.
export function roleConfig(selected: SessionRole, picks: Picks, resolve: (picks: Picks) => SessionConfig[],
  allowModel: boolean): SessionConfig[] {
  const effective = new Map<string, string | boolean>(picks);
  let options = resolve(effective);
  if (allowModel && suggest(options, effective, 'model', selected.hints.model)) options = resolve(effective);
  if (suggest(options, effective, 'thought_level', selected.hints.effort)) options = resolve(effective);
  return options;
}
