// Where a job given to a Bot stands, where its result is and what a reassignment answers (#408).

import test from 'node:test';
import assert from 'node:assert/strict';

import {
  botAnswerChat,
  botJobEnding,
  botJobEntryId,
  botJobOfHandoff,
  botJobOfReceipt,
  botJobOfResult,
  botJobResultEntryId,
  canReassignBotJob,
  canRetryBotJob,
  classifyReassignResult,
  handoffJobState,
  isBotRequestAwaitingApproval,
  isBotRequestCutOff,
  isBotRequestInterrupted,
  undoReassignParams,
} from '../main/ets/index.ts';

const PERSONAL = 'bot-me0001';
const WRITER = 'bot-writer';
const QA = 'bot-qa0001';

function request(id, status, more = {}) {
  return {
    id,
    hostId: 'h1',
    botId: WRITER,
    title: 'Weekly report',
    prompt: '',
    source: { kind: 'handoff', handoffId: 'ho-1' },
    targetHostName: '',
    targetPlatform: 'darwin',
    projectPath: '',
    projectName: '',
    agentId: 'claude-code',
    scope: { level: 'commands', web: false },
    worktree: false,
    status,
    createdAt: 1,
    updatedAt: 1,
    ...more,
  };
}

function view(more = {}) {
  return {
    id: 'ho-1',
    fromBotId: PERSONAL,
    toBotId: WRITER,
    fromSessionId: 's-main',
    title: 'Weekly report',
    chain: [],
    status: 'running',
    createdAt: 1,
    ...more,
  };
}

function bot(id, more = {}) {
  return { id, hostId: 'h1', name: id, paused: false, createdAt: 1, updatedAt: 1, ...more };
}

function handoffEntry(more = {}) {
  return {
    id: 'e-receipt',
    handoffId: 'ho-1',
    botId: WRITER,
    botName: 'Writer',
    botHandle: 'writer',
    prompt: 'Write the weekly report.',
    title: 'Weekly report',
    status: 'sent',
    ...more,
  };
}

function result(more = {}) {
  return {
    id: 'ho-1',
    botId: WRITER,
    name: 'Writer',
    title: 'Weekly report',
    failed: false,
    result: 'Sales are up.',
    tookMs: 60_000,
    deliverables: [],
    ...more,
  };
}

function context(more = {}) {
  return {
    hostId: 'h1',
    bots: [bot(PERSONAL), bot(WRITER)],
    requests: [],
    chatBotId: PERSONAL,
    personalBotId: PERSONAL,
    sessionId: 's-main',
    ...more,
  };
}

const file = (name, hostId = null) =>
  ({ kind: 'file', name, relativePath: `notes/${name}`, bytes: 10, mimeType: null, hostId });

test('a running hand-off takes its state from its open request', () => {
  const state = (requests, dispatches) => handoffJobState('ho-1', 'running', undefined, dispatches, requests);
  // The hand-off says "running" through all of these, and its entry lists no work.
  for (const [sent, shown] of [
    ['received', 'running'], ['queued', 'queued'], ['running', 'running'], ['waiting_host', 'waiting_host'],
    ['waiting_user', 'waiting_user'], ['approval_timeout', 'waiting_user'],
  ]) {
    const read = state([request('req-1', sent)], []);
    assert.equal(read.status, shown, sent);
    assert.equal(read.request?.id, 'req-1');
  }
  assert.equal(state([]).status, 'running');

  // Another job's request, or one that was given to someone else, says nothing about this one.
  const own = request('req-3', 'waiting_user', { source: { kind: 'main' } });
  const unrelated = state([
    request('req-2', 'waiting_user', { source: { kind: 'handoff', handoffId: 'ho-2' } }),
    own,
    request('req-4', 'waiting_user', { supersededBy: 'req-5' }),
    request('req-6', 'waiting_user', { reassignedTo: { kind: 'bot', botId: QA, at: 1 } }),
  ]);
  assert.equal(unrelated.status, 'running');
  assert.equal(unrelated.request, undefined);

  // Of several, the one that needs the user counts.
  const needed = state([request('req-1', 'running', { updatedAt: 9 }), request('req-2', 'waiting_user')]);
  assert.equal(needed.status, 'waiting_user');
  assert.equal(needed.request?.id, 'req-2');

  // Work that ended does not end the job: its Bot is still writing it up.
  assert.equal(state([request('req-1', 'delivered')]).status, 'running');
  assert.equal(state([request('req-1', 'failed')]).status, 'running');

  // A hand-off that lists its work is linked through that.
  const dispatch = { requestId: 'req-3', title: '', status: 'running', projectPath: '', projectName: '' };
  assert.equal(state([own], [dispatch]).status, 'waiting_user');
});

