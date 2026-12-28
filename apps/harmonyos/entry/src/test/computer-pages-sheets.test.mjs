import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');

test('#337-1: sheets that draw their own close or cancel button set showClose: false', () => {
  const expectedSingleClose = [
    ['entry/src/main/ets/pages/HostHarnessesPage.ets', 'this.LogSheetModal'],
    ['entry/src/main/ets/pages/HostMemoryPage.ets', 'this.ProviderPickerModal'],
    ['entry/src/main/ets/pages/HostMemoryPage.ets', 'this.ImportModal'],
    ['entry/src/main/ets/pages/HostViewPage.ets', 'this.FolderBrowserModal'],
    ['entry/src/main/ets/pages/HostViewPage.ets', 'this.IconPickerModal'],
    ['entry/src/main/ets/pages/HostsView.ets', 'this.FleetUpdateSheetModal'],
    ['entry/src/main/ets/components/AttachmentTray.ets', 'this.Preview'],
    ['entry/src/main/ets/components/ContextSheet.ets', 'this.McpConnectSheetBuilder'],
    ['entry/src/main/ets/components/ContextSheet.ets', 'this.McpReviewSheetBuilder'],
    ['entry/src/main/ets/pages/McpServerPage.ets', 'this.KeysSheetBuilder'],
    ['entry/src/main/ets/pages/McpServerPage.ets', 'this.ConnectSheetBuilder'],
    ['entry/src/main/ets/pages/McpServerPage.ets', 'this.ReviewSheetBuilder'],
    ['entry/src/main/ets/pages/UsageTabView.ets', 'this.Reset'],
  ];

  for (const [rel, builderRef] of expectedSingleClose) {
    const src = read(rel);
    let idx = src.indexOf(`.bindSheet(`);
    let found = 0;
    while (idx >= 0) {
      const nextBind = src.indexOf(`.bindSheet(`, idx + 11);
      const end = nextBind > 0 ? Math.min(nextBind, idx + 450) : idx + 450;
      const chunk = src.slice(idx, end);
      if (chunk.includes(builderRef)) {
        found++;
        assert.match(chunk, /showClose\s*:\s*false/, `${rel} bindSheet for ${builderRef} must set showClose: false`);
      }
      idx = nextBind;
    }
    assert.ok(found > 0, `Did not find bindSheet for ${builderRef} in ${rel}`);
  }
});

test('#337-2: HostHarnessesPage renders installMethods only once per agent card', () => {
  const src = read('entry/src/main/ets/pages/HostHarnessesPage.ets');
  const matches = src.match(/agent\.installMethods\.length\s*>\s*1/g) ?? [];
  assert.equal(matches.length, 1, `Expected 1 installMethods block, found ${matches.length}`);
});

test('#337-3: HostViewPage provides a navigation row to Remote Access & Activity', () => {
  const src = read('entry/src/main/ets/pages/HostViewPage.ets');
  assert.match(src, /this\.ManageRow\([^;\n]*remoteAccessTitle[^;\n]*'remoteAccess'\)/);
});

test('#343-2 to #343-6: layout fixes at largest text size and sheet heights', () => {
  const usage = read('entry/src/main/ets/pages/UsageTabView.ets');
  assert.match(usage, /Text\(this\.hostNotice\(host\)\)[^;]*\.layoutWeight\(1\)/);

  const remote = read('entry/src/main/ets/pages/RemoteAccessPage.ets');
  const osStart = remote.lastIndexOf('friendlyDeviceOs(device.platform, device.kind)');
  assert.ok(osStart > 0);
  const osBlock = remote.slice(osStart, osStart + 420);
  assert.ok(!osBlock.includes('.maxLines(1)'), 'RemoteAccessPage device OS text must not clamp to maxLines(1)');
  assert.ok(osBlock.includes('.layoutWeight(1)'), 'RemoteAccessPage device OS text must flex with layoutWeight(1)');

  const qd = read('entry/src/main/ets/components/BotQuickDispatchSheet.ets');
  const agIdx = qd.indexOf('botStrings(this.lang).agentAndModel');
  assert.ok(agIdx > 0);
  const agBlock = qd.slice(agIdx, agIdx + 1200);
  assert.ok(!agBlock.includes(".width('auto')"), 'Agent & model row must not nest a width(auto) Flex');

  const ssh = read('entry/src/main/ets/pages/SshServersPage.ets');
  const auditIdx = ssh.indexOf('private AuditBody()');
  assert.ok(auditIdx > 0);
  const auditSearch = ssh.slice(auditIdx, auditIdx + 900);
  assert.ok(
    !/\.width\('100%'\)[\s\S]{0,260}\.margin\(\{\s*left:\s*16,\s*right:\s*16\s*\}\)/.test(auditSearch),
    'AuditBody search field must not combine width(100%) with horizontal margin',
  );

  const verifyIdx = ssh.indexOf('private VerifyHostKeysSheet()');
  assert.ok(verifyIdx > 0);
  const verifyBlock = ssh.slice(verifyIdx, verifyIdx + 5500);
  assert.ok(!verifyBlock.includes('maxHeight: 320'), 'VerifyHostKeysSheet must not cap Scroll at maxHeight: 320');
  assert.ok(verifyBlock.includes('.layoutWeight(1)'), 'VerifyHostKeysSheet Scroll should use layoutWeight(1)');
});

test('#337-4 & #343-1: ToastOverlay routes messages through case-sensitive friendlyToastErrorWords and HarnessLogSheet preserves installer output', () => {
  const toast = read('entry/src/main/ets/components/ToastOverlay.ets');
  assert.match(toast, /friendlyToastErrorWords\(/);
  assert.ok(!toast.includes('friendlyErrorWords('), 'ToastOverlay must not use broad friendlyErrorWords');

  const harness = read('entry/src/main/ets/components/AgentKeySheet.ets');
  assert.match(harness, /Text\(this\.task\?\.message\)/);
});
