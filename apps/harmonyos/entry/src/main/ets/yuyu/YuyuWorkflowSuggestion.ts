// What an agent's suggestion of a workflow says: who does each step, where the workflow comes from,
// what it may do, and what its tools still need before it can start.

import {
  workflowDisplayText, workflowPlaces, workflowStepDisplayName,
} from '../../../../../yuyu_kit/src/main/ets/index';
import type {
  McpLibraryServer, McpMarketConnection, OpenRequest, WorkflowStep, WorkflowSuggestionItem, WorkflowSuggestionProgress,
  WorkflowSuggestionTool,
} from '../../../../../yuyu_kit/src/main/ets/index';
import { fill, returnCopy } from './YuyuWorkflowReturnText';
import { workflowEstimate } from './YuyuWorkflowWords';

/** "A", "A and B", "A, B, and C", as each language joins names. */
export function listed(names: ReadonlyArray<string>, language: string): string {
  if (names.length < 2) return names.join('');
  const zh = language.toLowerCase().startsWith('zh');
  const last = names[names.length - 1];
  const rest = names.slice(0, names.length - 1).join(zh ? '、' : ', ');
  return rest + (zh ? '和' : names.length > 2 ? ', and ' : ' and ') + last;
}

/** Whether all a conversation waits for is an answer to a workflow its agent suggests to start. */
export function asksToStart(requests: ReadonlyArray<OpenRequest> | undefined): boolean {
  return requests !== undefined && requests.length > 0 && requests.every((request: OpenRequest): boolean =>
    request.kind === 'suggestion' && request.suggestion?.purpose !== 'save');
}

export function suggestedName(card: WorkflowSuggestionItem, language: string): string {
  const name = card.workflow === undefined ? '' : workflowDisplayText(card.workflow, language).name;
  return name.length > 0 ? name : card.workflowName;
}

function suggestedSteps(card: WorkflowSuggestionItem, language: string): string {
  const count = card.workflow?.steps.length ?? 0;
  return count === 1 ? returnCopy(language).stepOne : fill(returnCopy(language).steps, 'n', String(count));
}

export function suggestionTitle(card: WorkflowSuggestionItem, language: string): string {
  const copy = returnCopy(language);
  return card.purpose === 'save' ? fill(copy.savePlan, 'name', suggestedName(card, language)) : copy.plan;
}

/** How many steps, and which of them are not simply an agent's: "4 steps, another agent does Review". */
export function suggestionSummary(card: WorkflowSuggestionItem, language: string): string {
  const workflow = card.workflow;
  if (workflow === undefined) return '';
  const copy = returnCopy(language);
  const count = suggestedSteps(card, language);
  if (card.purpose === 'save') return fill(copy.saveSummary, 'steps', count);
  const parts = [count];
  const add = (words: string, wanted: (step: WorkflowStep) => boolean): void => {
    const names = workflow.steps.filter(wanted)
      .map((step: WorkflowStep): string => workflowStepDisplayName(workflow, step.id, language));
    if (names.length > 0) parts.push(fill(words, 'steps', listed(names, language)));
  };
  add(copy.youSee, (step: WorkflowStep): boolean => step.by === 'agent' && step.youReview);
  add(copy.youDo, (step: WorkflowStep): boolean => step.by === 'you');
  add(copy.otherAgent, (step: WorkflowStep): boolean => step.reviewOf.length > 0);
  return parts.join(language.toLowerCase().startsWith('zh') ? '，' : ', ');
}

export interface SuggestedStep {
  id: string;
  name: string;
  /** An agent's id, `you`, or `auto` for whoever is picked when it starts. */
  who: string;
}

/** The steps by when they run; the first goes on with the agent that suggests them. */
export function suggestedPlaces(card: WorkflowSuggestionItem, language: string): SuggestedStep[][] {
  const workflow = card.workflow;
  if (workflow === undefined) return [];
  return workflowPlaces(workflow).map((steps: WorkflowStep[]): SuggestedStep[] =>
    steps.map((step: WorkflowStep): SuggestedStep => ({
      id: step.id,
      name: workflowStepDisplayName(workflow, step.id, language),
      who: step.by === 'you' ? 'you'
        : workflow.steps[0].id === step.id && card.agentId.length > 0 ? card.agentId : 'auto',
    })));
}

