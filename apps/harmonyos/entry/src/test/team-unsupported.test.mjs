import test from 'node:test';
import assert from 'node:assert/strict';

import { NotificationButtons } from '../main/ets/state/NotificationActions.ts';
import { yuyuTeamUnsupportedBody, yuyuTeamUnsupportedCopy } from '../main/ets/yuyu/YuyuTeamText.ts';

test('YuyuTeamText provides clear bilingual copy without upstream brand names', () => {
  for (const lang of ['zh-CN', 'zh-Hans', 'en', 'en-US']) {
    const copy = yuyuTeamUnsupportedCopy(lang);
    assert.ok(copy.navTitle.length > 0);
    assert.ok(copy.title.length > 0);
    assert.ok(copy.privacyNote.length > 0);
    assert.ok(copy.backLabel.length > 0);
    assert.ok(copy.dismissLabel.length > 0);
    for (const target of ['team', 'invite', 'project']) {
      const body = yuyuTeamUnsupportedBody(lang, target);
      assert.ok(body.length > 0, `${lang}/${target} body should be non-empty`);
      assert.equal(/kettu/i.test(body), false, `${lang}/${target} body must not mention Kettu`);
    }
    assert.equal(/kettu/i.test(copy.title), false);
    assert.equal(/kettu/i.test(copy.privacyNote), false);
  }

  assert.equal(yuyuTeamUnsupportedCopy('zh-CN').title, '这个版本还不支持团队');
  assert.equal(yuyuTeamUnsupportedCopy('en').title, "Teams aren't supported in this version");
  assert.notEqual(
    yuyuTeamUnsupportedBody('zh-CN', 'invite'),
    yuyuTeamUnsupportedBody('zh-CN', 'project')
  );
  assert.notEqual(
    yuyuTeamUnsupportedBody('en', 'invite'),
    yuyuTeamUnsupportedBody('en', 'project')
  );
});

test('NotificationButtons routes incoming team and project deep links to team_unsupported safely', () => {
  const buttons = new NotificationButtons();
  const invite = buttons.receive(
    'yuyu://team/invite/01000000-0000-4000-8000-000000000000#tok.secret-v.1.hash',
    {}
  );
  assert.deepEqual(invite, { kind: 'team_unsupported', teamTarget: 'invite' });
  assert.equal(invite?.rawUri, undefined);

  const project = buttons.receive('yuyu://project/proj-42', {});
  assert.deepEqual(project, { kind: 'team_unsupported', teamTarget: 'project' });
  assert.equal(project?.rawUri, undefined);
});
