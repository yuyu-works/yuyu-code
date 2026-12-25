// Removing a computer on HarmonyOS explains both what leaves this device and what stays safe on
// the computer, in both English and Simplified Chinese.

import test from 'node:test';
import assert from 'node:assert/strict';

import { load } from '../../../yuyu_kit/src/test/ets-page.mjs';

const { hostAdminStrings } = load('theme/HostAdminStrings.ets', {});
const { stringsFor } = load('theme/Strings.ets', {});

test('hostRemoveConfirm (en) states both local removal and that sessions and settings stay on the computer', () => {
  const en = hostAdminStrings('en').hostRemoveConfirm;
  assert.match(en, /cached sessions.*this device|leave this device/i, `EN must say what leaves this device: ${en}`);
  assert.match(en, /sessions and settings.*stay/i, `EN must say sessions and settings stay on the computer: ${en}`);
  assert.match(en, /pair again/i, `EN must mention pairing again: ${en}`);
});

test('hostRemoveConfirm (zh-CN) states both local removal and that sessions and settings stay on the computer', () => {
  const zh = hostAdminStrings('zh-CN').hostRemoveConfirm;
  assert.match(zh, /本机.*会话.*清除|此设备.*会话.*清除/, `ZH must say what leaves this device: ${zh}`);
  assert.match(zh, /电脑.*会话.*设置.*(不受影响|保留|保持不变)/, `ZH must say sessions and settings stay on the computer: ${zh}`);
  assert.match(zh, /重新配对|再次配对/, `ZH must mention pairing again: ${zh}`);
});

test('hostsRemoveConfirmBody on the computers list also covers both local removal and computer safety', () => {
  const en = stringsFor('en').hostsRemoveConfirmBody;
  assert.match(en, /sessions.*leave this device/i, en);
  assert.match(en, /sessions and settings.*stay/i, en);

  const zh = stringsFor('zh-CN').hostsRemoveConfirmBody;
  assert.match(zh, /此设备.*会话.*清除/, zh);
  assert.match(zh, /电脑.*会话.*设置.*保持不变/, zh);
});
