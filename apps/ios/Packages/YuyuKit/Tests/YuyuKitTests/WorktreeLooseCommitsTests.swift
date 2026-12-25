import Foundation
import Synchronization
import Testing

@testable import YuyuKit

private final class QueuedWorktreeChannel: HostChannel {
  private let answers: Mutex<[String: [Result<JSONValue, HostRequestError>]]>
  private let recorded = Mutex<[(String, JSONValue)]>([])

  init(_ answers: [String: [JSONValue]]) {
    self.answers = Mutex(answers.mapValues { $0.map(Result.success) })
  }

  init(results: [String: [Result<JSONValue, HostRequestError>]]) {
    self.answers = Mutex(results)
  }

  var requests: [(method: String, params: JSONValue)] {
    recorded.withLock { $0 }
  }

  func request(_ method: String, _ params: JSONValue) async throws -> JSONValue {
    recorded.withLock { $0.append((method, params)) }
    let next = answers.withLock { table -> Result<JSONValue, HostRequestError>? in
      guard var queue = table[method], !queue.isEmpty else { return nil }
      let item = queue.removeFirst()
      table[method] = queue
      return item
    }
    return try (next ?? .success(.null)).get()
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

private let removedSession: JSONValue = [
  "id": "s1", "agentId": "claude-code", "projectPath": "/p", "scratch": false, "title": nil, "status": "ready",
  "attention": "none", "permissionCount": 0, "createdAt": 1, "updatedAt": 1, "parentId": nil, "origin": "user",
  "description": nil, "missing": false, "branch": nil, "pr": nil, "model": nil, "pinnedAt": nil, "archivedAt": nil,
  "worktree": [
    "path": "/wt/app", "branch": "kettu/x", "base": "main", "baseOid": "o", "state": "removed",
  ],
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
      state: WorktreeState(
        exists: true, branchExists: false, head: nil, uncommitted: 0, unpushed: 1, merged: false,
        loose: LooseCommits(count: 1, head: "deadbeef")))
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

  @Test func newerHostSeparatesBlockedLooseFromLostAndKeepsDiscardFlow() async throws {
    let channel = QueuedWorktreeChannel([
      "worktrees.inspect": [
        [
          "exists": true,
          "branchExists": true,
          "head": "aaa",
          "uncommitted": 0,
          "unpushed": 1,
          "merged": false,
          "checkout": "1234567890abcdef",
          "commits": [["oid": "aaa", "subject": "On branch"]],
          "unsavedHead": true,
          "unsaved": [
            "branch": nil,
            "count": 2,
            "commits": [["oid": "1234567890abcdef", "subject": "Loose wip"]],
          ],
          "loose": ["count": 2, "head": "1234567890abcdef"],
          "others": [],
        ]
      ]
    ])
    let inspected = try await HostClient(channel: channel).inspectWorktree("s1")
    #expect(inspected.hasLoose)
    #expect(inspected.choice == .atStake)

    // Keeping branch: loose blocks removal, is excluded from 30-day lost commits, and branch unpushed stays separate.
    let kept = inspected.commits(droppingBranch: false, blocksLoose: true)
    #expect(kept.lost == 0)
    #expect(kept.lostNewest.isEmpty)
    #expect(kept.onBranch == 1)
    #expect(!kept.unknown)
    #expect(inspected.onBranchUnpushed == 1)
    #expect(!inspected.canRemove(conflict: false, busy: false, stopOthers: false))

    // Discarding branch: lists all commits at stake (kept 30 days) and allows discard once reviewed.
    let discarded = inspected.commits(droppingBranch: true, blocksLoose: false)
    #expect(discarded.lost == 3)
    #expect(discarded.lostNewest.map(\.subject) == ["Loose wip", "On branch"])
    #expect(discarded.onBranch == 0)
    #expect(inspected.canRemove(conflict: false, busy: false, stopOthers: false, droppingBranch: true))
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

  @MainActor
  @Test func worktreeRemovalModelBlocksLooseCreatesBranchAndReinspectsBeforeRemoving() async throws {
    let channel = QueuedWorktreeChannel(results: [
      "worktrees.inspect": [
        .success([
          "exists": true,
          "branchExists": false,
          "head": nil,
          "uncommitted": 0,
          "unpushed": 2,
          "merged": false,
          "checkout": "1234567890abcdef",
          "unsavedHead": true,
          "loose": ["count": 2, "head": "1234567890abcdef"],
          "others": [],
        ]),
        .success([
          "exists": true,
          "branchExists": true,
          "head": "1234567890abcdef",
          "uncommitted": 0,
          "unpushed": 2,
          "merged": false,
          "checkout": "1234567890abcdef",
          "others": [],
        ]),
      ],
      "git.switchBranch": [
        .failure(HostRequestError(code: "git_error", message: "branch already exists")),
        .success(["status": sampleGitStatus, "log": ""]),
      ],
      "worktrees.remove": [.success(removedSession)],
    ])
    let client = HostClient(channel: channel)
    let removal = WorktreeRemoval {
      try await client.inspectWorktree("s1")
    } remove: { shown in
      let next = try await client.removeWorktree("s1", deleteBranch: false, inspected: shown)
      return WorktreeRemoved(text: "Removed", saved: next.worktree?.saved ?? [])
    } createBranch: { path, name in
      _ = try await client.gitSwitchBranch(path, branch: name, create: true)
    }

    await removal.read()
    #expect(removal.inspected?.hasLoose == true)

    // Refuses removal while loose commits remain.
    await removal.answer()
    #expect(removal.removed == nil)
    #expect(!channel.requests.contains { $0.method == "worktrees.remove" })

    // Failed branch creation surfaces error and keeps inspection intact.
    await removal.createBranch("taken", at: "/wt/app")
    #expect(removal.failure != nil)
    #expect(removal.inspected?.hasLoose == true)
    #expect(!removal.creatingBranch)

    // Successful branch creation re-inspects automatically and unlocks removal.
    await removal.createBranch("fix/loose", at: "/wt/app")
    #expect(removal.failure == nil)
    #expect(removal.inspected?.hasLoose == false)
    await removal.answer()
    #expect(removal.removed?.text == "Removed")
    #expect(
      channel.requests.map(\.method)
        == ["worktrees.inspect", "git.switchBranch", "git.switchBranch", "worktrees.inspect", "worktrees.remove"])
  }

  @MainActor
  @Test func worktreeRemovalModelAllowsDiscardWhenDroppingBranch() async throws {
    let channel = QueuedWorktreeChannel([
      "worktrees.inspect": [
        [
          "exists": true,
          "branchExists": true,
          "head": "aaa",
          "uncommitted": 0,
          "unpushed": 1,
          "merged": false,
          "checkout": "1234567890abcdef",
          "unsavedHead": true,
          "loose": ["count": 2, "head": "1234567890abcdef"],
          "others": [],
        ]
      ],
      "worktrees.remove": [removedSession],
    ])
    let client = HostClient(channel: channel)
    let removal = WorktreeRemoval(dropsBranch: true) {
      try await client.inspectWorktree("s1")
    } remove: { shown in
      let next = try await client.removeWorktree("s1", deleteBranch: true, inspected: shown)
      return WorktreeRemoved(text: "Discarded", saved: next.worktree?.saved ?? [])
    }

    await removal.read()
    #expect(removal.inspected?.hasLoose == true)
    await removal.answer()
    #expect(removal.removed?.text == "Discarded")
    #expect(channel.requests.map(\.method) == ["worktrees.inspect", "worktrees.remove"])
  }
}
