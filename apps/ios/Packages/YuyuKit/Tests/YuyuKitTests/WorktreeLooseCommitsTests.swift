import Foundation
import Synchronization
import Testing

@testable import YuyuKit

private final class QueuedWorktreeChannel: HostChannel {
  private let answers: Mutex<[String: [JSONValue]]>
  private let recorded = Mutex<[(String, JSONValue)]>([])

  init(_ answers: [String: [JSONValue]]) {
    self.answers = Mutex(answers)
  }

  var requests: [(method: String, params: JSONValue)] {
    recorded.withLock { $0 }
  }

  func request(_ method: String, _ params: JSONValue) async throws -> JSONValue {
    recorded.withLock { $0.append((method, params)) }
    return answers.withLock { table in
      guard var queue = table[method], !queue.isEmpty else { return .null }
      let next = queue.removeFirst()
      table[method] = queue
      return next
    }
  }

  func messages() -> AsyncStream<ChannelMessage> {
    AsyncStream { $0.finish() }
  }
}

private let sampleGitStatus: JSONValue = [
  "projectPath": "/wt/app",
  "hasRepo": true,
  "head": ["branch": "fix/loose", "oid": "1234567890abcdef", "detached": false],
  "upstream": nil,
  "changes": ["staged": 0, "unstaged": 0, "untracked": 0, "conflicted": 0, "insertions": 0, "deletions": 0],
  "operation": nil,
  "commits": [],
  "remote": nil,
  "defaultBranch": "main",
  "push": nil,
  "lastFetchedAt": nil,
  "updatedAt": 1,
  "stale": false,
]

