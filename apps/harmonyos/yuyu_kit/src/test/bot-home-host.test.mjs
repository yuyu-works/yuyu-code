import test from 'node:test';
import assert from 'node:assert/strict';
import * as kit from '../main/ets/index.ts';

const HOST_A = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
const HOST_B = 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb';
const DEVICE_A = '11111111111111111111111111111111';
const DEVICE_UNKNOWN = '99999999999999999999999999999999';
const BOT_ID = 'bot-shared-01';

test('parseRemoteStatus preserves confirmed twoWayHostId on paired devices', () => {
  const parsed = kit.parseRemoteStatus(
    {
      state: 'on',
      hostName: 'Workstation B',
      online: [DEVICE_A],
      devices: [
        {
          id: DEVICE_A,
          name: 'Studio A',
          platform: 'macOS 26',
          kind: 'desktop',
          twoWayHostId: HOST_A,
        },
        {
          id: '22222222222222222222222222222222',
          name: 'Phone',
          platform: 'HarmonyOS',
          kind: 'harmonyos',
        },
      ],
      relay: { state: 'off' },
    },
    '',
    'en',
    'Main relay',
    'Official relay',
    [],
  );
  assert.ok(parsed);
  assert.equal(parsed.devices.length, 2);
  assert.equal(parsed.devices[0].twoWayHostId, HOST_A);
  assert.equal(parsed.devices[1].twoWayHostId, undefined);
});

test('resolveBotHomeHost resolves sender deviceId via two-way pairing, Bot+request ownership, and sibling sessions without hijacking same-ID Bot on session host', () => {
  assert.equal(typeof kit.resolveBotHomeHost, 'function');

  const workRef = { botId: BOT_ID, role: 'work', homeHostId: DEVICE_A, requestId: 'req-a1' };
  const workRefNoReq = { botId: BOT_ID, role: 'work', homeHostId: DEVICE_A };

  // 1. Same-host work (no homeHostId) resolves to sessionHostId.
  assert.equal(
    kit.resolveBotHomeHost(HOST_B, { botId: BOT_ID, role: 'work' }, [
      { hostId: HOST_A, botIds: new Set([BOT_ID]) },
      { hostId: HOST_B, botIds: new Set([BOT_ID]) },
    ]),
    HOST_B,
  );

  // 2. Both hosts connected with confirmed twoWayHostId on B -> resolves even without requestId,
  //    and even when both A and B own a synced Bot with the same BOT_ID.
  const viaPairingHosts = [
    { hostId: HOST_A, botIds: new Set([BOT_ID]) },
    {
      hostId: HOST_B,
      pairedDeviceHostIds: new Map([[DEVICE_A, HOST_A]]),
      botIds: new Set([BOT_ID]),
    },
  ];
  assert.equal(kit.resolveBotHomeHost(HOST_B, workRefNoReq, viaPairingHosts), HOST_A);
  assert.equal(kit.resolveBotHomeHost(HOST_B, workRef, viaPairingHosts), HOST_A);

  // 3. No twoWayHostId yet -> resolves from A's own Bot + request record (not B's duplicate BOT_ID).
  const viaRequestHosts = [
    { hostId: HOST_A, botIds: new Set([BOT_ID]), botRequestIds: new Set(['req-a1']) },
    { hostId: HOST_B, botIds: new Set([BOT_ID]), botRequestIds: new Set(['req-b1']), workBotRefs: [workRef] },
  ];
  assert.equal(kit.resolveBotHomeHost(HOST_B, workRef, viaRequestHosts), HOST_A);
  // Sibling session without requestId also resolves via learned device->host from workRef.
  assert.equal(kit.resolveBotHomeHost(HOST_B, workRefNoReq, viaRequestHosts), HOST_A);

  // 4. Bot ID alone without matching requestId or pairing is NEVER enough.
  assert.equal(
    kit.resolveBotHomeHost(HOST_B, workRefNoReq, [
      { hostId: HOST_A, botIds: new Set([BOT_ID]) },
      { hostId: HOST_B, botIds: new Set([BOT_ID]) },
    ]),
    DEVICE_A,
  );

  // 5. Pairing pointing to a computer no longer paired with this phone is not resolved.
  assert.equal(
    kit.resolveBotHomeHost(HOST_B, workRefNoReq, [
      {
        hostId: HOST_B,
        pairedDeviceHostIds: new Map([[DEVICE_A, HOST_A]]),
        botIds: new Set([BOT_ID]),
      },
    ]),
    DEVICE_A,
  );

  // 6. Unrecognized deviceId stays as-is (never becomes HOST_B) and approval routing does not
  //    fall back to HOST_B's same-ID Bot main session.
  const unknownRef = { botId: BOT_ID, role: 'work', homeHostId: DEVICE_UNKNOWN, requestId: 'req-other' };
  const unknownHome = kit.resolveBotHomeHost(HOST_B, unknownRef, viaRequestHosts);
  assert.equal(unknownHome, DEVICE_UNKNOWN);
  const route = kit.resolveBotWorkApprovalRoute({
    isBotWorkSession: true,
    requestKind: 'permission',
    workHostId: HOST_B,
    workSessionId: 's-work-unknown',
    workRequest: undefined,
    botHomeHostId: unknownHome,
    botHomeHostOnline: false,
    botMainSessionId: undefined,
    directRestrictedByHost: false,
  });
  assert.equal(route.kind, 'direct');
  assert.equal(route.targetHostId, HOST_B);
  assert.equal(route.targetSessionId, 's-work-unknown');
  assert.equal(route.fallbackHostId, undefined);
  assert.equal(route.fallbackSessionId, undefined);

  // 7. Moved bot_main chat does not teach device->host mapping.
  const movedMain = { botId: BOT_ID, role: 'main', homeHostId: DEVICE_A, requestId: 'req-a1' };
  assert.equal(
    kit.resolveBotHomeHost(HOST_B, movedMain, [
      { hostId: HOST_A, botIds: new Set([BOT_ID]), botRequestIds: new Set(['req-a1']) },
      { hostId: HOST_B, botIds: new Set([BOT_ID]), workBotRefs: [movedMain] },
    ]),
    DEVICE_A,
  );
});

test('resolveBotHomeHost skips snapshot provider when homeHostId is absent or blank', () => {
  const failProvider = () => {
    throw new Error('host snapshots must not be built when homeHostId is empty');
  };
  assert.equal(kit.resolveBotHomeHost(HOST_B, undefined, failProvider), HOST_B);
  assert.equal(kit.resolveBotHomeHost(HOST_B, { botId: BOT_ID, role: 'work' }, failProvider), HOST_B);
  assert.equal(kit.resolveBotHomeHost(HOST_B, { botId: BOT_ID, role: 'work', homeHostId: '' }, failProvider), HOST_B);
  assert.equal(kit.resolveBotHomeHost(HOST_B, { botId: BOT_ID, role: 'work', homeHostId: '   ' }, failProvider), HOST_B);

  let buildCount = 0;
  const resolved = kit.resolveBotHomeHost(HOST_B, { botId: BOT_ID, role: 'work', homeHostId: DEVICE_A }, () => {
    buildCount++;
    return [
      { hostId: HOST_A, botIds: new Set([BOT_ID]) },
      { hostId: HOST_B, pairedDeviceHostIds: new Map([[DEVICE_A, HOST_A]]), botIds: new Set([BOT_ID]) },
    ];
  });
  assert.equal(resolved, HOST_A);
  assert.equal(buildCount, 1);
});
