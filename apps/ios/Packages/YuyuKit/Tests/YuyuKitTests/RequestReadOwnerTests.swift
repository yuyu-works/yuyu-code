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

  @MainActor @Test func pushedPageYieldsToRootAndTakesOverWhenCovered() async {
    typealias Reader = RequestReader<String, String>
    let reader = Reader()
    let other = Reader.Source(place: "other", key: "first", connected: true)
    let run = Reader.Source(place: "run", key: "first", connected: true)
    let next = Reader.Source(place: "run", key: "second", connected: true)
    await reader.refresh([other, run], read: { $0 }, take: { _, _ in })
    func showPage(root: Bool) async {
      let owner = RequestReadOwner(active: true, root: root, overview: false, drawer: false)
      if owner == .page {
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
