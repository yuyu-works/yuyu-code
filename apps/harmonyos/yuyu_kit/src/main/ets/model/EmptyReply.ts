// A turn that ended normally though the agent gave nothing: no words, no tool call and nothing else
// to show for it. The same rule as the desktop app's `empty-reply.ts`, read off the entries as the
// computer sent them: anything that may count as an answer, or cannot be told, is no empty reply.

export type RawThreadEntry = Record<string, unknown>;

/** What the rule needs of the session itself. */
export interface EmptyReplyScope {
  origin?: string;
  /** The turn is still open while its background work runs. */
  waitingBackground: boolean;
}

/** An empty reply, by the `turn_end` entry it ended at. */
export interface EmptyReply {
  endId: string;
  /** Its message can be sent again: the user's own, of the latest turn. */
  retryable: boolean;
}

/** One command or more at the start; a path such as `/tmp/a` is none. */
const STARTS_WITH_COMMAND: RegExp = /^\s*\/[^\s/]+(?=\s|$)/;

function has(entry: RawThreadEntry, key: string): boolean {
  return entry[key] !== undefined && entry[key] !== null;
}

function isSet(entry: RawThreadEntry, key: string): boolean {
  return has(entry, key) && entry[key] !== false;
}

function startsTurn(entry: RawThreadEntry): boolean {
  return entry['kind'] === 'user' && entry['steered'] !== true;
}

/** Whether an entry inside a turn says nothing of what the agent did or answered. */
function saysNothing(entry: RawThreadEntry): boolean {
  switch (entry['kind']) {
    case 'thought':
      return true;
    case 'bot_channel_reply':
      // Kettu's own line about where a reply went, which may come once the next turn has started.
      return true;
    case 'task_delivery':
      // A workflow's result, which comes from beside the conversation at any time.
      return true;
    case 'agent': {
      const markdown = entry['markdown'];
      const attachments = entry['attachments'];
      return typeof markdown === 'string' && markdown.trim().length === 0 &&
        (!has(entry, 'attachments') || (Array.isArray(attachments) && attachments.length === 0));
    }
    case 'notice':
      // About the session's setup, which can come at the start of any turn.
      return isSet(entry, 'configWarning') || isSet(entry, 'restarted') || isSet(entry, 'runsOn');
    default:
      return false;
  }
}

/** A command's turn often ends with no reply, as `/compact` does. */
function isCommand(prompt: RawThreadEntry): boolean {
  const content = prompt['content'];
  if (!Array.isArray(content)) return false;
  for (let i = 0; i < content.length; i++) {
    const part = content[i] as RawThreadEntry | null | undefined;
    if (part === null || part === undefined || part['type'] !== 'text') continue;
    const words = part['text'];
    return has(part, 'command') || (typeof words === 'string' && STARTS_WITH_COMMAND.test(words));
  }
  return false;
}

/** Where the message is whose turn ended at `at` with an empty reply; -1 for any other turn. */
function emptyReplyPrompt(entries: ReadonlyArray<RawThreadEntry>, at: number): number {
  let prompt = -1;
  for (let i = at - 1; i >= 0 && prompt < 0; i--) {
    // A round background work set off ends after the turn's own end, so it finds that end here.
    if (startsTurn(entries[i])) prompt = i;
    else if (!saysNothing(entries[i])) return -1;
  }
  if (prompt < 0) return -1;
  const message = entries[prompt];
  if (isSet(message, 'approval') || isSet(message, 'shown') || isCommand(message)) return -1;
  // The agent went on by itself after the end, as when its background work was over.
  for (let i = at + 1; i < entries.length; i++) {
    const entry = entries[i];
    if (startsTurn(entry)) break;
    const kind = entry['kind'];
    if (kind === 'turn_end' || kind === 'git' || kind === 'bot_channel_reply' || kind === 'task_delivery') continue;
    if (kind === 'notice' && !isSet(entry, 'backgroundEnded')) continue;
    return -1;
  }
  return prompt;
}

/** Only the user's own message of the latest turn: an older one would go out of its order. */
function canSendAgain(entries: ReadonlyArray<RawThreadEntry>, prompt: number, at: number, origin?: string): boolean {
  if (origin === 'subagent' || origin === 'bot_work') return false;
  const message = entries[prompt];
  // An answer to a channel's message goes back to its chat, which one sent from here would not.
  if (has(message, 'from') || has(message, 'approval') || has(message, 'kettu') || has(message, 'channel')) return false;
  for (let i = entries.length - 1; i > at; i--) {
    // A failure after the turn has a retry of its own.
    if (entries[i]['kind'] === 'user' || (entries[i]['kind'] === 'notice' && entries[i]['severity'] === 'error')) {
      return false;
    }
  }
  return true;
}

/** The turns of a thread that ended with an empty reply. */
export function emptyReplies(entries: ReadonlyArray<RawThreadEntry>, scope: EmptyReplyScope): EmptyReply[] {
  const found: EmptyReply[] = [];
  for (let at = 0; at < entries.length; at++) {
    const end = entries[at];
    if (end['kind'] !== 'turn_end' || end['stopReason'] !== 'end_turn') continue;
    const prompt = emptyReplyPrompt(entries, at);
    if (prompt < 0) continue;
    // The latest turn is still open while its background work runs, and can go on with a reply.
    if (scope.waitingBackground && !entries.slice(at + 1).some(startsTurn)) continue;
    found.push({ endId: String(end['id']), retryable: canSendAgain(entries, prompt, at, scope.origin) });
  }
  return found;
}

// MARK: - Retry

/** One press of Retry. It stays `sending` after a success, until the turn that starts is in the thread. */
interface RetryPress {
  requestId: string;
  sending: boolean;
  failure?: Error;
}

/** The presses of Retry under empty replies. Nothing here sends by itself. */
export class EmptyReplyRetries {
  private readonly presses: Map<string, RetryPress> = new Map();

  isSending(sessionId: string, endId: string): boolean {
    return this.presses.get(`${sessionId}|${endId}`)?.sending === true;
  }

  failure(sessionId: string, endId: string): Error | undefined {
    return this.presses.get(`${sessionId}|${endId}`)?.failure;
  }

  /**
   * Sends once, unless a press is on its way. A press after a failure has the same request id, so a
   * message that did arrive is not sent twice.
   */
  async press(
    sessionId: string,
    endId: string,
    newRequestId: () => string,
    send: (requestId: string) => Promise<void>,
    changed: () => void,
  ): Promise<void> {
    const key = `${sessionId}|${endId}`;
    const before = this.presses.get(key);
    if (before?.sending === true) return;
    const press: RetryPress = { requestId: before?.requestId ?? newRequestId(), sending: true };
    this.presses.set(key, press);
    changed();
    try {
      await send(press.requestId);
    } catch (error) {
      press.sending = false;
      press.failure = error instanceof Error ? error : new Error(String(error));
      changed();
    }
  }
}
