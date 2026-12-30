// Tests for #2393 pending workflow version wire parsing, security diff, and WorkflowDetailPage review flow.
import assert from 'node:assert/strict';
import test from 'node:test';

import * as kit from '../../../yuyu_kit/src/main/ets/index.ts';
import { controls, load, textOn } from '../../../yuyu_kit/src/test/ets-page.mjs';
import { friendlyErrorWords } from '../main/ets/state/ErrorWords.ts';
import { HostCallError } from '../main/ets/state/HostSessions.ts';
import { LiveSessions } from '../main/ets/state/LiveSessions.ts';
import {
  parsePendingWorkflowRead,
  parsePendingWorkflowVersion,
  parseWorkflowEntry,
  parseWorkflowFile,
  parseWorkflowList,
} from '../main/ets/state/WorkflowProtocol.ts';
import { workflowParts } from './workflow-parts.mjs';

const parts = workflowParts();
const marketStrings = load('theme/MarketplaceStrings.ets', parts);
const { WorkflowDetailPage } = load('pages/WorkflowDetailPage.ets', {
  ...parts,
  ...marketStrings,
  friendlyErrorWords,
});

const HASH_V1 = '1'.repeat(64);
const HASH_V2 = '2'.repeat(64);
const HASH_V3 = '3'.repeat(64);

const settle = async () => {
  for (let i = 0; i < 6; i++) await Promise.resolve();
};

function sampleWorkflowRaw(version = 'v1') {
  if (version === 'v2') {
    return {
      format: 2,
      name: 'Release Flow',
      description: 'Ship with extra checks',
      locales: {},
      sendBackLimit: 3,
      steps: [
        {
          id: 'plan',
          name: 'Plan',
          prompt: 'Draft the updated release plan with rollback steps',
          by: 'agent',
          handIn: 'document',
          outcomes: [{ name: 'Done', to: ['deploy'] }],
          youReview: false,
          reviewOf: [],
          tools: { mcp: ['kettu', 'github'], skills: ['kettu-workflows', 'release-check'] },
        },
        {
          id: 'deploy',
          name: 'Deploy',
          prompt: 'Run the release deploy pipeline',
          by: 'agent',
          handIn: 'note',
          outcomes: [{ name: 'Shipped', to: [], end: 'done' }],
          youReview: false,
          reviewOf: [],
          tools: { mcp: ['deploy-mcp'], skills: [] },
          host: 'build-box',
        },
      ],
    };
  }
  return {
    format: 2,
    name: 'Release Flow',
    description: 'Ship safely',
    locales: {},
    sendBackLimit: 3,
    steps: [
      {
        id: 'plan',
        name: 'Plan',
        prompt: 'Draft the release plan',
        by: 'agent',
        handIn: 'document',
        outcomes: [{ name: 'Done', to: [], end: 'done' }],
        youReview: true,
        reviewOf: [],
        tools: { mcp: ['kettu'], skills: ['kettu-workflows'] },
      },
    ],
  };
}

function sampleEntryRaw(overrides = {}) {
  return {
    id: 'release-flow',
    source: 'community',
    name: 'Release Flow',
    workflow: sampleWorkflowRaw('v1'),
    problems: [],
    approval: 'approved',
    hash: HASH_V1,
    origin: { kind: 'community', listingId: 'l1', version: '1.0.0', handle: 'team', slug: 'release' },
    file: '/repo/workflows/release.yaml',
    enabled: true,
    pins: { plan: { agentId: 'codex', model: null, effort: null }, stale: { agentId: 'claude', model: null, effort: null } },
    ...overrides,
  };
}

function samplePendingReadRaw(overrides = {}) {
  return {
    hash: HASH_V2,
    version: '1.1.0',
    at: 1735500000000,
    edited: false,
    keepable: false,
    text: 'name: Release Flow\nversion: 1.1.0\nsteps:\n  - id: plan\n  - id: deploy\n',
    workflow: sampleWorkflowRaw('v2'),
    problems: [],
    ...overrides,
  };
}

