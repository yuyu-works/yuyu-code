import Foundation

/// Only scheduling facts enter the plan. A host's session and output stay with the caller.
public struct RoutineListPlan: Sendable {
  public enum State: String, Decodable, Sendable { case on, off, done, paused, owed }
  public enum Ask: String, Decodable, Sendable { case quick, look }
  public enum Line: String, Decodable, Sendable {
    case said, doing, starting, queued, waiting, paused, owed, lastRan, neverRan
  }
  public enum Side: String, Decodable, Sendable { case time, working, resumes, once, toggle = "switch", done, none }
  public enum Card: String, Decodable, Sendable { case answer, open, failed }

  public struct Host: Decodable, Sendable {
    public let id: String
    public let online: Bool

    public init(id: String, online: Bool) {
      self.id = id
      self.online = online
    }
  }

  public struct Item: Decodable, Sendable {
    public let id: String
    public let host: String
    public let name: String
    public let state: State
    public let active: RunStatus?
    public let last: RunStatus?
    public let next: Date?
    public let since: Date?
    public let resumes: Date?
    public let unseen: Int
    public let asks: [Ask]

    public init(
      id: String, host: String, name: String, state: State, active: RunStatus?, last: RunStatus?,
      next: Date?, since: Date?, resumes: Date?, unseen: Int, asks: [Ask]
    ) {
      self.id = id
      self.host = host
      self.name = name
      self.state = state
      self.active = active
      self.last = last
      self.next = next
      self.since = since
      self.resumes = resumes
      self.unseen = unseen
      self.asks = asks
    }

    fileprivate var off: Bool { state == .off || state == .done }
    fileprivate var time: Date? { state == .paused ? resumes : next }
    fileprivate var rank: Int { active != nil ? 0 : state == .owed ? 1 : 2 }

    fileprivate var card: Card? {
      if active == .waiting { return asks == [.quick] ? .answer : .open }
      return active == nil && !off && last?.isFailed == true ? .failed : nil
    }

    fileprivate var line: Line {
      switch active {
      case .running: return .doing
      case .starting: return .starting
      case .queued: return .queued
      case .waiting: return .waiting
      default: break
      }
      if state == .owed { return .owed }
      if state == .paused { return .paused }
      guard last != nil else { return .neverRan }
      return state == .off ? .lastRan : .said
    }

    fileprivate var side: Side {
      if active != nil { return .working }
      switch state {
      case .owed: return .once
      case .done: return .done
      case .off: return .toggle
      case .paused: return resumes == nil ? .none : .resumes
      case .on: return next == nil ? .none : .time
      }
    }
  }

  public enum Group: Hashable, Sendable {
    case needs, today, tomorrow, later, off, offline(String)
  }

  public struct Row: Identifiable, Sendable {
    public struct ID: Hashable, Sendable {
      public let host: String
      public let routine: String

      public init(host: String, routine: String) {
        self.host = host
        self.routine = routine
      }
    }

    public enum Content: Equatable, Sendable {
      case need(Card)
      case regular(Line, Side, fresh: Int)
    }

    public let id: ID
    public let content: Content
  }

  public struct Section: Identifiable, Sendable {
    public let id: Group
    public let rows: [Row]
  }

  public let on: Int
  public let next: Date?
  public let sections: [Section]

  /// Routine card pages are enabled by default in both Debug and Release builds.
  /// Debug builds accept `-routineCards NO` to return to the legacy views.
  public static func cardsEnabled(isDebug: Bool, arguments: [String] = []) -> Bool {
    guard isDebug, let index = arguments.lastIndex(of: "-routineCards") else { return true }
    return arguments.dropFirst(index + 1).first != "NO"
  }

  /// Newest first. A skipped occurrence never ran, including at a page boundary.
  public static func failureStreak(_ statuses: some Sequence<RunStatus>) -> (count: Int, needsEarlier: Bool) {
    var count = 0
    for status in statuses where status != .skipped {
      guard status.isFailed else { return (count, false) }
      count += 1
    }
    return (count, true)
  }

