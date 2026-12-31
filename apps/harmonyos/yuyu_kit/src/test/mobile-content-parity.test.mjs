import test from 'node:test';
import assert from 'node:assert/strict';
import {
  allowsTurnClosingItems,
  clearThreadEntrySidecars,
  ConversationRows,
  decisionCanUndo,
  decisionEntryOf,
  decisionHasVisualPreviews,
  describeFileAccessPath,
  dockOpenRequests,
  formatSheetCellValue,
  inferFileAccessHomeDir,
  isFileAccessWaiting,
  isKettuDividerEvent,
  isKettuInlineEvent,
  isSheetArtifactContent,
  kettuEventOf,
  openRequestFromEntry,
  parseSheetCellAddress,
  parseSheetRange,
  parseSlidesDeck,
  parseWorkbookDocument,
  sessionSwarmOf,
  sheetColumnIndex,
  sheetColumnName,
  sheetPaper,
  swarmReceiptOf,
  waitingOpenRequests,
} from '../main/ets/index.ts';
import { LiveSessions } from '../../../entry/src/main/ets/state/LiveSessions.ts';
import {
  encodeFileAccessDeclineParams,
  encodeFileAccessDismissFallbackParams,
  parseControlNoteEntry,
  parseDecisionEntry,
  parseFileAccessEntry,
  parseFromKettuEvent,
  parseGenUiEntry,
  parseHostRequestEntry,
  parseMarketPublishEntry,
  parseMcpChangeEntry,
  parseProblemReportEntry,
  parseRemoteDelegationEntry,
  parseSettingsChangeEntry,
  parseSurfaceAccessEntry,
  parseSwarmSnapshotLite,
} from '../../../entry/src/main/ets/state/RequestProtocol.ts';
import { extractSwarmFromHostEvent } from '../../../entry/src/main/ets/state/SwarmProtocol.ts';
import { parseBotWorkRequestEntry } from '../../../entry/src/main/ets/state/BotProtocol.ts';
import { parseCarriedContentRefs } from '../../../entry/src/main/ets/state/MediaProtocol.ts';

function openWireSession(wire, session, entries) {
  const reqs = wire.openSession(session.id);
  wire.receive({ type: 'response', id: reqs[0].id, result: null });
  const update = wire.receive({
    type: 'response',
    id: reqs[1].id,
    result: { session, entries, seq: 0 },
  });
  return update?.thread;
}

test('P0: RemoteDelegationEntry parses started and report phases and maps cleanly in LiveSessions', () => {
  const started = parseRemoteDelegationEntry({
    id: 'rd-1',
    kind: 'remote_delegation',
    phase: 'started',
    delegationId: 'del-99',
    targetHostId: 'host-linux',
    targetHostName: 'Build Box',
    targetSessionId: 'sess-target',
    targetAgentId: 'codex',
    targetAgentName: 'Codex',
    targetProjectName: 'api-server',
    targetTitle: 'Run release suite',
    at: 1700001000000,
  });
  assert.ok(started);
  assert.equal(started.phase, 'started');
  assert.equal(started.delegationId, 'del-99');
  assert.equal(started.targetHostName, 'Build Box');
  assert.equal(started.targetTitle, 'Run release suite');
  assert.equal(started.at, 1700001000000);

  const report = parseRemoteDelegationEntry({
    id: 'rd-2',
    kind: 'remote_delegation',
    phase: 'report',
    delegationId: 'del-99',
    targetHostId: 'host-linux',
    targetHostName: 'Build Box',
    targetSessionId: 'sess-target',
    targetAgentId: 'codex',
    targetAgentName: 'Codex',
    outcome: 'failed',
    summary: 'Integration tests failed on shard 2.',
    error: 'Exit code 1',
    at: 1700001050000,
  });
  assert.ok(report);
  assert.equal(report.phase, 'report');
  assert.equal(report.outcome, 'failed');
  assert.equal(report.error, 'Exit code 1');

  const wire = new LiveSessions('h1', 'MacBook');
  const thread = openWireSession(
    wire,
    { id: 's1', agentId: 'claude-code', title: 'Main', status: 'ready', createdAt: 1, updatedAt: 2 },
    [
      {
        id: 'rd-1',
        kind: 'remote_delegation',
        phase: 'started',
        delegationId: 'del-99',
        targetHostId: 'host-linux',
        targetHostName: 'Build Box',
        targetSessionId: 'sess-target',
        at: 1000,
      },
      {
        id: 'rd-2',
        kind: 'remote_delegation',
        phase: 'report',
        delegationId: 'del-99',
        targetHostId: 'host-linux',
        targetHostName: 'Build Box',
        targetSessionId: 'sess-target',
        outcome: 'completed',
        summary: 'All checks passed.',
        at: 2000,
      },
    ],
  );
  assert.ok(thread);
  assert.equal(thread.entries.length, 2);
  assert.equal(thread.entries[0].kind, 'remote_delegation');
  assert.equal(thread.entries[0].remoteDelegation?.phase, 'started');
  assert.equal(thread.entries[1].kind, 'remote_delegation');
  assert.equal(thread.entries[1].remoteDelegation?.outcome, 'completed');
});

