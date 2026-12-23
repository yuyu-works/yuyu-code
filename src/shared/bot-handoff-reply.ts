// The words a Bot wrote for the user to send on to someone, at the end of its answer to a job.

/** Those words apart from the rest of the answer, so that a card shows and copies them alone. */
export interface HandoffReply {
  /** Whom they are for, in the Bot's words and without the colon, such as "Reply to Mr. Wang". */
  label: string
  /** The words to send, without their quote marks. */
  text: string
  /** The answer without them; empty when it was nothing else. */
  rest: string
}

/** A longer line before the quote is part of the answer, not a label. */
const LABEL_CHARS = 80

const QUOTED = /^ {0,3}> ?/
const FENCE = /^ {0,3}(?:```|~~~)/

/** Finds them: a Markdown quote that ends the answer, after a short line that ends with a colon. */
export function splitHandoffReply(answer: string): HandoffReply | null {
  const lines = answer.trimEnd().split('\n')
  let quote = lines.length
  while (quote > 0 && QUOTED.test(lines[quote - 1]!)) quote--
  let end = quote
  while (end > 0 && lines[end - 1]!.trim() === '') end--
  const line = (lines[end - 1] ?? '').replace(/[*_#]+/g, '').trim()
  const label = line.replace(/\s*[:：]$/, '')
  const text = lines
    .slice(quote)
    .map((item) => item.replace(QUOTED, ''))
    .join('\n')
    .trim()
  if (text === '' || label === '' || label === line || label.length > LABEL_CHARS) return null
  // In an open code block the marks are code.
  if (lines.slice(0, end).filter((item) => FENCE.test(item)).length % 2 === 1) return null
  return {
    label,
    text,
    rest: lines
      .slice(0, end - 1)
      .join('\n')
      .trim(),
  }
}