  /// Only remove block markers followed by whitespace. Signs, issue numbers and
  /// punctuation at the end of the line belong to the result.
  public static func firstLine(_ output: String) -> String {
    let options = AttributedString.MarkdownParsingOptions(
      interpretedSyntax: .inlineOnlyPreservingWhitespace, failurePolicy: .returnPartiallyParsedIfPossible)
    for line in MarkdownHtmlComments.strip(output).split(whereSeparator: \.isNewline) {
      var text = line.drop(while: \.isWhitespace)
      while let marker = text.first, "#>-*".contains(marker) {
        let length = marker == "#" ? text.prefix(while: { $0 == "#" }).count : 1
        let tail = text.dropFirst(length)
        guard length <= 6, tail.first == " " || tail.first == "\t" else { break }
        text = tail.drop(while: \.isWhitespace)
      }
      let bare = text.trimmingCharacters(in: .whitespaces)
      if bare.isEmpty { continue }
      let parsed = (try? AttributedString(markdown: bare, options: options)) ?? AttributedString(bare)
      let words = String(parsed.characters.prefix(512))
      if !words.isEmpty { return words }
    }
    return ""
  }

  public init(hosts: [Host], routines: [Item], now: Date, calendar: Calendar) {
    let online = Set(hosts.filter(\.online).map(\.id))
    on = routines.count { !$0.off }
    next = routines.compactMap { $0.state == .on && online.contains($0.host) ? $0.next : nil }.min()
    let today = calendar.startOfDay(for: now)
    let tomorrow = calendar.date(byAdding: .day, value: 1, to: today) ?? today
    let after = calendar.date(byAdding: .day, value: 2, to: today) ?? tomorrow

    func group(_ item: Item) -> Group {
      guard online.contains(item.host) else { return .offline(item.host) }
      if item.card != nil { return .needs }
      if item.off { return .off }
      if item.rank < 2 { return .today }
      guard let time = item.time else { return item.state == .paused ? .today : .later }
      if time < tomorrow { return .today }
      return time < after ? .tomorrow : .later
    }

    func before(_ a: Item, _ b: Item, in group: Group) -> Bool {
      switch group {
      case .needs:
        if a.active != b.active { return a.active == .waiting }
        return (a.since ?? .distantPast) > (b.since ?? .distantPast)
      case .off: return a.name < b.name
      case .offline:
        if a.off != b.off { return b.off }
      default:
        if a.rank != b.rank { return a.rank < b.rank }
      }
      if a.time != b.time { return (a.time ?? .distantFuture) < (b.time ?? .distantFuture) }
      return a.name < b.name
    }

    let grouped = Dictionary(grouping: routines, by: group)
    let order: [Group] =
      [.needs, .today, .tomorrow, .later, .off] + hosts.filter { !$0.online }.map { .offline($0.id) }
    sections = order.compactMap { key in
      guard let items = grouped[key] else { return nil }
      let rows = items.sorted { before($0, $1, in: key) }.map { item in
        let id = Row.ID(host: item.host, routine: item.id)
        if key == .needs, let card = item.card { return Row(id: id, content: .need(card)) }
        let line = item.line
        let side = online.contains(item.host) ? item.side : Side.none
        let fresh = line == .said || line == .lastRan ? item.unseen : 0
        return Row(id: id, content: .regular(line, side, fresh: fresh))
      }
      return Section(id: key, rows: rows)
    }
  }
}

public extension RoutineListPlan.State {
  /// Maps a host routine to its list-plan state, placing owed one-time runs ahead of paused/on.
  init(routine: Routine) {
    if routine.enabled, let waiting = routine.waiting, waiting != .other {
      self = .owed
      return
    }
    switch routine.state {
    case .off: self = .off
    case .done: self = .done
    case .paused: self = .paused
    default: self = routine.enabled ? .on : .off
    }
  }
}
