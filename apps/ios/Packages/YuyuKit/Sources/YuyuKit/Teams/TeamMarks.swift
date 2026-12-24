import Foundation

/// Which teams let this phone in, by the names of their places. Unlike the keys this is in the phone's backups, so that
/// a phone which took the place of another one can say why it has to be approved again.
struct TeamMarks: Sendable {
  private static let key = "teams.approved"

  let read: @Sendable () -> [String]
  let write: @Sendable ([String]) -> Void

  static let standard = TeamMarks {
    UserDefaults.standard.stringArray(forKey: key) ?? []
  } write: {
    UserDefaults.standard.set($0, forKey: key)
  }

  func has(_ place: TeamPlace) -> Bool { read().contains(Self.name(place)) }

  func add(_ place: TeamPlace) { keep(Set(read()).union([Self.name(place)])) }

  func remove(_ place: TeamPlace) { keep(Set(read()).subtracting([Self.name(place)])) }

  func remove(server: String) { keep(Set(read()).filter { !$0.hasPrefix("\(server).") }) }

  private static func name(_ place: TeamPlace) -> String { "\(place.server).\(place.name)" }

  private func keep(_ marks: Set<String>) {
    let marks = marks.sorted()
    if marks != read() { write(marks) }
  }
}
