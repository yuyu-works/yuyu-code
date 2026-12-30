// Pure ArkTS-strict security diff and approval policy for staged workflow versions.
// Mirrors iOS WorkflowVersionReview.swift and Android WorkflowVersionReview.kt 1:1.

import { displayWorkflowServerName, displayWorkflowSkillName } from '../yuyu/YuyuBrand';
import type {
  PendingWorkflowRead,
  PendingWorkflowVersion,
  StepPick,
  WorkflowDefinition,
  WorkflowEntry,
  WorkflowFile,
  WorkflowOutcome,
  WorkflowProblem,
  WorkflowStep,
  WorkflowStepBy,
} from './WorkflowModels';

export type WorkflowStepChangeKind =
  | 'name'
  | 'prompt'
  | 'mode'
  | 'output'
  | 'by'
  | 'hand_in'
  | 'you_review'
  | 'interactive'
  | 'outcomes'
  | 'tools'
  | 'role'
  | 'host'
  | 'project'
  | 'permission'
  | 'allowed_paths'
  | 'review_of'
  | 'hint';

export interface WorkflowAddedStep {
  id: string;
  name: string;
  by: WorkflowStepBy;
  youReview: boolean;
  mcp: string[];
  skills: string[];
  host?: string;
  hasPrompt: boolean;
}

export interface WorkflowRemovedStep {
  id: string;
  name: string;
  hadReviewGate: boolean;
}

export interface WorkflowModifiedStep {
  id: string;
  name: string;
  changes: WorkflowStepChangeKind[];
  addedMcp: string[];
  removedMcp: string[];
  addedSkills: string[];
  removedSkills: string[];
  reviewGateRemoved: boolean;
  reviewGateAdded: boolean;
  hostChanged: boolean;
}

export interface WorkflowVersionDiff {
  hasBaseline: boolean;
  metaChanged: string[];
  stepsAdded: WorkflowAddedStep[];
  stepsRemoved: WorkflowRemovedStep[];
  stepsModified: WorkflowModifiedStep[];
  toolsAddedMcp: string[];
  toolsAddedSkills: string[];
  promptChanged: boolean;
  reviewGateRemoved: boolean;
  remoteHostChanged: boolean;
  confirmationStepIds: string[];
  pinsKept: string[];
  pinsDropped: string[];
}

export type WorkflowPendingBannerKind = 'edited' | 'may_edited' | 'named' | 'unnamed';

export type WorkflowPendingEditNoteKind =
  | 'copy_kept_undoable'
  | 'replaces_edits'
  | 'may_replace_edits'
  | 'none';

export interface WorkflowVersionDecision {
  matchedPending?: PendingWorkflowRead;
  changedWhileOpening: boolean;
  unreadable: boolean;
  incomplete: boolean;
  problems: WorkflowProblem[];
  choosesVersion: boolean;
  canApprove: boolean;
  canKeepMine: boolean;
  approveHash?: string;
  keepMineHash?: string;
}

interface CollectedTools {
  mcp: string[];
  skills: string[];
}

export function pendingVersionChoosesVersion(pending?: PendingWorkflowVersion): boolean {
  return pending !== undefined && pending.keepable === true && pending.edited !== false;
}

export function pendingReadChoosesVersion(pending?: PendingWorkflowRead): boolean {
  return pending !== undefined && pending.keepable === true && pending.edited !== false;
}

export function workflowEntryChoosesVersion(entry?: WorkflowEntry): boolean {
  return entry !== undefined && pendingVersionChoosesVersion(entry.pending);
}

const RECOGNIZED_STAGED_PERMISSIONS = new Set<string>(['read-only', 'ask', 'accept-edits', 'auto']);