test('P0: FileAccessEntry parsing, path classification, OpenRequests, TurnSettlement, ConversationRows, and RPCs', () => {
  const home = '/Users/alice';
  assert.equal(inferFileAccessHomeDir(['/Users/alice/Desktop/a.txt']), '/Users/alice');

  const appData = describeFileAccessPath(
    '/Users/alice/Library/Containers/com.tencent.xinWeChat/Data/Documents/report.pdf',
    home,
  );
  assert.equal(appData.category, 'other_app');
  assert.equal(appData.appName, 'WeChat');
  assert.equal(appData.name, 'report.pdf');

  const desktop = describeFileAccessPath('/Users/alice/Desktop/notes/todo.md', home);
  assert.equal(desktop.category, 'desktop');
  assert.deepEqual(desktop.crumbs, ['notes']);
  assert.equal(desktop.name, 'todo.md');

  const icloud = describeFileAccessPath(
    '/Users/alice/Library/Mobile Documents/com~apple~CloudDocs/Budget/q4.xlsx',
    home,
  );
  assert.equal(icloud.category, 'icloud');
  assert.equal(icloud.name, 'q4.xlsx');

  const extDrive = describeFileAccessPath('/Volumes/Archive/photos/2026', home);
  assert.equal(extDrive.category, 'volumes');
  assert.equal(extDrive.name, '2026');

  assert.equal(describeFileAccessPath('/Users/alice/Library/Mail/V10/INBOX', home).category, 'mail');
  assert.equal(describeFileAccessPath('/Users/alice/Library/Messages/chat.db', home).category, 'messages');
  assert.equal(describeFileAccessPath('/Users/alice/Library/Safari/Bookmarks.plist', home).category, 'safari');

  // Entry parsing
  const waiting = parseFileAccessEntry({
    id: 'fa-1',
    kind: 'file_access',
    source: 'tool',
    requestId: 7,
    access: 'read',
    paths: ['/Users/alice/Documents/spec.pdf'],
    hasDirectory: false,
    reason: 'Need to read the PDF specification.',
  });
  assert.ok(waiting);
  assert.equal(isFileAccessWaiting(waiting), true);

  const settled = parseFileAccessEntry({
    id: 'fa-2',
    kind: 'file_access',
    source: 'tool',
    requestId: 8,
    access: 'read',
    paths: ['/Users/alice/Documents/spec.pdf'],
    outcome: 'copied',
    copied: [{ originalPath: '/Users/alice/Documents/spec.pdf', copiedPath: '/tmp/spec.pdf', name: 'spec.pdf' }],
  });
  assert.ok(settled);
  assert.equal(isFileAccessWaiting(settled), false);
  assert.equal(settled.outcome, 'copied');
  assert.equal(settled.copied?.[0].name, 'spec.pdf');

  const fallbackActive = parseFileAccessEntry({
    id: 'fa-3',
    kind: 'file_access',
    source: 'fallback',
    access: 'write',
    paths: ['/Users/alice/Desktop/out.txt'],
  });
  assert.ok(fallbackActive);
  assert.equal(isFileAccessWaiting(fallbackActive), false);

  // OpenRequests + TurnSettlement
  const waitingThreadEntry = { id: 'fa-1', kind: 'file_access', createdAt: 1000, fileAccess: waiting };
  const fallbackThreadEntry = { id: 'fa-3', kind: 'file_access', createdAt: 1000, fileAccess: fallbackActive };
  const turnEnd = { id: 'te-1', kind: 'turn_end', createdAt: 2000, durationMs: 500 };
  const req = openRequestFromEntry(waitingThreadEntry);
  assert.ok(req);
  assert.equal(req.kind, 'file_access');
  assert.equal(openRequestFromEntry(fallbackThreadEntry), undefined);
  assert.equal(allowsTurnClosingItems([turnEnd, waitingThreadEntry], 'idle'), false);
  assert.equal(allowsTurnClosingItems([turnEnd, fallbackThreadEntry], 'idle'), true);

  // ConversationRows hides dismissed fallback and settled tool paired with request_file_access tool row
  const rowsBuilder = new ConversationRows();
  const rows = rowsBuilder.build([
    { id: 'u1', kind: 'user', text: 'Read spec.pdf', createdAt: 1 },
    { id: 't1', kind: 'tool', createdAt: 2, tool: { name: 'mcp__kettu__request_file_access', category: 'other', status: 'done' } },
    { id: 'fa-2', kind: 'file_access', createdAt: 3, fileAccess: settled },
    {
      id: 'fa-4',
      kind: 'file_access',
      createdAt: 4,
      fileAccess: { ...fallbackActive, id: 'fa-4', dismissed: true },
    },
    waitingThreadEntry,
  ]);
  assert.equal(rows.some(r => r.entries[0]?.id === 'fa-2'), false);
  assert.equal(rows.some(r => r.entries[0]?.id === 'fa-4'), false);
  assert.equal(rows.some(r => r.entries[0]?.id === 'fa-1'), true);

  // RPC encoders & LiveSessions wire methods
  assert.deepEqual(encodeFileAccessDeclineParams('s1', 'fa-1'), { sessionId: 's1', entryId: 'fa-1' });
  assert.deepEqual(encodeFileAccessDismissFallbackParams('s1', 'fa-3'), { sessionId: 's1', entryId: 'fa-3' });
  const wire = new LiveSessions('h1', 'Mac');
  const decReq = wire.declineFileAccess('s1', 'fa-1');
  assert.equal(decReq.method, 'fileAccess.decline');
  assert.deepEqual(decReq.params, { sessionId: 's1', entryId: 'fa-1' });
  const disReq = wire.dismissFileAccessFallback('s1', 'fa-3');
  assert.equal(disReq.method, 'fileAccess.dismissFallback');
  assert.deepEqual(disReq.params, { sessionId: 's1', entryId: 'fa-3' });
});

