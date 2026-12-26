import assert from 'node:assert/strict';
import test from 'node:test';
import * as protocol from '../../../entry/src/main/ets/state/PluginPanelProtocol.ts';

const url = 'https://Docs.example.org:443/task/42/?q=secret#notes';
const pattern = 'https://docs.example.org/task/{id}';
const source = (pluginId, patterns = [pattern]) => ({
  pluginId, title: pluginId, links: [{ id: 'task', patterns }],
});

test('plugin links respect declaration order, HTTPS authorities and whole path segments', () => {
  const match = (href, rule = pattern) => protocol.matchPluginLink([source('first', [rule])], href);
  assert.equal(protocol.matchPluginLink([], url), undefined);
  assert.deepEqual(protocol.matchPluginLink([source('first'), source('second')], url),
    { pluginId: 'first', title: 'first', link: 'task', url });
  for (const href of [
    'http://docs.example.org/task/42', 'https://docs.example.org.evil.org/task/42',
    'https://docs.example.org@other.example.org/task/42', 'https://me:pw@docs.example.org/task/42',
    'https://me@docs.example.org/task/42', 'https://docs.example.org:444/task/42',
    'https://docs.example.org/task/42/details', 'https://docs.example.org/task//',
    'https://docs.example.org/task/../42', 'https://docs.example.org/task/?42',
  ]) assert.equal(match(href), undefined, href);
  assert.ok(match(url, 'https://*.example.org/task/*/'));
  assert.ok(match(url, 'https://docs.example.org/task/*/**'));
  assert.ok(match('https://a.b.example.org/task/1/2', 'https://*.example.org/task/**'));
  for (const host of ['example.org', 'aexample.org', '.example.org']) {
    assert.equal(match('https://' + host + '/task/1', 'https://*.example.org/task/**'), undefined);
  }
  const invalid = ['http://docs.example.org/**', 'https://*.org/**', 'https://docs.example.org:443/**',
    ...['**/*', '{x}/{x}', '{Bad}/*', 'task/**/**', 'task/*?q', 'task/{1}', 'task//**', '../**',
      'task/*#', 'task/{x-y}', 'task/4*', 'task/' + 'a'.repeat(200)].map(p => 'https://docs.example.org/' + p)];
  assert.deepEqual(protocol.parsePluginLinks([{ id: 'task', patterns: invalid }, null, {},
    { id: 'Bad', patterns: [pattern] }, { id: 'item', patterns: [12, ...invalid, pattern] }]),
    [{ id: 'item', patterns: [pattern] }]);
  assert.equal(protocol.matchPluginLink([{ ...source('first'), links: [
    { id: 'skip', patterns: [invalid[0]] }, { id: 'next', patterns: [pattern] }, ...source('first').links,
  ] }], url).link, 'next');
});

test('link cards keep plain text, omit empty fields and reject malformed results', () => {
  const parse = protocol.parsePluginLinkResult;
  const card = { title: '<b>Task</b>', subtitle: 'Notes', body: '[link](https://example.org)',
    badges: [{ text: 'Done', tone: 'success' }, { text: ' ' }],
    fields: [{ label: 'Owner', value: 'Jo' }, { label: 'Empty', value: ' ' }] };
  assert.deepEqual(parse({ ok: true, card }), { card: {
    ...card, badges: [card.badges[0]], fields: [{ label: 'Owner', value: 'Jo', mono: false }],
  } });
  for (const value of [null, {}, { ok: true }, { ok: 1, card }, { ok: true, card: { title: ' ' } },
    { ok: true, card: { title: 1 } }, { ok: false, card }]) {
    assert.deepEqual(parse(value), { error: 'invalid' });
  }
  for (const code of ['disabled', 'not_found', 'permission_denied', 'timeout']) {
    assert.deepEqual(parse({ ok: false, error: { code } }), { error: code });
  }
});
