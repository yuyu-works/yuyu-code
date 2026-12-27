/// The controls and messages for one snapshot of the host's sharing state.
public struct SharePage: Equatable, Decodable, Sendable {
  public enum Action: Equatable, Sendable {
    case publish, update, access(ShareAccess), newCode, unpublish
  }

  public struct Failure: Equatable, Sendable {
    public let what: Action
    public let error: SharingFailure

    public init(what: Action, error: SharingFailure) {
      self.what = what
      self.error = error
    }
  }

  public enum Scene: String, Decodable, Sendable {
    case `private`, code, `public`, new, busy, fail, none
  }

  public enum Head: String, Decodable, Sendable {
    case `private`, code, `public`, new, publishing, publishFailed, updateFailed, takenDown, nowhere
    case accessUnconfirmed, publishUnconfirmed
  }

  public enum Sub: String, Decodable, Sendable {
    case version, auto, watching, onCloudflare, newHint, willBePrivate, willBeCode, willBePublic, reason, stillOld
  }

  public enum Notice: String, Decodable, Sendable {
    case failed, closed, cloudOff, otherAccount, codeLocked, newer, nearlyFull, reason, unmatched
    case accessUnconfirmed, destinationChanged, unreached, checkFailed
  }

  public enum Note: String, Decodable, Sendable {
    case cdn, cloudflarePublic, takenDown, signInOrCloudflare, cloudOffOrCloudflare, closedOrCloudflare
  }

  public enum Button: String, Decodable, Sendable {
    case copyLink, copyLinkAndCode, send, publish, publishing, retry, openSharingSettings
  }

  public enum Control: String, Decodable, Sendable {
    case on, off, none
  }

  public private(set) var scene: Scene?
  public private(set) var head: Head?
  public private(set) var sub: [[Sub]] = []
  public private(set) var notice: Notice?
  public private(set) var refreshProblem: Notice?
  public private(set) var link = false
  public private(set) var open = false
  public private(set) var publishTo = false
  public private(set) var levels: Control = .none
  public private(set) var selected: ShareAccess?
  public private(set) var spinner: ShareAccess?
  public private(set) var code = false
  public private(set) var note: Note?
  public private(set) var buttons: [Button] = []
  public private(set) var unpublish: Control = .none

  public var canSend: Bool {
    buttons.contains(.send) && spinner == nil && (!code || buttons.first == .copyLinkAndCode)
  }
  public var canRefresh: Bool { notice == .accessUnconfirmed || refreshProblem != nil }

  /// The code row can stay visible while only the address is safe to copy.
  public struct Item: Hashable, Sendable {
    public let url: String
    public let code: String?
    public let canSend: Bool
  }

  public func item(for page: PublishedArtifact) -> Item? {
    guard buttons.first == .copyLink || buttons.first == .copyLinkAndCode else { return nil }
    return Item(url: page.url, code: buttons.first == .copyLinkAndCode ? page.code : nil, canSend: canSend)
  }

  /// A live page changes on the computer. Previewing an intermediate detent is a write.
  public func accessChange(to level: ShareAccess, ended: Bool) -> Action? {
    guard levels == .on, level != selected, !link || ended else { return nil }
    return .access(level)
  }

  public static func targets(_ status: SharingStatus?, cloudEnabled: Bool) -> [SharingTarget] {
    guard let status else { return [] }
    var targets: [SharingTarget] = []
    // A failed lookup must not select a public destination in place of the user's choice.
    if YuyuBrand.CLOUD_SHARING && cloudEnabled && (status.kettu.canShare || status.kettu.serviceUnavailable) {
      targets.append(.kettu)
    }
    if status.cloudflare != nil { targets.append(.cloudflare) }
    return targets
  }

  public static func destination(
    _ selected: SharingTarget?, _ status: SharingStatus?, cloudEnabled: Bool
  ) -> SharingTarget? {
    let available = targets(status, cloudEnabled: cloudEnabled)
    if let selected, available.contains(selected) { return selected }
    return available.first
  }

