import assert from 'node:assert/strict';
import test from 'node:test';
import * as kit from '../../../yuyu_kit/src/main/ets/index.ts';
import { all, controls, load, mountedComponent, open, textOn } from '../../../yuyu_kit/src/test/ets-page.mjs';
import { formatFileCount, yuyuUiCopy } from '../main/ets/yuyu/YuyuUiCopy.ts';
import { openApp } from './app-store.mjs';
import * as protocol from '../main/ets/state/GitFilesProtocol.ts';

const parts = {
  formatFileCount,
  ...kit, ...load('theme/GitFilesStrings.ets'), scaledFont: size => size, MONO_FONT_FAMILY: 'mono', yuyuUiCopy,
};
const { ChangesPage } = load('components/ChangesPage.ets', parts);
const tick = () => new Promise(resolve => setImmediate(resolve));
const repo = {
  projectPath: '/p', repo: { root: '/p', gitDir: '/p/.git' },
  head: { branch: 'branch', oid: 'abc', detached: false, unborn: false }, commits: [],
  upstream: null, base: null, remote: null, defaultBranch: 'main', push: null, operation: null,
  changes: { staged: 0, unstaged: 0, untracked: 0, conflicted: 0, insertions: 0, deletions: 0 },
};

function changes(Page = ChangesPage) {
  const env = { issue: '', online: true, writes: 0, reads: 0 };
  const store = {
    hostViewScope: 'original server', hostOnline: () => env.online, textSizeIndex: 2,
    hostWriteGuard: () => () => env.online, hostPairingKey: host => host, gitDraftOwner: host => host,
    gitFullStatus: async () => {
      env.reads++;
      if (!env.online || env.issue === 'status') throw new Error('private path');
      return env.issue === 'repo' ? { ...repo, repo: null } : repo;
    },
    gitChangesDetailed: async () => {
      if (env.issue === 'list') throw new Error('private path');
      return [];
    },
    gitTools: async () => ({ gitFound: true, ghState: 'not-installed' }),
    gitCurrentPullRequest: async () => null, gitFetch: async () => env.writes++, showToast() {},
  };
  const page = open(Page, { hostId: 'mac', projectPath: '/p', store, palette: {}, language: 'en' });
  return { page, env };
}

function changingProject() {
  const sheets = load('components/GitSheets.ets', parts);
  const { ChangesPage: Page } = load('components/ChangesPage.ets', { ...parts, ...sheets });
  const { page } = changes(Page);
  const writes = [];
  const reads = [];
  Object.assign(page.store, {
    gitFullStatus: async (host, path) => {
      reads.push([host, path]);
      return { ...repo, projectPath: path, changes: { ...repo.changes, unstaged: 2 },
        remote: { name: 'origin' }, push: { kind: 'remote', remote: 'origin', branch: 'branch' } };
    },
    gitChangesDetailed: async (host, path) => [host + path, 'common.txt'].map(path =>
      ({ path, status: 'modified', insertions: 1, deletions: 0 })),
    gitDiscardChanges: async (...args) => { writes.push(args); return { status: page.status }; },
    gitFetch: async (...args) => { writes.push(args); return { status: page.status }; },
    gitDraftCommitMessage: async () => null,
  });
  return { page, reads, writes, sheets };
}

function connectedChanges(receipt = repo) {
  const { page, sheets } = changingProject();
  const accountSession = { state: { status: 'signedOut' }, sessionGeneration: 1 };
  let pairing = 1;
  let scope = 'first';
  const { store } = openApp(new Map(), {
    ...protocol, accountSession, LiveHost: { pairingKey: id => id + pairing }, currentHostStorageScope: () => scope,
  });
  store.hosts = [{ id: 'mac', signal: 'connected', connection: 'direct' }];
  store.clients.set('mac', {});
  const link = { connectionGeneration: 1 };
  store.connections.set('mac', link);
  const calls = [];
  // Keep the real host and Git write guards, replacing all transport with an in-memory recorder.
  store.requestHost = async (host, method, params, timeout, current, replay) => {
    calls.push({ method, params, current, replay });
    return { status: receipt };
  };
  const { gitFullStatus, gitTools, gitChangesDetailed, gitCurrentPullRequest, gitDraftCommitMessage } = page.store;
  page.store = Object.assign(store, {
    gitFullStatus, gitTools, gitChangesDetailed, gitCurrentPullRequest, gitDraftCommitMessage,
    listGitBranches: async () => ({ branches: [] }), gitPullRequestDraft: async () => null, showToast() {},
  });
  page.aboutToAppear();
  const change = {
    reconnect: () => link.connectionGeneration++,
    client: () => store.clients.set('mac', {}),
    account: () => accountSession.sessionGeneration++,
    scope: () => { scope = 'second'; },
    pairing: () => pairing++,
  };
  return { page, sheets, calls, change };
}

test('a reconnect during a changes read rejects the result and offers a fresh read', async () => {
  const { page, change, calls } = connectedChanges();
  const wait = Promise.withResolvers();
  const read = page.store.gitChangesDetailed;
  page.store.gitChangesDetailed = () => wait.promise;
  const pending = page.reloadAll();
  await tick();
  change.reconnect();
  wait.resolve([{ path: 'old.txt' }]);
  await pending;
  assert.deepEqual(page.files, []);
  page.store.gitChangesDetailed = read;
  controls(page).find(c => c.label === 'Retry').press();
  await tick();
  assert.match(textOn(page), /common.txt/);
  assert.deepEqual(calls, []);
});

test('discard requires the connection, pairing and account that supplied the displayed files', async () => {
  for (const event of ['reconnect', 'client', 'account', 'pairing']) {
    const { page, change, calls } = connectedChanges();
    await page.reloadAll();
    const trash = controls(page).filter(c => c.label === 'trash').at(-1).press;
    trash();
    const confirm = controls(page).find(c => c.label === parts.gitFilesCopy('en').discard).press;
    change[event]();
    confirm();
    await tick();
    assert.deepEqual(calls.map(c => c.method), [], event);
    assert.equal(page.discardConfirmOpen, false);
    assert.match(textOn(page), /[Rr]efresh/);
    controls(page).find(c => c.label === 'Retry').press();
    await tick();
    trash();
    assert.equal(page.discardConfirmOpen, false);
    page.confirmDiscard(['common.txt']);
    confirm();
    await page.executeDiscard();
    assert.deepEqual(calls.map(c => c.method), ['git.discardChanges']);
    assert.deepEqual(calls[0].params, { projectPath: '/p', paths: ['common.txt'] });
  }
});