test('an ended hand-off tells why it ended', () => {
  const completed = handoffJobState('ho-1', 'completed', undefined, undefined, [
    request('req-1', 'delivered'), request('req-2', 'failed', { updatedAt: 9 }),
  ]);
  assert.equal(completed.status, 'delivered');
  assert.equal(completed.request?.id, 'req-1');

  const failed = (summary, ...requests) => handoffJobState('ho-1', 'failed', summary, undefined, requests).status;
  for (const status of ['failed', 'expired', 'cancelled']) {
    assert.equal(failed(undefined, request('req-1', status)), status);
  }
  assert.equal(failed(undefined, request('req-1', 'expired', { updatedAt: 9 }), request('req-2', 'failed')), 'expired');
  // What the user stopped does not hide what failed.
  assert.equal(failed(undefined, request('req-1', 'cancelled', { updatedAt: 9 }), request('req-2', 'failed')), 'failed');

  // The sentence the computer closes the job with says it too, and stays when the work is run again.
  assert.equal(failed('Task "Weekly report" expired.', request('req-1', 'failed')), 'expired');
  assert.equal(failed('Task "Weekly report" expired.'), 'expired');
  assert.equal(failed('Task "Weekly report" was cancelled.'), 'cancelled');
  assert.equal(failed('The numbers do not add up.'), 'failed');
  assert.equal(failed(undefined), 'failed');
});

test('only the computer’s own sentences are read as how a job ended', () => {
  assert.equal(botJobEnding('Completed "Weekly report".'), 'completed');
  assert.equal(botJobEnding('Task "Weekly report" failed.'), 'failed');
  assert.equal(botJobEnding('Task "Weekly report" expired.'), 'expired');
  assert.equal(botJobEnding('Task "Weekly report" was cancelled.'), 'cancelled');
  assert.equal(botJobEnding('Parent task was cancelled.'), 'cancelled');
  assert.equal(botJobEnding('Completed "Weekly report" and "Budget".'), undefined);
  assert.equal(botJobEnding('Completed the weekly report.'), undefined);
  assert.equal(botJobEnding('The task failed.'), undefined);
  assert.equal(botJobEnding(undefined), undefined);
});

test('a notification finds the result of a handed-off job, or its receipt until there is one', () => {
  // It names the request, while the result and the receipt only name the hand-off.
  const requests = [
    request('req-1', 'delivered'),
    request('req-2', 'running', { source: { kind: 'handoff', handoffId: 'ho-2' } }),
  ];
  const receipt = { id: 'e-receipt', kind: 'bot_handoff', createdAt: 1, botHandoff: handoffEntry() };
  const returned = { id: 'e-result', kind: 'user', createdAt: 2, fromHandoff: result() };
  assert.equal(botJobEntryId('req-1', '', requests, [receipt, returned]), 'e-result');
  assert.equal(botJobEntryId('req-1', '', requests, [receipt]), 'e-receipt');
  assert.equal(botJobResultEntryId('req-1', '', requests, [receipt]), undefined);
  assert.equal(botJobEntryId('req-2', '', requests, [receipt, returned]), undefined);
  assert.equal(botJobResultEntryId('req-1', '', [], [receipt, returned]), undefined);
  assert.equal(botJobResultEntryId('', 'ho-1', [], [receipt, returned]), 'e-result');

  // Work the assistant ran itself comes back on its delivery card, and starts on a receipt.
  const own = [
    { id: 'e-own', kind: 'bot_receipt', createdAt: 1, botReceipt: { id: 'e-own', botId: PERSONAL, jobs: [{ requestId: 'req-9' }] } },
    { id: 'e-delivery', kind: 'bot_delivery', createdAt: 2, botDelivery: { id: 'e-delivery', requestId: 'req-9' } },
  ];
  assert.equal(botJobEntryId('req-9', '', [], own), 'e-delivery');
  assert.equal(botJobEntryId('req-9', '', [], own.slice(0, 1)), 'e-own');
});

