import assert from 'node:assert/strict';
import test from 'node:test';
import { load } from '../../../yuyu_kit/src/test/ets-page.mjs';
import * as cards from '../main/ets/yuyu/parity/YuyuRoutineCards.ts';

test('one detail destination stays on the legacy page except for a debug demo launch', () => {
  for (const [debug, route, enabled] of [[false, 'routines', false], [true, '', false], [true, 'routines', true]]) {
    const actions = [];
    const { Index } = load('pages/Index.ets', {
      ...cards, IOS_PARITY_UI: false, BuildProfile: { DEBUG: debug },
      AppStorage: { get: key => key === 'kettu_demo_launch' ? JSON.stringify({ enabled: true, route }) : '' },
      RoutinePage: props => actions.push(['old', props]),
      YuyuRoutineCardPage: props => actions.push(['new', props]),
    });
    const page = Object.assign(Object.create(Index.struct.prototype), {
      navStack: [], strings: () => ({ language: 'en' }), palette: () => ({}), isDark: () => false,
      popRoute: () => actions.push('back'), openSessionInStack: id => actions.push(id),
      openNewRoutine: (_, rt) => actions.push(rt.id),
      openBot: (host, id) => actions.push([host, id]), openArtifactViewer: art => actions.push(art.title),
    });
    page.ActiveNavRoute({ kind: 'routine_detail', hostId: 'host', routineId: 'daily' });
    const [[kind, shown]] = actions;
    assert.deepEqual([kind, shown.hostId, shown.routineId], [enabled ? 'new' : 'old', 'host', 'daily']);
    if (enabled) {
      shown.onOpenBot('host', 'bot');
      shown.onOpenArtifact({ title: 'Daily report' });
      assert.deepEqual(actions.splice(1), [['host', 'bot'], 'Daily report']);
    }
    shown.onOpenSession('host/session');
    shown.onDuplicate({ id: 'daily' });
    shown.onBack();
    assert.deepEqual(actions.slice(1), ['host/session', 'daily', 'back']);
  }
});
