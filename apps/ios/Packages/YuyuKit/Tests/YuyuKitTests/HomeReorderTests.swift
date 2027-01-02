import Foundation
import Testing
import YuyuKit

@Suite struct HomeReorderTests {
  private struct Example: Decodable {
    let name: String
    let input: Input
    let want: [String]?
  }

  private struct Input: Decodable {
    let shown: [String]
    let follows: [String: String]?
    let saved: [String]?
    let moved: String
    let prev: String?
    let next: String?
  }

  @Test(arguments: 0..<14)
  func reorderCases(_ index: Int) throws {
    let url = try #require(
      Bundle.module.url(forResource: "home-reorder-cases", withExtension: "json", subdirectory: "Resources"))
    let examples = try JSONDecoder().decode([Example].self, from: Data(contentsOf: url))
    try #require(examples.count == 14)
    let example = examples[index]
    let got = HomeReorder.reorder(
      shown: example.input.shown,
      follows: example.input.follows ?? [:],
      saved: example.input.saved,
      moved: example.input.moved,
      prev: example.input.prev,
      next: example.input.next
    )
    #expect(got == example.want, "\(example.name)")
  }

  @Test func blocksProjectDragOutsideCustomSort() {
    #expect(
      HomeReorder.canDragProject(
        customSort: true, filtered: false, readOnly: false, archived: false, connected: true,
        across: false, movable: true, peerCount: 2))
    #expect(
      !HomeReorder.canDragProject(
        customSort: false, filtered: false, readOnly: false, archived: false, connected: true,
        across: false, movable: true, peerCount: 2))
    #expect(
      !HomeReorder.canDragProject(
        customSort: false, filtered: false, readOnly: false, archived: false, connected: true,
        across: true, movable: false, peerCount: 3))
    #expect(
      !HomeReorder.canDragProject(
        customSort: true, filtered: true, readOnly: false, archived: false, connected: true,
        across: false, movable: true, peerCount: 2))
    #expect(
      !HomeReorder.canDragProject(
        customSort: true, filtered: false, readOnly: false, archived: false, connected: false,
        across: false, movable: true, peerCount: 2))
    #expect(
      !HomeReorder.canDragProject(
        customSort: true, filtered: false, readOnly: false, archived: false, connected: true,
        across: false, movable: true, peerCount: 1))
  }

  @Test func blocksDragWhenOfflineReadingReadOnlyFilteredArchivedOrLegacy() {
    #expect(
      HomeReorder.canDragProjectRows(
        connected: true, readingLists: false, readOnly: false, filtered: false, archived: false,
        hasSessionSort: true, movableCount: 2))
    #expect(
      !HomeReorder.canDragProjectRows(
        connected: false, readingLists: false, readOnly: false, filtered: false, archived: false,
        hasSessionSort: true, movableCount: 2))
    #expect(
      !HomeReorder.canDragProjectRows(
        connected: true, readingLists: true, readOnly: false, filtered: false, archived: false,
        hasSessionSort: true, movableCount: 2))
    #expect(
      !HomeReorder.canDragProjectRows(
        connected: true, readingLists: false, readOnly: true, filtered: false, archived: false,
        hasSessionSort: true, movableCount: 2))
    #expect(
      !HomeReorder.canDragProjectRows(
        connected: true, readingLists: false, readOnly: false, filtered: true, archived: false,
        hasSessionSort: true, movableCount: 2))
    #expect(
      !HomeReorder.canDragProjectRows(
        connected: true, readingLists: false, readOnly: false, filtered: false, archived: true,
        hasSessionSort: true, movableCount: 2))
    #expect(
      !HomeReorder.canDragProjectRows(
        connected: true, readingLists: false, readOnly: false, filtered: false, archived: false,
        hasSessionSort: false, movableCount: 2))
    #expect(
      !HomeReorder.canDragProjectRows(
        connected: true, readingLists: false, readOnly: false, filtered: false, archived: false,
        hasSessionSort: true, movableCount: 1))
  }
}
