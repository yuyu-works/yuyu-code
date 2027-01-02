import Foundation
import Testing

@testable import YuyuKit

@Suite("Tablet split layout thresholds, detailSizeClass stability, and Workbench panel machine")
struct TabletSplitLayoutTests {
  private enum TestPanel: String, Equatable, Sendable {
    case files
    case artifacts
    case changes
  }

  @Test("Classifies container width into single-, two-, and three-column regimes including boundaries")
  func classifiesColumnModesAcrossBreakpoints() {
    // Unmeasured / degenerate widths default cleanly to threeColumns.
    #expect(TabletSplitLayout.columnMode(forContainerWidth: 0) == .threeColumns)
    #expect(TabletSplitLayout.columnMode(forContainerWidth: -100) == .threeColumns)
    #expect(TabletSplitLayout.columnMode(forContainerWidth: .nan) == .threeColumns)
    #expect(TabletSplitLayout.columnMode(forContainerWidth: .infinity) == .threeColumns)

    // Narrow regular (open iPhone Duo upright 669 pt, iPad mini 744 pt and iPad 11" 834 pt upright).
    #expect(TabletSplitLayout.columnMode(forContainerWidth: 669) == .singleColumn)
    #expect(TabletSplitLayout.columnMode(forContainerWidth: 744) == .singleColumn)
    #expect(TabletSplitLayout.columnMode(forContainerWidth: 834) == .singleColumn)

    // Medium regular (open iPhone Duo on its side 867 pt beside its bar, iPad 13" upright 1024 pt).
    #expect(TabletSplitLayout.columnMode(forContainerWidth: 850) == .twoColumns)
    #expect(TabletSplitLayout.columnMode(forContainerWidth: 867) == .twoColumns)
    #expect(TabletSplitLayout.columnMode(forContainerWidth: 951) == .twoColumns)
    #expect(TabletSplitLayout.columnMode(forContainerWidth: 1099.5) == .twoColumns)

    // Wide regular (iPad mini/11"/13" landscape).
    #expect(TabletSplitLayout.columnMode(forContainerWidth: 1100) == .threeColumns)
    #expect(TabletSplitLayout.columnMode(forContainerWidth: 1194) == .threeColumns)
    #expect(TabletSplitLayout.columnMode(forContainerWidth: 1366) == .threeColumns)
  }

  @Test("With two columns the Workbench is as wide as the list whose place it takes")
  func resolvesColumnWidthsAcrossBreakpoints() {
    #expect(TabletSplitLayout.sidebarWidth(containerWidth: 867) == 320)
    #expect(TabletSplitLayout.workbenchWidth(containerWidth: 867) == 320)
    #expect(TabletSplitLayout.sidebarWidth(containerWidth: 1099.5) == 320)
    #expect(TabletSplitLayout.workbenchWidth(containerWidth: 1099.5) == 320)
    #expect(TabletSplitLayout.sidebarWidth(containerWidth: 1194) == 340)
    #expect(TabletSplitLayout.workbenchWidth(containerWidth: 1194) == 382)
    #expect(TabletSplitLayout.workbenchWidth(containerWidth: 1366) == 402)
    #expect(TabletSplitLayout.workbenchWidth(containerWidth: 669) == 360)
  }

  @Test("A tab's root counts as shown beside an open page, and not once something covers it")
  func showsTabRootBesideAnOpenPage() {
    func shows(
      _ width: Double, open: Bool, wide: Bool = true, over: Bool = false, workbench: Bool = false,
      artifact: Bool = false, you: Bool = false
    ) -> Bool {
      let plan = TabletSplitLayout.resolve(
        .init(
          containerWidth: width, sidebarOpenWide: wide, sidebarOpenCompact: over, hasColumn3Context: open,
          workbenchOpen: workbench, isArtifactFullScreen: artifact))
      return TabletSplitLayout.showsTabRoot(in: plan, nothingOpen: !open, youInList: you)
    }
    // Docked beside the page.
    for width in [867.0, 1024, 1194, 1366] {
      #expect(shows(width, open: true))
      #expect(shows(width, open: false))
      #expect(!shows(width, open: true, artifact: true))
      #expect(!shows(width, open: true, you: true))
      // Put aside, the tabs still fill the page's place while nothing is open.
      #expect(!shows(width, open: true, wide: false))
      #expect(shows(width, open: false, wide: false))
    }
    // The Workbench takes the list's place with two columns, and stands beside it with three.
    #expect(!shows(1024, open: true, workbench: true))
    #expect(shows(1194, open: true, workbench: true))
    // One column: the page covers the tabs until the list slides over it.
    #expect(!shows(669, open: true))
    #expect(shows(834, open: true, over: true))
    #expect(!shows(834, open: true, over: true, you: true))
    #expect(shows(669, open: false))
    #expect(!shows(669, open: false, you: true))
  }

