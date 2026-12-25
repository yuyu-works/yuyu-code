// Marketplace plugin sandbox fact copy reflects fixed network domains and network.custom accurately.

import test from 'node:test';
import assert from 'node:assert/strict';

import {
  buildBeforeYouInstallFacts,
  parseInspectedPluginPlan,
} from '../main/ets/index.ts';

function makePluginItem() {
  return {
    id: 'demo-plugin',
    kind: 'plugin',
    source: 'community',
    name: 'Demo Plugin',
    description: 'Plugin with sandboxed script',
    publisher: 'demo',
    slug: 'demo-plugin',
    official: false,
    trust: 'community',
    version: '1.0.0',
    installs: 10,
    updatedAt: '2026-12-20T00:00:00Z',
    visibility: 'public',
    iconDataUrl: null,
    locales: {},
    steps: [],
    waits: [],
    addsSummary: [],
    platformHint: null,
    actionVerb: 'install',
    installed: false,
    repositoryUrl: null,
    websiteUrl: null,
    license: null,
    allowedTools: [],
    runsHint: null,
  };
}

function sandboxSubtitle(permissions, language) {
  const plan = parseInspectedPluginPlan({
    token: 'tok_sandbox',
    contents: {
      name: 'demo-plugin',
      title: 'Demo Plugin',
      description: 'Plugin with sandboxed script',
      script: { entry: 'index.js' },
      permissions,
    },
  });
  assert.ok(plan !== null);
  const facts = buildBeforeYouInstallFacts(makePluginItem(), null, plan, null, 'Mac Studio', language);
  const sandbox = facts.find((f) => f.id === 'sandbox');
  assert.ok(sandbox !== undefined);
  return sandbox.subtitle;
}

// network.custom allows addresses entered in Bot channel connections as well as plugin settings,
// so the copy intentionally avoids narrowing this to plugin settings alone.
test('mentions addresses entered for the plugin when fixed domains and network.custom are both declared', () => {
  const perms = ['tools', 'network:api.example.com', 'network:*.cdn.example.com', 'network.custom'];
  assert.equal(
    sandboxSubtitle(perms, 'zh-CN'),
    '仅可访问 api.example.com, *.cdn.example.com，以及你给它填的地址。',
  );
  assert.equal(
    sandboxSubtitle(perms, 'en'),
    'It can reach api.example.com, *.cdn.example.com, and the addresses you enter for it.',
  );
});

test('describes addresses entered for the plugin when only network.custom is declared', () => {
  const perms = ['tools', 'network.custom'];
  assert.equal(
    sandboxSubtitle(perms, 'zh-CN'),
    '仅可访问你给它填的地址。',
  );
  assert.equal(
    sandboxSubtitle(perms, 'en'),
    'It can reach only the addresses you enter for it.',
  );
});

test('keeps existing sandbox copy when network.custom is not declared', () => {
  assert.equal(
    sandboxSubtitle(['network:api.example.com'], 'zh-CN'),
    '仅可访问 api.example.com。',
  );
  assert.equal(
    sandboxSubtitle(['network:api.example.com'], 'en'),
    'It can reach api.example.com and nothing else.',
  );
  assert.equal(
    sandboxSubtitle(['tools'], 'zh-CN'),
    '仅能访问声明的权限范围。',
  );
  assert.equal(
    sandboxSubtitle(['tools'], 'en'),
    'Reaches only what its declared permissions allow.',
  );
});