test('P0: DecisionEntry aligns with desktop wire schema, blocking flag, and survives cold-cache without sidecars', () => {
  const rawDesktopDecision = {
    id: 'dec-desktop-1',
    kind: 'decision',
    version: 2,
    blocking: false,
    title: 'Choose hero layout',
    context: 'Both use the new palette.',
    compare: 'side_by_side',
    status: 'waiting',
    options: [
      {
        id: 'opt-a',
        label: 'Editorial',
        summary: 'Large serif headline',
        preview: { kind: 'image', blob: 'blob-img-a', mimeType: 'image/webp', pngBlob: 'blob-png-a', width: 800, height: 600 },
      },
      {
        id: 'opt-b',
        label: 'Artifact card',
        summary: 'Interactive mock',
        preview: { kind: 'artifact', artifactId: 'art-42', artifactVersion: 3, frame: 'hero', pngBlob: 'blob-art-png' },
      },
      {
        id: 'opt-c',
        label: 'HTML preview',
        summary: 'Self-contained HTML',
        preview: { kind: 'html', htmlBlob: 'blob-html-c', pngBlob: 'blob-html-png', width: 640, height: 480 },
      },
    ],
    fallbackImages: [
      { optionId: 'opt-a', label: 'Editorial', image: { kind: 'image', blob: 'fallback-a', mimeType: 'image/png' } },
    ],
    history: [
      { version: 1, title: 'Old hero layout', compare: 'swipe', options: [] },
    ],
  };

  const parsed = parseDecisionEntry(rawDesktopDecision);
  assert.ok(parsed);
  assert.equal(parsed.version, 2);
  assert.equal(parsed.blocking, false);
  assert.equal(parsed.context, 'Both use the new palette.');
  assert.equal(parsed.prompt, 'Both use the new palette.');
  assert.equal(parsed.options[0].preview.blob, 'blob-img-a');
  assert.equal(parsed.options[0].preview.blobId, 'blob-img-a');
  assert.equal(parsed.options[0].preview.pngBlob, 'blob-png-a');
  assert.equal(parsed.options[1].preview.artifactVersion, 3);
  assert.equal(parsed.options[1].preview.frame, 'hero');
  assert.equal(parsed.options[1].preview.pngBlob, 'blob-art-png');
  assert.equal(parsed.options[2].preview.htmlBlob, 'blob-html-c');
  assert.equal(parsed.options[2].preview.pngBlob, 'blob-html-png');
  assert.equal(parsed.fallbackImages?.[0].optionId, 'opt-a');
  assert.equal(parsed.fallbackImages?.[0].blobId, 'fallback-a');
  assert.equal(parsed.history?.length, 1);
  assert.equal(decisionHasVisualPreviews(parsed), true);

  // Non-blocking decision does not dock as an OpenRequest or block turn settlement
  const nonBlockingEntry = { id: 'dec-desktop-1', kind: 'decision', createdAt: 1, decision: parsed };
  const turnEnd = { id: 'te-nb', kind: 'turn_end', createdAt: 2, durationMs: 100 };
  assert.equal(openRequestFromEntry(nonBlockingEntry), undefined);
  assert.equal(allowsTurnClosingItems([nonBlockingEntry, turnEnd], 'idle'), true);

  // pendingDispatch allows undo even when undoUntil is absent or elapsed
  const answeredPending = parseDecisionEntry({
    ...rawDesktopDecision,
    blocking: true,
    status: 'answered',
    answer: {
      kind: 'pick',
      optionId: 'opt-a',
      optionLabel: 'Editorial',
      answeredAt: 5000,
      pendingDispatch: true,
      device: { id: 'dev-1', name: 'Harmony Phone' },
    },
  });
  assert.ok(answeredPending);
  assert.equal(answeredPending.answer?.optionLabel, 'Editorial');
  assert.equal(answeredPending.answer?.device?.id, 'dev-1');
  assert.equal(answeredPending.answer?.device?.name, 'Harmony Phone');
  assert.equal(decisionCanUndo(answeredPending, 99999999), true);

  // First-class kind: 'decision' & 'swarm_receipt' survive JSON round-trip after sidecars are cleared (cold cache)
  const wire = new LiveSessions('h1', 'Mac');
  const thread = openWireSession(
    wire,
    { id: 's-cache', agentId: 'claude-code', title: 'Cache', status: 'ready', createdAt: 1, updatedAt: 2 },
    [
      { ...rawDesktopDecision, blocking: true },
      { id: 'sw-r1', kind: 'swarm_receipt', title: 'Swarm run', status: 'idle', memberCount: 2, doneCount: 1, boardPostCount: 4 },
    ],
  );
  assert.ok(thread);
  assert.equal(thread.entries[0].kind, 'decision');
  assert.equal(thread.entries[1].kind, 'swarm_receipt');

  const rehydrated = JSON.parse(JSON.stringify(thread.entries));
  clearThreadEntrySidecars();
  assert.equal(decisionEntryOf(rehydrated[0])?.title, 'Choose hero layout');
  assert.equal(swarmReceiptOf(rehydrated[1])?.status, 'idle');
  assert.equal(dockOpenRequests(rehydrated).length, 1);
});

