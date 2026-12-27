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
  fileprivate struct Selection: Hashable, Sendable {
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
  public struct Snapshot: Identifiable, Sendable {
    public struct ID: Hashable, Sendable {
      fileprivate let selection: Selection
      fileprivate let connection: Int?
      fileprivate let serial: Int
    }

    public let id: ID
    public let failed: SharePage.Failure?
    public let plan: SharePage
    public var destination: SharingTarget? { id.selection.target }
  }

  public enum Availability: Equatable, Sendable {
    case loading, ready, unsupported, forbidden, failed, unreached, pending
    case checkFailed(SharingFailure)

    public var canRefresh: Bool {
      switch self {
      case .failed, .checkFailed, .unreached, .pending: true
      case .loading, .ready, .unsupported, .forbidden: false
      }
    }
  }

  private var read: Availability = .loading
  public private(set) var supported: Bool?
  private var opening = 0
  public private(set) var destinationChanged = false
  private let id: String
  private let client: HostClient
  public private(set) var status: SharingStatus?
  public private(set) var doing: SharePage.Action?
  public private(set) var choice = ShareAccess.private
  private var target: SharingTarget?
  private var failure: (selection: Selection, detail: SharePage.Failure, refusalConnection: Int?)?
  private var checkFailed = false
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
    // An unreachable service during the retry is itself a failed check.
    if doing != .publish || !value.kettu.serviceUnavailable { failure?.refusalConnection = nil }
    let wasUnmatched = unmatched
    let wasPending = pending
    let wasUncertain = page?.unconfirmed != nil
    let wasUnreached = status?.kettu.serviceUnavailable == true
    status = value
    if let failure, !matches(failure.selection) {
      resetFailure()
      destinationChanged = failure.detail.what == .publish && page == nil
    } else if wasUnmatched != unmatched {
      // An earlier button cannot authorize another page, even with the same audience.
      resetFailure()
    } else if doing == nil, failure?.detail.what == .publish, failure?.selection.target == .kettu,
      !value.kettu.serviceUnavailable,
      (wasPending && !pending) || wasUnreached
    {
      resetFailure()
    } else if doing == nil,
      wasPending != pending || wasUncertain != (page?.unconfirmed != nil)
        || (page == nil && wasUnreached != value.kettu.serviceUnavailable)
    {
      serial += 1
    }
    if page != nil { destinationChanged = false }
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

  public func availability(_ input: Input) -> Availability {
    guard input.allowed else { return .forbidden }
    guard input.connection != nil else { return .failed }
    if case .checkFailed(let refusal) = read {
      guard failure?.refusalConnection == input.connection, snapshot(input).failed?.error == refusal else {
        return .failed
      }
    }
    guard read == .ready, let status else { return read }
    if page == nil {
      if pending, snapshot(input).failed == nil { return .pending }
      if failure == nil, input.cloudEnabled, status.kettu.account != nil, !status.kettu.canShare,
        status.cloudflare == nil,
        status.kettu.offered == nil || status.kettu.serviceUnavailable
      {
        return pending ? .pending : .unreached
      }
    }
    return .ready
  }

  /// The viewer can still be loading the artifact when a long press opens the drawer.
  /// A new connection must check the capability again, even on the same HostModel.
  public func open() async {
    opening += 1
    let turn = opening
    serial += 1
    requestNumber += 1
    read = .loading
    var problem = Availability.failed
    do {
      let available = try await client.publishes()
      guard turn == opening, !Task.isCancelled else { return }
      supported = available
      guard available else {
        failure?.refusalConnection = nil
        read = .unsupported
        return
      }
      if checkFailed, let failure, failure.refusalConnection != nil, !pending {
        problem = .checkFailed(failure.detail.error)
      }
      let before = revision
      let loaded = try await load()
      guard turn == opening, !Task.isCancelled else { return }
      // A read-only refresh settles the old attempt, even when the same unmatched record remains.
      if loaded, failure?.detail.what == .publish,
        failure?.selection.target != .kettu || status?.kettu.unreached != true
      {
        resetFailure()
      }
      read = loaded || before != revision ? .ready : .failed
    } catch {
      guard turn == opening, !Task.isCancelled else { return }
      if (error as? HostRequestError)?.code == "forbidden" {
        failure?.refusalConnection = nil
        read = .forbidden
      } else {
        read = problem
      }
    }
  }

  public func prefetch() async {
    guard opening == 0, status == nil else { return }
    _ = try? await load(refresh: false)
  }

  /// A change event may be the refresh itself. A different answer is unsafe to act on.
  private func load(refresh: Bool = true) async throws -> Bool {
    requestNumber += 1
    let request = requestNumber
    let before = revision
    let answer = try await (refresh ? client.refreshSharing() : client.sharingStatus())
    guard !Task.isCancelled, request == requestNumber else { return false }
    guard before == revision else { return answer == status }
    receive(answer)
    return true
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
    opening += 1
    read = .loading
    target = nil
    choice = .private
    resetFailure()
  }

  private func resetFailure() {
    destinationChanged = false
    serial += 1
    failure = nil
    checkFailed = false
  }

  public func discardStaleFailure(_ input: Input) {
    if !input.allowed || input.connection != failure?.refusalConnection { failure?.refusalConnection = nil }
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
      doing: doing, failed: failed, target: destination, choice: choice, unmatched: unmatched,
      destinationChanged: destinationChanged, checkFailed: failed?.what == .publish && checkFailed)
    let id = Snapshot.ID(selection: selection, connection: input.connection, serial: serial)
    return Snapshot(id: id, failed: failed, plan: plan)
  }

  /// A press can end before SwiftUI replaces the old control.
  public func item(from button: Snapshot, now: Input) -> SharePage.Item? {
    guard let page, availability(now) == .ready else { return nil }
    let current = snapshot(now)
    guard button.id == current.id else { return nil }
    return current.plan.item(for: page)
  }

  private func permits(_ action: SharePage.Action, from button: Snapshot, now: Input) -> Bool {
    guard now.allowed, now.connection != nil, status != nil, button.id == snapshot(now).id
    else { return false }
    let plan = button.plan
    switch action {
    case .publish:
      if button.failed == nil, button.destination == .kettu, status?.kettu.serviceUnavailable == true {
        return false
      }
      return page == nil && button.destination != nil && button.id.selection.version != nil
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
    _ action: SharePage.Action, from button: Snapshot, confirmed: Bool = false, current: @MainActor () -> Input
  ) async {
    guard doing == nil, availability(current()) == .ready,
      confirmed || (action != .access(.public) && action != .unpublish),
      permits(action, from: button, now: current())
    else { return }
    let selection: Selection
    if button.failed?.what == action {
      guard let failure, failure.selection == button.id.selection else { return }
      selection = failure.selection
    } else {
      selection = button.id.selection
    }
    destinationChanged = false
    doing = action
    defer {
      doing = nil
      serial += 1
    }
    if action == .publish, button.failed?.what == .publish {
      let checked = (try? await load()) == true
      guard permits(action, from: button, now: current()), failure != nil else { return }
      // Only the publish or a matching unanswered record can establish a missing receipt.
      checkFailed = !checked || (selection.target == .kettu && status?.kettu.unreached == true)
      guard !checkFailed, !pending else { return }
      // A refused republish can leave the same unmatched record on the computer.
      if unmatched {
        resetFailure()
        return
      }
    }
    guard !Task.isCancelled, permits(action, from: button, now: current()),
      action != .publish || !pending
    else { return }
    failure = nil
    checkFailed = false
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
      let refused = (error as? HostRequestError)?.code == "forbidden"
      let reason =
        error as? SharingFailure
        ?? SharingFailure(reason: action == .publish && !refused ? "unconfirmed" : "unavailable", message: nil)
      // A missing reply can precede the change event. Do not expose the old code in between.
      if var page = selection.page, page.target == .kettu, !refused, reason.unchanged != true,
        ["network", "unavailable", "failed"].contains(reason.reason),
        let widest = page.possibleAccess(after: action),
        let index = status?.published.firstIndex(where: { $0.id == id })
      {
        page.unconfirmed = widest
        page.code = nil
        status?.published[index] = page
        return
      }
      let rejected =
        action == .publish && error is SharingFailure
        && !["network", "unavailable", "failed", "unconfirmed"].contains(reason.reason)
      failure = (selection, .init(what: action, error: reason), rejected ? button.id.connection : nil)
    }
  }

  private var unanswered: SharingStatus.Unanswered? {
    guard page == nil else { return nil }
    return status?.unanswered?.first { $0.id == id }
  }

  public var pending: Bool { unanswered.map { $0.unmatched != true } ?? false }
  public var unmatched: Bool { unanswered?.unmatched == true }
}

extension PublishedArtifact {
  fileprivate func possibleAccess(after action: SharePage.Action) -> ShareAccess? {
    switch action {
    case .access(let next): next == .public || access == .private ? next : access
    case .newCode, .unpublish: access
    case .publish, .update: nil
    }
  }
}
