import SwiftUI
import UIKit
import YuyuKit

// The pages on which the user lets a device into a team: the scanner, what the device is, the digits that it shows,
// and what came of it.

struct TeamApprovalPages: View {
  @Bindable var approval: TeamApproval
  let go: (TeamFlow?) -> Void
  @Environment(AppModel.self) private var app
  @Environment(\.scenePhase) private var phase

  var body: some View {
    let team = approval.detail
    ZStack {
      Palette.app.ignoresSafeArea()
      switch approval.page {
      case .scan: if let team { TeamScanner(approval: approval, team: team, close: later) }
      case .lookup: lookup
      case .device:
        if let team, let device = approval.device { page(of: device, in: team) }
      case .over(let outcome):
        TeamApprovalEnd(approval: approval, team: team, outcome: outcome, go: go)
      }
    }
    .task(id: phase == .active) { if phase == .active { await approval.follow() } }
    .onDisappear { approval.close() }
    .onChange(of: approval.isGone, initial: true) { if approval.isGone { approval.settle() } }
    .onChange(of: approval.check == .over, initial: true) { if approval.check == .over { approval.timedOut() } }
    .onChange(of: isOut(of: team)) { if isOut(of: team) { later() } }
  }

  private func later() { go(nil) }

  /// Whether there is nothing more to do here, since this phone is out of the team.
  private func isOut(of team: TeamDetail?) -> Bool {
    if case .device = approval.page { team == nil || team?.ending != nil } else { false }
  }

  private var lookup: some View {
    TeamStep(
      reach: .connecting, title: yuyuText("Looking up this device…"),
      note: approval.holdup.map { note($0) }
    ) {
      if approval.holdup == .signInNeeded { TeamSignInButton() }
      SteadyButton(title: String(localized: "Not now"), action: later)
    }
  }

  private func note(_ holdup: TeamObstacle) -> String {
    holdup.note(
      server: app.activeInstance.nameInText,
      whileUpdating: yuyuText("The team’s keys are updating. Approval continues when that’s done."),
      hosted: app.activeInstance.isOfficial)
  }

  @ViewBuilder private func page(of device: TeamWaitingDevice, in team: TeamDetail) -> some View {
    let page = TeamDevicePageWords(team: team, device: device)
    // Why nothing can be done now, whoever asks.
    let stop =
      team.pause != nil
      ? yuyuText("Team actions are paused for safety")
      : team.isRestoring
        ? TeamObstacle.restoring.trouble(in: team.title, hosted: app.activeInstance.isOfficial).title : nil
    let holdup = approval.holdup == .signInNeeded ? nil : approval.holdup.map { note($0) }
    if approval.holdup == .signInNeeded || team.reach == .signInNeeded {
      TeamStep(reach: .cut, other: .serverStack, title: app.words(for: .expired).title) {
        TeamSignInButton()
        SteadyButton(title: String(localized: "Not now"), action: later)
      }
    } else if !approval.isByCode, team.needsLead(device), approval.check == nil {
      TeamApprovalEnd(approval: approval, team: team, outcome: .needsLead(by: device.inviter), go: go)
    } else if case .started(let until) = approval.check, !approval.isByCode {
      TeamCountdown(until: until ?? device.expiresAt) { now in
        TeamStep(
          reach: .connecting, other: device.kind.icon, title: page.waitTitle,
          text: page.waitText(until.map { $0.minutesLeft(from: now) }),
          note: holdup ?? stop ?? (team.reach == .unreached ? note(.unreached) : nil)
        ) {
          SteadyButton(title: String(localized: "Not now"), action: later)
        }
      }
    } else if case .ready(let digits, let until) = approval.check, !approval.isByCode {
      TeamFillPage(
        approval: approval, words: page, digits: digits, until: until,
        note: holdup ?? stop ?? (team.reach == .unreached ? note(.unreached) : nil), isStopped: stop != nil,
        later: later)
    } else {
      let isCode = approval.isByCode
      TeamStep(
        reach: .asking, other: device.kind.icon, title: page.title, text: isCode ? page.codeText : page.digitsText,
        note: holdup ?? stop
          ?? (device.isMine ? nil : yuyuText("Start once you’re on the call. You’ll have 10 minutes.")),
        isAsking: approval.isAsking, back: later
      ) {
        TeamFacts(facts: page.facts(isCode: isCode))
        ForEach(isCode ? [] : page.remarks, id: \.self) { PairingNote(text: Text(verbatim: $0)) }
      } actions: {
        SteadyButton(
          title: !isCode
            ? yuyuText("Start security check")
            : approval.isBusy
              ? yuyuText("Approving…")
              : approval.holdup == .overtaken ? yuyuText("Try again") : yuyuText("Approve"), kind: .primary
        ) {
          Task { if isCode { await approval.approve() } else { await approval.start() } }
        }
        .disabled(approval.isBusy || stop != nil)
        SteadyButton(title: device.isMine ? yuyuText("Not mine") : String(localized: "Decline")) {
          Task { if await approval.decline(), !device.isMine { later() } }
        }
        .disabled(approval.isBusy)
      }
    }
  }
}