  @Test("Keeps detailSizeClass stable across Workbench and Artifacts toggles on Duo and iPad widths")
  func keepsDetailSizeClassStableOnPanelToggle() {
    // Representative real-world regular widths that previously crossed the 520 pt cliff on toggle:
    // - iPhone Duo unfolded portrait (669) & landscape (880, 951)
    // - iPad 10.9"/11" portrait (820, 834) & landscape (1180, 1194)
    // - iPad 13" portrait (1024) & landscape (1366)
    let widths: [Double] = [669, 820, 834, 880, 951, 1024, 1180, 1194, 1366]

    for width in widths {
      var currentSizeClass: TabletSplitSizeClass = .regular
      for open in [false, true, false, true, false] {
        let plan = TabletSplitLayout.resolve(
          TabletSplitLayout.Input(
            containerWidth: width,
            sidebarOpenWide: true,
            sidebarOpenCompact: false,
            hasColumn3Context: true,
            workbenchOpen: open,
            hasOverviewDetail: false,
            isArtifactFullScreen: false,
            previousDetailSizeClass: currentSizeClass
          )
        )
        #expect(plan.detailSizeClass == .regular, "Width \(width) should stay .regular when workbenchOpen=\(open)")
        currentSizeClass = plan.detailSizeClass
      }
    }
  }

  @Test("Applies 60 pt hysteresis deadband to detailSizeClass and ignores unmeasured widths")
  func appliesDetailSizeClassHysteresis() {
    // Starts regular and stays regular down to 440 pt.
    #expect(TabletSplitLayout.resolveDetailSizeClass(detailColumnWidth: 520, previous: .regular) == .regular)
    #expect(TabletSplitLayout.resolveDetailSizeClass(detailColumnWidth: 471, previous: .regular) == .regular)
    #expect(TabletSplitLayout.resolveDetailSizeClass(detailColumnWidth: 440, previous: .regular) == .regular)

    // Ultra-narrow squeeze (< 440 pt, e.g., 1100 pt 3-col = 377 pt or iPad Mini landscape 3-col = 410 pt) enters .compact.
    #expect(TabletSplitLayout.resolveDetailSizeClass(detailColumnWidth: 439.5, previous: .regular) == .compact)
    #expect(TabletSplitLayout.resolveDetailSizeClass(detailColumnWidth: 410, previous: .regular) == .compact)
    #expect(TabletSplitLayout.resolveDetailSizeClass(detailColumnWidth: 377, previous: .regular) == .compact)

    // Once compact, fluctuations inside [440, 500) stay .compact without thrashing.
    #expect(TabletSplitLayout.resolveDetailSizeClass(detailColumnWidth: 440, previous: .compact) == .compact)
    #expect(TabletSplitLayout.resolveDetailSizeClass(detailColumnWidth: 471, previous: .compact) == .compact)
    #expect(TabletSplitLayout.resolveDetailSizeClass(detailColumnWidth: 499.5, previous: .compact) == .compact)

    // Crossing >= 500 pt returns cleanly to .regular.
    #expect(TabletSplitLayout.resolveDetailSizeClass(detailColumnWidth: 500, previous: .compact) == .regular)
    #expect(TabletSplitLayout.resolveDetailSizeClass(detailColumnWidth: 643, previous: .compact) == .regular)

    // Unmeasured or non-finite widths never flip the current size class.
    #expect(TabletSplitLayout.resolveDetailSizeClass(detailColumnWidth: 0, previous: .regular) == .regular)
    #expect(TabletSplitLayout.resolveDetailSizeClass(detailColumnWidth: 0, previous: .compact) == .compact)
    #expect(TabletSplitLayout.resolveDetailSizeClass(detailColumnWidth: .nan, previous: .compact) == .compact)
    #expect(TabletSplitLayout.resolveDetailSizeClass(detailColumnWidth: -10, previous: .regular) == .regular)
  }

