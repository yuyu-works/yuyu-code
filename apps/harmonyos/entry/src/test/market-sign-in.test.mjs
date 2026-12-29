import test from 'node:test';
import assert from 'node:assert/strict';
import * as kit from '../../../yuyu_kit/src/main/ets/index.ts';
import { load } from '../../../yuyu_kit/src/test/ets-page.mjs';
import { friendlyServiceErrorWords } from '../main/ets/state/ErrorWords.ts';
import * as protocol from '../main/ets/state/McpProtocol.ts';

const { McpConnectSheet } = load('components/McpImportSheet.ets', { ...kit, ...protocol, friendlyServiceErrorWords });
let sheet;
const { McpServerPage } = load('pages/McpServerPage.ets', {
  ...kit, ...protocol, friendlyServiceErrorWords, McpConnectSheet: props => { sheet = Object.assign(new McpConnectSheet.struct(), props); },
});
const url = 'https://example.org/mcp';
const server = (spec = {}) => protocol.parseMcpLibraryServer({
  id: 'test', name: 'Example', future: 3, spec: {
    type: 'http', url, headers: [{ name: 'Custom', input: true }], extension: true, ...spec,
  },
});

function pageWith(spec, requestHost) {
  const page = Object.assign(new McpServerPage.struct(), {
    hostId: 'A', serverId: 'test', strings: { language: 'en' }, server: server(spec), alive: true,
    store: { requestHost, fetchMcpLibraryServers: async () => [page.server] },
  });
  return page;
}

test('sign-in skips local commands and known flows, and writes the flow without dropping fields', async () => {
  const s = server({ oauth: { extra: 1 } });
  s.spec.oauthFlow = 'browser';
  const saved = protocol.encodeMcpLibraryServerForPut(s);
  assert.deepEqual(saved.spec.oauth, { extra: 1, flow: 'browser' });
  assert.deepEqual(s.raw.spec.oauth, { extra: 1 });
  assert.equal(saved.future, 3);
  let requests = 0;
  for (const spec of [{ type: 'stdio' }, { oauth: { flow: 'device' } }, { url: '' }]) {
    const page = pageWith(spec, () => { requests++; });
    await page.signInAction();
    assert.equal(page.connectSheetOpen, !!spec.oauth);
  }
  assert.equal(requests, 0);
});

test('one host probe without headers, then explicit confirmation and a successful save before connecting', async () => {
  for (const flow of ['browser', 'device']) {
    const requests = [];
    const page = pageWith({}, async (...args) => {
      requests.push(args);
      return { oauth: { flow } };
    });
    await Promise.all([page.signInAction(), page.signInAction()]);
    assert.deepEqual(requests, [['A', 'market.detectSignIn', { url, headers: [] }]]);
    assert.equal(page.connectSheetOpen, false);
    const logins = [];
    page.store.marketConnect = async (...args) => { logins.push(args); return null; };
    let writes = 0;
    page.store.putMcpLibraryServers = async (id, [updated]) => {
      writes++;
      assert.equal(id, 'A');
      const saved = protocol.encodeMcpLibraryServerForPut(updated);
      assert.deepEqual(saved.spec, { ...page.server.raw.spec, oauth: { flow } });
      if (writes === 1) throw new Error('denied');
    };
    await page.signInAction();
    assert.equal(page.connectSheetOpen, false);
    assert.equal(page.errorText, 'denied');
    assert.deepEqual(logins, []);
    await page.signInAction();
    assert.equal(page.connectSheetOpen, true);
    assert.equal(page.server.spec.oauthFlow, flow);
    assert.equal(writes, 2);
    page.ConnectSheetBuilder();
    await sheet.beginConnect();
    assert.deepEqual(logins, [['A', 'test', flow === 'browser']]);
  }
});

test('empty, invalid and unsupported probes are retryable without guessing a flow', async () => {
  const replies = [null, { oauth: { flow: 'other' } }, new Error('offline'), new Error('unknown_method'), { oauth: null }];
  const page = pageWith({}, async () => {
    const reply = replies.shift();
    if (reply instanceof Error) throw reply;
    return reply;
  });
  for (const state of ['failed', 'failed', 'failed', 'failed', 'agent']) {
    await page.signInAction();
    assert.equal(page.detection, state);
    assert.equal(page.connectSheetOpen, false);
  }
});

test('a probe cannot follow a changed host, server or URL', async () => {
  for (const change of [p => p.hostId = 'B', p => p.serverId = 'new', p => p.server = server({ url: url + '/other' })]) {
    const probe = Promise.withResolvers();
    const page = pageWith({}, () => probe.promise);
    const pending = page.signInAction();
    change(page);
    probe.resolve({ oauth: { flow: 'browser' } });
    await pending;
    assert.equal(page.signInFlow(), undefined);
    assert.equal(page.connectSheetOpen, false);
  }
});