/// How the pages speak of a device that asked to be let in.
struct TeamDevicePageWords {
  let team: TeamDetail
  let device: TeamWaitingDevice

  /// Whoever has no name here is called by what they are.
  var name: String { team.name(of: device.account) ?? yuyuText("the new member") }
  private var isComputer: Bool { device.kind == .computer }
  /// "the new computer".
  var newDevice: String { isComputer ? yuyuText("the new computer") : yuyuText("the new phone") }

  var title: String {
    switch (device.isMine, isComputer) {
    case (true, true): yuyuText("team.approve.title.computer")
    case (true, false): yuyuText("team.approve.title.phone")
    case (false, true): yuyuText("team.approve.title.theirComputer \(name)")
    case (false, false): yuyuText("team.approve.title.theirPhone \(name)")
    }
  }

  var codeText: String { yuyuText("It joins \(team.title) as you and sees the projects you can see.") }

  var digitsText: String {
    device.isMine
      ? yuyuText(
        "Once approved, it joins \(team.title) as you. First check 3 groups of digits, with both devices in front of you."
      )
      : yuyuText(
        "Once approved, it can open what’s in \(team.title). First check 3 groups of digits with \(name), on a call or in person."
      )
  }

  func facts(isCode: Bool) -> [TeamFact] {
    var facts = [TeamFact(String(localized: "Kind"), device.kind.name)]
    if device.isMine {
      let name = team.name(of: device.account)
      let you = String(localized: "You")
      facts.append(
        TeamFact(String(localized: "Account"), name.map { yuyuText("team.person.role \($0) \(you)") } ?? you))
    } else {
      if let way = device.invite?.words { facts.append(TeamFact(yuyuText("Joined with"), way)) }
      if let id = device.project {
        let project = team.projects.first { $0.id == id }
        facts.append(TeamFact(yuyuText("team.fact.project"), project?.title ?? String(localized: "Project")))
      }
    }
    facts.append(TeamFact(yuyuText("Requested"), device.askedAt.teamMoment))
    facts.append(
      TeamFact(
        yuyuText("Device fingerprint"), fingerprint: device.fingerprint,
        note: isCode ? yuyuText("The same fingerprint is next to the code on the new device.") : nil))
    return facts
  }

  /// What else there is to know before digits are compared with somebody.
  var remarks: [String] {
    guard !device.isMine else { return [] }
    var remarks: [String] = []
    if device.isReturning {
      remarks.append(
        yuyuText("All of \(name)’s earlier devices were revoked. Make sure it’s really them before you check."))
    }
    if device.invite == .app {
      remarks.append(
        yuyuText("It’s quickest on the computer that sent the invite. Here you’ll check 3 groups of digits."))
    }
    return remarks
  }

  // MARK: Comparing digits

  var waitTitle: String {
    guard device.isMine else { return yuyuText("Waiting for \(name)’s code…") }
    return isComputer ? yuyuText("team.check.waiting.computer") : yuyuText("team.check.waiting.phone")
  }

  func waitText(_ left: String?) -> String {
    let text =
      device.isMine
      ? yuyuText("On \(newDevice), open \(team.title) and choose Show 3-group security code.")
      : yuyuText("Ask them to open \(team.title) and tap Show 3-group security code.")
    return left.map { yuyuText("team.check.left \(text) \($0)") } ?? text
  }

