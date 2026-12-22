// What a computer answers about a Bot's work (#408): the reason and the English sentence it sends,
// read into one refusal that the app words in the user's language.

import test from 'node:test';
import assert from 'node:assert/strict';

import { botJobEnding, botJobOfResult, shareAfterFailure } from '../../../yuyu_kit/src/main/ets/index.ts';
import { parseBotRequest } from '../main/ets/state/BotProtocol.ts';
import { HostCallError } from '../main/ets/state/HostSessions.ts';
import {
  botActionErrorText,
  botActionErrorWords,
  botJobFailureText,
  botJobFailureWords,
  botResultWords,
  readBotRefusal,
  shareRefusal,
} from '../main/ets/yuyu/YuyuBotRefusalText.ts';
import { shareFailureReason } from '../main/ets/yuyu/YuyuPersonalAgentText.ts';

test('a refusal is read from its reason, then from its sentence', () => {
  const kind = (code, reason, sentence) => readBotRefusal(code, reason, sentence)?.kind;
  assert.equal(kind('conflict', 'bot_paused', 'Reworded.'), 'bot_paused');
  assert.equal(kind('conflict', 'bot_relocated', 'Reworded.'), 'bot_moved');
  assert.equal(kind('forbidden', 'bot_private', 'Reworded.'), 'bot_private');
  assert.equal(kind('forbidden', 'handoffs_disabled', 'Reworded.'), 'handoffs_off');
  assert.equal(kind('conflict', 'already_reassigned', 'Reworded.'), 'already_reassigned');
  assert.equal(kind('conflict', 'daily_limit', 'Reworded.'), 'daily_limit');

  // Hosts before the reasons, and answers that never had one.
  const sentences = [
    ['Bot "Writer" is paused. Resume it before reassigning work to it.', 'bot_paused', 'Writer'],
    ['Bot "Writer" reached its daily dispatch limit (5).', 'daily_limit', 'Writer'],
    ['Bot "Writer" moved to another computer.', 'bot_moved', 'Writer'],
    ['Bot "Writer" does not accept handoffs from other Bots.', 'handoffs_off', 'Writer'],
    ['Bot "Writer" is private and does not accept reassigned work from this source.', 'bot_private', 'Writer'],
    ['This job is already owned by "Writer".', 'already_assigned', 'Writer'],
    ['This handoff was already reassigned.', 'already_reassigned', undefined],
    ['This work request was already reassigned or superseded.', 'already_reassigned', undefined],
    ['The previous work session has not stopped yet.', 'still_stopping', undefined],
    ['Bot bot-1 not found', 'bot_gone', undefined],
    ['Bot handoff ho-1 not found', 'job_gone', undefined],
    ['Writer could not start the work: No agent.', 'start_failed', 'Writer'],
    ['Studio Mac is offline.', 'computer_offline', 'Studio Mac'],
  ];
  for (const [sentence, expected, name] of sentences) {
    const refusal = readBotRefusal('conflict', undefined, sentence);
    assert.equal(refusal?.kind, expected, sentence);
    assert.equal(refusal?.name, name, sentence);
  }
  assert.equal(readBotRefusal('conflict', undefined, 'Something new.'), undefined);
});

test('no refusal leaves its English sentence or its reason in the Chinese interface', () => {
  const said = (code, reason, sentence) =>
    botActionErrorText(code, reason, sentence, '周报', '改派失败，请重试。', 'zh-CN');
  const known = [
    ['conflict', 'bot_paused', 'Bot "周报" is paused. Resume it before reassigning work to it.'],
    ['conflict', 'daily_limit', 'Bot "周报" reached its daily dispatch limit (5).'],
    ['conflict', 'already_reassigned', 'This handoff was already reassigned.'],
    ['forbidden', 'handoffs_disabled', 'handoffs_disabled'],
    ['forbidden', 'bot_private', 'bot_private'],
    ['not_found', undefined, 'Bot handoff ho-1 not found'],
    ['host_offline', undefined, 'The host is offline.'],
    ['conflict', 'some_new_reason', 'some_new_reason'],
    ['timeout', undefined, 'bots.reassign timed out'],
    ['agent_error', undefined, 'A sentence nobody translated.'],
  ];
  for (const [code, reason, sentence] of known) {
    assert.doesNotMatch(said(code, reason, sentence), /[A-Za-z_]{4,}/, sentence);
  }
  assert.match(said('conflict', 'bot_paused', 'bot_paused'), /周报/);

  // A call that failed keeps what the computer said apart from the reason it is caught by.
  const caught = new HostCallError('conflict', 'Bot "周报" reached its daily dispatch limit (5).', 'daily_limit');
  assert.equal(
    botActionErrorWords(caught, '', '改派失败，请重试。', 'zh-CN'),
    said('conflict', 'daily_limit', 'Bot "周报" reached its daily dispatch limit (5).'),
  );
  // A reason this version has a message for is told by that.
  const archived = new HostCallError('restricted', "This session's project is archived", 'session.projectArchived');
  assert.equal(botActionErrorWords(archived, '', '改派失败，请重试。', 'zh-CN'), '这个会话所属的项目已归档');
});