  @Test("Resolves two-column sidebar yielding, three-column docking, floating overlays, and full-screen artifacts")
  func resolvesColumnVisibilityAndLayoutIdentity() {
    // Unfolded iPhone Duo landscape (951 pt): the Workbench slides in as the list slides out.
    let duoClosed = TabletSplitLayout.resolve(
      .init(containerWidth: 951, sidebarOpenWide: true, hasColumn3Context: true, workbenchOpen: false)
    )
    #expect(duoClosed.showsDockedSidebar == true)
    #expect(duoClosed.showsDockedColumn3 == false)
    #expect(duoClosed.showsFloatingColumn3 == false)
    #expect(duoClosed.detailColumnWidth == 951 - 320.5)
    #expect(duoClosed.shouldAnimateColumn3Transition == true)
    #expect(duoClosed.shouldAnimateSidebarTransition == false)

    let duoOpen = TabletSplitLayout.resolve(
      .init(containerWidth: 951, sidebarOpenWide: true, hasColumn3Context: true, workbenchOpen: true)
    )
    #expect(duoOpen.showsDockedSidebar == false)
    #expect(duoOpen.showsDockedColumn3 == true)
    #expect(duoOpen.showsFloatingColumn3 == false)
    #expect(duoOpen.detailColumnWidth == 951 - 320.5)
    #expect(duoOpen.slidesSidebarOut == true)
    #expect(duoOpen.detailLayoutIdentity == duoClosed.detailLayoutIdentity)

    // Unfolded iPhone Duo portrait (669 pt): floating overlay & drawer never alter detailLayoutIdentity.
    let portraitClosed = TabletSplitLayout.resolve(
      .init(containerWidth: 669, sidebarOpenCompact: false, hasColumn3Context: true, workbenchOpen: false)
    )
    let portraitOpen = TabletSplitLayout.resolve(
      .init(containerWidth: 669, sidebarOpenCompact: true, hasColumn3Context: true, workbenchOpen: true)
    )
    #expect(portraitOpen.showsFloatingColumn3 == true)
    #expect(portraitOpen.showsDrawerSidebar == true)
    #expect(portraitOpen.showsDockedSidebar == false)
    #expect(portraitOpen.showsDockedColumn3 == false)
    #expect(portraitOpen.shouldAnimateColumn3Transition == true)
    #expect(portraitOpen.shouldAnimateSidebarTransition == true)
    #expect(portraitOpen.detailColumnWidth == 669)
    #expect(portraitOpen.detailLayoutIdentity == portraitClosed.detailLayoutIdentity)

    // Wide landscape (1194 pt): all 3 columns dock simultaneously.
    let ipadThree = TabletSplitLayout.resolve(
      .init(containerWidth: 1194, sidebarOpenWide: true, hasColumn3Context: true, workbenchOpen: true)
    )
    #expect(ipadThree.showsDockedSidebar == true)
    #expect(ipadThree.showsDockedColumn3 == true)
    #expect(ipadThree.slidesSidebarOut == false)
    #expect(ipadThree.detailColumnWidth == 1194 - 340.5 - 382.5)

    // Artifact full-screen hides both sidebar and Column 3.
    let artifactFS = TabletSplitLayout.resolve(
      .init(
        containerWidth: 1194,
        sidebarOpenWide: true,
        hasColumn3Context: true,
        workbenchOpen: true,
        isArtifactFullScreen: true
      )
    )
    #expect(artifactFS.showsDockedSidebar == false)
    #expect(artifactFS.showsDockedColumn3 == false)
    #expect(artifactFS.showsFloatingColumn3 == false)
    #expect(artifactFS.detailColumnWidth == 1194)
  }

  @Test("Coordinates the sidebar button and the edge swipe with the Workbench")
  func coordinatesSidebarTransitions() {
    // 2-column mode with Workbench docked: the sidebar button slides the Workbench out and the list back in.
    let swap = TabletSplitLayout.toggleSidebar(
      containerWidth: 951,
      sidebarOpenWide: true,
      sidebarOpenCompact: false,
      showsDockedColumn3: true
    )
    #expect(swap.sidebarOpenWide == true)
    #expect(swap.dismissWorkbench == true)
    #expect(swap.animate == true)

    // 3-column mode: sidebar toggle flips sidebarOpenWide without dismissing Workbench or animating.
    let wideToggle = TabletSplitLayout.toggleSidebar(
      containerWidth: 1194,
      sidebarOpenWide: true,
      sidebarOpenCompact: false,
      showsDockedColumn3: true
    )
    #expect(wideToggle.sidebarOpenWide == false)
    #expect(wideToggle.dismissWorkbench == false)
    #expect(wideToggle.animate == false)

    // Single-column mode: sidebar toggle animates the slide-over drawer.
    let drawerToggle = TabletSplitLayout.toggleSidebar(
      containerWidth: 669,
      sidebarOpenWide: true,
      sidebarOpenCompact: false,
      showsDockedColumn3: false
    )
    #expect(drawerToggle.sidebarOpenCompact == true)
    #expect(drawerToggle.animate == true)

    // Edge swipe in 2-column mode yields docked Workbench without animation.
    let swipe2 = TabletSplitLayout.openSidebarFromEdgeSwipe(
      containerWidth: 951,
      sidebarOpenWide: false,
      sidebarOpenCompact: false,
      showsDockedColumn3: true
    )
    #expect(swipe2.sidebarOpenWide == true)
    #expect(swipe2.dismissWorkbench == true)
    #expect(swipe2.animate == false)
  }

