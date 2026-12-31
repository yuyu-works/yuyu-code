import test from 'node:test';
import assert from 'node:assert/strict';
import * as kit from '@yuyu/kit';
import { all, controls, load, mountedComponent, open, textNodes, textOn } from '../../../yuyu_kit/src/test/ets-page.mjs';
import { BackSteps } from '../main/ets/state/BackSteps.ts';
import { attachmentsReady } from '../main/ets/state/AttachmentDraft.ts';
import { HostCallError, HostRequestNotStarted } from '../main/ets/state/HostSessions.ts';
import { rpcFailureWords } from '../main/ets/yuyu/YuyuServerCopy.ts';
import { newSessionCommands } from '../main/ets/state/ComposerInput.ts';
import { YuyuNewSessionPosition } from '../main/ets/yuyu/parity/YuyuNewSessionPosition.ts';
import { homeWords } from '../main/ets/yuyu/parity/YuyuHomeText.ts';
import { libraryWords } from '../main/ets/yuyu/parity/YuyuLibraryText.ts';
import * as roles from '../main/ets/state/SessionRoles.ts';
import { yuyuAgentText } from '../main/ets/yuyu/YuyuAgentText.ts';
import { roleText } from '../main/ets/yuyu/YuyuRoleText.ts';
import { personalAgentCopy } from '../main/ets/yuyu/YuyuPersonalAgentText.ts';
import * as modelMenuText from '../main/ets/yuyu/YuyuModelMenuText.ts';
import * as sessionText from '../main/ets/yuyu/YuyuSessionText.ts';
import { openApp } from './app-store.mjs';

const tick = () => new Promise(resolve => setImmediate(resolve));
const shared = {
  toastFailure: promise => promise,
  TextAreaController: class { caretPosition() {} },
  Scroller: class {
    offset = { xOffset: 0, yOffset: 0 };
    currentOffset() { return this.offset; }
  },
  ...kit, yuyuAgentText, ...modelMenuText, ...sessionText, ...roles, homeWords, libraryWords, YuyuNewSessionPosition, roleText, personalAgentCopy, attachmentsReady, newSessionCommands, ATTACHMENT_COUNT: 20,
  $r: id => id, LengthMetrics: { vp: n => n }, animateTo: (_, fn) => fn(), agentMarkMedia: () => null,
  supportsVoiceInput: () => true, VOLCENGINE_SELECTED: 'cloud',
};
for (const name of ['Metrics', 'Typography', 'Strings', 'HomeNewSessionStrings', 'SessionStrings',
  'ProjectStrings', 'ProvidersThemesStrings', 'RoutineStrings', 'WorkflowStrings']) {
  Object.assign(shared, load('theme/' + name + '.ets', shared));
}

function components(parity, availableRoles) {
  const backSteps = new BackSteps();
  const parts = { ...shared, backSteps, IOS_PARITY_UI: parity, HostCallError, rpcFailureWords,
    RolesProtocol: class { async list() { return availableRoles; } },
    ...(() => {
      const { resolveNewWorktree, resolveTaskWorktree } = load('components/WorktreeSheet.ets', shared);
      return { resolveNewWorktree, resolveTaskWorktree };
    })() };
  for (const name of ['BackStep', 'Scrim', 'GlassParts', 'ComputerPicker', 'NewSessionBlocks',
    'WorkflowSheet', 'StepPickSheet', 'ModeMenuCard', 'NewSessionComposer']) {
    Object.assign(parts, load('components/' + name + '.ets', parts));
  }
  Object.assign(parts, load('yuyu/parity/YuyuNewSessionPage.ets', parts));
  return { ...parts, ...load('pages/NewSessionPage.ets', parts) };
}

const steps = [{ id: 'write', name: 'Write draft', reviewOf: [] }];
const workflow = { hostId: 'h1', id: 'build', name: 'Build notes', approval: 'approved', problems: [], pins: {},
  workflow: { name: 'Build notes', description: '', steps } };
const mode = { id: 'mode', category: 'mode', value: 'plan', choices: [{ value: 'plan', name: 'Plan' }] };