test('P0: ControlNote used, MarketPublish delete/deleting/deleted, and softened unknown future outcomes', () => {
  const usedNote = parseControlNoteEntry({
    id: 'cn-1',
    kind: 'control_note',
    surface: 'terminal',
    event: 'used',
    name: 'zsh — dev',
  });
  assert.ok(usedNote);
  assert.equal(usedNote.event, 'used');
  assert.equal(usedNote.name, 'zsh — dev');

  const futureNote = parseControlNoteEntry({
    id: 'cn-2',
    kind: 'control_note',
    surface: 'browser',
    event: 'future_event',
  });
  assert.ok(futureNote);
  assert.equal(futureNote.event, 'other');
  assert.equal(futureNote.rawEvent, 'future_event');

  const delPub = parseMarketPublishEntry({
    id: 'mp-1',
    kind: 'market_publish',
    action: 'delete',
    listingId: 'lst-123',
    item: { kind: 'plugin', name: 'my-plugin', description: 'Old plugin' },
    outcome: { kind: 'deleted', handle: 'kettu-labs' },
  });
  assert.ok(delPub);
  assert.equal(delPub.action, 'delete');
  assert.equal(delPub.listingId, 'lst-123');
  assert.equal(delPub.outcome?.kind, 'deleted');

  const deletingPub = parseMarketPublishEntry({
    id: 'mp-2',
    kind: 'market_publish',
    action: 'delete',
    item: { kind: 'workflow', name: 'ci-flow', description: '' },
    outcome: { kind: 'deleting' },
    converted: { from: 'claude-code', leftOut: ['hooks'], changed: ['manifest'] },
    fromTask: { taskId: 'task-9', title: 'CI flow', sameFlow: true },
    expiresAt: 1700009999000,
  });
  assert.ok(deletingPub);
  assert.equal(deletingPub.outcome?.kind, 'deleting');
  assert.equal(deletingPub.converted?.fromHarness, 'claude-code');
  assert.equal(deletingPub.fromTask?.taskId, 'task-9');

  const heldPub = parseMarketPublishEntry({
    id: 'mp-3',
    kind: 'market_publish',
    action: 'publish',
    item: { kind: 'theme', name: 'sunset', description: '' },
    outcome: {
      kind: 'published',
      held: true,
      handle: 'alice',
      version: '1.0.0',
      holdReason: 'Automated review',
      findings: [{ severity: 'warn', rule: 'ext-link', message: 'External link' }],
    },
  });
  assert.ok(heldPub);
  assert.equal(heldPub.outcome?.kind, 'held');
  assert.equal(heldPub.outcome?.holdReason, 'Automated review');
  assert.equal(heldPub.outcome?.findings?.[0].message, 'External link');

  // Unknown future outcomes do not drop entries to UnknownEntryCard
  assert.equal(parseMcpChangeEntry({
    id: 'm1', kind: 'mcp_change', action: 'switch', items: [], outcome: { kind: 'future_state' },
  })?.outcome?.kind, 'other');
  assert.equal(parseSettingsChangeEntry({
    id: 'st1', kind: 'settings_change', items: [], outcome: { kind: 'future_state' },
  })?.outcome?.kind, 'other');
  assert.equal(parseHostRequestEntry('browser_origin', {
    id: 'hr1', origin: 'https://example.com', decision: 'future_ans',
  })?.answer, 'other');
  assert.equal(parseProblemReportEntry({
    id: 'pr1', kind: 'problem_report', title: 'Crash', outcome: { kind: 'future_state' },
  })?.outcome?.kind, 'other');
});

