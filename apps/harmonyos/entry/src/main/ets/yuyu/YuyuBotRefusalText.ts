// What a computer says about a Bot's work, in the user's language. Computers word it in English;
// newer ones also give a `reason`, which is surer than the words but names no Bot, so both are read.
// Pure TypeScript with no .ets imports so Node.js unit tests can check the sentences.

import { botJobEnding, wordedText } from '../../../../../yuyu_kit/src/main/ets/index';
import type {
  BotJob,
  BotJobFailure,
  HostMessage,
  ShareAttemptError,
} from '../../../../../yuyu_kit/src/main/ets/index';
import { HostCallError, HostRequestNotStarted, isUnsentHostRequest } from '../state/HostSessions';
import { formatRpcFailure } from './YuyuServerCopy';

export type BotRefusalKind =
  | 'already_reassigned' | 'already_assigned' | 'same_target' | 'bot_paused' | 'bot_moved' | 'bot_private'
  | 'handoffs_off' | 'daily_limit' | 'start_failed' | 'bot_gone' | 'job_gone' | 'computer_offline'
  | 'computer_unreachable' | 'computer_gone' | 'source_offline' | 'still_stopping' | 'not_waiting' | 'status_changed';

export interface BotRefusal {
  kind: BotRefusalKind;
  /** The Bot, the computer or the limit the sentence names, when it does. */
  name?: string;
  detail?: string;
}

interface SentenceRule {
  kind: BotRefusalKind;
  pattern: RegExp;
}

const SENTENCES: SentenceRule[] = [
  { kind: 'bot_paused', pattern: /^Bot "(.+)" is paused(?:\.|\. .+)?$/ },
  { kind: 'daily_limit', pattern: /^Bot "(.+)" reached its daily dispatch limit \((\d+)\)\.?$/ },
  { kind: 'bot_moved', pattern: /^Bot "(.+)" moved to another computer(?: .+)?\.?$/ },
  { kind: 'bot_private', pattern: /^Bot "(.+)" is private\b.*$/ },
  { kind: 'handoffs_off', pattern: /^Bot "(.+)" (?:does not accept|is not accepting) hand-?offs\b.*$/i },
  { kind: 'already_assigned', pattern: /^This job (?:is|was) already (?:assigned to|owned by) "(.+)"\.?$/ },
  { kind: 'same_target', pattern: /^This work request is already running on that target\.?$/ },
  { kind: 'already_reassigned', pattern: /^This (?:work request|handoff) was already reassigned(?: or superseded)?\.?$/ },
  { kind: 'still_stopping', pattern: /^The previous work session has not stopped yet\.?$/ },
  { kind: 'not_waiting', pattern: /^Request \S+ is not waiting for its computer\.?$/ },
  { kind: 'status_changed', pattern: /^Request \S+ is in status \S+$/ },
  { kind: 'job_gone', pattern: /^Bot (?:request|handoff) \S+ not found\.?$/ },
  { kind: 'bot_gone', pattern: /^Bot \S+ not found\.?$/ },
  { kind: 'computer_gone', pattern: /^Computer .+ not found\.?$/ },
  { kind: 'computer_unreachable', pattern: /^Could not check work session on (.+?)(?:: .*|\.)?$/ },
  { kind: 'start_failed', pattern: /^(.+?) could not start the work: (.+)$/ },
  { kind: 'computer_offline', pattern: /^(.+?) is (?:still )?offline\.?$/ },
];

const REASONS: Map<string, BotRefusalKind> = new Map([
  ['already_reassigned', 'already_reassigned'],
  ['already_assigned', 'already_assigned'],
  ['same_target', 'same_target'],
  ['bot_paused', 'bot_paused'],
  ['bot_relocated', 'bot_moved'],
  ['bot_private', 'bot_private'],
  ['handoffs_disabled', 'handoffs_off'],
  ['daily_limit', 'daily_limit'],
]);

/** Why the computer refused; undefined when neither its reason nor its words are known. */
export function readBotRefusal(code: string, reason: string | undefined, sentence: string): BotRefusal | undefined {
  if (code === 'host_offline') return { kind: 'source_offline' };
  const words = sentence.trim();
  let read: BotRefusal | undefined;
  for (let i = 0; i < SENTENCES.length && read === undefined; i++) {
    const match = SENTENCES[i].pattern.exec(words);
    if (match === null) continue;
    read = { kind: SENTENCES[i].kind };
    if (match[1] !== undefined) read.name = match[1].trim();
    if (match[2] !== undefined) read.detail = match[2].trim();
  }
  const kind = reason !== undefined ? REASONS.get(reason) : undefined;
  if (kind === undefined || read?.kind === kind) return read;
  return { kind, name: read?.name };
}

interface RefusalWords {
  zh: string;
  en: string;
}

