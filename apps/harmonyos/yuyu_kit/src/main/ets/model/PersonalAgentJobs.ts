// Where a job given to a Bot stands, and where its result is (#408).

export type BotJobEnding = 'completed' | 'failed' | 'expired' | 'cancelled';

/**
 * Reads the English sentence a computer writes for a job that ended without words of its own. It
 * says only how the job ended, which the app tells in the user's language.
 */
export function botJobEnding(summary: string | undefined): BotJobEnding | undefined {
  const text = (summary ?? '').trim();
  // More quotation marks could be a Bot's own words, such as `Completed "A" and "B".`
  if (/^Completed "[^"]*"\.$/.test(text)) return 'completed';
  const ended = /^Task "[\s\S]*"(?: (failed|expired)\.| was (cancelled)\.)$/.exec(text);
  if (ended === null) return undefined;
  if (ended[2] !== undefined) return 'cancelled';
  return ended[1] === 'expired' ? 'expired' : 'failed';
}