test('a queued discard expires before dispatch on reconnect and releases the panel', async () => {
  const { page, change, calls } = connectedChanges();
  await page.reloadAll();
  page.confirmDiscard(['common.txt']);
  const pending = page.executeDiscard();
  assert.equal(calls[0].current(), true);
  assert.equal(calls[0].replay, 'noReplay');
  change.reconnect();
  assert.equal(calls[0].current(), false);
  await pending;
  assert.equal(page.busy, false);
  assert.match(textOn(page), /Retry/);
});

test('disconnect closes a visible discard prompt even before the user taps it', async () => {
  const { page, calls } = connectedChanges();
  await page.reloadAll();
  page.confirmDiscard(['common.txt']);
  assert.match(textOn(page), /Discard the changes to common.txt/);
  page.store.hosts = [{ id: 'mac', signal: 'offline', connection: 'offline' }];
  assert.match(textOn(page), /Computer offline.*Retry/);
  assert.equal(page.discardConfirmOpen, false);
  assert.deepEqual(page.discardTargets, []);
  assert.deepEqual(calls, []);
});

function disconnectChanges(page) {
  page.store.hosts = [{ id: 'mac', signal: 'reconnecting', connection: 'offline' }];
  assert.match(textOn(page), /Retry/);
  assert.equal(page.commitSheetOpen || page.prSheetOpen, false);
}

async function retryChanges(page, change) {
  change.reconnect();
  page.store.hosts = [{ id: 'mac', signal: 'connected', connection: 'direct' }];
  controls(page).find(c => c.label === 'Retry').press();
  await tick();
}

test('reconnecting restores typed commit text without old selections, AI replies or write permission', async () => {
  const { page, sheets, calls, change } = connectedChanges();
  const ai = Promise.withResolvers();
  page.store.gitDraftCommitMessage = () => ai.promise;
  await page.reloadAll();
  const openCommit = () => {
    controls(page).find(c => c.label === parts.gitFilesCopy('en').commitEllipsis).press();
    return mountedComponent(page, sheets.CommitSheet);
  };
  page.toggleFileTick('common.txt');
  const old = openCommit();
  const edit = all(page, 'TextInput')[0].onChange[0];
  edit('Typed title');
  all(page, 'TextArea')[0].onChange[0]('Body\nwith details');
  old.togglePath('mac/p');
  old.togglePath('common.txt');
  assert.deepEqual(old.selectedPaths, ['common.txt']);
  disconnectChanges(page);
  edit('late edit before retry');
  const read = page.store.gitFullStatus;
  page.store.gitFullStatus = async () => { throw new Error('offline'); };
  await retryChanges(page, change);
  page.store.gitFullStatus = read;
  await retryChanges(page, change);
  assert.deepEqual(page.unticked, []);
  const next = openCommit();
  edit('late edit');
  ai.resolve('Generated\n\nLate answer');
  await tick();
  await old.submit(true);
  assert.deepEqual(calls, []);
  assert.deepEqual([next.summary, next.description], ['Typed title', 'Body\nwith details']);
  assert.deepEqual(next.selectedPaths, ['mac/p', 'common.txt']);
  next.onClose();
  textOn(page);
  assert.equal(openCommit().summary, '');
});

test('typed commit details and intentional clears survive automatic drafts and repeated disconnects', async () => {
  const { page, sheets, change } = connectedChanges();
  const ai = Promise.withResolvers();
  page.store.gitDraftCommitMessage = () => ai.promise;
  await page.reloadAll();
  page.commitSheetOpen = true;
  const first = mountedComponent(page, sheets.CommitSheet);
  all(page, 'TextArea')[0].onChange[0]('Details only');
  ai.resolve('Generated\n\nNot mine');
  await tick();
  assert.equal(first.description, 'Details only');
  for (const title of ['Subject', '']) {
    all(page, 'TextInput')[0].onChange[0](title);
    disconnectChanges(page);
    await retryChanges(page, change);
    page.commitSheetOpen = true;
    const reopened = mountedComponent(page, sheets.CommitSheet);
    await tick();
    assert.deepEqual([reopened.summary, reopened.description], [title, 'Details only']);
  }
});

test('reconnecting never promotes a programmatic field update to a handwritten draft', async () => {
  const { page, sheets, change } = connectedChanges();
  page.store.gitDraftCommitMessage = async () => 'First suggestion\n\nOld details';
  await page.reloadAll();
  page.commitSheetOpen = true;
  const first = mountedComponent(page, sheets.CommitSheet);
  await tick();
  all(page, 'TextInput')[0].onChange[0](first.summary);
  all(page, 'TextArea')[0].onChange[0](first.description);
  disconnectChanges(page);
  page.store.gitDraftCommitMessage = async () => 'Fresh suggestion\n\nNew details';
  await retryChanges(page, change);
  page.commitSheetOpen = true;
  const reopened = mountedComponent(page, sheets.CommitSheet);
  await tick();
  assert.deepEqual([reopened.summary, reopened.description], ['Fresh suggestion', 'New details']);
});

function connectedPrChanges() {
  const fixture = connectedChanges();
  const { page } = fixture;
  const github = { owner: 'org', repo: 'sample' };
  page.store.gitTools = async () => ({ gitFound: true, ghState: 'ready', ghAccount: 'one' });
  page.store.gitFullStatus = async () => ({
    ...repo, remote: { name: 'origin', github }, push: { kind: 'remote', remote: 'origin', github },
  });
  page.store.gitChangesDetailed = async () => [];
  return fixture;
}

test('reconnecting restores only typed PR fields and requires a fresh decision', async () => {
  const { page, sheets, calls, change } = connectedPrChanges();
  const ai = Promise.withResolvers();
  page.store.gitPullRequestDraft = () => ai.promise;
  await page.reloadAll();
  const openPr = () => {
    controls(page).find(c => c.label === parts.gitFilesCopy('en').createPrEllipsis).press();
    return mountedComponent(page, sheets.CreatePullRequestSheet);
  };
  const old = openPr();
  await tick();
  all(page, 'TextInput')[0].onChange[0]('Typed PR');
  all(page, 'TextArea')[0].onChange[0]('PR notes');
  old.draft = true;
  disconnectChanges(page);
  await retryChanges(page, change);
  const next = openPr();
  ai.resolve({ title: 'Generated', body: 'Late' });
  await tick();
  await old.submit();
  assert.deepEqual(calls, []);
  assert.deepEqual([next.title, next.body, next.draft], ['Typed PR', 'PR notes', false]);
});