function sampleFileRaw({ entryOverrides = {}, pendingRead = samplePendingReadRaw(), text = 'name: Release Flow\nversion: 1.0.0\nsteps:\n  - id: plan\n' } = {}) {
  const pendingMeta = pendingRead
    ? {
      hash: pendingRead.hash,
      version: pendingRead.version,
      at: pendingRead.at,
      edited: pendingRead.edited,
      keepable: pendingRead.keepable,
    }
    : undefined;
  return {
    entry: sampleEntryRaw({ pending: pendingMeta, ...entryOverrides }),
    text,
    ...(pendingRead !== undefined ? { pending: pendingRead } : {}),
  };
}

function openDetailPage(t, { file, extraReads = [], onApprove, online = true, lang = 'en' }) {
  try {
    t.mock.timers.enable({ apis: ['setTimeout'] });
  } catch (err) {
    if (err?.code !== 'ERR_INVALID_STATE') throw err;
  }
  const approvedCalls = [];
  const toasts = [];
  const reads = [];
  const queue = [file, ...extraReads];
  let currentEntry = file?.entry;
  let connected = online;

  const store = {
    hosts: [{ id: 'h1', version: '0.2.19', signal: 'connected' }],
    isHostConnected: () => connected,
    hostById: () => store.hosts[0],
    workflowFor: () => currentEntry,
    readWorkflowFile: async (hostId, workflowId) => {
      reads.push([hostId, workflowId]);
      const next = queue.length > 1 ? queue.shift() : queue[0];
      if (next instanceof Error) throw next;
      if (next?.entry) currentEntry = next.entry;
      return next;
    },
    approveWorkflow: async (hostId, workflowId, hash) => {
      approvedCalls.push({ hostId, workflowId, hash });
      if (onApprove) {
        const res = await onApprove({ hostId, workflowId, hash });
        if (res) currentEntry = res;
        return res;
      }
      const nextEntry = {
        ...currentEntry,
        approval: 'approved',
        hash,
        workflow: file?.pending?.workflow ?? currentEntry.workflow,
        pending: undefined,
      };
      currentEntry = nextEntry;
      return nextEntry;
    },
    refreshWorkflows: async () => {},
    showToast: (title, detail, action, icon) => {
      toasts.push({ title, detail, action, icon });
    },
    agentDisplayName: (_h, id) => id,
    modelLineFor: (_h, _a, m) => m,
    formatEffortChoiceLabel: () => null,
  };

  const page = Object.assign(new WorkflowDetailPage.struct(), {
    hostId: 'h1',
    workflowId: 'release-flow',
    store,
    palette: {},
    lang,
    onBack: () => {},
  });
  return {
    page,
    store,
    reads,
    approvedCalls,
    toasts,
    setOnline: (value) => { connected = value; },
    setLiveEntry: (entry) => { currentEntry = entry; },
    advancePause: () => t.mock.timers.tick(kit.OPEN_PAUSE_MS + 50),
  };
}

