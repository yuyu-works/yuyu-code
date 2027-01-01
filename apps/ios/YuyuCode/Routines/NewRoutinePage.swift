import SwiftUI
import YuyuKit

/// New routine, a pushed page: the name and prompt, where it runs, its schedule on one card, its
/// permissions and time limit. Create in the bar stays off until there is a prompt; nothing runs,
/// and nothing is saved, before it.
struct NewRoutinePage: View {
  @Environment(AppModel.self) private var app
  @State private var hostId: String?
  @State private var placedHostId: String?
  @State private var draft: RoutineDraft
  @State private var name: String
  @State private var prompt: String
  @State private var schedule: Schedule
  @FocusState private var focused: Field?
  @State private var creating = false
  @State private var failure: String?
  /// This page on the stack.
  private let page: AppRoute

  private enum Field { case name, prompt }

  /// `hostId` is the computer it starts on, such as the one the tabs are filtered to.
  init(hostId: String?, example: RoutineExample?) {
    page = .newRoutine(hostId: hostId, example: example)
    var draft = RoutineDraft()
    if let example {
      draft.scope = example.scope
      draft.schedule = example.schedule
    }
    _hostId = State(initialValue: hostId)
    _draft = State(initialValue: draft)
    _name = State(initialValue: example?.name ?? "")
    _prompt = State(initialValue: example?.prompt ?? "")
    _schedule = State(initialValue: example?.schedule ?? .standard)
  }

  private var host: HostModel? {
    Routine.selectedHostId(
      chosenId: hostId,
      hosts: app.hosts.map { ($0.id, $0.state.isConnected) }
    ).flatMap(app.host)
  }

  /// The clock the routine will run by: the computer's own, once its list has said it.
  private var clock: RoutineScheduleClock {
    RoutineScheduleClock(
      RoutineTrigger(schedule: schedule), host: host.flatMap { app.requests.routines.lists[$0.id]?.timeZone })
  }

  private var canCreate: Bool {
    host?.state.isConnected == true && placedHostId == host?.id && !prompt.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
      && clock.problem(schedule, now: Date.now.timeIntervalSince1970 * 1000) == nil
  }