  public init(
    page: PublishedArtifact?, status: SharingStatus?, head: Int?, cloudEnabled: Bool, visitors: Int?,
    doing: Action?, failed: Failure?, target: SharingTarget?, choice: ShareAccess, unmatched: Bool = false,
    destinationChanged: Bool = false, checkFailed: Bool = false
  ) {
    guard let status else { return }
    if cloudEnabled, status.kettu.serviceUnavailable, page == nil || page?.target == .kettu {
      refreshProblem = .unreached
    } else if checkFailed {
      refreshProblem = .checkFailed
    }
    defer {
      if doing == nil, notice == nil { notice = refreshProblem }
    }
    let closed = status.kettu.offered == false
    guard let page else {
      if unmatched, doing == nil, failed == nil { notice = .unmatched }
      let targets = Self.targets(status, cloudEnabled: cloudEnabled)
      let fixed = doing == .publish || failed?.error.reason == "unconfirmed"
      let chosen = fixed ? target : Self.destination(target, status, cloudEnabled: cloudEnabled)
      guard let destination = chosen else {
        scene = Scene.none
        self.head = .nowhere
        note = closed ? .closedOrCloudflare : cloudEnabled ? .signInOrCloudflare : .cloudOffOrCloudflare
        buttons = [.openSharingSettings]
        return
      }
      publishTo = targets.count > 1 || !targets.contains(destination)
      note = destination == .cloudflare ? .cloudflarePublic : .cdn
      if destination == .kettu {
        levels = doing == nil && !fixed ? .on : .off
        selected = choice
      }
      if doing == .publish {
        scene = .busy
        self.head = .publishing
        switch destination == .cloudflare ? ShareAccess.public : choice {
        case .private: sub = [[.willBePrivate]]
        case .code: sub = [[.willBeCode]]
        case .public: sub = [[.willBePublic]]
        }
        buttons = [.publishing]
      } else if let failed, failed.what == .publish, target == nil || target == destination {
        showFailure(failed.error, updating: false)
      } else {
        scene = .new
        self.head = .new
        if !unmatched { sub = [[.newHint]] }
        buttons = [.publish]
      }
      if doing == nil, notice == nil, destinationChanged { notice = .destinationChanged }
      return
    }

    link = true
    let hosted = page.target == .kettu
    let locked = page.otherAccount || (hosted && (!cloudEnabled || closed))
    unpublish = locked || doing != nil ? .off : .on
    if page.takenDown {
      scene = .fail
      self.head = .takenDown
      note = .takenDown
      if failed?.what == .unpublish { notice = .failed }
      return
    }

    open = true
    if page.unconfirmed != nil {
      scene = Scene(rawValue: page.access.rawValue)
      self.head = .accessUnconfirmed
      notice = .accessUnconfirmed
      buttons = [.copyLink]
      unpublish = .off
      return
    }
    if let failed, failed.what == .update, !locked {
      showFailure(failed.error, updating: true)
      return
    }

    let follows = hosted && status.auto?.enabled == true
    let access = hosted ? page.access : .public
    scene = Scene(rawValue: access.rawValue)
    self.head = Head(rawValue: access.rawValue)
    if hosted {
      levels = unpublish
      selected = access
      if case .access(let next) = doing { spinner = next }
      code = access == .code && page.code != nil
      sub = [[.version]]
      let watching = access != .private && (visitors ?? 0) > 0
      if access == .public {
        // Keep the sky below this line clear.
        if watching { sub[0].append(.watching) } else if follows { sub[0].append(.auto) }
      } else {
        if follows { sub.append([.auto]) }
        if watching { sub.append([.watching]) }
      }
    } else {
      sub = [[.onCloudflare]]
    }
    let changingAccess = spinner != nil || doing == .newCode || doing == .unpublish
    buttons = [code && !changingAccess ? .copyLinkAndCode : .copyLink]
    // Keep both buttons in place while the code row is visible, including at large text sizes.
    if code || (access != .private && doing != .unpublish && doing != .newCode) { buttons.append(.send) }

    if let failed, failed.what != .publish, failed.what != .update {
      notice = .failed
    } else if hosted && closed {
      notice = .closed
    } else if hosted && !cloudEnabled {
      notice = .cloudOff
    } else if page.otherAccount {
      notice = .otherAccount
    } else if access == .code && page.codeLocked {
      notice = .codeLocked
    } else if !follows, let head, head > page.version {
      notice = .newer
    } else if hosted, let storage = status.kettu.storage, storage.limit > 0, storage.used / storage.limit >= 0.9 {
      notice = .nearlyFull
    }
  }

  private mutating func showFailure(_ failure: SharingFailure, updating: Bool) {
    scene = .fail
    head = updating ? .updateFailed : failure.reason == "unconfirmed" ? .publishUnconfirmed : .publishFailed
    if ["network", "rate_limited", "unavailable"].contains(failure.reason) {
      sub = [[.reason]]
    } else {
      notice = .reason
    }
    if updating { sub.append([.stillOld]) }
    buttons = [.retry]
  }
}
