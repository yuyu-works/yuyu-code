
import type { SshAccessLevel, SshLeaseDurationMinutes } from '@yuyu/kit';
import type { AppLanguage } from './Strings';

export interface SshSessionStrings {
  levelRead: string;
  levelExec: string;
  durationMinutes: string;
  durationSession: string;
  prodBadge: string;
  viaJump: string;
  showMoreOne: string;
  showMoreMany: string;
  collapseTargets: string;
  approvedFrom: string;
  cwdLabel: string;
  needsApproval: string;

  accessCardLabel: string;
  accessTitle: string;
  accessSubtitleOne: string;
  accessSubtitleMany: string;
  accessProdNotice: string;
  accessDurationLabel: string;
  accessDeny: string;
  accessAllowReadOnly: string;
  accessAllow: string;
  accessRevoke: string;
  accessRevokedToast: string;
  accessSettledGrantedOne: string;
  accessSettledGrantedMany: string;
  accessSettledRevokedOne: string;
  accessSettledRevokedMany: string;
  accessSettledDeniedOne: string;
  accessSettledDeniedMany: string;
  accessSettledTimeout: string;
  accessSettledCancelled: string;

  execCardLabel: string;
  execTitleOne: string;
  execTitleMany: string;
  execSubtitle: string;
  execHighRiskBadge: string;
  execFullAccessGuard: string;
  execHighRiskWarning: string;
  execCopyCommand: string;
  execCopied: string;
  execCanaryToggle: string;
  execCanaryNodeLabel: string;
  execCancel: string;
  execRunOne: string;
  execRunAll: string;
  execRunCanary: string;
  execRunningCanary: string;
  execRollingProgress: string;
  execSettledOkOne: string;
  execSettledOkMany: string;
  execSettledPartial: string;
  execSettledCircuitBroken: string;
  execSettledAbortedCanary: string;
  execSettledDenied: string;
  execSettledTimeout: string;
  execSettledCancelled: string;

  canaryCardLabel: string;
  canaryPassedTitle: string;
  canaryFailedTitle: string;
  canaryMeta: string;
  canaryNoOutput: string;
  canaryFailedAdvice: string;
  canaryAbortOne: string;
  canaryAbortMany: string;
  canaryAbortRecommended: string;
  canaryContinueOne: string;
  canaryContinueMany: string;
  canaryForceContinueOne: string;
  canaryForceContinueMany: string;

  nodeStatusOk: string;
  nodeStatusFailed: string;
  nodeStatusSkipped: string;

  alertMismatchTitle: string;
  alertMismatchBody: string;
  alertMismatchDesktopHint: string;
  alertHostLabel: string;
  alertExpectedLabel: string;
  alertReceivedLabel: string;
  alertUnverifiedTitle: string;
  alertUnverifiedBody: string;
  alertUnverifiedDesktopHint: string;

  toolListServers: string;
  toolRequestAccess: string;
  toolReadFile: string;
  toolExec: string;
}