async function route({ parity = kit.IOS_PARITY_UI, workflows = [workflow], language = 'en', disk = new Map(), availableRoles } = {}) {
  const parts = components(parity, availableRoles);
  const account = { sessionGeneration: 1, state: { status: 'signedOut' } };
  const lock = { lockCount: 0, isLocked: false };
  const { store } = openApp(disk, {
    accountSession: account, securityLock: lock, HostRequestNotStarted,
    LiveHost: { pairingKey: id => id + '/first' },
    loadStoredStringPref: (key, fallback) => disk.get(key) ?? fallback,
    writeAppearancePref: (key, value) => disk.set(key, value),
  });
  const agents = [{ id: 'pi', name: 'Pi' }, { id: 'codex', name: 'Codex' }];
  const projects = [{ path: '/a', name: 'Atlas', isRepository: true }, { path: '/b', name: 'Brook' }];
  const events = [];
  Object.assign(store, {
    sessions: [{ id: 'h1/s', hostName: 'Mac', projectName: 'Atlas', title: 'Previous work', updatedAt: 100,
      agentId: 'pi', agentName: 'Pi', pendingRequestCount: 0 }],
    artifacts: [{ id: 'report', title: 'Report', version: 3, hostId: 'h1', project: 'Atlas', updatedAt: 100 }],
    workflowsLoadedByHost: { h1: true }, workflows, hostAgentsByHost: { h1: agents },
    hostSettingsByHost: { h1: { general: {}, disabledAgents: [] } },
    hostRichAgentsByHost: { h1: agents.map(agent => ({ ...agent, available: true, enabled: true, installed: true,
      installMethods: [], account: { id: agent.id + '-login', signedIn: true } })) },
    availableAgents: async () => agents, listProjects: async () => projects,
    fetchGitBranches: async () => ({ branches: [], remoteBranches: [], remotes: [] }),
    refreshWorkflows() {}, refreshHostModelProviders() {}, refreshAgentOptions: async () => true, refreshPluginRefs() {},
    shouldShowStarPrompt: () => false,
  });
  const props = {
    roleDraft: { owner: store.workflowOwner(), revision: store.newDraftRevision },
    store, hosts: store.hosts, strings: parts.stringsFor(language), palette: {}, initialHostId: 'h1', initialProjectPath: '/a',
    getUIContext: () => ({ getHostContext() {}, getFocusController: () => ({ clearFocus() {} }) }),
    loadRoles() {}, prepare() {}, refreshGitSummary() {}, discardCurrentPrepared() {}, defaultAgentIdFor: () => 'pi',
    effectiveConfig: () => [mode], hasNoModelSources: () => false,
    onBack: () => events.push('back'), onOpenSession: id => events.push(id), onOpenArtifact: item => events.push(item.id),
    onOpenArtifactsTab: () => events.push('library'), onAddComputer: () => events.push('pair'),
    onOpenManageAgents: id => events.push(['agents', id]), onOpenWorkflowLibrary: id => events.push(['workflows', id]),
    onOpenWorktreeSettings: (...args) => events.push(args), onResumeShare: id => events.push(id),
  };
  if (availableRoles) delete props.loadRoles;
  let page = open(parts.NewSessionPage, props);
  await tick();
  async function rebuild(initial = props) {
    page.aboutToDisappear();
    page.build = () => {};
    textOn(page);
    page = open(parts.NewSessionPage, initial);
    textOn(page);
    await tick();
    textOn(page);
    await tick();
    return page;
  }
  function press(pattern) {
    const items = controls(page);
    const button = items.findLast(item => pattern.test(item.label));
    assert.ok(button, String(pattern) + ' missing from ' + JSON.stringify(items.map(item => item.label)));
    button.press();
    textOn(page);
  }
  function back() {
    assert.equal(parts.backSteps.back(), true);
    textOn(page);
  }
  return { page, store, parts, events, press, back, rebuild, props, account, lock, disk };
}

function captureStarts(store, reply) {
  const requests = [];
  store.clients.get('h1').call = async (req, upload, current, mode) => {
    if (req.method === 'sessions.list') return { sessions: [] };
    requests.push(req);
    return reply(req, current, mode);
  };
  return requests;
}

test('a late receipt preserves what was typed in the replacement editor', async () => {
  const { page, store, rebuild } = await route();
  const reply = Promise.withResolvers();
  captureStarts(store, () => reply.promise);
  page.editPrompt('First');
  const sending = page.start();
  const back = await rebuild();
  back.editPrompt('Second');
  reply.resolve({ summary: { id: 'done' } });
  await sending;
  await tick();
  assert.equal(back.prompt, 'Second');
  assert.equal(store.newSessionText(), 'Second');
  assert.equal(back.starting, false);
});