/** Model-level completeness check for a staged workflow (also catches direct construction). */
export function isStagedWorkflowComplete(workflow: WorkflowDefinition): boolean {
  if (workflow.format !== 1 && workflow.format !== 2) return false;
  if (!Number.isInteger(workflow.sendBackLimit) || workflow.sendBackLimit < 1) return false;
  if (workflow.steps.length === 0) return false;
  const seenIds = new Set<string>();
  const seenTrimmedIds = new Set<string>();
  for (let i = 0; i < workflow.steps.length; i++) {
    const step = workflow.steps[i];
    const trimmedId = step.id.trim();
    if (trimmedId.length === 0 || seenIds.has(step.id) || seenTrimmedIds.has(trimmedId)) return false;
    seenIds.add(step.id);
    seenTrimmedIds.add(trimmedId);
    if (step.by !== 'agent' && step.by !== 'you') return false;
    if (step.handIn !== 'document' && step.handIn !== 'outcome' && step.handIn !== 'note') return false;
    for (let j = 0; j < step.reviewOf.length; j++) {
      if (step.reviewOf[j].trim().length === 0) return false;
    }
    if (step.permission !== undefined && !RECOGNIZED_STAGED_PERMISSIONS.has(step.permission)) return false;
    if (step.allowedPaths !== undefined) {
      for (let j = 0; j < step.allowedPaths.length; j++) {
        if (step.allowedPaths[j].trim().length === 0) return false;
      }
    }
    for (let j = 0; j < step.tools.mcp.length; j++) {
      if (step.tools.mcp[j].trim().length === 0) return false;
    }
    for (let j = 0; j < step.tools.skills.length; j++) {
      if (step.tools.skills[j].trim().length === 0) return false;
    }
  }
  return true;
}

export function pendingReadIsApprovable(pending?: PendingWorkflowRead): boolean {
  return pending !== undefined &&
    pending.hash.length > 0 &&
    pending.text.length > 0 &&
    pending.workflow !== undefined &&
    isStagedWorkflowComplete(pending.workflow) &&
    pending.problems.length === 0 &&
    pending.unreadablePayload !== true;
}

export function normalizedWorkflowStepHost(host?: string): string | undefined {
  if (host === undefined) return undefined;
  const trimmed = host.trim();
  const lower = trimmed.toLowerCase();
  if (lower.length === 0 || lower === 'local' || lower === 'self' || lower === 'this') return undefined;
  return trimmed;
}

export function workflowStepPromptPreview(step: WorkflowStep): string {
  const lines = step.prompt.split(/[\r\n\u0085\u2028\u2029]/);
  for (let i = 0; i < lines.length; i++) {
    const trimmed = lines[i].trim();
    if (trimmed.length > 0) return trimmed;
  }
  return '';
}

export function workflowStepDisplayTools(step: WorkflowStep, chinese: boolean): string[] {
  const out: string[] = [];
  for (let i = 0; i < step.tools.mcp.length; i++) {
    const label = displayWorkflowServerName(step.tools.mcp[i], chinese);
    if (!out.includes(label)) out.push(label);
  }
  for (let i = 0; i < step.tools.skills.length; i++) {
    const label = displayWorkflowSkillName(step.tools.skills[i]);
    if (!out.includes(label)) out.push(label);
  }
  return out;
}

function setDiffSorted(next: string[], prev: string[]): string[] {
  const prevSet = new Set<string>(prev);
  const out: string[] = [];
  for (let i = 0; i < next.length; i++) {
    const item = next[i];
    if (!prevSet.has(item) && !out.includes(item)) out.push(item);
  }
  out.sort();
  return out;
}

function sameStringSet(a: string[], b: string[]): boolean {
  const sa = Array.from(new Set<string>(a)).sort();
  const sb = Array.from(new Set<string>(b)).sort();
  if (sa.length !== sb.length) return false;
  for (let i = 0; i < sa.length; i++) {
    if (sa[i] !== sb[i]) return false;
  }
  return true;
}

function sameOutcomes(a: WorkflowOutcome[], b: WorkflowOutcome[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    const oa = a[i];
    const ob = b[i];
    if (oa.name !== ob.name || oa.end !== ob.end || oa.limit !== ob.limit) return false;
    if (oa.to.length !== ob.to.length) return false;
    for (let j = 0; j < oa.to.length; j++) {
      if (oa.to[j] !== ob.to[j]) return false;
    }
  }
  return true;
}

function collectWorkflowTools(workflow: WorkflowDefinition): CollectedTools {
  const mcp: string[] = [];
  const skills: string[] = [];
  for (let i = 0; i < workflow.steps.length; i++) {
    const step = workflow.steps[i];
    for (let j = 0; j < step.tools.mcp.length; j++) {
      if (!mcp.includes(step.tools.mcp[j])) mcp.push(step.tools.mcp[j]);
    }
    for (let j = 0; j < step.tools.skills.length; j++) {
      if (!skills.includes(step.tools.skills[j])) skills.push(step.tools.skills[j]);
    }
  }
  mcp.sort();
  skills.sort();
  return { mcp, skills };
}