const EN: SshSessionStrings = {
  levelRead: 'Read-only',
  levelExec: 'Read + Exec',
  durationMinutes: '{minutes} min',
  durationSession: 'This session',
  prodBadge: 'PROD',
  viaJump: 'via {jump}',
  showMoreOne: 'Show {count} more server',
  showMoreMany: 'Show {count} more servers',
  collapseTargets: 'Show fewer',
  approvedFrom: 'Approved on {device}',
  cwdLabel: 'Working directory',
  needsApproval: 'Needs approval',

  accessCardLabel: 'SSH access request',
  accessTitle: '{agent} requests SSH access',
  accessSubtitleOne: '{count} server on {host}',
  accessSubtitleMany: '{count} servers on {host}',
  accessProdNotice: 'Includes production servers. Every production command will still ask for approval, even in Full Access mode.',
  accessDurationLabel: 'Lease duration',
  accessDeny: 'Deny',
  accessAllowReadOnly: 'Allow read-only',
  accessAllow: 'Allow access',
  accessRevoke: 'Revoke',
  accessRevokedToast: 'SSH access revoked and connections closed.',
  accessSettledGrantedOne: 'Granted {level} SSH access to {count} server ({duration})',
  accessSettledGrantedMany: 'Granted {level} SSH access to {count} servers ({duration})',
  accessSettledRevokedOne: 'Revoked SSH access to {count} server',
  accessSettledRevokedMany: 'Revoked SSH access to {count} servers',
  accessSettledDeniedOne: 'Denied SSH access to {count} server',
  accessSettledDeniedMany: 'Denied SSH access to {count} servers',
  accessSettledTimeout: 'SSH access request timed out',
  accessSettledCancelled: 'SSH access request cancelled',

  execCardLabel: 'SSH command approval',
  execTitleOne: 'Run SSH command on {count} server',
  execTitleMany: 'Run SSH command on {count} servers',
  execSubtitle: 'Requested by {agent} via {host}',
  execHighRiskBadge: 'High risk',
  execFullAccessGuard: 'Full Access guard',
  execHighRiskWarning: 'Potentially destructive command detected — review carefully before running.',
  execCopyCommand: 'Copy command',
  execCopied: 'Command copied.',
  execCanaryToggle: 'Run on 1 canary server first, then confirm rollout',
  execCanaryNodeLabel: 'Canary target',
  execCancel: 'Cancel',
  execRunOne: 'Run command',
  execRunAll: 'Run on all {count} servers',
  execRunCanary: 'Run canary on {alias}',
  execRunningCanary: 'Running canary on {alias}…',
  execRollingProgress: 'Running across servers ({completed}/{total}, {failed} failed)…',
  execSettledOkOne: 'SSH command succeeded on {count} server',
  execSettledOkMany: 'SSH command succeeded on {count} servers',
  execSettledPartial: 'SSH command finished: {succeeded} succeeded, {failed} failed',
  execSettledCircuitBroken: 'Circuit breaker tripped: {succeeded} ok, {failed} failed, {skipped} skipped',
  execSettledAbortedCanary: 'Aborted rollout after canary',
  execSettledDenied: 'SSH command cancelled',
  execSettledTimeout: 'SSH command approval timed out',
  execSettledCancelled: 'SSH command interrupted',

  canaryCardLabel: 'SSH canary verification',
  canaryPassedTitle: 'Canary succeeded on {alias}',
  canaryFailedTitle: 'Canary failed on {alias}',
  canaryMeta: 'exit {code} · {ms} ms · {remaining} remaining',
  canaryNoOutput: 'Command produced no output.',
  canaryFailedAdvice: 'The canary server failed. Aborting is recommended before affecting remaining servers.',
  canaryAbortOne: 'Abort ({count} skipped)',
  canaryAbortMany: 'Abort ({count} skipped)',
  canaryAbortRecommended: 'Abort rollout',
  canaryContinueOne: 'Continue on remaining {count} server',
  canaryContinueMany: 'Continue on remaining {count} servers',
  canaryForceContinueOne: 'Continue anyway ({count} server)',
  canaryForceContinueMany: 'Continue anyway ({count} servers)',

  nodeStatusOk: 'exit {code}',
  nodeStatusFailed: 'failed ({code})',
  nodeStatusSkipped: 'skipped',

  alertMismatchTitle: 'Blocked: SSH host key changed for {alias}',
  alertMismatchBody: 'The remote host presented a different SSH public key than pinned. Connection aborted to protect against MITM attacks.',
  alertMismatchDesktopHint: 'Inspect this host in Settings › SSH servers on your computer before reconnecting.',
  alertHostLabel: 'Host',
  alertExpectedLabel: 'Expected',
  alertReceivedLabel: 'Received',
  alertUnverifiedTitle: 'Blocked: unverified SSH host {alias}',
  alertUnverifiedBody: 'Verify and trust the fingerprint of {host} in Settings › SSH servers before agents can connect.',
  alertUnverifiedDesktopHint: 'Open Settings › SSH servers on your computer to verify and trust this host key.',

  toolListServers: 'List managed SSH servers',
  toolRequestAccess: 'Request SSH access',
  toolReadFile: 'Read remote SSH file',
  toolExec: 'Run SSH command',
};

