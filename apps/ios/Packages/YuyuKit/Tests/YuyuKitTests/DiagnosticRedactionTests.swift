import Foundation
import Testing

@testable import YuyuKit

@Suite("Diagnostic report redaction, upload, and export")
struct DiagnosticRedactionTests {

  // MARK: - Log redaction

  @Test("Scrubs private, VPN/Tailscale, loopback, link-local, and port-qualified IPv4 addresses")
  func scrubsSensitiveIPv4Addresses() {
    let raw = """
      2026-12-29T05:09:17Z info remote: Tried 192.168.1.42, 10.24.0.8:51760, 172.16.5.9, 172.31.255.1
      2026-12-29T05:09:18Z debug remote: Tailscale 100.64.12.34 and 100.127.99.2, link-local 169.254.1.9, loopback 127.0.0.1:8080
      2026-12-29T05:09:19Z debug remote: VPN fake-IP 198.18.0.5 and external 203.0.113.7:51760
      2026-12-29T05:09:20Z notice remote: App 0.0.10 iOS 26.4.2 sessions.list failed at receive: timeout, after 5000 ms
      """
    let scrubbed = DiagnosticRedaction.scrubLog(raw)

    for leaked in [
      "192.168.1.42", "10.24.0.8", "172.16.5.9", "172.31.255.1",
      "100.64.12.34", "100.127.99.2", "169.254.1.9", "127.0.0.1",
      "198.18.0.5", "203.0.113.7",
    ] {
      #expect(!scrubbed.contains(leaked), "Leaked IPv4: \(leaked)")
    }
    // Preserve timestamps, versions, method names, and error codes.
    #expect(scrubbed.contains("2026-12-29T05:09:17Z"))
    #expect(scrubbed.contains("App 0.0.10 iOS 26.4.2"))
    #expect(scrubbed.contains("sessions.list failed at receive: timeout, after 5000 ms"))
  }

  @Test("Scrubs IPv6 ULA, Tailscale, link-local with zone, loopback, and IPv4-mapped without corrupting timestamps")
  func scrubsIPv6AddressesAndPreservesTimestamps() {
    let raw = """
      2026-12-29T05:09:17Z info remote: Direct [fd7a:115c:a1e0::1]:51760 and fe80::1a2b:3c4d:5e6f:7890%en0
      2026-12-29T05:09:18Z info remote: Mapped ::ffff:192.168.1.5 and loopback ::1 and ula fd00::42: ok
      """
    let scrubbed = DiagnosticRedaction.scrubLog(raw)

    for leaked in ["fd7a:115c:a1e0::1", "fe80::1a2b:3c4d:5e6f:7890", "%en0", "::ffff:192.168.1.5", "fd00::42"] {
      #expect(!scrubbed.contains(leaked), "Leaked IPv6: \(leaked)")
    }
    #expect(!scrubbed.contains("::1"))
    #expect(scrubbed.contains("2026-12-29T05:09:17Z"))
    #expect(scrubbed.contains("2026-12-29T05:09:18Z"))
    #expect(scrubbed.contains("info remote:"))
    #expect(scrubbed.contains(": ok"))
  }

  @Test("Scrubs .local mDNS, Tailscale .ts.net, and private LAN hostnames plus direct path keys")
  func scrubsLocalHostnamesAndDirectPathKeys() {
    let raw = """
      2026-12-29T05:09:17Z info remote: Moving the device session to direct Alice-MacBook-Pro.local 51760
      2026-12-29T05:09:18Z info remote: Keeping direct 192.168.1.42 51760 as the standby
      2026-12-29T05:09:19Z info remote: Resolving Bob-Studio.local:51760 and workstation.tail1a2b3.ts.net and router.lan
      2026-12-29T05:09:20Z info remote: Moving the device session to direct home.example-ddns.org 51760
      2026-12-29T05:09:21Z info remote: Direct attempt 2 succeeded
      """
    let scrubbed = DiagnosticRedaction.scrubLog(raw)

    for leaked in [
      "Alice-MacBook-Pro.local", "192.168.1.42", "Bob-Studio.local",
      "workstation.tail1a2b3.ts.net", "router.lan", "home.example-ddns.org",
    ] {
      #expect(!scrubbed.contains(leaked), "Leaked hostname: \(leaked)")
    }
    #expect(scrubbed.contains("direct <redacted-host>"))
    #expect(scrubbed.contains("Direct attempt 2 succeeded"))
  }

