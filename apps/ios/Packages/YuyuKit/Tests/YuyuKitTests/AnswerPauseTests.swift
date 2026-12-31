import Testing

@testable import YuyuKit

struct AnswerPauseTests {
  @MainActor @Test func reservingBeforeTakingTheDraftAlsoCoversInlineReplies() async {
    let shared = InFlightAnswers()
    var draft = "Change the path"
    let finish = shared.begin(host: "h", session: "s", target: .request("r"))
    #expect(finish != nil)
    await shared.submit(host: "h", session: "s", target: .request("r")) { draft = "" }
    #expect(draft == "Change the path")
    finish?()
    await shared.submit(host: "h", session: "s", target: .request("r")) {
      let duplicate = shared.begin(host: "h", session: "s", target: .request("r"))
      #expect(duplicate == nil)
      draft = ""
    }
    #expect(draft.isEmpty)
  }

  @MainActor @Test func twoWindowsCannotAnswerTheSameRequestUntilTheFirstAttemptEnds() async {
    let shared = InFlightAnswers()
    let otherAccount = InFlightAnswers()
    var sent: [String] = []
    do {
      try await shared.submit(host: "h", session: "s", target: .request("r")) {
        sent.append("overview")
        await shared.submit(host: "h", session: "s", target: .request("r")) { sent.append("dock") }
        await shared.submit(host: "h", session: "s", target: .entry("r")) { sent.append("entry") }
        await shared.submit(host: "h", session: "s", target: .request("r2")) { sent.append("sibling") }
        await shared.submit(host: "h", session: "s2", target: .request("r")) { sent.append("session") }
        await shared.submit(host: "h2", session: "s", target: .request("r")) { sent.append("host") }
        await otherAccount.submit(host: "h", session: "s", target: .request("r")) { sent.append("account") }
        throw CancellationError()
      }
    } catch {}
    await shared.submit(host: "h", session: "s", target: .request("r")) { sent.append("retry") }
    #expect(sent == ["overview", "entry", "sibling", "session", "host", "account", "retry"])
  }

  private func looking(at id: String) -> AnswerPause {
    var pause = AnswerPause()
    pause.settle(id)
    return pause
  }

  @Test func theNextRequestWaitsWhenTheOneShownWasHandledElsewhere() {
    var pause = looking(at: "a")
    #expect(!pause.holds("a"))
    #expect(pause.holds("b"))
    // Another goes meanwhile: the third waits its own time.
    #expect(pause.holds("c"))
    pause.settle("c")
    #expect(!pause.holds("c"))
    #expect(pause.holds("d"))
  }

  @Test func whatTheUserTurnsToDoesNotWait() {
    let pause = looking(at: "a")
    #expect(!pause.holds("b", chosen: "b"))
    // Turned to before, and gone since: the page moved on by itself.
    #expect(pause.holds("c", chosen: "b"))
  }

  @Test func answeringOneAfterAnotherDoesNotWait() {
    var own = OwnAnswers()
    own.note("a", at: 100)
    let pause = looking(at: "a")
    #expect(!pause.holds("b") { own.has($0, at: 101) })
    // The answer did not go, or went long ago, so the request was handled elsewhere.
    #expect(pause.holds("b") { own.has($0, at: 106) })
    own.forget("a")
    #expect(pause.holds("b") { own.has($0, at: 101) })
  }

  @Test func theFirstRequestWaits() {
    // The second tap on what opened the page or the drawer lands on it.
    var pause = AnswerPause()
    #expect(pause.isOpening)
    #expect(pause.holds("a"))
    #expect(!pause.holds(nil))
    pause.settle("a")
    #expect(!pause.isOpening)
    #expect(!pause.holds("a"))
    #expect(!pause.holds(nil))
    #expect(pause.holds("b"))
    // The page has stood without any for a while.
    pause.settle(nil)
    #expect(pause.holds("b"))
  }

  @Test func aRequestInTheComposersPlaceWaits() {
    var pause = AnswerPause()
    pause.standEmpty()
    #expect(!pause.holds(nil))
    #expect(pause.holds("a"))
    // Another takes its place meanwhile: it waits as well.
    #expect(pause.holds("b"))
    pause.settle("b")
    #expect(!pause.holds("b"))
    // The composer is back, and the next one comes.
    pause.standEmpty()
    #expect(pause.holds("c"))
    #expect(pause.holds("b"))
  }

  @Test func anAnswerGivenBeforeTheComposerCameBackDoesNotLetTheNextOneThrough() {
    var pause = looking(at: "a")
    #expect(!pause.holds("b") { $0 == "a" })
    pause.standEmpty()
    #expect(pause.holds("b") { $0 == "a" })
  }

  @Test func anAnswerGivenBeforeAnotherOneCameUpDoesNotLetTheNextOneThrough() {
    var pause = looking(at: "a")
    // Answered here. A step that waits comes up in its place, and its answers wait.
    #expect(pause.holds("step"))
    pause.pass()
    #expect(pause.holds("b") { $0 == "a" })
    // The answer did not go: this one the user has seen.
    #expect(!pause.holds("a") { $0 == "a" })
    // Once there was time to look, answering one after another does not wait again.
    pause.settle("b")
    #expect(!pause.holds("c") { $0 == "b" })
  }

  @Test func cardsThatMoveWait() {
    let stands = { (now: [String]) in AnswerPause.stands(["a", "b", "c"], now) { $0 == "a" } }
    #expect(stands(["b", "c"]))
    #expect(stands(["b", "c", "new"]))
    // One that comes on top moves the others down, under the finger.
    #expect(!stands(["new", "a", "b", "c"]))
    #expect(!stands(["b", "new", "c"]))
    #expect(!stands(["b", "a", "c"]))
    // Handled elsewhere, "c" goes by itself.
    #expect(!stands(["b"]))
    #expect(!AnswerPause.stands(["a"], ["new"]) { _ in true })
  }

  @Test func comingBackToAPageWaits() {
    var pause = looking(at: "a")
    pause.leave()
    #expect(pause.holds("a"))
    #expect(pause.holds("a", chosen: "a"))
    #expect(pause.holds("b") { $0 == "a" })
  }

  @Test func openingTheAnswersFromTheComposerWaits() {
    var pause = AnswerPause()
    pause.standEmpty()
    #expect(pause.holds("a", chosen: "a"))
  }

  @Test func theWaitIsLongerAfterWriting() {
    var pause = looking(at: "a")
    #expect(pause.wait(writing: false) == .milliseconds(600))
    #expect(AnswerPause().wait(writing: false) == .milliseconds(850))
    pause.standEmpty()
    // From when the answers stand still, and from when the keyboard is away.
    #expect(pause.wait(writing: false) == .milliseconds(850))
    #expect(pause.wait(writing: true) == .milliseconds(1250))
  }
}