for (const kind of ['commit', 'PR']) {
  const commit = kind === 'commit';
  const label = commit ? parts.gitFilesCopy('en').commitEllipsis : parts.gitFilesCopy('en').createPrEllipsis;
  const method = commit ? 'git.commitChanges' : 'git.createPullRequest';
  for (const timing of ['after retry', 'before the disconnect notification', 'on the current connection']) {
    const current = timing === 'on the current connection';
    test(`a ${kind} success ${timing} ${current ? 'clears' : 'preserves'} the draft`, async () => {
      const { page, sheets, change, calls } = commit ? connectedChanges() : connectedPrChanges();
      const receipt = Promise.withResolvers();
      const record = page.store.requestHost;
      page.store.requestHost = async (...args) => {
        const response = await record(...args);
        await receipt.promise;
        return commit ? response : { number: 7, url: 'https://example.org/pull/7' };
      };
      const openSheet = () => {
        controls(page).find(c => c.label === label).press();
        return mountedComponent(page, commit ? sheets.CommitSheet : sheets.CreatePullRequestSheet);
      };
      await page.reloadAll();
      const old = openSheet();
      await tick();
      all(page, 'TextInput')[0].onChange[0]('Typed title');
      all(page, 'TextArea')[0].onChange[0]('Typed details');
      if (commit) old.togglePath('common.txt');
      const pending = commit ? old.submit(true) : old.submit();
      assert.deepEqual(calls.map(c => c.method), [method]);
      assert.equal(calls[0].replay, 'noReplay');
      if (commit) {
        const remaining = page.files.filter(file => file.path === 'common.txt');
        page.store.gitChangesDetailed = async () => remaining;
      } else {
        page.store.gitCurrentPullRequest = async () => { throw new Error('unavailable'); };
      }
      if (timing === 'after retry') {
        disconnectChanges(page);
        await retryChanges(page, change);
      } else if (timing === 'before the disconnect notification') {
        change.reconnect();
      }
      receipt.resolve();
      await pending;
      await tick();
      if (timing === 'before the disconnect notification') await retryChanges(page, change);
      const interrupted = page.interrupted;
      const next = openSheet();
      await tick();
      const text = commit ? [next.summary, next.description] : [next.title, next.body];
      if (current) {
        assert.equal(old.edits.size, 0);
        assert.notEqual(text[0], 'Typed title');
        assert.notEqual(text[1], 'Typed details');
      } else {
        assert.deepEqual(text, ['Typed title', 'Typed details']);
        assert.notEqual(interrupted.messages, old.edits);
        if (commit) {
          assert.deepEqual(next.selectedPaths, ['common.txt']);
          await old.submit(true);
        } else {
          await old.submit();
        }
      }
      assert.deepEqual(calls.map(c => c.method), current && commit ? [method, 'git.publishBranch'] : [method]);
    });
  }
}

test('typed PR text is recovered only for its original base branch', async () => {
  const { page, sheets, change } = connectedChanges();
  page.store.listGitBranches = async () => ({ branches: [{ name: 'main' }, { name: 'release' }] });
  await page.reloadAll();
  const select = name => controls(page).find(c => c.label === name).press();
  page.prSheetOpen = true;
  textOn(page);
  await tick();
  select('release');
  all(page, 'TextArea')[0].onChange[0]('Release notes');
  disconnectChanges(page);
  await retryChanges(page, change);
  page.prSheetOpen = true;
  const next = mountedComponent(page, sheets.CreatePullRequestSheet);
  await tick();
  assert.equal(next.baseBranch, 'main');
  assert.notEqual(next.body, 'Release notes');
  select('release');
  assert.equal(next.body, 'Release notes');
  select('main');
  assert.notEqual(next.body, 'Release notes');
});

test('reconnecting never transfers typed text to a different Git target or account', async () => {
  for (const event of ['account', 'scope', 'pairing', 'host', 'project', 'root', 'gitDir', 'branch', 'remote', 'github',
    'unknown account', 'stale', 'detached']) {
    const { page, sheets, change } = connectedChanges();
    page.store.gitTools = async () => ({ gitFound: true, ghState: 'ready', ghAccount: 'one' });
    if (event === 'detached') {
      const read = page.store.gitFullStatus;
      page.store.gitFullStatus = async (...args) => ({
        ...await read(...args), head: { branch: null, detached: true, oid: 'abc' },
      });
    }
    await page.reloadAll();
    page.commitSheetOpen = true;
    all(page, 'TextInput')[0].onChange[0]('Private note');
    disconnectChanges(page);
    const status = await page.store.gitFullStatus('mac', '/p');
    if (event === 'account' || event === 'pairing' || event === 'scope') change[event]();
    if (event === 'host') {
      page.store.clients.set('other', {});
      page.store.connections.set('other', { connectionGeneration: 1 });
      page.hostId = 'other';
    }
    if (event === 'project') {
      page.projectPath = '/other';
      status.projectPath = '/other';
    }
    if (event === 'root' || event === 'gitDir') status.repo = { ...status.repo, [event]: '/other' };
    if (event === 'branch') status.head = { ...status.head, branch: 'other' };
    if (event === 'detached') status.head = { ...status.head, oid: 'def' };
    if (event === 'stale') status.stale = true;
    if (event === 'remote') status.remote = { name: 'origin', url: 'other' };
    if (event === 'github') page.store.gitTools = async () => ({ ghState: 'ready', ghAccount: 'other' });
    if (event === 'unknown account') page.store.gitTools = async () => ({ ghState: 'ready', ghAccount: null });
    page.store.gitFullStatus = async () => status;
    if (event === 'host' || event === 'project') {
      page.store.hosts = [{ id: page.hostId, signal: 'connected', connection: 'direct' }];
      textOn(page);
      await tick();
    } else if (!page.sameServer()) {
      assert.match(textOn(page), /Computer offline/);
      page.aboutToDisappear();
      page.store.hosts = [{ id: 'mac', signal: 'connected', connection: 'direct' }];
      page.aboutToAppear();
      await tick();
    } else {
      await retryChanges(page, change);
    }
    page.commitSheetOpen = true;
    assert.equal(mountedComponent(page, sheets.CommitSheet).summary, '', event);
  }
});

