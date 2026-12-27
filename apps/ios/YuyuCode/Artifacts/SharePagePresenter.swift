import SwiftUI
import YuyuKit

/// Keep the system action sheet, but distinguish its actual answer from the
/// start of dismissal. Both handlers belong to the original button's snapshot.
@MainActor
final class SharePagePresenter {
  let gate = SharePageGate()
  private weak var source: UIViewController?
  private weak var dialog: UIAlertController?

  /// The actions retain this through dismissal, including a delayed answer.
  /// A system teardown can release both actions without calling either one.
  @MainActor
  private final class Question: NSObject, UIPopoverPresentationControllerDelegate {
    let gate: SharePageGate
    let id: Int

    init(gate: SharePageGate, id: Int) {
      self.gate = gate
      self.id = id
    }

    func presentationControllerDidDismiss(_ presentationController: UIPresentationController) {
      gate.dismiss(id)
    }

    isolated deinit { gate.dismiss(id) }
  }

  struct Anchor: UIViewControllerRepresentable {
    let presenter: SharePagePresenter

    func makeUIViewController(context: Context) -> UIViewController {
      let controller = UIViewController()
      controller.view.backgroundColor = .clear
      presenter.source = controller
      return controller
    }

    func updateUIViewController(_ controller: UIViewController, context: Context) {}
  }

  private func present(_ sheet: UIViewController) -> Bool {
    guard let source, source.view.window != nil, source.presentedViewController == nil,
      !source.isBeingDismissed
    else { return false }
    if let popover = sheet.popoverPresentationController {
      popover.sourceView = source.view
      popover.sourceRect = source.view.bounds
    }
    source.present(sheet, animated: true)
    return sheet.presentingViewController != nil
  }

  func ask(
    _ action: SharePage.Action, title: String,
    perform: @escaping @MainActor (SharePage.Action) async -> Void
  ) {
    guard let id = gate.ask(action) else { return }
    let question = Question(gate: gate, id: id)
    let remove = action == .unpublish
    let sheet = UIAlertController(
      title: remove ? String(localized: "Unpublish “\(title)”?") : yuyuText("Let anyone with the link open this page?"),
      message: remove
        ? String(localized: "Its link stops working for everyone who has it. The artifact stays here.")
        : yuyuText("Anyone who gets the link can open it, with no sign-in or access code. You can change this later."),
      preferredStyle: .actionSheet)
    sheet.addAction(
      UIAlertAction(
        title: remove ? String(localized: "Unpublish") : yuyuText("Make public"),
        style: remove ? .destructive : .default
      ) { _ in
        question.gate.confirm(question.id, perform: perform)
      })
    sheet.addAction(
      UIAlertAction(title: String(localized: "Cancel"), style: .cancel) { _ in
        question.gate.dismiss(question.id)
      })
    dialog = sheet
    guard present(sheet) else {
      gate.dismiss(id)
      return
    }
    sheet.presentationController?.delegate = question
  }

  func cancel() {
    guard gate.asking else { return }
    gate.dismiss(gate.generation)
    dialog?.dismiss(animated: false)
  }

  func send(_ text: String) {
    _ = present(UIActivityViewController(activityItems: [text], applicationActivities: nil))
  }
}
