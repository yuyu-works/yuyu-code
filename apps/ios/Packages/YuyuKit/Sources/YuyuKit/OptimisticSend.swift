import Foundation

/// 一条尚在等待主机回声确认的本地乐观用户消息条目。
public struct PendingOptimisticSend: Hashable, Sendable, Identifiable {
  /// 乐观条目的本地唯一 ID 前缀，用于与主机分配的真实 ID 区分，并确保不被写入磁盘缓存。
  public static let idPrefix = "optimistic:"

  /// 当找不到基准前驱条目且线程原本非空时，用于匹配快照回声的时间容差（60 秒），与桌面端 `ECHO_SKEW_MS` 一致。
  public static let echoSkewMs: Double = 60_000

  public let id: String
  public let entry: UserEntry
  public let entryJSON: JSONObject
  /// Where the thread was when it went, which its echo in a snapshot comes after.
  public let mark: SentMark

  public static func isOptimistic(id: String) -> Bool {
    id.hasPrefix(idPrefix)
  }

  /// 构造一条待确认的乐观发送记录，并生成对应的线程 JSON 对象。
  public static func make(
    id: String = "\(idPrefix)\(UUID().uuidString)",
    content: [UserContent],
    steered: Bool = false,
    mark: SentMark
  ) throws -> PendingOptimisticSend {
    let entry = UserEntry(id: id, content: content, at: mark.at, steered: steered ? true : nil)
    var json: JSONObject = [
      "kind": "user",
      "id": .string(id),
      "content": try JSONValue(encoding: content),
      "at": .double(mark.at),
    ]
    if steered { json["steered"] = .bool(true) }
    return PendingOptimisticSend(id: id, entry: entry, entryJSON: json, mark: mark)
  }
}

/// Where a session's thread was when a message of this device's went, to find the message in it
/// later. With it, one whose answer was lost with the connection is neither sent twice nor said
/// not to have gone.
public struct SentMark: Codable, Hashable, Sendable {
  public enum Delivery: Hashable, Sendable {
    /// The thread or its queue has it.
    case arrived
    case missing
    /// The thread has gone on since, past what this device holds of it.
    case unknown
  }

  /// The last entry the thread held, besides messages still on their way; nil for an empty one.
  public var after: String?
  /// When it went, in milliseconds.
  public var at: Double

  public init(after: String?, at: Double) {
    self.after = after
    self.at = at
  }

  public init(in thread: ThreadState, at date: Date = .now) {
    after = thread.order.last { !PendingOptimisticSend.isOptimistic(id: $0) }
    at = (date.timeIntervalSince1970 * 1000).rounded()
  }

  /// Whether `content`, sent at this mark, is in the thread as the host has it now. `whole` says the
  /// thread is here from its first entry. What it finds goes into `taken`, so that each of several
  /// messages with the same words has to find its own.
  public func delivery(
    of content: [UserContent], in thread: ThreadState, whole: Bool, ownDeviceId: String?, taken: inout Set<String>
  ) -> Delivery {
    let queued = thread.session.queue.last { item in
      !taken.contains(item.id) && item.at >= earliest
        && (ownDeviceId == nil || item.device?.id == ownDeviceId)
        && OptimisticSendQueue.sameContent(item.content, content)
    }
    if let found = echo(of: content, in: thread, ownDeviceId: ownDeviceId, besides: taken) ?? queued?.id {
      taken.insert(found)
      return .arrived
    }
    if whole || after.map({ thread.raw[$0] != nil }) == true { return .missing }
    // Its first entry with a time tells how far back the page goes.
    let start = thread.order.lazy.compactMap { thread.raw[$0]?["at"]?.numberValue }.first
    return start.map { $0 < earliest } == true ? .missing : .unknown
  }

