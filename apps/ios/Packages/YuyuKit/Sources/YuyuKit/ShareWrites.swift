import Observation

/// One in-memory view of a computer's published pages, including writes that outlive a viewer.
@MainActor @Observable
public final class ShareWrites {
  private(set) var raw: SharingStatus?
  private(set) var status: SharingStatus?
  private(set) var revision = 0
  private(set) var generation: [String: Int] = [:]
  private(set) var sending: [String: SharePage.Action] = [:]
  private(set) var pending: [String: ShareWrite] = [:]

  // Access changes need not advance the artifact version or publication date.
  // Remember superseded codes only as process-local fingerprints.
  private struct Page: Hashable {
    let id: String
    let url: String
    let target: SharingTarget

    init(_ page: PublishedArtifact, original: ShareWrite? = nil) {
      id = page.id
      url = original?.url ?? page.url
      target = original?.target ?? page.target
    }
  }

  private struct History {
    var codes: Set<Int> = []
    var access: [ShareAccess: Int] = [:]
    var removed: (date: Double, version: Int)?
  }

  @ObservationIgnored private var retired: [Page: History] = [:]
  @ObservationIgnored private var checking: [Page: (account: String?, code: Int)] = [:]

  nonisolated init() {}

  /// The drawer keeps its disabled code row while sending. Settings has no such busy state.
  public var settings: SharingStatus? {
    guard var value = status else { return nil }
    for index in value.published.indices where sending[value.published[index].id] != nil {
      value.published[index].code = nil
    }
    return value
  }

  /// A menu can stay up across an account switch, a write, or a replacement page.
  public func item(for shown: PublishedArtifact, in menu: SharingStatus) -> SharePage.Item? {
    guard let status, let page = status.page(shown.id), Page(page) == Page(shown),
      !page.takenDown, !shown.takenDown
    else { return nil }
    let confirmed =
      pending[page.id] == nil && sending[page.id] == nil && page == shown
      && status.account(page.target) == menu.account(page.target) && page.openTo == .code
    return SharePage.Item(url: page.url, code: confirmed ? page.code : nil, canSend: false)
  }

  public func receive(_ value: SharingStatus) {
    receive(value, source: .event)
  }

  // A pending event can follow the failure. The refresh itself may broadcast a clean
  // list before it returns, so remember which pages the host was checking at the start.
  func beginRead(refresh: Bool) -> Int {
    if refresh, let raw {
      for (id, write) in pending where !write.sawUnconfirmed {
        guard let page = raw.page(id), page.unconfirmed != nil, write.owns(raw, id: id), write.matches(page) else {
          continue
        }
        pending[id]?.sawUnconfirmed = true
      }
    }
    return revision
  }

  /// A settings read or account change must not roll back intervening events or writes.
  public func read(
    refresh: Bool = false, _ operation: @MainActor () async throws -> SharingStatus?
  ) async rethrows {
    let before = beginRead(refresh: refresh)
    let writes = generation
    let active = sending
    guard let answer = try await operation(), !Task.isCancelled else { return }
    // A refresh can broadcast its result before returning it to Settings.
    if before != revision {
      guard refresh, answer == raw, generation == writes, sending == active else { return }
    }
    receive(answer, source: refresh ? .refresh : .cache)
  }

  private func protectedStatus() -> SharingStatus? {
    guard var value = raw, !pending.isEmpty || !checking.isEmpty else { return raw }
    value.published = value.published.compactMap { page in
      let write = pending[page.id]
      // A page on a different account cannot turn a first publish into an update.
      guard write?.action != .publish else { return nil }
      guard page.target == .kettu else { return page }
      let pendingAccess = sending[page.id] == nil ? write?.access : nil
      guard let access = checking[Page(page)] == nil ? pendingAccess : .code else { return page }
      var safe = page
      if page.unconfirmed == nil || page.unconfirmed == .private || access == .public {
        safe.unconfirmed = page.access == .public ? .public : access
      }
      safe.code = nil
      return safe
    }
    return value
  }

  func begin(_ write: ShareWrite, id: String) {
    revision += 1
    pending[id] = write
    sending[id] = write.action
  }

  func finish(_ id: String, rejected: Bool, hostFailed: Bool = false) {
    sending[id] = nil
    revision += 1
    generation[id, default: 0] += 1
    // A late refusal cannot vouch for a page which disappeared on an account switch.
    if rejected, pending[id]?.accountChanged != true {
      pending[id] = nil
    } else if hostFailed, pending[id]?.action == .publish {
      pending[id]?.hostFailed = true
    }
    status = protectedStatus()
  }