  var fillTitle: String {
    device.isMine ? yuyuText("Enter what \(newDevice) shows") : yuyuText("Type what \(name) reads out")
  }

  var fillText: String {
    device.isMine
      ? yuyuText("Enter the 3 groups in order. You can’t skip this.")
      : yuyuText("Ask them to read the 3 groups in order. You can’t skip this.")
  }

  func wrongText(_ group: Int) -> String {
    device.isMine
      ? yuyuText("Group \(group) doesn’t match. Look at \(newDevice) again, in case you mistyped it.")
      : yuyuText("Group \(group) doesn’t match. Ask them to read it again, in case you misheard.")
  }

  /// "Approve Tang Tang’s phone". A name that would not fit is in the title anyway.
  var approveTitle: String {
    if device.isMine || name.count > 24 {
      return isComputer ? yuyuText("Approve this computer") : yuyuText("Approve this phone")
    }
    return isComputer ? yuyuText("Approve \(name)’s computer") : yuyuText("Approve \(name)’s phone")
  }

  // MARK: What came of it

  func approvedText(isCode: Bool) -> String {
    switch (device.isMine, isComputer) {
    case (true, true) where isCode:
      yuyuText("Your new computer can open \(team.title). Older content fills in over time.")
    case (true, false) where isCode:
      yuyuText("Your new phone can open \(team.title). Older content fills in over time.")
    case (true, _): yuyuText("Now choose “They match” on \(newDevice). Then it can open \(team.title).")
    case (false, true):
      yuyuText(
        "Tell \(name) the numbers match, so they can tap “They match”. After that, their computer can open \(team.title)."
      )
    case (false, false):
      yuyuText(
        "Tell \(name) the numbers match, so they can tap “They match”. After that, their phone can open \(team.title)."
      )
    }
  }

  var mismatchText: String {
    switch (device.isMine, isComputer) {
    case (true, true):
      yuyuText(
        "That computer got nothing. Choose “They don’t match” on it, then request again and check once more. If they still don’t match, tell your company’s IT."
      )
    case (true, false):
      yuyuText(
        "That phone got nothing. Choose “They don’t match” on it, then request again and check once more. If they still don’t match, tell your company’s IT."
      )
    case (false, true):
      yuyuText(
        "That computer got nothing. Ask \(name) to tap “They don’t match”, then request again and check once more. If they still don’t match, tell your company’s IT."
      )
    case (false, false):
      yuyuText(
        "That phone got nothing. Ask \(name) to tap “They don’t match”, then request again and check once more. If they still don’t match, tell your company’s IT."
      )
    }
  }

  var lateText: String {
    device.isMine
      ? yuyuText(
        "It wasn’t finished within 10 minutes, so it no longer counts. Choose Request again on \(newDevice) and start over."
      )
      : yuyuText(
        "It wasn’t finished within 10 minutes, so it no longer counts. Ask \(name) to request again, and start once you’re on the call."
      )
  }
}

extension TeamWaitingDevice.Invite {
  var words: String {
    switch self {
    case .app: yuyuText("Invite link in the app")
    case .web: yuyuText("Web link")
    case .open: yuyuText("Open invite")
    }
  }
}

extension Date {
  /// "Today 9:31", or "Dec 18, 9:31".
  var teamMoment: String {
    let time = formatted(date: .omitted, time: .shortened)
    return Calendar.current.isDateInToday(self)
      ? "\(String(localized: "Today")) \(time)" : "\(teamDay) \(time)"
  }
}

// MARK: - The camera

/// The scanner for the code that a new device of the user's own shows, with the digits as the other way.
private struct TeamScanner: View {
  let approval: TeamApproval
  let team: TeamDetail
  let close: () -> Void
  @Environment(\.openURL) private var openURL

  var body: some View {
    ScannerPage(scans: approval.scans, found: { approval.read($0) }, close: close) { camera in
      Text("Scan the code on your new device", tableName: "Yuyu")
        .font(.title3.weight(.bold))
        .multilineTextAlignment(.center)
        .accessibilityAddTraits(.isHeader)
      Text(verbatim: text(camera))
        .font(.subheadline)
        .foregroundStyle(.white.opacity(0.75))
        .multilineTextAlignment(.center)
    } bottom: { camera in
      if camera == .denied, let settings = URL(string: UIApplication.openSettingsURLString) {
        Button(yuyuText("team.scan.settings")) { openURL(settings) }.scannerButton()
      }
      digits
    }
  }