  @Test("Direct path keys can name single-label hosts")
  func scrubsSingleLabelDirectHosts() {
    for host in ["laptop", "studio-2", "office_mac"] {
      let key = HostReach.direct(DirectAddress(host: host, port: 51760)).pathKey
      #expect(DiagnosticRedaction.scrubLog("via \(key) code=timeout") == "via direct <redacted-host> code=timeout")
    }
    #expect(DiagnosticRedaction.scrubLog("direct\nlaptop 51760") == "direct\nlaptop 51760")
    let version = "direct App 1.0.1 iOS 26.4.2"
    #expect(DiagnosticRedaction.scrubLog(version) == version)
  }

  @Test("Scrubs all relay URLs and their paths, queries and credentials")
  func scrubsRelayURLs() {
    let raw = """
      Relays: [https://relay.example, https://custom.example:8443, http://192.168.1.9:8080]
      Joined wss://relay.example/v1/hosts/sample/connect?token=example#frag
      Rejected https://user:sample@relay.example and https://[fd00::1]:51760/path-private
      """
    let scrubbed = DiagnosticRedaction.scrubLog(raw)

    #expect(scrubbed.contains("<redacted-url>"))
    for detail in [
      "relay.example", "custom.example", "192.168.1.9", "sample", "token=", "#frag", "user:", "fd00", "path-private",
    ] {
      #expect(!scrubbed.contains(detail), "URL detail: \(detail)")
    }
  }

  @Test("Report logs hide every relay origin, including official ones")
  func scrubsSelfHostedRelayURLsAndOfficialOrigins() {
    let raw = """
      2026-12-29T05:09:17Z debug remote: Relays to try (auto): [https://relay.kettu.sh, https://us-west.relay.kettu.sh, https://relay.mycompany.org:8443, http://192.168.1.9:8080]
      2026-12-29T05:09:18Z info remote: Joined https://relay.kettu.sh/v1/hosts/abcdefghijklmnop2345672345/connect?token=secret#frag
      2026-12-29T05:09:19Z warning remote: Rejected https://alice:hunter2@relay.kettu.sh and https://kettu.sh.evil.example/relay
      """
    let scrubbed = DiagnosticRedaction.scrubLog(raw)
    #expect(scrubbed.contains("Joined <redacted-url>"))
    for leaked in [
      "kettu.sh", "relay.mycompany.org", "192.168.1.9", "abcdefghijklmnop2345672345",
      "token=secret", "#frag", "alice:hunter2", "kettu.sh.evil.example",
    ] {
      #expect(!scrubbed.contains(leaked), "Leaked URL detail: \(leaked)")
    }
  }

  @Test("HostReach keys never expose direct addresses or relay details in a report")
  func redactsHostReachAndRelayOrigins() {
    for host in ["Alice-MacBook.local", "192.168.1.42", "100.64.5.6", "203.0.113.10"] {
      let reach = HostReach.direct(DirectAddress(host: host, port: 51760))
      #expect(DiagnosticRedaction.scrubLog(reach.pathKey) == "direct <redacted-host>")
    }
    for reach in [
      HostReach.relay(origin: "https://relay.private.example:8443", region: nil, own: true),
      HostReach.relay(origin: "https://203.0.113.99", region: "us-west", own: false),
      HostReach.relay(origin: "https://relay.kettu.sh", region: nil, own: false),
      HostReach.relay(origin: "https://selfhosted.example.org", region: nil, own: false),
    ] {
      #expect(DiagnosticRedaction.scrubLog(reach.pathKey) == "relay <redacted-url>")
    }
  }

  @Test("Keeps company sign-in masking alongside network redaction")
  func masksCompanySignIn() {
    let scrubbed = DiagnosticRedaction.scrubLog("company: yca_sample-access ycr_sample-refresh at device.local")
    #expect(scrubbed == "company: yca_*** ycr_*** at <redacted-host>")
  }

  @Test("Scrubs tokens, home paths, and email addresses")
  func scrubsTokensHomePathsAndEmails() {
    let raw = """
      Authorization: Bearer supersecret_token_value_12345
      Relay token kr1.eyJob3N0IjoiYWJjIn0.signature123456
      JWT eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.abcDEF1234567890
      Path /Users/alice/Projects/secret and /home/bob/work and C:\\Users\\carol\\repo
      Contact alice@example.com
      """
    let scrubbed = DiagnosticRedaction.scrubLog(raw)

    for leaked in [
      "supersecret_token_value_12345",
      "kr1.eyJob3N0IjoiYWJjIn0.signature123456",
      "eyJhbGciOiJIUzI1NiJ9",
      "/Users/alice/",
      "/home/bob/",
      "C:\\Users\\carol\\",
      "alice@example.com",
    ] {
      #expect(!scrubbed.contains(leaked), "Leaked secret/PII: \(leaked)")
    }
    #expect(scrubbed.contains("Bearer <redacted-token>"))
    #expect(scrubbed.contains("<redacted-path>"))
    for detail in ["Projects", "secret", "work", "repo"] {
      #expect(!scrubbed.contains(detail))
    }
    #expect(scrubbed.contains("<redacted-email>"))
  }