  /// Merge a write reply only for the artifact it answers. Other rows are a snapshot
  /// from before any intervening event, even when this write succeeded.
  func answer(_ value: SharingStatus, id: String) {
    guard var current = raw, var write = pending[id],
      !write.accountChanged, current.account(write.target) == write.account,
      write.url == nil || current.page(id)?.url == write.url
    else { return }
    guard write.resolved(by: value, id: id, source: .answer) else {
      if write.action != .publish { pending[id] = write }
      return
    }
    // Another device can change the audience before our code rotation returns.
    if let latest = current.page(id), latest.access != write.previousAccess,
      let reply = value.page(id), reply.access != latest.access, write.action != .publish
    {
      if let code = reply.code { checking[Page(reply)] = (write.account, code.hashValue) }
      return
    }
    current.published.removeAll { $0.id == id }
    if let page = value.page(id) { current.published.append(page) }
    current.unanswered?.removeAll { $0.id == id }
    receive(current, source: .answer, answering: id)
  }

  func receive(_ value: SharingStatus, source: ShareWrite.Source, answering: String? = nil) {
    revision += 1
    let previous = Dictionary(raw?.published.map { ($0.id, $0) } ?? [], uniquingKeysWith: { first, _ in first })
    var next = value
    var stale = Set<String>()
    next.published = value.published.compactMap { page in
      let key = Page(page)
      let old = previous[page.id].flatMap {
        raw?.account($0.target) == value.account($0.target) && $0.otherAccount == page.otherAccount ? $0 : nil
      }
      let history = retired[key]
      if let last = history?.removed, page.publishedAt <= last.date, page.version <= last.version,
        pending[page.id]?.action != .publish
      {
        stale.insert(page.id)
        return old
      }
      if let old, Page(old) == key,
        page.version < old.version || page.publishedAt < old.publishedAt
      {
        stale.insert(page.id)
        return old
      }
      if let code = page.code, history?.codes.contains(code.hashValue) == true, source != .answer {
        stale.insert(page.id)
        return old
      }
      if source == .event || source == .cache, let old, Page(old) == key,
        let version = history?.access[page.access], page.version <= version,
        page.unconfirmed == nil, old.access != page.access, pending[page.id] == nil
      {
        // A real reversal and a replay look identical. Keep only the address until a fresh list decides.
        guard let code = old.code else { return old }
        if checking[key] == nil { checking[key] = (value.account(page.target), code.hashValue) }
      }
      if let held = checking[key], source == .refresh, value.kettu.canShare, value.kettu.unreached != true,
        !page.otherAccount, held.account == value.account(page.target), page.unconfirmed == nil
      {
        if page.code?.hashValue != held.code { retired[key, default: History()].codes.insert(held.code) }
        checking[key] = nil
      }
      return page
    }

    for (id, var write) in pending {
      if write.action != .publish, !write.owns(next, id: id) {
        write.accountChanged = true
        write.sawUnconfirmed = false
      }
      let active = sending[id] != nil
      if source != .cache, answering == nil || answering == id, !stale.contains(id),
        write.resolved(by: next, id: id, source: source, active: active)
      {
        if let old = previous[id] ?? next.page(id) {
          // The last event may have shown this artifact under a different account or URL.
          let key = Page(old, original: write)
          let result = next.page(id)
          if write.action == .unpublish, result == nil {
            retired[key, default: History()].removed = (old.publishedAt, write.version)
          }
          if case .access = write.action, let access = write.previousAccess, access != .code, result?.access != access {
            retired[key, default: History()].access[access] = write.version
          }
          if let code = write.previousCode, result?.code?.hashValue != code {
            retired[key, default: History()].codes.insert(code)
          }
        }
        pending[id] = nil
        generation[id, default: 0] += 1
      } else {
        pending[id] = write
        // A missing row in an event cannot turn an unresolved change into a new draft.
        if write.action != .publish, next.page(id) == nil, write.owns(next, id: id),
          let raw, write.owns(raw, id: id), let old = previous[id], old.target == write.target, old.url == write.url
        {
          next.published.append(old)
        }
      }
    }
    for page in next.published where page.unconfirmed == nil && pending[page.id] == nil {
      guard checking[Page(page)] == nil, let old = previous[page.id], Page(old) == Page(page),
        raw?.account(page.target) == next.account(page.target), let code = old.code, code != page.code
      else {
        continue
      }
      retired[Page(old), default: History()].codes.insert(code.hashValue)
    }
    raw = next
    status = protectedStatus()
  }
}