test('a direct push needs a fresh action after reconnecting to the same project', async () => {
  const { page, change, calls } = connectedChanges();
  page.store.gitFullStatus = async () => ({
    ...repo, upstream: { name: 'origin/branch', ahead: 1, behind: 0 },
    push: { kind: 'remote', remote: 'origin', branch: 'branch' },
  });
  page.store.gitChangesDetailed = async () => [];
  await page.reloadAll();
  const pushButton = () => controls(page).find(c => c.label === 'Push 1 commit');
  const oldPush = pushButton().press;
  change.reconnect();
  oldPush();
  await tick();
  assert.deepEqual(calls.map(c => c.method), []);
  controls(page).find(c => c.label === 'Retry').press();
  await tick();
  oldPush();
  assert.equal(calls.length, 0);
  pushButton().press();
  await tick();
  assert.deepEqual(calls.map(c => c.method), ['git.push']);
});

test('a commit sheet cannot start or continue a commit and push on a replacement connection', async () => {
  for (const at of ['after commit', 'before commit', 'unchanged']) {
    const { page, sheets, change, calls } = connectedChanges();
    await page.reloadAll();
    page.commitSheetOpen = true;
    const sheet = mountedComponent(page, sheets.CommitSheet);
    sheet.summary = 'Subject';
    if (at === 'before commit') change.client();
    const pending = sheet.submit(true);
    if (at === 'after commit') change.reconnect();
    await pending;
    await tick();
    if (at === 'unchanged') {
      assert.deepEqual(calls.map(c => c.method), ['git.commitChanges', 'git.publishBranch']);
      continue;
    }
    const expected = at === 'after commit' ? ['git.commitChanges'] : [];
    assert.deepEqual(calls.map(c => c.method), expected, at);
    assert.equal(page.commitSheetOpen, false);
    if (at === 'after commit') assert.match(textOn(page), /[Cc]ommitted/);
    await sheet.submit(true);
    controls(page).find(c => c.label === 'Retry').press();
    await tick();
    assert.deepEqual(calls.map(c => c.method), expected);
  }
});

test('a reconnect while the push is queued preserves the commit receipt without replaying it', async () => {
  const { page, sheets, change, calls } = connectedChanges();
  await page.reloadAll();
  const wait = Promise.withResolvers();
  const record = page.store.requestHost;
  page.store.requestHost = (...args) => {
    const response = record(...args);
    return args[1] === 'git.publishBranch' ? wait.promise : response;
  };
  page.commitSheetOpen = true;
  const sheet = mountedComponent(page, sheets.CommitSheet);
  all(page, 'TextInput')[0].onChange[0]('Subject');
  const pending = sheet.submit(true);
  await tick();
  assert.deepEqual(calls.map(c => c.method), ['git.commitChanges', 'git.publishBranch']);
  change.reconnect();
  assert.equal(calls[1].current(), false);
  wait.reject(new Error('offline'));
  await pending;
  assert.match(textOn(page), /[Cc]ommitted.*Retry/);
  await sheet.submit(true);
  assert.equal(calls.length, 2);
  await retryChanges(page, change);
  page.commitSheetOpen = true;
  assert.equal(mountedComponent(page, sheets.CommitSheet).summary, '');
});

test('the commit receipt must match the displayed worktree before pushing, including on older hosts', async () => {
  for (const receipt of [
    { ...repo, projectPath: '/other' },
    { ...repo, repo: { root: '/p', gitDir: '/other/.git' } },
    { ...repo, projectPath: undefined },
  ]) {
    const { page, sheets, calls } = connectedChanges(receipt);
    await page.reloadAll();
    page.status.upstream = { name: 'origin/branch', ahead: 0, behind: 0 };
    page.commitSheetOpen = true;
    const sheet = mountedComponent(page, sheets.CommitSheet);
    sheet.summary = 'Subject';
    await sheet.submit(true);
    assert.deepEqual(calls.map(c => c.method), receipt.projectPath === undefined
      ? ['git.commitChanges', 'git.push'] : ['git.commitChanges']);
  }
});

test('a reconnect after pushing stops PR creation and reports the completed step', async () => {
  const { page, sheets, change, calls } = connectedChanges();
  await page.reloadAll();
  page.status.upstream = { name: 'origin/branch', ahead: 1, behind: 0 };
  page.prSheetOpen = true;
  const sheet = mountedComponent(page, sheets.CreatePullRequestSheet);
  sheet.title = 'Subject';
  const pending = sheet.submit();
  change.client();
  await pending;
  assert.deepEqual(calls.map(c => c.method), ['git.push']);
  assert.equal(page.prSheetOpen, false);
  assert.match(textOn(page), /[Pp]ushed.*Retry/);
});

test('changing computer or project clears the changes and confirmation before reading the next list', async () => {
  for (const [host, path] of [['other', '/p'], ['mac', '/b'], ['other', '/b']]) {
    const { page, writes, reads } = changingProject();
    await page.reloadAll();
    assert.match(textOn(page), /mac\/p/);
    const discard = controls(page).filter(c => c.label === 'trash').at(-1).press;
    const fetch = controls(page).find(c => c.label === parts.gitFilesCopy('en').fetch).press;
    discard();
    const confirm = controls(page).find(c => c.label === parts.gitFilesCopy('en').discard).press;
    page.unticked = ['common.txt'];
    Object.assign(page, { hostId: host, projectPath: path });
    assert.doesNotMatch(textOn(page), /mac\/p|common.txt/);
    assert.deepEqual(page.files, []);
    assert.equal(page.discardConfirmOpen, false);
    assert.deepEqual(page.unticked, []);
    confirm();
    await tick();
    assert.deepEqual(reads, [['mac', '/p'], [host, path]]);
    assert.ok(textOn(page).includes(host + path));
    discard();
    fetch();
    assert.equal(page.discardConfirmOpen, false);
    assert.deepEqual(writes, []);
    page.confirmDiscard(['common.txt']);
    confirm();
    assert.deepEqual(writes, []);
    await page.executeDiscard();
    assert.deepEqual(writes[0].slice(0, 3), [host, path, ['common.txt']]);
  }
});