test('a refused or unsent session start can be retried without asking for a receipt', async () => {
  for (const error of [new Error('offline'), new HostCallError('denied', 'No'), new HostRequestNotStarted('locked')]) {
    const { page, store } = await route();
    let fail = true;
    const calls = captureStarts(store, async () => {
      if (fail) throw error;
      return { summary: { id: 'new' } };
    });
    page.editPrompt('Retry');
    await page.start();
    assert.equal(page.failed, true);
    assert.equal(store.newSessionText(), 'Retry');
    fail = false;
    await page.start();
    assert.deepEqual(calls.map(r => r.method), ['sessions.create', 'sessions.create']);
    assert.equal(store.newSessionText(), '');
  }
});

test('the disabled layout keeps the segmented header, blocks and one editor without the parity page', async () => {
  const { page } = await route({ parity: false });
  for (const name of ['YuyuSegmented', 'NewSessionCompactHero', 'NewSessionComputerBlock', 'NewSessionProjectBlock',
    'NewSessionAgentBlock', 'NewSessionComposer', 'ComposerMenuLayer', 'TextArea']) {
    assert.equal(all(page, name).length, 1, name);
  }
  assert.equal(all(page, 'YuyuNewSessionPage').length, 0);
});

test('recent work wraps the relative time separately and reserves room for View all', async () => {
  const { page } = await route();
  const labels = textNodes(page).map(node => node.text);
  for (const title of ['Previous work', 'Report']) {
    const position = labels.indexOf(title);
    assert.ok(position >= 0);
    assert.match(labels[position + 1], /^Atlas/);
    assert.equal(labels[position + 2], shared.formatRelativeTimestamp(100, 'en'));
  }
  const link = all(page, 'Row').find(row => row.accessibilityText?.[0] === 'View all');
  assert.ok(link?.onClick);
  assert.equal(link.width[0], '44%');
});

test('the default opening keeps recent sessions, individual artifacts, the library and incoming shares', async () => {
  const { page, events, press } = await route();
  page.inbox = [{ payload: { id: 'shared', items: [{ title: 'Incoming' }] } }];
  assert.equal(all(page, 'NewSessionAgentBlock').length, 0);
  assert.equal(all(page, 'NewSessionComposer').length, 1);
  assert.ok(textOn(page).includes(page.greeting()));
  press(/Previous work/);
  press(/Report/);
  press(/View all/);
  press(/Incoming/);
  press(/^back$/);
  assert.deepEqual(events, ['h1/s', 'report', 'library', 'shared', 'back']);
});

test('all context chips open the original pickers and system back closes those first', async () => {
  const { page, parts, press, back, events } = await route();
  all(page, 'TextArea')[0].onChange[0]('Unsent');
  assert.doesNotMatch(textOn(page), /Previous work|Report/);
  press(/^history$/);
  assert.match(textOn(page), /Previous work.*Report/);
  for (const [button, name] of [
    [/computer Mac/, 'NewSessionComputerSheet'], [/folder Atlas/, 'NewSessionProjectSheet'],
    [/branch Local/, 'NewSessionWorktreeBlockSheet'], [/^Pi /, 'NewSessionAgentSheet'], [/^flowchart$/, 'WorkflowSheet'],
  ]) {
    press(button);
    assert.equal(all(page, name).length, 1, name);
    back();
    assert.equal(all(page, name).length, 0, name);
    assert.equal(mountedComponent(page, parts.NewSessionComposer).text, 'Unsent');
    if (page.modeTab === 'session') assert.match(textOn(page), /Previous work/);
    assert.deepEqual(events, []);
  }
  back();
  assert.deepEqual(events, ['back']);
});

