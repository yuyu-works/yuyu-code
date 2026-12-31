// node --test tools/task-reply.test.mjs
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'

test('task comments and replies clear only the draft the host accepted', () => {
  const read = (file) => readFileSync(new URL('../' + file, import.meta.url), 'utf8')
  const submission = read('Packages/YuyuKit/Sources/YuyuKit/ArtifactComments.swift').match(
    /^public struct CommentSubmission:[\s\S]*?^}/m,
  )
  const sheet = read('YuyuCode/Tasks/TaskDocumentScreen.swift')
  const post = sheet.match(/^ {2}private func post\(\)[\s\S]*?^ {2}}/m)
  const reply = sheet.match(/^ {2}private func reply\(to thread: CommentThread\)[\s\S]*?^ {2}}/m)
  assert.ok(submission && post && reply)

  // Capture each real handler's task so assertions can wait for the host's response.
  const input = `
import Foundation
${submission[0]}
struct CommentThread { let id: String }
enum CommentAnchor { case page(version: Int, page: Int?, path: String) }
struct SendOnce {
  static let shared = SendOnce()
  func noteCommentThreadChanged(artifactId: String, on: String, threadId: String) {}
  func replyComment(artifactId: String, on: String, threadId: String, send: () async throws -> Void) async throws {
    try await send()
  }
}
final class Host {
  let id = "host"
  var head: Int? = 1
  var viewing = true
  var client: Host { self }
  var fail = false
  var sent: [String] = []
  func comment(_ id: String, anchor: CommentAnchor, body: String) async throws {
    switch anchor {
    case let .page(version, _, path):
      sent.append(id + ":" + String(version) + ":" + path + ":" + body)
    }
    if fail { throw CancellationError() }
  }
  func reply(_ id: String, threadId: String, body: String) async throws {
    sent.append(threadId + ":" + body)
    if fail { throw CancellationError() }
  }
  @discardableResult
  func comments(_ action: () async throws -> Void) async -> Bool {
    do { try await action(); return true } catch { return false }
  }
}
final class Sheet {
  let host = Host()
  var model: Host { host }
  let page: Int? = nil
  let path = "doc.md"
  var draft = "  note  "
  var posting: CommentSubmission?
  var replyDraft = "  message  "
  var replyingTo: String? = "first"
  var replySending: CommentSubmission?
  var job: Task<Void, Never>?
${post[0].replace('Task {', 'job = Task {')}
${reply[0].replace('Task {', 'job = Task {')}
  func add() { post() }
  func reportPost() async {
    await job?.value
    print(host.sent.joined(separator: ","), "[" + draft + "]")
  }
  func submit() { reply(to: CommentThread(id: "first")) }
  func report() async {
    await job?.value
    print(host.sent.joined(separator: ","), replyingTo ?? "-", "[" + replyDraft + "]")
  }
}
let comment = Sheet()
comment.host.fail = true
comment.add()
print("pending [" + comment.draft + "]")
await comment.reportPost()
comment.host.fail = false
comment.add()
comment.add()
await comment.reportPost()
let writing = Sheet()
writing.add()
writing.draft = "next"
await writing.reportPost()
let revised = Sheet()
revised.add()
revised.host.head = 2
await revised.reportPost()
let replaced = Sheet()
replaced.add()
replaced.host.viewing = false
await replaced.reportPost()
let failed = Sheet()
failed.host.fail = true
failed.submit()
await failed.report()
failed.host.fail = false
failed.submit()
await failed.report()
let edited = Sheet()
edited.submit()
edited.replyDraft = "more"
await edited.report()
let switched = Sheet()
switched.submit()
switched.replyingTo = "second"
await switched.report()
`
  const result = spawnSync(
    'swift',
    ['-swift-version', '6', '-default-isolation', 'MainActor', '-'],
    { input, encoding: 'utf8', timeout: 60_000 },
  )
  if (result.error) throw result.error
  assert.equal(result.status, 0, result.stderr)
  assert.deepEqual(result.stdout.trim().split('\n'), [
    'pending [  note  ]',
    'host:1:doc.md:note [  note  ]',
    'host:1:doc.md:note,host:1:doc.md:note []',
    'host:1:doc.md:note [next]',
    'host:1:doc.md:note [  note  ]',
    'host:1:doc.md:note [  note  ]',
    'first:message first [  message  ]',
    'first:message,first:message - []',
    'first:message first [more]',
    'first:message second [  message  ]',
  ])
})
