// Yuyu Code's own Computer Live window copy on HarmonyOS (bilingual zh-CN / en).
// Lives outside upstream's entry/src/main/ets/theme/*Strings.ets TABLES so sync-upstream.mjs preserves it.

import type { DataLaneFailure, DataLaneRoute } from '../../../../../yuyu_kit/src/main/ets/index';

function isZh(language: string): boolean {
  return language.toLowerCase().startsWith('zh');
}

export interface ComputerLiveUiStrings {
  readonly windowUnavailable: string;
  readonly disconnectedFromComputer: string;
  readonly retry: string;
  readonly refreshWindow: string;
  readonly streamDiagnostics: string;
  readonly approveNodeTitle: string;
  readonly approveNodePrivacy: string;
  readonly approveNodeHint: string;
  readonly useNode: string;
  readonly cancel: string;
  readonly pausedForYou: string;
  readonly waitingForControl: string;
  readonly takeoverRequiresImage: string;
  readonly viewingOnly: string;
  readonly pausedWaitingSubtitle: string;
  readonly tapHandBackWhenDone: string;
  readonly officialOnlyHint: string;
  readonly textLimitError: string;
  readonly send: string;
  readonly typeInWindowPlaceholder: string;
  readonly diagDirectLabel: string;
  readonly diagPeerLabel: string;
  readonly diagRelayLabel: string;
}

const EN_UI: ComputerLiveUiStrings = {
  windowUnavailable: 'Window unavailable',
  disconnectedFromComputer: 'Disconnected from the computer',
  retry: 'Retry',
  refreshWindow: 'Refresh window',
  streamDiagnostics: 'Stream diagnostics',
  approveNodeTitle: 'Send window images through {name}?',
  approveNodePrivacy: 'When neither a direct nor a P2P connection gets through, this sponsored node forwards your end-to-end encrypted video. Once allowed, every connection prepares this route as well. It sees connection addresses, times and traffic volume, but cannot see your screen.',
  approveNodeHint: 'To stop using sponsored nodes, turn on “Official nodes only” in Settings › Connection.',
  useNode: 'Use node',
  cancel: 'Cancel',
  pausedForYou: 'Paused for you',
  waitingForControl: 'Waiting for control…',
  takeoverRequiresImage: 'Takeover requires a current window image',
  viewingOnly: 'Viewing only',
  pausedWaitingSubtitle: '{agent} is waiting. Hand back to let the agent continue, or take over again.',
  tapHandBackWhenDone: 'Tap Hand back when you’re done',
  officialOnlyHint: 'Only the official relay is connected. It cannot carry window images. Try the same local network or a VPN.',
  textLimitError: 'Send up to 4,096 bytes at a time.',
  send: 'Send',
  typeInWindowPlaceholder: 'Type in this window',
  diagDirectLabel: 'Direct',
  diagPeerLabel: 'P2P',
  diagRelayLabel: 'Relay',
};

const ZH_UI: ComputerLiveUiStrings = {
  windowUnavailable: '无法显示窗口',
  disconnectedFromComputer: '与电脑断开连接',
  retry: '重试',
  refreshWindow: '刷新画面',
  streamDiagnostics: '连接诊断',
  approveNodeTitle: '通过 {name} 转发窗口画面？',
  approveNodePrivacy: '直连和 P2P 没接通时，由这个赞助节点转发端到端加密的画面。允许后，每次连接都会同时准备好这条线路。节点能看到连接地址、时间和流量，看不到画面。',
  approveNodeHint: '如需停用赞助节点，请在「设置」的「连接」中打开「只用官方节点」。',
  useNode: '使用节点',
  cancel: '取消',
  pausedForYou: '已为你暂停',
  waitingForControl: '等待接管…',
  takeoverRequiresImage: '需要当前窗口画面才能接管',
  viewingOnly: '仅查看',
  pausedWaitingSubtitle: '{agent} 正在等待。交还控制让它继续，或重新接管。',
  tapHandBackWhenDone: '完成后点按「交还控制」',
  officialOnlyHint: '当前仅通过官方中继连接，官方中继不传输窗口画面。请尝试同一局域网或 VPN。',
  textLimitError: '单次最多发送 4,096 字节。',
  send: '发送',
  typeInWindowPlaceholder: '在此窗口中输入',
  diagDirectLabel: '直连',
  diagPeerLabel: 'P2P',
  diagRelayLabel: '中继',
};

