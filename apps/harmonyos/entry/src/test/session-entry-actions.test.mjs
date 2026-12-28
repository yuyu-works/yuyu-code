import assert from 'node:assert/strict';
import test from 'node:test';
import { parseMobileDeviceWireEvent } from '../main/ets/state/MobileDeviceProtocol.ts';
import { devicePreviewText } from '../main/ets/yuyu/YuyuDeviceText.ts';
import * as kit from '../../../yuyu_kit/src/main/ets/index.ts';
import { controls, load, open, textOn } from '../../../yuyu_kit/src/test/ets-page.mjs';

for (const panel of [true, false]) {
  test('open the owner session from ' + (panel ? 'the project artifact panel' : 'a session artifact link'), () => {
    let viewer;
    const parts = { ...kit, ArtifactViewerPage(props) { viewer = props; } };
    Object.assign(parts, load('components/ArtifactLinkHosts.ets', parts));
    const parent = panel ? load('components/SessionPanelSheets.ets', parts).SessionPanelSheet
      : load('pages/SessionDetailPage.ets', parts).SessionDetailPage;
    const art = { id: 'report', hostId: 'home', sessionId: 'b' };
    const events = [];
    const store = {
      findSession: id => id === 'home/b' ? { id } : undefined,
      hostSupportsPersonalAgent: () => false, isHostCloudEnabled: () => false,
    };
    const page = Object.assign(Object.create(parent.struct.prototype), {
      store, sessionId: 'home/a', strings: { language: 'en' }, palette: {}, detailArtifact: art,
      activeSheetKind: 'artifact', viewingArtifact: art, sheetOpen: true,
      onClose() { events.push('dismiss'); },
      onOpenSession(id) { events.push(id); },
    });
    page.build = panel ? page.ArtifactsBody : page.ActiveSheet;
    textOn(page);
    const { ArtifactViewerPage } = load('pages/ArtifactViewerPage.ets');
    const preview = Object.assign(Object.create(ArtifactViewerPage.struct.prototype), {
      copy: () => ({}), resolvedKind: () => 'document', isRemoteProxiedDeliverable: () => false,
      onOpenSession() {},
    }, viewer);
    preview.moreMenuItems().find(item => item.key === 'open-session').action();
    assert.deepEqual(events, panel ? ['dismiss', 'home/b'] : ['home/b']);
    if (panel) assert.equal(page.detailArtifact, undefined);
    else assert.equal(page.sheetOpen, false);
  });
}
