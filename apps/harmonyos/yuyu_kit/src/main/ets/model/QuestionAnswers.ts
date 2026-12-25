import type { QuestionAnswer, QuestionEnd, QuestionPrompt, QuestionResult } from './DomainModels';

export function selectQuestionChoice(answer: QuestionAnswer, choice: number, multiSelect: boolean): QuestionAnswer {
  const choices = answer.choices.includes(choice) ? answer.choices.filter((value: number): boolean => value !== choice) :
    multiSelect ? answer.choices.concat([choice]) : [choice];
  return { question: answer.question, choices, text: multiSelect ? answer.text : undefined };
}

export function writeQuestionText(answer: QuestionAnswer, text: string, multiSelect: boolean): QuestionAnswer {
  return { question: answer.question, text, choices: !multiSelect && text.trim().length > 0 ? [] : answer.choices };
}

export interface RecommendedLabelSplit {
  text: string;
  recommended: boolean;
}

export function splitRecommendedLabel(raw: string): RecommendedLabelSplit {
  const trimmed = raw.trim();
  const patterns: RegExp[] = [
    /\s*\(Recommended\)\s*$/i,
    /\s*（推荐）\s*$/,
    /\s*\(推荐\)\s*$/,
  ];
  for (let i = 0; i < patterns.length; i++) {
    if (patterns[i].test(trimmed)) {
      const cleaned = trimmed.replace(patterns[i], '').trim();
      if (cleaned.length > 0) return { text: cleaned, recommended: true };
    }
  }
  return { text: trimmed, recommended: false };
}

export function questionStepTitle(prompt: QuestionPrompt, index: number, zh: boolean): string {
  const header = (prompt.header ?? '').trim();
  if (header.length > 0 && header.length <= 24) return header;
  return zh ? `问题 ${index + 1}` : `Q${index + 1}`;
}

export function questionHeaderNote(prompt: QuestionPrompt): string | undefined {
  const header = (prompt.header ?? '').trim();
  if (header.length === 0) return undefined;
  if (header === prompt.prompt.trim()) return undefined;
  return header;
}

export function isQuestionPromptAnswered(answer: QuestionAnswer | undefined): boolean {
  if (answer === undefined) return false;
  return answer.choices.length > 0 || (answer.text?.trim().length ?? 0) > 0;
}

export interface QuestionSummaryCounts {
  answered: number;
  total: number;
}

export function questionSummaryCounts(results: QuestionResult[]): QuestionSummaryCounts {
  let answered = 0;
  for (let i = 0; i < results.length; i++) {
    if (results[i].answered) answered++;
  }
  return { answered, total: results.length };
}

/** Why a question ended without an answer; a reason this app does not know reads as none. */
export function parseQuestionEnd(value: unknown): QuestionEnd | undefined {
  return value === 'cancelled' || value === 'interrupted' || value === 'replaced' ? value : undefined;
}

/** The first line with something on it, which stands for a question once it is over. */
export function questionFirstLine(question: string): string {
  return question.split('\n').map((line: string): string => line.trim())
    .find((line: string): boolean => line.length > 0) ?? '';
}