test('what a job waits for is answered in the chat it was asked in', () => {
  const chat = (id, sessionId, archived = false) =>
    ({ id, kind: id === 'main' ? 'main' : 'chat', sessionId, title: '', archived, createdAt: 1, updatedAt: 1 });
  const writer = bot(WRITER, {
    mainSessionId: 's-w-main',
    chats: [chat('main', 's-w-main'), chat('side', 's-w-side'), chat('old', 's-w-old', true)],
  });
  const asked = (more) => botAnswerChat(writer, request('req-1', 'waiting_user', more));
  assert.deepEqual(asked({ escalatedSessionId: 's-w-side' }), { sessionId: 's-w-side', chatId: 'side' });
  assert.deepEqual(asked({ source: { kind: 'handoff', sessionId: 's-w-side' } }), { sessionId: 's-w-side', chatId: 'side' });
  // An archived chat, or one of another Bot, is not where it asks.
  assert.deepEqual(asked({ source: { kind: 'handoff', sessionId: 's-w-old' } }), { sessionId: 's-w-main', chatId: 'main' });
  assert.deepEqual(asked({ source: { kind: 'handoff', sessionId: 's-main' } }), { sessionId: 's-w-main', chatId: 'main' });
  assert.equal(botAnswerChat(bot(WRITER), request('req-1', 'waiting_user')), undefined);

  const waiting = (more) => botJobOfHandoff(handoffEntry(), context({
    bots: [bot(PERSONAL), writer],
    requests: [request('req-1', 'waiting_user', { escalatedSessionId: 's-w-side', waitingTitle: 'Which quarter?' })],
    ...more,
  }));
  assert.equal(waiting().answerChatId, 'side');
  assert.equal(waiting().waitingTitle, 'Which quarter?');
  assert.equal(waiting().requestBotId, WRITER);
  // The question is at the foot of the chat it was asked in already.
  assert.equal(waiting({ sessionId: 's-w-side' }).answerChatId, '');
});

test('work a restart interrupted is told from work that asks something', () => {
  const interrupted = request('req-1', 'waiting_user');
  assert.equal(isBotRequestInterrupted(interrupted), true);
  assert.equal(isBotRequestCutOff(interrupted), true);
  // It still waits for the user, so it stays in the list and the counts.
  assert.equal(isBotRequestAwaitingApproval(interrupted), true);

  for (const card of [
    { escalatedEntryId: 'e-1' }, { waitingTitle: 'Run pnpm test' }, { waitingUserSince: 5 }, { askedAt: 5 },
  ]) {
    assert.equal(isBotRequestInterrupted(request('req-1', 'waiting_user', card)), false, JSON.stringify(card));
    assert.equal(isBotRequestCutOff(request('req-1', 'waiting_user', card)), false, JSON.stringify(card));
  }

  assert.equal(isBotRequestInterrupted(request('req-1', 'approval_timeout')), false);
  assert.equal(isBotRequestCutOff(request('req-1', 'approval_timeout')), true);
  assert.equal(isBotRequestCutOff(request('req-1', 'approval_timeout', { escalatedEntryId: 'e-1' })), false);
  assert.equal(isBotRequestCutOff(request('req-1', 'running')), false);
  assert.equal(isBotRequestCutOff(undefined), false);

  // A job's card offers to resume it, and no chat to answer in.
  const writer = bot(WRITER, { mainSessionId: 's-w-main' });
  const card = (more) => botJobOfHandoff(handoffEntry(), context({
    bots: [bot(PERSONAL), writer], requests: [request('req-1', 'waiting_user', more)],
  }));
  assert.equal(card().status, 'waiting_user');
  assert.equal(card().cutOff, true);
  assert.equal(card().answerChatId, '');
  assert.equal(card({ waitingTitle: 'Which quarter?' }).cutOff, false);
  assert.equal(card({ waitingTitle: 'Which quarter?' }).answerChatId, 'main');
});