test('wire codec parses workflows.list/read/approve/keepMine/undoApprove and tolerates older hosts or bad pending', () => {
  const wire = new LiveSessions('h1');

  // 1. keepMine & undoApprove wire payloads and responses
  const keepReq = wire.keepMyWorkflow('release-flow', HASH_V2);
  assert.equal(keepReq.method, 'workflows.keepMine');
  assert.deepEqual(keepReq.params, { workflowId: 'release-flow', hash: HASH_V2 });

  const undoReq = wire.undoWorkflowApprove('release-flow', 'copy-42');
  assert.equal(undoReq.method, 'workflows.undoApprove');
  assert.deepEqual(undoReq.params, { workflowId: 'release-flow', copyId: 'copy-42' });

  const approveReq = wire.approveWorkflow('release-flow', HASH_V2);
  const approveUpdate = wire.receive({
    type: 'response',
    id: approveReq.id,
    ok: true,
    result: sampleEntryRaw({ hash: HASH_V2, replacedCopy: 'copy-42' }),
  });
  assert.equal(approveUpdate.workflowEntry?.hash, HASH_V2);
  assert.equal(approveUpdate.workflowEntry?.replacedCopy, 'copy-42');

  const keepUpdate = wire.receive({
    type: 'response',
    id: keepReq.id,
    ok: true,
    result: sampleEntryRaw({ hash: HASH_V1 }),
  });
  assert.equal(keepUpdate.workflowEntry?.pending, undefined);

  const undoUpdate = wire.receive({
    type: 'response',
    id: undoReq.id,
    ok: true,
    result: sampleEntryRaw({ hash: HASH_V1, edited: true }),
  });
  assert.equal(undoUpdate.workflowEntry?.edited, true);

  // 2. Older hosts without pending/keepable/edited and malformed pending values do not break the list or read.
  const unreadable = [];
  const list = parseWorkflowList([
    sampleEntryRaw(), // older host without pending/edited
    sampleEntryRaw({ id: 'bad-pending-str', pending: 'corrupt' }),
    sampleEntryRaw({ id: 'bad-pending-bool', pending: { hash: HASH_V2, keepable: 'yes', edited: 1 } }),
    sampleEntryRaw({ id: 'bad-pending-at', pending: { hash: HASH_V2, at: Number.NaN } }),
    sampleEntryRaw({ id: 'good-pending', pending: { hash: HASH_V2, version: '2.0.0', edited: true, keepable: true } }),
  ], 'h1', unreadable);
  assert.equal(unreadable.length, 0);
  assert.equal(list.length, 5);
  assert.equal(list[0].pending, undefined);
  assert.equal(list[1].pending, undefined);
  assert.equal(list[2].pending, undefined);
  assert.equal(list[3].pending, undefined);
  assert.equal(list[4].pending?.hash, HASH_V2);
  assert.equal(list[4].pending?.keepable, true);
  assert.equal(list[4].pending?.edited, true);

  // 3. Corrupted pending.workflow or pending.problems sets unreadablePayload so approval is strictly blocked.
  const badWfPending = parsePendingWorkflowRead({
    hash: HASH_V2,
    text: 'name: broken',
    workflow: { broken: true },
    problems: [],
  });
  assert.equal(badWfPending?.unreadablePayload, true);
  assert.equal(kit.pendingReadIsApprovable(badWfPending), false);

  const badProbPending = parsePendingWorkflowRead({
    hash: HASH_V2,
    text: 'name: ok',
    workflow: sampleWorkflowRaw('v2'),
    problems: [{ at: 123, message: null }],
  });
  assert.equal(badProbPending?.unreadablePayload, true);
  assert.equal(kit.pendingReadIsApprovable(badProbPending), false);

  assert.equal(parsePendingWorkflowVersion({ hash: '' }), undefined);
  const olderFile = parseWorkflowFile({ entry: sampleEntryRaw(), text: 'name: old' }, 'h1');
  assert.equal(olderFile?.pending, undefined);
  assert.equal(olderFile?.entry.id, 'release-flow');
});

