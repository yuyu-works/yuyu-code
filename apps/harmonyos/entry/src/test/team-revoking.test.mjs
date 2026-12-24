// The card that asks whether a device of the user should go out of a team, over a pretend server.

import test from 'node:test';
import assert from 'node:assert/strict';
import { reply, SECOND } from '../../../yuyu_kit/src/test/company-server.mjs';
import { appOf, SHANQUE } from '../../../yuyu_kit/src/test/team-app.mjs';
import { hexOf } from '../../../yuyu_kit/src/test/team-ids.mjs';
import { COMPUTER, person, PHONE } from '../../../yuyu_kit/src/test/team-world.mjs';
import { TeamRevokeFlow } from '../main/ets/yuyu/YuyuTeamRevoke.ts';
import { calm, membership, screenOf } from './team-flows.mjs';

const LOOK = 4 * SECOND;
const IS_YOU = 'confirm 确认是你本人，再注销这台设备';
const LOST = '它拿不到新内容了，一联网就会清掉存下的。团队密钥也会自动更新。找回来的话，要重新核准。';
const isCommit = ({ method, path }) => method === 'POST' && path.endsWith('/chain');

/** 陈默 is in the team with a computer and this phone, or 林晓 is, who owns it. */
async function devices({ name = 'chen', before = () => {}, language = 'zh-CN' } = {}) {
  const team = await appOf(name, SHANQUE, before);
  const { app, world } = team;
  const screen = await screenOf(app, world, language);
  const computer = name === 'lin' ? world.computer : team.chenComputer;
  return {
    ...team, computer, screen, tap: (label) => screen.tap(label), pass: (ms) => screen.passes(ms),
    /** The card for a device, once the list of the phone is up to date. */
    ask: async ({ id }) => {
      await app.desk.refresh();
      await screen.passes(0);
      screen.flows.open(new TeamRevokeFlow(screen.flows, world.teamId, id));
      return screen.shows('revoke');
    },
    isOut: ({ id }) => world.team.state.devices.get(hexOf(id)).revoked,
  };
}

test('a device goes once the user has shown that it is them', async () => {
  const { app, ask, computer, isOut, screen, tap } = await devices();
  assert.deepEqual(await ask(computer), ['注销这台电脑？', LOST, '取消', '注销']);
  assert.deepEqual([screen.view.isCard, screen.view.buttons.map(({ look }) => look)], [true, ['subtle', 'danger']]);
  tap('注销');
  assert.deepEqual(screen.lines.slice(2), ['取消', '[正在注销]']);
  await screen.shows('');
  assert.deepEqual([isOut(computer), screen.did], [true, [IS_YOU]]);
  assert.deepEqual(app.team().content.devices.map(({ id }) => id), [app.team().deviceId]);
});

test('nothing goes that the user keeps, or when nobody knows whether it is them', async () => {
  const { ask, computer, isOut, screen, tap, world } = await devices();
  await ask(computer);
  tap('取消');
  await screen.shows('');
  await ask(computer);
  screen.identity = 'no';
  tap('注销');
  await calm();
  assert.deepEqual([screen.view.id, screen.lines.at(-1), isOut(computer)], ['revoke', '注销', false]);
  assert.equal(world.seen.filter(isCommit).length, 0);
  // Unlike letting a device in, that needs no screen lock.
  screen.identity = 'no-lock';
  tap('注销');
  await screen.shows('');
  assert.equal(isOut(computer), true);
});

test('this phone can go as well', async () => {
  const { app, ask, device, isOut, screen, tap } = await devices();
  assert.deepEqual(await ask(device), [
    '注销这台手机？', '这台手机上的团队密钥会清掉。你自己的电脑和会话不受影响。', '取消', '注销',
  ]);
  tap('注销');
  await screen.shows('');
  assert.deepEqual([isOut(device), app.team().farewell.reason], [true, 'revoked']);
});

test('the last device says how to come back', async () => {
  for (const [name, back] of [
    ['chen', '注销以后，要找所有者或管理员核对安全码才能回来。'], ['lin', '注销以后，要用团队恢复码才能回来。先确认恢复码在手边。'],
  ]) {
    const { ask, computer, device, isOut, screen, tap, world } = await devices({ name });
    await world.revoke(computer, device);
    assert.deepEqual(await ask(device), ['这是你最后一台核准过的设备', back, '取消', '仍然注销']);
    tap('仍然注销');
    await screen.shows('');
    assert.equal(isOut(device), true);
  }
});

test('the user hears of another team where the same device may be', async () => {
  for (const [model, isAlike] of [['HUAWEI P60', true], ['', true], ['HUAWEI Mate X5', false]]) {
    let other = null;
    let lost = null;
    const { ask, isOut, screen, tap } = await devices({
      name: 'lin',
      before: async (made) => {
        const { lin, world } = made;
        other = await membership(made);
        lost = await world.addDevice(lin, world.computer, { kind: PHONE });
        world.deviceNames.set(lost.id, { deviceName: '旧手机', deviceModel: 'HUAWEI P60' });
        const there = await other.addDevice(lin, other.computer, { kind: PHONE });
        if (model !== '') other.deviceNames.set(there.id, { deviceName: '旧手机', deviceModel: model });
      },
    });
    await ask(lost);
    tap('注销');
    if (isAlike) {
      assert.deepEqual(await screen.shows('revoked'), [
        '注销好了', '你还在会员组。这台手机在那边也要注销一次。', '去会员组', '完成',
      ]);
      assert.equal(screen.view.isCard, true);
      tap('去会员组');
    }
    await screen.shows('');
    assert.deepEqual([isOut(lost), screen.did], [true, [IS_YOU, ...(isAlike ? [`open ${other.teamId} devices`] : [])]]);
  }
});