  private func text(_ camera: CameraAccess) -> String {
    switch camera {
    case .denied: yuyuText("No camera access. You can use a security code instead.")
    case .unsupported: yuyuText("This device can’t scan codes. You can use a security code instead.")
    case .checking, .ready: yuyuText("Open \(team.title) there and request approval to show it.")
    }
  }

  /// For the device that the pages were opened for, or for one of those that wait.
  @ViewBuilder private var digits: some View {
    let waiting = approval.device.map { [$0] } ?? team.waiting.filter(\.isMine)
    let title = yuyuText("Use a security code instead")
    if waiting.count == 1 {
      Button(title) { approval.compareDigits(with: waiting[0]) }.scannerButton()
    } else if !waiting.isEmpty {
      Menu(title) {
        ForEach(waiting) { device in
          Button {
            approval.compareDigits(with: device)
          } label: {
            Text(verbatim: device.kind.name)
            Text(verbatim: device.fingerprint.fingerprintStart)
          }
        }
      }
      .scannerButton()
    }
  }
}

extension View {
  fileprivate func scannerButton() -> some View {
    buttonStyle(.bordered).buttonBorderShape(.capsule).controlSize(.large)
  }
}

// MARK: - Filling in the digits

/// Three boxes for the digits that the other device shows, with the number pad open all the time.
private struct TeamFillPage: View {
  @Bindable var approval: TeamApproval
  let words: TeamDevicePageWords
  let digits: TeamExpectedDigits
  let until: Date
  let note: String?
  /// The team can only be read for now.
  let isStopped: Bool
  let later: () -> Void
  @Environment(\.accessibilityReduceMotion) private var reduceMotion
  /// It changes as the keyboard opens and closes.
  @State private var height: CGFloat = 0

  var body: some View {
    let right = approval.entry.matching(digits)
    ScrollViewReader { page in
      TeamCountdown(until: until) { now in
        TeamStep(
          reach: nil, title: words.fillTitle, text: words.fillText, note: note, isAsking: approval.isAsking,
          back: later
        ) {
          TeamDigitBoxes(entry: $approval.entry, digits: digits) {
            VStack(spacing: 4) { remarks(right: right, now: now) }.id(TeamStepPart.remarks)
          }
        } actions: {
          SteadyButton(
            title: approval.isBusy
              ? yuyuText("Approving…") : approval.holdup == .overtaken ? yuyuText("Try again") : words.approveTitle,
            kind: .primary
          ) {
            Task { await approval.approve() }
          }
          .disabled(right < 3 || approval.isBusy || isStopped)
          SteadyTextButton(title: yuyuText("They really don’t match")) { approval.stop() }.disabled(approval.isBusy)
        }
      }
      // Where the page scrolls, what is said about a group stays in sight, and in the end the buttons do.
      .onChange(of: approval.entry) { follow(page, right) }
      .onChange(of: height) { follow(page, right) }
    }
    .onGeometryChange(for: CGFloat.self) {
      $0.size.height
    } action: {
      height = $0
    }
    .sensoryFeedback(trigger: right) { $1 > $0 ? .impact(weight: .light) : nil }
  }

  private func follow(_ page: ScrollViewProxy, _ right: Int) {
    withAnimation(reduceMotion ? nil : .easeOut(duration: 0.2)) {
      page.scrollTo(TeamStepPart.remarks, anchor: .bottom)
      if right == 3 { page.scrollTo(TeamStepPart.buttons, anchor: .bottom) }
    }
  }

  @ViewBuilder private func remarks(right: Int, now: Date) -> some View {
    // From "2 minutes left" on.
    let isLate = until.timeIntervalSince(now) <= 120
    if right == 3 {
      TeamStepNote(text: yuyuText("All 3 groups match"), isNews: true)
    } else if approval.entry.groups[right].count == TeamDigitEntry.length {
      TeamStepNote(text: words.wrongText(right + 1), ink: Palette.danger)
    } else if !isLate {
      TeamStepNote(text: yuyuText("A match moves you to the next group."))
    }
    // It takes the place of what helps along, and stands under what has to be said.
    if isLate { TeamStepNote(text: until.timeLeft(from: now), isAnnounced: false) }
  }
}