test('a handed-off job is told from its request, then its hand-off, then its entry', () => {
  const live = view({
    status: 'failed',
    routingReason: 'Writes reports',
    targetHostName: 'Studio',
    projectName: 'reports',
    workspace: false,
    originalPromptUnavailable: true,
    deliverables: [],
  });
  const job = botJobOfHandoff(
    handoffEntry({ deliverables: [file('old.pdf')], targetHostName: 'Old name', summary: 'The work did not start.' }),
    context({ bots: [bot(PERSONAL, { handoffs: [live] }), bot(WRITER)] }),
  );
  assert.equal(job.status, 'failed');
  assert.equal(job.handedOff, true);
  assert.equal(job.originBotId, PERSONAL);
  assert.equal(job.routingReason, 'Writes reports');
  assert.equal(job.targetHostName, 'Studio');
  assert.equal(job.projectName, 'reports');
  assert.deepEqual(job.failures.map((failure) => failure.text), ['The work did not start.']);
  // An emptied list says that the files are gone.
  assert.deepEqual(job.deliverables, []);
  // The computer lost the instructions, and no request has them either.
  assert.equal(job.needsPrompt, true);
  const kept = botJobOfHandoff(handoffEntry({ summary: 'The work did not start.' }), context({
    bots: [bot(PERSONAL, { handoffs: [live] })],
    requests: [request('req-1', 'failed', { prompt: 'Write the weekly report.', error: 'No agent.' })],
  }));
  assert.equal(kept.needsPrompt, false);
  assert.deepEqual(kept.failures.map((failure) => failure.text), ['No agent.', 'The work did not start.']);

  // The Bot list and the chat arrive apart; the one that says it ended is the newer.
  const ended = botJobOfHandoff(
    handoffEntry({ status: 'completed', summary: 'Sales are up.' }), context({ bots: [bot(PERSONAL, { handoffs: [view()] })] }));
  assert.equal(ended.status, 'delivered');
  assert.equal(ended.summary, 'Sales are up.');
  assert.deepEqual(ended.failures, []);
  assert.equal(botJobOfHandoff(
    handoffEntry({ status: 'completed', summary: 'Completed "Weekly report".' }), context()).summary, '');

  // Nothing stands in for a hand-off's own id, and the Bot that has the job never gave it to itself.
  const unknown = botJobOfHandoff(
    handoffEntry({ handoffId: undefined }), context({ chatBotId: WRITER, personalBotId: '' }));
  assert.equal(unknown.handoffId, '');
  assert.equal(unknown.originBotId, '');
  assert.equal(canReassignBotJob(unknown), false);
});

test('a reassigned job says who has it now, and by whom it was given', () => {
  const movedTo = { kind: 'bot', botId: QA, botName: 'QA', at: 5 };
  const moved = botJobOfHandoff(handoffEntry(), context({
    bots: [bot(PERSONAL, { handoffs: [view({ status: 'failed', reassignedTo: movedTo })] })],
  }));
  assert.deepEqual(moved.reassignedTo, movedTo);
  assert.equal(canReassignBotJob(moved), false);

  const from = { kind: 'self', botId: PERSONAL, at: 5 };
  assert.equal(botJobOfHandoff(handoffEntry({ routingReason: 'Reassigned by user.' }), context()).byUser, true);
  assert.equal(botJobOfHandoff(handoffEntry({ reassignedFrom: from }), context()).byUser, true);
  assert.equal(botJobOfHandoff(handoffEntry({ reassignedFrom: from, routingReason: 'Knows sales' }), context()).byUser, false);
});

