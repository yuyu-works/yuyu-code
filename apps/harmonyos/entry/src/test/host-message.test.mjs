// What a computer set to English sends, on a phone in Chinese.

import test from 'node:test';
import assert from 'node:assert/strict';
import {
  askedAccess,
  asksForAccess,
  botJobOfReceipt,
  botRequestSummary,
  botWorkRequestTitle,
  formatNoticeCopyText,
  hostMessageText,
  isBatchSafePermission,
  noticeDescriptionOf,
  noticeTitleOf,
  parseHostMessage,
  permissionRuleText,
  permissionSubject,
  setShownLanguage,
  shortPermissionModeLabel,
  waitingOpenRequests,
  wordedText,
} from '@yuyu/kit';
import { extractPendingAsk } from '../main/ets/state/BotHelpers.ts';
import { parseAgentStartOptions, parseBotRequest } from '../main/ets/state/BotProtocol.ts';
import { HostCallError, HostSessions } from '../main/ets/state/HostSessions.ts';
import { LiveSessions } from '../main/ets/state/LiveSessions.ts';
import { notificationPermissionOption } from '../main/ets/state/NotificationActions.ts';
import { extractSwarmPendingApprovals } from '../main/ets/state/SwarmProtocol.ts';
import { parseTaskView, parseWorkflowEntry } from '../main/ets/state/WorkflowProtocol.ts';
import { rpcFailureWords } from '../main/ets/yuyu/YuyuServerCopy.ts';

const ZH = 'zh-CN';
const EN = 'en';

test.afterEach(() => setShownLanguage(EN));

/** A thread as the app keeps it: its cache holds one as JSON. */
function opened(entries, config = []) {
  const wire = new LiveSessions('h1', 'Studio');
  const [watch, open] = wire.openSession('s1');
  wire.receive({ type: 'response', id: watch.id, result: null });
  const session = {
    id: 's1', agentId: 'claude-code', projectPath: '/repo', status: 'ready', queue: [], queuePaused: false, config,
  };
  const { thread } = wire.receive({ type: 'response', id: open.id, result: { session, entries, seq: 1, older: null } });
  assert.equal(thread.entries.length, entries.length);
  return JSON.parse(JSON.stringify(thread));
}
const received = entries => opened(entries).entries;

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
    `${steps}也可以在「设置 › 模型服务商 › DeepSeek」里换一条线路。\nHTTP 502 · Bad gateway`,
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

test('words a message inside another', () => {
  const near = limit => hostMessageText(
    parseHostMessage({ key: 'planLimitNotice.near', params: { percent: '94', limit } }), ZH);
  const hours = { key: 'planWindow.hours', params: { count: 3 } };
  assert.equal(near({ key: 'planWindow.five_hour' }), '5 小时限额已用 94%');
  assert.equal(
    near({ key: 'planWindowInText.scoped', params: { scope: 'Relay ·', window: hours } }), 'Relay · 3 小时限额已用 94%');
  assert.equal(near('Credits'), 'Credits限额已用 94%');
  // What is inside may be newer than this version, a time that it has no words for, or go on without end.
  let endless = '5-hour';
  for (let depth = 0; depth < 40; depth++) endless = { key: 'joined.comma', params: { first: '5-hour', rest: endless } };
  const reset = { key: 'planLimitNotice.resetTime', params: { time: 4076395200000 } };
  for (const unread of [{ key: 'planWindow.melted' }, reset, endless]) assert.equal(near(unread), undefined);
});