test('P1: FromYuyuEvent discriminated object parsing and divider vs inline classification', () => {
  const resumedUpdate = parseFromKettuEvent({ kind: 'kettu', event: { kind: 'resumed', reason: 'update', version: '0.2.0', waiting: 'background' } });
  assert.ok(resumedUpdate);
  assert.equal(resumedUpdate.kind, 'resumed');
  assert.equal(resumedUpdate.reason, 'update');
  assert.equal(resumedUpdate.version, '0.2.0');
  assert.equal(resumedUpdate.waiting, 'background');
  assert.equal(isKettuDividerEvent(resumedUpdate), true);
  assert.equal(isKettuInlineEvent(resumedUpdate), false);

  const resumedCut = parseFromKettuEvent({ kind: 'kettu', event: { kind: 'resumed', reason: 'cut' } });
  assert.ok(resumedCut);
  assert.equal(isKettuDividerEvent(resumedCut), false);
  assert.equal(isKettuInlineEvent(resumedCut), true);

  const workAsks = parseFromKettuEvent({ kind: 'kettu', event: { kind: 'work_asks', ask: 'permission', title: 'Worker 1', label: 'Run pytest' } });
  assert.ok(workAsks);
  assert.equal(workAsks.ask, 'permission');
  assert.equal(workAsks.title, 'Worker 1');
  assert.equal(workAsks.label, 'Run pytest');
  assert.equal(isKettuDividerEvent(workAsks), false);
  assert.equal(isKettuInlineEvent(workAsks), true);

  const decAnswer = parseFromKettuEvent({
    kind: 'kettu',
    event: { kind: 'decision_answer', decisionId: 'd1', answer: 'pick', optionId: 'a', optionLabel: 'Option A', note: 'Ship it' },
  });
  assert.ok(decAnswer);
  assert.equal(decAnswer.optionLabel, 'Option A');
  assert.equal(decAnswer.note, 'Ship it');
  assert.equal(isKettuInlineEvent(decAnswer), true);

  const decUndo = parseFromKettuEvent({ kind: 'kettu', event: { kind: 'decision_undo', decisionId: 'd1' } });
  assert.equal(isKettuInlineEvent(decUndo), true);

  const inboxAns = parseFromKettuEvent({
    kind: 'kettu',
    event: { kind: 'inbox_answer', inboxId: 'ib-1', inboxKind: 'permission', title: 'Build', label: 'Allow once', note: 'OK', answeredAt: 1734000000000 },
  });
  assert.ok(inboxAns);
  assert.equal(inboxAns.inboxKind, 'permission');
  assert.equal(inboxAns.answeredAt, 1734000000000);
  assert.equal(isKettuInlineEvent(inboxAns), true);

  const fileAllowed = parseFromKettuEvent({ kind: 'kettu', event: { kind: 'file_access_allowed', label: 'Desktop' } });
  assert.ok(fileAllowed);
  assert.equal(fileAllowed.label, 'Desktop');
  assert.equal(isKettuDividerEvent(fileAllowed), true);

  // Direct storage on ThreadEntry survives cache round-trip
  const wire = new LiveSessions('h1', 'Mac');
  const thread = openWireSession(
    wire,
    { id: 's-ev', agentId: 'claude-code', title: 'Ev', status: 'ready', createdAt: 1, updatedAt: 2 },
    [
      {
        id: 'u-ev',
        kind: 'user',
        content: [{ type: 'text', text: 'Decision picked' }],
        from: { kind: 'kettu', event: { kind: 'decision_answer', answer: 'pick', optionLabel: 'Option A' } },
      },
    ],
  );
  assert.ok(thread);
  const rehydrated = JSON.parse(JSON.stringify(thread.entries[0]));
  clearThreadEntrySidecars();
  assert.equal(kettuEventOf(rehydrated)?.kind, 'decision_answer');
});