test('this phone is in the other team too, unless it is not approved there', async () => {
  for (const isIn of [true, false]) {
    const { ask, device, isOut, screen, tap } = await devices({ before: (made) => membership(made, isIn) });
    await ask(device);
    tap('注销');
    if (isIn) {
      assert.equal((await screen.shows('revoked'))[1], '你还在会员组。这台手机在那边也要注销一次。');
      tap('完成');
    }
    await screen.shows('');
    assert.deepEqual([isOut(device), screen.did], [true, [IS_YOU]]);
  }
});

test('while the team is paused or restored nothing goes, and the card says why', async () => {
  for (const [why, hold] of [
    ['公司正在恢复服务器', async (world) => { world.isRestoring = true; }],
    ['团队操作已暂停以保护安全', (world) => world.replaceLast(world.team)],
  ]) {
    const { ask, computer, world } = await devices();
    await hold(world);
    assert.deepEqual(await ask(computer), ['注销这台电脑？', LOST, why, '取消', '[注销]']);
  }
});

test('a sign-in that has ended comes first', async () => {
  const { ask, computer, isOut, pass, screen, tap, world } = await devices();
  await ask(computer);
  world.answer = async () => reply(401, { error: 'invalid_token' });
  tap('注销');
  assert.deepEqual(await screen.shows('sign-in'), ['山雀内网的登录过期了', '重新登录', '以后再说']);
  assert.equal(screen.view.isCard, true);
  world.answer = null;
  tap('重新登录');
  await pass(0);
  assert.deepEqual((await screen.shows('revoke')).slice(2), ['取消', '注销']);
  assert.equal(isOut(computer), false);
  tap('注销');
  await screen.shows('');
  assert.deepEqual([isOut(computer), screen.did], [true, [IS_YOU, 'sign in', IS_YOU]]);
});

test('it goes on by itself once the server can be reached, or has its new keys', async () => {
  const { app, ask, computer, isOut, pass, screen, tap, world } = await devices();
  await ask(computer);
  app.broken = () => new TypeError('no network');
  tap('注销');
  await screen.says('连不上山雀内网，连上以后接着来。');
  assert.deepEqual(screen.lines.slice(-2), ['取消', '[正在注销]']);
  app.broken = null;
  world.rekeys.push({ id: '1', reason: 'member_removed', createdAt: new Date(world.time).toISOString() });
  await pass(LOOK);
  await screen.says('团队正在更新密钥，做完会接着注销。');
  world.rekeys.length = 0;
  await pass(LOOK);
  await screen.shows('');
  assert.deepEqual([isOut(computer), screen.did], [true, [IS_YOU]]);
});

test('when others keep changing the team the user tries once more', async () => {
  const { ask, computer, isOut, screen, tap, world } = await devices();
  await ask(computer);
  let others = 0;
  world.answer = async (request) => {
    if (isCommit(request)) await world.join(person(`第 ${++others} 位`));
    return null;
  };
  tap('注销');
  await screen.says('刚才有别人也在改团队。再点一次。');
  assert.deepEqual([screen.lines.at(-1), others, isOut(computer)], ['注销', 2, false]);
  world.answer = null;
  tap('注销');
  await screen.shows('');
  assert.equal(isOut(computer), true);
});

test('a device that went without the user leaves nothing to ask', async () => {
  const { app, ask, chen, chenComputer, pass, screen, world } = await devices();
  const tablet = await world.addDevice(chen, chenComputer, { kind: COMPUTER });
  await ask(tablet);
  await world.revoke(tablet);
  await app.desk.refresh();
  await pass(0);
  await screen.shows('');
  screen.flows.open(new TeamRevokeFlow(screen.flows, world.teamId, tablet.id));
  assert.deepEqual([screen.view, screen.flows.isOpen], [null, false]);
});

test('the card speaks English as well', async () => {
  const { ask, computer } = await devices({ language: 'en' });
  assert.deepEqual(await ask(computer), [
    'Revoke this computer?', 'It gets nothing new, and clears what it saved as soon as it’s online. Team keys update ' +
      'on their own. If you find it, approve it again.', 'Cancel', 'Revoke',
  ]);
});

test('a revoke reply cannot close the card opened after leaving it', async () => {
  const { app, ask, computer, device, screen, tap } = await devices();
  const reply = Promise.withResolvers();
  const sent = Promise.withResolvers();
  app.desk.revoke = (_teamId, ids) => {
    sent.resolve(ids);
    return reply.promise;
  };

  await ask(computer);
  tap('注销');
  assert.deepEqual(await sent.promise, [computer.id]);
  screen.flows.close();
  await ask(device);
  reply.resolve(null);
  await calm();

  assert.equal(screen.view?.id, 'revoke');
  assert.equal(screen.view?.title, '注销这台手机？');
});