function diffWorkflowStep(prev: WorkflowStep, next: WorkflowStep): WorkflowModifiedStep | undefined {
  const changes: WorkflowStepChangeKind[] = [];
  if (prev.name !== next.name) changes.push('name');
  if (prev.prompt.trim() !== next.prompt.trim()) changes.push('prompt');
  if ((prev.mode ?? '') !== (next.mode ?? '')) changes.push('mode');
  if ((prev.output ?? '') !== (next.output ?? '')) changes.push('output');
  if (prev.by !== next.by) changes.push('by');
  if (prev.handIn !== next.handIn) changes.push('hand_in');
  if (prev.youReview !== next.youReview) changes.push('you_review');
  if ((prev.interactive === true) !== (next.interactive === true)) changes.push('interactive');
  if (!sameOutcomes(prev.outcomes, next.outcomes)) changes.push('outcomes');

  const addedMcp = setDiffSorted(next.tools.mcp, prev.tools.mcp);
  const removedMcp = setDiffSorted(prev.tools.mcp, next.tools.mcp);
  const addedSkills = setDiffSorted(next.tools.skills, prev.tools.skills);
  const removedSkills = setDiffSorted(prev.tools.skills, next.tools.skills);
  if (addedMcp.length > 0 || removedMcp.length > 0 || addedSkills.length > 0 || removedSkills.length > 0) {
    changes.push('tools');
  }

  if ((prev.role ?? '') !== (next.role ?? '')) changes.push('role');
  const hostChanged = normalizedWorkflowStepHost(prev.host) !== normalizedWorkflowStepHost(next.host);
  if (hostChanged) changes.push('host');
  if ((prev.project ?? '') !== (next.project ?? '')) changes.push('project');
  if ((prev.permission ?? '') !== (next.permission ?? '')) changes.push('permission');
  if (!sameStringSet(prev.allowedPaths ?? [], next.allowedPaths ?? [])) changes.push('allowed_paths');
  if (!sameStringSet(prev.reviewOf, next.reviewOf)) changes.push('review_of');
  if ((prev.hint ?? '').trim() !== (next.hint ?? '').trim()) changes.push('hint');

  if (changes.length === 0) return undefined;
  const prevGate = prev.by === 'you' || prev.youReview;
  const nextGate = next.by === 'you' || next.youReview;
  return {
    id: next.id,
    name: next.name,
    changes,
    addedMcp,
    removedMcp,
    addedSkills,
    removedSkills,
    reviewGateRemoved: prevGate && !nextGate,
    reviewGateAdded: !prevGate && nextGate,
    hostChanged,
  };
}