const ZH: SshSessionStrings = {
  levelRead: '仅只读',
  levelExec: '只读 + 执行',
  durationMinutes: '{minutes} 分钟',
  durationSession: '本次会话',
  prodBadge: 'PROD',
  viaJump: '经 {jump}',
  showMoreOne: '展开其余 {count} 台服务器',
  showMoreMany: '展开其余 {count} 台服务器',
  collapseTargets: '收起列表',
  approvedFrom: '批准设备：{device}',
  cwdLabel: '工作目录',
  needsApproval: '等待审批',

  accessCardLabel: 'SSH 访问申请',
  accessTitle: '{agent} 请求 SSH 访问',
  accessSubtitleOne: '{host} 上的 {count} 台服务器',
  accessSubtitleMany: '{host} 上的 {count} 台服务器',
  accessProdNotice: '包含生产环境服务器。所有生产命令仍需逐条弹窗审批（即使处于 Full Access 模式）。',
  accessDurationLabel: '授权时长',
  accessDeny: '拒绝',
  accessAllowReadOnly: '仅允许只读',
  accessAllow: '允许访问',
  accessRevoke: '撤销',
  accessRevokedToast: '已撤销 SSH 授权并强制断开连接。',
  accessSettledGrantedOne: '已授予 {count} 台服务器的 SSH {level} 访问（{duration}）',
  accessSettledGrantedMany: '已授予 {count} 台服务器的 SSH {level} 访问（{duration}）',
  accessSettledRevokedOne: '已撤销 {count} 台服务器的 SSH 访问',
  accessSettledRevokedMany: '已撤销 {count} 台服务器的 SSH 访问',
  accessSettledDeniedOne: '已拒绝 {count} 台服务器的 SSH 访问',
  accessSettledDeniedMany: '已拒绝 {count} 台服务器的 SSH 访问',
  accessSettledTimeout: 'SSH 访问申请已超时',
  accessSettledCancelled: 'SSH 访问申请已取消',

  execCardLabel: 'SSH 命令执行审批',
  execTitleOne: '在 {count} 台服务器执行 SSH 命令',
  execTitleMany: '在 {count} 台服务器执行 SSH 命令',
  execSubtitle: '由 {agent} 经 {host} 发起',
  execHighRiskBadge: '高危命令',
  execFullAccessGuard: 'Full Access 强门禁',
  execHighRiskWarning: '检测到潜在破坏性命令，请在执行前仔细核对目标主机与参数。',
  execCopyCommand: '复制命令',
  execCopied: '已复制命令。',
  execCanaryToggle: '先在 1 台试跑，确认输出后再全量执行',
  execCanaryNodeLabel: '试跑节点',
  execCancel: '取消',
  execRunOne: '执行命令',
  execRunAll: '在全部 {count} 台执行',
  execRunCanary: '先在 {alias} 试跑',
  execRunningCanary: '正在 {alias} 上试跑命令…',
  execRollingProgress: '正在批量执行（已完成 {completed}/{total}，失败 {failed}）…',
  execSettledOkOne: 'SSH 命令已在 {count} 台服务器执行成功',
  execSettledOkMany: 'SSH 命令已在 {count} 台服务器执行成功',
  execSettledPartial: 'SSH 命令执行完成：成功 {succeeded} 台，失败 {failed} 台',
  execSettledCircuitBroken: '已触发自动熔断：成功 {succeeded} 台，失败 {failed} 台，跳过 {skipped} 台',
  execSettledAbortedCanary: '试跑后已中止全量执行',
  execSettledDenied: '已取消 SSH 命令执行',
  execSettledTimeout: 'SSH 命令审批已超时',
  execSettledCancelled: 'SSH 命令执行已中断',

  canaryCardLabel: 'SSH 试跑结果确认',
  canaryPassedTitle: '{alias} 试跑成功',
  canaryFailedTitle: '{alias} 试跑失败',
  canaryMeta: '退出码 {code} · {ms} ms · 剩余 {remaining} 台',
  canaryNoOutput: '命令无输出内容。',
  canaryFailedAdvice: '试跑节点执行失败，建议立即中止，避免故障扩散至其余服务器。',
  canaryAbortOne: '中止（跳过其余 {count} 台）',
  canaryAbortMany: '中止（跳过其余 {count} 台）',
  canaryAbortRecommended: '中止全量执行',
  canaryContinueOne: '继续执行其余 {count} 台',
  canaryContinueMany: '继续执行其余 {count} 台',
  canaryForceContinueOne: '忽略失败并继续（{count} 台）',
  canaryForceContinueMany: '忽略失败并继续（{count} 台）',

  nodeStatusOk: '退出码 {code}',
  nodeStatusFailed: '失败（{code}）',
  nodeStatusSkipped: '已跳过',

  alertMismatchTitle: '已阻断：{alias} 主机公钥指纹发生变更',
  alertMismatchBody: '远程主机返回的 SSH 公钥与本机固定指纹不一致。已强制中止连接以防中间人攻击。',
  alertMismatchDesktopHint: '请前往电脑端「设置 › SSH 服务器」核查主机指纹后再尝试连接。',
  alertHostLabel: '主机',
  alertExpectedLabel: '已固定指纹',
  alertReceivedLabel: '实际收到',
  alertUnverifiedTitle: '已阻断：未验证的 SSH 主机 {alias}',
  alertUnverifiedBody: '请先在「设置 › SSH 服务器」中测试并信任 {host} 的主机指纹，智能体才能发起连接。',
  alertUnverifiedDesktopHint: '请在电脑端打开「设置 › SSH 服务器」测试并信任此主机指纹。',

  toolListServers: '列出托管 SSH 服务器',
  toolRequestAccess: '申请 SSH 访问授权',
  toolReadFile: '读取远程 SSH 文件',
  toolExec: '执行 SSH 命令',
};

