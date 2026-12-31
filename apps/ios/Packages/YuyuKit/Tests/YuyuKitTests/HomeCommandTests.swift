import Testing

@testable import YuyuKit

@Suite struct HomeCommandTests {
  @Test func skipsOnlyLeadingDirectoryChanges() {
    #expect(homeCommand("cd 'a && b' && cd c; echo 你好 👋") == "echo 你好 👋")
    #expect(homeCommand("  cd \"a; b\"; pwd") == "pwd")
    #expect(homeCommand("cd -- a\\ b && pwd") == "pwd")
    #expect(homeCommand("cd a && cd b && x") == "x")
    #expect(homeCommand("cd a && cd b") == "cd b")
    #expect(homeCommand("cd 'a && b'") == "cd 'a && b'")
    #expect(homeCommand("cd a && ") == "cd a &&")
    #expect(homeCommand("cd a || echo failed; pwd") == "cd a || echo failed; pwd")
    #expect(homeCommand("cd a\necho one && pwd") == "cd a echo one && pwd")
    #expect(homeCommand("echo 'cd a && b'") == "echo 'cd a && b'")
  }

  @Test func flattensMultilineCommands() {
    #expect(homeCommand("") == "")
    #expect(homeCommand(" \t\n ") == "")
    #expect(homeCommand("cd a &&\ncat <<'END'\r\n  你好\t 👋\nEND\n") == "cat <<'END' 你好 👋 END")
  }
}