test('P1: GenUI parses grid, chart, radio_group, checkbox_group, date_picker, actionId, stack direction/gap, and error status', () => {
  const entry = parseGenUiEntry({
    id: 'g-1',
    kind: 'genui',
    mode: 'spec',
    interaction: 'blocking',
    title: 'Release configurator',
    status: 'waiting',
    spec: {
      body: [
        {
          type: 'stack',
          direction: 'horizontal',
          gap: 'lg',
          children: [
            { type: 'badge', label: 'Ready', tone: 'ok' },
            { type: 'metric', label: 'Coverage', value: '94', suffix: '%', delta: '+2%', deltaTone: 'up' },
          ],
        },
        {
          type: 'grid',
          columns: 3,
          children: [
            { type: 'date_picker', label: 'Target date', bind: 'date', min: '2026-01-01', max: '2026-12-31' },
            { type: 'radio_group', label: 'Channel', bind: 'chan', options: [{ value: 'beta', label: 'Beta' }] },
            { type: 'checkbox_group', label: 'Platforms', bind: 'plats', options: [{ value: 'hm', label: 'HarmonyOS' }] },
          ],
        },
        {
          type: 'chart',
          chartType: 'donut',
          title: 'Bundle share',
          unit: 'KB',
          bindSelected: 'slice',
          data: [
            { label: 'Core', value: 120, color: '#2563EB' },
            { label: 'UI', value: 80 },
          ],
        },
        {
          type: 'button',
          label: 'Deploy',
          actionId: 'deploy_now',
          summaryTemplate: 'Deploy to {{chan}} on {{date}}',
        },
      ],
      footer: {
        actions: [{ actionId: 'confirm_release', label: 'Confirm', variant: 'primary' }],
      },
    },
  });
  assert.ok(entry);
  assert.equal(entry.specBody?.length, 4);
  assert.equal(entry.specBody?.[0].direction, 'horizontal');
  assert.equal(entry.specBody?.[0].gapSize, 'lg');
  assert.equal(entry.specBody?.[1].type, 'grid');
  assert.equal(entry.specBody?.[1].columns, 3);
  assert.equal(entry.specBody?.[1].children?.[0].minDate, '2026-01-01');
  assert.equal(entry.specBody?.[2].chartType, 'donut');
  assert.equal(entry.specBody?.[2].chartData?.length, 2);
  assert.equal(entry.specBody?.[2].chartData?.[0].color, '#2563EB');
  assert.equal(entry.specBody?.[2].bindSelected, 'slice');
  assert.equal(entry.specBody?.[3].actionId, 'deploy_now');
  assert.equal(entry.specFooterActions?.[0].actionId, 'confirm_release');

  const errored = parseGenUiEntry({
    id: 'g-err',
    kind: 'genui',
    mode: 'spec',
    title: 'Broken widget',
    status: 'error',
    error: 'Validation failed',
  });
  assert.ok(errored);
  assert.equal(errored.status, 'error');
  assert.equal(errored.error, 'Validation failed');
});

test('P1: Workbook (sheet) parser, cell formatting, sheetPaper, and Slides blank/elements/desktop layouts', () => {
  assert.equal(sheetColumnName(0), 'A');
  assert.equal(sheetColumnName(25), 'Z');
  assert.equal(sheetColumnName(26), 'AA');
  assert.equal(sheetColumnIndex('AA'), 26);
  assert.deepEqual(parseSheetCellAddress('C12'), { row: 11, col: 2 });
  assert.deepEqual(parseSheetRange('A1:C3'), { r1: 0, c1: 0, r2: 2, c2: 2 });

  assert.equal(formatSheetCellValue(0.256, '0.0%'), '25.6%');
  assert.equal(formatSheetCellValue(1234.5, '$#,##0.00'), '$1,234.50');
  assert.equal(formatSheetCellValue(42.8, '0'), '43');
  assert.equal(formatSheetCellValue(true), 'TRUE');

  const rawWorkbook = JSON.stringify({
    version: 1,
    title: 'Q4 Budget',
    sheets: [
      {
        name: 'Summary',
        freeze: { rows: 1, cols: 0 },
        columns: { A: 180, B: 120 },
        merges: ['A1:B1'],
        cells: {
          A1: { v: 'Q4 Budget', s: { bold: true, fill: '#EEF2FF' } },
          A2: 'Total',
          B2: { v: 1500, f: '=SUM(B3:B4)', s: { format: '$#,##0.00', align: 'right' } },
        },
      },
    ],
  });
  const wb = parseWorkbookDocument(rawWorkbook);
  assert.ok(wb);
  assert.equal(wb.title, 'Q4 Budget');
  assert.equal(wb.sheets.length, 1);
  // B2 is row=1, col=1 -> key "1,1"
  assert.equal(wb.sheets[0].cellMap['1,1'].formula, '=SUM(B3:B4)');
  assert.equal(wb.sheets[0].cellMap['1,1'].formatted, '$1,500.00');
  assert.equal(wb.sheets[0].merges.length, 1);
  assert.deepEqual(wb.sheets[0].merges[0], { r1: 0, c1: 0, r2: 0, c2: 1 });
  assert.equal(wb.sheets[0].rowCount >= 2, true);
  assert.equal(isSheetArtifactContent('sheet', []), true);
  assert.equal(isSheetArtifactContent('page', [{ path: 'workbook.json' }]), true);
  assert.ok(sheetPaper(rawWorkbook, false).includes('Q4 Budget'));

  // Slides blank + elements + desktop two-column (left/right) + desktop table (columns)
  const deck = parseSlidesDeck(JSON.stringify({
    aspect: '16:9',
    theme: 'dark',
    slides: [
      {
        layout: 'blank',
        boxes: { title: { x: 40, y: 40, w: 600, h: 80 } },
        elements: [
          { type: 'text', x: 60, y: 80, w: 500, h: 90, text: 'Freeform Hero', role: 'title' },
          { type: 'image', x: 620, y: 80, w: 560, h: 420, image: 'images/diagram.png' },
          { type: 'shape', x: 60, y: 200, w: 300, h: 100, shape: 'rect', fill: '#334155', text: 'Callout' },
        ],
      },
      {
        layout: 'two-column',
        heading: 'Comparison',
        left: { heading: 'Before', bullets: ['Manual'] },
        right: { heading: 'After', bullets: ['Automated'] },
      },
      {
        layout: 'table',
        heading: 'Metrics',
        columns: ['Metric', 'Value'],
        rows: [['Latency', '12ms']],
      },
    ],
  }));
  assert.ok(deck);
  assert.equal(deck.slides.length, 3);
  assert.equal(deck.slides[0].layout, 'blank');
  assert.equal(deck.slides[0].elements?.length, 3);
  assert.equal(deck.slides[0].boxes?.title.w, 600);
  assert.equal(deck.slides[1].columns.length, 2);
  assert.equal(deck.slides[1].columns[0].heading, 'Before');
  assert.deepEqual(deck.slides[2].headers, ['Metric', 'Value']);

  // LiveSessions artifacts.list preserves type: 'sheet'
  const wire = new LiveSessions('h1', 'Mac');
  const listReq = wire.listArtifacts();
  const listUpd = wire.receive({
    type: 'response',
    id: listReq.id,
    result: [{ id: 'a-sheet', title: 'Metrics', project: '/repo/app', type: 'sheet', version: 1, updatedAt: 1000 }],
  });
  assert.equal(listUpd?.artifacts?.[0]?.kind, 'sheet');
});

