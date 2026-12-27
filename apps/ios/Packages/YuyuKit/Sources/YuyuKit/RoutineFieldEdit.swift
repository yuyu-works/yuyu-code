import Foundation

/// Compare only the field being edited. Other routine changes do not invalidate an edit.
public enum RoutineFieldEdit: Equatable, Sendable {
  case unchanged, confirm, save

  public static func compare<Value: Equatable>(original: Value, draft: Value, saved: Value) -> Self {
    if draft == original || draft == saved { return .unchanged }
    return original == saved ? .save : .confirm
  }
}

/// Retain the base as well as the text so a later retry can still detect a conflict.
public struct RoutineTextEdit: Codable, Equatable, Sendable {
  public var original: String
  public var text: String

  public init(_ original: String) {
    self.original = original
    text = original
  }

  public func decision(saved: String) -> RoutineFieldEdit {
    .compare(original: original, draft: text, saved: saved)
  }
}

public struct RoutineTextStorage: Sendable {
  public enum Field: String, Sendable { case name, prompt }
  private let drafts: DraftStore
  private let host: String
  private let key: String

  public init(_ drafts: DraftStore, host: String, routine: String, field: Field) {
    self.drafts = drafts
    self.host = host
    key = "routine/\(routine)/\(field.rawValue)"
  }

  public var edit: RoutineTextEdit? {
    guard let text = drafts.draft(key, on: host)?.text else { return nil }
    return try? JSONDecoder().decode(RoutineTextEdit.self, from: Data(text.utf8))
  }

  public func keep(_ edit: RoutineTextEdit) {
    guard let data = try? JSONEncoder().encode(edit) else { return }
    drafts.save(SessionDraft(text: String(decoding: data, as: UTF8.self)), for: key, on: host)
  }

  public func clear(_ submitted: RoutineTextEdit) {
    if edit == submitted { drafts.remove(key, on: host) }
  }
}
