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

  @Test @MainActor func staleRemovalKeepsReplacementFolded() {
    let previous = UUID()
    let owner = UUID()
    let gate = RequestFoldGate()
    gate.report("details", owner: previous, whole: true)
    gate.report("details", owner: owner, whole: false)
    gate.remove("details", owner: previous)
    #expect(gate.revealIfFolded())
    gate.remove("details", owner: owner)
    #expect(!gate.revealIfFolded())

    gate.reportScroll("dock", owner: previous, reviewed: true)
    gate.reportScroll("dock", owner: owner, reviewed: false)
    gate.remove("dock", owner: previous)
    #expect(gate.hasUnscrolledOverflow)
    gate.remove("dock", owner: owner)
    #expect(gate.allWhole)
  }

  @Test @MainActor func foldGateBlocksFirstAllowRevealsAllFoldedSectionsAndAllowsAfterExpansion() {
    let owner = UUID()
    let gate = RequestFoldGate()
    #expect(gate.allWhole)
    #expect(!gate.revealIfFolded())

    var expandedAccess = false
    var expandedCode = false
    gate.report("access", owner: owner, whole: false) {
      expandedAccess = true
      gate.report("access", owner: owner, whole: true)
    }
    gate.report("code", owner: owner, whole: false) {
      expandedCode = true
      gate.report("code", owner: owner, whole: true)
    }

    #expect(!gate.allWhole)
    // First Allow tap reveals folded content and stops approval.
    #expect(gate.revealIfFolded())
    #expect(expandedAccess && expandedCode)
    #expect(gate.allWhole)
    // Second Allow tap sees everything expanded and proceeds.
    #expect(!gate.revealIfFolded())

    // Collapsing back blocks again.
    gate.report("code", owner: owner, whole: false) {}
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
    #expect(
      requestCard.contains("guard subject.reviewText != nil || !diffs.isEmpty, wholeRequestKey != request.scrollKey"))
    #expect(requestCard.contains("wholeRequestKey = $0 ? request.scrollKey : nil"))
    #expect(requestCard.contains("AskedSubject.isDiffWhole("))
    #expect(requestCard.contains("AskedSpot(requestId: tool.permission?.requestId, whole: diffWhole)"))
    #expect(!requestCard.contains("case .permission(let tool) where tool.firstDiff == nil:"))
    #expect(!requestCard.contains("upload.files.prefix(5)"))
    #expect(requestCard.contains("SurfaceUploadFilesView("))
    #expect(requestCard.contains("BotChangeDock(entry: e, host: host)"))

    let requestCards = try read("YuyuCode/Session/RequestCards.swift")
    #expect(requestCards.contains("guard !askWhole, subject.reviewText != nil || !diffs.isEmpty"))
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
    let owner = UUID()
    let gate = RequestFoldGate()
    // Request 1 fits without folding.
    gate.report("asked-access:req1", owner: owner, whole: true)
    #expect(gate.allWhole)
    #expect(!gate.revealIfFolded())

    // Request 2 reuses the same slot with long content (parent resets first, child re-registers).
    gate.reset(keeping: "req2")
    gate.remove("asked-access:req1", owner: owner)
    var expandedReq2 = false
    gate.report("asked-access:req2", owner: owner, whole: false) {
      expandedReq2 = true
      gate.report("asked-access:req2", owner: owner, whole: true)
    }
    #expect(!gate.allWhole)
    #expect(gate.revealIfFolded())
    #expect(expandedReq2)
    #expect(gate.allWhole)

    // Prefix-similar ids (e.g. e:12 vs e:1, or t-1:req-10 vs t-1:req-1) must never collide.
    let prefixGate = RequestFoldGate()
    prefixGate.report("bot-role:e:12", owner: owner, whole: false)
    prefixGate.report("asked-access:t-1:req-10", owner: owner, whole: false)
    prefixGate.report("bot-role:e:1", owner: owner, whole: true)
    prefixGate.reset(keeping: "e:1")
    #expect(prefixGate.allWhole)
    #expect(!prefixGate.revealIfFolded())

    let drawerGate = RequestFoldGate()
    drawerGate.report("asked-access:t-1:req-10", owner: owner, whole: false)
    drawerGate.report("asked-access:t-1:req-1", owner: owner, whole: true)
    drawerGate.reset(keeping: "t-1:req-1")
    #expect(drawerGate.allWhole)
    #expect(!drawerGate.revealIfFolded())

    // Request 3 reuses the same slot where child registers before parent calls reset(keeping:).
    gate.remove("asked-access:req2", owner: owner)
    var expandedReq3 = false
    gate.report("asked-access:req3", owner: owner, whole: false) {
      expandedReq3 = true
      gate.report("asked-access:req3", owner: owner, whole: true)
    }
    gate.reset(keeping: "req3")
    #expect(!gate.allWhole)
    #expect(gate.revealIfFolded())
    #expect(expandedReq3)
    #expect(gate.allWhole)

    // Source checks: fold-gated views bind foldId to request identity and re-report on change.
    let answerParts = try read("YuyuCode/Requests/AnswerParts.swift")
    #expect(answerParts.contains("FoldHeightSample("))
    #expect(answerParts.contains("foldGate?.report(new, owner: foldOwner, whole: false)"))

    let accessRows = try read("YuyuCode/Requests/AskedAccessRows.swift")
    #expect(accessRows.contains("asked-access:\\(tool.id):\\(tool.permission?.requestId ?? \"\")"))
    #expect(accessRows.contains(".onChange(of: foldId)"))
    #expect(accessRows.contains("foldGate?.report(new, owner: foldOwner, whole: !folds)"))

    let sshCards = try read("YuyuCode/Session/SshSessionCards.swift")
    #expect(sshCards.contains("foldGate?.report(new, owner: foldOwner, whole: targets.isEmpty)"))
    #expect(sshCards.contains("foldGate.reset(keeping:"))

    let requestCard = try read("YuyuCode/Requests/RequestCard.swift")
    #expect(requestCard.contains("foldGate.reset(keeping: currentKey)"))
    #expect(requestCard.contains("ssh-targets:\\(e.id):exec"))
    #expect(requestCard.contains("foldGate?.report(new, owner: foldOwner, whole: !folds)"))
  }

  @Test @MainActor func dockScrollRequiresScrollingToBottomBeforeAllow() throws {
    // 1. Fail closed before geometry is measured or on non-finite values.
    var review = DockScrollReview(key: "bc:1")
    #expect(!review.isMeasured)
    #expect(!review.isReviewedToBottom)
    review.update(key: "bc:1", contentHeight: .nan, viewportHeight: 300, visibleBottom: 300)
    #expect(!review.isReviewedToBottom)

    // 2. Short content that fits within 300pt is immediately reviewed without scrolling.
    review.update(key: "bc:1", contentHeight: 180, viewportHeight: 180, visibleBottom: 180)
    #expect(review.isMeasured)
    #expect(!review.overflows)
    #expect(review.isReviewedToBottom)

    // 3. Long path pushing later grant rows past 300pt blocks Allow until scrolled to the bottom.
    var longReview = DockScrollReview(key: "bc:long")
    longReview.update(key: "bc:long", contentHeight: 920, viewportHeight: 300, visibleBottom: 300)
    #expect(longReview.overflows)
    #expect(!longReview.isReviewedToBottom)
    #expect(longReview.nextScrollTargetY == 260)

    // Halfway down still does not unlock Allow.
    longReview.update(key: "bc:long", contentHeight: 920, viewportHeight: 300, visibleBottom: 620)
    #expect(!longReview.isReviewedToBottom)

    // Reaching within bottomTolerance (8pt) unlocks Allow and stays unlocked if user scrolls slightly up.
    longReview.update(key: "bc:long", contentHeight: 920, viewportHeight: 300, visibleBottom: 915)
    #expect(longReview.isReviewedToBottom)
    longReview.update(key: "bc:long", contentHeight: 920, viewportHeight: 300, visibleBottom: 500)
    #expect(longReview.isReviewedToBottom)

    // 4. Expanding hidden items so content grows taller re-locks Allow until scrolled to the new bottom.
    longReview.update(key: "bc:long", contentHeight: 1400, viewportHeight: 300, visibleBottom: 500)
    #expect(!longReview.isReviewedToBottom)
    longReview.update(key: "bc:long", contentHeight: 1400, viewportHeight: 300, visibleBottom: 1400)
    #expect(longReview.isReviewedToBottom)

    // 5. Switching to a different request key resets maxSeenBottom so old progress never leaks.
    longReview.update(key: "bc:next", contentHeight: 920, viewportHeight: 300, visibleBottom: 300)
    #expect(!longReview.isReviewedToBottom)

    // 6. RequestFoldGate blocks Allow via both `hasUnscrolledOverflow` and `revealIfFolded()`.
    let owner = UUID()
    let gate = RequestFoldGate()
    var scrolledMore = false
    gate.reportScroll("dock-scroll:bc:long", owner: owner, reviewed: false) {
      scrolledMore = true
    }
    #expect(gate.hasUnscrolledOverflow)
    #expect(!gate.allWhole)
    #expect(gate.revealIfFolded())
    #expect(scrolledMore)

    gate.reportScroll("dock-scroll:bc:long", owner: owner, reviewed: true)
    #expect(!gate.hasUnscrolledOverflow)
    #expect(gate.allWhole)
    #expect(!gate.revealIfFolded())

    // Resetting for another request clears stale scroll entries without colliding on prefixes.
    gate.reportScroll("dock-scroll:bc:12", owner: owner, reviewed: false)
    gate.reportScroll("dock-scroll:bc:1", owner: owner, reviewed: true)
    gate.reset(keeping: "bc:1")
    #expect(!gate.hasUnscrolledOverflow)

    // 7. DockScroll, RequestAnswers, RequestDock, and SSH docks wire the scroll gate.
    let mcpDocks = try read("YuyuCode/Requests/McpDocks.swift")
    let dockScrollStart = try #require(mcpDocks.range(of: "struct DockScroll"))
    let dockScrollBody = String(mcpDocks[dockScrollStart.lowerBound...])
    #expect(dockScrollBody.contains("requestFoldGate"))
    #expect(dockScrollBody.contains("DockScrollReview"))
    #expect(dockScrollBody.contains("onScrollGeometryChange"))

    let answerParts = try read("YuyuCode/Requests/AnswerParts.swift")
    #expect(answerParts.contains("hasUnscrolledOverflow"))

    let requestDock = try read("YuyuCode/Requests/RequestDock.swift")
    #expect(requestDock.contains("DockScroll(scrollKey: request.scrollKey)"))

    let sshCards = try read("YuyuCode/Session/SshSessionCards.swift")
    #expect(sshCards.contains("DockScroll(scrollKey: DockScrollKey.make(requestKey: entry.id, content: entry))"))
    #expect(sshCards.contains("foldGate.hasUnscrolledOverflow"))
  }

  @Test func expandingAfterShrinkRequiresTheNewBottom() {
    var review = DockScrollReview(key: "card")
    review.update(key: "card", contentHeight: 850, viewportHeight: 300, visibleBottom: 850)
    review.update(key: "card", contentHeight: 372, viewportHeight: 300, visibleBottom: 300)
    #expect(review.isReviewedToBottom)
    review.update(key: "card", contentHeight: 600, viewportHeight: 300, visibleBottom: 372)
    #expect(!review.isReviewedToBottom)
    review.update(key: "card", contentHeight: 600, viewportHeight: 300, visibleBottom: 600)
    #expect(review.isReviewedToBottom)
  }

  @Test func shorterDockDiscardsPartialReviewOnly() {
    var review = DockScrollReview(key: "card")
    review.update(key: "card", contentHeight: 850, viewportHeight: 300, visibleBottom: 600)
    var completed = review
    completed.update(key: "card", contentHeight: 850, viewportHeight: 300, visibleBottom: 850)
    review.update(key: "card", contentHeight: 850, viewportHeight: 300, visibleBottom: 300)
    review.update(key: "card", contentHeight: 372, viewportHeight: 300, visibleBottom: 300)
    #expect(!review.isReviewedToBottom)
    review.update(key: "card", contentHeight: 372, viewportHeight: 300, visibleBottom: 372)
    #expect(review.isReviewedToBottom)

    completed.update(key: "card", contentHeight: 372, viewportHeight: 300, visibleBottom: 300)
    #expect(completed.isReviewedToBottom)
  }

  @Test func dockScrollIgnoresOversizedFirstFrameViewport() {
    var review = DockScrollReview(key: "bc:oversized")
    // First layout pass reports full-screen viewport height (638pt on iPhone) before settling to 300pt.
    review.update(key: "bc:oversized", contentHeight: 500, viewportHeight: 638, visibleBottom: 500)
    #expect(!review.isReviewedToBottom)

    // Once the scroll container settles to 300pt, Allow must still stay locked until scrolled to bottom.
    review.update(key: "bc:oversized", contentHeight: 500, viewportHeight: 300, visibleBottom: 300)
    #expect(review.overflows)
    #expect(!review.isReviewedToBottom)

    // Scrolling within bottomTolerance (8pt) unlocks Allow.
    review.update(key: "bc:oversized", contentHeight: 500, viewportHeight: 300, visibleBottom: 495)
    #expect(review.isReviewedToBottom)

    // Same guard for barely-overflowing cards (309pt) and iPad full-screen frames (1000pt).
    var barely = DockScrollReview(key: "bc:309")
    barely.update(key: "bc:309", contentHeight: 309, viewportHeight: 638, visibleBottom: 309)
    barely.update(key: "bc:309", contentHeight: 309, viewportHeight: 300, visibleBottom: 300)
    #expect(!barely.isReviewedToBottom)
    barely.update(key: "bc:309", contentHeight: 309, viewportHeight: 300, visibleBottom: 309)
    #expect(barely.isReviewedToBottom)

    var ipad = DockScrollReview(key: "bc:ipad")
    ipad.update(key: "bc:ipad", contentHeight: 900, viewportHeight: 1000, visibleBottom: 900)
    ipad.update(key: "bc:ipad", contentHeight: 900, viewportHeight: 300, visibleBottom: 300)
    #expect(!ipad.isReviewedToBottom)
    ipad.update(key: "bc:ipad", contentHeight: 900, viewportHeight: 300, visibleBottom: 895)
    #expect(ipad.isReviewedToBottom)
  }

  @Test @MainActor func inPlaceContentChangeReLocksDockScrollAndKeepsFoldGateScoped() throws {
    // 1. Fold gate reset(keeping: requestKey) must keep "<section>:<requestKey>#<digest>" while
    //    rejecting prefix collisions such as "e:12#..." when keeping "e:1".
    let owner = UUID()
    let gate = RequestFoldGate()
    gate.reportScroll("dock-scroll:e:1#aaaa", owner: owner, reviewed: false)
    gate.reportScroll("dock-scroll:e:12#bbbb", owner: owner, reviewed: false)
    gate.reset(keeping: "e:1")
    #expect(gate.hasUnscrolledOverflow)

    gate.reportScroll("dock-scroll:e:1#aaaa", owner: owner, reviewed: true)
    #expect(!gate.hasUnscrolledOverflow)

    // 2. Same request ID updating in place to equal or shorter overflowing content must change
    //    scrollKey and re-lock Allow until scrolled to the bottom of the new content.
    let initialKey = DockScrollKey.make(requestKey: "bc:1", content: ["grant-a", "grant-b"])
    let sameHeightReplacementKey = DockScrollKey.make(requestKey: "bc:1", content: ["grant-a", "grant-c"])
    let shorterReplacementKey = DockScrollKey.make(requestKey: "bc:1", content: ["grant-d"])
    #expect(initialKey != sameHeightReplacementKey)
    #expect(sameHeightReplacementKey != shorterReplacementKey)
    #expect(initialKey == DockScrollKey.make(requestKey: "bc:1", content: ["grant-a", "grant-b"]))

    var review = DockScrollReview(key: initialKey)
    review.update(key: initialKey, contentHeight: 600, viewportHeight: 300, visibleBottom: 300)
    #expect(!review.isReviewedToBottom)
    review.update(key: initialKey, contentHeight: 600, viewportHeight: 300, visibleBottom: 600)
    #expect(review.isReviewedToBottom)

    // Replace content in place at the exact same height (600pt): must re-lock.
    review.update(key: sameHeightReplacementKey, contentHeight: 600, viewportHeight: 300, visibleBottom: 300)
    #expect(!review.isReviewedToBottom)
    review.update(key: sameHeightReplacementKey, contentHeight: 600, viewportHeight: 300, visibleBottom: 595)
    #expect(review.isReviewedToBottom)

    // Replace content in place with shorter overflowing content (400pt < old 600pt): must still re-lock.
    review.update(key: shorterReplacementKey, contentHeight: 400, viewportHeight: 300, visibleBottom: 300)
    #expect(!review.isReviewedToBottom)
    review.update(key: shorterReplacementKey, contentHeight: 400, viewportHeight: 300, visibleBottom: 396)
    #expect(review.isReviewedToBottom)

    let requestDock = try read("YuyuCode/Requests/RequestDock.swift")
    #expect(requestDock.contains("DockScroll(scrollKey: request.scrollKey)"))
    #expect(requestDock.contains(".id(request.scrollKey)"))

    let sshCards = try read("YuyuCode/Session/SshSessionCards.swift")
    #expect(sshCards.contains("DockScrollKey.make(requestKey: entry.id, content: entry)"))
  }
}
