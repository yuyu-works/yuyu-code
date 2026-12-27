import Testing
import YuyuKit

@Suite @MainActor struct RoutineWritesTests {
  @Test(arguments: [true, false])
  func webChangeWaitsForLevelReply(accepted: Bool) async {
    let writes = RoutineWrites()
    var scope = PermissionScope(level: .commands, web: false)
    var order: [String] = []
    writes.enqueue(host: "a", routine: "one") {
      await Task.yield()
      if accepted { scope.level = .read }
      order.append("level")
    }
    let last = writes.enqueue(host: "a", routine: "one") {
      order.append("web")
      scope = PermissionScope(level: scope.level, web: true)
    }
    await last.value
    #expect(order == ["level", "web"])
    #expect(scope == PermissionScope(level: accepted ? .read : .commands, web: true))
  }
}