test('approved workflow with pending version: banner only compares and approval sends pending hash (not active hash)', async (t) => {
  const parsedFile = parseWorkflowFile(sampleFileRaw(), 'h1');
  assert.ok(parsedFile?.pending);
  const app = openDetailPage(t, { file: parsedFile });
  await app.page.loadFile();

  // Top banner shows title + Compare new version and NEVER offers a direct Approve button.
  const detailText = String(textOn(app.page));
  assert.match(detailText, /Version 1\.1\.0 is waiting for your approval/);
  const detailButtons = controls(app.page).map((c) => c.label);
  assert.ok(detailButtons.some((l) => l.includes('Compare new version')));
  assert.ok(!detailButtons.some((l) => l.includes('Approve')));

  // Open comparison modal: newly opened buttons pause briefly (anti-misclick).
  controls(app.page).find((c) => c.label.includes('Compare new version')).press();
  assert.equal(app.page.showFileModal, true);
  assert.equal(app.page.modalMode, 'version');
  assert.equal(app.page.answersWait, true);

  // Structured summary, branded tools (no raw 'kettu'), prompt changed, review gate removed, remote host, steps, line diff.
  const modalText = String(textOn(app.page));
  assert.match(modalText, /In use · 1\.0\.0 → New version · 1\.1\.0/);
  assert.match(modalText, /\+1 added · 1 modified/);
  assert.match(modalText, /Prompts changed/);
  assert.match(modalText, /A confirmation or review step was removed/);
  assert.match(modalText, /A step runs on a different computer/);
  assert.match(modalText, /No steps wait for your confirmation/);
  assert.match(modalText, /deploy-mcp/);
  assert.match(modalText, /github/);
  assert.match(modalText, /release-check/);
  assert.match(modalText, /Runs on build-box/);
  assert.match(modalText, /Draft the updated release plan with rollback steps/);
  assert.doesNotMatch(modalText, /\bkettu\b|kettu-workflows/);

  // During anti-misclick pause, Approve new version is disabled and direct handler call is dropped.
  assert.ok(!controls(app.page).some((c) => c.label.includes('Approve new version')));
  await app.page.handleApproveVersion();
  assert.equal(app.approvedCalls.length, 0);

  // Switch to Full new file tab and verify raw pending text is shown.
  controls(app.page).find((c) => c.label === 'Full new file').press();
  assert.match(String(textOn(app.page)), /version: 1\.1\.0/);

  // After pause ends, approving sends the NEW version's hash (HASH_V2), NOT the current active hash (HASH_V1).
  app.advancePause();
  assert.equal(app.page.answersWait, false);
  controls(app.page).find((c) => c.label.includes('Approve new version')).press();
  await settle();

  assert.equal(app.approvedCalls.length, 1);
  assert.equal(app.approvedCalls[0].hash, HASH_V2);
  assert.notEqual(app.approvedCalls[0].hash, HASH_V1);
  assert.equal(app.page.showFileModal, false);
  assert.equal(app.toasts.length, 1);
  assert.match(app.toasts[0].title, /Approved the new version of Release Flow/);
  app.page.aboutToDisappear();
});

test('conflict while reviewing reloads the latest pending version, prompts to review again, and never auto-resends', async (t) => {
  const v2File = parseWorkflowFile(sampleFileRaw(), 'h1');
  const v3Pending = samplePendingReadRaw({
    hash: HASH_V3,
    version: '1.2.0',
    text: 'name: Release Flow\nversion: 1.2.0\nsteps:\n  - id: plan\n',
  });
  const v3File = parseWorkflowFile(sampleFileRaw({ pendingRead: v3Pending }), 'h1');

  let attempts = 0;
  const app = openDetailPage(t, {
    file: v2File,
    extraReads: [v3File],
    onApprove: async ({ hash }) => {
      attempts++;
      if (attempts === 1) {
        assert.equal(hash, HASH_V2);
        throw new HostCallError('conflict', 'Workflow changed on computer');
      }
      return {
        ...v3File.entry,
        approval: 'approved',
        hash,
        workflow: v3File.pending.workflow,
        pending: undefined,
      };
    },
  });

  await app.page.loadFile();
  controls(app.page).find((c) => c.label.includes('Compare new version')).press();
  app.advancePause();

  // First approve gets conflict -> stays open, reloads v3, shows conflict notice, re-arms pause, NEVER auto-resends!
  controls(app.page).find((c) => c.label.includes('Approve new version')).press();
  await settle();

  assert.equal(app.approvedCalls.length, 1);
  assert.equal(app.reads.length, 2);
  assert.equal(app.page.showFileModal, true);
  assert.equal(app.page.answersWait, true);
  const afterConflict = String(textOn(app.page));
  assert.match(afterConflict, /changed while you were reviewing/i);
  assert.match(afterConflict, /New version · 1\.2\.0/);

  // Only after the new pause finishes and the user explicitly taps again does HASH_V3 get sent.
  app.advancePause();
  controls(app.page).find((c) => c.label.includes('Approve new version')).press();
  await settle();
  assert.equal(app.approvedCalls.length, 2);
  assert.equal(app.approvedCalls[1].hash, HASH_V3);
  assert.equal(app.page.showFileModal, false);
  app.page.aboutToDisappear();
});

