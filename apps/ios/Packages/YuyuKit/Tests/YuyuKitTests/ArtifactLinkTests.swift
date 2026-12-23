import Foundation
import Testing

@testable import YuyuKit

@Suite struct ArtifactLinkTests {
  private let id = "art_01M8YG41KWYR99RSENN8EMKZHW"

  @Test func opensArtifactFromMarkdown() throws {
    let text = try AttributedString(markdown: "[Points](kettu://artifact/\(id)/frame/points-2)")
    let url = try #require(text.runs.first?.link)
    #expect(ReplyLink.canOpen(url))
    let link = try #require(ArtifactLink(url))
    #expect(link.id == id)
    #expect(link.place == .frame("points-2"))
    #expect(!LocalFileLink.isLocalURL(url))
    let whole = try #require(ArtifactLink(URL(string: "kettu://artifact/\(id)")!))
    #expect(whole.id == id)
    #expect(whole.place == nil)
  }

  @Test func opensLinksFromOutsideUnderTheSchemeOfTheApp() throws {
    func link(_ raw: String) throws -> ArtifactLink? {
      ArtifactLink(try #require(ArtifactLink.address(from: URL(string: raw)!)))
    }
    for scheme in ["yuyu", "YUYU", "kettu"] {
      let link = try #require(try link("\(scheme)://artifact/\(id)/file/docs/q4%20report.html"))
      #expect(link.id == id)
      #expect(link.place == .file("docs/q4 report.html"))
    }
    for path in ["", "/", "/\(id)?host=other", "/\(id)/file/../page.html"] {
      #expect(try link("yuyu://artifact\(path)") == nil)
    }
    for raw in ["yuyu://session?host=a&id=b", "yuyu://artifacts/\(id)", "https://artifact/\(id)"] {
      #expect(ArtifactLink.address(from: URL(string: raw)!) == nil)
    }
  }

  @Test func restrictsInternalReplyActionsToArtifacts() {
    #expect(ReplyLink.canOpen(URL(string: "kettu://artifact/\(id)")!))
    #expect(!ReplyLink.canOpen(URL(string: "kettu://artifact/\(id)/file/../page.html")!))
    #expect(!ReplyLink.canOpen(URL(string: "kettu://session/123")!))
    #expect(!ReplyLink.canOpen(URL(string: "kettu://callback?code=123")!))
    #expect(ReplyLink.canOpen(URL(string: "https://example.org")!))
    #expect(ReplyLink.canOpen(URL(string: "docs/plan.md")!))
  }

  @Test func keepsEncodedPlaces() throws {
    func place(_ suffix: String) -> ArtifactLink.Place? {
      ArtifactLink(URL(string: "kettu://artifact/\(id)/\(suffix)")!)?.place
    }
    #expect(place("page/canvas-2") == .page("canvas-2"))
    #expect(place("file/docs/q4%20report.html") == .file("docs/q4 report.html"))
    #expect(place("section/%E8%AE%A1%E5%88%92/2-key-metrics") == .section("计划", .init(number: 2, slug: "key-metrics")))
    #expect(place("section/risks") == .section("risks", nil))
    #expect(place("slide/3-the-road") == .slide(.init(number: 3, slug: "the-road")))
    let range = try #require(Workbook.parseRange("B2:D10"))
    #expect(place("range/Q4%20Revenue/B2:D10") == .range("Q4 Revenue", range))
  }

  @Test func findsMovedSlidesAndParagraphsByNameBeforeNumber() throws {
    let slide = ArtifactLink.Numbered(number: 4, slug: "road-map")
    #expect(slide.index(in: ["Road Map", nil, "Road map!", "Closing"]) == 2)
    #expect(slide.index(in: [nil, nil, nil, "Renamed"]) == 3)
    #expect(slide.index(in: ["Intro"]) == nil)
    let paragraph = ArtifactLink.Numbered(number: 1, slug: "a-new-home-for-the-team")
    #expect(paragraph.index(in: ["Intro", "A new home for the team today"], paragraph: true) == 1)
  }

  @Test func rejectsOtherRoutesAndUnsafePaths() {
    for raw in [
      "https://artifact/\(id)", "kettu://session/\(id)", "kettu://artifact/", "kettu://artifact/../frame/x",
      "kettu://artifact/\(id)?host=other", "kettu://artifact/\(id)/frame/a%2Fb", "kettu://artifact/\(id)/page/",
      "kettu://artifact/\(id)/file/%2E%2E/index.html", "kettu://artifact/\(id)/file/style.css",
      "kettu://artifact/\(id)/slide/0", "kettu://artifact/\(id)/section/plan/100001",
      "kettu://artifact/\(id)/range/A/X0",
    ] {
      #expect(URL(string: raw).flatMap(ArtifactLink.init) == nil)
    }
  }
}
