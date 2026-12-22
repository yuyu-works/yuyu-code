// What a computer set to English sends, on a phone in Chinese.

import test from 'node:test';
import assert from 'node:assert/strict';
import {
  formatNoticeCopyText,
  noticeDescriptionOf,
  noticeTitleOf,
  permissionRuleText,
  setShownLanguage,
  wordedText,
} from '@yuyu/kit';
import { parseBotRequest } from '../main/ets/state/BotProtocol.ts';
import { HostCallError, HostSessions } from '../main/ets/state/HostSessions.ts';
import { LiveSessions } from '../main/ets/state/LiveSessions.ts';
import { parseTaskView, parseWorkflowEntry } from '../main/ets/state/WorkflowProtocol.ts';
import { rpcFailureWords } from '../main/ets/yuyu/YuyuServerCopy.ts';

const ZH = 'zh-CN';
const EN = 'en';

test.afterEach(() => setShownLanguage(EN));

/** A thread's entries as the app keeps them: its cache holds a thread as JSON. */
function received(entries) {
  const wire = new LiveSessions('h1', 'Studio');
  const [watch, open] = wire.openSession('s1');
  wire.receive({ type: 'response', id: watch.id, result: null });
  const session = {
    id: 's1', agentId: 'claude-code', projectPath: '/repo', status: 'ready', queue: [], queuePaused: false, config: [],
  };
  const { thread } = wire.receive({ type: 'response', id: open.id, result: { session, entries, seq: 1, older: null } });
  assert.equal(thread.entries.length, entries.length);
  return JSON.parse(JSON.stringify(thread.entries));
}

const provider = { provider: 'DeepSeek', model: 'chat' };
const offline = {
  kind: 'notice', id: 'n:1', createdAt: 1, severity: 'error', cause: 'turn_failed', failureKind: 'offline',
  title: 'Could not reach DeepSeek',
  description: 'Check the network or proxy, then choose Retry.' +
    ' You can also pick another route in Settings › Model providers › DeepSeek.\nHTTP 502 · Bad gateway',
  titleTemplate: { key: 'turnFailure.offline.title', params: provider },
  descriptionTemplate: { key: 'turnFailure.offline.next', params: provider },
  routeTemplate: { key: 'turnFailure.offline.route', params: provider },
  link: null,
  detail: 'HTTP 502 · Bad gateway',
};

test('words a failure and follows a switch of language', () => {
  const [entry, link] = received([
    offline,
    { ...offline, id: 'n:2', routeTemplate: null, link: 'https://platform.deepseek.com/top_up' },
  ]);
  const steps = '检查网络或代理后点「重试」。';
  assert.equal(noticeTitleOf(entry, ZH), '连不上 DeepSeek');
  assert.equal(
    noticeDescriptionOf(entry, ZH),
    `${steps}也可以在「设置 › 模型 API › DeepSeek」里换一条线路。\nHTTP 502 · Bad gateway`,
  );
  assert.equal(
    formatNoticeCopyText(link, ZH),
    `连不上 DeepSeek\n${steps}\nhttps://platform.deepseek.com/top_up\nHTTP 502 · Bad gateway`,
  );
  assert.equal(noticeTitleOf(entry, EN), offline.title);
  assert.equal(noticeDescriptionOf(entry, EN), offline.description);
});

test("keeps the computer's words for what it cannot word", () => {
  const entries = received([
    // An older computer, and a notice updated to one without templates.
    { titleTemplate: null, descriptionTemplate: null, routeTemplate: null, detail: null },
    // A newer computer's messages.
    { titleTemplate: { key: 'turnFailure.melted.title' }, descriptionTemplate: { key: 'turnFailure.melted.next' } },
    { titleTemplate: { key: 'turnFailure.offline.title' }, routeTemplate: { key: 'turnFailure.offline.route' } },
    { titleTemplate: 'turnFailure.offline.title', descriptionTemplate: { params: provider } },
  ].map((change, index) => ({ ...offline, id: `n:${index}`, ...change })));
  for (const entry of entries) {
    assert.equal(noticeTitleOf(entry, ZH), offline.title);
    assert.equal(noticeDescriptionOf(entry, ZH), offline.description);
  }
});

test('counts in the language shown', () => {
  const [one, many] = received([1, 1234].map(count => ({
    kind: 'notice', id: `n:${count}`, createdAt: 1, severity: 'info', title: `${count} scheduled`,
    titleTemplate: { key: 'notice.scheduledJobs', params: { count } },
  })));
  assert.equal(noticeTitleOf(one, ZH), '1 个定时唤醒');
  assert.equal(noticeTitleOf(many, ZH), '1,234 个定时唤醒');
  assert.equal(noticeTitleOf(one, EN), '1 scheduled job');
  assert.equal(noticeTitleOf(many, EN), '1,234 scheduled jobs');
});