private struct TeamDigitBoxes<Remarks: View>: View {
  @Binding var entry: TeamDigitEntry
  let digits: TeamExpectedDigits
  /// What is said about the group at hand.
  @ViewBuilder let remarks: Remarks
  @Environment(\.dynamicTypeSize) private var textSize
  @Environment(\.isShortPage) private var isShort

  private enum Look { case right, wrong, active, later }

  var body: some View {
    let isLarge = textSize.isAccessibilitySize
    let layout = isLarge ? AnyLayout(VStackLayout(spacing: 14)) : AnyLayout(HStackLayout(spacing: 10))
    let right = entry.matching(digits)
    VStack(spacing: 12) {
      layout {
        ForEach(entry.groups.indices, id: \.self) { index in
          let group = entry.groups[index]
          box(
            index, group,
            look: index < right
              ? .right : index > right ? .later : group.count == TeamDigitEntry.length ? .wrong : .active)
          // The boxes fill the page in the largest type, and under all of them it would be out of sight.
          if isLarge, index == min(right, 2) { remarks }
        }
      }
      if !isLarge { remarks }
    }
  }

  private func box(_ index: Int, _ group: String, look: Look) -> some View {
    let name = yuyuText("Group \(index + 1)")
    let shape = RoundedRectangle(cornerRadius: 14, style: .continuous)
    let (ground, edge, ink): (Color, Color, Color) =
      switch look {
      case .right: (Palette.successTint, Palette.success, Palette.success)
      case .wrong: (Palette.dangerTint, Palette.danger, Palette.danger)
      case .active: (Palette.card, Palette.control, Palette.ink)
      case .later: (Palette.subtle, .clear, Palette.ink)
      }
    return VStack(spacing: 6) {
      Text(verbatim: name).font(Typography.facts).foregroundStyle(Palette.ink3).accessibilityHidden(true)
      TeamDigitField(
        text: group, name: name, isActive: entry.active == index, ink: ink, begin: { entry.go(to: index, digits) },
        type: { entry.type($0, digits) }, delete: { entry.delete() }
      )
      .frame(maxWidth: .infinity, minHeight: isShort ? 48 : 56)
      .padding(.horizontal, 6)
      .background(ground, in: shape)
      .overlay(shape.strokeBorder(edge, lineWidth: look == .active ? 2 : 1.5))
      .overlay(alignment: .topTrailing) {
        if look == .right || look == .wrong {
          Image(icon: look == .right ? .check : .close)
            .font(.system(size: 11, weight: .bold))
            .foregroundStyle(.white)
            .frame(width: 20, height: 20)
            .background(look == .right ? Palette.ok : Palette.dangerStrong, in: Circle())
            .offset(x: 6, y: -6)
            .transition(.opacity)
            .accessibilityHidden(true)
        }
      }
      .animation(.easeOut(duration: 0.15), value: look)
    }
    .disabled(look == .later)
  }
}

/// One group. What is typed goes to the entry, and the field shows what that made of it.
private struct TeamDigitField: UIViewRepresentable {
  let text: String
  let name: String
  let isActive: Bool
  let ink: Color
  let begin: () -> Void
  let type: (String) -> Void
  let delete: () -> Void

  func makeCoordinator() -> Coordinator { Coordinator(self) }

  func makeUIView(context: Context) -> Field {
    let field = Field()
    field.delegate = context.coordinator
    field.keyboardType = .numberPad
    field.textAlignment = .center
    field.adjustsFontSizeToFitWidth = true
    field.minimumFontSize = 14
    field.setContentCompressionResistancePriority(.defaultLow, for: .horizontal)
    return field
  }

