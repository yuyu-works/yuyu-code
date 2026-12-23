// What a Bot's notice card says in the width a phone has.

import type { BotNoticeEntry } from './BotModelsV2';

/** The widest routine name the badge keeps; a Chinese character counts as two. */
const ROUTINE_NAME_UNITS: number = 28;

export interface BotNoticeDisplay {
  /** Empty for the badge's own word for where the notice came from. */
  badge: string;
  sender: string;
  asked: string;
  jobTitle: string;
}

const WIDE: RegExp = /[\u1100-\u115F\u2E80-\uA4CF\uAC00-\uD7A3\uF900-\uFAFF\uFE30-\uFE6F\uFF01-\uFF60\uFFE0-\uFFE6]/;

function displayUnits(text: string): number {
  let units = 0;
  for (const character of Array.from(text)) {
    units += character.length > 1 || WIDE.test(character) ? 2 : 1;
  }
  return units;
}

function lines(text: string): string[] {
  return text.split(/[\r\n]+/).map((line: string): string => line.trim().replace(/\s+/g, ' '))
    .filter((line: string): boolean => line.length > 0);
}

function same(a: string, b: string): boolean {
  return a.length > 0 && a.toLowerCase() === b.toLowerCase();
}

/**
 * Keeps the card to one line per name. A computer without a name for a routine sends its whole prompt
 * instead, which `routineWord` then stands in for; words the card already shows are left out.
 */
export function botNoticeDisplay(entry: BotNoticeEntry, routineWord: string): BotNoticeDisplay {
  const source = lines(entry.sourceLabel);
  const routine = entry.sourceKind === 'routine';
  let badge = source.length > 0 ? source[0] : '';
  if (routine && (source.length !== 1 || displayUnits(badge) > ROUTINE_NAME_UNITS)) badge = routineWord;
  const title = lines(entry.job.title).join(' ');
  const jobTitle = title.length > 0 ? title : lines(entry.job.projectName).join(' ');
  const asked = entry.asked.trim();
  const askedLine = lines(asked).join(' ');
  const senders = lines(entry.senderLabel ?? '');
  let sender = senders.length > 0 ? senders[0] : '';
  if (same(sender, badge) || same(sender, source.join(' ')) || same(sender, source[0] ?? '') ||
    (routine && (same(sender, askedLine) || same(sender, jobTitle)))) {
    sender = '';
  }
  return { badge, sender, asked: same(askedLine, badge) && same(askedLine, jobTitle) ? '' : asked, jobTitle };
}
