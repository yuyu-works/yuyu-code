import Foundation

extension SessionsSnapshot {
  /// The unfiltered Overview counts work across computers, including Bots. Its rows are capped.
  public func liveActivityRunningCount(for hostId: String) -> Int? {
    guard running > 0, hostNames?[hostId] != nil else { return nil }
    return running
  }
}

/// What the Live Activity shows of a state its host sealed: the requests that wait, which always
/// come first, else the running session the device follows, its ended turn, with or without tasks
/// left in the background, a used-up limit, a
/// brief local optimistic feedback confirmation, a paused/stale sync notice, or a neutral
/// unavailable state when the payload could not be opened or carries zero waiting requests.
public struct LiveActivityShown: Hashable, Sendable {
  public enum Kind: Hashable, Sendable {
    case requests, error, running, background, ended, limit, feedback, paused, unavailable
  }

  public var kind: Kind
  /// How many requests wait; present and strictly positive only when `kind == .requests`.
  public var count: Int?
  /// The session's title, while the device wants details.
  public var title: String?
  /// What the newest request asks, or how the turn ended.
  public var text: String?
  /// Visual tone for `.feedback` states ("allow", "deny", "option").
  public var feedbackTone: String?
  public var hostName: String?
  /// The id of the host that sealed it, as its notifications name it.
  public var host: String?
  public var sessionId: String?
  public var facts = ActivityFacts()
  /// The newest request as its notification would carry it, when the host sent its answers.
  public var answer: PushNotice?

  public static let activeStaleHorizon: TimeInterval = 30 * 60

  /// A pushed update names one computer's session. Keep its details, but show the same
  /// total as the local activity even after the computer takes over in the background.
  public mutating func applyOverview(_ overview: SessionsSnapshot?, hostId: String, now: Date = .now) {
    guard kind == .running, let overview, let syncedAt = overview.syncedAt,
      (0..<Self.activeStaleHorizon).contains(now.timeIntervalSince1970 - syncedAt / 1000),
      let count = overview.liveActivityRunningCount(for: hostId)
    else { return }
    facts.runningCount = count
  }

  /// What a state shows: nil content is one that did not open with this device's key or whose
  /// local snapshot was unavailable, mapped to a neutral `.unavailable` state rather than claiming
  /// requests are waiting.
  public init(_ content: PushContent?) {
    kind = .unavailable
    guard let content else { return }
    host = content.host
    hostName = content.hostName
    switch content.kind {
    case .waiting(let count, _):
      guard count > 0 else { return }
      kind = .requests
      self.count = count
      title = content.title
      text = content.body.map(YuyuBrand.permissionBody)
      facts = content.facts
      sessionId = content.sessionId
      if let sessionId, let requestId = facts.requestId {
        let denyId = facts.denyOnly?.optionId ?? facts.actions?.deny?.optionId
        let canQuickAllow =
          facts.risk != .destructive
          && !facts.redacted
          && !facts.requireFaceIDToAllow
          && facts.actionKind == "execute"
          && PushNotice.allowsRemoteQuickApproval(content.body)
        if let actions = facts.actions {
          let allowId = canQuickAllow ? actions.allow.optionId : nil
          if allowId != nil || denyId != nil {
            answer = PushNotice(
              host: content.host, hostName: content.hostName, tag: content.tag, kind: .permission,
              sessionId: sessionId, requestId: requestId, allow: allowId, deny: denyId)
          }
        } else if let denyOnly = facts.denyOnly {
          // App Lock or Face ID approval lock hides Allow while keeping Deny available without unlocking.
          answer = PushNotice(
            host: content.host, hostName: content.hostName, tag: content.tag, kind: .permission,
            sessionId: sessionId, requestId: requestId, allow: nil, deny: denyOnly.optionId)
        } else if facts.risk == .destructive {
          // Destructive permissions only offer Deny and Open on the Lock Screen and Dynamic Island.
          answer = PushNotice(
            host: content.host, hostName: content.hostName, tag: content.tag, kind: .permission,
            sessionId: sessionId, requestId: requestId, allow: nil, deny: denyId)
        } else if facts.quickOptions != nil, !facts.redacted, !facts.requireFaceIDToAllow {
          // Question quick options still need session and request identifiers unless redacted or locked.
          answer = PushNotice(
            host: content.host, hostName: content.hostName, tag: content.tag, kind: .permission,
            sessionId: sessionId, requestId: requestId)
        }
      }
    case .error:
      kind = .error
      title = content.title
      text = content.body
      facts = content.facts
      sessionId = content.sessionId
    case .running:
      kind = .running
      title = content.title
      facts = content.facts
      // Older hosts send the raw tool title here. A command or file detail is already display text.
      text =
        facts.activityKind == nil || facts.activityKind == "other"
        ? content.body.map { SessionActivity.displayTitle($0) } : content.body
      sessionId = content.sessionId
    case .turnEnded:
      kind = content.facts.waitsOnBackground ? .background : .ended
      title = content.title
      text = content.body
      facts = content.facts
      sessionId = content.sessionId
    case .limit:
      kind = .limit
      title = content.title
      text = content.body
      facts = content.facts
      sessionId = content.sessionId
    case .feedback(let tone):
      kind = .feedback
      feedbackTone = tone
      title = content.title
      text = content.body
      facts = content.facts
      sessionId = content.sessionId
    default:
      // A kind no Live Activity's state takes is shown as unavailable.
      self = LiveActivityShown(nil)
    }
  }

