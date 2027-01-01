import Foundation

/// Owned by one RemoteChannel. Only a matching host reply can release a cached list.
struct ListAnswers {
  static let methods: Set<String> = [
    "bots.list", "routines.list", "agents.list", "agents.options", "agentInbox.list", "artifacts.list", "usage.summary",
  ]
  private static let reads: Set<String> = [
    "sessions.list", "sessions.snapshot", "sessions.show", "sessions.watch", "sessions.open", "sessions.summary",
    "projects.list", "tasks.list", "settings.get", "host.info", "notifications.get",
  ]

  // A refresh after a write must not join a read made before or during it.
  mutating func separateWrites(_ method: String) {
    if !active.isEmpty && !Self.methods.contains(method) && !Self.reads.contains(method) { active.removeAll() }
  }

  private static let limit = 4 * 1024 * 1024

  struct Read {
    let key: Data
    let generation: Int
    let condition: String?
    var etag: String?
  }

  private struct Entry {
    let bytes: Data
    let tag: String
    let cost: Int
    var used: Int
  }

  private var entries: [Data: Entry] = [:]
  private var total = 0
  private var tick = 0
  private var epoch: String?
  private var owner: String?
  private var device: String?
  private var generation = 0
  var active: [Data: Int] = [:]

  mutating func welcome(_ welcome: Welcome) {
    let next = welcome.features.contains("list-etag") ? welcome.listEpoch : nil
    if next != epoch || owner != welcome.account || device != welcome.deviceId { clear() }
    epoch = next
    owner = welcome.account
    device = welcome.deviceId
  }

  mutating func clear() {
    generation &+= 1
    entries.removeAll()
    total = 0
    active.removeAll()
  }

  mutating func begin(_ method: String, _ params: JSONValue) -> Read? {
    guard Self.methods.contains(method) else { return nil }
    let encoder = JSONEncoder()
    encoder.outputFormatting = .sortedKeys
    guard let key = try? encoder.encode([JSONValue.string(method), params]), key.count <= Self.limit else { return nil }
    tick &+= 1
    entries[key]?.used = tick
    return Read(key: key, generation: generation, condition: epoch == nil ? nil : (entries[key]?.tag ?? ""))
  }

  func current(_ read: Read) -> Bool { generation == read.generation }

  func restore(_ read: Read, tag: String?) -> JSONValue? {
    guard current(read), let entry = entries[read.key], entry.tag == read.condition, entry.tag == tag else {
      return nil
    }
    return try? JSONValue(parsing: entry.bytes)
  }

  mutating func save(_ read: Read, result: JSONValue, raw: Data? = nil) {
    guard current(read), read.condition != nil, let tag = read.etag, tag.utf8.count == 64,
      tag.utf8.allSatisfy({ (48...57).contains($0) || (97...102).contains($0) }),
      let bytes = raw ?? (try? JSONEncoder().encode(result))
    else { return }
    let cost = bytes.count + read.key.count + tag.utf8.count
    guard cost <= Self.limit else { return }
    total -= entries.removeValue(forKey: read.key)?.cost ?? 0
    while total + cost > Self.limit, let oldest = entries.min(by: { $0.value.used < $1.value.used }) {
      entries.removeValue(forKey: oldest.key)
      total -= oldest.value.cost
    }
    tick &+= 1
    entries[read.key] = Entry(bytes: bytes, tag: tag, cost: cost, used: tick)
    total += cost
  }
}