struct ShareWrite {
  enum Source { case cache, event, refresh, answer }

  let action: SharePage.Action
  let target: SharingTarget
  let account: String?
  let access: ShareAccess
  var version: Int
  let previousUnmatched: Bool
  let url: String?
  let previousAccess: ShareAccess?
  let previousCode: Int?
  var sawUnanswered = false
  var hostFailed = false
  var accountChanged = false
  var sawUnconfirmed = false

  func owns(_ value: SharingStatus, id: String) -> Bool {
    account != nil && value.account(target) == account && value.page(id)?.otherAccount != true
  }

  func matches(_ page: PublishedArtifact) -> Bool {
    page.target == target && page.url == url && page.version >= version
  }

  mutating func resolved(by value: SharingStatus, id: String, source: Source, active: Bool = false) -> Bool {
    guard owns(value, id: id) else { return false }
    let page = value.page(id)
    let source: Source = active && source == .refresh ? .event : source
    let reached = value.kettu.canShare && value.kettu.unreached != true
    if action == .publish {
      if let page {
        return page.target == target && page.version >= version && page.unconfirmed == nil
          && (target == .cloudflare || (page.access == access && (source == .answer || reached)))
      }
      guard let record = value.unanswered?.first(where: { $0.id == id }) else {
        return (sawUnanswered || hostFailed) && (target == .cloudflare || reached) && source == .refresh
      }
      guard target == .kettu, record.otherAccount == false, record.access == access else { return false }
      if record.unmatched == true {
        // A first sighting can be a historical record, even for the same audience.
        return reached
          && ((sawUnanswered && (source == .refresh || hostFailed))
            || (hostFailed && !previousUnmatched && source == .refresh))
      }
      sawUnanswered = true
      return false
    }

    guard let page else {
      return action == .unpublish && (source == .answer || (source == .refresh && reached))
        && value.unanswered?.contains(where: { $0.id == id }) != true
    }
    guard matches(page) else { return false }
    version = page.version
    if page.unconfirmed != nil {
      if active || source == .refresh || source == .answer { sawUnconfirmed = true }
      return false
    }
    guard reached || source == .answer else { return false }
    // Older hosts can skip locked pages. The original value alone proves nothing.
    // A cleared queue or a different audience can also be the result of a second device's write.
    if source == .refresh, sawUnconfirmed || (action != .unpublish && page.access != previousAccess) {
      return true
    }
    switch action {
    case .access(let level): return page.access == level
    case .newCode: return page.access == .code && page.code != nil && page.code?.hashValue != previousCode
    default: return false
    }
  }
}

extension HostClient {
  /// Settings can take down the same page as the drawer. Claim the write before yielding.
  @MainActor public func unpublishFromSettings(_ page: PublishedArtifact, in menu: SharingStatus) async throws {
    let id = page.id
    let account = menu.account(page.target)
    guard let current = shareWrites.status, current.page(id) == page,
      account != nil, current.account(page.target) == account, !page.otherAccount,
      shareWrites.pending[id] == nil, shareWrites.sending[id] == nil
    else { throw SharingFailure(reason: "unconfirmed", message: nil) }
    if page.target != .kettu {
      try await shareWrites.read { try await unpublish(id).available() }
      return
    }
    let write = ShareWrite(
      action: .unpublish, target: page.target, account: account, access: page.access, version: page.version,
      previousUnmatched: false, url: page.url, previousAccess: page.access, previousCode: page.code?.hashValue)
    shareWrites.begin(write, id: id)
    do {
      let answer = try await unpublish(id)
      shareWrites.answer(answer, id: id)
      shareWrites.finish(id, rejected: false)
    } catch {
      let rejected = (error as? HostRequestError)?.code == "forbidden" || (error as? SharingFailure)?.unchanged == true
      shareWrites.finish(id, rejected: rejected)
      throw error
    }
  }
}

extension SharingStatus {
  func account(_ destination: SharingTarget?) -> String? {
    switch destination {
    case .kettu: kettu.account?.email
    case .cloudflare: cloudflare?.accountId
    default: nil
    }
  }
}