export function computeWorkflowVersionDiff(
  current: WorkflowDefinition | undefined,
  next: WorkflowDefinition,
  pins: Record<string, StepPick> = {},
): WorkflowVersionDiff {
  const validAgentSteps = new Set<string>();
  for (let i = 0; i < next.steps.length; i++) {
    if (next.steps[i].by === 'agent') validAgentSteps.add(next.steps[i].id);
  }
  const pinKeys = Object.keys(pins).sort();
  const pinsKept: string[] = [];
  const pinsDropped: string[] = [];
  for (let i = 0; i < pinKeys.length; i++) {
    if (validAgentSteps.has(pinKeys[i])) pinsKept.push(pinKeys[i]);
    else pinsDropped.push(pinKeys[i]);
  }

  const confirmationStepIds: string[] = [];
  for (let i = 0; i < next.steps.length; i++) {
    const s = next.steps[i];
    if (s.by === 'you' || s.youReview) confirmationStepIds.push(s.id);
  }
  const nextTools = collectWorkflowTools(next);

  if (current === undefined) {
    return {
      hasBaseline: false,
      metaChanged: [],
      stepsAdded: [],
      stepsRemoved: [],
      stepsModified: [],
      toolsAddedMcp: nextTools.mcp,
      toolsAddedSkills: nextTools.skills,
      promptChanged: false,
      reviewGateRemoved: false,
      remoteHostChanged: false,
      confirmationStepIds,
      pinsKept,
      pinsDropped,
    };
  }

  const metaChanged: string[] = [];
  if (current.name !== next.name) metaChanged.push('name');
  if (current.description.trim() !== next.description.trim()) metaChanged.push('description');
  if (current.sendBackLimit !== next.sendBackLimit) metaChanged.push('send_back_limit');
  if ((current.parallel ?? 3) !== (next.parallel ?? 3)) metaChanged.push('parallel');
  if (current.maxRounds !== next.maxRounds) metaChanged.push('max_rounds');
  if (current.maxDurationMinutes !== next.maxDurationMinutes) metaChanged.push('max_duration_minutes');

  const prevById = new Map<string, WorkflowStep>();
  for (let i = 0; i < current.steps.length; i++) {
    if (!prevById.has(current.steps[i].id)) prevById.set(current.steps[i].id, current.steps[i]);
  }
  const nextById = new Map<string, WorkflowStep>();
  for (let i = 0; i < next.steps.length; i++) {
    if (!nextById.has(next.steps[i].id)) nextById.set(next.steps[i].id, next.steps[i]);
  }

  const stepsAdded: WorkflowAddedStep[] = [];
  const stepsModified: WorkflowModifiedStep[] = [];
  for (let i = 0; i < next.steps.length; i++) {
    const step = next.steps[i];
    const oldStep = prevById.get(step.id);
    if (oldStep === undefined) {
      const added: WorkflowAddedStep = {
        id: step.id,
        name: step.name,
        by: step.by,
        youReview: step.youReview,
        mcp: step.tools.mcp.slice(),
        skills: step.tools.skills.slice(),
        hasPrompt: step.prompt.trim().length > 0,
      };
      const host = normalizedWorkflowStepHost(step.host);
      if (host !== undefined) added.host = host;
      stepsAdded.push(added);
    } else {
      const mod = diffWorkflowStep(oldStep, step);
      if (mod !== undefined) stepsModified.push(mod);
    }
  }

  const stepsRemoved: WorkflowRemovedStep[] = [];
  const seenRemovedIds = new Set<string>();
  for (let i = 0; i < current.steps.length; i++) {
    const oldStep = current.steps[i];
    if (!nextById.has(oldStep.id) && !seenRemovedIds.has(oldStep.id)) {
      seenRemovedIds.add(oldStep.id);
      stepsRemoved.push({
        id: oldStep.id,
        name: oldStep.name,
        hadReviewGate: oldStep.by === 'you' || oldStep.youReview,
      });
    }
  }

  const prevTools = collectWorkflowTools(current);
  const toolsAddedMcp = setDiffSorted(nextTools.mcp, prevTools.mcp);
  const toolsAddedSkills = setDiffSorted(nextTools.skills, prevTools.skills);

  let promptChanged = false;
  for (let i = 0; i < stepsModified.length; i++) {
    if (stepsModified[i].changes.includes('prompt')) promptChanged = true;
  }
  for (let i = 0; i < stepsAdded.length; i++) {
    if (stepsAdded[i].hasPrompt) promptChanged = true;
  }

  let reviewGateRemoved = false;
  for (let i = 0; i < stepsModified.length; i++) {
    if (stepsModified[i].reviewGateRemoved) reviewGateRemoved = true;
  }
  for (let i = 0; i < stepsRemoved.length; i++) {
    if (stepsRemoved[i].hadReviewGate) reviewGateRemoved = true;
  }

  let remoteHostChanged = false;
  for (let i = 0; i < stepsAdded.length; i++) {
    if (stepsAdded[i].host !== undefined) remoteHostChanged = true;
  }
  for (let i = 0; i < stepsModified.length; i++) {
    if (stepsModified[i].hostChanged) remoteHostChanged = true;
  }

  return {
    hasBaseline: true,
    metaChanged,
    stepsAdded,
    stepsRemoved,
    stepsModified,
    toolsAddedMcp,
    toolsAddedSkills,
    promptChanged,
    reviewGateRemoved,
    remoteHostChanged,
    confirmationStepIds,
    pinsKept,
    pinsDropped,
  };
}

export function workflowPendingBannerKind(pending: PendingWorkflowVersion): WorkflowPendingBannerKind {
  if (pendingVersionChoosesVersion(pending)) {
    return pending.edited === true ? 'edited' : 'may_edited';
  }
  const version = (pending.version ?? '').trim();
  return version.length > 0 ? 'named' : 'unnamed';
}

