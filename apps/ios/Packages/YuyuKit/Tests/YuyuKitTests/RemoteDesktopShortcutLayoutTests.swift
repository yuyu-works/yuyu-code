import CoreGraphics
import Testing

@testable import YuyuKit

@Suite struct RemoteDesktopShortcutLayoutTests {
  typealias Layout = RemoteDesktopControlLayout

  private func checkTargets(_ layout: Layout, in viewport: RemoteDesktopViewport = .init()) throws {
    let strip = try #require(layout.shortcuts)
    let screen = CGRect(origin: .zero, size: layout.size)
    let buttons = [layout.leftKey, layout.rightKey, layout.middleKey].map { Layout.area(around: $0) }
    let mouse = buttons + [layout.wheelHit]
    let targets = mouse + [strip, layout.toolbarContent, layout.latency]
    let cells = layout.form == .sideways ? layout.toolbarContent.height : layout.toolbarContent.width
    #expect(cells / 4 >= 44)
    for (index, target) in targets.enumerated() {
      #expect(screen.contains(target))
      #expect(target.width >= 44 && target.height >= 44)
      for other in targets.dropFirst(index + 1) {
        let overlap = target.intersection(other)
        #expect(overlap.width < 0.01 || overlap.height < 0.01)
      }
    }
    let picture = layout.picture(in: viewport)
    #expect(!strip.intersects(picture))
    #expect(!strip.intersects(layout.toolbar))
    if layout.form != .sideways, viewport.scale == 1 {
      for other in mouse + [layout.toolbar] {
        let overlap = other.intersection(picture)
        #expect(overlap.width < 0.01 || overlap.height < 0.01)
      }
    }
  }

  @Test func phoneUsesTheGapAboveTheToolbar() throws {
    let size = CGSize(width: 402, height: 874)
    let safe = Layout.Insets(top: 62, bottom: 34)
    let video = CGSize(width: 402, height: 261)
    let hidden = Layout(size: size, safe: safe, video: video, cutoutOnRight: false, showsLatency: true)
    let shown = Layout(
      size: size, safe: safe, video: video, cutoutOnRight: false, showsLatency: true, showsShortcuts: true)
    #expect(hidden.shortcuts == nil)
    #expect(shown.shortcuts == CGRect(x: 8, y: 722, width: 386, height: 44))
    #expect(shown.leftKey == CGPoint(x: 153, y: 664))
    #expect(shown.rightKey == CGPoint(x: 249, y: 664))
    #expect(hidden.leftKey.y - shown.leftKey.y == 52)
    #expect(hidden.rightKey.y - shown.rightKey.y == 52)
    #expect(hidden.middleKey == shown.middleKey && hidden.wheelHit == shown.wheelHit)
    #expect(hidden.picture(in: .init()) == shown.picture(in: .init()))
    #expect(hidden.toolbar == shown.toolbar && hidden.free.maxY == hidden.toolbar.minY)
    try checkTargets(shown)
  }

  @Test(arguments: [
    CGSize(width: 256, height: 544), CGSize(width: 256, height: 844), CGSize(width: 320, height: 568),
    CGSize(width: 375, height: 667), CGSize(width: 344, height: 882), CGSize(width: 390, height: 844),
  ])
  func compactPhoneAndFoldedWindowKeepFullHitAreas(_ size: CGSize) throws {
    for height: CGFloat in [44, 64, 80] {
      let layout = Layout(
        size: size, safe: .init(top: 20, bottom: 20), video: CGSize(width: 1920, height: 1200),
        cutoutOnRight: false, showsLatency: true, showsShortcuts: true, shortcutHeight: height)
      let strip = try #require(layout.shortcuts)
      #expect(layout.form == .upright)
      #expect(strip.height == height && strip.maxY == layout.toolbar.minY - 10)
      #expect(strip.minX == 8 && strip.maxX == size.width - 8)
      #expect(layout.picture(in: .init()).maxY <= strip.minY)
      try checkTargets(layout)
    }
  }