function refusalWords(kind: BotRefusalKind): RefusalWords {
  switch (kind) {
    case 'already_reassigned':
      return { zh: '这件事已经改派过了。', en: 'This job was already reassigned.' };
    case 'already_assigned':
      return { zh: '这件事已经交给「{name}」了。', en: '“{name}” already has this job.' };
    case 'same_target':
      return { zh: '这件事已经在那里运行了。', en: 'This job is already running there.' };
    case 'bot_paused':
      return { zh: '「{name}」已暂停，先恢复它再试一次。', en: '“{name}” is paused. Resume it, then try again.' };
    case 'bot_moved':
      return { zh: '「{name}」已迁移到另一台电脑。', en: '“{name}” moved to another computer.' };
    case 'bot_private':
      return { zh: '「{name}」是私密的，不接这里派的活。', en: '“{name}” is private and takes no work from here.' };
    case 'handoffs_off':
      return { zh: '「{name}」没有开启接别的 Bot 交来的活。', en: '“{name}” doesn’t take work from other Bots.' };
    case 'daily_limit':
      return { zh: '「{name}」今天已达到派发上限。', en: '“{name}” reached its daily limit.' };
    case 'start_failed':
      return { zh: '「{name}」没能开始这件事。', en: '“{name}” couldn’t start this job.' };
    case 'bot_gone':
      return { zh: '找不到这个 Bot。', en: 'Bot not found.' };
    case 'job_gone':
      return { zh: '找不到这件事，可能已被移除。', en: 'This job is no longer there.' };
    case 'computer_offline':
      return { zh: '{name} 已离线，等它上线后再试。', en: '{name} is offline. Try again once it’s back.' };
    case 'computer_unreachable':
      return { zh: '暂时连不上 {name}，请检查连接后再试。', en: 'Couldn’t reach {name}. Check its connection, then try again.' };
    case 'computer_gone':
      return { zh: '找不到那台电脑。', en: 'That computer is no longer there.' };
    case 'source_offline':
      return { zh: '来源电脑当前离线，恢复在线后即可打开。', en: 'Source computer is offline. You can open it once it reconnects.' };
    case 'still_stopping':
      return { zh: '上一次还在停止中，请稍后再试。', en: 'The last run is still stopping. Try again in a moment.' };
    case 'not_waiting':
      return { zh: '这件事已不再等电脑上线。', en: 'This job is no longer waiting for its computer.' };
    case 'status_changed':
      return { zh: '这件事的状态刚变了，看一下再试。', en: 'This job’s status just changed. Check it, then try again.' };
  }
}

function isZh(language: string): boolean {
  return language.toLowerCase().startsWith('zh');
}

/** The refusal in the user's language. `target` names the Bot asked, for a sentence that does not. */
export function botRefusalText(refusal: BotRefusal, target: string, language: string): string {
  const zh = isZh(language);
  const words = refusalWords(refusal.kind);
  const name = refusal.name !== undefined && refusal.name.length > 0 ? refusal.name : target;
  const text = (zh ? words.zh : words.en).split('{name}').join(name);
  if (refusal.kind !== 'start_failed') return text;
  const why = botJobFailureText(refusal.detail, language);
  if (why === undefined) return text;
  return zh ? `${text.slice(0, -1)}：${why}` : `${text.slice(0, -1)}: ${why}`;
}

/**
 * What went wrong with an action on a Bot's work: the refusal, else the general words for it.
 * `words` is the message its reason names.
 */
export function botActionErrorText(
  code: string,
  reason: string | undefined,
  sentence: string,
  target: string,
  fallback: string,
  language: string,
  computer?: string,
  words?: HostMessage,
): string {
  const refusal = readBotRefusal(code, reason, sentence);
  return refusal !== undefined
    ? botRefusalText(refusal, target, language)
    : failureWords(code, reason, wordedText(words, sentence, language), fallback, language, computer);
}

/** The app's words for the failure. A sentence nobody translated only shows where English is read. */
function failureWords(
  code: string | undefined,
  reason: string | undefined,
  sentence: string,
  fallback: string,
  language: string,
  computer: string | undefined,
): string {
  const text = formatRpcFailure(code, reason, sentence, language, fallback, computer);
  return isZh(language) && !/[\u3400-\u9fff]/.test(text) ? fallback : text;
}

export function botActionErrorWords(
  error: Error,
  target: string,
  fallback: string,
  language: string,
  computer?: string,
): string {
  return error instanceof HostCallError
    ? botActionErrorText(
      error.code, error.reason, error.hostText, target, fallback, language, computer, error.words)
    : failureWords(undefined, undefined, error.message, fallback, language, computer);
}

/** What is kept of a refused share, which the user may read later and in another language. */
export function shareRefusal(error: HostCallError): ShareAttemptError {
  return { code: error.code, reason: error.reason, message: error.hostText, words: error.words };
}

// The computer words this one in its own language.
const QUEUE_EXPIRED: RefusalWords =
  { zh: '排了 24 小时还没轮到。', en: 'It waited in line for 24 hours without its turn.' };