test('project search, open folder, import, working tree settings and agent management stay reachable', async () => {
  const { page, press, events } = await route();
  press(/folder Atlas/);
  assert.match(textOn(page), /No project/);
  const query = all(page, 'TextInput')[0].onChange[0];
  query('Brook');
  assert.match(textOn(page), /Brook/);
  query('');
  press(/Open a folder/);
  assert.equal(page.browsingFolders, true);
  page.browsingFolders = false;
  press(/folder Atlas/);
  press(/Import sessions/);
  assert.equal(all(page, 'ImportSessionsSheet').length, 1);
  page.showImportSheet = false;
  press(/branch Local/);
  press(/Worktree settings/);
  press(/^Pi /);
  press(/Manage agents/);
  assert.deepEqual(events, [['h1', '/a', 'Atlas'], ['agents', 'h1']]);
});

test('a workflow can be picked, paced, assigned and cleared in the shared sheets', async () => {
  const { page, press, back, store } = await route();
  press(/^flowchart$/);
  press(/Build notes/);
  assert.equal(store.projectWorkflow('h1', '/a'), 'build');
  assert.equal(all(page, 'TaskStepsCard').length, 1);
  press(/Quick/);
  assert.equal(page.taskPace, 'quick');
  press(/Write draft/);
  assert.equal(all(page, 'StepPickSheet').length, 1);
  back();
  assert.equal(page.pickingStep, undefined);
  press(/Write draft/);
  press(/Codex/);
  press(/^Done$/);
  assert.equal(page.taskPins.write.agentId, 'codex');
  press(/^close$/);
  assert.equal(page.modeTab, 'session');
  assert.equal(store.projectWorkflow('h1', '/a'), '');
});

test('an empty workflow library still has an entry, a share has neither workflows nor No project', async () => {
  const { page, press, events, store } = await route({ workflows: [] });
  press(/flowchart Workflow/);
  press(/Manage workflows/);
  assert.deepEqual(events, [['workflows', 'h1']]);
  store.shareTarget = () => ({ newSession: true, hostId: 'h1', projectPath: '/a' });
  page.shareId = 'shared';
  assert.doesNotMatch(textOn(page), /flowchart/);
  press(/folder Atlas/);
  assert.doesNotMatch(textOn(page), /No project/);
});

test('composer access, model, attachment menu, dictation and send use the same editor and back stack', async () => {
  const { page, parts, events, press, back } = await route();
  const editor = mountedComponent(page, parts.NewSessionComposer);
  assert.equal(all(page, 'VoiceButton').length, 1);
  for (const [label, card] of [[/Plan/, 'mode'], [/^chevron-down$/, 'model'], [/^plus$/, 'commands']]) {
    press(label);
    assert.equal(page.card, card);
    back();
    assert.equal(page.card, 'none');
  }
  assert.equal(mountedComponent(page, parts.NewSessionComposer), editor);
  assert.equal(editor.enabledState, false);
  all(page, 'TextArea')[0].onChange[0]('Ready');
  assert.equal(mountedComponent(page, parts.NewSessionComposer).enabledState, true);
  assert.deepEqual(events, []);
});

test('recent rows reflect title, status, current preview target and locale changes', async () => {
  const { page, store, press, parts } = await route({ language: 'zh-CN' });
  store.textSizeIndex = 6;
  assert.match(textOn(page), /查看全部/);
  store.sessions = [{ ...store.sessions[0], title: 'Updated session', pendingRequestCount: 1 }];
  store.artifacts = [{ ...store.artifacts[0], title: 'Updated artifact' }];
  assert.match(textOn(page), /Updated session.*Updated artifact/);
  assert.ok(textOn(page).includes(parts.homeNewSessionStrings('zh-CN').statusWaiting));
  let preview;
  page.onOpenArtifact = item => { preview = item; };
  store.artifacts = [{ ...store.artifacts[0], sessionId: 'h1/revised' }];
  press(/Updated artifact/);
  assert.equal(preview.sessionId, 'h1/revised');
  page.strings = parts.stringsFor('en');
  assert.match(textOn(page), /View all/);
  assert.ok(textOn(page).includes(parts.homeNewSessionStrings('en').statusWaiting));
});

test('offline, non-repository and missing agent cases only offer available destinations', async () => {
  const { page, store, parts, press, back, events } = await route();
  page.projects = [{ path: '/a', name: 'Atlas' }];
  assert.doesNotMatch(textOn(page), /branch Local/);
  page.agents = [];
  assert.equal(all(page, 'AgentGuide').length, 1);
  page.hosts = [{ ...store.hosts[0], connection: 'offline' }];
  assert.ok(textOn(page).includes(parts.homeNewSessionStrings('en').noComputerConnectedTitle));
  assert.equal(all(page, 'AgentGuide').length, 0);
  press(/computer Mac/);
  back();
  press(/Add computer/);
  assert.deepEqual(events, ['pair']);
});

