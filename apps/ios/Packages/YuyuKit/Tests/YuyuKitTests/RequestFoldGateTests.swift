import Foundation
import Testing

@testable import YuyuKit

/// Guards that folded, clipped, or partially rendered approval UI expands or opens full content
/// before allowing one-step approval across all 7 surfaces from item 8.
@Suite struct RequestFoldGateTests {
  private static let iosRoot = URL(fileURLWithPath: #filePath)
    .deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
    .deletingLastPathComponent().deletingLastPathComponent()

  private func read(_ relativePath: String) throws -> String {
    try String(contentsOf: Self.iosRoot.appendingPathComponent(relativePath), encoding: .utf8)
  }

  @Test @MainActor func foldGateBlocksFirstAllowRevealsAllFoldedSectionsAndAllowsAfterExpansion() {
    let gate = RequestFoldGate()
    #expect(gate.allWhole)
    #expect(!gate.revealIfFolded())

    var expandedAccess = false
    var expandedCode = false
    gate.report("access", whole: false) {
      expandedAccess = true
      gate.report("access", whole: true)
    }
    gate.report("code", whole: false) {
      expandedCode = true
      gate.report("code", whole: true)
    }

    #expect(!gate.allWhole)
    // First Allow tap reveals folded content and stops approval.
    #expect(gate.revealIfFolded())
    #expect(expandedAccess && expandedCode)
    #expect(gate.allWhole)
    // Second Allow tap sees everything expanded and proceeds.
    #expect(!gate.revealIfFolded())

    // Collapsing back blocks again.
    gate.report("code", whole: false) {}
    #expect(!gate.allWhole)
    #expect(gate.revealIfFolded())

    // Resetting for a new request clears old sections.
    gate.reset()
    #expect(gate.allWhole)
    #expect(!gate.revealIfFolded())
  }

  @Test func diffWholeAndHasDiffBlockUnseenEdits() throws {
    // Multi-file diffs are never whole in the 1-file preview until expanded.
    #expect(!AskedSubject.isDiffWhole(fileCount: 2, shownHeight: 80, wholeHeight: 80, isExpanded: false))
    #expect(AskedSubject.isDiffWhole(fileCount: 2, shownHeight: 80, wholeHeight: 80, isExpanded: true))

    // Single-file clipped diff fails closed until expanded.
    #expect(!AskedSubject.isDiffWhole(fileCount: 1, shownHeight: 132, wholeHeight: 260, isExpanded: false))
    #expect(AskedSubject.isDiffWhole(fileCount: 1, shownHeight: 132, wholeHeight: 260, isExpanded: true))

    // Unmeasured heights fail closed.
    #expect(!AskedSubject.isDiffWhole(fileCount: 1, shownHeight: 0, wholeHeight: 0, isExpanded: false))
    #expect(!AskedSubject.isDiffWhole(fileCount: 1, shownHeight: .nan, wholeHeight: 80, isExpanded: false))

    // Unclipped single-file diff counts as whole.
    #expect(AskedSubject.isDiffWhole(fileCount: 1, shownHeight: 96, wholeHeight: 96, isExpanded: false))

    // An edit carrying a diff is never whole in one headline line.
    let editEntry = ThreadEntry(json: [
      "kind": "tool", "id": "t1", "title": "Edit a.swift", "toolKind": "edit", "status": "pending",
      "content": [["type": "diff", "path": "/p/a.swift", "oldText": "old", "newText": "new"]],
      "locations": [["path": "/p/a.swift"]],
      "permission": [
        "requestId": "req1", "risk": "safe",
        "options": [
          ["id": "once", "name": "Allow once", "kind": "allow_once"],
          ["id": "deny", "name": "Deny", "kind": "reject_once"],
        ],
      ],
      "permissionResult": nil,
    ])
    guard case .tool(let tool) = editEntry else {
      Issue.record("Expected tool entry")
      return
    }
    let subject = AskedSubject(tool, folder: "/p")
    #expect(subject.hasDiff)
    #expect(!subject.isWholeInLine)
    #expect(!subject.allowsInOneStep(lineFits: true, cardShown: false))
    #expect(subject.allowsInOneStep(lineFits: false, cardShown: true))
  }

  @Test func allSevenFoldAndTruncationSurfacesWireFoldGateAndNoSilentCuts() throws {
    // 1. Multi-file / clipped diff in RequestCard & RequestCards & RequestDock.
    let requestCard = try read("YuyuCode/Requests/RequestCard.swift")
    #expect(requestCard.contains("AskedSubject.isDiffWhole("))
    #expect(requestCard.contains("AskedSpot(requestId: tool.permission?.requestId, whole: diffWhole)"))
    #expect(!requestCard.contains("case .permission(let tool) where tool.firstDiff == nil:"))
    #expect(!requestCard.contains("upload.files.prefix(5)"))
    #expect(requestCard.contains("SurfaceUploadFilesView("))
    #expect(requestCard.contains("BotChangeDock(entry: e, host: host)"))

    let requestCards = try read("YuyuCode/Session/RequestCards.swift")
    #expect(!requestCards.contains("guard tool.firstDiff == nil else { return false }"))
    #expect(requestCards.contains("RequestFoldGate()"))

    let requestDock = try read("YuyuCode/Requests/RequestDock.swift")
    #expect(requestDock.contains("RequestFoldGate()"))
    #expect(requestDock.contains("fileDiffs: tool.fileDiffs(folder: folder)"))

    // 2. OpenRequest.isWholeInHeadline defaults to false & BotWorkApprovalDock guards destructive/incomplete.
    let choices = try read("YuyuCode/Requests/RequestChoices.swift")
    let wholeRange = try #require(choices.range(of: "func isWholeInHeadline"))
    let answersRange = try #require(choices.range(of: "func answers("))
    let wholeBody = String(choices[wholeRange.lowerBound..<answersRange.lowerBound])
    #expect(wholeBody.contains("return false") || wholeBody.contains("default: false"))
    #expect(!wholeBody.contains("default: true"))

    let botChat = try read("YuyuCode/Bots/BotChatView.swift")
    #expect(botChat.contains("ask?.risk != .destructive"))

    // 3. BotChangeDock renders grants and roleMarkdown with foldGate.
    let botCards = try read("YuyuCode/Bots/BotThreadCards.swift")
    #expect(botCards.contains("struct BotChangeGrantsSection"))
    #expect(botCards.contains("foldGate.revealIfFolded()"))

    // 4. BotWorkRequestCard wires AskCode foldId/spotId, filters destructive allowAlways, and gates allow.
    let botCardsV2 = try read("YuyuCode/Bots/BotThreadCardsV2.swift")
    #expect(botCardsV2.contains("bot-work-code:"))
    #expect(botCardsV2.contains("if option.kind.allows, foldGate.revealIfFolded() { return }"))

    // 5. AskedAccessRows & SshTargetListView report fold state to RequestFoldGate.
    let accessRows = try read("YuyuCode/Requests/AskedAccessRows.swift")
    #expect(accessRows.contains("requestFoldGate"))
    #expect(accessRows.contains("foldGate?.report("))

    let sshCards = try read("YuyuCode/Session/SshSessionCards.swift")
    #expect(sshCards.contains("requestFoldGate"))
    #expect(sshCards.contains("if decision != .deny, foldGate.revealIfFolded() { return }"))
    #expect(sshCards.contains("if foldGate.revealIfFolded() { return }"))

    // 6. RoutineChangeDock & RoutineChangeCard gate folded prompts.
    let routineCards = try read("YuyuCode/Routines/RoutineChangeCards.swift")
    #expect(routineCards.contains("AskedSubject.isTextWhole("))
    #expect(routineCards.contains("foldGate?.report(\"routine-prompt:"))
    #expect(routineCards.contains("if item.id == \"confirm\", foldGate.revealIfFolded() { return }"))

    // 7. McpDocks & ExtensionChangeDock avoid single-line clipping of commands/targets/values.
    let mcpDocks = try read("YuyuCode/Requests/McpDocks.swift")
    let monoStart = try #require(mcpDocks.range(of: "private func mono("))
    let projStart = try #require(mcpDocks.range(of: "struct ProjectSettingsDock:"))
    #expect(!mcpDocks[monoStart.lowerBound..<projStart.lowerBound].contains(".lineLimit(1)"))
  }

  @Test @MainActor func switchingSameSlotFromShortToLongRequestMarksNotWhole() throws {
    let gate = RequestFoldGate()
    // Request 1 fits without folding.
    gate.report("asked-access:req1", whole: true)
    #expect(gate.allWhole)
    #expect(!gate.revealIfFolded())

    // Request 2 reuses the same slot with long content (parent resets first, child re-registers).
    gate.reset(keeping: "req2")
    gate.remove("asked-access:req1")
    var expandedReq2 = false
    gate.report("asked-access:req2", whole: false) {
      expandedReq2 = true
      gate.report("asked-access:req2", whole: true)
    }
    #expect(!gate.allWhole)
    #expect(gate.revealIfFolded())
    #expect(expandedReq2)
    #expect(gate.allWhole)

    // Prefix-similar ids (e.g. e:12 vs e:1, or t-1:req-10 vs t-1:req-1) must never collide.
    let prefixGate = RequestFoldGate()
    prefixGate.report("bot-role:e:12", whole: false)
    prefixGate.report("asked-access:t-1:req-10", whole: false)
    prefixGate.report("bot-role:e:1", whole: true)
    prefixGate.reset(keeping: "e:1")
    #expect(prefixGate.allWhole)
    #expect(!prefixGate.revealIfFolded())

    let drawerGate = RequestFoldGate()
    drawerGate.report("asked-access:t-1:req-10", whole: false)
    drawerGate.report("asked-access:t-1:req-1", whole: true)
    drawerGate.reset(keeping: "t-1:req-1")
    #expect(drawerGate.allWhole)
    #expect(!drawerGate.revealIfFolded())

    // Request 3 reuses the same slot where child registers before parent calls reset(keeping:).
    gate.remove("asked-access:req2")
    var expandedReq3 = false
    gate.report("asked-access:req3", whole: false) {
      expandedReq3 = true
      gate.report("asked-access:req3", whole: true)
    }
    gate.reset(keeping: "req3")
    #expect(!gate.allWhole)
    #expect(gate.revealIfFolded())
    #expect(expandedReq3)
    #expect(gate.allWhole)

    // Source checks: fold-gated views bind foldId to request identity and re-report on change.
    let answerParts = try read("YuyuCode/Requests/AnswerParts.swift")
    #expect(answerParts.contains("FoldHeightSample("))
    #expect(answerParts.contains("foldGate?.report(new, whole: false)"))

    let accessRows = try read("YuyuCode/Requests/AskedAccessRows.swift")
    #expect(accessRows.contains("asked-access:\\(tool.id):\\(tool.permission?.requestId ?? \"\")"))
    #expect(accessRows.contains(".onChange(of: foldId)"))
    #expect(accessRows.contains("foldGate?.report(new, whole: !folds)"))

    let sshCards = try read("YuyuCode/Session/SshSessionCards.swift")
    #expect(sshCards.contains("foldGate?.report(new, whole: targets.isEmpty)"))
    #expect(sshCards.contains("foldGate.reset(keeping:"))

    let requestCard = try read("YuyuCode/Requests/RequestCard.swift")
    #expect(requestCard.contains("foldGate.reset(keeping: currentKey)"))
    #expect(requestCard.contains("ssh-targets:\\(e.id):exec"))
    #expect(requestCard.contains("foldGate?.report(new, whole: !folds)"))
  }
}
