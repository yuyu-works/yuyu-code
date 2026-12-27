// Installing an agent through AppStore waits for agents.install to finish, re-checks its status
// via agents.check, and registers the default agent only when newly installed and unregistered.

import test from 'node:test';
import assert from 'node:assert/strict';
import { openApp } from './app-store.mjs';

function agentJson(overrides = {}) {
  return {
    id: 'codex',
    name: 'Codex',
    harnessId: 'codex',
    harnessName: 'Codex',
    isDefault: true,
    registered: false,
    uninstalled: false,
    hidden: false,
    disabled: false,
    state: 'not-installed',
    package: null,
    cli: { installed: null, method: null, update: null },
    installMethods: [{ id: 'npm', label: 'npm', command: 'npm i -g @openai/codex', available: true }],
    task: null,
    ...overrides,
  };
}

/** Connects AppStore to a scripted host whose replies go through LiveSessions' real decoder. */
function harnessApp(handler) {
  const app = openApp();
  const wire = app.store.clients.get('h1').wire;
  app.store.clients.set('h1', {
    wire,
    async call(req) {
      app.calls.push({ method: req.method, params: req.params });
      const result = await handler(req);
      const update = wire.receive({ type: 'response', id: req.id, ok: true, result });
      if (update) app.store.receiveUpdate('h1', update);
      return update;
    },
  });
  return app;
}

test('installHostAgentMethod waits until install finishes, checks status, and registers the harness', async () => {
  let finishInstall;
  const installStarted = new Promise((resolve) => {
    finishInstall = resolve;
  });
  let releaseInstall;
  const installGate = new Promise((resolve) => {
    releaseInstall = resolve;
  });
  let installed = false;
  let registered = false;

  const app = harnessApp(async (req) => {
    if (req.method === 'agents.install') {
      finishInstall();
      await installGate;
      installed = true;
      return null;
    }
    if (req.method === 'settings.update') {
      if (req.params?.patch?.agents?.codex?.enabled === true) registered = true;
      return {};
    }
    if (req.method === 'agents.check' || req.method === 'agents.list') {
      return [agentJson({
        state: installed ? 'available' : 'not-installed',
        registered,
        cli: installed ? { installed: { path: '/usr/local/bin/codex', version: '1.0.0', problem: null } } : { installed: null },
      })];
    }
    return {};
  });

  const pending = app.store.installHostAgentMethod('h1', 'codex', 'npm');
  await installStarted;
  // Must not write settings before agents.install finishes.
  assert.deepEqual(app.calls.map((c) => c.method), ['agents.install']);
  releaseInstall();
  await pending;

  assert.deepEqual(
    app.calls.map((c) => [c.method, c.params]),
    [
      ['agents.install', { agentId: 'codex', method: 'npm' }],
      ['agents.check', { agentId: 'codex' }],
      ['settings.update', { patch: { agents: { codex: { enabled: true } } } }],
      ['agents.list', {}],
    ],
  );
  assert.deepEqual(app.store.hostAgentsByHost.h1.map((a) => a.id), ['codex']);
});

test('installHostAgent shares the same post-install registration path', async () => {
  let installed = false;
  let registered = false;
  const app = harnessApp(async (req) => {
    if (req.method === 'agents.install') {
      installed = true;
      return null;
    }
    if (req.method === 'settings.update') {
      if (req.params?.patch?.agents?.['claude-code']?.enabled === true) registered = true;
      return {};
    }
    if (req.method === 'agents.check' || req.method === 'agents.list') {
      return [agentJson({
        id: 'claude-code',
        name: 'Claude Code',
        harnessId: 'claude-code',
        harnessName: 'Claude Code',
        state: installed ? 'available' : 'not-installed',
        registered,
        package: { name: '@anthropic-ai/claude-agent-sdk', version: '1.0.0', installed: false, isSdk: true },
        cli: installed ? { installed: { path: '/usr/local/bin/claude', version: '2.1.0', problem: null } } : { installed: null },
      })];
    }
    return {};
  });

  await app.store.installHostAgent('h1', 'claude-code');
  assert.deepEqual(
    app.calls.map((c) => c.method),
    ['agents.install', 'agents.check', 'settings.update', 'agents.list'],
  );
  assert.deepEqual(app.calls[2].params, { patch: { agents: { 'claude-code': { enabled: true } } } });
});

test('failed install does not check or register the agent', async () => {
  const app = harnessApp(async (req) => {
    if (req.method === 'agents.install') throw new Error('install failed');
    return {};
  });

  await assert.rejects(app.store.installHostAgentMethod('h1', 'codex', 'npm'), /install failed/);
  assert.deepEqual(app.calls.map((c) => c.method), ['agents.install']);
});

