import Foundation
import Observation

/// Which parents on Home the user folded or unfolded, kept on this device alone by computer and
/// parent. Without a choice a task is folded and a session opens while something under it runs or
/// waits; a choice stays whatever happens under it.
@Observable
final class HomeFolds {
  private static let key = "homeFolds"
  /// Enough for every parent a person folds by hand; the oldest choices go first.
  private static let kept = 400

  /// The choices, the latest last.
  private var choices: [Choice] {
    didSet { rebuildIndex() }
  }
  /// Each parent's choice by its key, which Home asks for every node on every draw.
  @ObservationIgnored private var index: [String: Bool] = [:]

  @ObservationIgnored private var shortenedKeys = Set<String>()

  /// Groups expanded inline to show every row for this app session only; never persisted.
  private var everyKeys = Set<String>()

  private struct Choice: Codable {
    var key: String
    var open: Bool
    // Missing on devices that only remembered folded and unfolded.
    var shortened: Bool?
  }

  init() {
    let saved = UserDefaults.standard.data(forKey: Self.key)
    choices = saved.flatMap { try? JSONDecoder().decode([Choice].self, from: $0) } ?? []
    rebuildIndex()
  }

  private func rebuildIndex() {
    index = Dictionary(choices.map { ($0.key, $0.open) }) { _, latest in latest }
    shortenedKeys = Set(choices.compactMap { $0.shortened == true ? $0.key : nil })
  }

  func isOpen(_ node: HomeNode) -> Bool {
    isOpen(key: node.id, defaultOpen: node.opensByItself)
  }

  func set(_ node: HomeNode, open: Bool) {
    set(key: node.id, open: open)
  }

  /// Returns whether a parent identified by `key` is unfolded, falling back to `defaultOpen`
  /// when the user has not explicitly folded or unfolded it yet.
  func isOpen(key: String, defaultOpen: Bool) -> Bool {
    // Read so a change to the choices still redraws what asked.
    _ = choices.count
    return index[key] ?? defaultOpen
  }

  /// 返回当前设备保存的全部显式折叠记录，供展开树默认展开判定读取并建立 Observation 依赖。
  var savedStates: [String: Bool] {
    _ = choices.count
    return index
  }

  func isShortened(key: String) -> Bool {
    _ = choices.count
    return shortenedKeys.contains(key)
  }

  func isEvery(key: String) -> Bool {
    everyKeys.contains(key)
  }

  func setEvery(key: String, _ every: Bool) {
    if every {
      everyKeys.insert(key)
    } else {
      everyKeys.remove(key)
    }
  }

  func length(for key: String) -> HomeListLength {
    if everyKeys.contains(key) { return .every }
    if isShortened(key: key) { return .shortened }
    return .normal
  }

  func clearEvery(hostId: String) {
    let botPrefix = "bot:\(hostId)/"
    let projectPrefix = "project:\(hostId)/"
    let hostPrefix = "\(hostId)/"
    everyKeys = everyKeys.filter {
      !$0.hasPrefix(botPrefix) && !$0.hasPrefix(projectPrefix) && !$0.hasPrefix(hostPrefix)
    }
  }

  func clearAllEvery() {
    everyKeys.removeAll()
  }

  /// Only a length control supplies shortened. Folding a heading keeps its last length.
  func set(key: String, open: Bool, shortened: Bool? = nil) {
    save([Choice(key: key, open: open, shortened: shortened)])
  }

  /// 批量持久化多个父节点的折叠状态，避免一键折叠/展开全部时重复编码和多次刷新。
  func setMany(_ updates: [(key: String, open: Bool)]) {
    save(updates.map { Choice(key: $0.key, open: $0.open) })
  }

  private func save(_ updates: [Choice]) {
    guard !updates.isEmpty else { return }
    let keys = Set(updates.map(\.key))
    var next = choices.filter { !keys.contains($0.key) }
    next.append(
      contentsOf: updates.map { update in
        Choice(key: update.key, open: update.open, shortened: update.shortened ?? shortenedKeys.contains(update.key))
      })
    if next.count > Self.kept { next.removeFirst(next.count - Self.kept) }
    choices = next
    if let data = try? JSONEncoder().encode(choices) { UserDefaults.standard.set(data, forKey: Self.key) }
  }
}
