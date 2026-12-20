import test from 'node:test';
import assert from 'node:assert/strict';
import {
  allowsTurnClosingItems,
  ConversationRows,
  dockOpenRequests,
  parseSshBuiltInTool,
  sshAccessHasProduction,
  sshBuiltInToolTitle,
  sshExecCountNodes,
  sshExecNodePreview,
  sshExecRemainingCount,
  sshLeaseIsActive,
  threadHasGrantedSshLease,
  waitingOpenRequests,
} from '../main/ets/index.ts';
import { LiveSessions } from '../../../entry/src/main/ets/state/LiveSessions.ts';
import { HostSessions } from '../../../entry/src/main/ets/state/HostSessions.ts';

const baseSummary = () => ({
  id: 'sess-ssh-1',
  agentId: 'claude-code',
  projectPath: '/repo/ops',
  title: 'Deploy Cluster',
  status: 'awaiting_permission',
  attention: 'permission',
  updatedAt: 2000,
});

function openWithEntries(client, entries) {
  const reqs = client.openSession('sess-ssh-1');
  client.receive({ type: 'response', id: reqs[0].id, result: null });
  return client.receive({
    type: 'response',
    id: reqs[1].id,
    result: { session: baseSummary(), entries, seq: 0 },
  });
}

function sendPatch(client, seq, patches) {
  return client.receive({
    type: 'event',
    event: {
      type: 'session.patches',
      batch: { sessionId: 'sess-ssh-1', from: seq, seq, patches },
    },
  });
}

test('LiveSessions decodes SSH access, command and alert entries', () => {
  const client = new LiveSessions('host-1', 'Mac Studio');
  const update = openWithEntries(client, [
    {
      id: 'e-access',
      kind: 'ssh_access',
      at: 1001,
      targets: [
        { id: 'srv-1', alias: 'web-1', endpoint: 'ubuntu@10.0.0.1', tier: 'standard' },
        { id: 'srv-2', alias: 'db-prod', endpoint: 'root@10.0.0.2:2222', tier: 'production', jumpAlias: 'bastion-1' },
      ],
      groupLabel: 'group:prod',
      requestedLevel: 'exec',
      reason: '检查 Nginx 配置并重载服务',
      defaultDurationMinutes: 30,
      expiresAt: 1_800_000_000_000,
      outcome: null,
      after: 'e-agent-1',
    },
    {
      id: 'e-exec',
      kind: 'ssh_exec',
      at: 1002,
      targets: [
        { id: 'srv-1', alias: 'web-1', endpoint: 'ubuntu@10.0.0.1', tier: 'standard' },
        { id: 'srv-2', alias: 'db-prod', endpoint: 'root@10.0.0.2:2222', tier: 'production' },
      ],
      command: 'rm -rf /tmp/cache && systemctl reload nginx',
      cwd: '/etc/nginx',
      hasProduction: true,
      highRiskMatches: [{ id: 'rm-rf', label: '递归强制删除 (rm -rf)' }],
      defaultCanary: true,
      canaryTargetAlias: 'web-1',
      fullAccessOverride: true,
      expiresAt: 1_800_000_100_000,
      phase: 'pending_exec',
      outcome: null,
      after: 'e-access',
    },
    {
      id: 'e-alert-1',
      kind: 'ssh_alert',
      at: 1003,
      alertKind: 'host_key_mismatch',
      serverId: 'srv-2',
      alias: 'db-prod',
      endpoint: 'root@10.0.0.2:2222',
      expectedAlgorithm: 'ssh-ed25519',
      expectedFingerprint: 'SHA256:expectedAAA',
      receivedAlgorithm: 'ssh-ed25519',
      receivedFingerprint: 'SHA256:receivedBBB',
      after: null,
    },
    {
      id: 'e-alert-2',
      kind: 'ssh_alert',
      at: 1004,
      alertKind: 'unverified_host',
      serverId: 'srv-3',
      alias: 'edge-1',
      endpoint: 'ops@10.0.0.9',
      after: 'e-alert-1',
    },
  ]);

  const entries = update.thread.entries;
  assert.equal(entries.length, 4);

  const access = entries[0].sshAccess;
  assert.equal(entries[0].kind, 'ssh_access');
  assert.equal(access.targets.length, 2);
  assert.equal(access.targets[1].tier, 'production');
  assert.equal(access.targets[1].jumpAlias, 'bastion-1');
  assert.equal(access.groupLabel, 'group:prod');
  assert.equal(access.requestedLevel, 'exec');
  assert.equal(access.defaultDurationMinutes, 30);
  assert.equal(access.outcome, null);
  assert.equal(access.after, 'e-agent-1');
  assert.equal(sshAccessHasProduction(access), true);

  const exec = entries[1].sshExec;
  assert.equal(entries[1].kind, 'ssh_exec');
  assert.equal(exec.cwd, '/etc/nginx');
  assert.equal(exec.hasProduction, true);
  assert.equal(exec.highRiskMatches.length, 1);
  assert.equal(exec.highRiskMatches[0].label, '递归强制删除 (rm -rf)');
  assert.equal(exec.defaultCanary, true);
  assert.equal(exec.canaryTargetAlias, 'web-1');
  assert.equal(exec.fullAccessOverride, true);
  assert.equal(exec.phase, 'pending_exec');
  assert.equal(exec.outcome, null);
  assert.equal(sshExecRemainingCount(exec), 1);

  const alertMismatch = entries[2].sshAlert;
  assert.equal(entries[2].kind, 'ssh_alert');
  assert.equal(alertMismatch.alertKind, 'host_key_mismatch');
  assert.equal(alertMismatch.expectedFingerprint, 'SHA256:expectedAAA');
  assert.equal(alertMismatch.receivedFingerprint, 'SHA256:receivedBBB');
  assert.equal(alertMismatch.after, null);

  const alertUnverified = entries[3].sshAlert;
  assert.equal(alertUnverified.alertKind, 'unverified_host');
  assert.equal(alertUnverified.alias, 'edge-1');
  assert.equal(alertUnverified.after, 'e-alert-1');
});