test('words the modes of an agent', () => {
  const mode = {
    id: 'mode', name: 'Mode', category: 'mode', type: 'select', value: 'workspace-write',
    choices: [
      {
        value: 'workspace-write', name: 'Workspace access', nameTemplate: { key: 'codex.mode.workspace-write.name' },
        description: 'Ask for outside edits or network access',
        descriptionTemplate: { key: 'codex.mode.workspace-write.description' },
      },
      // A newer computer's, and one that the agent names itself.
      { value: 'melt', name: 'Melt', nameTemplate: { key: 'codex.mode.melt.name' } },
      { value: 'architect', name: 'Architect', description: 'Plans first' },
    ],
  };
  const [start] = parseAgentStartOptions([{ agentId: 'codex', config: [mode] }]);
  for (const [option] of [opened([], [mode]).config, start.config]) {
    const names = shown => option.choices.map(choice => wordedText(choice.nameMessage, choice.name, shown));
    const says = shown => option.choices.map(choice => wordedText(choice.descriptionMessage, choice.description, shown));
    assert.deepEqual(names(ZH), ['工作区访问', 'Melt', 'Architect']);
    assert.deepEqual(names(EN), ['Workspace access', 'Melt', 'Architect']);
    assert.deepEqual(says(ZH), ['可改工作区；改外部文件、联网需授权', undefined, 'Plans first']);
    assert.deepEqual(says(EN), ['Ask for outside edits or network access', undefined, 'Plans first']);
    // The composer has a short word for the usual modes, told from the computer's own name.
    assert.equal(shortPermissionModeLabel(option.value, 'Workspace access', ZH, names(ZH)[0]), '工作区访问');
    assert.equal(shortPermissionModeLabel('agent', 'Auto review', ZH, '自动审查'), '自动');
  }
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

const folder = '/Users/me/Projects/app/build/intermediates/compile/outputs/release/arm64';
const written = ['Network access', 'Read /etc/hosts', `Write ${folder}`];
const lines = [
  { key: 'codex.approval.network' },
  { key: 'codex.approval.read', params: { path: '/etc/hosts' } },
  { key: 'codex.approval.write', params: { path: folder } },
];
const accessList = permissionLines => ({
  type: 'markdown', markdown: written.map(line => `- ${line}`).join('\n'), permissionLines,
});
const waiting = (fields, options, content) => ({
  kind: 'tool', id: 't:1', createdAt: 1, status: 'pending', content, ...fields,
  permission: { requestId: 'r:1', risk: 'safe', options },
});
/** Codex's "More permissions". */
const accessRequest = (...content) => waiting({ title: 'More permissions', toolKind: 'other' }, [
  { id: 'allow_permissions_turn', name: 'Allow for this turn', kind: 'allow_once' },
  { id: 'allow_permissions_session', name: 'Allow for this session', kind: 'allow_always' },
  { id: 'reject_permissions', name: 'Deny, and keep going', kind: 'reject_once' },
], content);
const command = (...content) => waiting({ title: 'Run a command', toolKind: 'execute', rawInput: 'npm ci' }, [
  { id: 'allow_once', name: 'Allow once', kind: 'allow_once' },
  { id: 'cancel', name: 'Deny, and say what to do instead', kind: 'reject_once' },
], content);
/** Codex's request to go online, titled by the computer. */
const online = {
  ...waiting({ title: 'https network access to example.com', toolKind: 'execute' }, [
    { id: 'accept', name: 'Allow once', nameTemplate: { key: 'codex.approval.allowOnce' }, kind: 'allow_once' },
    { id: 'decline', name: 'Deny, and keep going', nameTemplate: { key: 'codex.approval.decline' }, kind: 'reject_once' },
  ], []),
  titleTemplate: { key: 'codex.approval.networkTitle', params: { protocol: 'https', host: 'example.com' } },
};
/** The same request as a Bot passes it on, without content from a computer that sends none. */
const passedOn = ({ title, titleTemplate, content, ...request }) => ({
  ...request, kind: 'bot_work_request', id: 'e:1', workSessionId: 's:2', toolTitle: title,
  toolTitleTemplate: titleTemplate, ...(content.length > 0 ? { content } : {}),
});
const pending = entry => {
  const [kept] = received([entry]);
  return (kept.botWorkRequest ?? kept).permission;
};

test('lists the access a request asks for', () => {
  const own = [accessRequest(accessList(lines)), command(accessList(lines))];
  for (const entry of [...own, ...own.map(passedOn)]) {
    const permission = pending(entry);
    assert.equal(asksForAccess(permission), true);
    assert.deepEqual(askedAccess(permission, ZH), ['网络访问', '读取 /etc/hosts', `写入 ${folder}`]);
    assert.deepEqual(askedAccess(permission, EN), written);
  }
});

test("keeps the computer's words for access it cannot word", () => {
  const unread = [
    // An older computer sends no list, and a newer one what this version can't read.
    undefined,
    [],
    ['network'],
    [...lines, { key: 'codex.approval.melt' }],
    [...lines, { key: 'codex.approval.write' }],
  ];
  for (const list of unread) {
    assert.deepEqual(askedAccess(pending(accessRequest(accessList(list))), ZH), written);
    assert.deepEqual(askedAccess(pending(passedOn(accessRequest(accessList(list)))), ZH), written);
    assert.deepEqual(askedAccess(pending(command(accessList(list))), ZH), written);
  }
});

test('tells access left unsaid from none asked', () => {
  for (const unsaid of [accessRequest(), passedOn(accessRequest())].map(pending)) {
    assert.equal(asksForAccess(unsaid), true);
    assert.deepEqual(askedAccess(unsaid, EN), []);
  }

  // What an agent repeats or prints of a command is no access.
  const echoes = ['npm ci', '`$ npm ci`', '```\nnpm ERR!\n```'].map(markdown => ({ type: 'markdown', markdown }));
  const answered = { ...accessRequest(accessList(lines)), permissionResult: { kind: 'allow_once', name: 'Allow' } };
  for (const entry of [command(), command(...echoes), answered]) {
    assert.equal(asksForAccess(pending(entry)), false);
    assert.deepEqual(askedAccess(pending(entry), EN), []);
  }
});

test('words the title of a request and its options', () => {
  const titled = 'https 网络访问 example.com';
  for (const permission of [online, passedOn(online)].map(pending)) {
    assert.equal(permissionSubject(permission, '/repo', ZH), titled);
    assert.equal(permissionSubject(permission, '/repo', EN), online.title);
    const labels = permission.options.map(option => wordedText(option.labelMessage, option.label, ZH));
    assert.deepEqual(labels, ['允许一次', '拒绝，并继续']);
  }
  const [relayed] = received([passedOn(online)]);
  assert.equal(botWorkRequestTitle(relayed.botWorkRequest, ZH), titled);

  // Where a Bot's work and a Swarm ask, too, and with what the agent says of it.
  const headline = entry => {
    const ask = extractPendingAsk('h1', 's1', { sessionId: 's1', entries: received([entry]), queuedMessages: [] });
    return wordedText(ask.headlineMessage, ask.headline, ZH);
  };
  assert.equal(headline(online), titled);
  assert.equal(headline(passedOn(online)), titled);
  assert.equal(headline({ ...online, description: 'Fetch the page' }), `${titled}：Fetch the page`);
  const member = {
    memberName: 'Ada', sessionId: 's1', summary: { pendingRequestCount: 1 }, requests: waitingOpenRequests(received([online])),
  };
  assert.equal(extractSwarmPendingApprovals([member], 'Request', ZH)[0].title, titled);

  // The agent has named the call since.
  const named = pending({ ...online, title: 'Run curl example.com', titleTemplate: null });
  assert.equal(permissionSubject(named, '/repo', ZH), 'Run curl example.com');
});

test('words a mode that a plan starts in', () => {
  const name = { name: 'Workspace access', nameTemplate: { key: 'codex.mode.workspace-write.name' } };
  const plan = {
    ...waiting({ title: 'Plan', toolKind: 'other' }, [{
      id: 'exit-plan-workspace-write', kind: 'allow_once', ...name,
      description: 'Ask for outside edits or network access',
      descriptionTemplate: { key: 'codex.mode.workspace-write.description' },
    }], []),
    planVersion: 1,
  };
  const [option] = pending(plan).options;
  assert.equal(wordedText(option.labelMessage, option.label, ZH), '工作区访问');
  assert.equal(wordedText(option.descriptionMessage, option.description, ZH), '可改工作区；改外部文件、联网需授权');
  const answered = pending({
    ...plan, permission: null, permissionResult: { optionId: 'exit-plan-workspace-write', kind: 'allow_once', ...name },
  });
  assert.equal(wordedText(answered.resultMessage, answered.resultLabel, ZH), '工作区访问');
});

test('offers no quick answer where the access is not shown', () => {
  const quickly = entry => {
    const thread = { sessionId: 's1', entries: received([entry]), queuedMessages: [] };
    const requests = waitingOpenRequests(thread.entries);
    const ask = extractPendingAsk('h1', 's1', thread);
    const member = { memberName: 'Ada', sessionId: 's1', summary: { pendingRequestCount: 1 }, requests };
    const [approval] = extractSwarmPendingApprovals([member], 'Request', EN);
    const notified = notificationPermissionOption(
      requests[0].entry.permission, 'allow', { showDetails: true, requireAuthBeforeAllow: false });
    assert.ok(ask.declineOptionId !== undefined && approval.rejectOptionId !== null);
    return [
      isBatchSafePermission(requests[0]), notified?.optionId, approval.approveOptionId ?? undefined, ask.approveOptionId,
    ];
  };
  const passedOnQuickly = entry =>
    extractPendingAsk('h1', 's1', { sessionId: 's1', entries: received([passedOn(entry)]), queuedMessages: [] })
      .approveOptionId;
  assert.deepEqual(quickly(command()), [true, 'allow_once', 'allow_once', 'allow_once']);
  assert.equal(passedOnQuickly(command()), 'allow_once');
  for (const entry of [accessRequest(accessList(lines)), accessRequest(), command(accessList(lines))]) {
    assert.deepEqual(quickly(entry), [false, undefined, undefined, undefined]);
    assert.equal(passedOnQuickly(entry), undefined);
  }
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

test('words a Bot that waits for its computer', () => {
  const job = {
    id: 'r-1', botId: 'b-1', status: 'waiting_host', targetHostName: 'Studio',
    summary: 'Studio is offline. It starts once it is back online.',
  };
  const says = (change, shown) => botRequestSummary(parseBotRequest({ ...job, ...change }, 'h1'), shown);
  assert.equal(says({}, ZH), 'Studio 不在线，上线后自动开始。');
  assert.equal(says({}, EN), job.summary);
  assert.equal(says({ targetHostName: '' }, ZH), job.summary);
  assert.equal(says({ status: 'running', summary: 'Reads the logs' }, ZH), 'Reads the logs');
});

test("words what a Bot's work waits on", () => {
  const waitsOn = (waitingTitle, waitingTitleTemplate) => {
    const request = parseBotRequest(
      { id: 'r-1', botId: 'b-1', status: 'waiting_user', waitingTitle, waitingTitleTemplate }, 'h1');
    const job = botJobOfReceipt({ requestId: 'r-1' }, 'b-1', { hostId: 'h1', bots: [], requests: [request] });
    return wordedText(job.waitingTitleMessage, job.waitingTitle, ZH);
  };
  const form = { key: 'elicitation.formTitle', params: { server: 'Linear' } };
  assert.equal(
    waitsOn('Review plan · Cache the rates', { key: 'bot.work.reviewPlan', params: { title: 'Cache the rates' } }),
    '审阅计划 · Cache the rates',
  );
  assert.equal(
    waitsOn('Linear · Linear needs some details', { key: 'joined.dot', params: { first: 'Linear', rest: form } }),
    'Linear · Linear 需要一些信息',
  );
  // The computer clears the title alone.
  assert.equal(waitsOn(null, form), '');
  assert.equal(waitsOn('Something new', { key: 'bot.work.newer' }), 'Something new');
  assert.equal(waitsOn('git push --force'), 'git push --force');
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


test('askedAccess surfaces attached notes on non-command requests without repeating the target path or url', () => {
  const editPerm = {
    requestId: 'r-edit-note',
    sessionId: 's1',
    actionKind: 'edit',
    toolKind: 'edit',
    title: 'Edit config',
    filePath: '/repo/config.json',
    summary: '',
    texts: [
      { text: '/repo/config.json' },
      { text: 'Also updates ~/.ssh/config permissions' },
    ],
    options: [
      { optionId: 'once', label: 'Allow once', kind: 'allow_once', tone: 'primary' },
      { optionId: 'deny', label: 'Deny', kind: 'reject_once', tone: 'danger' },
    ],
  };
  assert.deepEqual(askedAccess(editPerm, EN), ['Also updates ~/.ssh/config permissions']);

  const fetchPerm = {
    requestId: 'r-fetch-note',
    sessionId: 's1',
    actionKind: 'review',
    toolKind: 'fetch',
    title: 'Fetch URL',
    rawInput: 'https://api.example.com/v1',
    summary: '',
    texts: [
      { text: 'https://api.example.com/v1' },
      { text: 'Sends workspace auth cookie' },
    ],
    options: [
      { optionId: 'once', label: 'Allow once', kind: 'allow_once', tone: 'primary' },
    ],
  };
  assert.deepEqual(askedAccess(fetchPerm, EN), ['Sends workspace auth cookie']);

  // Settled non-command request returns empty.
  assert.deepEqual(askedAccess({ ...editPerm, resolvedOptionId: 'once' }, EN), []);
});

test('empty host error replies preserve empty hostText and localize Error.message', async () => {
  setShownLanguage(ZH);
  const empty = await refusal('');
  assert.ok(empty instanceof HostCallError);
  assert.equal(empty.hostText, '');
  assert.equal(empty.textIn(ZH), '');
  assert.match(empty.message, /[\u4e00-\u9fff]/);
  assert.ok(!empty.message.includes('Host request failed'), empty.message);

  const blank = await refusal('   ');
  assert.equal(blank.hostText, '');
  assert.equal(blank.textIn(ZH), '');
  assert.match(blank.message, /[\u4e00-\u9fff]/);

  const host = new HostSessions('h1', 'Studio', async raw => {
    const { id } = JSON.parse(raw);
    queueMicrotask(() => host.receive({ type: 'response', id, result: { failed: 'custom_unknown', message: '' } }));
  }, () => {});
  const shareErr = await host.call(host.wire.request('sharing.publish', {}))
    .then(() => assert.fail('Expected sharing refusal'), error => error);
  assert.ok(shareErr instanceof HostCallError);
  assert.equal(shareErr.hostText, '');
  assert.match(shareErr.message, /[\u4e00-\u9fff]/);
  assert.ok(!shareErr.message.includes('Host request failed'), shareErr.message);
});