test('names what an always-allow remembers', () => {
  const claude = place => ({
    label: { key: 'permission.allowAlways' },
    changes: [{
      label: { key: 'permission.addRules' }, place: { key: place }, items: ['`pnpm dev`', '`pnpm test`'],
    }],
  });
  const write = mode => ({
    label: { key: 'permission.allowAlways' },
    changes: [
      { label: { key: 'permission.addDirectories' }, place: { key: 'permission.place.session' }, items: ['`/tmp`'] },
      { label: { key: 'permission.setMode', params: { mode } } },
    ],
  });
  const name = 'Always allow `pnpm dev`, `pnpm test` in this project';
  const [entry] = received([{
    kind: 'tool', id: 't:1', createdAt: 1, title: 'Run a command', toolKind: 'execute', status: 'pending',
    permission: {
      requestId: 'r:1',
      options: [
        { label: { key: 'codex.approval.allowPrefix', params: { command: 'git push' } } },
        claude('permission.place.project'),
        claude('permission.place.melted'),
        undefined,
        write('acceptEdits'),
        write('melt'),
      ].map((ruleMeta, index) => ({ id: `o:${index}`, kind: 'allow_always', name, ruleMeta })),
    },
  }]);
  const [codex, known, newer, older, writes, newerMode] = entry.permission.options.map(option => option.ruleMeta);
  assert.equal(permissionRuleText(codex, ZH), '始终允许 `git push`');
  assert.equal(permissionRuleText(known, ZH), '始终允许本项目中的 `pnpm dev`、`pnpm test`');
  assert.equal(permissionRuleText(newer, ZH), undefined);
  assert.equal(permissionRuleText(older, ZH), undefined);
  assert.equal(permissionRuleText(writes, ZH), '始终允许在本会话中访问 `/tmp`；切换到 接受编辑');
  assert.equal(permissionRuleText(newerMode, ZH), undefined);
  assert.equal(permissionRuleText(known, EN), name);
  assert.equal(
    permissionRuleText(writes, EN), 'Always allow access to `/tmp` for this session; switch to Accept edits');
});

async function refusal(message, data) {
  const host = new HostSessions('h1', 'Studio', async raw => {
    const { id } = JSON.parse(raw);
    queueMicrotask(() => host.receive({ type: 'error', id, error: { code: 'busy', message, data } }));
  }, () => {});
  return host.call(host.wire.request('sessions.archive', { sessionId: 's1' }))
    .then(() => assert.fail('The computer refuses'), error => error);
}

test('words a refusal by its reason', async () => {
  setShownLanguage(ZH);
  const busy = await refusal(
    'The session is running', { status: 'running', reason: 'session.busy', params: { status: 'running' } });
  assert.ok(busy instanceof HostCallError);
  assert.equal(busy.message, '会话当前状态：正在运行');
  assert.equal(busy.hostText, 'The session is running');
  assert.equal(rpcFailureWords(busy, EN), 'The session is running');
  const newer = await refusal('The session is melting', { reason: 'session.melting' });
  assert.equal(newer.message, 'The session is melting');
  assert.equal(rpcFailureWords(newer, ZH, '保存失败'), 'The session is melting');
  const older = await refusal('The session is running', { status: 'running' });
  assert.equal(older.message, 'The session is running');
  // The Marketplace's name their text by the service's code, and an agent's have a number.
  const withdrawn = await refusal('Its publisher withdrew this version', { code: 'withdrawn', problems: [] });
  assert.equal(withdrawn.message, '这个版本已被撤回。');
  assert.equal(withdrawn.reason, undefined);
  const unclear = await refusal('The Marketplace answered 500', { code: 'failed' });
  assert.equal(unclear.message, 'The Marketplace answered 500');
  const agent = await refusal('Not signed in', { code: -32000 });
  assert.equal(agent.message, 'Not signed in');
});

test('words the codes of work that failed', () => {
  const job = { id: 'r-1', botId: 'b-1', status: 'expired', error: 'No one answered within 24 hours.' };
  const older = parseBotRequest(job, 'h1');
  const request = parseBotRequest({ ...job, errorCode: 'bot_no_answer', errorParams: { hours: 24 } }, 'h1');
  assert.equal(wordedText(older.errorMessage, older.error, ZH), job.error);
  assert.equal(wordedText(request.errorMessage, request.error, ZH), '24 小时内无人回应。');

  const [problem] = parseWorkflowEntry({
    id: 'w-1',
    problems: [{
      at: 'steps[0].id', message: 'must be kebab-case, up to 64 characters', code: 'workflowFile.idFormat',
      params: { max: 64 },
    }],
  }, 'h1').problems;
  assert.equal(
    wordedText(problem.hostMessage, problem.message, ZH),
    '必须是用短横线连接的小写形式（kebab-case），最多 64 个字符',
  );

  const [need] = parseTaskView({
    id: 't-1',
    needs: [{
      kind: 'end_merge', stepId: 'review', conflicts: [], error: 'The merge is not committed yet.',
      errorCode: 'merge_uncommitted',
    }],
  }, 'h1', 'Studio').needs;
  assert.equal(wordedText(need.errorMessage, need.error, ZH), '请先解决合并冲突并提交，然后重试。');
});

test('asks the Marketplace in the shown language', () => {
  setShownLanguage(ZH);
  const wire = new LiveSessions('h1', 'Studio');
  assert.deepEqual(
    wire.request('market.reportCommunity', { id: 'l-1', message: 'Broken' }).params,
    { id: 'l-1', message: 'Broken', locale: 'zh-CN' },
  );
  // An older host refuses params on a request that takes none.
  assert.deepEqual(wire.request('market.published').params, {});
  assert.equal(wire.request('market.published', null).params, null);
});