test('edited omitted + keepable false shows mayReplaceEdits warning; edited + keepable omits Keep mine/Undo on HarmonyOS without misleading undo copy', async (t) => {
  // Case A: edited omitted, keepable false
  const omittedFile = parseWorkflowFile(sampleFileRaw({
    pendingRead: samplePendingReadRaw({ edited: undefined, keepable: false }),
  }), 'h1');
  const appA = openDetailPage(t, { file: omittedFile });
  await appA.page.loadFile();
  controls(appA.page).find((c) => c.label.includes('Compare new version')).press();
  const textA = String(textOn(appA.page));
  assert.match(textA, /If you edited this workflow, approving replaces your changes\./);
  assert.doesNotMatch(textA, /Keep mine/);
  assert.doesNotMatch(textA, /you can undo/i);
  appA.page.aboutToDisappear();

  // Case B: edited true, keepable true (choosesVersion)
  const editedFile = parseWorkflowFile(sampleFileRaw({
    entryOverrides: { edited: true },
    pendingRead: samplePendingReadRaw({ edited: true, keepable: true }),
  }), 'h1');
  assert.equal(kit.pendingReadChoosesVersion(editedFile.pending), true);
  const appB = openDetailPage(t, { file: editedFile });
  await appB.page.loadFile();
  assert.match(String(textOn(appB.page)), /You edited this workflow, and its source has a new version/);
  controls(appB.page).find((c) => c.label.includes('Compare new version')).press();
  appB.advancePause();
  const textB = String(textOn(appB.page));
  assert.match(textB, /Your version → New version · 1\.1\.0/);
  assert.match(textB, /Use the new version/);
  // Because HarmonyOS omits Keep mine and Undo until AppStore.ets is updated, it warns honestly instead of promising Undo.
  assert.match(textB, /You edited this workflow\. Approving replaces your changes\./);
  assert.doesNotMatch(textB, /Keep mine/);
  assert.doesNotMatch(textB, /you can undo/i);
  appB.page.aboutToDisappear();
});

test('unreadable or problematic pending version lists problems and blocks approval; offline disables approval', async (t) => {
  // 1. Pending with problems
  const problemFile = parseWorkflowFile(sampleFileRaw({
    pendingRead: samplePendingReadRaw({
      workflow: null,
      problems: [{ at: 'steps[0]', message: 'Unknown outcome target' }],
    }),
  }), 'h1');
  const appProb = openDetailPage(t, { file: problemFile });
  await appProb.page.loadFile();
  controls(appProb.page).find((c) => c.label.includes('Compare new version')).press();
  appProb.advancePause();
  const probText = String(textOn(appProb.page));
  assert.match(probText, /steps\[0\]: Unknown outcome target/);
  assert.match(probText, /The new version can’t be read/);
  assert.ok(!controls(appProb.page).some((c) => c.label.includes('Approve new version')));
  await appProb.page.handleApproveVersion();
  assert.equal(appProb.approvedCalls.length, 0);
  appProb.page.aboutToDisappear();

  // 2. Offline disables approve button even when valid pending is loaded
  const validFile = parseWorkflowFile(sampleFileRaw(), 'h1');
  const appOff = openDetailPage(t, { file: validFile });
  await appOff.page.loadFile();
  controls(appOff.page).find((c) => c.label.includes('Compare new version')).press();
  appOff.advancePause();
  appOff.setOnline(false);
  assert.ok(!controls(appOff.page).some((c) => c.label.includes('Approve new version')));
  await appOff.page.handleApproveVersion();
  assert.equal(appOff.approvedCalls.length, 0);
  appOff.page.aboutToDisappear();
});

