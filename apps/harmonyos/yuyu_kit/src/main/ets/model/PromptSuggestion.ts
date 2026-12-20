// Pure formatting, visibility guard, and optimistic suppression rules for the composer's
// next-message suggestion (`session.suggestion`), ported 1:1 from Kettu for iOS PromptSuggestion.swift.

import type { SessionOrigin, SessionStatus } from './DomainModels';

export const PROMPT_SUGGESTION_MAX_PREVIEW_LINES: number = 3;

/** Collapses runs of whitespace and newlines into single spaces so multi-line previews wrap cleanly. */
export function previewSuggestionText(raw: string | undefined): string | null {
  if (raw === undefined || raw.length === 0) {
    return null;
  }
  const collapsed = raw.replace(/\s+/g, ' ').trim();
  return collapsed.length > 0 ? collapsed : null;
}

/** Returns raw suggestion text ready to insert into the draft, or null when blank. */
export function acceptedSuggestionText(raw: string | undefined): string | null {
  if (raw === undefined || raw.trim().length === 0) {
    return null;
  }
  return raw;
}

export interface PromptSuggestionVisibilityInput {
  isConnected: boolean;
  status: SessionStatus;
  isActivelyRunning: boolean;
  origin: SessionOrigin;
  hasWaitingPermission?: boolean;
  hasLimitReached?: boolean;
  isSwitchingAgent?: boolean;
  isRewound?: boolean;
  hasRunningTask?: boolean;
  hasDraftText?: boolean;
  hasAttachments?: boolean;
  hasComments?: boolean;
  isHistoryOpen?: boolean;
  isBrowsingHistory?: boolean;
  isPickerOpen?: boolean;
}

/**
 * Mirrors desktop and iOS composer idle-placeholder guards: a suggestion only shows when the
 * session is idle (or waiting on background work), connected, and nothing else owns the input.
 */
export function canDisplaySuggestion(input: PromptSuggestionVisibilityInput): boolean {
  if (!input.isConnected) return false;
  if (input.isActivelyRunning) return false;
  if (input.status === 'starting' || input.status === 'awaiting_permission' || input.status === 'auth_required') {
    return false;
  }
  if (input.origin === 'task' || input.origin === 'subagent' || input.origin === 'bot_work') {
    return false;
  }
  if (input.hasWaitingPermission === true || input.hasLimitReached === true || input.isSwitchingAgent === true ||
    input.isRewound === true || input.hasRunningTask === true) {
    return false;
  }
  if (input.hasDraftText === true || input.hasAttachments === true || input.hasComments === true ||
    input.isHistoryOpen === true || input.isBrowsingHistory === true || input.isPickerOpen === true) {
    return false;
  }
  return true;
}

export interface SuggestionHoldToken {
  id: number;
}

interface SuggestionHold {
  id: number;
  clearedSuggestion: string | null;
  superseded: boolean;
}

/**
 * Tracks client-side dismissal and optimistic suppression while a send is in flight,
 * restoring unsuperseded suggestions if a send fails.
 */
export class PromptSuggestionState {
  private nextId: number = 1;
  private dismissedSuggestion: string | null = null;
  private lastObservedSuggestion: string | null = null;
  private holds: SuggestionHold[] = [];

  observe(raw: string | undefined, isActivelyRunning: boolean): void {
    const normalized = acceptedSuggestionText(raw);
    if (normalized !== this.lastObservedSuggestion) {
      if (this.dismissedSuggestion !== null && normalized !== this.dismissedSuggestion) {
        this.dismissedSuggestion = null;
      }
      for (let i = 0; i < this.holds.length; i++) {
        if (normalized !== this.holds[i].clearedSuggestion) {
          this.holds[i].superseded = true;
        }
      }
      this.lastObservedSuggestion = normalized;
    }
    if (isActivelyRunning) {
      for (let i = 0; i < this.holds.length; i++) {
        this.holds[i].superseded = true;
      }
    }
  }

  dismiss(raw: string | undefined): void {
    this.dismissedSuggestion = acceptedSuggestionText(raw);
  }

  beginSend(raw: string | undefined): SuggestionHoldToken {
    const id = this.nextId++;
    this.holds.push({ id, clearedSuggestion: acceptedSuggestionText(raw), superseded: false });
    return { id };
  }

  endSend(token: SuggestionHoldToken, failed: boolean): void {
    const index = this.holds.findIndex((item: SuggestionHold): boolean => item.id === token.id);
    if (index < 0) return;
    const hold = this.holds[index];
    this.holds.splice(index, 1);
    if (!failed && !hold.superseded && hold.clearedSuggestion !== null) {
      this.dismissedSuggestion = hold.clearedSuggestion;
    }
  }

  visible(raw: string | undefined): string | null {
    const text = acceptedSuggestionText(raw);
    if (text === null) return null;
    if (this.holds.length > 0) return null;
    if (this.dismissedSuggestion === text) return null;
    return text;
  }

  reset(): void {
    this.dismissedSuggestion = null;
    this.lastObservedSuggestion = null;
    this.holds = [];
  }
}