  @Test(
    "Workbench panel machine snaps docked open/close, animates floating & in-column switches, and suppresses no-ops")
  func drivesWorkbenchPanelStateMachine() {
    // Docked toggle: never animates HStack squeeze.
    let dockedOpen = TabletWorkbenchPanelMachine.toggle(isOpen: false, selectedPanel: TestPanel?.none, canDock: true)
    #expect(dockedOpen == .init(isOpen: true, selectedPanel: nil, changed: true, animate: false))

    let dockedClose = TabletWorkbenchPanelMachine.toggle(
      isOpen: true, selectedPanel: TestPanel.artifacts, canDock: true)
    #expect(dockedClose == .init(isOpen: false, selectedPanel: .artifacts, changed: true, animate: false))

    // Floating toggle: animates overlay smoothly.
    let floatingOpen = TabletWorkbenchPanelMachine.toggle(isOpen: false, selectedPanel: TestPanel?.none, canDock: false)
    #expect(floatingOpen == .init(isOpen: true, selectedPanel: nil, changed: true, animate: true))

    // Direct open(.artifacts) from closed docked state: single-frame snap.
    let directArtifactsDocked = TabletWorkbenchPanelMachine.open(
      currentOpen: false, currentPanel: TestPanel?.none, targetPanel: .artifacts, canDock: true
    )
    #expect(directArtifactsDocked == .init(isOpen: true, selectedPanel: .artifacts, changed: true, animate: false))

    // Repeated open(.artifacts) when already open on .artifacts: pure no-op.
    let repeatedArtifacts = TabletWorkbenchPanelMachine.open(
      currentOpen: true, currentPanel: TestPanel.artifacts, targetPanel: .artifacts, canDock: true
    )
    #expect(repeatedArtifacts.changed == false)
    #expect(repeatedArtifacts.animate == false)

    // Switching panel while already open in docked mode: animates inside Column 3 (detailPane doesn't move).
    let switchInPlace = TabletWorkbenchPanelMachine.open(
      currentOpen: true, currentPanel: TestPanel.files, targetPanel: .artifacts, canDock: true
    )
    #expect(switchInPlace == .init(isOpen: true, selectedPanel: .artifacts, changed: true, animate: true))

    // Close when already closed: no-op.
    let redundantClose = TabletWorkbenchPanelMachine.close(isOpen: false, selectedPanel: TestPanel.files, canDock: true)
    #expect(redundantClose.changed == false)
    #expect(redundantClose.animate == false)

    // Back to grid when already on grid: no-op; when on a panel: animates back to grid.
    let noopBack = TabletWorkbenchPanelMachine.backToGrid(isOpen: true, currentPanel: TestPanel?.none)
    #expect(noopBack.changed == false)
    let validBack = TabletWorkbenchPanelMachine.backToGrid(isOpen: true, currentPanel: TestPanel.artifacts)
    #expect(validBack == .init(isOpen: true, selectedPanel: nil, changed: true, animate: true))
  }

  @Test("Builds single-pass session and project artifact snapshots excluding scratch and deleted items")
  func buildsSessionArtifactsSnapshot() {
    let items: [ArtifactSummary] = [
      makeArtifact(id: "a1", project: "/repo", sessionId: "s1", updatedAt: 100),
      makeArtifact(id: "a2", project: "/repo", sessionId: "s2", updatedAt: 300),
      makeArtifact(id: "a3", project: "/repo", sessionId: "s1", updatedAt: 200),
      makeArtifact(id: "a4", project: "/repo", sessionId: "s1", updatedAt: 400, scratch: true),
      makeArtifact(id: "a5", project: "/repo", sessionId: "s1", updatedAt: 500, deletedAt: 501),
      makeArtifact(id: "a6", project: "/other", sessionId: "s1", updatedAt: 600),
    ]

    let projectView = SessionArtifactsSnapshot.build(
      from: items, projectPath: "/repo", sessionId: "s1", filter: .project
    )
    #expect(projectView.projectCount == 3)
    #expect(projectView.sessionCount == 2)
    #expect(projectView.shownArtifacts.map(\.id) == ["a2", "a3", "a1"])
    #expect(projectView.sessionArtifacts.map(\.id) == ["a3", "a1"])

    let sessionView = SessionArtifactsSnapshot.build(
      from: items, projectPath: "/repo", sessionId: "s1", filter: .session
    )
    #expect(sessionView.shownArtifacts.map(\.id) == ["a3", "a1"])

    // When projectPath is nil, falls back to matching sessionId across non-scratch, non-deleted items.
    let noProject = SessionArtifactsSnapshot.build(
      from: items, projectPath: nil, sessionId: "s1", filter: .project
    )
    #expect(noProject.shownArtifacts.map(\.id) == ["a6", "a3", "a1"])
  }