test('a previous visit cannot discard on return, including with an older status response', async () => {
  const { page, writes } = changingProject();
  page.store.gitFullStatus = async () => ({ ...repo, projectPath: '' });
  await page.reloadAll();
  const oldRow = controls(page).filter(c => c.label === 'trash').at(-1).press;
  oldRow();
  const confirm = controls(page).find(c => c.label === parts.gitFilesCopy('en').discard).press;
  for (const hostId of ['other', 'mac']) {
    page.hostId = hostId;
    textOn(page);
    await tick();
  }
  oldRow();
  assert.equal(page.discardConfirmOpen, false);
  page.confirmDiscard(['common.txt']);
  confirm();
  assert.equal(writes.length, 0);
  await page.executeDiscard();
  assert.deepEqual(writes[0].slice(0, 3), ['mac', '/p', ['common.txt']]);
  page.store.gitFullStatus = async () => ({ ...repo, projectPath: '/elsewhere' });
  await page.reloadAll();
  assert.deepEqual(page.files, []);
  assert.match(textOn(page), /Could not load changes/);
});

test('a changes read or diff returning after a switch cannot replace the new list', async () => {
  const { page } = changingProject();
  await page.reloadAll();
  textOn(page);
  const slow = Promise.withResolvers();
  const read = page.store.gitChangesDetailed;
  page.store.gitChangesDetailed = (host, path) => host === 'mac' ? slow.promise : read(host, path);
  const previous = page.reloadAll();
  await tick();
  page.hostId = 'other';
  textOn(page);
  await tick();
  slow.resolve([{ path: 'old.txt' }]);
  await previous;
  assert.deepEqual(page.files.map(f => f.path), ['other/p', 'common.txt']);
  const diff = Promise.withResolvers();
  page.store.gitFileDiff = () => diff.promise;
  const pending = page.openDiffAt(0);
  page.projectPath = '/new';
  textOn(page);
  await tick();
  diff.reject(new Error('old diff'));
  await pending;
  assert.equal(page.errorText, '');
  assert.equal(page.busy, false);
  assert.equal(page.status.projectPath, '/new');
});

test('a confirmed discard stays with its displayed list through the send queue and receipt', async () => {
  for (const at of ['confirm', 'queued', 'closed']) {
    const { page } = changingProject();
    await page.reloadAll();
    textOn(page);
    const wait = Promise.withResolvers();
    const writes = [];
    page.store.gitDiscardChanges = async (...args) => { writes.push(args); return wait.promise; };
    page.confirmDiscard(['common.txt']);
    if (at === 'confirm') page.projectPath = '/next';
    const pending = page.executeDiscard();
    if (at === 'closed') page.aboutToDisappear?.();
    else { page.projectPath = '/next'; textOn(page); }
    wait.resolve({ status: repo });
    await pending;
    await tick();
    if (at === 'confirm') assert.equal(writes.length, 0);
    else assert.equal(writes[0].at(-1)(), false);
    if (at !== 'closed') assert.equal(page.status.projectPath, '/next');
  }
});

test('switching while a commit is pending stops the follow-up push and late sheet result', async () => {
  const { page, sheets, writes } = changingProject();
  await page.reloadAll();
  textOn(page);
  page.commitSheetOpen = true;
  const sheet = mountedComponent(page, sheets.CommitSheet);
  const wait = Promise.withResolvers();
  page.store.gitCommitChanges = (...args) => { writes.push(args); return wait.promise; };
  page.store.gitPublishBranch = async (...args) => { writes.push(args); return { status: repo }; };
  sheet.summary = 'Subject';
  const pending = sheet.submit(true);
  page.hostId = 'other';
  textOn(page);
  await tick();
  wait.resolve({ status: repo });
  await pending;
  assert.equal(writes.length, 1);
  assert.equal(writes[0].at(-1)(), false);
  assert.equal(page.commitSheetOpen, false);
  assert.match(textOn(page), /other\/p/);
});

test('Git writes carry the original list check to the connection', async () => {
  const { store } = openApp(new Map(), { ...protocol, parseGitPullRequestFull: value => value });
  const calls = [];
  store.hostWriteGuard = () => () => true;
  store.requestHost = async (...args) => { calls.push(args); return { status: repo }; };
  let shown = true;
  const current = () => shown;
  await store.gitCommitChanges('h1', '/p', 'Message', ['a'], current);
  await store.gitDiscardChanges('h1', '/p', ['a'], current);
  await store.gitFetch('h1', '/p', current);
  await store.gitPull('h1', '/p', current);
  await store.gitSwitchBranch('h1', '/p', 'next', false, current);
  await store.gitPush('h1', '/p', 'origin', 'main', undefined, current);
  await store.gitPublishBranch('h1', '/p', 'origin', undefined, current);
  await store.gitPublishRepo('h1', '/p', 'project', 'private', current);
  await store.gitCreatePullRequest('h1', '/p', 'Title', 'Body', 'main', false, current);
  assert.equal(calls.length, 9);
  for (const call of calls) assert.equal(call[4](), true, call[1]);
  shown = false;
  for (const call of calls) {
    assert.equal(call[4](), false, call[1]);
    assert.equal(call[5], 'noReplay');
  }
});

test('retry reads changes without fetching a remote, replaying a write or showing a failed read as clean', async () => {
  const { page, env } = changes();
  await tick();
  assert.match(textOn(page), /No uncommitted changes/);
  for (const issue of ['status', 'list', 'offline']) {
    env.issue = issue;
    env.online = issue !== 'offline';
    await page.reloadAll();
    assert.doesNotMatch(textOn(page), /No uncommitted changes|Not a Git repository|private path/);
    assert.match(textOn(page), env.online ? /Could not load changes/ : /Computer offline/);
    env.issue = '';
    env.online = true;
    const reads = env.reads;
    controls(page).find(c => c.label === 'Retry').press();
    await tick();
    assert.equal(env.reads, reads + 1);
    assert.match(textOn(page), /No uncommitted changes/);
  }
  const refresh = all(page, 'Row').find(row => row.accessibilityText?.[0] === 'Refresh');
  const reads = env.reads;
  refresh.onClick[0]();
  await tick();
  assert.equal(env.reads, reads + 1);
  assert.equal(env.writes, 0);
  env.issue = 'repo';
  await page.reloadAll();
  assert.match(textOn(page), /Not a Git repository/);
});