test('cancelled, already registered, disabled, uninstalled, or still-running agents are not registered', async () => {
  const cases = [
    ['cancelled CLI install', agentJson({ state: 'not-installed', registered: false })],
    ['cancelled package install', agentJson({
      id: 'pi', name: 'Pi', harnessId: 'pi', state: 'available', registered: false,
      package: { name: '@kettu/pi-acp', version: '1.0.0', installed: false }, cli: null,
    })],
    ['already registered', agentJson({ state: 'available', registered: true })],
    ['legacy host omitting registered', (() => {
      const legacy = agentJson({ state: 'available' });
      delete legacy.registered;
      return legacy;
    })()],
    ['user turned off', agentJson({ state: 'available', registered: false, disabled: true })],
    ['still uninstalled', agentJson({ state: 'available', registered: false, uninstalled: true })],
    ['task still running', agentJson({
      state: 'available', registered: false, task: { kind: 'install', state: 'running', command: 'npm i', error: null },
    })],
    ['task failed', agentJson({
      state: 'available', registered: false, task: { kind: 'install', state: 'failed', command: 'npm i', error: 'exit 1' },
    })],
  ];

  for (const [label, checked] of cases) {
    const app = harnessApp(async (req) => {
      if (req.method === 'agents.install') return null;
      if (req.method === 'agents.check' || req.method === 'agents.list') return [checked];
      return {};
    });

    await app.store.installHostAgentMethod('h1', checked.id);
    assert.deepEqual(
      app.calls.map((c) => c.method),
      ['agents.install', 'agents.check', 'agents.list'],
      label,
    );
  }
});

test('reinstalling an uninstalled harness takes it back first and skips agents.install when program is still present', async () => {
  let uninstalled = true;
  let registered = false;
  const app = harnessApp(async (req) => {
    if (req.method === 'settings.update') {
      const patch = req.params?.patch?.agents?.codex;
      if (patch?.uninstalled === false) uninstalled = false;
      if (patch?.enabled === true) registered = true;
      return {};
    }
    if (req.method === 'agents.check' || req.method === 'agents.list') {
      return [agentJson({
        state: uninstalled ? 'not-installed' : 'available',
        uninstalled,
        registered,
        cli: uninstalled ? { installed: null } : { installed: { path: '/usr/local/bin/codex', version: '1.0.0', problem: null } },
      })];
    }
    return {};
  });
  // Seed cached uninstalled status.
  app.store.allAgentsByHost = {
    h1: [{
      id: 'codex', name: 'Codex', harnessId: 'codex', state: 'not-installed',
      registered: false, uninstalled: true, cliInstalled: false, hasInstallMethods: true,
    }],
  };

  await app.store.installHostAgentMethod('h1', 'codex', 'npm');
  assert.deepEqual(
    app.calls.map((c) => [c.method, c.params]),
    [
      ['settings.update', { patch: { agents: { codex: { uninstalled: false } } } }],
      ['agents.check', { agentId: 'codex' }],
      ['settings.update', { patch: { agents: { codex: { enabled: true } } } }],
      ['agents.list', {}],
    ],
  );
});

test('reinstalling an uninstalled harness whose program is missing takes it back, installs, checks, and registers', async () => {
  let uninstalled = true;
  let installed = false;
  let registered = false;
  const app = harnessApp(async (req) => {
    if (req.method === 'settings.update') {
      const patch = req.params?.patch?.agents?.codex;
      if (patch?.uninstalled === false) uninstalled = false;
      if (patch?.enabled === true) registered = true;
      return {};
    }
    if (req.method === 'agents.install') {
      installed = true;
      return null;
    }
    if (req.method === 'agents.check' || req.method === 'agents.list') {
      return [agentJson({
        state: !uninstalled && installed ? 'available' : 'not-installed',
        uninstalled,
        registered,
        cli: !uninstalled && installed ? { installed: { path: '/usr/local/bin/codex', version: '1.0.0', problem: null } } : { installed: null },
      })];
    }
    return {};
  });
  app.store.allAgentsByHost = {
    h1: [{
      id: 'codex', name: 'Codex', harnessId: 'codex', state: 'not-installed',
      registered: false, uninstalled: true, cliInstalled: false, hasInstallMethods: true,
    }],
  };

  await app.store.installHostAgentMethod('h1', 'codex', 'npm');
  assert.deepEqual(
    app.calls.map((c) => [c.method, c.params]),
    [
      ['settings.update', { patch: { agents: { codex: { uninstalled: false } } } }],
      ['agents.check', { agentId: 'codex' }],
      ['agents.install', { agentId: 'codex', method: 'npm' }],
      ['agents.check', { agentId: 'codex' }],
      ['settings.update', { patch: { agents: { codex: { enabled: true } } } }],
      ['agents.list', {}],
    ],
  );
});