test('SSH approvals and lease revocations update requests and rows', () => {
  const client = new LiveSessions('host-1', 'Mac Studio');
  const rowsBuilder = new ConversationRows();

  const initial = openWithEntries(client, [
    {
      id: 'e-acc-1',
      kind: 'ssh_access',
      at: 1000,
      targets: [{ id: 's1', alias: 'app-1', endpoint: 'ops@10.0.1.1', tier: 'standard' }],
      requestedLevel: 'exec',
      reason: '查看服务状态',
      defaultDurationMinutes: 15,
      expiresAt: 1_800_000_000_000,
      outcome: null,
      after: null,
    },
  ]);

  assert.equal(threadHasGrantedSshLease(initial.thread.entries), false);
  const initialDock = dockOpenRequests(initial.thread.entries);
  assert.deepEqual(initialDock.map(r => r.kind), ['ssh_access']);
  assert.equal(initialDock[0].closesOnExpire, true);
  assert.equal(initialDock[0].expiresAt, 1_800_000_000_000);
  const rows1 = rowsBuilder.build(initial.thread.entries, 'idle');

  const grantedUpdate = sendPatch(client, 1, [
    {
      op: 'entry.update',
      id: 'e-acc-1',
      changes: {
        outcome: { kind: 'granted', leaseId: 'lease-99', level: 'read', durationMinutes: 0 },
        device: { id: 'dev-mate', name: 'Mate 70' },
      },
    },
  ]);
  const grantedEntry = grantedUpdate.thread.entries[0].sshAccess;
  assert.equal(grantedEntry.outcome.kind, 'granted');
  assert.equal(grantedEntry.outcome.leaseId, 'lease-99');
  assert.equal(grantedEntry.outcome.level, 'read');
  assert.equal(grantedEntry.outcome.durationMinutes, 0);
  assert.equal(grantedEntry.device.name, 'Mate 70');
  assert.equal(dockOpenRequests(grantedUpdate.thread.entries).length, 0);
  assert.equal(threadHasGrantedSshLease(grantedUpdate.thread.entries), true);
  const rows2 = rowsBuilder.build(grantedUpdate.thread.entries, 'idle');
  assert.notEqual(rows2[0].revision, rows1[0].revision);

  const revokedUpdate = sendPatch(client, 2, [
    {
      op: 'entry.update',
      id: 'e-acc-1',
      changes: {
        outcome: {
          kind: 'granted',
          leaseId: 'lease-99',
          level: 'read',
          durationMinutes: 0,
          revoked: true,
          closedConnections: 2,
        },
      },
    },
  ]);
  const revokedEntry = revokedUpdate.thread.entries[0].sshAccess;
  assert.equal(revokedEntry.outcome.revoked, true);
  assert.equal(revokedEntry.outcome.closedConnections, 2);
  assert.equal(threadHasGrantedSshLease(revokedUpdate.thread.entries), false);
  const rows3 = rowsBuilder.build(revokedUpdate.thread.entries, 'idle');
  assert.notEqual(rows3[0].revision, rows2[0].revision);
});

