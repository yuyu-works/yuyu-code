import Testing
import YuyuKit

@Suite struct RequestReadOwnerTests {
  @Test func theVisibleRootOverviewOrDrawerOwnsAllSessions() {
    for root in [false, true] {
      for overview in [false, true] {
        for drawer in [false, true] {
          let foreground = RequestReadOwner(active: true, root: root, overview: overview, drawer: drawer)
          let background = RequestReadOwner(active: false, root: root, overview: overview, drawer: drawer)
          #expect(foreground == (root || overview || drawer ? .app : .page))
          #expect(background == .inactive)
        }
      }
    }
  }

  @MainActor @Test func emptyDetailCannotEvictFirstRootReadInFlight() async {
    typealias Reader = RequestReader<String, [String]>
    let reader = Reader()
    let source = Reader.Source(place: "left", key: "first", connected: true)
    var shown: [String] = []
    await reader.refresh(
      [source],
      read: { _ in
        // The right column opens a routine with no requests before the left column gets its reply.
        let owner = RequestReadOwner(active: true, root: true, overview: false, drawer: false)
        if owner.readsPage(hasSources: false) {
          await reader.refresh([], read: { _ in nil }, take: { _, _ in })
        }
        return ["first", "second"]
      },
      take: { _, outcome in
        if case .read(let items) = outcome { shown = items }
      })
    #expect(shown == ["first", "second"])
    #expect(reader.isCurrent("left", key: "first"))
    let covered = RequestReadOwner(active: true, root: false, overview: false, drawer: false)
    #expect(!covered.readsPage(hasSources: false))
    #expect(covered.readsPage(hasSources: true))
  }

  @MainActor @Test func pushedPageYieldsToRootAndTakesOverWhenCovered() async {
    typealias Reader = RequestReader<String, String>
    let reader = Reader()
    let other = Reader.Source(place: "other", key: "first", connected: true)
    let run = Reader.Source(place: "run", key: "first", connected: true)
    let next = Reader.Source(place: "run", key: "second", connected: true)
    await reader.refresh([other, run], read: { $0 }, take: { _, _ in })
    func showPage(root: Bool) async {
      let owner = RequestReadOwner(active: true, root: root, overview: false, drawer: false)
      if owner.readsPage(hasSources: true) {
        await reader.refresh([next], read: { $0 }, take: { _, _ in })
      }
    }
    await showPage(root: true)
    #expect(reader.isCurrent("other", key: "first"))
    #expect(reader.isCurrent("run", key: "first"))
    await showPage(root: false)
    #expect(reader.isCurrent("run", key: "second"))
    await reader.refresh([other, next], read: { $0 }, take: { _, _ in })
    await showPage(root: true)
    #expect(reader.isCurrent("other", key: "first"))
    #expect(reader.isCurrent("run", key: "second"))
  }
}
