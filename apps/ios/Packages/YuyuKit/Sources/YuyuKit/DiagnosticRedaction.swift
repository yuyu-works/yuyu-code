import Darwin
import Foundation

/// Diagnostic summaries for logs and redaction of the logs included in a phone report.
public enum DiagnosticRedaction {
  private static let redactedIP = "<redacted-ip>"
  private static let redactedHost = "<redacted-host>"
  private static let redactedURL = "<redacted-url>"
  private static let redactedPath = "<redacted-path>"
  private static let redactedToken = "<redacted-token>"
  private static let redactedEmail = "<redacted-email>"

  /// Structured, non-sensitive error summary suitable for `privacy: .public` log lines.
  ///
  /// Never includes `error.localizedDescription`, `HostRequestError.message`, or
  /// `String(reflecting: error)` associated payloads.
  public static func errorSummary(_ error: any Error) -> String {
    switch error {
    case is CancellationError:
      return "CancellationError"
    case let error as HostRequestError:
      let code = safeErrorCode(error.reply?.code ?? error.code)
      return "HostRequestError(\(code))"
    case let error as URLError:
      return "URLError(\(error.code.rawValue))"
    case let error as DecodingError:
      let kind: String =
        switch error {
        case .typeMismatch: "typeMismatch"
        case .valueNotFound: "valueNotFound"
        case .keyNotFound: "keyNotFound"
        case .dataCorrupted: "dataCorrupted"
        @unknown default: "unknown"
        }
      return "DecodingError(\(kind))"
    default:
      let nsError = error as NSError
      let typeName = String(describing: type(of: error))
      let safeType = safeIdentifier(typeName) ?? "Error"
      let safeDomain = safeIdentifier(nsError.domain) ?? "unknown"
      return "\(safeType)(domain=\(safeDomain), code=\(nsError.code))"
    }
  }

  /// Scrubs sensitive network identifiers, custom URLs, tokens, emails, and local file paths from
  /// exported diagnostic log text while preserving timestamps, categories, and diagnostic codes.
  public static func scrubLog(_ text: String) -> String {
    guard !text.isEmpty else { return text }
    // yuyu: Keep company sign-in masking before the shared log passes.
    var result = SignInSecrets.masked(text)
    result = scrubDirectPathKeys(result)
    // yuyu: Treat all origins alike, including bracketed IPv6 hosts.
    result = replaceMatches(in: result, regex: urlRegex) { _, _ in redactedURL }
    result = scrubTokens(result)
    result = replaceMatches(in: result, regex: filePathRegex) { _, _ in redactedPath }
    result = scrubEmails(result)
    result = scrubLocalHostnames(result)
    result = scrubIPv6Addresses(result)
    result = scrubIPv4Addresses(result)
    return result
  }

  // MARK: - Redaction passes

  private static func safeErrorCode(_ code: String) -> String {
    guard code.utf8.count <= 40, safeIdentifier(code) == code else { return "other" }
    return code
  }

  private static func safeIdentifier(_ raw: String) -> String? {
    let trimmed = raw.trimmingCharacters(in: .whitespacesAndNewlines)
    // yuyu: Company credentials and local addresses can also look like short identifiers.
    guard !trimmed.isEmpty, trimmed.utf8.count <= 80,
      trimmed.allSatisfy({ $0.isASCII && ($0.isLetter || $0.isNumber || "._-".contains($0)) }),
      scrubLog(trimmed) == trimmed
    else { return nil }
    return trimmed
  }

  private static func stripIPv6BracketsAndZone(_ raw: String) -> String {
    var candidate = raw.trimmingCharacters(in: .whitespacesAndNewlines)
    if candidate.hasPrefix("["), candidate.hasSuffix("]"), candidate.count >= 2 {
      candidate = String(candidate.dropFirst().dropLast())
    }
    if let percent = candidate.firstIndex(of: "%") {
      candidate = String(candidate[..<percent])
    }
    return candidate
  }

  private static func isSensitiveIPv4(_ networkOrderAddr: UInt32) -> Bool {
    let b0 = UInt8(networkOrderAddr & 0xff)
    let b1 = UInt8((networkOrderAddr >> 8) & 0xff)
    // 10.0.0.0/8 (RFC 1918)
    if b0 == 10 { return true }
    // 172.16.0.0/12 (RFC 1918)
    if b0 == 172 && (b1 & 0xf0) == 16 { return true }
    // 192.168.0.0/16 (RFC 1918)
    if b0 == 192 && b1 == 168 { return true }
    // 100.64.0.0/10 (RFC 6598 CGNAT / Tailscale / carrier VPN)
    if b0 == 100 && (b1 & 0xc0) == 64 { return true }
    // 169.254.0.0/16 (RFC 3927 link-local)
    if b0 == 169 && b1 == 254 { return true }
    // 127.0.0.0/8 (loopback) or 0.0.0.0/8 (unspecified)
    if b0 == 127 || b0 == 0 { return true }
    // 198.18.0.0/15 (benchmarking / VPN fake-IP pools)
    if b0 == 198 && (b1 == 18 || b1 == 19) { return true }
    return false
  }