test('SSH execution moves from a pending command through canary and rollout to settlement', () => {
  const client = new LiveSessions('host-1', 'Mac Studio');
  const initial = openWithEntries(client, [
    { id: 'u1', kind: 'user', at: 1000, content: [{ type: 'text', text: 'reload nginx' }] },
    { id: 't1', kind: 'turn_end', at: 1001, stopReason: 'end_turn', durationMs: 120 },
    {
      id: 'e-exec-1',
      kind: 'ssh_exec',
      at: 1002,
      targets: [
        { id: 's1', alias: 'web-1', endpoint: 'ops@10.0.0.1', tier: 'standard' },
        { id: 's2', alias: 'web-2', endpoint: 'ops@10.0.0.2', tier: 'standard' },
        { id: 's3', alias: 'web-3', endpoint: 'ops@10.0.0.3', tier: 'production' },
      ],
      command: 'sudo systemctl reload nginx',
      hasProduction: true,
      highRiskMatches: [],
      defaultCanary: true,
      canaryTargetAlias: 'web-1',
      fullAccessOverride: false,
      expiresAt: 1_800_000_010_000,
      phase: 'pending_exec',
      outcome: null,
      after: null,
    },
  ]);

  let dock = dockOpenRequests(initial.thread.entries);
  assert.equal(dock.length, 1);
  assert.equal(dock[0].kind, 'ssh_exec');
  assert.equal(dock[0].id, 'e-exec-1');
  assert.equal(allowsTurnClosingItems(initial.thread.entries, 'idle'), false);

  const step2 = sendPatch(client, 1, [
    {
      op: 'entry.update',
      id: 'e-exec-1',
      changes: { phase: 'canary_running', expiresAt: null, device: { id: 'd1', name: 'Harmony' } },
    },
  ]);
  assert.equal(step2.thread.entries[2].sshExec.phase, 'canary_running');
  assert.equal(step2.thread.entries[2].sshExec.expiresAt, null);
  assert.equal(waitingOpenRequests(step2.thread.entries).length, 0);
  assert.equal(allowsTurnClosingItems(step2.thread.entries, 'idle'), false);

  const step3 = sendPatch(client, 2, [
    {
      op: 'entry.update',
      id: 'e-exec-1',
      changes: {
        phase: 'pending_rollout',
        expiresAt: 1_800_000_090_000,
        canaryResult: {
          serverId: 's1',
          alias: 'web-1',
          status: 'failed',
          exitCode: 1,
          durationMs: 342,
          stderr: 'nginx: configuration file test failed',
          error: 'Exit code 1',
        },
      },
    },
  ]);
  const execRollout = step3.thread.entries[2].sshExec;
  assert.equal(execRollout.phase, 'pending_rollout');
  assert.equal(execRollout.canaryResult.status, 'failed');
  assert.equal(execRollout.canaryResult.exitCode, 1);
  assert.equal(sshExecNodePreview(execRollout.canaryResult), 'nginx: configuration file test failed\nExit code 1');
  dock = dockOpenRequests(step3.thread.entries);
  assert.equal(dock.length, 1);
  assert.equal(dock[0].kind, 'ssh_rollout');
  assert.equal(dock[0].id, 'e-exec-1:rollout');
  assert.equal(dock[0].entryId, 'e-exec-1');
  assert.equal(dock[0].expiresAt, 1_800_000_090_000);

  const step4 = sendPatch(client, 3, [
    {
      op: 'entry.update',
      id: 'e-exec-1',
      changes: {
        phase: 'rolling',
        expiresAt: null,
        progress: { completed: 2, total: 3, currentAlias: 'web-3' },
      },
    },
  ]);
  assert.equal(step4.thread.entries[2].sshExec.phase, 'rolling');
  assert.deepEqual(step4.thread.entries[2].sshExec.progress, { completed: 2, total: 3, currentAlias: 'web-3' });
  assert.equal(dockOpenRequests(step4.thread.entries).length, 0);

  const step5 = sendPatch(client, 4, [
    {
      op: 'entry.update',
      id: 'e-exec-1',
      changes: {
        phase: 'settled',
        outcome: {
          kind: 'stopped_on_error',
          stoppedAtAlias: 'web-2',
          durationMs: 1450,
          nodes: [
            { serverId: 's1', alias: 'web-1', status: 'ok', exitCode: 0, durationMs: 210, stdout: 'reloaded' },
            { serverId: 's2', alias: 'web-2', status: 'failed', exitCode: 1, durationMs: 540, stderr: 'syntax error' },
            { serverId: 's3', alias: 'web-3', status: 'skipped', exitCode: null, durationMs: 0 },
          ],
        },
      },
    },
  ]);
  const settled = step5.thread.entries[2].sshExec;
  assert.equal(settled.phase, 'settled');
  assert.equal(settled.outcome.kind, 'stopped_on_error');
  assert.equal(settled.outcome.stoppedAtAlias, 'web-2');
  assert.deepEqual(sshExecCountNodes(settled.outcome.nodes), { succeeded: 1, failed: 1, skipped: 1 });
  assert.equal(settled.outcome.nodes[2].exitCode, null);
  assert.equal(allowsTurnClosingItems(step5.thread.entries, 'idle'), true);
});