test('the assistant’s own work follows its live request', () => {
  const receipt = {
    requestId: 'req-1', title: 'Weekly report', agentId: 'claude-code', targetHostName: 'Mac', projectPath: '/p',
    projectName: 'reports', status: 'queued', deliverables: [file('old.pdf')],
  };
  const own = (more) => botJobOfReceipt(receipt, PERSONAL, context({
    requests: more === undefined ? [] : [request('req-1', 'running', { botId: PERSONAL, source: { kind: 'main' }, ...more })],
  }));
  assert.equal(own().status, 'queued');
  assert.equal(own().handedOff, false);
  assert.equal(own().botId, PERSONAL);
  assert.equal(own().deliverables.length, 1);
  const failed = own({ status: 'failed', error: 'No agent.', deliverables: [] });
  assert.equal(failed.status, 'failed');
  assert.deepEqual(failed.failures.map((failure) => failure.text), ['No agent.']);
  assert.deepEqual(failed.deliverables, []);
  assert.equal(canRetryBotJob(failed), true);
  assert.equal(canReassignBotJob(failed), true);
  // Another run took it over, or the user stopped it.
  const retried = own({ status: 'failed', supersededBy: 'req-2' });
  assert.equal(canRetryBotJob(retried), false);
  assert.equal(canReassignBotJob(retried), false);
  const cancelled = own({ status: 'cancelled', startedAt: 3 });
  assert.equal(cancelled.stopped, true);
  assert.equal(own({ status: 'cancelled' }).stopped, false);
  assert.equal(canReassignBotJob(cancelled), false);
  // One that was handed off is called off, whether the other Bot had begun or not.
  const begun = botJobOfHandoff(
    handoffEntry({ status: 'failed' }), context({ requests: [request('req-1', 'cancelled', { startedAt: 3 })] }));
  assert.equal(begun.status, 'cancelled');
  assert.equal(begun.stopped, false);
  // Also when only the work it was handed on from was cancelled.
  for (const summary of ['Task "Quote" was cancelled.', 'Parent task was cancelled.']) {
    const calledOff = botJobOfHandoff(handoffEntry({ status: 'failed', summary }), context());
    assert.equal(calledOff.status, 'cancelled');
    assert.equal(canReassignBotJob(calledOff), false);
  }
  // A state this version has no word for is not told as another one.
  assert.equal(own({ status: 'paused_by_admin' }).status, 'unknown');
});

test('a result finds its job, also when its receipt is not loaded', () => {
  const receipt = {
    id: 'e-receipt', kind: 'bot_handoff', createdAt: 1,
    botHandoff: handoffEntry({ routingReason: 'Knows sales', deliverables: [] }),
  };
  const returned = result({ deliverables: [file('report.pdf')] });
  const known = botJobOfResult(returned, [receipt], context());
  assert.equal(known.status, 'delivered');
  assert.equal(known.routingReason, 'Knows sales');
  // The receipt is kept up to date, the message is not: its files were removed since.
  assert.deepEqual(known.deliverables, []);

  const alone = botJobOfResult(result({ failed: true, result: 'No agent.' }), [], context());
  assert.equal(alone.status, 'failed');
  assert.equal(alone.handoffId, 'ho-1');
  assert.equal(alone.originBotId, PERSONAL);
  assert.deepEqual(alone.failures.map((failure) => failure.text), ['No agent.']);
  assert.equal(canReassignBotJob(alone), true);
  // A hand-off is given to someone else, never started over, although its request is known.
  const retold = botJobOfResult(
    result({ failed: true, result: 'No agent.' }), [], context({ requests: [request('req-1', 'failed')] }));
  assert.equal(retold.requestId, 'req-1');
  assert.equal(canRetryBotJob(retold), false);
  assert.deepEqual(botJobOfResult(returned, [], context()).deliverables, [file('report.pdf')]);
});

test('a reassignment that was carried out is a success, whatever the computer still had of the job', () => {
  const handoff = view({ id: 'ho-2', toBotId: QA });
  const moved = { handoff, originalPromptUnavailable: true, rememberedMemoryId: null };
  assert.equal(classifyReassignResult(moved), 'succeeded');
  assert.equal(classifyReassignResult({ request: request('req-2', 'queued'), rememberedMemoryId: null }), 'succeeded');
  assert.equal(classifyReassignResult({ originalPromptUnavailable: true, rememberedMemoryId: null }), 'needs_prompt');
  // An answer without a job is no success.
  assert.equal(classifyReassignResult({ rememberedMemoryId: null }), 'failed');
});

test('undo gives the replacement back to who had the job', () => {
  const back = undoReassignParams({ handoff: view({ id: 'ho-2' }), rememberedMemoryId: 'mem-1' }, { kind: 'self' });
  // It must not teach the assistant the opposite rule.
  assert.deepEqual(back, { handoffId: 'ho-2', target: { kind: 'self' }, rememberRule: false });
  const toBot = undoReassignParams(
    { request: request('req-2', 'running'), rememberedMemoryId: null }, { kind: 'bot', botId: WRITER });
  assert.deepEqual(toBot, { requestId: 'req-2', target: { kind: 'bot', botId: WRITER }, rememberRule: false });
  assert.equal(undoReassignParams({ rememberedMemoryId: null }, { kind: 'self' }), undefined);
});