  private enum TestRoute: Equatable {
    case session(String)
    case sessionPanel(String, String)
    case workbenchPanel(String, String)
    case artifact(String)
    case task(String)
  }

  @Test("Strips matching split-root session and its immediate panels while keeping routes above")
  func stripsClearedSplitRootSessionAndImmediatePanelsOnly() {
    func strip(_ path: [TestRoute], matching predicate: (String) -> Bool) -> [TestRoute] {
      TabletSplitLayout.strippingClearedRootSession(
        from: path,
        matching: predicate,
        rootSession: {
          if case .session(let ref) = $0 { return ref }
          return nil
        },
        panelSession: {
          switch $0 {
          case .sessionPanel(let ref, _), .workbenchPanel(let ref, _): return ref
          default: return nil
          }
        })
    }

    let matchA: (String) -> Bool = { $0.hasPrefix("host-a/") }

    // Plain split-root session opened from a non-Home tab clears to an empty path.
    #expect(strip([.session("host-a/s1")], matching: matchA).isEmpty)

    // Consecutive session/workbench panels attached to the same session clear with it.
    #expect(
      strip(
        [
          .session("host-a/s1"),
          .sessionPanel("host-a/s1", "files"),
          .workbenchPanel("host-a/s1", "terminal"),
        ],
        matching: matchA
      ).isEmpty)