  private static let directPathKeyRegex = try! NSRegularExpression(
    pattern: #"(?i)\bdirect\h+(?!attempt\h+\d+\h+(?:succeeded|failed)\b)[^\s,;=)\]"'<>]+\h+(\d{1,5})\b(?!\.\d)"#
  )
  private static let urlRegex = try! NSRegularExpression(
    pattern: #"(?i)\b(?:https?|wss?)://[^\s"'<>)]+"#
  )
  private static let bearerTokenRegex = try! NSRegularExpression(
    pattern: #"(?i)\b(Bearer\s+)[A-Za-z0-9._~+/=-]{8,}"#
  )
  private static let secretTokenRegex = try! NSRegularExpression(
    pattern:
      #"\b(?:kr1\.[A-Za-z0-9._-]{8,}|eyJ[A-Za-z0-9_-]{8,}\.eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}|sk-[A-Za-z0-9_-]{16,}|gh[pousr]_[A-Za-z0-9_]{16,}|github_pat_[A-Za-z0-9_]{16,})\b"#
  )
  // yuyu: A folder can contain spaces and even version numbers. Keep a suffix only
  // when the rest of the line consists entirely of known diagnostic fields.
  private static let filePathRegex = try! NSRegularExpression(
    pattern: #"""
      (?ix)
      (?:file:/+|/(?:Users|home|Volumes)/|[a-z]:[\\/]+Users[\\/]+)
      [^\r\n]*?
      (?=
        [\r\n]|\z
        | (?: ["']?[,;:]?\h+ (?:
            (?:code|errno|status|version|route|category)[=:][a-z0-9_.+-]+
            | (?:App|iOS|version)\h+\d+(?:\.\d+)+
            | (?:direct|relay)(?::|\h+<redacted-(?:host|url)>)
            | (?:HostRequestError|URLError|DecodingError)\([\w.-]+\)
            | (?:source=)?(?:YuyuKit|YuyuCode)/(?:[\w-]+/)*[\w-]+\.swift(?::\d+)?
          ) )+ \h* (?:[\r\n]|\z)
      )
      """#
  )
  private static let emailRegex = try! NSRegularExpression(
    pattern: #"\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b"#
  )
  private static let localHostnameRegex = try! NSRegularExpression(
    pattern:
      #"(?i)(?<![A-Za-z0-9_-])[A-Za-z0-9](?:[A-Za-z0-9_-]*[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9_-]*[A-Za-z0-9])?)*\.(?:local|lan|home\.arpa|internal|localdomain|ts\.net)\.?(?::\d{1,5})?(?![A-Za-z0-9_-])"#
  )
  private static let bracketedIPv6Regex = try! NSRegularExpression(
    pattern: #"\[([0-9A-Fa-f:]+(?:\d{1,3}(?:\.\d{1,3}){3})?(?:%[A-Za-z0-9._-]+)?)\](?::(\d{1,5}))?"#
  )
  private static let bareIPv6Regex = try! NSRegularExpression(
    pattern: #"(?<![A-Za-z0-9_.])([0-9A-Fa-f:.]{2,}(?:%[A-Za-z0-9._-]+)?)(?![A-Za-z0-9_.-])"#
  )
  private static let ipv4Regex = try! NSRegularExpression(
    pattern: #"(?<![0-9.])(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})(?::(\d{1,5}))?(?![0-9.])"#
  )

  /// A direct path key can include a single-label host. Keep the separate attempt counter.
  private static func scrubDirectPathKeys(_ input: String) -> String {
    replaceMatches(in: input, regex: directPathKeyRegex) { ns, match in
      let portStr = ns.substring(with: match.range(at: 1))
      guard let port = Int(portStr), (1...65535).contains(port) else { return nil }
      return "direct \(redactedHost)"
    }
  }

  private static func scrubTokens(_ input: String) -> String {
    var result = replaceMatches(in: input, regex: bearerTokenRegex) { ns, match in
      ns.substring(with: match.range(at: 1)) + redactedToken
    }
    result = replaceMatches(in: result, regex: secretTokenRegex) { _, _ in redactedToken }
    return result
  }

  private static func scrubEmails(_ input: String) -> String {
    replaceMatches(in: input, regex: emailRegex) { _, _ in redactedEmail }
  }

  private static func scrubLocalHostnames(_ input: String) -> String {
    replaceMatches(in: input, regex: localHostnameRegex) { _, _ in redactedHost }
  }

  private static func scrubIPv6Addresses(_ input: String) -> String {
    var result = replaceMatches(in: input, regex: bracketedIPv6Regex) { ns, match in
      let inner = ns.substring(with: match.range(at: 1))
      guard inner.contains(":") else { return nil }
      let candidate = stripIPv6BracketsAndZone(inner)
      var addr = in6_addr()
      guard inet_pton(AF_INET6, candidate, &addr) == 1 else { return nil }
      return redactedIP
    }
    result = replaceMatches(in: result, regex: bareIPv6Regex) { ns, match in
      let token = ns.substring(with: match.range(at: 1))
      var core = token
      var trailingColon = ""
      // Preserve a trailing delimiter colon on log categories or labels when not `::`.
      if core.hasSuffix(":"), !core.hasSuffix("::") {
        core.removeLast()
        trailingColon = ":"
      }
      var colonCount = 0
      for ch in core where ch == ":" { colonCount += 1 }
      guard colonCount >= 2 else { return nil }
      // Avoid matching stray `::` tokens with no hex digits.
      guard core.contains(where: \.isHexDigit) else { return nil }
      let candidate = stripIPv6BracketsAndZone(core)
      var addr = in6_addr()
      guard inet_pton(AF_INET6, candidate, &addr) == 1 else { return nil }
      return redactedIP + trailingColon
    }
    return result
  }

  private static func scrubIPv4Addresses(_ input: String) -> String {
    replaceMatches(in: input, regex: ipv4Regex) { ns, match in
      guard let o0 = Int(ns.substring(with: match.range(at: 1))), (0...255).contains(o0),
        let o1 = Int(ns.substring(with: match.range(at: 2))), (0...255).contains(o1),
        let o2 = Int(ns.substring(with: match.range(at: 3))), (0...255).contains(o2),
        let o3 = Int(ns.substring(with: match.range(at: 4))), (0...255).contains(o3)
      else { return nil }

      let hasPort: Bool
      let portRange = match.range(at: 5)
      if portRange.location != NSNotFound,
        let port = Int(ns.substring(with: portRange)),
        (1...65535).contains(port)
      {
        hasPort = true
      } else {
        hasPort = false
      }

      let addr = UInt32(o0) | (UInt32(o1) << 8) | (UInt32(o2) << 16) | (UInt32(o3) << 24)
      guard hasPort || isSensitiveIPv4(addr) else { return nil }
      return redactedIP
    }
  }

  private static func replaceMatches(
    in input: String,
    regex: NSRegularExpression,
    transform: (NSString, NSTextCheckingResult) -> String?
  ) -> String {
    let ns = input as NSString
    let matches = regex.matches(in: input, options: [], range: NSRange(location: 0, length: ns.length))
    guard !matches.isEmpty else { return input }
    let mutable = NSMutableString(string: input)
    for match in matches.reversed() {
      guard let replacement = transform(ns, match) else { continue }
      mutable.replaceCharacters(in: match.range, with: replacement)
    }
    return mutable as String
  }
}

/// Tracks per-computer cloud submission progress across partial failures and retries so an
/// already-submitted computer report is never re-submitted and its report ID stays visible.
public struct PhoneReportSubmissionTracker: Hashable, Sendable {
  public struct ComputerItem: Hashable, Sendable {
    public var hostId: String
    public var displayName: String
    public var reportRef: String
    public var cloudEnabled: Bool

    public init(hostId: String, displayName: String, reportRef: String, cloudEnabled: Bool) {
      self.hostId = hostId
      self.displayName = displayName
      self.reportRef = reportRef
      self.cloudEnabled = cloudEnabled
    }
  }

  public struct SubmittedComputer: Hashable, Sendable {
    public var hostId: String
    public var displayName: String
    public var reportRef: String
    public var reportId: String

    public init(hostId: String, displayName: String, reportRef: String, reportId: String) {
      self.hostId = hostId
      self.displayName = displayName
      self.reportRef = reportRef
      self.reportId = reportId
    }
  }

  private var submittedByHost: [String: SubmittedComputer] = [:]

  public init() {}

  /// Computers that still need cloud submission: cloud-enabled and not yet submitted for their
  /// current `reportRef`.
  public func pendingCloudItems(from items: [ComputerItem]) -> [ComputerItem] {
    items.filter { item in
      guard item.cloudEnabled else { return false }
      return submittedId(forHost: item.hostId, ref: item.reportRef) == nil
    }
  }

  /// Returns the submitted report ID for `hostId` if it matches the currently packed `ref`.
  public func submittedId(forHost hostId: String, ref: String) -> String? {
    guard let entry = submittedByHost[hostId], entry.reportRef == ref else { return nil }
    return entry.reportId
  }

  /// Records a successful computer report submission immediately so retries skip it.
  public mutating func recordSuccess(hostId: String, displayName: String, reportRef: String, reportId: String) {
    submittedByHost[hostId] = SubmittedComputer(
      hostId: hostId, displayName: displayName, reportRef: reportRef, reportId: reportId)
  }

  /// Returns submitted computers matching `items` in the items' display order.
  public func submittedEntries(for items: [ComputerItem]) -> [SubmittedComputer] {
    items.compactMap { item in
      guard let entry = submittedByHost[item.hostId], entry.reportRef == item.reportRef else { return nil }
      return entry
    }
  }

  /// Formats the phone report description including lines referencing every submitted computer ID.
  public func fullDescription(base: String, for items: [ComputerItem]) -> String {
    let lines = submittedEntries(for: items).map { "Logs from \($0.displayName): \($0.reportId)" }
    guard !lines.isEmpty else { return base }
    return ([base, lines.joined(separator: "\n")]).joined(separator: "\n\n")
  }

  /// Clears recorded submissions when re-packing or returning to the form.
  public mutating func reset() {
    submittedByHost = [:]
  }
}

/// Builds safe, deduplicated filenames and staging directories for combined phone + computer
/// diagnostic archive exports ("Export & share").
public enum PhoneReportArchiveLayout {
  public static let computersDirectoryName = "computers"

  /// Produces safe, unique `.zip` filenames (one per computer in order) suitable for placing inside
  /// `computers/` in an exported diagnostic archive.
  public static func computerArchiveFileNames(for displayNames: [String]) -> [String] {
    var usedLower: Set<String> = []
    return displayNames.map { raw in
      let base = sanitizeBaseName(raw)
      var candidate = "\(base).zip"
      var suffix = 2
      while !usedLower.insert(candidate.lowercased()).inserted {
        candidate = "\(base)-\(suffix).zip"
        suffix += 1
      }
      return candidate
    }
  }

  /// Populates `destinationFolder` with all files from `phoneFilesFolder` plus each selected
  /// computer's packed zip archive under `computers/<safe-name>.zip`.
  public static func writeCombinedExportStaging(
    phoneFilesFolder: URL,
    computerArchives: [(displayName: String, zip: Data)],
    to destinationFolder: URL
  ) throws {
    let manager = FileManager.default
    try manager.createDirectory(at: destinationFolder, withIntermediateDirectories: true)

    let phoneItems = try manager.contentsOfDirectory(
      at: phoneFilesFolder, includingPropertiesForKeys: nil, options: [.skipsHiddenFiles])
    for item in phoneItems {
      try manager.copyItem(at: item, to: destinationFolder.appending(path: item.lastPathComponent))
    }

    guard !computerArchives.isEmpty else { return }
    let computersFolder = destinationFolder.appending(path: computersDirectoryName, directoryHint: .isDirectory)
    try manager.createDirectory(at: computersFolder, withIntermediateDirectories: true)

    let names = computerArchiveFileNames(for: computerArchives.map(\.displayName))
    for (name, archive) in zip(names, computerArchives) {
      try archive.zip.write(to: computersFolder.appending(path: name), options: .atomic)
    }
  }

  private static func sanitizeBaseName(_ raw: String) -> String {
    let trimmed = raw.trimmingCharacters(in: .whitespacesAndNewlines)
    var scalars: [Unicode.Scalar] = []
    var lastWasDash = false
    for scalar in trimmed.unicodeScalars {
      if scalar == "/" || scalar == "\\" || scalar == ":" || scalar == "\0"
        || CharacterSet.controlCharacters.contains(scalar)
      {
        if !lastWasDash && !scalars.isEmpty {
          scalars.append("-")
          lastWasDash = true
        }
      } else if CharacterSet.whitespacesAndNewlines.contains(scalar) {
        if !lastWasDash && !scalars.isEmpty {
          scalars.append("-")
          lastWasDash = true
        }
      } else {
        scalars.append(scalar)
        lastWasDash = false
      }
    }
    var cleaned = String(String.UnicodeScalarView(scalars))
      .trimmingCharacters(in: CharacterSet(charactersIn: ".-"))
    while cleaned.contains("..") {
      cleaned = cleaned.replacingOccurrences(of: "..", with: "-")
    }
    if cleaned.count > 64 {
      cleaned = String(cleaned.prefix(64)).trimmingCharacters(in: CharacterSet(charactersIn: ".-"))
    }
    return cleaned.isEmpty ? "computer" : cleaned
  }
}
