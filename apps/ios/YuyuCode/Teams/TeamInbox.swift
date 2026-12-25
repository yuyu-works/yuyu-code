import SwiftUI
import YuyuKit

/// The inbox's group for teams, over all others: the devices that wait for the user, and under Done what became of
/// those that did.
struct TeamInboxGroup: View {
  var isDone = false
  @Environment(AppModel.self) private var app

  var body: some View {
    let waiting = isDone ? [] : app.teams.waiting
    let handled = isDone ? app.teams.handled : []
    if !waiting.isEmpty || !handled.isEmpty {
      VStack(alignment: .leading, spacing: 8) {
        HStack(spacing: 7) {
          Text("Teams", tableName: "Yuyu")
            .font(Typography.scaled(15, .medium, relativeTo: .subheadline))
            .foregroundStyle(isDone ? Palette.ink3 : Palette.att)
          Text(waiting.count + handled.count, format: .number)
            .font(Typography.scaled(13.5, relativeTo: .footnote))
            .foregroundStyle(Palette.faint)
            .monospacedDigit()
        }
        .padding(.horizontal, 14)
        .accessibilityElement(children: .combine)
        .accessibilityAddTraits(.isHeader)

        VStack(spacing: 0) {
          ForEach(waiting) { request in
            let (team, device) = (request.team, request.device)
            let way = device.isMine ? yuyuText("Scan") : yuyuText("Check 3 groups of digits")
            if request.id != waiting.first?.id {
              Rectangle().fill(Palette.line).frame(height: 0.5).padding(.leading, 64)
            }
            TeamInboxRow(
              title: team.task(for: device), note: "\(team.title) · \(way)", at: device.askedAt, isDone: false
            ) {
              TeamDeviceMark(team: team, device: device, size: 30)
            } open: {
              app.approve(device, in: team.id)
            }
          }
          ForEach(handled) { request in
            let (team, device) = (request.team, request.device)
            if request.id != handled.first?.id {
              Rectangle().fill(Palette.line).frame(height: 0.5).padding(.leading, 64)
            }
            TeamInboxRow(
              title: team.outcome(of: device),
              note: device.by == nil ? team.title : "\(team.title) · \(team.title(of: device))", at: device.at,
              isDone: true
            ) {
              TeamDeviceMark(team: team, account: device.account, isMine: device.isMine, kind: device.kind, size: 30)
            } open: {
              app.open(.team(TeamRoute(team: team.id, page: .members)))
            }
          }
        }
        .background(Palette.card)
        .clipShape(RoundedRectangle(cornerRadius: 20, style: .continuous))
      }
      .padding(.top, 8)
    }
  }
}

private struct TeamInboxRow<Mark: View>: View {
  let title: String
  let note: String
  let at: Date
  let isDone: Bool
  @ViewBuilder var mark: Mark
  let open: () -> Void
  @Environment(\.dynamicTypeSize) private var textSize

  var body: some View {
    let isLarge = textSize.isAccessibilitySize
    Button(action: open) {
      HStack(alignment: .top, spacing: 12) {
        mark.opacity(isDone ? 0.6 : 1).padding(.top, 1)
        VStack(alignment: .leading, spacing: 3) {
          HStack(alignment: .firstTextBaseline, spacing: 8) {
            Text(verbatim: title)
              .font(Typography.scaled(16, isDone ? .regular : .medium, relativeTo: .body))
              .tracking(-0.16)
              .foregroundStyle(isDone ? Palette.ink2 : Palette.ink)
              .lineLimit(isLarge ? nil : 2)
            Spacer(minLength: 0)
            if !isLarge { time }
          }
          Text(verbatim: note)
            .font(Typography.scaled(13.5, relativeTo: .footnote))
            .foregroundStyle(Palette.ink3)
            .lineLimit(isLarge ? nil : 1)
          if isLarge { time }
        }
      }
      .padding(.leading, 22)
      .padding(.trailing, 20)
      .padding(.vertical, 10)
      .contentShape(Rectangle())
    }
    .buttonStyle(RowPressStyle())
  }

  private var time: some View {
    let at = at.timeIntervalSince1970 * 1000
    return Group {
      if isDone {
        Text(verbatim: RelativeTime.clock(at))
      } else {
        TimelineView(.periodic(from: .now, by: 30)) { Text(verbatim: RelativeTime.short(at, now: $0.date)) }
      }
    }
    .font(Typography.scaled(13, relativeTo: .footnote))
    .foregroundStyle(Palette.ink3)
    .monospacedDigit()
    .fixedSize()
  }
}
