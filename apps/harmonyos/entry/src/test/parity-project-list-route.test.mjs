import assert from 'node:assert/strict';
import test from 'node:test';
import { projectListView, projectPanels } from '../main/ets/yuyu/parity/YuyuProjectListModel.ts';
import { fixture, host, helper, summary, project } from './home-route-fixture.mjs';

test('project status follows the requested computer, never the sidebar filter', () => {
  const { scope, store, render } = fixture('ProjectList', { hosts: [host('a'), host('b')], selectedHostId: 'b',
    hostProjectsByHost: { a: [project], b: [project] }, sessions: [summary('b', 'work')] });
  const view = () => projectListView(render().input, '', 100);
  scope.ready = false;
  store.sessionListReads = {};
  assert.equal(view().state, 'reading');
  store.failedListHosts = ['a'];
  assert.equal(view().state, 'failed');
  store.hosts = [{ ...host('a'), signal: 'offline' }, host('b')];
  assert.equal(view().state, 'offline');
  assert.deepEqual(projectPanels(render().input), []);
  store.hosts = [host('a'), host('b')];
  store.failedListHosts = ['b'];
  scope.ready = true;
  assert.equal(view().state, 'empty');
  store.sessions = store.sessions.concat(summary('a', 'work', { projectPath: '/added' }));
  assert.equal(view().state, 'ready');
  assert.equal(view().total, 1);
  assert.equal(view().groups[0].rows[0].id, 'a/work');
  store.hosts = [{ ...host('a'), connectionReason: 'update_host' }];
  assert.deepEqual(projectPanels(render().input), []);
  scope.server = 'other';
  store.sessions = [];
  store.hosts = [];
  assert.equal(view().state, 'failed');
  assert.equal(view().total, 0);
});

test('worker, Bot, project, scratch and archive destinations preserve their distinct identities', () => {
  const { store, page, calls, render } = fixture('ProjectList', {
    hosts: [host('a'), host('b')], bots: [helper('a'), helper('b')],
    botSessions: ['first', 'second'].map(name => summary('a', name, {
      origin: 'bot_work', bot: { botId: 'bot', homeHostId: 'b' }, projectPath: '/added',
    })),
  });
  const input = render().input;
  const row = projectListView(input, '', 100).groups[0].rows[0];
  assert.equal(row.batch, 2);
  page.onSwitchProject = total => calls.push(['switch', total]);
  render().onSwitchProject('a', '/code', 2);
  render().onSwitchProject('b', '/code', 9);
  assert.deepEqual(calls.splice(0), [['switch', 2]]);
  render().onOpenBotWork(row.hostId, row.id, input.path, row.dispatchedBy.hostId);
  render().onOpenArchived('a', '/code');
  page.path = '';
  store.sessions = [summary('a', 'scratch', { scratch: true })];
  assert.equal(projectListView(render().input, '', 100).total, 1);
  render().onNewSession('a', null);
  render().onOpenArchived('a', null);
  render().onOpenArchived('a', '/code');
  assert.deepEqual(calls, [['chats', 'b', 'bot', 'sent', 'a', '/code'], ['archived', 'a', '/code'],
    ['new', 'a', null], ['archived', 'a', '']]);
});

test('a project retry is scoped to the current computer and unavailable while locked', () => {
  const { render, scope, calls, store } = fixture('ProjectList', {
    hosts: [host('a'), host('b')], failedListHosts: ['a', 'b'], selectedHostId: 'b',
  });
  const retry = render().onRetry;
  retry('b');
  scope.locked = true;
  retry('a');
  scope.locked = false;
  store.hosts = [host('b')];
  retry('a');
  assert.deepEqual(calls, []);
});