  func updateUIView(_ field: Field, context: Context) {
    context.coordinator.shown = self
    if field.text != text { field.text = text }
    field.font = Typography.scale(.monospacedSystemFont(ofSize: 22, weight: .medium), like: .title3)
    field.textColor = UIColor(ink)
    field.tintColor = UIColor(Palette.control)
    field.isEnabled = context.environment.isEnabled
    field.accessibilityLabel = name
    field.accessibilityAttributedValue = NSAttributedString(
      string: text, attributes: [.accessibilitySpeechSpellOut: true])
    field.isActive = isActive
  }

  final class Coordinator: NSObject, UITextFieldDelegate {
    var shown: TeamDigitField

    init(_ shown: TeamDigitField) { self.shown = shown }

    func textFieldDidBeginEditing(_ field: UITextField) { if !shown.isActive { shown.begin() } }

    func textField(
      _ field: UITextField, shouldChangeCharactersIn range: NSRange, replacementString text: String
    ) -> Bool {
      if text.isEmpty { for _ in 0..<range.length { shown.delete() } } else { shown.type(text) }
      return false
    }
  }

  /// Takes the keyboard when it is this group's turn, from the first moment on that it can.
  final class Field: UITextField {
    var isActive = false {
      didSet { if isActive { takeKeyboard() } }
    }

    override func didMoveToWindow() {
      super.didMoveToWindow()
      takeKeyboard()
    }

    private func takeKeyboard() {
      guard isActive, window != nil, !isFirstResponder else { return }
      // Not while SwiftUI is still at it.
      Task { [weak self] in
        guard let self, isActive, isEnabled else { return }
        becomeFirstResponder()
      }
    }
  }
}

// MARK: - What came of it

private struct TeamApprovalEnd: View {
  let approval: TeamApproval
  let team: TeamDetail?
  let outcome: TeamApproval.Outcome
  let go: (TeamFlow?) -> Void
  @Environment(AppModel.self) private var app
  /// The user has read that it is done, and is asked about the phone that it took the place of.
  @State private var oldPhone: TeamOwnDevice?

  private var title: String { team?.title ?? yuyuText("the team") }
  private var kind: TeamDeviceKind { approval.device?.kind ?? .phone }

  var body: some View {
    if let team, let oldPhone {
      TeamOldPhonePage(team: team, phone: oldPhone) { go(nil) }
    } else {
      page
    }
  }