/** What starting it means for the conversation, with how long it took before. */
export function suggestionPromise(card: WorkflowSuggestionItem, language: string): string {
  const copy = returnCopy(language);
  return card.facts.pastMs === undefined || card.answer.kind !== 'waiting' ? copy.beside
    : fill(copy.besideFor, 'time', workflowEstimate(card.facts.pastMs, language));
}

/** Where the workflow comes from. */
export function suggestionSource(card: WorkflowSuggestionItem, agent: string, language: string): string {
  const copy = returnCopy(language);
  const name = suggestedName(card, language);
  if (card.purpose === 'save') return fill(copy.fromSave, 'name', name);
  if (card.source.kind === 'library') return fill(copy.fromLibrary, 'name', name);
  if (card.source.kind === 'marketplace') {
    return fill(card.approves ? copy.fromMarketAdds : copy.fromMarket, 'name', name,
      'handle', card.source.handle ?? '');
  }
  return fill(copy.fromDraft, 'agent', agent);
}

/** Who published it; empty for one that is not from the Marketplace. */
export function suggestionPublisher(card: WorkflowSuggestionItem, language: string): string {
  if (card.source.kind !== 'marketplace') return '';
  const copy = returnCopy(language);
  const installs = card.source.installs;
  return [
    card.source.handle ? '@' + card.source.handle : '',
    card.source.official === true ? copy.official : '',
    installs === undefined ? '' : installs === 1 ? copy.addedOnce : fill(copy.addedTimes, 'n', String(installs)),
    card.source.version ? fill(copy.release, 'n', card.source.version) : '',
  ].filter((part: string): boolean => part.length > 0).join(' · ');
}

/** What its agents may do, where and with which tools. */
export function suggestionAllows(card: WorkflowSuggestionItem, language: string): string {
  const copy = returnCopy(language);
  const what = card.facts.worktree === false ? copy.letsFolder : copy.letsWorktree;
  const tools = card.tools.map((tool: WorkflowSuggestionTool): string => tool.title);
  return tools.length === 0 ? what : fill(copy.letsTools, 'what', what, 'tools', listed(tools, language));
}

/** What the answer approves with it; empty when that was approved before. */
export function suggestionApproval(card: WorkflowSuggestionItem, language: string): string {
  const copy = returnCopy(language);
  if (card.purpose === 'save') return copy.approvesSave;
  if (!card.approves) return '';
  return card.source.kind === 'marketplace' ? copy.approvesRelease : copy.approvesDraft;
}

export function suggestionStartText(card: WorkflowSuggestionItem, language: string): string {
  const copy = returnCopy(language);
  if (card.purpose === 'save') return copy.save;
  if (card.answer.kind === 'failed') return copy.retry;
  return card.source.kind === 'marketplace' && card.approves ? copy.addAndStart : copy.start;
}

/** One thing Start does; empty for a kind this version does not know. */
export function suggestionItemText(item: WorkflowSuggestionProgress, language: string): string {
  const copy = returnCopy(language);
  switch (item.itemKind) {
    case 'connected': return fill(copy.itemConnected, 'name', item.title);
    case 'add': return fill(copy.itemAdd, 'name', item.title);
    case 'install': return fill(item.detail === 'skill' ? copy.itemSkill : copy.itemServer, 'name', item.title);
    case 'start': return fill(copy.itemStart, 'name', item.title);
    default: return '';
  }
}

/** A tool Start cannot put in place by itself. */
export interface ToolNeed {
  title: string;
  need: 'sign-in' | 'keys';
  /** The server's own page, once the computer keeps it. */
  serverId: string;
}

/** Which of its tools still need the user, by what the computer keeps of its MCP servers. */
export function toolNeeds(
  tools: ReadonlyArray<WorkflowSuggestionTool>,
  servers: ReadonlyArray<McpLibraryServer>,
  connections: Record<string, McpMarketConnection>,
): ToolNeed[] {
  const needs: ToolNeed[] = [];
  for (const tool of tools) {
    if (tool.setup !== 'sign-in' && tool.setup !== 'keys') continue;
    // Agents know it by its name; a workflow may name it by its id.
    const server = servers.find((row: McpLibraryServer): boolean => row.name === tool.ref) ??
      servers.find((row: McpLibraryServer): boolean => row.id === tool.ref);
    const signedIn = server !== undefined && Object.keys(connections).includes(server.id) &&
      connections[server.id].state === 'connected';
    if (server?.on === true && (tool.setup === 'keys' || signedIn)) continue;
    needs.push({ title: tool.title, need: tool.setup, serverId: server?.id ?? '' });
  }
  return needs;
}