  /// The entry a message sent at this mark became, the latest with its content.
  fileprivate func echo(
    of content: [UserContent], in thread: ThreadState, ownDeviceId: String?, besides taken: Set<String>
  ) -> String? {
    let found = after.flatMap { thread.order.firstIndex(of: $0) }
    return thread.order[(found.map { $0 + 1 } ?? 0)...].last { id in
      guard !taken.contains(id), case .user(let user)? = thread.byId[id],
        OptimisticSendQueue.isOwnEcho(user, ownDeviceId: ownDeviceId),
        OptimisticSendQueue.sameContent(content, user.content)
      else { return false }
      // Without the entry it went after, only its time tells it from the same words sent before.
      return found != nil || after == nil || (user.at ?? 0) >= earliest
    }
  }

  private var earliest: Double { at - PendingOptimisticSend.echoSkewMs }
}

/// Tracks how an offline-held or in-flight message is currently represented in the UI so it never
/// appears in both `HeldMessages` and either the thread or `ComposerQueue`.
public struct HeldMessageDeliveryState: Hashable, Sendable {
  /// Optimistic bubble id while shown in the thread.
  public var bubble: String?
  /// Optimistic queue local id while shown in `ComposerQueue`.
  public var pendingQueueId: String?
  /// Whether the host's answer is currently awaited.
  public var isSending: Bool
  /// Whether the send has been in flight long enough (or retried while draining) to show a
  /// "Sending…" card when neither the thread nor `ComposerQueue` displays it.
  public var isLate: Bool

  public init(
    bubble: String? = nil,
    pendingQueueId: String? = nil,
    isSending: Bool = false,
    isLate: Bool = false
  ) {
    self.bubble = bubble
    self.pendingQueueId = pendingQueueId
    self.isSending = isSending
    self.isLate = isLate
  }

  public var isWaiting: Bool { !isSending }

  /// Whether this message should appear in `HeldMessages` above the composer.
  public var showsInHeldCards: Bool {
    bubble == nil && pendingQueueId == nil && (isWaiting || isLate)
  }

  /// Marks this message as in flight with its active thread bubble or optimistic queue card.
  public mutating func beginSending(
    bubble: String? = nil,
    pendingQueueId: String? = nil,
    wasAlreadyHeld: Bool
  ) {
    self.bubble = bubble
    self.pendingQueueId = pendingQueueId
    isSending = true
    if wasAlreadyHeld { isLate = true }
  }

  /// Returns this message to the waiting state after a transient failure (`offline` /
  /// `host_restarted`), clearing optimistic thread/queue representations so it reappears in
  /// `HeldMessages`.
  public mutating func returnToWaiting() {
    isSending = false
    isLate = false
    bubble = nil
    pendingQueueId = nil
  }
}

/// 乐观发送气泡的指纹比较、回声匹配与回滚管理（1:1 对齐桌面端 `threads.ts`）。
public struct OptimisticSendQueue: Sendable {
  /// 按发送先后顺序保存挂起中的乐观发送条目。
  public private(set) var pending: [PendingOptimisticSend] = []
  /// The bubbles whose messages the host's copies replaced, until `takeSettled` hands them over.
  private var settled: Set<String> = []

  public init() {}

  public var isEmpty: Bool { pending.isEmpty }

  /// 立即在线程末尾插入一条乐观发送气泡，并返回生成的本地记录 ID。
  @discardableResult
  public mutating func enqueue(
    content: [UserContent],
    steered: Bool = false,
    into thread: inout ThreadState,
    id: String = "\(PendingOptimisticSend.idPrefix)\(UUID().uuidString)",
    at date: Date = .now
  ) throws -> PendingOptimisticSend {
    let item = try PendingOptimisticSend.make(
      id: id, content: content, steered: steered, mark: SentMark(in: thread, at: date))
    pending.append(item)
    thread.upsertLocalEntry(item.entryJSON)
    return item
  }

  /// 失败或转入队列时撤回指定乐观条目，并从线程状态中移除。
  @discardableResult
  public mutating func rollback(id: String, from thread: inout ThreadState?) -> Bool {
    guard let index = pending.firstIndex(where: { $0.id == id }) else { return false }
    pending.remove(at: index)
    _ = thread?.removeEntry(id: id)
    return true
  }

  /// The bubbles that settled since the last call: their messages arrived, whatever became of the
  /// requests that sent them.
  public mutating func takeSettled() -> Set<String> {
    defer { settled = [] }
    return settled
  }