  /// Whether a local waiting permission tool may offer one-tap Allow once on the Lock Screen or
  /// Dynamic Island. Excludes extra access requests, destructive permissions, file edits/deletes/
  /// moves (whose diffs are not shown on the Lock Screen), any command not shown in full on one
  /// line, and any permission lacking an explicit `.allowOnce` option.
  public static func allowsLocalInlineApproval(for tool: ToolEntry, folder: String?) -> Bool {
    guard let perm = tool.permission,
      tool.permissionResult == nil,
      !tool.asksForAccess,
      tool.effectivePermissionRisk != .destructive,
      tool.toolKind == .execute,
      tool.fileDiffs(folder: folder).isEmpty,
      AskedSubject(tool, folder: folder).isWholeInLine
    else { return false }
    return perm.options.contains { $0.kind == .allowOnce }
  }

  /// Whether the state has something to show: requests that wait, or the session or limit it
  /// follows. An activity whose state has nothing is ended rather than left on screen.
  public var hasContent: Bool {
    switch kind {
    case .requests: count.map { $0 > 0 } ?? false
    case .error: sessionId != nil || text != nil
    case .running, .background, .ended: sessionId != nil
    case .limit: facts.resetsAt != nil || facts.window != nil
    case .feedback: title != nil || text != nil
    case .paused, .unavailable: false
    }
  }
}

/// Who updates and ends a Live Activity a host started by push: only that host, once the app
/// hands it the activity's token.
public enum LiveActivityOwner: Hashable, Sendable {
  /// The host, by its id in the app.
  case host(String)
  /// None: its attributes do not open with this device's key or name a host the device no longer
  /// has. Nothing would ever update or end it, so it would sit on the island with nothing true to
  /// show until the system ends it hours later; the app ends it.
  case nobody
  /// The device key or the hosts could not be read, as before the first unlock; asked again later.
  case unknown

  public init(attributes sealed: String, opener: PushOpener?, hosts: PushHosts?) {
    // 主 App 本地启动的实时活动直接按标记中的 App 主机 ID 认领，兼容云推送与纯局域网本地模式。
    if let localHostId = LocalActivitySnapshot.parseAttributesHostId(sealed) {
      self = .host(localHostId)
      return
    }
    guard let opener, let hosts else {
      self = .unknown
      return
    }
    guard let content = opener.open(sealed), let host = hosts.host(content.host) else {
      self = .nobody
      return
    }
    self = .host(host.appId)
  }
}
