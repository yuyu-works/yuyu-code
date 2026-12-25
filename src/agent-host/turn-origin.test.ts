// What a Bot's work may do without asking goes by the origins kept with it. Full access holds
// across the user's own and unattended Bot continuations; only outside, chat-channel, and unknown
// origins (including PR auto-fix, plugins, and unnamed sources) still ask.

import { readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
import ts from 'typescript'
import { describe, expect, it } from 'vitest'
import type { FromSession } from '@shared/thread'
import { TURN_ORIGINS, TURN_SOURCES } from '@shared/turn-origin'
import {
  bringsOutsideText,
  fullAccessHolds,
  isOwnOrigin,
  isTurnOrigin,
  isTurnSource,
  leastTrusted,
  mayReadOwnWork,
  originOfPrompt,
  outsideMark,
  promptHasBotFullAccess,
  queuedSource,
  receivedWithPrompt,
  workOriginOfPrompt,
  type TurnOrigin,
  type TurnPrompt,
  type TurnSource,
} from './turn-origin'

/** From the least trusted to the most; undefined is one that is not known. */
const ORIGINS = [
  'outside',
  undefined,
  'owner_channel',
  'unattended',
  'report',
  'routine',
  'owner',
] as const

describe('the origin of work that goes back to several turns', () => {
  it('is the least trusted of theirs, in any order', () => {
    expect(new Set(ORIGINS)).toEqual(new Set([undefined, ...TURN_ORIGINS]))
    for (const [index, lower] of ORIGINS.entries()) {
      for (const higher of ORIGINS.slice(index)) {
        expect(leastTrusted(lower, higher)).toBe(lower)
        expect(leastTrusted('owner', higher, lower)).toBe(lower)
      }
    }
    expect(leastTrusted()).toBeUndefined()
  })

  it("is the user's own only when it is known to be", () => {
    expect(ORIGINS.filter((origin) => isOwnOrigin(origin))).toEqual(['routine', 'owner'])
    // One that only a newer version knows, as in a file it wrote.
    const newer = 'someone' as TurnOrigin
    expect(['owner', newer, '', null, undefined].map(isTurnOrigin)).toEqual([
      true,
      false,
      false,
      false,
      false,
    ])
    expect(leastTrusted('owner', newer)).toBeUndefined()
    expect(isOwnOrigin(newer)).toBe(false)
  })

  it('lets the turn of a report read what their own work left, and no other turn besides', () => {
    expect(ORIGINS.filter((origin) => mayReadOwnWork(origin))).toEqual([
      'report',
      'routine',
      'owner',
    ])
  })

  it('holds Full access for own, report, and unattended origins, and asks for channel, outside, or unknown', () => {
    expect(ORIGINS.filter((origin) => fullAccessHolds(origin))).toEqual([
      'unattended',
      'report',
      'routine',
      'owner',
    ])
    expect(fullAccessHolds('someone' as TurnOrigin)).toBe(false)
  })
})

it('passes on to the turn of a chat where the work it is told about came from', () => {
  const originFor = (marks: Partial<FromSession>) =>
    originOfPrompt(
      { origin: 'bot_main', parentId: null },
      { from: { sessionId: 'work', title: 'Work', ...marks }, kettu: true, own: false },
      (from) => from.outside === true,
    )
  expect([originFor({}), originFor({ outside: true })]).toEqual(['unattended', 'outside'])
})

describe('what a message says of the turn that sent it', () => {
  it('names a ceiling only when someone else set that turn off', () => {
    for (const origin of ORIGINS) {
      expect(outsideMark(origin, 'write')).toEqual({ outside: true, ceiling: 'write' })
      // By its origin alone it may be the user's own, beside something from outside.
      expect(outsideMark(origin, undefined)).toEqual(origin ? { ceiling: null } : {})
    }
  })

  it.each([
    [{}, false],
    [{ outside: true }, true],
    [{ outside: true, ceiling: 'write' }, true],
    // Only a later turn of its sender is.
    [{ outside: true, ceiling: null }, false],
    [{ ceiling: null, turnOrigin: 'owner' }, false],
    [{ ceiling: null, turnOrigin: 'outside' }, true],
    [{ outside: true, ceiling: null, turnOrigin: 'outside' }, true],
  ] as [Partial<FromSession>, boolean][])("with %j brings someone else's text: %s", (marks, is) => {
    const bot = { id: 'bot-1', name: 'Dev', level: 'full' as const }
    const from: FromSession = { sessionId: 'sender', title: 'Sender', bot, ...marks }
    expect(bringsOutsideText(from)).toBe(is)
    // Only without any does work go on at the Full access of the Bot that sends it.
    const work = { origin: 'bot_work' as const, parentId: null }
    expect(promptHasBotFullAccess(work, { from, own: false })).toBe(!is)
  })
})

/**
 * Everything that starts a turn or joins one, with the code that says so. Whoever adds a source, or
 * code that names one, writes it down here, and with it whether what comes of it is the user's own.
 */
const NAMED_IN: Record<TurnSource, string[]> = {
  user: [
    'bots/manager.ts sendChat',
    'bots/manager.ts sendMainInternal',
    'host.ts sessions.create',
    'host.ts sessions.prompt',
    'host.ts sessions.queue',
    'host.ts sessions.switchAgent',
  ],
  routine: ['sessions.ts createRun'],
  resume: [
    'bots/manager.ts resumeCutRequest',
    'bots/manager.ts resumeInterruptedWaiting',
    'bots/manager.ts resumeReleased',
    'sessions.ts CARRIED_ON',
    'sessions.ts continueSession',
    'sessions.ts launchOneUpdateAutoResume',
    'sessions.ts resumeInterrupted',
    'sessions.ts retryInternal',
    'sessions.ts retryWithSwitchAgent',
  ],
  // Only the queue makes it, of a `resume` that waits.
  late_resume: [],
  agent: ['sessions.ts BY_AGENT'],
  answer: [
    'host.ts runReplyCommand',
    'sessions.ts commitDecisionAnswer',
    'sessions.ts completeFileAccessFallback',
    'sessions.ts deliverInboxAnswer',
    'sessions.ts reconcileFileAccessReopenOnStartup',
    'sessions.ts sendForUser',
    'sessions.ts stopTask',
    'sessions.ts submitGenUi',
    'sessions.ts undoDecision',
  ],
  own_report: ['bots/manager.ts reportSource'],
  report: ['bots/manager.ts reportSource', 'sessions.ts deliverReport'],
  session: [
    'bots/manager.ts deliverToWorkSession',
    'bots/manager.ts openSiblingChat',
    'host.ts createLocalSession',
    'host.ts sessions.create',
    'sessions.ts createBotWorkSession',
    'sessions.ts delegate',
    'sessions.ts respondFromBot',
    'sessions.ts sendFromBot',
    'sessions.ts sendFromTool',
    'sessions.ts startFromTool',
    'sessions.ts switchAgentFromTool',
  ],
  // The first only writes down a call that waits.
  channel: ['bots/manager.ts handleExternalInbound', 'bots/manager.ts inboundToChat'],
  workflow: ['host.ts send', 'sessions.ts createStep'],
  auto_fix: ['sessions.ts runAutoFixTurn'],
  plugin: ['sessions.ts sendFromPlugin', 'sessions.ts startFromPlugin'],
  notice: [
    'bots/manager.ts deliverWorkStallNotice',
    'bots/manager.ts handleWorkPermissionRequested',
  ],
}

/** Where a message goes on to a session with the source it came with, or its method's own one. */
const PASSED_ON_IN = [
  'bots/manager.ts deliverToWorkSession',
  'host.ts send',
  'host.ts sendFromBot',
  'host.ts sendFromTool',
  'host.ts sendMessage',
  'host.ts sessions.botSend',
  'host.ts sessions.queue',
  'host.ts sessions.toolSend',
  'sessions.ts adopt',
  'sessions.ts deliverCrossHostReport',
  'sessions.ts deliverWorkflowReport',
  'sessions.ts drainInterSessionSync',
  'sessions.ts reportTurn',
  'sessions.ts sendPrompt',
  'sessions.ts startBotTurn',
  'sessions.ts startFirst',
  'sessions.ts startTurn',
  'sessions.ts switchAgentFromTool',
]

/** The files that hand sessions their messages, and the calls that do. */
const FILES = ['bots/manager.ts', 'host.ts', 'sessions.ts']
const FEEDS = [
  'create',
  'deliverBotReport',
  'deliverReport',
  'openTurn',
  'prompt',
  'queue',
  'sendFromBot',
  'sendFromKettu',
  'sendFromTool',
  'sendMessage',
  'sendPrompt',
  'startTurn',
  'switchAgent',
]

/** The method, function, request handler or constant that `node` is part of, after its file. */
function placeOf(node: ts.Node): string {
  const { fileName } = node.getSourceFile()
  for (let at = node; !ts.isSourceFile(at); at = at.parent) {
    if ((ts.isMethodDeclaration(at) || ts.isFunctionDeclaration(at)) && at.name) {
      return `${fileName} ${at.name.getText()}`
    }
    if (ts.isPropertyAssignment(at) && ts.isArrowFunction(at.initializer)) {
      return `${fileName} ${at.name.getText().replaceAll("'", '')}`
    }
    if (ts.isVariableDeclaration(at) && ts.isSourceFile(at.parent.parent.parent)) {
      return `${fileName} ${at.name.getText()}`
    }
  }
  return fileName
}

/** The sources that `node` spells out, whichever of them it comes to. */
function sourcesIn(node: ts.Expression): TurnSource[] {
  if (ts.isStringLiteral(node)) return isTurnSource(node.text) ? [node.text] : []
  if (ts.isConditionalExpression(node)) return [node.whenTrue, node.whenFalse].flatMap(sourcesIn)
  if (ts.isBinaryExpression(node)) return [node.left, node.right].flatMap(sourcesIn)
  if (ts.isAsExpression(node) || ts.isParenthesizedExpression(node)) {
    return sourcesIn(node.expression)
  }
  return []
}

/** The name of the method that `node` calls on the session manager, or on the bridge to it. */
function feedOf(node: ts.CallExpression): string | undefined {
  if (!ts.isPropertyAccessExpression(node.expression)) return undefined
  const { expression: on, name } = node.expression
  const manager = ts.isPropertyAccessExpression(on) ? on.name.text : on.getText()
  const own = manager === 'this' && node.getSourceFile().fileName === 'sessions.ts'
  return (own || manager === 'sessions') && FEEDS.includes(name.text) ? name.text : undefined
}

/** Reads from the code where it names a source, and where it hands a message on without one. */
function readFeeds() {
  const named = new Map<TurnSource, Set<string>>(TURN_SOURCES.map((source) => [source, new Set()]))
  const passedOn = new Set<string>()
  const add = (node: ts.Node, sources: readonly TurnSource[]) => {
    for (const source of sources) named.get(source)!.add(placeOf(node))
  }
  const visit = (node: ts.Node): void => {
    if (ts.isCallExpression(node) && feedOf(node)) {
      const spelled = node.arguments.flatMap(sourcesIn)
      add(node, spelled)
      const says = node.arguments.some((arg) =>
        /\bsource\b|\bCARRIED_ON\b|\bBY_AGENT\b/.test(arg.getText()),
      )
      if (spelled.length === 0 && !says) passedOn.add(placeOf(node))
    } else if (
      (ts.isPropertyAssignment(node) || ts.isVariableDeclaration(node) || ts.isParameter(node)) &&
      node.name.getText() === 'source' &&
      node.initializer
    ) {
      add(node, sourcesIn(node.initializer))
    } else if (
      ts.isBinaryExpression(node) &&
      node.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
      /\bsource$/.test(node.left.getText())
    ) {
      add(node, sourcesIn(node.right))
    } else if (
      ts.isMethodDeclaration(node) &&
      node.type?.getText() === 'TurnSource' &&
      node.body !== undefined
    ) {
      const returns = (inner: ts.Node): void => {
        if (ts.isReturnStatement(inner) && inner.expression) {
          add(inner, sourcesIn(inner.expression))
        }
        ts.forEachChild(inner, returns)
      }
      returns(node.body)
    }
    ts.forEachChild(node, visit)
  }
  for (const file of FILES) {
    const text = readFileSync(path.join(import.meta.dirname, file), 'utf8')
    visit(ts.createSourceFile(file, text, ts.ScriptTarget.ESNext, true))
  }
  return {
    named: Object.fromEntries([...named].map(([source, places]) => [source, [...places].sort()])),
    passedOn: [...passedOn].sort(),
  }
}

describe('what starts a turn or joins one', () => {
  const from: FromSession = { sessionId: 'sender', title: 'Sender' }
  /** A prompt of `source` with nothing else against it. */
  const prompt = (source: TurnSource | undefined, sender?: TurnOrigin): TurnPrompt => ({
    own: true,
    ...(source ? { source } : {}),
    ...(sender ? { from: { ...from, turnOrigin: sender } } : {}),
  })
  const ownAfter = (kept: TurnOrigin | undefined, sender?: TurnOrigin) => ({
    turn: TURN_SOURCES.filter((source) =>
      isOwnOrigin(workOriginOfPrompt(prompt(source, sender), 'owner', kept)),
    ),
    work: TURN_SOURCES.filter((source) =>
      isOwnOrigin(receivedWithPrompt(prompt(source, sender), 'owner', kept)),
    ),
  })

  it("is the user's own only as their message in the app or a Routine's start", () => {
    expect(ownAfter(undefined, 'owner')).toEqual({ turn: ['user', 'routine'], work: [] })
    expect(ownAfter('outside', 'owner')).toEqual({ turn: ['user', 'routine'], work: [] })
    // What Kettu goes on with after a turn of theirs is theirs too, and to work so is what its
    // agent goes on with, what the user answered it and what a turn of theirs told it.
    expect(ownAfter('owner')).toEqual({
      turn: ['user', 'routine', 'resume'],
      work: ['user', 'routine', 'resume', 'late_resume', 'agent', 'answer'],
    })
    for (const sender of TURN_ORIGINS) {
      expect(ownAfter('owner', sender).work.includes('session')).toBe(isOwnOrigin(sender))
    }
    // One that names no source is nobody's.
    expect(isOwnOrigin(workOriginOfPrompt(prompt(undefined), 'owner', 'owner'))).toBe(false)
    expect(isOwnOrigin(receivedWithPrompt(prompt(undefined), 'owner', 'owner'))).toBe(false)
  })

  it('declares Full access behavior for every turn source as opening and follow-up prompt', () => {
    // Exhaustive table covering every TurnSource; adding a source without declaring its
    // expectations here must fail this test.
    const expected: Record<
      TurnSource,
      {
        startTurn: boolean
        joinTurn: boolean
        startWork: boolean
        joinWork: boolean
      }
    > = {
      user: { startTurn: true, joinTurn: true, startWork: true, joinWork: true },
      routine: { startTurn: true, joinTurn: true, startWork: true, joinWork: true },
      resume: { startTurn: false, joinTurn: true, startWork: true, joinWork: true },
      late_resume: { startTurn: true, joinTurn: true, startWork: true, joinWork: true },
      agent: { startTurn: true, joinTurn: true, startWork: true, joinWork: true },
      answer: { startTurn: true, joinTurn: true, startWork: true, joinWork: true },
      own_report: { startTurn: true, joinTurn: true, startWork: true, joinWork: true },
      report: { startTurn: true, joinTurn: true, startWork: true, joinWork: true },
      session: { startTurn: true, joinTurn: true, startWork: true, joinWork: true },
      channel: { startTurn: false, joinTurn: false, startWork: false, joinWork: false },
      workflow: { startTurn: true, joinTurn: true, startWork: true, joinWork: true },
      auto_fix: { startTurn: false, joinTurn: false, startWork: false, joinWork: false },
      plugin: { startTurn: false, joinTurn: false, startWork: false, joinWork: false },
      notice: { startTurn: true, joinTurn: true, startWork: true, joinWork: true },
    }
    expect(Object.keys(expected).sort()).toEqual([...TURN_SOURCES].sort())
    for (const source of TURN_SOURCES) {
      const row = expected[source]
      expect(row, source).toBeDefined()
      const got = source === 'session' ? prompt(source, 'owner') : prompt(source)
      expect(
        fullAccessHolds(workOriginOfPrompt(got, 'owner', undefined)),
        `${source} startTurn`,
      ).toBe(row.startTurn)
      expect(
        fullAccessHolds(leastTrusted('owner', workOriginOfPrompt(got, 'owner', 'owner'))),
        `${source} joinTurn`,
      ).toBe(row.joinTurn)
      expect(
        fullAccessHolds(receivedWithPrompt(got, 'owner', 'owner')),
        `${source} startWork`,
      ).toBe(row.startWork)
      expect(
        fullAccessHolds(leastTrusted('owner', receivedWithPrompt(got, 'owner', 'owner'))),
        `${source} joinWork`,
      ).toBe(row.joinWork)
    }

    // Prompts without a source always count as unknown and ask.
    expect(workOriginOfPrompt(prompt(undefined), 'owner', 'owner')).toBeUndefined()
    expect(receivedWithPrompt(prompt(undefined), 'owner', 'owner')).toBeUndefined()
    expect(fullAccessHolds(workOriginOfPrompt(prompt(undefined), 'owner', 'owner'))).toBe(false)
    expect(fullAccessHolds(receivedWithPrompt(prompt(undefined), 'owner', 'owner'))).toBe(false)

    // Inter-session prompts, reports, and notices carrying `from` never launder channel, outside,
    // or unknown sender origins into `unattended`.
    for (const sender of ORIGINS) {
      const holds = fullAccessHolds(sender)
      for (const source of ['session', 'report', 'notice'] as const) {
        const msg: TurnPrompt = {
          own: false,
          source,
          from: { ...from, ...(sender ? { turnOrigin: sender } : {}) },
        }
        expect(
          fullAccessHolds(workOriginOfPrompt(msg, 'owner', 'owner')),
          `${source}<- ${String(sender)} turn`,
        ).toBe(holds)
        expect(
          fullAccessHolds(receivedWithPrompt(msg, 'owner', 'owner')),
          `${source}<- ${String(sender)} work`,
        ).toBe(holds)
      }
    }
  })

  it('is never theirs once others or a chat channel had a part in it', () => {
    for (const source of TURN_SOURCES) {
      for (const origin of ['owner_channel', 'outside'] as const) {
        const got = prompt(source, 'owner')
        expect(isOwnOrigin(workOriginOfPrompt(got, origin, 'owner'))).toBe(false)
        expect(isOwnOrigin(receivedWithPrompt(got, origin, 'owner'))).toBe(false)
        expect(fullAccessHolds(workOriginOfPrompt(got, origin, 'owner'))).toBe(false)
        expect(fullAccessHolds(receivedWithPrompt(got, origin, 'owner'))).toBe(false)
      }
    }
  })

  it('goes on with the last turn only while it did not wait behind another', () => {
    expect(TURN_SOURCES.filter((source) => queuedSource(source) !== source)).toEqual(['resume'])
    expect(queuedSource('resume')).toBe('late_resume')
    expect(queuedSource(undefined)).toBeUndefined()
  })

  // Parsing the largest files of the host takes seconds on a busy computer.
  it('is written down here with the code that names it', { timeout: 60_000 }, () => {
    const { named, passedOn } = readFeeds()
    expect(named).toEqual(NAMED_IN)
    expect(passedOn).toEqual(PASSED_ON_IN)
  })

  it('reaches sessions from no other file', () => {
    const root = import.meta.dirname
    const feeds = new RegExp(`\\bsessions\\??\\.(?:${FEEDS.join('|')})(?:\\?\\.)?\\(`)
    const others = readdirSync(root, { recursive: true, encoding: 'utf8' })
      .map((file) => file.split(path.sep).join('/'))
      .filter((file) => file.endsWith('.ts') && !file.endsWith('.test.ts'))
      .filter((file) => !/^(?:testing|integration)\//.test(file) && !FILES.includes(file))
    expect(others.length).toBeGreaterThan(0)
    expect(
      others.filter((file) => feeds.test(readFileSync(path.join(root, file), 'utf8'))),
    ).toEqual([])
  })
})