test('expanding an empty commit explains the result only after its files arrive', async () => {
  const { page } = changes();
  await tick();
  page.status = branch(1, 0);
  const wait = Promise.withResolvers();
  page.store.gitCommitDetails = () => wait.promise;
  controls(page).find(c => c.label === 'chevron-right').press();
  assert.doesNotMatch(textOn(page), /This commit changes no files/);
  wait.resolve({ oid: '0000001', files: [] });
  await tick();
  assert.match(textOn(page), /This commit changes no files/);
  page.language = 'zh-CN';
  assert.match(textOn(page), /这次提交没有改动文件/);
  controls(page).find(c => c.label === 'chevron-down').press();
  assert.doesNotMatch(textOn(page), /这次提交没有改动文件/);
});

test('an empty commit still shows its subject and explicitly reports no changed files', async () => {
  const { page } = changes();
  await tick();
  page.selectedCommit = { oid: 'abc1234', subject: 'Empty commit', authorName: 'Person', body: '', files: [] };
  assert.match(textOn(page), /Empty commit.*This commit changes no files/);
  page.language = 'zh-CN';
  assert.match(textOn(page), /这次提交没有改动文件/);
});

test('the PR blocker follows conflicts, review, checks and branch rules and stays off closed requests', () => {
  const { FullPullRequestSheet } = load('components/GitSheets.ets', parts);
  const pr = {
    number: 7, title: 'Title', author: null, owner: 'user', repo: 'repo', url: '', head: 'test', base: 'dev',
    state: 'open', review: 'review_required', mergeable: 'conflicting',
    checks: { state: 'failing', failed: 1, passed: 2, pending: 0, runs: [] },
  };
  const page = open(FullPullRequestSheet, { pr, language: 'en', palette: {} });
  assert.match(textOn(page), /Has conflicts with dev/);
  pr.mergeable = 'blocked';
  assert.match(textOn(page), /Waiting for a review/);
  assert.doesNotMatch(textOn(page), /branch rules/);
  pr.review = null;
  assert.match(textOn(page), /Checks are failing/);
  pr.checks.state = 'passing';
  assert.match(textOn(page), /Blocked by branch rules/);
  pr.state = 'draft';
  page.language = 'zh-CN';
  assert.match(textOn(page), /分支规则/);
  for (const state of ['closed', 'merged']) {
    pr.state = state;
    assert.doesNotMatch(textOn(page), /分支规则/);
  }
});

test('retry after a successful write only refreshes the unreadable file list', async () => {
  const { page, env } = changes();
  await tick();
  env.issue = 'list';
  await page.runGitAction(async () => { env.writes++; return repo; }, 'Done');
  assert.match(textOn(page), /Could not load changes/);
  env.issue = '';
  controls(page).find(c => c.label === 'Retry').press();
  await tick();
  assert.equal(env.writes, 1);
  assert.match(textOn(page), /No uncommitted changes/);
});

test('a Git action from a previous server stays on that server', async () => {
  const { page, env } = changes();
  await tick();
  assert.match(textOn(page), /No uncommitted changes/);
  page.store.hostViewScope = 'another server';
  assert.match(textOn(page), /Computer offline/);
  await page.runGitAction(async () => { env.writes++; return repo; }, 'Done');
  assert.equal(env.writes, 0);
});

function branch(local, pushed) {
  return {
    ...repo,
    remote: { name: 'origin' },
    upstream: { name: 'origin/branch', ahead: local, behind: 2 },
    commits: Array.from({ length: local + pushed }, (_, i) => ({
      oid: String(i + 1).padStart(7, '0'), subject: i < local ? `Local-${i + 1}!` : `Sent-${i - local + 1}!`,
      pushed: i >= local, authoredAt: 0,
    })),
  };
}

test('the branch rail connects incoming, local and pushed commits to the base, including incoming-only branches', async () => {
  const { page } = changes();
  await tick();
  page.palette = { lineStrong: 'rail' };
  page.status = branch(1, 1);
  assert.match(textOn(page), /2 new commits on origin.*not pulled yet.*Local-1!.*1 only on this computer.*Sent-1!.*from main/);
  const links = () => all(page, 'Column').filter(c => c.backgroundColor?.[0] === 'rail' && c.width?.[0] === 1.5);
  assert.equal(links().length, 8, 'two half links per join, no ends past the tree');
  page.status = { ...branch(0, 0), defaultBranch: 'branch', operation: { kind: 'merge' } };
  assert.match(textOn(page), /2 new commits on origin/);
  assert.doesNotMatch(textOn(page), /from branch|only on this computer|2 behind/);
  assert.equal(links().length, 0);
});

test('each group reveals its own batches past twelve and keeps the right commit across refresh', async () => {
  const { page, env } = changes();
  await tick();
  page.store.gitFullStatus = async () => branch(14, 6);
  await page.reloadAll();
  assert.match(textOn(page), /Local-3!.*11 more local commits.*Sent-1!.*5 more pushed commits/);
  assert.doesNotMatch(textOn(page), /Local-4!|Sent-2!/);
  const press = label => controls(page).find(c => c.label === label).press();
  press('11 more local commits');
  assert.match(textOn(page), /Local-8!.*6 more local commits/);
  assert.doesNotMatch(textOn(page), /Local-9!|Sent-2!/);
  press('6 more local commits');
  await page.reloadAll();
  assert.match(textOn(page), /Local-13!.*1 more local commit\b/);
  page.language = 'zh-CN';
  press('还有 1 个本地提交');
  press('还有 5 个已推送的提交');
  assert.match(textOn(page), /Local-14!.*Sent-6!.*来自 main/);
  assert.doesNotMatch(textOn(page), /还有 \d+ 个/);
  const opened = [];
  page.store.gitCommitDetails = async (_host, _path, oid) => { opened.push(oid); return null; };
  press('Sent-6!');
  await tick();
  assert.deepEqual(opened, ['0000020']);
  assert.equal(env.writes, 0);
});

