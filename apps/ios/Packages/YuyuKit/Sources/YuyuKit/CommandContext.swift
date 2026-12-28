import Foundation

/// Only the full approval shows these arguments. A clipped tail is never safe to echo.
struct CommandContext {
  let detail: String
  let complete: Bool

  init(_ input: String, raw: String?, primaryText: String? = nil) {
    let cut = input.hasSuffix("\n…")
    let header = cut ? String(input.prefix { $0 != "\n" }) : input
    guard var fields = try? JSONDecoder().decode(JSONObject.self, from: Data(header.utf8)),
      let command = Self.expanded(fields["command"], raw: raw)
    else {
      detail = ""
      complete = false
      return
    }
    if let raw, primaryText == raw, command.stringValue == raw {
      fields.removeValue(forKey: "command")
    } else {
      fields["command"] = command
    }
    let encoder = JSONEncoder()
    encoder.outputFormatting = [.sortedKeys, .withoutEscapingSlashes]
    // Without rawInput the command and cwd must both survive masking in the full review.
    let cwd = fields["cwd"]?.stringValue
    var standalone = raw == nil && cwd?.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty == false
    detail = fields.keys.sorted().compactMap { key in
      guard let value = fields[key] else { return nil }
      let masked = key == "command" ? value : Self.masked(value, key: key)
      if key == "cwd" && masked != value { standalone = false }
      guard let data = try? encoder.encode(masked) else {
        standalone = false
        return nil
      }
      return "\(key): \(String(decoding: data, as: UTF8.self))"
    }.joined(separator: "\n")
    complete = !cut && (standalone || raw?.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty == false)
  }

  private static func expanded(_ command: JSONValue?, raw: String?) -> JSONValue? {
    if let text = command?.stringValue, !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty { return command }
    if case .array(let args) = command,
      args.first?.stringValue?.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty == false,
      args.allSatisfy({ $0.stringValue != nil })
    {
      return command
    }
    guard let ref = command?.objectValue, let raw, !raw.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else {
      return nil
    }
    if ref.count == 2, let prefix = ref["prefix"]?.stringValue, let suffix = ref["suffix"]?.stringValue {
      return .string(prefix + raw + suffix)
    }
    // The host joins arguments with a single space and counts UTF-16 code units.
    guard ref.count == 1, case .array(let lengths) = ref["lengths"], !lengths.isEmpty else { return nil }
    let units = Array(raw.utf16)
    var start = 0
    var args: [JSONValue] = []
    for length in lengths {
      guard case .int(let count) = length, count >= 0, count <= units.count - start else { return nil }
      let end = start + count
      guard end == units.count || units[end] == 32 else { return nil }
      args.append(.string(String(decoding: units[start..<end], as: UTF16.self)))
      start = end + 1
    }
    return start == units.count + 1 ? .array(args) : nil
  }

  private static let visibleEnvironment: Set<String> = [
    "PATH", "LD_PRELOAD", "LD_LIBRARY_PATH", "NODE_OPTIONS", "NODE_ENV", "PYTHONPATH", "HOME", "SHELL", "LANG", "TERM",
    "TZ", "CI", "DEBUG",
  ]

  private static func masked(_ value: JSONValue, key: String) -> JSONValue {
    let name =
      #"api[_-]?key|secret|token|passw(?:or)?d|pwd|credential|private[_-]?key|access[_-]?key|authorization|cookie|yuyu-session-proof"#
    let secret =
      #"(?:Bearer|Basic|--token|--password)\s+|-----BEGIN .*PRIVATE KEY|(?:sk-|gh[pousr]_|github_pat_|yc[ar]_)[\w-]{12}|(?:AKIA|ASIA)[\dA-Z]{16}|eyJ[\w-]+\.eyJ|://[^/ ]+:[^/ ]+@|[?&](?:sig|sign|signature|code|state|code_challenge|x-(?:amz|goog|oss|cos)-signature|auth_key)="#
    let options: String.CompareOptions = [.regularExpression, .caseInsensitive]
    if key.range(of: #"^(env|environment)([_-]?(vars|variables))?$"#, options: options) != nil {
      guard case .object(let fields) = value else { return "<redacted>" }
      return .object(
        Dictionary(
          uniqueKeysWithValues: fields.map { variable, argument in
            let visible =
              visibleEnvironment.contains(variable) || variable.hasPrefix("DYLD_") || variable.hasPrefix("LC_")
            return (variable, visible && argument.stringValue != nil ? masked(argument, key: variable) : "<redacted>")
          }))
    }
    if key.range(of: name, options: options) != nil { return "<redacted>" }
    switch value {
    case .object(let fields):
      return .object(Dictionary(uniqueKeysWithValues: fields.map { ($0.key, masked($0.value, key: $0.key)) }))
    case .array(let values): return .array(values.map { masked($0, key: "") })
    case .string(let text):
      if text.range(of: secret, options: options) != nil
        || (text.contains(":") || text.contains("=")) && text.range(of: name, options: options) != nil
      {
        return "<redacted>"
      }
      return value
    default: return value
    }
  }
}
