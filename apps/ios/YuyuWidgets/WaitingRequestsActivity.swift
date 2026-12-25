import ActivityKit
import YuyuKit
import SwiftUI
import WidgetKit

/// What needs the user, what finished and what failed, on the Lock Screen and in the Dynamic
/// Island. One at a time over all computers, started by the app or by a host's push.
struct WaitingRequestsActivity: Widget {
  var body: some WidgetConfiguration {
    ActivityConfiguration(for: WaitingRequestsAttributes.self) { context in
      let locale = ShownLanguage.syncFromAppGroup()
      let shown = LiveShown(context.state, isStale: context.isStale)
      LiveCard(shown: shown)
        .padding(.horizontal, 16)
        .padding(.vertical, 13)
        .liveSurface(locale)
        .activityBackgroundTint(LiveGround.color)
        .activitySystemActionForegroundColor(.white)
        .widgetURL(shown.url)
    } dynamicIsland: { context in
      let locale = ShownLanguage.syncFromAppGroup()
      let shown = LiveShown(context.state, isStale: context.isStale)
      return DynamicIsland {
        DynamicIslandExpandedRegion(.leading) {
          IslandCorner(shown: shown, trailing: false).liveSurface(locale).padding(.leading, IslandRoom.side)
        }
        DynamicIslandExpandedRegion(.trailing) {
          IslandCorner(shown: shown, trailing: true).liveSurface(locale).padding(.trailing, IslandRoom.side)
        }
        DynamicIslandExpandedRegion(.bottom) {
          IslandBody(shown: shown).liveSurface(locale)
            .padding(.horizontal, IslandRoom.side).padding(.bottom, IslandRoom.bottom)
        }
      } compactLeading: {
        IslandWho(shown: shown).closedIsland(locale)
      } compactTrailing: {
        IslandHow(shown: shown, counts: true).closedIsland(locale)
      } minimal: {
        IslandMinimal(shown: shown).closedIsland(locale)
      }
      .widgetURL(shown.url)
    }
  }
}

/// A Bot, a project or a session the user follows.
struct FollowActivity: Widget {
  var body: some WidgetConfiguration {
    ActivityConfiguration(for: FollowAttributes.self) { context in
      let locale = ShownLanguage.syncFromAppGroup()
      let state = context.isStale ? context.state.gone : context.state
      FollowCard(what: context.attributes, state: state)
        .padding(.horizontal, 16)
        .padding(.vertical, 13)
        .liveSurface(locale)
        .activityBackgroundTint(LiveGround.color)
        .activitySystemActionForegroundColor(.white)
        .widgetURL(context.attributes.url)
    } dynamicIsland: { context in
      let locale = ShownLanguage.syncFromAppGroup()
      let what = context.attributes
      let state = context.isStale ? context.state.gone : context.state
      return DynamicIsland {
        DynamicIslandExpandedRegion(.leading) {
          HStack(spacing: 7) {
            FollowWho(what: what, state: state, size: 21)
            Text(verbatim: title(what)).font(.system(size: 14, weight: .semibold)).lineLimit(1)
          }
          .frame(height: 28)
          .liveSurface(locale)
          .padding(.leading, IslandRoom.side)
        }
        DynamicIslandExpandedRegion(.trailing) {
          Group {
            if state.phase == .working, state.count > 1 {
              Text("\(state.count) working").font(.system(size: 14, weight: .semibold))
            } else if state.phase == .working {
              LiveClock(since: state.since, size: 13)
            } else {
              FollowHow(state: state)
            }
          }
          .frame(height: 28)
          .liveSurface(locale)
          .padding(.trailing, IslandRoom.side)
        }
        DynamicIslandExpandedRegion(.bottom) {
          FollowIslandBody(what: what, state: state).liveSurface(locale)
            .padding(.horizontal, IslandRoom.side).padding(.bottom, IslandRoom.bottom)
        }
      } compactLeading: {
        FollowWho(what: what, state: state).closedIsland(locale)
      } compactTrailing: {
        FollowHow(state: state, isSession: what.isSession).closedIsland(locale)
      } minimal: {
        FollowMinimal(what: what, state: state).closedIsland(locale)
      }
      .widgetURL(what.url)
    }
  }

  private func title(_ what: FollowAttributes) -> String {
    switch what.subject {
    case .session, .task: what.agentId.map(LiveNames.agent) ?? YuyuBrand.shownName
    default: what.name
    }
  }
}

enum LiveGround {
  static let color = Color(red: 18 / 255, green: 19 / 255, blue: 25 / 255).opacity(0.78)
}

extension FollowState {
  /// The app has not said anything for too long.
  var gone: FollowState {
    guard phase == .working || phase == .needsYou || phase == .background else { return self }
    var state = self
    state.phase = .quiet
    state.lines = []
    return state
  }
}

extension View {
  /// The Lock Screen's cards and the island are dark in both modes.
  fileprivate func liveSurface(_ locale: Locale) -> some View {
    environment(\.faces, .open()).environment(\.colorScheme, .dark).environment(\.locale, locale)
  }

  /// The closed island is small and always in sight, so what works in it moves as the user picked.
  fileprivate func closedIsland(_ locale: Locale) -> some View {
    liveSurface(locale).environment(
      \.islandMotion, AppGroup.container.flatMap { AppGroupFile.islandMotion(in: $0).read() } ?? .standard)
  }
}