@Suite struct WorktreeLooseCommitsTests {
  @Test func singleRepoLooseCommitsBlockRemovalAndUseLooseWording() async throws {
    let channel = QueuedWorktreeChannel([
      "worktrees.inspect": [
        [
          "exists": true,
          "branchExists": true,
          "head": "abcdef1234567890",
          "uncommitted": 0,
          "unpushed": 3,
          "merged": false,
          "others": [],
          "loose": ["count": 2, "head": "1234567890abcdef"],
        ]
      ]
    ])
    let inspected = try await HostClient(channel: channel).inspectWorktree("s1")
    #expect(inspected.hasLoose)
    #expect(inspected.choice == .atStake)
    #expect(!inspected.canRemove(conflict: false, busy: false, stopOthers: true))
    #expect(inspected.onBranchUnpushed == 1)

    let entries = inspected.looseEntries(worktreePath: "/Users/me/worktrees/feat")
    #expect(entries == [LooseWorktreeCommits(path: "/Users/me/worktrees/feat", count: 2, head: "1234567890abcdef", repoName: nil)])
    #expect(entries[0].shortHead == "1234567")

    #expect(
      WorktreeRemovalText.looseLine(entry: entries[0], chinese: false)
        == "2 commits aren’t on any branch. Create a branch for them before you delete the worktree.")
    #expect(
      WorktreeRemovalText.looseLine(entry: entries[0], chinese: true)
        == "2 个提交不在任何分支上。先给它们新建分支，才能删除工作树。")
    #expect(
      WorktreeRemovalText.unpushedLine(count: inspected.onBranchUnpushed, chinese: false)
        == "1 commit isn’t pushed. It stays on the branch, which is kept.")
    #expect(
      WorktreeRemovalText.unpushedLine(count: inspected.onBranchUnpushed, chinese: true)
        == "1 个提交还没推送。它留在分支上，分支会保留。")
    #expect(WorktreeRemovalText.newBranchTitle(chinese: false) == "New branch…")
    #expect(WorktreeRemovalText.newBranchTitle(chinese: true) == "新建分支…")
  }

  @Test func singleCommitLooseUsesSingularEnglishAndHidesBranchUnpushedWhenAllLoose() {
    let inspected = WorktreeInspection(
      exists: true, branchExists: false, head: nil, uncommitted: 0, unpushed: 1, merged: false,
      loose: LooseCommits(count: 1, head: "deadbeef"))
    #expect(inspected.hasLoose)
    #expect(inspected.choice == .atStake)
    #expect(!inspected.canRemove(conflict: false, busy: false, stopOthers: true))
    #expect(inspected.onBranchUnpushed == 0)

    let entries = inspected.looseEntries(worktreePath: "/wt/one")
    #expect(entries.count == 1)
    #expect(
      WorktreeRemovalText.looseLine(entry: entries[0], chinese: false)
        == "1 commit isn’t on any branch. Create a branch for it before you delete the worktree.")
    #expect(
      WorktreeRemovalText.looseLine(entry: entries[0], chinese: true)
        == "1 个提交不在任何分支上。先给它们新建分支，才能删除工作树。")
  }

  @Test func multiRepoTaskFolderNamesEachRepositoryWithLooseCommits() async throws {
    let channel = QueuedWorktreeChannel([
      "worktrees.inspect": [
        [
          "exists": true,
          "branchExists": true,
          "head": "aaa",
          "uncommitted": 0,
          "unpushed": 3,
          "merged": false,
          "others": [],
          "repositories": [
            [
              "repo": "/src/api",
              "path": "/wt/task/api",
              "exists": true,
              "branchExists": true,
              "head": "aaa",
              "uncommitted": 0,
              "unpushed": 1,
              "merged": false,
              "loose": ["count": 1, "head": "1111111aaaa"],
            ],
            [
              "repo": "C:\\src\\web",
              "path": "C:\\wt\\task\\web\\",
              "exists": true,
              "branchExists": true,
              "head": "bbb",
              "uncommitted": 0,
              "unpushed": 2,
              "merged": false,
              "loose": ["count": 2, "head": "2222222bbbb"],
            ],
            [
              "repo": "/src/docs",
              "path": "/wt/task/docs",
              "exists": true,
              "branchExists": true,
              "head": "ccc",
              "uncommitted": 0,
              "unpushed": 0,
              "merged": true,
            ],
          ],
        ]
      ]
    ])
    let inspected = try await HostClient(channel: channel).inspectWorktree("s1")
    #expect(inspected.hasLoose)
    #expect(inspected.choice == .atStake)
    #expect(!inspected.canRemove(conflict: false, busy: false, stopOthers: true))
    #expect(inspected.onBranchUnpushed == 0)

    let entries = inspected.looseEntries(worktreePath: "/wt/task")
    #expect(entries.count == 2)
    #expect(entries[0] == LooseWorktreeCommits(path: "/wt/task/api", count: 1, head: "1111111aaaa", repoName: "api"))
    #expect(entries[1] == LooseWorktreeCommits(path: "C:\\wt\\task\\web\\", count: 2, head: "2222222bbbb", repoName: "web"))

    #expect(
      WorktreeRemovalText.looseLine(entry: entries[0], chinese: false)
        == "1 commit in api isn’t on any branch. Create a branch for it before you delete the worktree.")
    #expect(
      WorktreeRemovalText.looseLine(entry: entries[0], chinese: true)
        == "api 里有 1 个提交不在任何分支上。先给它们新建分支，才能删除工作树。")
    #expect(
      WorktreeRemovalText.looseLine(entry: entries[1], chinese: false)
        == "2 commits in web aren’t on any branch. Create a branch for them before you delete the worktree.")
    #expect(
      WorktreeRemovalText.looseLine(entry: entries[1], chinese: true)
        == "web 里有 2 个提交不在任何分支上。先给它们新建分支，才能删除工作树。")
  }

  @Test func olderHostWithoutLooseBehavesAsBefore() async throws {
    let channel = QueuedWorktreeChannel([
      "worktrees.inspect": [
        [
          "exists": true,
          "branchExists": true,
          "head": "abc",
          "uncommitted": 0,
          "unpushed": 2,
          "merged": false,
          "others": [],
        ]
      ]
    ])
    let inspected = try await HostClient(channel: channel).inspectWorktree("s1")
    #expect(!inspected.hasLoose)
    #expect(inspected.looseEntries(worktreePath: "/wt/app").isEmpty)
    #expect(inspected.onBranchUnpushed == 2)
    #expect(inspected.choice == .atStake)
    #expect(inspected.canRemove(conflict: false, busy: false, stopOthers: false))
  }

  @Test func creatingBranchAndReinspectingUnblocksRemoval() async throws {
    let channel = QueuedWorktreeChannel([
      "worktrees.inspect": [
        [
          "exists": true,
          "branchExists": false,
          "head": nil,
          "uncommitted": 0,
          "unpushed": 2,
          "merged": false,
          "others": [],
          "loose": ["count": 2, "head": "1234567890abcdef"],
        ],
        [
          "exists": true,
          "branchExists": true,
          "head": "1234567890abcdef",
          "uncommitted": 0,
          "unpushed": 2,
          "merged": false,
          "others": [],
        ],
      ],
      "git.switchBranch": [["status": sampleGitStatus, "log": ""]],
    ])
    let client = HostClient(channel: channel)

    let before = try await client.inspectWorktree("s1")
    #expect(before.hasLoose)
    #expect(!before.canRemove(conflict: false, busy: false, stopOthers: false))

    let target = try #require(before.looseEntries(worktreePath: "/wt/app").first)
    _ = try await client.gitSwitchBranch(target.path, branch: "fix/loose", create: true)

    let after = try await client.inspectWorktree("s1")
    #expect(!after.hasLoose)
    #expect(after.onBranchUnpushed == 2)
    #expect(after.canRemove(conflict: false, busy: false, stopOthers: false))
    #expect(
      channel.requests.map(\.method) == ["worktrees.inspect", "git.switchBranch", "worktrees.inspect"])
    #expect(
      channel.requests[1].params == ["projectPath": "/wt/app", "branch": "fix/loose", "create": true])
  }
}
