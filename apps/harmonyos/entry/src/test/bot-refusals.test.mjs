// What a computer answers about a Bot's work (#408): the reason and the English sentence it sends,
// read into one refusal that the app words in the user's language.

import test from 'node:test';
import assert from 'node:assert/strict';

import { botJobEnding } from '../../../yuyu_kit/src/main/ets/index.ts';
import { HostCallError } from '../main/ets/state/HostSessions.ts';
import {
  botActionErrorText,
  botActionErrorWords,
  botJobFailureText,
  readBotRefusal,
} from '../main/ets/yuyu/YuyuBotRefusalText.ts';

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