const FAILURE_SENTENCES: Map<string, RefusalWords | null> = new Map([
  ['Failed.', null],
  ['Session failed.', null],
  ['The Bot’s turn failed.', null],
  ['Reassigned by user.', null],
  ['The work did not start.', { zh: '这件事没有开始。', en: 'The work did not start.' }],
  ['Work session closed before finishing.',
    { zh: '它的工作会话没做完就关了。', en: 'Its work chat closed before the job was done.' }],
  ['Work session no longer exists.', { zh: '它的工作会话已经不在了。', en: 'Its work chat is no longer there.' }],
  ['Task was interrupted before its work session started.',
    { zh: '没做完电脑就重启了。', en: 'The computer restarted before the job was done.' }],
  ['Host restarted before the Bot finished replying.',
    { zh: '没做完电脑就重启了。', en: 'The computer restarted before the job was done.' }],
  ['Dispatched work records are no longer available.',
    { zh: '这件事的记录已经不在了。', en: 'The record of this job is no longer there.' }],
  ['Bot main conversation was reset before replying.',
    { zh: '它还没回复，对话就被清空了。', en: 'Its chat was cleared before it answered.' }],
  ['Waited in line for 24 hours without its turn.', QUEUE_EXPIRED],
  ['排了 24 小时还没轮到', QUEUE_EXPIRED],
  ['The target Bot no longer exists.', { zh: '找不到这个 Bot。', en: 'Bot not found.' }],
]);

interface FailurePattern {
  pattern: RegExp;
  words: RefusalWords;
}

const FAILURE_PATTERNS: FailurePattern[] = [
  {
    pattern: /^No one answered within (\d+) hours\.$/,
    words: { zh: '{1} 小时内没人回应。', en: 'No one answered within {1} hours.' },
  },
  {
    pattern: /^Circular dependency with "(.+)" \(\S+\) prevents queued work from starting\.$/,
    words: { zh: '它和「{1}」互相等着，开始不了。', en: 'It and “{1}” wait for each other, so neither can start.' },
  },
  {
    pattern: /^Stopped at the (\d+)-minute time limit\.$/,
    words: { zh: '到了 {1} 分钟的时限，已停下。', en: 'It stopped at its {1}-minute time limit.' },
  },
  {
    pattern: /^(.+) did not come back online within \d+ hours\.$/,
    words: { zh: '{1} 一直没上线。', en: '{1} stayed offline.' },
  },
  {
    pattern: /^The work it waited for \("(.+)"\) was not done\.$/,
    words: { zh: '它等的那件事「{1}」没做成。', en: 'The job it waited for, “{1}”, wasn’t done.' },
  },
];

/**
 * Why a job did not finish. Undefined where the computer only says that it failed, expired or was
 * cancelled, which the job's state shows already; an agent's own words stay as they are. `message`
 * is what the computer names the text by, for one this app has no words of its own for.
 */
export function botJobFailureText(
  text: string | undefined,
  language: string,
  message?: HostMessage,
): string | undefined {
  const words = (text ?? '').trim();
  if (words.length === 0 || botJobEnding(words) !== undefined) return undefined;
  const zh = isZh(language);
  const known = FAILURE_SENTENCES.get(words);
  if (known === null) return undefined;
  if (known !== undefined) return zh ? known.zh : known.en;
  for (let i = 0; i < FAILURE_PATTERNS.length; i++) {
    const match = FAILURE_PATTERNS[i].pattern.exec(words);
    if (match !== null) {
      return (zh ? FAILURE_PATTERNS[i].words.zh : FAILURE_PATTERNS[i].words.en).replace('{1}', match[1]);
    }
  }
  const refusal = readBotRefusal('', undefined, words);
  return refusal !== undefined ? botRefusalText(refusal, '', language) : wordedText(message, words, language);
}

/** Why the job did not finish, the surest words first; empty when its state says it all. */
export function botJobFailureWords(job: BotJob, language: string): string {
  for (let i = 0; i < job.failures.length; i++) {
    const text = botJobFailureText(job.failures[i].text, language, job.failures[i].message);
    if (text !== undefined) return text;
  }
  return '';
}

/** What the Bot said in its result, so nothing that the computer wrote because it said nothing. */
export function botResultWords(result: string, job: BotJob): string {
  const said = result.trim();
  // The computer names only sentences of its own.
  const named = job.failures.some((failure: BotJobFailure): boolean =>
    failure.message !== undefined && failure.text === said);
  // Those this app knows without a name are worded differently in one language at least.
  const known = botJobFailureText(said, 'zh-CN') !== said || botJobFailureText(said, 'en') !== said;
  return named || known ? '' : said;
}

// Only explicit pre-write refusals are safe to retry without reconciling the Bot list.
export function botCreationRefused(error: Error): boolean {
  if (error instanceof HostRequestNotStarted || isUnsentHostRequest(error)) return true;
  return error instanceof HostCallError &&
    ['invalid_params', 'forbidden', 'denied', 'not_found', 'conflict', 'unsupported',
      'unknown_method', 'method_not_found'].includes(error.code);
}