  var body: some View {
    Form {
      Section {
        TextField("Name (optional)", text: $name)
          .font(Typography.scaled(16, relativeTo: .callout))
          .focused($focused, equals: .name)
          .submitLabel(.next)
          .onSubmit { focused = .prompt }
          .padding(.horizontal, 12)
          .frame(minHeight: 44)
          .raised(.control, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
          .formBareRow()
        TextField("What should the agent do each time?", text: $prompt, axis: .vertical)
          .font(Typography.scaled(16, relativeTo: .callout))
          .lineSpacing(3)
          .lineLimit(4...14)
          .focused($focused, equals: .prompt)
          .padding(.horizontal, 12)
          .padding(.vertical, 11)
          .frame(minHeight: 116, alignment: .topLeading)
          .raised(.control, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
          .padding(.top, 10)
          .formBareRow()
      } footer: {
        FormFootnoteMark {
          Text("Sent as written each time the routine runs. Without a name, the routine is named from its prompt.")
        }
      }
      Section {
        RoutineWhereRows(
          hosts: app.hosts, host: host, pickHost: { pickHost($0) }, projectPath: draft.projectPath,
          agentId: draft.agentId, options: draft.options,
          setProject: {
            if let host { placedHostId = host.id }
            draft.projectPath = $0
          },
          setAgent: {
            if let host { placedHostId = host.id }
            setAgent($0)
          },
          setOptions: {
            if let host { placedHostId = host.id }
            draft.options = $0
          }
        )
        .disabled(host == nil)
      } header: {
        Text("Runs as")
      } footer: {
        if let host, !host.state.isConnected {
          FormFootnoteMark {
            Text("\(host.displayName) isn't connected. Try again once it's back.")
          }
        }
      }
      Section {
        ScheduleEditor(schedule: $schedule, clock: clock)
          .formRowInsets(EdgeInsets(top: 12, leading: 12, bottom: 0, trailing: 12))
      } header: {
        Text("When")
      } footer: {
        FormFootnoteMark {
          ScheduleNote(schedule: schedule, clock: clock, hostName: host?.displayName)
        }
      }
      Section {
        RoutineScopeRows(
          scope: draft.scope, projectName: draft.projectPath.map { host?.projectName($0) ?? $0 },
          timeLimitMinutes: draft.timeLimitMinutes,
          set: { scope, _ in draft.scope = scope }, setTimeLimit: { draft.timeLimitMinutes = $0 })
      } header: {
        Text("May do")
      } footer: {
        FormFootnoteMark {
          Text("What its runs may do without asking. Nothing runs until you create the routine.")
          Text("A run stops at its time limit, including time spent waiting for approval.", tableName: "Yuyu")
        }
      }
    }
    .scrollDismissesKeyboard(.interactively)
    .formPage(Text("New routine"))
    .toolbar {
      ToolbarItem(placement: .topBarTrailing) {
        if creating {
          ProgressView()
        } else {
          // The bar draws a disabled title in ink, so its gray is set here.
          Button(action: create) {
            Text("Create").fontWeight(.medium).foregroundStyle(canCreate ? Palette.ink : Palette.disabled)
          }
          .disabled(!canCreate)
        }
      }
    }
    .onAppear(perform: syncHost)
    .onChange(of: host?.id) { syncHost() }
    .onChange(of: host?.state.isConnected) { syncHost() }
    .task(id: host.map { "\($0.id)/\($0.state.isConnected)" }) {
      // A computer says its time zone with its routines, which may not have been read yet.
      guard let host, host.state.isConnected, app.requests.routines.lists[host.id]?.timeZone == nil else { return }
      await app.requests.routines.load(host)
    }
    .alert("Something went wrong", isPresented: Binding(get: { failure != nil }, set: { _ in failure = nil })) {
      Button("OK", role: .cancel) {}
    } message: {
      Text(failure ?? "")
    }
  }

  private func pickHost(_ id: String) {
    guard id != hostId else { return }
    hostId = id
    guard let next = app.host(id) else { return }
    resetPlace(on: next)
  }

  private func setAgent(_ id: String, on host: HostModel? = nil) {
    draft.agentId = id
    draft.options = RoutineDefaults.options(host ?? self.host, agentId: id)
  }

  private func syncHost() {
    guard let host else {
      if let hostId, app.host(hostId) == nil {
        self.hostId = nil
      }
      if placedHostId != nil {
        placedHostId = nil
        draft.projectPath = nil
        draft.agentId = ""
        draft.options = []
      }
      return
    }
    if hostId != host.id { hostId = host.id }
    if Routine.shouldResetPlace(hostId: host.id, isConnected: host.state.isConnected, placedHostId: placedHostId) {
      resetPlace(on: host)
    }
  }

  /// A new routine starts in the host's latest project, with its first agent's own options.
  private func resetPlace(on host: HostModel) {
    placedHostId = host.id
    draft.projectPath = host.projects.max { $0.lastOpenedAt < $1.lastOpenedAt }?.path
    setAgent(RoutineDefaults.agent(host), on: host)
  }

  private func create() {
    guard let host, canCreate, !creating else { return }
    creating = true
    focused = nil
    var draft = draft
    draft.name = name.trimmingCharacters(in: .whitespacesAndNewlines)
    draft.prompt = prompt
    draft.schedule = schedule
    let prepared = draft
    Task {
      defer { creating = false }
      do {
        let routine = try await SendOnce.shared(
          from: "new-routine", on: host.id, to: "routines.create", sent: try prepared.json, client: host.client,
          untilAnswered: true,
          send: { try await host.client.createRoutine(prepared, requestId: $0) })
        app.requests.routines.put(host.id, routine)
        UINotificationFeedbackGenerator().notificationOccurred(.success)
        // The routine's page takes this one's place.
        app.finishPage(page) { app.replaceTop(.routine(hostId: host.id, routineId: routine.id)) }
      } catch {
        failure = host.words(for: error)
      }
    }
  }
}