test('LiveSessions matches five desktop SSH requests and parses lease events', () => {
  const client = new LiveSessions('host-1', 'Mac Studio');

  const rAllow = client.answerSshAccess('sess-1', 'e-1', 'allow', 15);
  assert.equal(rAllow.method, 'sessions.answerSshAccess');
  assert.deepEqual(rAllow.params, { sessionId: 'sess-1', entryId: 'e-1', decision: 'allow', durationMinutes: 15 });

  const rRo = client.answerSshAccess('sess-1', 'e-1', 'allow_readonly', 0);
  assert.deepEqual(rRo.params, { sessionId: 'sess-1', entryId: 'e-1', decision: 'allow_readonly', durationMinutes: 0 });

  const rDenyAccess = client.answerSshAccess('sess-1', 'e-1', 'deny', 30);
  assert.deepEqual(rDenyAccess.params, { sessionId: 'sess-1', entryId: 'e-1', decision: 'deny' });
  assert.equal(Object.prototype.hasOwnProperty.call(rDenyAccess.params, 'durationMinutes'), false);

  const rRun = client.answerSshExec('sess-1', 'e-2', 'run', true, 'web-1');
  assert.equal(rRun.method, 'sessions.answerSshExec');
  assert.deepEqual(rRun.params, {
    sessionId: 'sess-1',
    entryId: 'e-2',
    decision: 'run',
    canary: true,
    canaryAlias: 'web-1',
  });

  const rDenyExec = client.answerSshExec('sess-1', 'e-2', 'deny', true, 'web-1');
  assert.deepEqual(rDenyExec.params, { sessionId: 'sess-1', entryId: 'e-2', decision: 'deny' });
  assert.equal(Object.prototype.hasOwnProperty.call(rDenyExec.params, 'canary'), false);
  assert.equal(Object.prototype.hasOwnProperty.call(rDenyExec.params, 'canaryAlias'), false);

  // 3. answerSshRollout
  const rRollout = client.answerSshRollout('sess-1', 'e-2', 'stop');
  assert.equal(rRollout.method, 'sessions.answerSshRollout');
  assert.deepEqual(rRollout.params, { sessionId: 'sess-1', entryId: 'e-2', decision: 'stop' });

  const rListAll = client.listSshLeases();
  assert.equal(rListAll.method, 'ssh.listLeases');
  assert.deepEqual(rListAll.params, {});

  const rListOne = client.listSshLeases('sess-1');
  assert.deepEqual(rListOne.params, { sessionId: 'sess-1' });

  const listResp = client.receive({
    type: 'response',
    id: rListAll.id,
    result: [
      {
        id: 'lease-1',
        sessionId: 'sess-1',
        agentName: 'Claude Code',
        serverIds: ['s1'],
        serverAliases: ['web-1'],
        groupLabel: 'group:web',
        tier: 'standard',
        level: 'exec',
        createdAt: 1000,
        expiresAt: null,
        approvedByDevice: 'Mate 70',
      },
    ],
  });
  assert.equal(listResp.sshLeases.length, 1);
  assert.equal(listResp.sshLeases[0].id, 'lease-1');
  assert.equal(listResp.sshLeases[0].expiresAt, null);
  assert.equal(sshLeaseIsActive(listResp.sshLeases, 'lease-1'), true);
  assert.equal(sshLeaseIsActive(listResp.sshLeases, 'lease-other'), false);

  // 5. revokeSshLease
  const rRevoke = client.revokeSshLease('lease-1');
  assert.equal(rRevoke.method, 'ssh.revokeLease');
  assert.deepEqual(rRevoke.params, { leaseId: 'lease-1' });
  const revokeResp = client.receive({ type: 'response', id: rRevoke.id, result: { revoked: 1 } });
  assert.equal(revokeResp.sshRevokedCount, 1);

  const rRevokeAll = client.revokeSshLease(undefined, true);
  assert.deepEqual(rRevokeAll.params, { all: true });

  const published = [];
  const hostSessions = new HostSessions('host-1', 'Mac Studio', async () => {}, (u) => published.push(u));
  hostSessions.receive({
    type: 'event',
    event: {
      type: 'ssh.leases',
      leases: [
        {
          id: 'lease-live',
          sessionId: 'sess-1',
          agentName: 'Codex',
          serverIds: ['s2'],
          serverAliases: ['db-prod'],
          tier: 'production',
          level: 'read',
          createdAt: 2000,
          expiresAt: 3_000_000,
          approvedByDevice: 'Desktop',
        },
      ],
    },
  });
  assert.equal(published.length, 1);
  assert.equal(published[0].sshLeases.length, 1);
  assert.equal(published[0].sshLeases[0].id, 'lease-live');
  assert.equal(published[0].sshLeases[0].tier, 'production');
});

