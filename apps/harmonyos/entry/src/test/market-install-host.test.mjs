import assert from 'node:assert/strict';
import test from 'node:test';
import { hostModule } from '../../../yuyu_kit/src/test/host-source.mjs';
import { HostCallError } from '../main/ets/state/HostSessions.ts';
import * as market from '../main/ets/state/MarketplaceProtocol.ts';
import * as mcp from '../main/ets/state/McpProtocol.ts';
import * as copy from '../main/ets/yuyu/YuyuMarketText.ts';
import { openApp } from './app-store.mjs';

const { DEFAULT_SETTINGS } = await hostModule('shared/settings.ts');
const { mergeSettings, validateSettingsPatch } = await hostModule('main/settings-schema.ts');

const skill = {
  id: 'kettu:abcdefghij', name: 'calendar', description: 'Search events', source: 'kettu',
  origin: '@example/calendar', version: '1', agents: 'all', on: true,
};
const server = {
  id: 'io.example/calendar', name: 'calendar', title: 'Calendar', source: 'registry',
  version: '1', agents: 'all', on: true,
  spec: { type: 'http', transport: 'streamable-http', url: 'https://calendar.example/mcp', headers: [] },
};

for (const field of ['skills', 'mcp']) {
  for (const legacy of [false, true]) {
    const mode = legacy ? 'a fresh list after the host refuses the edit' : 'one item on the host';
    test('installing ' + field + ' keeps another device’s addition using ' + mode, async () => {
      const { store } = openApp(new Map(), { ...market, ...mcp, ...copy });
      const target = field === 'skills' ? skill : server;
      const other = field === 'skills'
        ? { ...skill, id: 'kettu:klmnopqrst', name: 'other', origin: '@example/other', on: false }
        : { ...server, id: 'io.example/other', name: 'other', toolsOff: ['edit'], on: false };
      const edit = field + 'Edit';
      const calls = [];
      let settings = DEFAULT_SETTINGS;
      const apply = patch => { settings = mergeSettings(settings, validateSettingsPatch(patch)); };
      store.clients.get('h1').call = async ({ method, params }) => {
        if (method === 'market.addSkill') {
          apply({ marketplace: { skillsEdit: { put: [skill] } } });
          return { result: skill };
        }
        if (method === 'settings.get') {
          calls.push('read');
        } else {
          assert.equal(method, 'settings.update');
          const patch = params.patch.marketplace;
          if (patch[edit]) {
            calls.push('edit');
            assert.deepEqual(Object.keys(patch), [edit]);
            assert.deepEqual(patch[edit].put.map(item => item.id), [target.id]);
            // The other device saves after the phone saw the list, before the host handles its edit.
            apply({ marketplace: { [edit]: { put: [other] } } });
            if (legacy) throw new HostCallError('invalid_params', 'Unknown setting "marketplace.' + edit + '"');
          } else {
            calls.push('replace');
            assert.deepEqual(Object.keys(patch), [field]);
          }
          apply(params.patch);
        }
        return { result: { marketplace: structuredClone(settings.marketplace) } };
      };

      if (field === 'skills') {
        await store.installMarketSkill('h1', 'kettu', 'abcdefghij', ['codex'], () => true);
      } else {
        await store.installDiscoverMcpServer('h1', server.id, server.title, server.source, server.version,
          server.spec, ['codex'], async () => false, () => true, () => {});
      }
      const initial = field === 'mcp' ? ['read'] : [];
      assert.deepEqual(calls, initial.concat(legacy ? ['edit', 'read', 'replace'] : ['edit']));
      const rows = settings.marketplace[field];
      assert.equal(rows.length, 2);
      assert.deepEqual(rows.find(row => row.id === other.id), other);
      assert.deepEqual(rows.find(row => row.id === target.id).agents, ['codex']);
    });
  }
}

test('plugin installation sends only the chosen plan and refreshes that computer', async () => {
  const { store, calls } = openApp(new Map(), market);
  const refreshed = [];
  store.refreshHostPlugins = async host => { refreshed.push(host); };
  await store.installInspectedPlugin('h1', 'selected', () => true);
  assert.deepEqual(calls.map(call => [call.method, call.params]), [['plugins.install', { token: 'selected' }]]);
  assert.deepEqual(refreshed, ['h1']);
});
