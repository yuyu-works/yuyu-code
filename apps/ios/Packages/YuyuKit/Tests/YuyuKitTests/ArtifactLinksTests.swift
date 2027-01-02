import Foundation
import Testing

@testable import YuyuKit

private let artifactId = "art_01J9Z3K4V5W6X7Y8Z9A0B1C2D3"

@Test func artifactLinksNameTheirArtifact() {
  let link = "kettu://artifact/\(artifactId)"
  let places = [
    "", "/page/canvas-2", "/frame/p_ab12", "/section/risks", "/section/risks/3-ship", "/slide/4",
    "/node/refund/check", "/range/Sheet%201/B4:D6", "/file/docs/pricing.html",
  ]
  for place in places { #expect(Artifacts.id(link: link + place) == artifactId, "\(place)") }
}

@Test func otherLinksNameNoArtifact() {
  let link = "kettu://artifact/\(artifactId)"
  let others = [
    "kettu://artifact/", "kettu://artifact/art_123", "kettu://artifact/\(artifactId.lowercased())",
    "kettu://session/\(artifactId)", "https://artifact/\(artifactId)", "\(link)/", "\(link)/page",
    "\(link)/page/a/b", "\(link)/delete/now", "\(link)?version=1", "\(link)#top", "\(link)/file//a.html",
  ]
  for other in others { #expect(Artifacts.id(link: other) == nil, "\(other)") }
}

@Test func threadArtifactLinkTargetPreservesPlaceBeforeIdOnlyFallback() throws {
  let slideURL = try #require(URL(string: "kettu://artifact/\(artifactId)/slide/2"))
  let expectedSlide = try #require(ArtifactLink(slideURL))
  #expect(ThreadArtifactLinkTarget.resolve(slideURL) == .link(expectedSlide))
  #expect(expectedSlide.place == .slide(ArtifactLink.Numbered(number: 2, slug: nil)))

  let nodeURL = try #require(URL(string: "kettu://artifact/\(artifactId)/node/refund/check"))
  #expect(ThreadArtifactLinkTarget.resolve(nodeURL) == .idOnly(artifactId))

  let sessionURL = try #require(URL(string: "kettu://session/550e8400-e29b-41d4-a716-446655440000"))
  #expect(ThreadArtifactLinkTarget.resolve(sessionURL) == nil)
}