export function computerLiveUiStrings(language: string): ComputerLiveUiStrings {
  return isZh(language) ? ZH_UI : EN_UI;
}

/** Localized badge label for the active Computer Live data route. */
export function computerLiveRouteLabel(route: DataLaneRoute | undefined, language: string): string {
  const zh = isZh(language);
  switch (route) {
    case 'direct': return zh ? '直连' : 'Direct';
    case 'p2p': return 'P2P';
    case 'ownRelay': return zh ? '自建中继' : 'Own Relay';
    case 'rdRelay': return zh ? '赞助节点' : 'Sponsored node';
    default: return '';
  }
}

/** Localized explanation for a protocol/client Computer Live reason or active dial stage. */
export function computerLiveReasonText(
  reason: string | undefined,
  stage: DataLaneRoute | undefined,
  connected: boolean,
  hasControl: boolean,
  language: string,
): string {
  const zh = isZh(language);
  if (reason === undefined) {
    if (connected) return zh ? '已连接，正在获取窗口画面…' : 'Connected. Getting the window…';
    if (stage === 'direct') return zh ? '正在尝试直连…' : 'Trying a direct connection…';
    if (stage === 'p2p') return zh ? '正在尝试 P2P 连接…' : 'Trying a P2P connection…';
    if (stage === 'ownRelay' || stage === 'rdRelay') {
      return zh ? '正在尝试远程桌面节点…' : 'Trying a Remote Desktop node…';
    }
    return zh ? '正在检查窗口状态…' : 'Checking the window…';
  }
  switch (reason) {
    case 'host_timeout':
      return zh ? '电脑未及时响应，请重试。' : 'The computer did not respond in time. Try again.';
    case 'no_window':
      return zh ? '智能体尚未选中任何窗口。' : 'The agent hasn’t selected a window yet.';
    case 'idle':
      return zh ? '电脑已不再被使用。' : 'The computer is no longer in use.';
    case 'frame_timeout':
      return zh ? '未收到新画面，请重试。' : 'No new picture arrived. Try again.';
    case 'relay_declined':
      return zh
        ? '你取消了赞助节点连接，未发送任何窗口画面。'
        : 'You canceled the connection to the sponsored node. No window images were sent.';
    case 'relay_restricted':
      return zh
        ? '当前仅通过官方中继连接，无法传输窗口画面。请尝试同一局域网或 VPN。'
        : 'Only the official relay is connected. It cannot carry window images. Try the same local network or a VPN.';
    case 'policy':
      return zh
        ? '请检查两端允许使用的节点策略，或尝试同一局域网 / VPN。'
        : 'Check the allowed nodes on both devices, or try the same local network or a VPN.';
    case 'no_rd_node':
      return zh
        ? '当前没有可用的远程桌面节点。请尝试同一局域网或 VPN。'
        : 'No Remote Desktop node is available. Try the same local network or a VPN.';
    case 'signed-out':
      return zh
        ? '请在两端登录鱼鱼 Code 账号以使用远程桌面节点。'
        : 'Sign in on both devices to use a Remote Desktop node.';
    case 'account_mismatch':
      return zh
        ? '请在两端登录同一个鱼鱼 Code 账号。'
        : 'Sign in to the same account on both devices.';
    case 'busy':
      return zh ? '节点当前已满载，请稍后再试。' : 'The node is at capacity. Try again later.';
    case 'account-limit':
      return zh
        ? '请先关闭该账号下其他查看会话后再试。'
        : 'Close another viewing session for this account and try again.';
    case 'update_host':
      return zh
        ? '请更新电脑上的鱼鱼 Code 以查看实时窗口画面。'
        : 'Update Yuyu Code on the computer to see the window.';
    case 'update_viewer':
      return zh
        ? '请更新此设备上的鱼鱼 Code 以查看窗口画面。'
        : 'Update Yuyu Code on this device to see the window.';
    case 'host_offline':
      return zh
        ? '与电脑的连接已断开，正在等待重连。'
        : 'Disconnected from the computer. Waiting to reconnect.';
    case 'disabled':
      return zh
        ? '请在电脑设置中开启「操控电脑」，并允许智能体使用此应用。'
        : 'On the computer, enable Computer use in Settings and allow the agent to use this app.';
    case 'remote_disabled':
      return zh
        ? '请在电脑上启用远程桌面插件，并在「设置 → 远程访问 → 远程桌面」中允许已配对的主人设备控制此电脑。'
        : 'On the computer, enable the Remote Desktop plugin. In Settings → Remote Access → Remote Desktop, allow paired owner devices to control this computer.';
    case 'approval_pending':
      return zh
        ? '请在电脑上批准智能体使用此应用的请求。'
        : 'Approve the agent’s request to use this app on the computer.';
    case 'forbidden':
      return zh
        ? '该窗口访问已被拒绝或撤销，请检查电脑上的配对与会话权限。'
        : 'Access to this window was denied or revoked. Check pairing and session access on the computer.';
    case 'screen_recording':
      return zh
        ? '请在 Mac 的「系统设置 → 隐私与安全性 → 录屏与系统录音」中允许鱼鱼 Code。'
        : 'On the Mac, open System Settings → Privacy & Security → Screen & System Audio Recording and allow Yuyu Code.';
    case 'accessibility':
      return zh
        ? '当前只能查看。要接管，请在 Mac「系统设置 → 隐私与安全性」的辅助功能（macOS 27 叫设备控制和数据访问，27.3 起叫系统与 App 保护覆盖）中允许鱼鱼 Code。'
        : 'View only. To take over, open System Settings → Privacy & Security on the Mac and allow Yuyu Code under Accessibility (macOS 27: Device Control and Data Access; 27.3 and later: System & App Protection Override).';
    case 'permission_unknown':
      return zh
        ? '请在电脑的系统设置里检查录屏与系统录音和辅助功能（macOS 27 叫设备控制和数据访问，27.3 起叫系统与 App 保护覆盖），再重试。'
        : 'In System Settings on the computer, check Screen & System Audio Recording and Accessibility (macOS 27: Device Control and Data Access; 27.3 and later: System & App Protection Override), then try again.';
    case 'minimized':
      return zh ? '请在电脑上还原已最小化的窗口。' : 'Restore the minimized window on the computer.';
    case 'not_visible':
      return zh ? '该窗口已被隐藏或位于其他桌面空间。' : 'The window is hidden or on another desktop.';
    case 'window_gone':
      return zh ? '该窗口已关闭。' : 'The window has closed.';
    case 'locked':
      return zh ? '请解锁电脑以查看此窗口。' : 'Unlock the computer to see this window.';
    case 'screen_only':
      return zh
        ? '此会话正在操作整个屏幕，这里仅支持展示单个窗口。'
        : 'This session is using the full screen. Only a single window can be shown here.';
    case 'remote_target':
      return zh
        ? '智能体正在操作另一台电脑，请在该电脑对应的会话中查看。'
        : 'The agent is using another computer. Open the session on that computer.';
    case 'capture_unsupported':
      return zh ? '这台电脑不支持单独共享单个窗口。' : 'This computer cannot share an individual window.';
    case 'capture_failed':
      return zh ? '无法捕获或显示该窗口，请重试。' : 'Couldn’t capture or display this window. Try again.';
    case 'frame_too_large':
      return zh
        ? '窗口画面体积过大，请缩小窗口后重试。'
        : 'The window image is too large. Make the window smaller and try again.';
    case 'control_busy':
      return zh ? '其他人正在控制此窗口，请稍后再试。' : 'Someone else is controlling this window. Try again later.';
    case 'not_controller':
      return zh ? '控制权已释放，请重新接管后再操作。' : 'Control was released. Take over again to interact.';
    case 'stale_frame':
      return zh ? '画面已更新，请确认最新画面后重试。' : 'The picture changed. Check the latest image and try again.';
    case 'focus_lost':
      return zh ? '请先在窗口内重新点按输入框后再输入。' : 'Tap the text field in this window again before typing.';
    case 'input_unsupported':
      if (hasControl) {
        return zh ? '该控件无法接收远程输入。' : 'This control can’t receive remote input.';
      }
      return zh
        ? '当前窗口仅可查看，请检查电脑上远程桌面插件的控制权限。'
        : 'This window is view only. Check the Remote Desktop plugin’s control permission on the computer.';
    default:
      return zh ? '暂时无法显示该窗口，请重试。' : 'This window can’t be shown right now. Try again.';
  }
}

