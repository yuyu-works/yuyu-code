// Shared outcome evaluation and localized error formatting for answering pending requests.
// Pure TypeScript so ArkTS strict mode and Node unit tests share the exact same logic.

import { botActionFailedLead, formatBotActionFailure } from './BotActionFeedback';
import type { BotActionError } from './BotActionFeedback';

/** How an answer went: nothing is set when the computer took it. */
export interface AnswerOutcome {
  /** The request was answered on another device or withdrawn before the answer came. */
  gone?: boolean;
  failure?: string;
  /** Optional host error code preserved so timeout/disconnect detection stays accurate. */
  failureCode?: string;
}

export type AnswerDecisionKind = 'accepted' | 'gone' | 'failed';

export interface AnswerDecision {
  kind: AnswerDecisionKind;
  /** True when the caller may leave or advance past this request (computer took it or answered elsewhere). */
  leaveRequest: boolean;
  /** Localized error sentence when `kind === 'failed'`; empty otherwise. */
  message: string;
}

interface CodedAnswerError {
  code?: string;
  message?: string;
}

/** True when a thrown host error reports that the request was already answered or withdrawn. */
export function isNotFoundAnswerError(error: Object | null | undefined): boolean {
  if (error === null || error === undefined || typeof error !== 'object') return false;
  const coded = error as CodedAnswerError;
  return coded.code === 'not_found';
}

/**
 * Formats a request-answer failure using the app's localized sentences.
 * Avoids claiming nothing was sent when the call timed out or lost connection mid-flight.
 */
export function formatRequestAnswerError(error: BotActionError, language: string): string {
  return formatBotActionFailure(botActionFailedLead('bot_answer_request', language), error, language);
}

/**
 * Interprets an `AnswerOutcome` returned by `AppStore` request-answering methods.
 * Only allows leaving the request when the computer accepted it or it was already answered elsewhere.
 */
export function evaluateAnswerOutcome(
  outcome: AnswerOutcome | undefined,
  language: string,
): AnswerDecision {
  if (outcome === undefined) {
    return { kind: 'failed', leaveRequest: false, message: formatRequestAnswerError('request_failed', language) };
  }
  if (outcome.gone === true) {
    return { kind: 'gone', leaveRequest: true, message: '' };
  }
  if (outcome.failure !== undefined && outcome.failure.length > 0) {
    const coded: CodedAnswerError | null = outcome.failureCode !== undefined && outcome.failureCode.length > 0
      ? { code: outcome.failureCode, message: outcome.failure }
      : null;
    const errorInput: BotActionError = coded !== null ? coded : outcome.failure;
    return {
      kind: 'failed',
      leaveRequest: false,
      message: formatRequestAnswerError(errorInput, language),
    };
  }
  return { kind: 'accepted', leaveRequest: true, message: '' };
}
