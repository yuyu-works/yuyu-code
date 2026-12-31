import Foundation
import Testing

@testable import YuyuKit

@Suite struct ReplyLinkSafetyTests {
  @Test func classifiesWebLinksForConfirmedNoPreviewMenu() {
    let webURLs = [
      "https://example.com/path?q=1",
      "http://example.com",
      "HTTPS://TRUSTED.COM@evil.example/login",
      "HTTP://127.0.0.1:8080/internal",
      "https://[::1]/secret",
      "https://github.com/KettuAI/ios/pull/1150",
    ]
    for raw in webURLs {
      let url = URL(string: raw)!
      #expect(ReplyLinkSafety.isWebScheme(url))
      #expect(ReplyLinkSafety.isConfirmableWebLink(url))
      #expect(ReplyLinkSafety.isReplyOpenable(url))
      #expect(ReplyLinkSafety.menuPolicy(for: url) == .confirmedWebLink)
    }
  }

  @Test func suppressesHostlessWebLinksArtifactsInternalRefsAndUnsupportedSchemes() {
    let suppressed = [
      "http:///missing-host",
      "https:///missing-host",
      "javascript:alert(1)",
      "data:text/html,<script>alert(1)</script>",
      "tel:+15551234567",
      "kettu://session/01234567-89ab-cdef-0123-456789abcdef",
      "kettu://artifact/art_01TEST",
    ]
    for raw in suppressed {
      let url = URL(string: raw)!
      #expect(!ReplyLinkSafety.isConfirmableWebLink(url))
      #expect(ReplyLinkSafety.menuPolicy(for: url) == .suppress)
    }
  }

  @Test func routesLocalFileAndMailtoLinksToDedicatedPolicies() {
    let wrapped = LocalFileLink.wrap(target: "src/main.swift:42")!
    #expect(ReplyLinkSafety.isReplyOpenable(wrapped))
    #expect(ReplyLinkSafety.menuPolicy(for: wrapped) == .localFile)

    let fileURI = URL(string: "file:///tmp/screenshot.png")!
    #expect(ReplyLinkSafety.isReplyOpenable(fileURI))
    #expect(ReplyLinkSafety.menuPolicy(for: fileURI) == .localFile)

    let mail = URL(string: "mailto:security@example.com")!
    #expect(!ReplyLinkSafety.isConfirmableWebLink(mail))
    #expect(ReplyLinkSafety.isReplyOpenable(mail))
    #expect(ReplyLinkSafety.menuPolicy(for: mail) == .systemMail)
  }
}