test('artifacts.list distinguishes synced and pending project files across host versions', () => {
  const wire = new LiveSessions('h1', 'Mac');
  const req = wire.listArtifacts();
  const hash = 'a'.repeat(64);
  const changed = { path: 'b.md', reason: 'changed', currentHash: hash };
  const unverified = { path: 'c.md', reason: 'unverified' };
  const update = wire.receive({
    type: 'response',
    id: req.id,
    result: [
      { id: 'a', title: 'A', project: '/p', version: 1, updatedAt: 10, projectFile: 'a.md' },
      { id: 'b', title: 'B', project: '/p', version: 2, updatedAt: 20, projectFile: null, projectFilePending: changed },
      { id: 'c', title: 'C', project: '/p', version: 3, updatedAt: 30, projectFile: null, projectFilePending: unverified },
      { id: 'd', title: 'D', project: '/p', version: 1, updatedAt: 40 },
    ],
  });
  const summaries = update.artifacts;
  assert.equal(summaries.length, 4);
  assert.equal(summaries[0].projectFile, 'a.md');
  assert.equal(summaries[0].projectFilePending, undefined);
  assert.equal(summaries[1].projectFile, undefined);
  assert.deepEqual(summaries[1].projectFilePending, changed);
  assert.equal(summaries[2].projectFilePending.reason, 'unverified');
  assert.equal(summaries[2].projectFilePending.currentHash, undefined);
  assert.equal(summaries[3].projectFilePending, undefined);
});