/** Formats 3-stage connection diagnostics lines from a `DataLaneFailure`. */
export function computerLiveDiagnosticsLines(failure: DataLaneFailure, language: string): string[] {
  const zh = isZh(language);
  const ui = computerLiveUiStrings(language);
  let directText: string;
  switch (failure.direct) {
    case 'noAddresses': directText = zh ? '未上报局域网地址' : 'No direct address available'; break;
    case 'cellular': directText = zh ? '当前为蜂窝网络，已跳过局域网直连' : 'Skipped LAN on cellular network'; break;
    case 'localNetworkDenied': directText = zh ? '本地网络权限被拒绝' : 'Local network permission denied'; break;
    case 'timedOut': directText = zh ? '连接超时' : 'Timed out'; break;
    case 'handshake': directText = zh ? '握手失败' : 'Handshake failed'; break;
    default: directText = zh ? '无法直连到电脑' : 'Unreachable'; break;
  }
  let peerText: string;
  const peer = failure.peer;
  if (peer?.kind === 'negotiation') {
    const r = peer.localDiagnosis ?? peer.reason;
    if (r === 'symmetric_nat') peerText = zh ? '网络 NAT 类型不支持打洞' : 'Blocked by symmetric NAT';
    else if (r === 'udp_blocked') peerText = zh ? 'UDP 被当前网络拦截' : 'UDP blocked on this network';
    else if (r === 'no_stun') peerText = zh ? '未配置跨网 STUN 服务器' : 'No STUN servers available across networks';
    else if (r === 'timeout') peerText = zh ? 'P2P 建连超时' : 'Timed out';
    else peerText = zh ? 'P2P 打洞未成功' : 'ICE negotiation failed';
  } else if (peer?.kind === 'offline') {
    peerText = zh ? '控制通道未连接' : 'Control channel offline';
  } else if (peer?.kind === 'unsupported') {
    peerText = zh ? '电脑不支持 P2P 数据通道' : 'Computer does not support P2P';
  } else {
    peerText = zh ? 'P2P 握手失败' : 'Handshake failed';
  }
  let relayText: string;
  const node = failure.nodeName.length > 0 ? failure.nodeName : (zh ? '远程桌面节点' : 'Remote Desktop node');
  switch (failure.relay) {
    case 'declined': relayText = zh ? '已取消赞助节点转发' : 'Sponsored node declined'; break;
    case 'approval-timeout': relayText = zh ? '赞助节点确认超时' : 'Approval timed out'; break;
    case 'busy': relayText = zh ? `${node} 已满载` : `${node} is at capacity`; break;
    case 'account-limit': relayText = zh ? `已达账号同时查看上限 (${failure.maxStreams})` : `Account viewing limit reached (${failure.maxStreams})`; break;
    case 'signed-out': relayText = zh ? '本机未登录账号' : 'Signed out on this device'; break;
    case 'host-signed-out': relayText = zh ? '电脑未登录账号' : 'Signed out on computer'; break;
    case 'forbidden': relayText = zh ? '两端账号不一致或无权使用' : 'Account mismatch or forbidden'; break;
    case 'policy': relayText = zh ? '本机策略不允许该节点' : 'Disallowed by device relay policy'; break;
    case 'host-policy': relayText = zh ? '电脑策略不允许该节点' : 'Disallowed by computer relay policy'; break;
    case 'unsupported': relayText = zh ? '电脑版本不支持此节点' : 'Computer needs an update'; break;
    case 'no-node': relayText = zh ? '无可用远程桌面节点' : 'No Remote Desktop node available'; break;
    case 'node-failed': relayText = zh ? `${node} 连接失败` : `Failed to reach ${node}`; break;
    case 'failed': relayText = zh ? '自建中继连接失败' : 'Own relay failed'; break;
    default: relayText = zh ? '无可用自建或远程桌面中继' : 'No own or Remote Desktop relay available'; break;
  }
  const lines: string[] = [];
  if (failure.direct) lines.push(`${ui.diagDirectLabel}: ${directText}`);
  if (peer) lines.push(`${ui.diagPeerLabel}: ${peerText}`);
  lines.push(`${ui.diagRelayLabel}: ${relayText}`);
  return lines;
}