  /// 清空全部挂起乐观记录（例如线程被重置、释放或遗忘时）。
  public mutating func clear() {
    pending.removeAll()
  }

  /// Applies batches of patches and settles the bubbles whose messages they bring, the oldest
  /// bubble first. The thread keeps the host's order, such as a takeover line before the message it
  /// came with, and the bubbles still waiting stay at its end.
  /// Returns the last seq, the entries that changed, and whether the rows are to be read again whole.
  public mutating func apply(
    _ batches: [PatchBatch],
    after seq: Int,
    partial: Bool = false,
    ownDeviceId: @autoclosure () -> String?,
    to thread: inout ThreadState
  ) throws -> (lastSeq: Int, touchedIds: Set<String>, structural: Bool, settledUserEntryIds: Set<String>) {
    let relevant = batches.filter { $0.seq > seq }
    guard !relevant.isEmpty else { return (seq, [], false, []) }

    var waiting = pending
    var arrived: Set<String> = []
    var settledUserEntryIds: Set<String> = []
    var touchedIds: Set<String> = []
    var structural = !pending.isEmpty

    for patch in relevant.lazy.flatMap(\.patches) {
      switch patch {
      case .entryAdd(let entryJSON):
        if let id = entryJSON["id"]?.stringValue { touchedIds.insert(id) }
        guard !waiting.isEmpty, case .user(let user) = ThreadEntry(json: entryJSON),
          Self.isOwnEcho(user, ownDeviceId: ownDeviceId()),
          let match = waiting.firstIndex(where: { Self.sameContent($0.entry.content, user.content) })
        else { continue }
        arrived.insert(waiting.remove(at: match).id)
        if let hostId = entryJSON["id"]?.stringValue { settledUserEntryIds.insert(hostId) }
      case .entryAppendText(let id, _), .entryAppendOutput(let id, _), .entryUpdate(let id, _):
        touchedIds.insert(id)
      case .sessionUpdate:
        continue
      case .threadReset:
        structural = true
        waiting = []
      case .threadTruncate:
        structural = true
      }
    }

    guard !pending.isEmpty else {
      // Nothing to move aside. In place, so a long thread is not copied for each batch; one that does
      // not apply leaves the thread as it was.
      let lastSeq = try thread.apply(batches, after: seq, partial: partial)
      return (lastSeq, touchedIds, structural, [])
    }

    // On a copy, so a patch that throws changes neither the thread nor the bubbles.
    var next = thread
    for item in pending { next.removeEntry(id: item.id) }
    let lastSeq = try next.apply(batches, after: seq, partial: partial)
    for item in waiting {
      next.upsertLocalEntry(item.entryJSON)
      touchedIds.insert(item.id)
    }
    thread = next
    pending = waiting
    settled.formUnion(arrived)
    return (lastSeq, touchedIds, structural, settledUserEntryIds)
  }

  /// 收到 `sessions.open` / `sessions.snapshot` 全量快照后，核对挂起中的乐观条目：
  /// 已在快照中出现的本设备同指纹消息结算移除；尚未出现的继续保留在快照末尾。
  @discardableResult
  public mutating func reconcileSnapshot(_ thread: inout ThreadState, ownDeviceId: String?) -> Set<String> {
    guard !pending.isEmpty else { return [] }
    var taken: Set<String> = []
    var kept: [PendingOptimisticSend] = []
    for item in pending {
      if let id = item.mark.echo(of: item.entry.content, in: thread, ownDeviceId: ownDeviceId, besides: taken) {
        taken.insert(id)
        settled.insert(item.id)
      } else {
        kept.append(item)
      }
    }

    pending = kept
    for item in pending {
      thread.upsertLocalEntry(item.entryJSON)
    }
    return taken
  }

  // MARK: 指纹匹配纯函数