test('expanding a commit keeps its files on the same rail in either changes layout', async () => {
  for (const enabled of [false, true]) {
    const { ChangesPage: Page } = load('components/ChangesPage.ets', { ...parts, IOS_PARITY_UI: enabled });
    const { page } = changes(Page);
    await tick();
    page.status = branch(5, 2);
    const file = { status: 'modified', path: 'feature.ts', insertions: 3, deletions: 0 };
    page.store.gitCommitDetails = async (_host, _path, oid) => ({ oid, files: [file] });
    const press = label => controls(page).find(c => c.label === label).press();
    press('chevron-right');
    await tick();
    press('2 more local commits');
    assert.match(textOn(page), /Local-1!.*feature.ts.*Local-2!.*Local-5!/);
    const reads = [];
    page.store.gitFileDiff = async (...args) => { reads.push(args); return null; };
    controls(page).find(c => c.label.includes('feature.ts')).press();
    await tick();
    assert.deepEqual(reads, [['mac', '/p', 'feature.ts', null, '0000001']]);
    press('chevron-down');
    assert.doesNotMatch(textOn(page), /feature.ts/);
  }
});

function diffPage() {
  const screen = { start: 0, count: 36, codes: [], source: null };
  const block = load('components/DiffBlock.ets', {
    ...parts,
    LazyForEach(source, render) {
      screen.source = source;
      for (let i = screen.start; i < Math.min(source.totalCount(), screen.start + screen.count); ++i) {
        render(source.getData(i), i);
      }
    },
    tokenizeCodeLine(text) {
      screen.codes.push(text);
      return kit.tokenizeCodeLine(text);
    },
  });
  const { ChangesPage: Page } = load('components/ChangesPage.ets', { ...parts, ...block });
  const { page } = changes(Page);
  const prefix = Array.from({ length: 9 }, (_, i) => 'prefix' + i);
  const middle = Array.from({ length: 413 }, (_, i) => 'middle' + i);
  const tail = Array.from({ length: 8 }, (_, i) => 'tail' + i);
  const payload = {
    binary: false, tooLarge: false,
    oldText: [...prefix, 'before', ...middle, 'last', ...tail].join('\n'),
    newText: [...prefix, 'after', ...middle, 'final', ...tail].join('\n'),
  };
  const files = [{ path: 'a' }, { path: 'b' }];
  page.store.gitFileDiff = async (_host, _project, path) => ({ path, ...payload });
  const openFile = (index, ref = null) => page.openDiffAt(index, ref, files);
  const gaps = () => controls(page).filter(c => /unchanged line|未更改/.test(c.label));
  return { screen, page, payload, openFile, gaps };
}

test('commit details retry the chosen revision and ignore earlier reads after reconnect', async () => {
  const { page, env } = changes();
  const status = branch(2, 0);
  page.store.gitFullStatus = async () => status;
  await page.reloadAll();
  const reads = [];
  const late = Promise.withResolvers();
  page.store.gitCommitDetails = async (_, __, oid) => {
    reads.push(oid);
    if (reads.length === 1) throw new Error('private path');
    if (reads.length === 2) return late.promise;
    return { oid, files: [], subject: 'Recovered', body: '', authorName: 'Author' };
  };
  controls(page).find(c => c.label === 'Local-2!').press();
  await tick();
  assert.doesNotMatch(textOn(page), /private path/);
  controls(page).find(c => c.label === 'Retry').press();
  await tick();
  assert.deepEqual(reads, ['0000002', '0000002']);
  env.online = false;
  page.checkConnection();
  env.online = true;
  page.checkConnection();
  page.checkConnection();
  await tick();
  assert.equal(page.selectedCommit?.subject, 'Recovered');
  late.resolve({ oid: '0000002', subject: 'Earlier' });
  await tick();
  assert.equal(page.selectedCommit.subject, 'Recovered');
  assert.deepEqual(reads, ['0000002', '0000002', '0000002']);
  assert.equal(env.writes, 0);
  page.leaveDetail(false);
  env.online = false;
  page.checkConnection();
  env.online = true;
  page.checkConnection();
  await tick();
  assert.equal(reads.length, 3);
});

test('commit recovery does not follow a changed repository or pairing', async () => {
  for (const change of ['repo', 'pairing']) {
    const { page, env } = changes();
    const status = branch(1, 0);
    page.store.gitFullStatus = async () => status;
    await page.reloadAll();
    let reads = 0;
    page.store.gitCommitDetails = async () => { reads++; return null; };
    await page.openCommit(status.commits[0]);
    env.online = false;
    page.checkConnection();
    if (change === 'repo') status.repo = { root: '/other', gitDir: '/other/.git' };
    else page.store.hostPairingKey = () => 'new';
    env.online = true;
    page.checkConnection();
    await tick();
    assert.equal(reads, 1);
    assert.equal(page.selectedCommit, null);
  }
});

test('a docked Changes panel shows the new project instead of the previous commit', async () => {
  const { SessionWorkbenchPanelContent } = load('components/SessionWorkbenchSheet.ets', { ChangesPage });
  const { page } = changes();
  await tick();
  const reads = [];
  page.store.gitFullStatus = async (host, path) => {
    reads.push([host, path]);
    return { ...branch(1, 0), projectPath: path };
  };
  await tick();
  page.store.gitCommitDetails = async () => ({
    oid: '0000001', subject: 'First project', files: [], body: '', authorName: 'Author',
  });
  const panel = open(SessionWorkbenchPanelContent, {
    store: page.store, hostId: 'mac', projectPath: '/first', sessionId: 'mac/one',
    target: { kind: 'changes' }, palette: {}, strings: { language: 'en' },
  });
  textOn(panel);
  await tick();
  controls(panel).find(c => c.label === 'Local-1!').press();
  await tick();
  assert.match(textOn(panel), /First project/);
  panel.projectPath = '/second';
  panel.sessionId = 'mac/two';
  textOn(panel);
  await tick();
  assert.deepEqual(reads, [['mac', '/first'], ['mac', '/second']]);
  assert.doesNotMatch(textOn(panel), /First project/);
});

test('a late commit or file read cannot replace the last selection in Changes', async () => {
  const { page, payload, openFile } = diffPage();
  await tick();
  const first = Promise.withResolvers();
  page.store.gitFileDiff = async (_host, _project, path) =>
    path === 'a' ? first.promise : { path, ...payload };
  const reading = openFile(0, 'older');
  await openFile(1, 'newer');
  first.resolve({ path: 'a', ...payload });
  await reading;
  assert.equal(page.selectedDiff.path, 'b');
  assert.equal(page.selectedDiffRef, 'newer');
  assert.equal(page.selectedDiffIndex, 1);
  page.setSelectedDiff(null);

  const commit = Promise.withResolvers();
  page.store.gitCommitDetails = () => commit.promise;
  const opening = page.openCommit({ oid: 'older' });
  await openFile(1, 'newer');
  commit.resolve({ oid: 'older', files: [] });
  await opening;
  assert.equal(page.selectedCommit, null);
  assert.equal(page.busy, false);
});

