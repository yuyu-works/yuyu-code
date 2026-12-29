// The overview with teams: the devices that wait to be let into one, and what became of them.

import test from 'node:test';
import assert from 'node:assert/strict';
import { botWorkAskedInChats } from '../main/ets/state/RequestStore.ts';
import * as model from '../main/ets/yuyu/parity/YuyuNeedModel.ts';
import { needWords } from '../main/ets/yuyu/parity/YuyuNeedText.ts';
import { homeWaitingCount } from '../main/ets/yuyu/YuyuWaitingText.ts';
import * as serverCopy from '../main/ets/yuyu/YuyuServerCopy.ts';
import { yuyuUiCopy } from '../main/ets/yuyu/YuyuUiCopy.ts';
import { waiting } from '../../../yuyu_kit/src/test/asking-store.mjs';
import { all } from '../../../yuyu_kit/src/test/ets-page.mjs';
import { askToJoin, COMPUTER, PHONE } from '../../../yuyu_kit/src/test/team-world.mjs';
import { has, hasNot, look, openTeam, press } from './team-pages.mjs';

const MINUTE = 60_000;
const [THEIRS, OWN] = ['核准唐棠的手机', '核准你的新电脑'];

/**
 * The overview of 林晓, who owns 支付组. A phone of 唐棠 waits to get in, and so does a new computer of 林晓. On the
 * user's Mac a session asks a question and two ask to run a command, unless `isAsking` is false.
 */
async function overview({ enabled = true, isAsking = true } = {}) {
  const team = await openTeam(undefined, 'lin');
  const { app, world, lin, tang, pages } = team;
  const own = await askToJoin(world, lin, { kind: COMPUTER });
  own.expiresAt = new Date(Date.parse(own.expiresAt) - 8 * MINUTE).toISOString();
  const theirs = await askToJoin(world, tang, { invite: 'web' });
  await app.desk.refresh();
  const store = Object.assign(waiting(), {
    reduceMotion: true, doneAgentInboxItems: () => [], overviewResolvedRecords: [], botById() {},
  });
  if (!isAsking) store.globalNeedItems = () => [];
  pages.store = store;
  Object.assign(pages.parts, model, serverCopy, {
    TEAM_INSTANCES: enabled, needWords, homeWaitingCount, yuyuUiCopy, botWorkAskedInChats,
    showsAskedAccess: () => false, stringsFor: () => ({}),
  });
  Object.assign(store, {
    hostsUnread: false, unreadableHostIds: [], agentInboxState: { loadedHosts: {} },
    isHostConnected: () => true, inboxThreads: () => [], pendingBotDeliveries: () => [],
  });
  for (const path of [
    'theme/RoutineStrings.ets', 'theme/OverviewStrings.ets', 'theme/RequestStrings.ets', 'theme/WorkflowStrings.ets', 'components/RequestCopy.ets',
    'components/RequestCardParts.ets', 'components/OverviewReviewTypes.ets', 'components/TeamOverviewParts.ets',
    'yuyu/parity/YuyuNeedPage.ets',
  ]) pages.load(path);
  const page = pages.open('YuyuNeedPage', {
    language: 'zh-CN', onOpenTeam: (...args) => pages.did.push(['let in', ...args].join(' ')),
  });
  return { ...team, own, theirs, store, page, says: () => look(pages, page).replace(/\s+/g, ' ') };
}

test('waiting devices keep their own identities ahead of computer requests', async () => {
  const { page, says, world, pages, own, theirs } = await overview();
  const text = says();
  has(text, THEIRS, OWN);
  assert.ok(text.indexOf(THEIRS) < text.indexOf(OWN));
  assert.equal(page.view.teams.length, 2);
  assert.equal(page.view.waiting.length, 3);
  assert.equal(all(page, 'AccountAvatar').length, 1);
  press(page, THEIRS);
  press(page, OWN);
  assert.deepEqual(pages.did, [theirs, own].map(({ requestId }) => `let in ${world.teamId} ${requestId}`));
});

test('a device alone belongs in Waiting until resolved and stays hidden when teams are disabled', async () => {
  const visible = await overview({ isAsking: false });
  has(visible.says(), THEIRS, OWN);
  assert.equal(visible.page.view.waiting.length, 0);
  const hidden = await overview({ enabled: false, isAsking: false });
  hasNot(hidden.says(), THEIRS, OWN);
  assert.equal(hidden.page.view.teams.length, 0);
});