export function sshSessionStrings(lang: AppLanguage): SshSessionStrings {
  return lang === 'zh-CN' ? ZH : EN;
}

export function sshLevelLabel(level: SshAccessLevel, lang: AppLanguage): string {
  const s = sshSessionStrings(lang);
  return level === 'exec' ? s.levelExec : s.levelRead;
}

export function sshDurationLabel(minutes: SshLeaseDurationMinutes, lang: AppLanguage): string {
  const s = sshSessionStrings(lang);
  return minutes === 0 ? s.durationSession : s.durationMinutes.replace('{minutes}', String(minutes));
}

export function sshAccessSubtitle(count: number, hostName: string, lang: AppLanguage): string {
  const s = sshSessionStrings(lang);
  const host = hostName.length > 0 ? hostName : 'localhost';
  const tpl = count === 1 ? s.accessSubtitleOne : s.accessSubtitleMany;
  return tpl.replace('{count}', String(count)).replace('{host}', host);
}

export function sshExecHeading(count: number, lang: AppLanguage): string {
  const s = sshSessionStrings(lang);
  const tpl = count === 1 ? s.execTitleOne : s.execTitleMany;
  return tpl.replace('{count}', String(count));
}

export function sshShowMoreTargetsText(count: number, lang: AppLanguage): string {
  const s = sshSessionStrings(lang);
  const tpl = count === 1 ? s.showMoreOne : s.showMoreMany;
  return tpl.replace('{count}', String(count));
}

export function sshCanaryContinueText(remaining: number, force: boolean, lang: AppLanguage): string {
  const s = sshSessionStrings(lang);
  if (force) {
    const tpl = remaining === 1 ? s.canaryForceContinueOne : s.canaryForceContinueMany;
    return tpl.replace('{count}', String(remaining));
  }
  const tpl = remaining === 1 ? s.canaryContinueOne : s.canaryContinueMany;
  return tpl.replace('{count}', String(remaining));
}

export function sshCanaryAbortText(remaining: number, lang: AppLanguage): string {
  const s = sshSessionStrings(lang);
  const tpl = remaining === 1 ? s.canaryAbortOne : s.canaryAbortMany;
  return tpl.replace('{count}', String(remaining));
}
