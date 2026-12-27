import Observation

/// The viewer and its drawer share one ordered stream of answers and events.
@MainActor @Observable
public final class ShareSession {
  public struct Input: Equatable, Sendable {
    public var head: Int?
    public var shown: Int?
    public var cloudEnabled: Bool
    public var connection: Int?
    public var allowed: Bool

    public init(head: Int?, shown: Int?, cloudEnabled: Bool, connection: Int?, allowed: Bool) {
      self.head = head
      self.shown = shown
      self.cloudEnabled = cloudEnabled
      self.connection = connection
      self.allowed = allowed
    }
  }

  /// The actual audience and version, including an older version selected in the viewer.
  fileprivate struct Selection: Equatable, Sendable {
    let page: PublishedArtifact?
    let target: SharingTarget?
    let account: String?
    let access: ShareAccess
    let version: Int?
    let cloudEnabled: Bool
    let auto: Bool
    let closed: Bool
  }

  /// Bind the button to what was displayed, even if tapped before the next redraw.
  public struct Snapshot: Sendable {
    fileprivate let selection: Selection
    fileprivate let connection: Int?
    fileprivate let serial: Int
    public let failed: SharePage.Failure?
    public let plan: SharePage
    public var destination: SharingTarget? { selection.target }
  }

  private let id: String
  private let client: HostClient
  public private(set) var status: SharingStatus?
  public private(set) var doing: SharePage.Action?
  public private(set) var choice = ShareAccess.private
  private var target: SharingTarget?
  private var failure: (selection: Selection, detail: SharePage.Failure)?
  private var serial = 0
  private var revision = 0
  private var requestNumber = 0

  public init(id: String, client: HostClient) {
    self.id = id
    self.client = client
  }

  public var page: PublishedArtifact? { status?.page(id) }

  public func receive(_ value: SharingStatus) {
    revision += 1
    status = value
    if let failure, !matches(failure.selection) { resetFailure() }
  }

  private func account(_ destination: SharingTarget?) -> String? {
    switch destination {
    case .kettu: status?.kettu.account?.email
    case .cloudflare: status?.cloudflare?.accountId
    default: nil
    }
  }

  private func matches(_ selection: Selection) -> Bool {
    guard selection.page == page, selection.account == account(selection.target) else { return false }
    if page != nil { return true }
    return selection.target == SharePage.destination(target, status, cloudEnabled: selection.cloudEnabled)
  }

  /// A change event may be the refresh itself. A different answer is unsafe to act on.
  @discardableResult
  public func load(refresh: Bool = true) async -> Bool {
    requestNumber += 1
    let request = requestNumber
    let before = revision
    do {
      let answer = try await (refresh ? client.refreshSharing() : client.sharingStatus())
      guard !Task.isCancelled, request == requestNumber else { return false }
      guard before == revision else { return answer == status }
      receive(answer)
      return true
    } catch {
      return false
    }
  }

  public func select(_ next: SharingTarget) {
    guard doing == nil, page == nil else { return }
    target = next
    resetFailure()
  }

  public func select(_ next: ShareAccess) {
    guard doing == nil, page == nil else { return }
    choice = next
    resetFailure()
  }

  public func close() {
    target = nil
    choice = .private
    resetFailure()
  }

  private func resetFailure() {
    serial += 1
    failure = nil
  }

  public func discardStaleFailure(_ input: Input) {
    if failure != nil, snapshot(input).failed == nil { resetFailure() }
  }

  public func snapshot(_ input: Input) -> Snapshot {
    let destination = page?.target ?? SharePage.destination(target, status, cloudEnabled: input.cloudEnabled)
    let selection = Selection(
      page: page, target: destination, account: account(destination),
      access: page?.access ?? (destination == .cloudflare ? .public : choice),
      version: page == nil ? input.shown ?? input.head : input.head, cloudEnabled: input.cloudEnabled,
      auto: page?.target == .kettu && status?.auto?.enabled == true,
      closed: destination == .kettu && status?.kettu.offered == false)
    var failed = failure?.selection == selection ? failure?.detail : nil
    if pending, failed?.what == .publish {
      failed = .init(what: .publish, error: .init(reason: "unconfirmed", message: nil))
    }
    let plan = SharePage(
      page: page, status: status, head: input.head, cloudEnabled: input.cloudEnabled, visitors: nil,
      doing: doing, failed: failed, target: destination, choice: choice)
    return Snapshot(selection: selection, connection: input.connection, serial: serial, failed: failed, plan: plan)
  }

  private func permits(_ action: SharePage.Action, from button: Snapshot, now: Input) -> Bool {
    guard now.allowed, now.connection != nil, now.connection == button.connection, status != nil,
      serial == button.serial, button.selection == snapshot(now).selection
    else { return false }
    let plan = button.plan
    switch action {
    case .publish:
      return page == nil && button.destination != nil && button.selection.version != nil
        && (plan.buttons == [.publish] || button.failed?.what == .publish)
    case .update:
      return plan.unpublish == .on && plan.open && now.head != nil
        && (plan.notice == .newer || button.failed?.what == .update)
    case .access(let access): return plan.levels == .on && access != plan.selected && page != nil
    case .newCode: return plan.levels == .on && plan.code
    case .unpublish: return plan.unpublish == .on
    }
  }

  public func perform(
    _ action: SharePage.Action, from button: Snapshot, current: @MainActor () -> Input
  ) async {
    guard doing == nil, permits(action, from: button, now: current()) else { return }
    let selection = button.failed == nil ? button.selection : failure?.selection ?? button.selection
    doing = action
    defer {
      doing = nil
      serial += 1
    }
    if action == .publish, button.failed?.what == .publish {
      let checked = await load()
      guard permits(action, from: button, now: current()), failure != nil else { return }
      guard checked, !pending, selection.target != .kettu || status?.kettu.unreached != true else {
        failure = (selection, .init(what: action, error: .init(reason: "unconfirmed", message: nil)))
        return
      }
    }
    guard !Task.isCancelled, permits(action, from: button, now: current()),
      action != .publish || !pending
    else { return }
    failure = nil
    requestNumber += 1
    let request = requestNumber
    let before = revision
    do {
      let answer: SharingStatus
      switch action {
      case .publish:
        guard let version = selection.version, let target = selection.target else { return }
        answer = try await client.publish(id, version: version, access: selection.access, target: target)
      case .update:
        guard let version = selection.version else { return }
        answer = try await client.updatePublished(id, version: version)
      case .access(let level): answer = try await client.setShareAccess(id, level)
      case .newCode: answer = try await client.newShareCode(id)
      case .unpublish: answer = try await client.unpublish(id)
      }
      if request == requestNumber, before == revision { receive(answer) }
      if action == .unpublish {
        target = nil
        choice = .private
      }
    } catch {
      guard permits(action, from: button, now: current()) else { return }
      let reason = error as? SharingFailure ?? SharingFailure(reason: "unavailable", message: nil)
      failure = (selection, .init(what: action, error: reason))
    }
  }

  public var pending: Bool {
    page == nil && status?.unanswered?.contains(where: { $0.id == id && $0.unmatched != true }) == true
  }
}