    // Unrelated pages stacked above (such as an artifact) remain intact.
    #expect(
      strip(
        [
          .session("host-a/s1"),
          .sessionPanel("host-a/s1", "files"),
          .artifact("art-1"),
          .sessionPanel("host-a/s1", "changes"),
        ],
        matching: matchA
      ) == [.artifact("art-1"), .sessionPanel("host-a/s1", "changes")])

    // A panel belonging to a different session is not treated as attached to the cleared root.
    #expect(
      strip(
        [.session("host-a/s1"), .sessionPanel("host-a/s2", "files")],
        matching: matchA
      ) == [.sessionPanel("host-a/s2", "files")])

    // Non-matching root session or non-session root (with matching session pushed above) stays untouched.
    #expect(strip([.session("host-b/s1")], matching: matchA) == [.session("host-b/s1")])
    #expect(
      strip([.task("t-1"), .session("host-a/s1")], matching: matchA)
        == [.task("t-1"), .session("host-a/s1")])
  }

  @Test("clearSelectionAcrossWindows clears non-Home split-root sessions only in split windows")
  func clearSelectionAcrossWindowsClearsSplitRootSessionsAndPanels() throws {
    let root = URL(fileURLWithPath: #filePath).resolvingSymlinksInPath()
      .deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
      .deletingLastPathComponent().deletingLastPathComponent()
    let model = try String(contentsOf: root.appending(path: "YuyuCode/App/AppModel.swift"), encoding: .utf8)
    let start = try #require(model.range(of: "private func clearSelectionAcrossWindows("))
    let end = try #require(model[start.upperBound...].range(of: "static func policy("))
    let body = model[start.lowerBound..<end.lowerBound]
    #expect(body.contains("for window in core.allModels"))
    #expect(body.contains("guard window._usesSplitSelection, let path = window._paths[.home], !path.isEmpty"))
    #expect(body.contains("TabletSplitLayout.strippingClearedRootSession("))
    #expect(body.contains("case .session(let ref)"))
    #expect(body.contains("case .sessionPanel(let ref, _), .workbenchPanel(let ref, _):"))
    #expect(body.contains("window._paths[.home] = trimmed"))
  }

  @Test("Thread reference links dismiss sheets only in the navigation target's window")
  func threadReferenceLinksDismissSheetsOnlyInNavigationWindow() throws {
    let root = URL(fileURLWithPath: #filePath).resolvingSymlinksInPath()
      .deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
      .deletingLastPathComponent().deletingLastPathComponent()
    let model = try String(contentsOf: root.appending(path: "YuyuCode/App/AppModel.swift"), encoding: .utf8)
    let dismissStart = try #require(model.range(of: "func dismissSheetsInWindow()"))
    let dismissEnd = try #require(
      model[dismissStart.upperBound...].range(of: "private func clearSelectionAcrossWindows("))
    let dismissBody = model[dismissStart.lowerBound..<dismissEnd.lowerBound]
    #expect(dismissBody.contains("navigationTarget.attachedWindow"))
    #expect(dismissBody.contains(".activationState == .foregroundActive"))
    #expect(dismissBody.contains("root.presentedViewController != nil"))
    #expect(dismissBody.contains("root.dismiss(animated: true)"))

    let refs = try String(contentsOf: root.appending(path: "YuyuCode/Session/ThreadReferences.swift"), encoding: .utf8)
    let openStart = try #require(refs.range(of: "func open(_ url: URL) -> Bool"))
    let openEnd = try #require(refs[openStart.upperBound...].range(of: "// MARK: Putting references into a text"))
    let openBody = refs[openStart.lowerBound..<openEnd.lowerBound]
    #expect(openBody.components(separatedBy: "app.dismissSheetsInWindow()").count - 1 == 3)
    #expect(!refs.contains("private static func dismissSheets()"))
    #expect(!refs.contains("Self.dismissSheets()"))
  }

  @Test("FilteredHostNavigation prunes selections, paths, and host filter for filtered hosts and falls back to Home")
  func filteredHostNavigationPrunesSelectionPathsAndHostFilterAndFallsBackHome() {
    enum Tab: Hashable { case home, inbox, library, computers }
    struct Selection: Equatable {
      let hostId: String
      let sessionId: String
    }
    enum Route: Equatable {
      case session(String, String)
      case sessionPanel(String, String)
      case project(String, String)
      case host(String)
      case hostSettings(String)
      case settings
      case account

      var filteredHostId: String? {
        switch self {
        case .session(let hostId, _), .sessionPanel(let hostId, _),
          .project(let hostId, _), .hostSettings(let hostId):
          return hostId
        case .host, .settings, .account:
          return nil
        }
      }
    }

    func prune(
      selection: Selection? = nil,
      paths: [Tab: [Route]],
      section: Tab,
      hostFilter: String? = nil,
      filtered: Set<String>
    ) -> FilteredHostNavigation.Result<Selection, Route, Tab> {
      FilteredHostNavigation.prune(
        selection: selection,
        paths: paths,
        section: section,
        homeSection: .home,
        hostFilter: hostFilter,
        filteredHostIds: filtered,
        selectionHostId: { $0.hostId },
        routeHostId: { $0.filteredHostId }
      )
    }

    // Switching accounts drops a split selection and pushed panel for the filtered host, clears
    // its host filter, and returns section to Home.
    let splitCleared = prune(
      selection: Selection(hostId: "host-a", sessionId: "s1"),
      paths: [.home: [.sessionPanel("host-a", "files")]],
      section: .computers,
      hostFilter: "host-a",
      filtered: ["host-a"]
    )
    #expect(splitCleared.selection == nil)
    #expect(splitCleared.paths[.home] == [])
    #expect(splitCleared.section == .home)
    #expect(splitCleared.hostFilter == nil)
    #expect(splitCleared.changed)

    // Pushed host-scoped stack on a non-Home tab clears to empty and falls back to Home.
    let stackCleared = prune(
      paths: [.home: [.project("host-a", "/repo"), .session("host-a", "s1")]],
      section: .library,
      hostFilter: "host-b",
      filtered: ["host-a"]
    )
    #expect(stackCleared.paths[.home] == [])
    #expect(stackCleared.section == .home)
    #expect(stackCleared.hostFilter == "host-b")
    #expect(stackCleared.changed)

    // Account/settings pages and `.host(_)` stay intact while deeper filtered routes pop off.
    let accountPreserved = prune(
      paths: [.home: [.settings, .account]],
      section: .computers,
      hostFilter: "host-a",
      filtered: ["host-a"]
    )
    #expect(accountPreserved.paths[.home] == [.settings, .account])
    #expect(accountPreserved.section == .computers)
    #expect(accountPreserved.hostFilter == nil)
    #expect(accountPreserved.changed)

    let otherHostPreserved = prune(
      paths: [.home: [.host("host-a"), .hostSettings("host-a")]],
      section: .computers,
      filtered: ["host-a"]
    )
    #expect(otherHostPreserved.paths[.home] == [.host("host-a")])
    #expect(otherHostPreserved.section == .computers)
    #expect(otherHostPreserved.changed)

    // Visible hosts stay untouched; a filtered route pushed over a visible host trims only the suffix.
    let visibleKept = prune(
      selection: Selection(hostId: "host-b", sessionId: "s2"),
      paths: [.home: [.session("host-b", "s2"), .sessionPanel("host-a", "files")]],
      section: .inbox,
      hostFilter: "host-b",
      filtered: ["host-a"]
    )
    #expect(visibleKept.selection == Selection(hostId: "host-b", sessionId: "s2"))
    #expect(visibleKept.paths[.home] == [.session("host-b", "s2")])
    #expect(visibleKept.section == .inbox)
    #expect(visibleKept.hostFilter == "host-b")
    #expect(visibleKept.changed)

    // Empty filtered set is a no-op.
    let noop = prune(
      selection: Selection(hostId: "host-a", sessionId: "s1"),
      paths: [.home: [.session("host-a", "s1")]],
      section: .computers,
      hostFilter: "host-a",
      filtered: []
    )
    #expect(noop.selection == Selection(hostId: "host-a", sessionId: "s1"))
    #expect(noop.paths[.home] == [.session("host-a", "s1")])
    #expect(noop.section == .computers)
    #expect(noop.hostFilter == "host-a")
    #expect(!noop.changed)
  }

  @Test("Account-switch host filtering prunes local navigation across windows without touching drafts")
  func accountSwitchHostFilteringPrunesLocalNavigationWithoutTouchingDrafts() throws {
    let root = URL(fileURLWithPath: #filePath).resolvingSymlinksInPath()
      .deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
      .deletingLastPathComponent().deletingLastPathComponent()
    let model = try String(contentsOf: root.appending(path: "YuyuCode/App/AppModel.swift"), encoding: .utf8)

    let followStart = try #require(model.range(of: "private func followAccount()"))
    let pruneStart = try #require(model[followStart.upperBound...].range(of: "func pruneFilteredHostNavigation("))
    let followBody = model[followStart.lowerBound..<pruneStart.lowerBound]
    #expect(followBody.contains("if host.belongsElsewhere(signedIn: id)"))
    #expect(followBody.contains("filteredHostIds.insert(host.id)"))
    #expect(followBody.contains("pruneFilteredHostNavigation(for: filteredHostIds)"))

    let relayStart = try #require(model[pruneStart.upperBound...].range(of: "func setRelay("))
    let pruneBody = model[pruneStart.lowerBound..<relayStart.lowerBound]
    #expect(pruneBody.contains("for window in core.allModels"))
    #expect(pruneBody.contains("FilteredHostNavigation.prune("))
    #expect(pruneBody.contains("homeSection: .home"))
    #expect(pruneBody.contains("window._selection = result.selection"))
    #expect(pruneBody.contains("window._paths = result.paths"))
    #expect(pruneBody.contains("window._section = result.section"))
    #expect(pruneBody.contains("hostFilter = nextHostFilter"))
    #expect(!pruneBody.contains("draftStore"))
    #expect(!pruneBody.contains("genUiDrafts"))
    #expect(!pruneBody.contains("knownHosts"))

    let knownStart = try #require(model.range(of: "private func addKnownHosts()"))
    let knownEnd = try #require(model[knownStart.upperBound...].range(of: "func readKnownHosts()"))
    let knownBody = model[knownStart.lowerBound..<knownEnd.lowerBound]
    #expect(knownBody.contains("hosts.contains(where: { $0.id == id })"))
    #expect(!knownBody.contains("allHosts.contains(where: { $0.id == id })"))
    #expect(knownBody.contains("pruneFilteredHostNavigation(for: filteredHostIds)"))

    let hostModel = try String(contentsOf: root.appending(path: "YuyuCode/App/HostModel.swift"), encoding: .utf8)
    let closingStart = try #require(hostModel.range(of: "case .closing(let reason):"))
    let eventStart = try #require(hostModel[closingStart.upperBound...].range(of: "case .event(let json):"))
    let hostSlice = hostModel[closingStart.lowerBound..<eventStart.lowerBound]
    #expect(
      hostSlice.components(separatedBy: "app?.pruneFilteredHostNavigation(for: [id])").count - 1 == 2
    )

    let mainView = try String(contentsOf: root.appending(path: "YuyuCode/Main/MainView.swift"), encoding: .utf8)
    let routeStart = try #require(mainView.range(of: "var filteredHostId: String?"))
    let routeEnd = try #require(mainView[routeStart.upperBound...].range(of: "struct MainView: View"))
    let routeBody = mainView[routeStart.lowerBound..<routeEnd.lowerBound]
    #expect(!routeBody.contains("default:"))
    #expect(routeBody.contains("case .session(let ref)"))
    #expect(routeBody.contains("case .inboxDetail(let route):"))
    #expect(routeBody.contains("case .overviewDetail(let route):"))
    #expect(routeBody.contains(".host, .otherAccountHosts"))
  }

  private func makeArtifact(
    id: String,
    project: String,
    sessionId: String,
    updatedAt: Double,
    scratch: Bool = false,
    deletedAt: Double? = nil
  ) -> ArtifactSummary {
    ArtifactSummary(
      id: id,
      title: id,
      project: project,
      scratch: scratch,
      sessionId: sessionId,
      version: 1,
      pages: 1,
      size: 1024,
      updatedAt: updatedAt,
      deletedAt: deletedAt,
      editing: [],
      canvas: false,
      type: "document"
    )
  }

  @Test("DeletedSessionNavigation clears matching selections and pops pushed routes across windows")
  func deletedSessionNavigationPrunesDeletedSessionsOnly() {
    enum Tab: Hashable { case home, inbox, library }
    struct Ref: Hashable {
      let hostId: String
      let sessionId: String
    }
    enum Route: Equatable {
      case project(String)
      case session(Ref)
      case sessionPanel(Ref, String)
      case overviewSession(Ref)

      var sessionRef: Ref? {
        switch self {
        case .project: nil
        case .session(let ref), .sessionPanel(let ref, _), .overviewSession(let ref): ref
        }
      }
    }

    let target = Ref(hostId: "host-a", sessionId: "s-del")
    let child = Ref(hostId: "host-a", sessionId: "s-child")
    let other = Ref(hostId: "host-a", sessionId: "s-keep")
    let otherHostSameId = Ref(hostId: "host-b", sessionId: "s-del")
    let deleted: Set<Ref> = [target, child]

    // Split window showing deleted session + panel clears both.
    let splitWindow = DeletedSessionNavigation.prune(
      selection: target,
      paths: [Tab.home: [Route.sessionPanel(target, "files")]],
      deletedSessions: deleted,
      routeSession: { $0.sessionRef }
    )
    #expect(splitWindow.changed)
    #expect(splitWindow.selection == nil)
    #expect(splitWindow.paths[.home] == [])

    // Sibling window with pushed project -> deleted session -> panel pops back to project.
    let pushedWindow = DeletedSessionNavigation.prune(
      selection: other,
      paths: [
        Tab.library: [Route.project("/repo"), .session(child), .sessionPanel(child, "changes")],
        Tab.inbox: [Route.overviewSession(target)],
      ],
      deletedSessions: deleted,
      routeSession: { $0.sessionRef }
    )
    #expect(pushedWindow.changed)
    #expect(pushedWindow.selection == other)
    #expect(pushedWindow.paths[.library] == [.project("/repo")])
    #expect(pushedWindow.paths[.inbox] == [])

    // Window showing another session or same sessionId on another host stays untouched.
    let untouched = DeletedSessionNavigation.prune(
      selection: otherHostSameId,
      paths: [Tab.home: [Route.session(other), .sessionPanel(other, "files")]],
      deletedSessions: deleted,
      routeSession: { $0.sessionRef }
    )
    #expect(!untouched.changed)
    #expect(untouched.selection == otherHostSameId)
    #expect(untouched.paths[.home] == [.session(other), .sessionPanel(other, "files")])
  }

  @Test("HostModel prunes sibling windows only when session deletion succeeds")
  func hostModelPrunesWindowsOnlyOnConfirmedSessionDelete() throws {
    let root = URL(fileURLWithPath: #filePath).resolvingSymlinksInPath()
      .deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
      .deletingLastPathComponent().deletingLastPathComponent()
    let hostModel = try String(contentsOf: root.appending(path: "YuyuCode/App/HostModel.swift"), encoding: .utf8)
    let settleStart = try #require(hostModel.range(of: "func settleDeleteSession("))
    let settleEnd = try #require(hostModel[settleStart.upperBound...].range(of: "func holdDeleteTask("))
    let settleBody = hostModel[settleStart.lowerBound..<settleEnd.lowerBound]
    let prunesInsideDeletedBranch =
      settleBody.contains("if deleted {")
      && settleBody.contains("app?.pruneDeletedSessionNavigation(hostId: self.id, sessionIds: sessionIds)")
    #expect(prunesInsideDeletedBranch)

    let deleteStart = try #require(hostModel.range(of: "func delete(_ id: String)"))
    let deleteEnd = try #require(hostModel[deleteStart.upperBound...].range(of: "func holdDeleteSession("))
    let deleteBody = hostModel[deleteStart.lowerBound..<deleteEnd.lowerBound]
    let doesNotPruneOptimistically = !deleteBody.contains("pruneDeletedSessionNavigation")
    #expect(doesNotPruneOptimistically)

    let appModel = try String(contentsOf: root.appending(path: "YuyuCode/App/AppModel.swift"), encoding: .utf8)
    let pruneStart = try #require(appModel.range(of: "func pruneDeletedSessionNavigation("))
    let pruneEnd = try #require(appModel[pruneStart.upperBound...].range(of: "func setRelay("))
    let pruneBody = appModel[pruneStart.lowerBound..<pruneEnd.lowerBound]
    let iteratesAllWindows =
      pruneBody.contains("for window in core.allModels")
      && pruneBody.contains("DeletedSessionNavigation.prune(")
      && pruneBody.contains("window._selection = result.selection")
      && pruneBody.contains("window._paths = result.paths")
    #expect(iteratesAllWindows)
  }
}
