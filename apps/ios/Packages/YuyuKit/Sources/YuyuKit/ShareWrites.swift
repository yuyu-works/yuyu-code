import Observation

/// Live viewers share the last answer. Once they leave, only unresolved writes survive.
@MainActor
final class ShareWrites {
  private struct Viewer {
    weak var state: ShareState?
  }

  private var viewers: [String: Viewer] = [:]
  fileprivate var pending: [String: ShareWrite] = [:]

  nonisolated init() {}

  func state(for id: String) -> ShareState {
    if let state = viewers[id]?.state { return state }
    viewers = viewers.filter { $0.value.state != nil }
    let state = ShareState(id: id, owner: self)
    viewers[id] = Viewer(state: state)
    return state
  }
}

@MainActor @Observable
final class ShareState {
  private let id: String
  private let owner: ShareWrites
  private(set) var raw: SharingStatus?
  private(set) var status: SharingStatus?
  private(set) var revision = 0
  private(set) var generation = 0
  private(set) var sending: SharePage.Action?
  private(set) var write: ShareWrite? {
    didSet { owner.pending[id] = write }
  }

  init(id: String, owner: ShareWrites) {
    self.id = id
    self.owner = owner
    write = owner.pending[id]
  }

  var publishing: ShareWrite? { write?.action == .publish ? write : nil }

  private func protectedStatus() -> SharingStatus? {
    guard var status = raw, let write, let index = status.published.firstIndex(where: { $0.id == id })
    else { return raw }
    if write.action == .publish {
      // A page on a different account cannot turn this publish into an update.
      status.published.remove(at: index)
    } else if sending == nil, status.published[index].target == .kettu {
      let reported = status.published[index].unconfirmed
      if reported == nil || reported == .private || write.access == .public {
        status.published[index].unconfirmed = write.access
      }
      status.published[index].code = nil
    }
    return status
  }

  func begin(_ write: ShareWrite) {
    revision += 1
    self.write = write
    sending = write.action
  }

  func finish(rejected: Bool, hostFailed: Bool) {
    sending = nil
    revision += 1
    generation += 1
    if rejected {
      write = nil
    } else if hostFailed, publishing != nil {
      write?.hostFailed = true
    }
    status = protectedStatus()
  }

  func receive(_ value: SharingStatus, source: ShareWrite.Source) {
    revision += 1
    raw = value
    defer { status = protectedStatus() }
    guard var pending = write, source != .cache else { return }
    if pending.resolved(by: value, id: id, source: source) {
      write = nil
      generation += 1
    } else {
      write = pending
    }
  }
}

/// Keep neither the viewer nor a copy of the access code in the computer's pending writes.
struct ShareWrite {
  enum Source { case cache, event, refresh, answer }

  let action: SharePage.Action
  let target: SharingTarget
  let account: String?
  let access: ShareAccess
  let version: Int
  let previousUnmatched: Bool
  let url: String?
  let previousAccess: ShareAccess?
  let previousCode: Int?
  var sawUnanswered = false
  var hostFailed = false

  mutating func resolved(by value: SharingStatus, id: String, source: Source) -> Bool {
    let page = value.page(id)
    guard account != nil, value.account(target) == account, page?.otherAccount != true else { return false }
    let reached = value.kettu.canShare && value.kettu.unreached != true
    if action == .publish {
      if let page {
        return page.target == target && page.version >= version && page.unconfirmed == nil
          && (target == .cloudflare || source == .answer || reached)
      }
      // The host hides a first publish while sending. After a transport timeout a
      // refresh with no page means nothing unless we saw its unanswered record.
      guard let record = value.unanswered?.first(where: { $0.id == id }) else {
        return (sawUnanswered || hostFailed) && (target == .cloudflare || reached) && source == .refresh
      }
      guard target == .kettu, record.otherAccount == false, record.access == access else { return false }
      if record.unmatched == true {
        return reached && (!previousUnmatched || (sawUnanswered && source == .refresh))
      }
      sawUnanswered = true
      return false
    }

    guard let page else {
      return (source == .answer && action == .unpublish) || (source == .refresh && reached)
    }
    guard page.target == .kettu, page.url == url, page.version >= version, page.unconfirmed == nil else { return false }
    // Events carry all pages. Another page changing says nothing about this one.
    guard reached || source == .answer else { return false }
    return source == .refresh || page.access != previousAccess
      || (page.code != nil && page.code?.hashValue != previousCode)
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