  @Test func sideColumnUsesOnlyTheClearLeftMargin() throws {
    let wide = Layout(
      size: CGSize(width: 874, height: 402), safe: .init(left: 59, bottom: 21, right: 59),
      video: CGSize(width: 619, height: 402), cutoutOnRight: false, showsLatency: true, showsShortcuts: true)
    let column = try #require(wide.shortcuts)
    #expect(wide.form == .sideways && column.width == 58)
    #expect(column.minX == 64 && column.height >= 318)
    #expect(column.maxY <= wide.size.height - wide.safe.bottom)
    try checkTargets(wide)
    let rotated = Layout(
      size: wide.size, safe: wide.safe, video: wide.video, cutoutOnRight: true, showsLatency: true,
      showsShortcuts: true)
    try checkTargets(rotated)

    func landscape(margin: CGFloat, enabled: Bool = true, zoom: Double = 1) -> Layout {
      // A centered picture moves left if its right margin cannot fit the toolbar.
      let width = 832 - max(76, margin) - margin
      return Layout(
        size: CGSize(width: 832, height: 400), safe: .init(),
        video: CGSize(width: width, height: 400), cutoutOnRight: false, showsLatency: true,
        showsShortcuts: enabled, viewport: .init(scale: zoom))
    }
    let short = landscape(margin: 65)
    let exact = landscape(margin: 66)
    #expect(short.picture(in: .init()).minX == 65)
    #expect(exact.picture(in: .init()).minX == 66)
    #expect(short.shortcuts == nil)
    #expect(exact.shortcuts?.width == 58)
    try checkTargets(exact)
    let original = landscape(margin: 56)
    #expect(original.video.width == 700 && original.picture(in: .init()).minX == 56)
    #expect(original.shortcuts == nil)
    #expect(landscape(margin: 66, enabled: false).shortcuts == nil)
    #expect(landscape(margin: 66, zoom: 1.1).shortcuts == nil)
    let zoomed = landscape(margin: 200, zoom: 1.2)
    try checkTargets(zoomed, in: .init(scale: 1.2))
    let se = Layout(
      size: CGSize(width: 667, height: 375), safe: .init(), video: CGSize(width: 1920, height: 1080),
      cutoutOnRight: false, showsLatency: true, showsShortcuts: true)
    #expect(se.shortcuts == nil)
  }

  @Test(arguments: [
    CGSize(width: 600, height: 660), CGSize(width: 744, height: 1133), CGSize(width: 1024, height: 768),
    CGSize(width: 1366, height: 1024),
  ])
  func tabletSharesTheBottomRowWithoutCoveringLatencyOrMouse(_ size: CGSize) throws {
    for height: CGFloat in [44, 80] {
      let layout = Layout(
        size: size, safe: .init(top: 24, bottom: 20), video: CGSize(width: 1024, height: 768),
        cutoutOnRight: false, showsLatency: true, showsShortcuts: true, shortcutHeight: height)
      let strip = try #require(layout.shortcuts)
      #expect(layout.form == .roomy && strip.height == height)
      #expect(strip.midY == layout.toolbar.midY && strip.maxX < layout.toolbar.minX)
      #expect(strip.maxY <= size.height - layout.safe.bottom)
      try checkTargets(layout)
    }
  }

