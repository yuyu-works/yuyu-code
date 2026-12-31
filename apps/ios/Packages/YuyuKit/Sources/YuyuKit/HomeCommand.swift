/// A compact preview only. Keep the original activity for the session and VoiceOver.
public func homeCommand(_ command: String) -> String {
  var rest = command.drop(while: \.isWhitespace)
  while let next = afterDirectoryChange(rest) { rest = next }
  return rest.split(whereSeparator: \.isWhitespace).joined(separator: " ")
}

/// Recognize only a single path followed by an unquoted shell separator and another command.
private func afterDirectoryChange(_ command: Substring) -> Substring? {
  func blank(_ c: Character) -> Bool { c == " " || c == "\t" }
  guard command.hasPrefix("cd ") || command.hasPrefix("cd\t") else { return nil }
  var rest = command.dropFirst(2).drop(while: blank)
  if rest.hasPrefix("-- ") || rest.hasPrefix("--\t") { rest = rest.dropFirst(2).drop(while: blank) }
  let start = rest.startIndex
  var quote: Character?
  while let c = rest.first {
    if c == "\\", quote != "'" {
      rest = rest.dropFirst(2)
      continue
    } else if let delimiter = quote {
      if c == delimiter { quote = nil }
    } else if c == "'" || c == "\"" {
      quote = c
    } else if c.isWhitespace || ";&|()<>`".contains(c) {
      break
    }
    rest = rest.dropFirst()
  }
  guard rest.startIndex != start, quote == nil else { return nil }
  rest = rest.drop(while: blank)
  if rest.hasPrefix("&&") {
    rest = rest.dropFirst(2)
  } else if rest.hasPrefix(";") {
    rest = rest.dropFirst()
  } else {
    return nil
  }
  rest = rest.drop(while: \.isWhitespace)
  return rest.isEmpty ? nil : rest
}