test('back from a diff cancels a pending next file even if its reply arrives later', async () => {
  const { page, payload, openFile } = diffPage();
  await tick();
  await openFile(0);
  const next = Promise.withResolvers();
  page.store.gitFileDiff = () => next.promise;
  controls(page).find(c => c.label === '›').press();
  all(page, 'Row').find(row => row.onClick).onClick[0]();
  assert.equal(page.selectedDiff, null);
  next.resolve({ path: 'b', ...payload, oldText: 'before', newText: 'after' });
  await tick();
  assert.equal(page.selectedDiff, null);
  assert.equal(page.busy, false);
});

test('a failed next file read keeps the current diff and explains the failure there', async () => {
  const { page, openFile } = diffPage();
  await tick();
  await openFile(0);
  page.store.gitFileDiff = async () => { throw new Error('private path'); };
  await openFile(1);
  assert.equal(page.selectedDiff.path, 'a');
  assert.match(textOn(page), /Could not load changes/);
  assert.doesNotMatch(textOn(page), /private path/);
});

test('unchanged stretches reveal from the change in batches and survive navigation and refresh per file and ref', async () => {
  const { screen, page, openFile, gaps } = diffPage();
  await tick();
  await openFile(0);
  assert.deepEqual(gaps().map(c => c.label), [
    'Show 6 unchanged lines', 'Show 200 unchanged lines (407 left)', 'Show 5 unchanged lines',
  ]);
  assert.deepEqual(screen.codes.slice(0, 5), ['prefix6', 'prefix7', 'prefix8', 'before', 'after']);
  assert.ok(!screen.codes.includes('middle3'));
  const before = screen.source.totalCount();
  gaps()[1].press();
  assert.equal(screen.source.totalCount(), before + 200);
  assert.deepEqual(gaps().map(c => c.label), ['Show 6 unchanged lines']);
  gaps()[0].press();
  assert.equal(gaps().length, 0);
  screen.start = 207;
  assert.match(gaps()[0].label, /207 left/);
  screen.start = 0;
  await openFile(1);
  assert.equal(gaps().length, 3);
  await openFile(0, 'commit');
  assert.equal(gaps().length, 3);
  page.setSelectedDiff(null);
  textOn(page);
  await page.reloadAll();
  await openFile(0);
  assert.equal(gaps().length, 0);
  screen.start = 207;
  assert.match(gaps()[0].label, /207 left/);
  page.language = 'zh-CN';
  assert.match(gaps()[0].label, /显示 200 行未更改的内容/);
  gaps()[0].press();
  screen.start = 412;
  assert.match(gaps()[0].label, /显示 7 行未更改的内容/);
  gaps()[0].press();
  assert.match(gaps()[0].label, /显示 5 行未更改的内容/);
});

test('only visible lines are tokenized, including the far end of a long replacement and a same-length refresh', async () => {
  const { screen, page, payload, openFile } = diffPage();
  await tick();
  screen.count = 6;
  payload.oldText = '';
  payload.newText = Array.from({ length: 30000 }, (_, i) => 'row' + i).join('\n');
  await openFile(0);
  textOn(page);
  assert.deepEqual(screen.codes, ['row0', 'row1', 'row2', 'row3', 'row4', 'row5']);
  screen.start = 29994;
  screen.codes.length = 0;
  textOn(page);
  assert.equal(screen.codes.at(-1), 'row29999');
  const oldKey = screen.source.getData(29999).key;
  payload.newText = payload.newText.replace('row29999', 'new29999');
  await openFile(0);
  textOn(page);
  assert.notEqual(screen.source.getData(29999).key, oldKey);
  assert.equal(screen.codes.at(-1), 'new29999');
});

test('partial patches keep both hunk headers and never offer to reveal lines the computer omitted', async () => {
  const { screen, page, payload, openFile, gaps } = diffPage();
  await tick();
  payload.tooLarge = true;
  payload.patch = [
    '@@ -1,2 +1,2 @@', '-before', '+after', ' shared',
    '@@ -9000 +9000 @@', '-old', '+new', '\\ No newline at end of file',
  ].join('\n');
  await openFile(0);
  const text = textOn(page);
  assert.ok(text.includes(yuyuUiCopy('en').diffPartialPatchNotice));
  assert.match(text, /@@ -1,2 \+1,2 @@.*@@ -9000 \+9000 @@.*No newline at end of file/);
  assert.deepEqual(screen.codes, ['before', 'after', 'shared', 'old', 'new']);
  assert.deepEqual(gaps(), []);
});

test('a leading gap opens nearest the edit and refreshes the list without accepting stale taps', async () => {
  const { screen, payload, openFile, gaps } = diffPage();
  await tick();
  const same = Array.from({ length: 204 }, (_, i) => 'common' + i);
  payload.oldText = [...same, 'old'].join('\n');
  payload.newText = [...same, 'new'].join('\n');
  await openFile(0);
  const reveal = gaps()[0];
  const source = screen.source;
  let changes = 0;
  const listener = { onDataReloaded: () => changes++ };
  source.registerDataChangeListener(listener);
  reveal.press();
  assert.equal(changes, 1);
  assert.equal(gaps()[0].label, 'Show 1 unchanged line');
  assert.equal(source.getData(1).line.text, 'common1');
  assert.equal(source.getData(203).line.text, 'common203');
  await openFile(1);
  assert.equal(changes, 2);
  reveal.press();
  assert.equal(changes, 2);
  assert.equal(source.getData(1).line.text, 'common201');
  source.unregisterDataChangeListener(listener);
  gaps()[0].press();
  assert.equal(changes, 2);
});

test('a minified line stays readable without constructing thousands of syntax spans', async () => {
  const { screen, page, payload, openFile } = diffPage();
  await tick();
  payload.oldText = '';
  payload.newText = 'x = 1;'.repeat(3000);
  await openFile(0);
  assert.ok(textOn(page).includes(payload.newText));
  assert.deepEqual(screen.codes, []);
});