  @Test(arguments: [false, true])
  func reopeningActionsAtTheSamePointNeverHitsTheKeyboard(latency: Bool) {
    for size in [
      CGSize(width: 874, height: 402), CGSize(width: 667, height: 320),
      CGSize(width: 620, height: 600), CGSize(width: 600, height: 820), CGSize(width: 600, height: 600),
      CGSize(width: 800, height: 820), CGSize(width: 640, height: 700), CGSize(width: 744, height: 1133),
    ] {
      func layout(panel: Bool, eligible: Bool = true) -> Layout {
        Layout(
          size: size, safe: .init(bottom: 14), video: CGSize(width: 1728, height: 1117), cutoutOnRight: false,
          showsLatency: latency, showsShortcuts: true, showsMouseKeys: true, panelOpen: panel, eligible: eligible)
      }
      let before = layout(panel: false)
      let during = layout(panel: true)
      for open in [true, false] {
        let waiting = layout(panel: open, eligible: false)
        #expect(waiting.toolbarContent == before.toolbarContent && waiting.toolbar == before.toolbar)
      }
      #expect(during.shortcuts == nil)
      #expect(before.toolbar == during.toolbar && before.toolbarContent == during.toolbarContent)
      // The toolbar reverses its four equal cells in the side column.
      let sideways = before.form == .sideways
      let bar = before.toolbarContent
      let tap = sideways
        ? CGPoint(x: bar.midX, y: bar.minY + bar.height / 8)
        : CGPoint(x: bar.maxX - bar.width / 8, y: bar.midY)
      let after = during.toolbarContent
      let actions = after.divided(
        atDistance: (sideways ? after.height : after.width) / 4, from: sideways ? .minYEdge : .maxXEdge).slice
      #expect(actions.contains(tap))
      #expect(!during.panel.contains(tap))
    }
  }