test('share retries, changed errors and unconfirmed sends remain visible and guarded', async () => {
  const { page, store, parts, press } = await route();
  const copy = personalAgentCopy('en');
  const retries = [];
  page.reuploadSharedFile = key => retries.push(key);
  page.retryableFiles = [{ key: 'a', name: 'plan.pdf' }];
  page.shareUnconfirmed = true;
  page.failed = true;
  page.shareFailure = 'Failed to send';
  store.canUpload = () => false;
  assert.ok(textOn(page).includes(copy.shareSendUnconfirmed));
  assert.ok(textOn(page).includes(page.shareFailure));
  assert.equal(controls(page).some(item => item.label.includes('plan.pdf')), false);
  page.shareFailure = 'Still offline';
  assert.ok(textOn(page).includes(page.shareFailure));
  store.canUpload = () => true;
  page.reuploading = true;
  assert.equal(controls(page).some(item => item.label.includes('plan.pdf')), false);
  page.reuploading = false;
  press(/plan\.pdf/);
  assert.deepEqual(retries, ['a']);
  page.draftPending = true;
  assert.deepEqual(all(page, 'NewSessionComposer')[0].enabled, [false]);
  assert.equal(mountedComponent(page, parts.NewSessionComposer).enabledState, false);
});

test('the star line uses the original action and dismissal and disappears while composing', async () => {
  const { page, store, press } = await route();
  const actions = [];
  store.shouldShowStarPrompt = () => true;
  store.dismissStarPrompt = () => actions.push('dismiss');
  page.handleStarLineTap = () => actions.push('star');
  press(/Star it on GitHub/);
  press(/^close$/);
  assert.deepEqual(actions, ['star', 'dismiss']);
  all(page, 'TextArea')[0].onChange[0]('Hello');
  assert.doesNotMatch(textOn(page), /Star it on GitHub/);
});

test('switching panes restores the open picker, query, list and draft for only that route', async () => {
  const { page, parts, press, back, rebuild, props } = await route();
  const opening = mountedComponent(page, parts.YuyuNewSessionPage);
  all(page, 'TextArea')[0].onChange[0]('Working notes');
  press(/^history$/);
  const [body, tray] = all(page, 'Scroll');
  opening.body.offset.yOffset = 88;
  opening.tray.offset.xOffset = 31;
  body.onDidScroll[0]();
  tray.onDidScroll[0]();
  press(/folder Atlas/);
  all(page, 'TextInput')[0].onChange[0]('Bro');
  const sheet = mountedComponent(page, parts.NewSessionProjectSheet);
  sheet.list.offset.yOffset = 62;
  const next = await rebuild();
  assert.equal(mountedComponent(next, parts.NewSessionComposer).text, 'Working notes');
  assert.match(textOn(next), /Previous work/);
  assert.equal(mountedComponent(next, parts.NewSessionProjectSheet).query, 'Bro');
  assert.deepEqual(all(next, 'Scroll').map(item => item.initialOffset?.[0]), [
    { xOffset: 0, yOffset: 88 }, { xOffset: 31, yOffset: 0 }, { xOffset: 0, yOffset: 62 },
  ]);
  back();
  assert.equal(next.showProjectSheet, false);
  press(/folder Atlas/);
  assert.equal(mountedComponent(next, parts.NewSessionProjectSheet).query, 'Bro');
  const other = await rebuild({ ...props, roleDraft: { ...props.roleDraft } });
  assert.equal(other.showProjectSheet, false);
  press(/folder Atlas/);
  assert.equal(mountedComponent(other, parts.NewSessionProjectSheet).query, '');
});

test('a locked replacement never restores a menu until unlock and a different owner cannot resume it', async () => {
  const { store, parts, press, rebuild } = await route();
  press(/Plan/);
  store.desktopLocked = true;
  const locked = await rebuild();
  assert.equal(locked.card, 'none');
  assert.deepEqual(all(locked, 'NewSessionComposer')[0].enabled, [false]);
  store.desktopLocked = false;
  textOn(locked);
  await tick();
  textOn(locked);
  await tick();
  assert.equal(locked.card, 'mode');
  assert.ok(mountedComponent(locked, parts.ComposerMenuLayer));
  store.signedInAccount = 'another';
  const other = await rebuild();
  assert.equal(other.card, 'none');
});