  @Test("Masks complete local paths while keeping diagnostic fields and source locations")
  func scrubsCompleteFilePaths() {
    let paths = [
      "/Users/山田 太郎/資料/契約.pdf",
      "/home/小李/客户/报价.txt",
      "/Volumes/网盘/開発/新製品.swift",
      #"C:\Users\张 三\项目\报价单.pdf"#,
      #"D:\Users\Public\shared work\estimate 1.xls"#,
      "/Users/Shared/Design (copy)/June's samples/phone 1.png",
      "/Users/Shared/My App 1.0.1/Project code=alpha/Plan.txt",
      "/Users/Shared/My App 1.0.1 Beta/客户 报价.pdf",
      #"C:\Users\张 三\Project code=alpha Build\新製品.txt"#,
      "file:///private/var/mobile/Containers/Example%20Project/Document.txt",
      "file:///Volumes/工作 盘/机密 目录/計画 書.pdf",
    ]
    for path in paths {
      let log = """
        App 1.0.1 direct: path=\(path) code=EACCES
        2026-12-29T05:09:17Z error relay: YuyuKit/RemoteChannel.swift:42
        """
      #expect(
        DiagnosticRedaction.scrubLog(log) == """
          App 1.0.1 direct: path=<redacted-path> code=EACCES
          2026-12-29T05:09:17Z error relay: YuyuKit/RemoteChannel.swift:42
          """)
    }
    let source = "YuyuCode/OrientationLock.swift:114"
    let fields = "App 1.0.1 iOS 26.4.2 route=relay code=timeout"
    #expect(DiagnosticRedaction.scrubLog("\(paths[0]) \(source)") == "<redacted-path> \(source)")
    #expect(DiagnosticRedaction.scrubLog("\(paths[1]) \(fields)") == "<redacted-path> \(fields)")
    #expect(
      DiagnosticRedaction.scrubLog("\(paths[2]) direct laptop 51760") == "<redacted-path> direct <redacted-host>")
  }

  @Test("errorSummary omits raw host/provider messages and Swift error associated values")
  func redactsErrorSummaries() {
    let hostError = HostRequestError(
      code: "provider_error",
      message: "OpenAI key sk-1234567890abcdef rejected for /Users/alice/secret-prompt"
    )
    let hostSummary = DiagnosticRedaction.errorSummary(hostError)
    #expect(hostSummary == "HostRequestError(provider_error)")
    #expect(!hostSummary.contains("sk-1234567890abcdef"))
    #expect(!hostSummary.contains("alice"))

    let verboseCodeError = HostRequestError(code: "raw prompt words with spaces", message: "secret")
    #expect(DiagnosticRedaction.errorSummary(verboseCodeError) == "HostRequestError(other)")

    struct PrivatePayloadError: Error {
      let secretPrompt: String
      let endpoint: String
    }
    let opaque = PrivatePayloadError(secretPrompt: "my private code", endpoint: "https://internal.corp")
    let opaqueSummary = DiagnosticRedaction.errorSummary(opaque)
    #expect(!opaqueSummary.contains("my private code"))
    #expect(!opaqueSummary.contains("internal.corp"))
    #expect(opaqueSummary.contains("PrivatePayloadError"))
  }

  @Test("Error codes and domains use the same redaction as log entries")
  func masksSensitiveErrorIdentifiers() {
    for identifier in ["yca_sample-access", "receiver.local", "192.168.1.9"] {
      let host = HostRequestError(code: identifier, message: "sample")
      #expect(DiagnosticRedaction.errorSummary(host) == "HostRequestError(other)")
      let error = NSError(domain: identifier, code: 42)
      #expect(DiagnosticRedaction.errorSummary(error).contains("domain=unknown, code=42"))
    }
    let systemError = NSError(domain: NSPOSIXErrorDomain, code: 2)
    #expect(DiagnosticRedaction.errorSummary(systemError).contains("domain=NSPOSIXErrorDomain, code=2"))
  }

  // MARK: - Cloud gating, retry deduplication, and combined export (#1155)

  @Test("PhoneReportSubmissionTracker excludes cloud-disabled hosts and skips already-submitted hosts on retry")
  func submissionTrackerRespectsCloudEnabledAndDeduplicatesRetries() {
    var tracker = PhoneReportSubmissionTracker()
    let items = [
      PhoneReportSubmissionTracker.ComputerItem(
        hostId: "h1", displayName: "Mac Studio", reportRef: "ref-1", cloudEnabled: true),
      PhoneReportSubmissionTracker.ComputerItem(
        hostId: "h2", displayName: "Local Mini", reportRef: "ref-2", cloudEnabled: false),
      PhoneReportSubmissionTracker.ComputerItem(
        hostId: "h3", displayName: "Work Laptop", reportRef: "ref-3", cloudEnabled: true),
    ]

    // Initially only cloud-enabled hosts are pending.
    #expect(tracker.pendingCloudItems(from: items).map(\.hostId) == ["h1", "h3"])

    // Simulate h1 succeeding before h3 fails.
    tracker.recordSuccess(hostId: "h1", displayName: "Mac Studio", reportRef: "ref-1", reportId: "KR-AAAAAA")
    #expect(tracker.submittedId(forHost: "h1", ref: "ref-1") == "KR-AAAAAA")
    // Retry must skip h1 and only attempt h3 (h2 stays excluded because cloudEnabled == false).
    #expect(tracker.pendingCloudItems(from: items).map(\.hostId) == ["h3"])

    // Simulate h3 succeeding on retry before phone upload fails.
    tracker.recordSuccess(hostId: "h3", displayName: "Work Laptop", reportRef: "ref-3", reportId: "KR-BBBBBB")
    #expect(tracker.pendingCloudItems(from: items).isEmpty)

    // Final retry of phone upload includes both submitted computer IDs in display order.
    let desc = tracker.fullDescription(base: "Something froze", for: items)
    #expect(
      desc == """
        Something froze

        Logs from Mac Studio: KR-AAAAAA
        Logs from Work Laptop: KR-BBBBBB
        """)

    // A newly packed report ref invalidates previous submission state for that host.
    let repacked = [
      PhoneReportSubmissionTracker.ComputerItem(
        hostId: "h1", displayName: "Mac Studio", reportRef: "ref-1-new", cloudEnabled: true)
    ]
    #expect(tracker.submittedId(forHost: "h1", ref: "ref-1-new") == nil)
    #expect(tracker.pendingCloudItems(from: repacked).map(\.hostId) == ["h1"])

    tracker.reset()
    #expect(tracker.submittedId(forHost: "h1", ref: "ref-1") == nil)
  }

  @Test("PhoneReportArchiveLayout sanitizes computer names, deduplicates collisions, and bundles all selected archives")
  func combinedExportStagingIncludesPhoneAndSelectedComputerArchives() throws {
    let names = PhoneReportArchiveLayout.computerArchiveFileNames(for: [
      "Alice's MacBook Pro",
      "Alice's MacBook Pro",
      "../weird/name:1",
      "   ",
    ])
    #expect(names == ["Alice's-MacBook-Pro.zip", "Alice's-MacBook-Pro-2.zip", "weird-name-1.zip", "computer.zip"])

    let fm = FileManager.default
    let root = fm.temporaryDirectory.appending(
      path: "yuyu-test-export-\(UUID().uuidString)", directoryHint: .isDirectory)
    defer { try? fm.removeItem(at: root) }
    let phoneDir = root.appending(path: "phone", directoryHint: .isDirectory)
    let exportDir = root.appending(path: "export", directoryHint: .isDirectory)
    try fm.createDirectory(at: phoneDir, withIntermediateDirectories: true)

    try Data("{\"app\":\"0.0.10\"}".utf8).write(to: phoneDir.appending(path: "device.json"))
    try Data("scrubbed log line".utf8).write(to: phoneDir.appending(path: "log.txt"))

    let macZip = Data("PK\u{03}\u{04}mac".utf8)
    let linuxZip = Data("PK\u{03}\u{04}linux".utf8)
    try PhoneReportArchiveLayout.writeCombinedExportStaging(
      phoneFilesFolder: phoneDir,
      computerArchives: [
        (displayName: "Mac Studio", zip: macZip),
        (displayName: "Mac Studio", zip: linuxZip),
      ],
      to: exportDir
    )

    #expect(try Data(contentsOf: exportDir.appending(path: "device.json")) == Data("{\"app\":\"0.0.10\"}".utf8))
    #expect(try Data(contentsOf: exportDir.appending(path: "log.txt")) == Data("scrubbed log line".utf8))
    let computersDir = exportDir.appending(
      path: PhoneReportArchiveLayout.computersDirectoryName, directoryHint: .isDirectory)
    #expect(try Data(contentsOf: computersDir.appending(path: "Mac-Studio.zip")) == macZip)
    #expect(try Data(contentsOf: computersDir.appending(path: "Mac-Studio-2.zip")) == linuxZip)
  }
}