  /// 判断主机回推的用户条目是否可能是当前设备发出的消息回声。
  /// 排除 Agent 间转发（`from`）、卡片确认（`approval`）与 Kettu 系统消息（`kettu`），
  /// 并兼容 `steered` 插队回声；若已知本设备 ID 且回声携带了其他设备 ID，则绝不误匹配跨设备消息。
  public static func isOwnEcho(_ entry: UserEntry, ownDeviceId: String?) -> Bool {
    guard entry.from == nil, entry.approval != true, entry.kettu != true else { return false }
    if let ownDeviceId, let device = entry.device {
      return device.id == ownDeviceId
    }
    // 当已知本设备 ID 且主机未标注 `device`（说明来自主机桌面端本地窗口而非配对设备），也不视为本手机的回声
    if ownDeviceId != nil && entry.device == nil {
      return false
    }
    return true
  }

  /// 比较两条用户消息的内容指纹是否一致：
  /// 1. 归一化正文文本（提取 `.text` 与展开后的 `.command` 原始文本，统一换行符与首尾空白）；
  /// 2. 附件与引用列表顺序与关键指纹一致（兼容主机补全后的图片 blob hash / 附件元数据）。
  public static func sameContent(_ lhs: [UserContent], _ rhs: [UserContent]) -> Bool {
    guard normalizedText(of: lhs) == normalizedText(of: rhs) else { return false }
    let refsA = refs(of: lhs)
    let refsB = refs(of: rhs)
    guard refsA.count == refsB.count else { return false }
    return zip(refsA, refsB).allSatisfy(sameRef)
  }

  /// Extracts a normalized plain-text fingerprint for matching echoed user messages,
  /// stripping any leading legacy Bot context preamble first.
  public static func normalizedText(of content: [UserContent]) -> String {
    let joined = content.displayContent.compactMap { part -> String? in
      switch part {
      case .text(let text), .command(let text, _): text
      case .ref: nil
      }
    }.joined()
    return
      joined
      .replacingOccurrences(of: "\r\n", with: "\n")
      .replacingOccurrences(of: "\r", with: "\n")
      .trimmingCharacters(in: .whitespacesAndNewlines)
  }

  /// 提取用户消息中的引用/附件列表。
  public static func refs(of content: [UserContent]) -> [ContentRef] {
    content.compactMap { part in
      if case .ref(let ref) = part { ref } else { nil }
    }
  }

  /// 比较两个 `ContentRef` 是否指向同一份附件或引用，允许主机补全存储元数据（如图片转 blob hash）。
  public static func sameRef(_ a: ContentRef, _ b: ContentRef) -> Bool {
    switch (a, b) {
    case (.attachment(let attA), .attachment(let attB)):
      if !attA.id.isEmpty && !attB.id.isEmpty {
        return attA.id == attB.id
      }
      return attA.type == attB.type && attA.name == attB.name
    case (.image(let mimeA, let dataA, let blobA), .image(let mimeB, let dataB, let blobB)):
      guard mimeA == mimeB else { return false }
      if let blobA, let blobB { return blobA == blobB }
      if let dataA, let dataB { return dataA == dataB }
      // 一侧带内联 data，另一侧被主机落盘替换为 blob hash 时仍视为同一图片
      return true
    case (.audio(let mimeA, _, let sizeA, let nameA), .audio(let mimeB, _, let sizeB, let nameB)):
      return mimeA == mimeB && sizeA == sizeB && nameA == nameB
    case (.video(let mimeA, _, let sizeA, let nameA), .video(let mimeB, _, let sizeB, let nameB)):
      return mimeA == mimeB && sizeA == sizeB && nameA == nameB
    case (.link(let uriA, let nameA), .link(let uriB, let nameB)):
      return uriA == uriB && nameA == nameB
    case (.terminal(let idA, _), .terminal(let idB, _)):
      return idA == idB
    case (.page(let tabA, _), .page(let tabB, _)):
      return tabA == tabB
    case (.device(let idA, _), .device(let idB, _)):
      return idA == idB
    case (.plugin(let pluginA), .plugin(let pluginB)):
      return pluginA.pluginId == pluginB.pluginId && pluginA.source == pluginB.source && pluginA.item == pluginB.item
    case (.unsupported(let labelA), .unsupported(let labelB)):
      return labelA == labelB
    default:
      return false
    }
  }
}