test('the step picker reopens for the same step without choosing or pinning an agent', async () => {
  const { press, rebuild, back } = await route();
  press(/^flowchart$/);
  press(/Build notes/);
  press(/Write draft/);
  const next = await rebuild();
  assert.equal(next.pickingStep?.id, 'write');
  assert.deepEqual(next.taskPins, {});
  assert.equal(all(next, 'StepPickSheet').length, 1);
  back();
  assert.equal(next.pickingStep, undefined);
});

test('agent roles, ordinary agent selection and sign-in use the existing agent sheet', async () => {
  const { page, store, press, parts, events } = await route();
  const role = { ref: 'review', title: 'Reviewer', description: '', suggests: {}, origin: { kind: 'user', id: 'me' } };
  page.roles = [role];
  press(/^Pi /);
  press(/user Reviewer/);
  assert.equal(page.selectedRole.role.ref, 'review');
  all(page, 'TextArea')[0].onChange[0]('Take a look');
  page.rolePending = true;
  assert.equal(mountedComponent(page, parts.NewSessionComposer).enabledState, false);
  page.rolePending = false;
  press(/^Pi .*Reviewer/);
  press(/Codex/);
  assert.equal(page.selectedRole, null);
  assert.equal(page.agentId, 'codex');
  store.hostRichAgentsByHost.h1 = [{ id: 'pi', name: 'Pi', available: true, enabled: true,
    installMethods: [], signIn: 'required' }, store.hostRichAgentsByHost.h1[1]];
  press(/^Codex /);
  press(/^Sign in$/);
  assert.deepEqual(events, [['agents', 'h1']]);
});

test('composer tools hand off attachments, mentions, slash commands and sending to the same route', async () => {
  const { page, store, press } = await route();
  const calls = [];
  store.canUpload = () => true;
  page.pickAttachment = source => calls.push(source);
  page.handleMentionQuery = () => {};
  page.start = () => calls.push('send');
  for (const label of [/Photos/, /Choose files/]) {
    press(/^plus$/);
    assert.match(textOn(page), /Take photo/);
    press(label);
  }
  press(/^plus$/);
  press(/Mention/);
  assert.equal(page.prompt, '@');
  press(/^plus$/);
  press(/Slash commands/);
  assert.equal(page.prompt, '/@');
  all(page, 'TextArea')[0].onChange[0]('Submit this');
  press(/^send-up$/);
  assert.deepEqual(calls, ['photos', 'files', 'send']);
});

test('an older computer without workflows has no picker, but a failed read can be retried', async () => {
  const { store, page, press } = await route({ workflows: [] });
  store.workflowsLoadedByHost = { h1: false };
  assert.doesNotMatch(textOn(page), /flowchart/);
  store.workflowsErrorByHost = { h1: 'Could not load' };
  press(/flowchart Workflow/);
  assert.match(textOn(page), /Could not load/);
});

test('agent updates and installs reach the host only after their own actions are pressed', async () => {
  const { store, press } = await route();
  const calls = [];
  const agent = { enabled: true, installMethods: [] };
  store.hostRichAgentsByHost.h1 = [
    { ...agent, id: 'codex', name: 'Codex', outdated: true },
    { ...agent, id: 'other', name: 'Other', available: false },
  ];
  store.installHostAgent = async (...args) => calls.push(['install', ...args]);
  store.updateHostAgentCli = async (...args) => calls.push(['update', ...args]);
  store.refreshHostAgents = async () => {};
  press(/^Pi /);
  assert.deepEqual(calls, []);
  press(/^Update$/);
  press(/^Install$/);
  await tick();
  assert.deepEqual(calls, [['update', 'h1', 'codex'], ['install', 'h1', 'other']]);
});