test('the sentence a computer closes a job with is only how it ended', () => {
  assert.equal(botJobEnding('Completed "Weekly report".'), 'completed');
  assert.equal(botJobEnding('Task "Weekly report" failed.'), 'failed');
  assert.equal(botJobEnding('Task "Weekly report" expired.'), 'expired');
  assert.equal(botJobEnding('Task "Weekly report" was cancelled.'), 'cancelled');
  // A Bot's own words stay what they are.
  assert.equal(botJobEnding('Completed "Weekly report" and "Budget".'), undefined);
  assert.equal(botJobEnding('Completed the weekly report.'), undefined);
  assert.equal(botJobEnding('The task failed.'), undefined);
  assert.equal(botJobEnding(undefined), undefined);

  assert.equal(botJobFailureText('Task "周报" failed.', 'zh-CN'), undefined);
  assert.equal(botJobFailureText('Session failed.', 'zh-CN'), undefined);
  assert.equal(botJobFailureText('Studio Mac did not come back online within 24 hours.', 'zh-CN'), 'Studio Mac 一直没上线。');
  assert.equal(botJobFailureText('Waited in line for 24 hours without its turn.', 'zh-CN'), '排了 24 小时还没轮到。');
  assert.equal(botJobFailureText('排了 24 小时还没轮到', 'en'), 'It waited in line for 24 hours without its turn.');
  assert.equal(botJobFailureText('The numbers do not add up.', 'zh-CN'), 'The numbers do not add up.');
});

test('a failure with a code is told in the language shown, and not as what the Bot said', () => {
  const result = { id: 'ho-1', botId: 'b-1', name: 'Writer', title: 'Weekly report', failed: true, tookMs: 0 };
  const jobOf = (error, more) => botJobOfResult({ ...result, result: error }, [], {
    hostId: 'h1', bots: [], chatBotId: 'b-pa', personalBotId: 'b-pa', sessionId: 's-main',
    requests: [parseBotRequest(
      { id: 'r-1', botId: 'b-1', status: 'failed', source: { kind: 'handoff', handoffId: 'ho-1' }, error, ...more }, 'h1')],
  });
  const told = (error, more, language) =>
    [botJobFailureWords(jobOf(error, more), language), botResultWords(error, jobOf(error, more))];

  const interrupted = { errorCode: 'bot_routine_interrupted' };
  assert.deepEqual(told('Routine interrupted', interrupted, 'zh-CN'), ['例行任务已中断', '']);
  assert.deepEqual(told('Routine interrupted', interrupted, 'en'), ['Routine interrupted', '']);
  // An older computer sends no code, and the app says this one in the same words.
  assert.deepEqual(
    told('No one answered within 24 hours.', {}, 'en'), ['No one answered within 24 hours.', '']);
  // A sentence reworded since this version, from a computer in another language.
  assert.deepEqual(
    told('24 小时里没有人回应', { errorCode: 'bot_no_answer', errorParams: { hours: 24 } }, 'en'),
    ['No one answered within 24 hours.', '']);
  // A code newer than this version still tells that the computer wrote it; an agent's words have none.
  assert.deepEqual(told('It melted.', { errorCode: 'bot_melted' }, 'zh-CN'), ['It melted.', '']);
  assert.deepEqual(told('No quota left.', {}, 'zh-CN'), ['No quota left.', 'No quota left.']);
});

test('a refused share keeps its reason for the language it is read in', () => {
  const refused = (sentence, reason, params) => {
    const error = new HostCallError('restricted', sentence, reason, params);
    const item = { id: 'a', fileUris: [], status: 'sending' };
    return JSON.parse(JSON.stringify(shareAfterFailure(item, shareRefusal(error), true)));
  };
  const archived = refused("This session's project is archived", 'session.projectArchived');
  assert.equal(shareFailureReason(archived, 'Writer', 'zh-CN'), '这个会话所属的项目已归档');
  const busy = refused('会话当前状态：正在运行', 'session.busy', { status: 'running' });
  assert.equal(shareFailureReason(busy, 'Writer', 'en'), 'The session is running');
  // What this version cannot word is not shown in another language, as before.
  const newer = refused('The session is melting', 'session.melting');
  assert.doesNotMatch(shareFailureReason(newer, 'Writer', 'zh-CN'), /melting/);
  assert.equal(shareFailureReason(newer, 'Writer', 'en'), 'The session is melting');
});