export function workflowPendingReadBannerKind(pending: PendingWorkflowRead): WorkflowPendingBannerKind {
  if (pendingReadChoosesVersion(pending)) {
    return pending.edited === true ? 'edited' : 'may_edited';
  }
  const version = (pending.version ?? '').trim();
  return version.length > 0 ? 'named' : 'unnamed';
}

export function workflowPendingEditNoteKind(
  pending: PendingWorkflowRead,
  supportsUndo: boolean = false,
): WorkflowPendingEditNoteKind {
  if (supportsUndo && pendingReadChoosesVersion(pending)) return 'copy_kept_undoable';
  if (pending.edited === true) return 'replaces_edits';
  if (pending.edited === undefined) return 'may_replace_edits';
  return 'none';
}

export function evaluateWorkflowVersionReview(
  expectedHash: string,
  file: WorkflowFile | undefined,
  isOnline: boolean,
  isBusy: boolean,
  isPaused: boolean,
  readError: string,
): WorkflowVersionDecision {
  if (readError.length > 0 || file === undefined) {
    return {
      changedWhileOpening: false,
      unreadable: false,
      incomplete: false,
      problems: [],
      choosesVersion: false,
      canApprove: false,
      canKeepMine: false,
    };
  }

  const readPending = file.pending;
  const entryPending = file.entry.pending;
  if (
    readPending === undefined ||
    entryPending === undefined ||
    readPending.hash.length === 0 ||
    readPending.hash !== entryPending.hash
  ) {
    return {
      changedWhileOpening: false,
      unreadable: true,
      incomplete: false,
      problems: readPending?.problems ?? [],
      choosesVersion: false,
      canApprove: false,
      canKeepMine: false,
    };
  }

  const changedWhileOpening = expectedHash.length > 0 && readPending.hash !== expectedHash;
  const chooses = pendingReadChoosesVersion(readPending);
  const incomplete =
    readPending.unreadablePayload === true ||
    (readPending.workflow !== undefined && !isStagedWorkflowComplete(readPending.workflow));
  const missingBaseline = file.entry.workflow === undefined && !chooses;
  const missingActiveText = file.entry.workflow !== undefined && file.text === undefined;
  const unreadable =
    readPending.workflow === undefined ||
    incomplete ||
    readPending.text.length === 0 ||
    missingBaseline ||
    missingActiveText;

  const interactive = isOnline && !isBusy && !isPaused;
  const canApprove = interactive && !unreadable && pendingReadIsApprovable(readPending);
  const canKeepMine = interactive && chooses && !unreadable;

  const out: WorkflowVersionDecision = {
    matchedPending: readPending,
    changedWhileOpening,
    unreadable,
    incomplete,
    problems: readPending.problems,
    choosesVersion: chooses,
    canApprove,
    canKeepMine,
  };
  if (canApprove) out.approveHash = readPending.hash;
  if (canKeepMine) out.keepMineHash = readPending.hash;
  return out;
}

export function currentWorkflowApprovalHash(entry?: WorkflowEntry): string | undefined {
  if (entry === undefined) return undefined;
  if (entry.approval !== 'pending' && entry.approval !== 'changed') return undefined;
  if (entry.workflow === undefined || entry.hash.length === 0) return undefined;
  return entry.hash;
}

export function verifyBeforeApprovePendingWorkflow(
  shownHash: string,
  latestEntry: WorkflowEntry | undefined,
  file: WorkflowFile | undefined,
  isOnline: boolean,
): boolean {
  if (!isOnline || shownHash.length === 0) return false;
  if (latestEntry === undefined || file === undefined) return false;
  const latestPending = latestEntry.pending;
  const readPending = file.pending;
  const fileEntryPending = file.entry.pending;
  if (latestPending === undefined || readPending === undefined || fileEntryPending === undefined) return false;
  if (latestPending.hash !== shownHash || readPending.hash !== shownHash || fileEntryPending.hash !== shownHash) {
    return false;
  }
  if (!pendingReadIsApprovable(readPending)) return false;
  if (file.entry.workflow === undefined && !pendingReadChoosesVersion(readPending)) return false;
  if (file.entry.workflow !== undefined && file.text === undefined) return false;
  return true;
}
