import assert from 'node:assert/strict';
import test from 'node:test';
import { resolveAdaptiveLayout } from '../../../yuyu_kit/src/main/ets/index.ts';
import { all, load } from '../../../yuyu_kit/src/test/ets-page.mjs';
import { launch } from './external-arrival.mjs';

const { AdaptiveShellLayout } = load('components/AdaptiveShellLayout.ets', { resolveAdaptiveLayout });

for (const width of [390, 1200]) {
  for (const kind of ['create', 'newSubSession']) {
    test(`${kind} uses the shell's top inset once at ${width} vp`, () => {
      let form;
      const { page } = launch({
        AdaptiveShellLayout, teamInFront: () => undefined, accountScopeKey: () => 'official', securityLock: { isLocked: false },
        NewSessionPage: props => { form = props; },
        NewSubSessionPage: props => { form = props; },
      });
      Object.assign(page, {
        shellReady: true, viewportWidth: width, topInset: 32, bottomInset: 18,
        palette: () => ({}), protectedPalette: () => ({}), isDark: () => false, overviewCount: () => 0,
      });
      page.instanceState.gate = '';
      Object.assign(page.store, {
        hosts: [{ id: 'host' }], workflowOwner: () => 'owner', activeSessionId: null, overviewReadyCount: () => 0,
        subagentListSessionId: '', pairing: { active: false }, pairingReviews: [], newlyPairedHostId: '', frontPairingRequest: null,
      });
      if (kind === 'create') page.openNewSession('host', '/project');
      else page.openSubSessionPage('host/parent', kind);

      const shell = all(page, 'Stack').find(stack => stack.onAreaChange);
      assert.equal(page.isSplitLayout(), width === 1200);
      assert.equal(shell.padding[0].top, 32);
      assert.equal(form.topInset, 0);
      if (kind === 'create') {
        assert.equal(form.bottomInset, 18);
        assert.equal(form.initialProjectPath, '/project');
      } else assert.equal(form.parentId, 'host/parent');
      form.onBack();
      assert.equal(page.topRoute(), undefined);
    });
  }
}