test('computer and agent searches survive closing their own drawer without sharing a query', async () => {
  const { page, press, parts, back } = await route();
  page.hosts = [...page.hosts, ...Array.from({ length: 5 }, (_, index) =>
    ({ id: 'node' + index, name: 'Node ' + index, connection: 'offline', signal: 'offline' }))];
  page.agents = [...page.agents, ...Array.from({ length: 5 }, (_, index) =>
    ({ id: 'agent' + index, name: 'Tool ' + index }))];
  for (const [button, picker, query] of [
    [/computer Mac/, parts.NewSessionComputerSheet, 'Node 3'],
    [/^Pi /, parts.NewSessionAgentSheet, 'Tool 2'],
  ]) {
    press(button);
    assert.equal(mountedComponent(page, picker).query, '');
    all(page, 'TextInput')[0].onChange[0](query);
    back();
    press(button);
    assert.equal(mountedComponent(page, picker).query, query);
    assert.ok(textOn(page).includes(query));
    back();
  }
});

test('recent sessions show a pull request and unread text only after active states clear', async () => {
  const { page, store, parts } = await route();
  const { LIGHT_PALETTE } = load('theme/Palette.ets', kit);
  page.palette = LIGHT_PALETTE;
  const base = { ...store.sessions[0], unread: true, pr: { number: 12 } };
  store.sessions = [base];
  assert.match(textOn(page), /#12 · Unread/);
  store.sessions = [{ ...base, pr: { number: 13 }, attention: 'error', status: 'running' }];
  const running = textNodes(page).find(node => node.text === parts.homeNewSessionStrings('en').statusWorking);
  assert.equal(running.set.fontColor[0], LIGHT_PALETTE.att);
  assert.doesNotMatch(textOn(page), /#12|#13|Unread/);
  store.sessions = [{ ...base, attention: 'error' }];
  assert.ok(textOn(page).includes(parts.homeNewSessionStrings('en').statusError));
  store.sessions = [{ ...base, pr: { number: 13 } }];
  page.strings = parts.stringsFor('zh-CN');
  assert.match(textOn(page), /#13 · 未读/);
});

test('new pages restore the workflow for each computer and project, including an explicit return to chat', async () => {
  const disk = new Map();
  const second = { ...workflow, id: 'ship', name: 'Ship changes', workflow: { ...workflow.workflow, name: 'Ship changes' } };
  const other = { ...workflow, hostId: 'h2', id: 'remote' };
  const workflows = [workflow, second, other];
  const { page, press, store } = await route({ disk, workflows });
  press(/^flowchart$/);
  press(/Build notes/);
  await page.chooseProject('/b');
  assert.equal(page.modeTab, 'session');
  press(/^flowchart$/);
  press(/Ship changes/);
  assert.equal(store.projectWorkflow('h1', '/b'), 'ship');
  const fresh = await route({ disk, workflows });
  assert.equal(fresh.page.selectedWorkflow()?.id, 'build');
  await fresh.page.chooseProject('/b');
  assert.equal(fresh.page.selectedWorkflow()?.id, 'ship');
  fresh.store.workflowsLoadedByHost.h2 = true;
  fresh.page.hostId = 'h2';
  await fresh.page.chooseProject('/a');
  assert.equal(fresh.page.modeTab, 'session');
  assert.equal(fresh.page.chooseWorkflow('remote'), true);
  fresh.page.hostId = 'h1';
  await fresh.page.chooseProject('/a');
  assert.equal(fresh.page.selectedWorkflow()?.id, 'build');
  fresh.press(/^close$/);
  const last = await route({ disk, workflows });
  assert.equal(last.page.modeTab, 'session');
  assert.equal(last.store.projectWorkflow('h2', '/a'), 'remote');
  await last.page.chooseProject('/b');
  assert.equal(last.page.selectedWorkflow()?.id, 'ship');
});

test('dismissing the picker does not choose a workflow or erase overrides for an unchanged choice', async () => {
  const { page, store, press, back } = await route();
  press(/^flowchart$/);
  back();
  assert.equal(page.modeTab, 'session');
  assert.equal(store.projectWorkflow('h1', '/a'), '');
  press(/^flowchart$/);
  press(/Build notes/);
  page.taskPins = { write: { agentId: 'codex' } };
  assert.equal(page.chooseWorkflow('build'), true);
  assert.equal(page.taskPins.write.agentId, 'codex');
  await page.chooseProject('/b');
  assert.deepEqual(page.taskPins, {});
});

test('leaving a workflow with a missing project keeps the prompt and requires an explicit target', async () => {
  for (const target of ['/b', null]) {
    const { page, press, store, rebuild } = await route();
    page.editPrompt('Review this');
    press(/^flowchart$/);
    press(/Build notes/);
    page.taskPins = { write: { agentId: 'codex' } };
    page.keepOptions();
    store.listProjects = async () => [{ path: '/b', name: 'Brook' }];
    const back = await rebuild();
    assert.equal(back.modeTab, 'workflow');
    assert.equal(back.workflowPath(), '');
    const calls = captureStarts(store, async () => ({ summary: { id: 'new' } }));
    const projectWorkflow = store.projectWorkflow.bind(store);
    const writes = [];
    store.projectWorkflow = (...args) => {
      if (args.length > 2) writes.push(args);
      return projectWorkflow(...args);
    };
    back.visible = false;
    assert.equal(back.chooseWorkflow(''), false);
    back.visible = true;
    assert.equal(back.chooseWorkflow('build'), false);
    press(/^Session$/);
    assert.equal(back.modeTab, 'session');
    assert.equal(back.selectedWorkflowId, '');
    assert.deepEqual(back.taskPins, {});
    assert.equal(back.prompt, 'Review this');
    assert.deepEqual(writes, []);
    assert.equal(store.projectWorkflow('h1', '/a'), 'build');
    assert.equal(store.projectWorkflow('h1', '/b'), '');
    assert.equal(back.canStartSession(), false);
    await back.start();
    assert.deepEqual(calls, []);
    await back.chooseProject(target);
    assert.equal(back.canStartSession(), true);
    assert.equal(back.project()?.path ?? null, target);
    assert.equal(back.noProject, target === null);
    await back.start();
    assert.deepEqual(calls.map(call => [call.method, call.params.projectPath]), [['sessions.create', target]]);
  }
});

test('scratch, missing projects and shared files cannot reuse or overwrite another workflow choice', async () => {
  const { page, store } = await route();
  page.chooseWorkflow('build');
  await page.chooseProject(null);
  assert.equal(page.selectedWorkflow(), undefined);
  assert.doesNotMatch(textOn(page), /flowchart/);
  assert.equal(page.chooseWorkflow('build'), false);
  page.projectPath = '/gone';
  page.noProject = false;
  page.restoreWorkflow();
  assert.equal(page.selectedWorkflow(), undefined);
  assert.equal(page.chooseWorkflow('build'), false);
  page.projectPath = '/a';
  page.shareId = 'files';
  assert.equal(page.chooseWorkflow(''), false);
  assert.equal(store.projectWorkflow('h1', '/a'), 'build');
});

test('an unavailable workflow library preserves the choice until a successful read proves it unusable', async () => {
  const { page, store } = await route();
  page.chooseWorkflow('build');
  store.workflowsErrorByHost = { h1: 'unavailable' };
  store.workflows = [];
  page.workflowListChanged();
  assert.equal(page.selectedWorkflow(), undefined);
  assert.equal(store.projectWorkflow('h1', '/a'), 'build');
  store.workflows = [workflow];
  store.workflowsErrorByHost = {};
  page.workflowListChanged();
  assert.equal(page.selectedWorkflow()?.id, 'build');
  store.workflows = [{ ...workflow, approval: 'pending' }];
  page.workflowListChanged();
  assert.equal(page.selectedWorkflow(), undefined);
  assert.equal(store.projectWorkflow('h1', '/a'), '');
});

test('a login change on the new page requires a fresh selection and keeps the draft', async () => {
  const { page, store, parts, press } = await route();
  page.chooseAgent('codex');
  page.editPrompt('Keep this');
  const calls = captureStarts(store, async () => ({ summary: { id: 'unexpected' } }));
  store.hostRichAgentsByHost.h1 = store.hostRichAgentsByHost.h1.map(agent =>
    agent.id === 'codex' ? { ...agent, account: { id: 'another-login', signedIn: true } } : agent);
  assert.equal(mountedComponent(page, parts.NewSessionComposer).enabledState, false);
  await page.start();
  assert.equal(page.prompt, 'Keep this');
  assert.deepEqual(calls, []);
  press(/This account is unavailable/);
  press(/Codex/);
  assert.equal(mountedComponent(page, parts.NewSessionComposer).enabledState, true);
  assert.equal(page.accountId, 'another-login');
  assert.equal(page.prompt, 'Keep this');
});