  @ViewBuilder private var page: some View {
    let words = team.flatMap { team in approval.device.map { TeamDevicePageWords(team: team, device: $0) } }
    switch outcome {
    case .approved:
      let phone = approval.oldPhone
      TeamStep(
        reach: .joined, other: kind.icon, title: yuyuText("Approved"),
        text: words?.approvedText(isCode: approval.isByCode)
      ) {
        done(kind: .primary) { if let phone { oldPhone = phone } else { go(nil) } }
        if phone == nil, let team, let next = approval.next {
          SteadyButton(title: yuyuText("team.approve.next")) {
            go(.approve(TeamApproval(next, in: team.id, teams: app.teams)))
          }
        }
      }
    case .approvedCode: end(.joined, yuyuText("Approved")) { done(kind: .primary) { go(nil) } }
    case .notMine:
      end(
        .cut, yuyuText("Not approved"),
        app.activeInstance.isOfficial
          ? HostedTeamWords.notMine
          : yuyuText(
            "Someone used your company account to add a device. Change your company password, then tell your IT.")
      ) { gotIt }
    case .mismatch:
      end(
        .cut, yuyuText("The numbers don’t match. Not approved."),
        app.activeInstance.isOfficial ? HostedTeamWords.mismatch : words?.mismatchText
      ) {
        done(kind: .primary) { go(nil) }
      }
    case .timedOut:
      end(.late, yuyuText("This check timed out"), words?.lateText) {
        if let words, !words.device.isMine {
          TeamRemindButton(
            name: words.name,
            message: yuyuText("The check timed out. Open \(title) in Yuyu Code, tap Request again, then let me know.")
          ) {}
          done { go(nil) }
        } else {
          done(kind: .primary) { go(nil) }
        }
      }
    case .approvedAlready(let by):
      end(.joined, already(by)) { done(kind: .primary) { go(nil) } }
    case .askedAgain(let device):
      end(
        .asking, askedAgain(device),
        yuyuText("The earlier request no longer counts. Check the new one from the start.")
      ) {
        SteadyButton(title: yuyuText("Open new request"), kind: .primary) {
          go(.approve(TeamApproval(device, in: team?.id ?? "", teams: app.teams)))
        }
        SteadyButton(title: String(localized: "Not now")) { go(nil) }
      }
    case .gone:
      end(.cut, yuyuText("This request is gone"), yuyuText("It was withdrawn, or it expired.")) {
        done(kind: .primary) { go(nil) }
      }
    case .notAllowed:
      end(
        .cut, yuyuText("You can’t approve devices any more"), yuyuText("Ask the team owner or another admin.")
      ) { gotIt }
    case .needsLead(let by): end(.asking, needsLead(by)) { gotIt }
    case .checkedElsewhere(let by): end(.asking, checkedElsewhere(by)) { gotIt }
    case .checkStarted:
      end(
        .cut, yuyuText("Its code no longer works"),
        yuyuText(
          "This request is already being checked with a security code. Finish that check, or request again on the new device."
        )
      ) { gotIt }
    case .answeredCode:
      end(
        .cut, yuyuText("This phone can’t check a code with it any more"),
        yuyuText("Scan its code to go on, or request again on the new device.")
      ) {
        SteadyButton(title: yuyuText("Scan"), icon: .scan, kind: .primary) { approval.scanAgain() }
        SteadyButton(title: String(localized: "Not now")) { go(nil) }
      }
    case .noPasscode:
      end(
        .cut, yuyuText("Set a screen lock first"),
        yuyuText("Approving hands over the team’s keys. Set a passcode on this phone, or approve on a computer.")
      ) { gotIt }
    case .notACode:
      end(
        .cut, yuyuText("That’s not an approval code"),
        yuyuText("On the new device, open Devices & security in \(title) and scan the code there.")
      ) { scanAgain }
    case .expiredCode:
      end(
        .late, yuyuText("This code has expired"),
        yuyuText("Scan the code the new device shows now. If there isn’t one, tap Request again there.")
      ) { scanAgain }
    case .someoneElses(let device):
      end(
        .cut, yuyuText("This isn’t your device"),
        yuyuText("Scanning only approves your own devices. For someone else’s, check a security code.")
      ) {
        if let device {
          SteadyButton(title: yuyuText("Check a security code"), kind: .primary) {
            approval.compareDigits(with: device)
          }
          SteadyButton(title: String(localized: "Not now")) { go(nil) }
        } else {
          gotIt
        }
      }
    case .anotherTeam(let device, let code):
      end(.asking, yuyuText("This code is for \(title)")) {
        SteadyButton(title: yuyuText("Switch to \(title)"), kind: .primary) {
          if let device, let code { approval.change(to: device, by: code) } else { openTeam() }
        }
        SteadyButton(title: String(localized: "Not now")) { go(nil) }
      }
    case .differs:
      end(
        .cut, yuyuText("This device doesn’t match its request"),
        app.activeInstance.isOfficial
          ? HostedTeamWords.differs
          : yuyuText(
            "Not approved, and team actions are paused. Don’t try again. Send the details to your company’s IT.")
      ) {
        if let team, let pause = team.pause { CopyDetailsButton(details: team.details(of: pause), kind: .primary) }
        done { go(nil) }
      }
    case .trouble(let obstacle):
      let trouble = obstacle.trouble(in: title, hosted: app.activeInstance.isOfficial)
      end(.cut, trouble.title, trouble.text) { gotIt }
    }
  }

  private func end<Actions: View>(
    _ reach: PairingReach.State, _ title: String, _ text: String? = nil,
    @ViewBuilder actions: @escaping () -> Actions
  ) -> some View {
    TeamStep(reach: reach, other: kind.icon, title: title, text: text, actions: actions)
  }

  private func done(kind: YuyuButtonStyle.Kind = .secondary, action: @escaping () -> Void) -> some View {
    SteadyButton(title: yuyuText("Done"), kind: kind, action: action)
  }

  private var gotIt: some View {
    SteadyButton(title: String(localized: "Got it"), kind: .primary) { go(nil) }
  }