test('P1: bot_work_request permissionResult, multi-hunk diff, surface_access upload, carriedRefs, elicitation, and Swarm patches', () => {
  // 1. bot_work_request real permissionResult.kind
  const allowedWork = parseBotWorkRequestEntry({
    id: 'bwr-1',
    workSessionId: 'ws-1',
    workSessionTitle: 'Release',
    requestId: 'req-1',
    toolTitle: 'Run build',
    permissionResult: { kind: 'allow_once', at: 5000, device: { name: 'Phone' } },
  });
  assert.ok(allowedWork);
  assert.equal(allowedWork.permissionResult?.kind, 'answered');
  assert.equal(allowedWork.permissionResult?.permissionKind, 'allow_once');

  const rejectedWork = parseBotWorkRequestEntry({
    id: 'bwr-2',
    workSessionId: 'ws-1',
    workSessionTitle: 'Release',
    requestId: 'req-2',
    toolTitle: 'Delete DB',
    permissionResult: { kind: 'reject_always', at: 5001 },
  });
  assert.ok(rejectedWork);
  assert.equal(rejectedWork.permissionResult?.kind, 'answered');
  assert.equal(rejectedWork.permissionResult?.permissionKind, 'reject_always');

  // 2. carriedRefs preserves unsupported attachments directly in raw array
  const refs = parseCarriedContentRefs([
    { kind: 'unsupported', label: 'Figma frame' },
    { kind: 'link', uri: 'https://kettu.ai', name: 'Kettu' },
  ], 'h1/s1', 'entry-ref');
  assert.equal(refs.length, 2);
  assert.equal(refs[0].kind, 'unsupported');
  assert.equal(refs[0].label, 'Figma frame');
  assert.equal(refs[1].kind, 'link');

  // 3. Multi-hunk ToolContent.diff
  const wire = new LiveSessions('h1', 'Mac');
  const diffThread = openWireSession(
    wire,
    { id: 's-diff', agentId: 'claude-code', title: 'Diff', status: 'ready', createdAt: 1, updatedAt: 2 },
    [
      {
        id: 'tool-diff',
        kind: 'tool',
        tool: 'edit',
        status: 'completed',
        content: [
          {
            type: 'diff',
            path: 'src/app.ts',
            hunks: [
              { oldStart: 10, newStart: 10, oldText: 'const a = 1;', newText: 'const a = 2;' },
              { oldStart: 50, newStart: 50, oldText: 'return false;', newText: 'return true;' },
            ],
          },
        ],
      },
    ],
  );
  assert.ok(diffThread);
  const diffFile = diffThread.entries[0].tool?.diffs?.[0];
  assert.ok(diffFile);
  assert.equal(diffFile.added, 2);
  assert.equal(diffFile.removed, 2);
  assert.equal(diffFile.lines.filter(l => l.kind === 'add').length, 2);
  assert.equal(diffFile.lines.filter(l => l.kind === 'remove').length, 2);
  assert.equal(diffFile.lines.some(l => l.newLine === 50), true);
  assert.equal(diffFile.lines.some(l => l.oldLine === 50), true);

  // 4. surface_access passwords, browserTarget, browserUpload
  const uploadSurface = parseSurfaceAccessEntry({
    id: 'sa-1',
    kind: 'surface_access',
    surface: 'browser',
    targetId: 'tab-1',
    targetName: 'Upload page',
    passwords: true,
    browserTarget: true,
    browserUpload: {
      url: 'https://upload.example.com/files',
      files: [{ path: '/tmp/report.pdf', name: 'report.pdf', size: 2048 }],
    },
  });
  assert.ok(uploadSurface);
  assert.equal(uploadSurface.passwords, true);
  assert.equal(uploadSurface.browserTarget, true);
  assert.equal(uploadSurface.browserUpload?.url, 'https://upload.example.com/files');
  assert.equal(uploadSurface.browserUpload?.files[0].size, 2048);

  // 5. Swarm overview/quotaPaused/idle + session.update patch + badge summary non-clobbering
  const fullSwarm = parseSwarmSnapshotLite({
    id: 'sw-full',
    title: 'Parity Swarm',
    status: 'idle',
    overview: { goal: 'Ship parity', doneCount: 3, totalCount: 5 },
    members: [
      { name: 'worker-1', role: 'Parser', state: 'waiting', quotaPaused: true },
      { name: 'worker-2', role: 'UI', state: 'working' },
    ],
  });
  assert.ok(fullSwarm);
  assert.equal(fullSwarm.status, 'idle');
  assert.equal(fullSwarm.goal, 'Ship parity');
  assert.equal(fullSwarm.doneCount, 3);
  assert.equal(fullSwarm.totalCount, 5);
  assert.equal(fullSwarm.members[0].quotaPaused, true);

  const fromPatch = extractSwarmFromHostEvent(
    'session.patches',
    {
      batch: {
        sessionId: 's-sw',
        patches: [
          {
            op: 'session.update',
            changes: {
              swarm: {
                swarmId: 'sw-full',
                title: 'Parity Swarm',
                status: 'active',
                overview: { goal: 'Ship parity', doneCount: 4, totalCount: 5 },
                members: [{ name: 'worker-1', state: 'working', quotaPaused: true }],
              },
            },
          },
        ],
      },
    },
    's-sw',
  );
  assert.ok(fromPatch);
  assert.equal(fromPatch.overview.doneCount, 4);
  assert.equal(fromPatch.overview.totalCount, 5);
  assert.equal(fromPatch.members[0].quotaPaused, true);

  // Badge-only summary must not clobber full swarm snapshot with members
  openWireSession(
    wire,
    {
      id: 's-sw2',
      agentId: 'claude-code',
      title: 'Swarm',
      status: 'running',
      createdAt: 1,
      updatedAt: 2,
      swarm: {
        id: 'sw-2',
        title: 'Full',
        status: 'active',
        members: [{ name: 'w1', state: 'working' }],
      },
    },
    [],
  );
  const sessListReq = wire.listSessions();
  wire.receive({
    type: 'response',
    id: sessListReq.id,
    result: {
      sessions: [
        {
          id: 's-sw2',
          agentId: 'claude-code',
          title: 'Swarm',
          status: 'running',
          createdAt: 1,
          updatedAt: 2,
          swarm: { id: 'sw-2', title: 'Full', status: 'active' }, // badge-only, no members
        },
      ],
    },
  });
  assert.equal(sessionSwarmOf('h1/s-sw2')?.members.length, 1);

  // 6. Elicitation form with unsupported field still classifies as mcp_ask
  const elicReq = openRequestFromEntry({
    id: 'el-1',
    kind: 'elicitation',
    createdAt: 1,
    permission: {
      requestId: 'req-el',
      title: 'Custom MCP',
      toolKind: 'other',
      options: [{ optionId: 'deny', label: 'Decline', kind: 'reject_once' }],
      elicitation: {
        kind: 'form',
        server: 'Custom MCP',
        message: 'Fill out details',
        fields: [{ key: 'avatar', title: 'Avatar', kind: 'unsupported', required: true }],
      },
    },
  });
  assert.ok(elicReq);
  assert.equal(elicReq.kind, 'mcp_ask');
});
