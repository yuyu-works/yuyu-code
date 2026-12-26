import Testing

@testable import YuyuKit

@Suite struct TerminalStartTests {
  private func project(
    _ path: String, opened: Double, missing: Bool = false, archived: Bool = false
  ) -> Project {
    Project(path: path, name: path, missing: missing, lastOpenedAt: opened, archivedAt: archived ? 1 : nil)
  }

  @Test func homeThatIsAProjectIsUsedAsBefore() {
    let projects = [project("/home/user", opened: 1), project("/home/user/app", opened: 2)]
    #expect(TerminalStart.folder(home: "/home/user", projects: projects) == "/home/user")
  }

  @Test func opensOnlyAnActualProjectPath() {
    let projects = [project("/home/user/app", opened: 1), project("/work", opened: 2)]
    #expect(TerminalStart.folder(home: "/home/user/app/", projects: projects) == "/home/user/app")
    #expect(TerminalStart.folder(home: "/home/user", projects: projects) == "/work")
    #expect(TerminalStart.folder(home: nil, projects: [project(" ", opened: 3)]) == nil)
    #expect(
      TerminalStart.folder(home: nil, projects: [project("/work", opened: 4, missing: true)], keeping: "/work") == nil)
  }

  @Test func otherwiseTheProjectOpenedLast() {
    let projects = [
      project("/p/old", opened: 1), project("/p/new", opened: 3), project("/p/gone", opened: 9, missing: true),
      project("/p/shelved", opened: 8, archived: true),
    ]
    #expect(TerminalStart.folder(home: "/home/user", projects: projects) == "/p/new")
    #expect(TerminalStart.folder(home: nil, projects: projects) == "/p/new")
  }

  @Test func theSameTimeGoesByPathWhateverTheListsOrder() {
    let projects = [project("/p/b", opened: 1), project("/p/a", opened: 1)]
    #expect(TerminalStart.folder(home: nil, projects: projects) == "/p/a")
    #expect(TerminalStart.folder(home: nil, projects: projects.reversed()) == "/p/a")
  }

  @Test func noUsableProjectGivesNoFolder() {
    #expect(TerminalStart.folder(home: "/home/user", projects: []) == nil)
    let projects = [project("/p/gone", opened: 1, missing: true)]
    #expect(TerminalStart.folder(home: "/home/user", projects: projects) == nil)
  }

  @Test func aChosenFolderStaysWhileItIsStillAProject() {
    let projects = [project("/p/a", opened: 1), project("/p/b", opened: 2)]
    #expect(TerminalStart.folder(home: nil, projects: projects, keeping: "/p/a") == "/p/a")
    #expect(TerminalStart.folder(home: nil, projects: projects, keeping: "/p/removed") == "/p/b")
  }
}