  @ViewBuilder private var scanAgain: some View {
    if approval.detail != nil {
      SteadyButton(title: String(localized: "Scan again"), icon: .scan, kind: .primary) { approval.scanAgain() }
      SteadyButton(title: String(localized: "Not now")) { go(nil) }
    } else {
      gotIt
    }
  }

  /// This phone has to get into that team itself first, which its home says.
  private func openTeam() {
    go(nil)
    if let team { app.teams.open(team.id, on: app.activeInstance) }
  }

  // MARK: Who

  private func already(_ by: String?) -> String {
    guard let by else { return yuyuText("You already approved it on another device") }
    if let name = team?.name(of: by) { return yuyuText("\(name) already approved it") }
    return team?.person(by)?.role == .owner
      ? yuyuText("The team owner already approved it") : yuyuText("An admin already approved it")
  }

  private func askedAgain(_ device: TeamWaitingDevice) -> String {
    guard !device.isMine else {
      return device.kind == .computer
        ? yuyuText("Your new computer requested again") : yuyuText("Your new phone requested again")
    }
    return yuyuText("\(team?.name(of: device.account) ?? yuyuText("team.start.member")) requested again")
  }

  private func needsLead(_ by: String?) -> String {
    // Whoever sent it may lead that project no longer.
    guard let by, let team, team.person(by)?.isMe != true, let name = team.name(of: by) else {
      return yuyuText("This invite includes a project, so its lead needs to approve it.")
    }
    return yuyuText("This invite includes a project, so \(name) needs to approve it.")
  }

  private func checkedElsewhere(_ by: String?) -> String {
    let device = approval.device
    guard let by else {
      return device?.isMine == true
        ? yuyuText("You’re already checking it on another device")
        : yuyuText("You’re already checking with \(theirName) on another device")
    }
    let name = team?.approverName(by, startsLine: true) ?? ""
    return device?.isMine == true
      ? yuyuText("\(name) is already checking with you") : yuyuText("\(name) is already checking with \(theirName)")
  }

  private var theirName: String {
    approval.device.flatMap { team?.name(of: $0.account) } ?? yuyuText("the new member")
  }
}

/// Whether the phone that a new device took the place of is still needed. It shows on that phone too.
private struct TeamOldPhonePage: View {
  let team: TeamDetail
  let phone: TeamOwnDevice
  let close: () -> Void
  @Environment(AppModel.self) private var app
  @State private var removal = TeamRemoval()
  @State private var isRevoked = false

  var body: some View {
    if isRevoked {
      let other = app.teams.alsoIn(phone.kind, besides: team.id, isThis: phone.isThis)
      TeamStep(
        reach: .cut, title: yuyuText("Revoked"),
        text: other.map { yuyuText("You’re also in \($0.title). Revoke this phone there too.") }
      ) {
        if let other {
          SteadyButton(title: yuyuText("Go to \(other.title)"), kind: .primary) {
            close()
            app.openTeamDevices(other.id)
          }
        }
        SteadyButton(title: yuyuText("Done"), kind: other == nil ? .primary : .secondary, action: close)
      }
    } else {
      TeamStep(
        reach: .asking, title: yuyuText("Still using your old phone?"),
        text: yuyuText("If not, revoke it, so nobody can open \(team.title) with it."),
        note: removal.note(server: app.activeInstance.nameInText, hosted: app.activeInstance.isOfficial),
        isAsking: removal.isAsking
      ) {
        TeamFacts(facts: [
          TeamFact(phone.isThis ? yuyuText("This phone") : phone.model ?? phone.kind.name, phone.approved, icon: .phone)
        ])
      } actions: {
        if removal.obstacle == .signInAgain {
          TeamSignInButton { removal.forget() }
        } else {
          SteadyButton(
            title: phone.isThis ? yuyuText("Revoke this phone") : yuyuText("Revoke old phone"), kind: .danger
          ) {
            Task {
              guard await removal.revoke([phone.id], in: team.id, teams: app.teams) else { return }
              isRevoked = app.teams.alsoIn(phone.kind, besides: team.id, isThis: phone.isThis) != nil
              if !isRevoked { close() }
            }
          }
          .disabled(removal.isBusy)
        }
        SteadyButton(title: yuyuText("Still using it"), action: close)
      }
      .onDisappear { removal.close() }
    }
  }
}