test('unapproved current workflow with a pending update keeps current hash and pending hash strictly separate', async (t) => {
  const bothFile = parseWorkflowFile(sampleFileRaw({
    entryOverrides: { approval: 'pending', hash: HASH_V1 },
    pendingRead: samplePendingReadRaw({ hash: HASH_V2 }),
  }), 'h1');
  const app = openDetailPage(t, {
    file: bothFile,
    onApprove: async ({ hash }) => {
      if (hash === HASH_V1) {
        return {
          ...bothFile.entry,
          approval: 'approved',
          hash: HASH_V1,
          pending: bothFile.entry.pending,
        };
      }
      return {
        ...bothFile.entry,
        approval: 'approved',
        hash: HASH_V2,
        workflow: bothFile.pending.workflow,
        pending: undefined,
      };
    },
  });
  await app.page.loadFile();

  // Approving from the main detail bar approves ONLY the current version (HASH_V1), keeping the pending update staged.
  const approveCurrentBtn = controls(app.page).find((c) => c.label === 'check Approve');
  assert.ok(approveCurrentBtn, 'expected current version Approve button on bottom bar');
  approveCurrentBtn.press();
  await settle();
  assert.equal(app.approvedCalls.length, 1);
  assert.equal(app.approvedCalls[0].hash, HASH_V1);

  // Pending banner is still visible, and opening Compare -> Approve new version sends HASH_V2!
  controls(app.page).find((c) => c.label.includes('Compare new version')).press();
  app.advancePause();
  controls(app.page).find((c) => c.label.includes('Approve new version')).press();
  await settle();
  assert.equal(app.approvedCalls.length, 2);
  assert.equal(app.approvedCalls[1].hash, HASH_V2);
  app.page.aboutToDisappear();
});

test('older host without pending shows no pending banner and preserves existing workflow detail behavior', async (t) => {
  const legacyFile = parseWorkflowFile({
    entry: sampleEntryRaw({ pending: undefined }),
    text: 'name: Release Flow\n',
  }, 'h1');
  const app = openDetailPage(t, { file: legacyFile });
  await app.page.loadFile();
  const shown = String(textOn(app.page));
  assert.doesNotMatch(shown, /Compare new version/);
  assert.doesNotMatch(shown, /waiting for your approval/);
  assert.ok(controls(app.page).some((c) => c.label.includes('View YAML')));
  app.page.aboutToDisappear();
});

test('live store pending hash update before tapping approve blocks stale send, reloads, and re-pauses', async (t) => {
  const v2File = parseWorkflowFile(sampleFileRaw(), 'h1');
  const v3Pending = samplePendingReadRaw({
    hash: HASH_V3,
    version: '1.3.0',
    text: 'name: Release Flow\nversion: 1.3.0\nsteps:\n  - id: plan\n',
  });
  const v3File = parseWorkflowFile(sampleFileRaw({ pendingRead: v3Pending }), 'h1');
  const app = openDetailPage(t, { file: v2File, extraReads: [v3File] });
  await app.page.loadFile();

  controls(app.page).find((c) => c.label.includes('Compare new version')).press();
  app.advancePause();

  // Another device/refresh updated the live store entry to v3 before the user tapped Approve.
  app.setLiveEntry(v3File.entry);
  controls(app.page).find((c) => c.label.includes('Approve new version')).press();
  await settle();

  assert.equal(app.approvedCalls.length, 0);
  assert.equal(app.reads.length, 2);
  assert.equal(app.page.showFileModal, true);
  assert.equal(app.page.answersWait, true);
  assert.match(String(textOn(app.page)), /New version · 1\.3\.0/);
  app.page.aboutToDisappear();
});

test('Chinese copy matches desktop workflow.version wording', async (t) => {
  const zhFile = parseWorkflowFile(sampleFileRaw({
    pendingRead: samplePendingReadRaw({ edited: undefined, keepable: false }),
  }), 'h1');
  const app = openDetailPage(t, { file: zhFile, lang: 'zh-CN' });
  await app.page.loadFile();

  const bannerText = String(textOn(app.page));
  assert.match(bannerText, /1\.1\.0 等你批准/);
  assert.match(bannerText, /对比新版本/);

  controls(app.page).find((c) => c.label.includes('对比新版本')).press();
  app.advancePause();
  const modalText = String(textOn(app.page));
  assert.match(modalText, /在用 · 1\.0\.0 → 新版本 · 1\.1\.0/);
  assert.match(modalText, /提示词改了/);
  assert.match(modalText, /如果你改过这个工作流，批准会替换你的修改。/);
  assert.match(modalText, /稍后/);
  assert.match(modalText, /批准新版本/);

  controls(app.page).find((c) => c.label.includes('批准新版本')).press();
  await settle();
  assert.equal(app.toasts.length, 1);
  assert.equal(app.toasts[0].title, '已批准「Release Flow」的新版本');
  app.page.aboutToDisappear();
});