test('SSH tools expose names, summaries and session entries', () => {
  assert.deepEqual(
    parseSshBuiltInTool('mcp__kettu__ssh_list_servers', '{"group":"prod","query":"web"}'),
    { tool: 'ssh_list_servers', summary: 'prod' },
  );
  assert.deepEqual(
    parseSshBuiltInTool('kettu: ssh_list_servers', '{"query":"db"}'),
    { tool: 'ssh_list_servers', summary: 'db' },
  );
  assert.deepEqual(
    parseSshBuiltInTool('mcp_kettu_ssh_request_access', '{"servers":["web-1","web-2","db-prod"]}'),
    { tool: 'ssh_request_access', summary: 'web-1, web-2, db-prod' },
  );
  assert.deepEqual(
    parseSshBuiltInTool('ssh_read_file', '{"path":"/etc/nginx/nginx.conf","server":"web-1"}'),
    { tool: 'ssh_read_file', summary: '/etc/nginx/nginx.conf' },
  );
  assert.deepEqual(
    parseSshBuiltInTool('kettu：ssh_read_file', '{"server":"web-1"}'),
    { tool: 'ssh_read_file', summary: 'web-1' },
  );
  assert.deepEqual(
    parseSshBuiltInTool('mcp__kettu__ssh_exec', '{"command":"uptime"}'),
    { tool: 'ssh_exec', summary: 'uptime' },
  );

  assert.deepEqual(
    parseSshBuiltInTool(
      'mcp__kettu__call_kettu_tool',
      '{"tool":"ssh_request_access","arguments":{"servers":["edge-1","edge-2"]}}',
    ),
    { tool: 'ssh_request_access', summary: 'edge-1, edge-2' },
  );

  assert.equal(parseSshBuiltInTool('mcp__other__ssh_exec', '{"command":"ls"}'), null);
  assert.equal(parseSshBuiltInTool('mcp__kettu__browser_navigate', '{"url":"https://kettu.sh"}'), null);

  assert.equal(sshBuiltInToolTitle('ssh_list_servers', false), 'List managed SSH servers');
  assert.equal(sshBuiltInToolTitle('ssh_list_servers', true), '列出托管 SSH 服务器');
  assert.equal(sshBuiltInToolTitle('ssh_request_access', false), 'Request SSH access');
  assert.equal(sshBuiltInToolTitle('ssh_request_access', true), '申请 SSH 访问授权');
  assert.equal(sshBuiltInToolTitle('ssh_read_file', false), 'Read remote SSH file');
  assert.equal(sshBuiltInToolTitle('ssh_read_file', true), '读取远程 SSH 文件');
  assert.equal(sshBuiltInToolTitle('ssh_exec', false), 'Run SSH command');
  assert.equal(sshBuiltInToolTitle('ssh_exec', true), '执行 SSH 命令');

  const client = new LiveSessions('host-1', 'Mac Studio');
  const update = openWithEntries(client, [
    {
      id: 'tool-ssh-req',
      kind: 'tool',
      at: 2001,
      toolKind: 'other',
      title: 'mcp__kettu__ssh_request_access',
      rawInput: '{"servers":["web-1","db-prod"],"level":"exec"}',
      status: 'completed',
    },
  ]);
  assert.equal(update.thread.entries[0].tool.target, 'web-1, db-prod');
});
