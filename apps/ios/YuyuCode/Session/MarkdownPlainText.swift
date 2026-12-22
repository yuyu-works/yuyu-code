import Foundation
import YuyuKit

nonisolated extension MarkdownBlock {
  /// The text without its marks, to paste into a chat or a mail: line breaks, list markers and the
  /// links' addresses stay, and a table's cells come apart by tabs.
  static func plainText(_ markdown: String) -> String {
    var out = ""
    var afterItem = false
    for block in text(markdown, keep: false) {
      var line: String
      var item = false
      switch block.kind {
      case .rule:
        continue
      case .code:
        line = String(block.text.characters)
      case .table(let table):
        line = ([table.header] + table.rows)
          .map { row in row.map(plain).joined(separator: "\t") }
          .joined(separator: "\n")
      case .listItem(let marker, let depth, let task, let continued):
        let indent = String(repeating: "  ", count: max(depth - 1, 0))
        let bullet = (marker == "•" ? "-" : marker) + " " + (task.map { $0 ? "[x] " : "[ ] " } ?? "")
        line =
          indent + (continued ? "  " : bullet)
          + plain(block.text).replacingOccurrences(of: "\n", with: "\n" + indent + "  ")
        item = true
      case .paragraph, .heading, .quote:
        line = plain(block.text)
      }
      line = line.trimmingCharacters(in: .newlines)
      guard !line.isEmpty else { continue }
      if !out.isEmpty { out += item && afterItem ? "\n" : "\n\n" }
      out += line
      afterItem = item
    }
    return out
  }

  private static func plain(_ text: AttributedString) -> String {
    var out = ""
    for (link, range) in text.runs[\.link] {
      let label = MathMarkup.stripSentinel(String(text[range].characters))
      let address = link.flatMap { ["http", "https"].contains($0.scheme?.lowercased()) ? $0.absoluteString : nil }
      if let address, label != address {
        out += label.isEmpty ? address : "\(label) (\(address))"
      } else {
        out += label
      }
    }
    return out
  }
}