  @Test(arguments: [
    CGSize(width: 390, height: 844), CGSize(width: 844, height: 390), CGSize(width: 667, height: 375),
    CGSize(width: 640, height: 240), CGSize(width: 600, height: 600), CGSize(width: 640, height: 700),
    CGSize(width: 800, height: 820), CGSize(width: 1024, height: 768),
  ])
  func toolbarChangesWithTheSwitchInsideActionsAndStaysThere(_ size: CGSize) {
    let safe = Layout.Insets(bottom: 14)
    func layout(
      enabled: Bool, panel: Bool, latency: Bool = false, ready: Bool = false, height: CGFloat = 44
    ) -> Layout {
      Layout(
        size: size, safe: safe, video: ready ? CGSize(width: 1024, height: 768) : CGSize(width: 1920, height: 1080),
        cutoutOnRight: false, showsLatency: latency, showsShortcuts: enabled,
        shortcutHeight: height, panelOpen: panel, eligible: ready)
    }
    let off = layout(enabled: false, panel: true)
    let on = layout(enabled: true, panel: true)
    if on.form == .sideways && size.height > 240 {
      #expect(on.toolbarContent.minY == 52 && off.toolbarContent.minY == 0)
    }
    if on.form == .roomy && size.width <= 640 { #expect(on.toolbar.minX > off.toolbar.minX) }
    for ready in [false, true] {
      for latency in [false, true] {
        let disabled = layout(enabled: false, panel: true, latency: latency, ready: ready)
        let closed = layout(enabled: false, panel: false, latency: latency, ready: ready)
        #expect(disabled.toolbarContent == closed.toolbarContent && disabled.toolbar == closed.toolbar)
        for panel in [true, false] {
          for height: CGFloat in [44, 80] {
            let current = layout(enabled: true, panel: panel, latency: latency, ready: ready, height: height)
            #expect(current.toolbar == on.toolbar && current.toolbarContent == on.toolbarContent)
            #expect(current.latency.height == on.latency.height)
            if panel || !ready { #expect(current.shortcuts == nil) }
          }
        }
      }
    }
  }

  @Test func disabledShortcutsKeepTheOriginalLatencyAndReconnectTarget() {
    for size in [CGSize(width: 667, height: 375), CGSize(width: 320, height: 568), CGSize(width: 600, height: 820)] {
      let video = CGSize(width: 1920, height: 1080)
      let off = Layout(size: size, safe: .init(), video: video, cutoutOnRight: false, showsLatency: true)
      #expect(off.latencyRoom(in: .init(), mouseVisible: true) == off.latency)
      #expect(off.shortcuts == nil && off.free.maxY == (off.form == .sideways ? size.height : off.toolbar.minY))
      if off.form == .sideways {
        #expect(off.latency == CGRect(x: 603, y: 0, width: 64, height: 52))
        #expect(off.pictureUnderLatency(in: .init(), typing: false) == nil)
        #expect(off.pictureUnderLatency(in: .init(), typing: true) != nil)
        let on = Layout(
          size: size, safe: .init(), video: video, cutoutOnRight: false, showsLatency: true,
          showsShortcuts: true, eligible: false)
        #expect(on.latencyRoom(in: .init(), mouseVisible: true) == nil)
      } else {
        let picture = off.picture(in: .init())
        #expect(off.pictureUnderLatency(in: .init(), typing: false) == picture.offsetBy(dx: -4, dy: 0))
      }
    }
  }

  @Test(arguments: [226, 227, 228, 267, 268])
  func shortWindowsKeepTheRightButtonAndToolbarReachable(usable: Int) {
    for mouse in [false, true] {
      for latency in [false, true] {
        for enabled in [false, true] {
          let layout = Layout(
            size: CGSize(width: 640, height: CGFloat(usable + 14)), safe: .init(bottom: 14),
            video: CGSize(width: 1920, height: 1080), cutoutOnRight: false, showsLatency: latency,
            showsShortcuts: enabled, showsMouseKeys: mouse)
          let safe = CGRect(x: 0, y: 0, width: 640, height: CGFloat(usable))
          let right = Layout.area(around: layout.rightKey)
          #expect(safe.contains(right) && safe.contains(layout.wheelHit))
          #expect(!right.intersects(layout.wheelHit) && !right.intersects(layout.toolbar))
          if enabled {
            #expect(layout.toolbarContent.height >= 4 * 44)
            #expect(layout.shortcuts?.intersects(right) != true)
            if usable < 228 { #expect(layout.latencyRoom(in: .init(), mouseVisible: mouse) == nil) }
          } else {
            #expect(layout.shortcuts == nil && layout.toolbarContent.minY == (latency ? 52 : 0))
          }
        }
      }
    }
  }

  @Test func latencyHitAreaNeverTakesAPictureOrControlTap() throws {
    for (size, mouse) in [
      (CGSize(width: 320, height: 568), true), (CGSize(width: 360, height: 400), false),
      (CGSize(width: 800, height: 820), true), (CGSize(width: 874, height: 402), true),
      (CGSize(width: 667, height: 375), false),
    ] {
      for video in [CGSize(width: 1024, height: 768), CGSize(width: 1920, height: 1080)] {
        for viewport in [RemoteDesktopViewport(), .init(scale: 2), .init(scale: 2, panX: 120, panY: -180)] {
          let layout = Layout(
            size: size, safe: .init(bottom: 14), video: video, cutoutOnRight: false,
            showsLatency: true, showsShortcuts: true, viewport: viewport, showsMouseKeys: mouse)
          let picture = layout.picture(in: viewport)
          let room = layout.latencyRoom(in: viewport, mouseVisible: mouse)
          if picture.contains(CGPoint(x: 24, y: 22)) {
            #expect(room?.contains(CGPoint(x: 24, y: 22)) != true)
          }
          guard let room else { continue }
          #expect(room.width >= 44 && room.height >= 44)
          #expect(!picture.intersects(room))
          let overlap = layout.toolbarContent.intersection(room)
          #expect(overlap.width == 0 || overlap.height == 0)
          #expect(layout.shortcuts?.intersects(room) != true)
          if mouse {
            #expect(!layout.wheelHit.intersects(room))
            for point in [layout.leftKey, layout.rightKey, layout.middleKey] {
              #expect(!Layout.area(around: point).intersects(room))
            }
          }
        }
      }
    }
    let small = Layout(
      size: CGSize(width: 360, height: 400), safe: .init(bottom: 14), video: CGSize(width: 1024, height: 768),
      cutoutOnRight: false, showsLatency: true, showsShortcuts: true, showsMouseKeys: false)
    #expect(small.latencyRoom(in: .init(), mouseVisible: false) == nil)
    let phone = Layout(
      size: CGSize(width: 402, height: 874), safe: .init(top: 62, bottom: 34),
      video: CGSize(width: 1920, height: 1080), cutoutOnRight: false, showsLatency: true, showsShortcuts: true)
    let room = try #require(phone.latencyRoom(in: .init(), mouseVisible: false))
    #expect(room.width >= 212 && room.height >= 48)
    #expect(phone.latencyRoom(in: .init(), mouseVisible: false, keyboardTop: 310, cursorY: 1) == nil)
  }

  @Test(arguments: ["actions", "keyboard", "voice"], [true, false])
  func zoomedPictureStaysAtTheBottomAcrossOverlays(overlay: String, mouse: Bool) {
    let screens: [(CGSize, Layout.Insets)] = [
      (.init(width: 375, height: 667), .init()),
      (.init(width: 393, height: 852), .init(top: 59, bottom: 34)),
      (.init(width: 440, height: 956), .init(top: 62, bottom: 34)),
      (.init(width: 1024, height: 768), .init(top: 24, bottom: 20)),
    ]
    let input = RemoteDesktopShortcutInput(canControl: true, connection: .connected, foreground: true, session: nil)
    let video = RemoteDesktopViewport.Size(width: 1920, height: 1080)
    for (size, safe) in screens {
      let container = RemoteDesktopViewport.Size(width: size.width, height: size.height)
      for enabled in [true, false] {
        var viewport = RemoteDesktopViewport()
        func layout(open: Bool) -> Layout {
          let eligible = input.visible(
            typing: open && overlay == "keyboard", dictating: open && overlay == "voice", panelOpen: false)
          return Layout(
            size: size, safe: safe, video: CGSize(width: video.width, height: video.height), cutoutOnRight: false,
            showsLatency: true, showsShortcuts: enabled, viewport: viewport, showsMouseKeys: mouse,
            panelOpen: open && overlay == "actions", eligible: eligible)
        }
        let fit = layout(open: false)
        viewport.covers = fit.covers
        let picture = fit.picture(in: viewport)
        viewport.zoom(
          to: 3, anchor: .init(x: picture.midX, y: picture.midY), videoSize: video, containerSize: container)
        let before = layout(open: false)
        #expect(before.covers == fit.covers)
        viewport.covers = before.covers
        viewport.pan(dx: 0, dy: -10_000, videoSize: video, containerSize: container)
        let bottom = before.picture(in: viewport)
        if enabled && mouse && size.width == 375 { #expect(bottom.maxY == 429) }
        let during = layout(open: true)
        #expect(during.shortcuts == nil && during.covers == before.covers)
        viewport.covers = during.covers
        viewport.clampPan(videoSize: video, containerSize: container)
        #expect(during.picture(in: viewport) == bottom)
        let after = layout(open: false)
        viewport.covers = after.covers
        viewport.clampPan(videoSize: video, containerSize: container)
        #expect(after.covers == before.covers && after.picture(in: viewport) == bottom)
      }
    }
  }

  @Test func hiddenMouseDoesNotReserveSpaceAndZoomDoesNotCoverTheStrip() throws {
    let size = CGSize(width: 375, height: 667)
    func layout(_ zoom: Double, mouse: Bool) -> Layout {
      Layout(
        size: size, safe: .init(), video: CGSize(width: 1080, height: 1920), cutoutOnRight: false,
        showsLatency: true, showsShortcuts: true, viewport: .init(scale: zoom), showsMouseKeys: mouse)
    }
    let withMouse = layout(1, mouse: true)
    let withoutMouse = layout(1, mouse: false)
    #expect(withoutMouse.free.height > withMouse.free.height)
    let strip = try #require(withoutMouse.shortcuts)
    #expect(withoutMouse.picture(in: .init()).maxY <= strip.minY)
    #expect(layout(2, mouse: false).shortcuts == nil)
  }
}
