#!/usr/bin/env python3
"""Checks the tests of #709 on CI: the order that made them fail, code broken on purpose, repeats.

Only for the experiment's branch, never merged.
"""
import os
import re
import shutil
import subprocess
import sys
import time
import xml.etree.ElementTree as ET
from pathlib import Path

BASE = 'b23d811ba871d58b5d7a7c69d2f0d8a947f836b1'  # the tests before the change
ROOT = Path(__file__).resolve().parents[1]
ANDROID = ROOT / 'apps/android'
KIT_TEST = 'apps/android/yuyu-kit/src/test/kotlin/com/anzhiyu/yuyucode/kit/remote/'
KIT_MAIN = 'apps/android/yuyu-kit/src/main/kotlin/com/anzhiyu/yuyucode/kit/remote/'
COLD = KIT_TEST + 'RelayColdStartAndReconnectFixTest.kt'
STABLE = KIT_TEST + 'RelayStabilityAndKeepaliveTest.kt'
ALIVE = 'apps/android/app/src/test/kotlin/com/anzhiyu/yuyucode/android/system/YuyuKeepAliveServiceTest.kt'
SERVICE = KIT_MAIN + 'RelayRegionService.kt'
CHANNEL = KIT_MAIN + 'RemoteChannel.kt'
MODEL = 'apps/android/app/src/main/kotlin/com/anzhiyu/yuyucode/android/app/HostModel.kt'
TESTS = (COLD, STABLE, ALIVE)

SEED = 'healOfflineRelay does not interrupt active Connecting dial'
WAKE = 'regionWatchJob wakes backing-off channel'
PENALTY = 'RemoteChannel avoids just-dropped low-RTT relay'
BRIDGE = 'HostModel bridges background keepalive'
RECOVER = 'networkChanged and retry clear stale 15-minute cooldowns'
TOKEN = 'RelayRegionService token does not block on slow or failing GET v1'
ORDER = 'RelayRegionService orders endpoints by cooldown tiers'

SUITES = {
    'kit': dict(
        task=':yuyu-kit:test',
        classes={
            'com.anzhiyu.yuyucode.kit.remote.RelayColdStartAndReconnectFixTest': 10,
            'com.anzhiyu.yuyucode.kit.remote.RelayStabilityAndKeepaliveTest': 12,
        },
        results=ANDROID / 'yuyu-kit/build/test-results/test',
    ),
    'prefer': dict(
        task=':yuyu-kit:test',
        classes={'com.anzhiyu.yuyucode.kit.remote.RelayStabilityAndKeepaliveTest': 1},
        tests=['com.anzhiyu.yuyucode.kit.remote.RelayStabilityAndKeepaliveTest.' + PENALTY + '*'],
        results=ANDROID / 'yuyu-kit/build/test-results/test',
    ),
    'app': dict(
        task=':app:testDebugUnitTest',
        classes={'com.anzhiyu.yuyucode.android.system.YuyuKeepAliveServiceTest': 6},
        results=ANDROID / 'app/build/test-results/testDebugUnitTest',
    ),
}

REFUSED = '''                            else -> AccountHttpResponse(503, ByteArray(0))
'''


def refused(first, wait):
    return f'''                            else -> {{
                                if (req.url.endsWith(Relay.REGIONS_PATH)) {{
                                    {first}
                                    delay({wait}L)
                                }}
                                AccountHttpResponse(503, ByteArray(0))
                            }}
'''


SERVED = '''AccountHttpResponse(200, Json.encodeToString(JsonObject.serializer(), signed.toJson()).toByteArray())
'''
SEEDED = '''                    assertFalse(service.seedHostRegions(hostId, listOf(newBareIp)))
'''

# The first read is refused, and its answer is still on the way when the test asks again.
HOLD_SEED_OLD = [
    (COLD, '''                val allowList = AtomicBoolean(false)
''', '''                val allowList = AtomicBoolean(false)
                val readBegan = CompletableDeferred<Unit>()
'''),
    (COLD, '''REGIONS_PATH) && allowList.get() ->
                                ''' + SERVED + REFUSED, '''REGIONS_PATH) && allowList.get() ->
                                ''' + SERVED + refused('readBegan.complete(Unit)', 200)),
    (COLD, SEEDED, SEEDED + '''                    readBegan.await()
'''),
]
HOLD_SEED_NEW = [
    (COLD, '''                                listRefused.complete(Unit)
''', '''                                listRefused.complete(Unit)
                                delay(200L)
'''),
]
# The read the failed dial starts outlasts the test's 150 ms.
HOLD_WAKE = [
    (COLD, '''REGIONS_PATH) && serveRegions.get() ->
                                ''' + SERVED + REFUSED, '''REGIONS_PATH) && serveRegions.get() ->
                                ''' + SERVED + refused('Unit', 1000)),
]
# A read of the list before is under way when the test asks for the next one.
HOLD_PENALTY = [
    (STABLE, '''                val servedList = AtomicReference(list10)
''', '''                val servedList = AtomicReference(list10)
                val holdRead = AtomicBoolean(false)
                val readBegan = CompletableDeferred<Unit>()
'''),
    (STABLE, '''                            req.url.endsWith(Relay.REGIONS_PATH) ->
                                AccountHttpResponse(
                                    200,
                                    Json.encodeToString(JsonObject.serializer(), servedList.get().toJson()).toByteArray(),
                                )
''', '''                            req.url.endsWith(Relay.REGIONS_PATH) -> {
                                val served = servedList.get()
                                if (holdRead.get()) {
                                    readBegan.complete(Unit)
                                    delay(300L)
                                }
                                AccountHttpResponse(
                                    200,
                                    Json.encodeToString(JsonObject.serializer(), served.toJson()).toByteArray(),
                                )
                            }
'''),
    (STABLE, '''                        servedList.set(list11)
''', '''                        holdRead.set(true)
                        service.failed()
                        readBegan.await()
                        holdRead.set(false)
                        servedList.set(list11)
'''),
]
# The channel's thread pauses between its own state and the message the model follows.
LATE_MESSAGE = [
    (CHANNEL, '''        _connectionState.value = next
''', '''        _connectionState.value = next
        Thread.sleep(50)
'''),
]

# The /v1 probe token() starts is still on its way when the network comes back.
HOLD_PROBE = [
    (COLD, '''                            } else {
                                AccountHttpResponse(503, ByteArray(0))
                            }
                        }
                        req.url.endsWith(Relay.REGIONS_PATH) -> {
                            regionsFetchCount.incrementAndGet()
''', '''                            } else {
                                delay(200L)
                                AccountHttpResponse(503, ByteArray(0))
                            }
                        }
                        req.url.endsWith(Relay.REGIONS_PATH) -> {
                            regionsFetchCount.incrementAndGet()
'''),
]
# The thread that listens for changes gets to run 300 ms late, every time.
LATE = '''
internal object LateThread : kotlinx.coroutines.CoroutineDispatcher() {
    override fun dispatch(context: kotlin.coroutines.CoroutineContext, block: Runnable) {
        Thread {
            Thread.sleep(300L)
            block.run()
        }.start()
    }
}
'''


def late(path, count_name, indent, new):
    start = ', start = CoroutineStart.UNDISPATCHED' if new else ''
    rest = f'''{start}) {{
{indent}    service.changes().collect {{ {count_name}.incrementAndGet() }}
'''
    return (path, 'launch(Dispatchers.Default' + rest, 'launch(LateThread' + rest)


def late_listeners(new):
    last_import = 'import java.util.concurrent.atomic.AtomicReference\n'
    return [
        (COLD, last_import, last_import + LATE),
        late(COLD, 'changeEvents', ' ' * 8, new),
        late(STABLE, 'changeCount', ' ' * 16, new),
    ]


# The send a new connection starts is held up between working its preference out and sending it.
LATE_SENDER = [
    (CHANNEL, 'scope.launch { sendPreference() }', 'scope.launch { sendPreference(late = true) }'),
    (CHANNEL, 'private suspend fun sendPreference() {', 'private suspend fun sendPreference(late: Boolean = false) {'),
    (CHANNEL, '''        val sponsors = regions.preferSponsorMessage()
''', '''        val sponsors = regions.preferSponsorMessage()
        println("PREFER worked out ${prefer?.get("regions")}" + if (late) " by the new connection, held up" else " after a change")
        if (late) delay(400L)
'''),
    (CHANNEL, '''                sentPrefer = prefer
''', '''                sentPrefer = prefer
                println("PREFER sent ${prefer["regions"]}")
'''),
    # The relay fails for the second time once that send has worked its preference out, and the test
    # looks at what the computer got last once both have gone out.
    (STABLE, '''                        service.failed(hkOrigin)
''', '''                        delay(150L)
                        service.failed(hkOrigin)
                        delay(600L)
'''),
]


def in_turn(signature):
    """The likely fix: one preference is worked out and sent at a time."""
    name = signature.replace('sendPreference(', 'sendPreferenceNow(')
    arguments = 'late' if 'late' in signature else ''
    return [
        (CHANNEL, 'import kotlinx.coroutines.launch\n',
         'import kotlinx.coroutines.launch\nimport kotlinx.coroutines.sync.Mutex\nimport kotlinx.coroutines.sync.withLock\n'),
        (CHANNEL, signature, f'''private val preferenceTurn = Mutex()

    {signature}
        preferenceTurn.withLock {{ sendPreferenceNow({arguments}) }}
    }}

    {name}'''),
    ]


IN_TURN = in_turn('private suspend fun sendPreference() {')
TIMED_OUT = r'Timed out waiting for 5000 ms'
# name, tests before the change?, patches, {test: what its failure says}, may other tests fail?
CASES = {
    'prefer': [
        ('an old preference held up until a newer one is sent', False, LATE_SENDER, {PENALTY: TIMED_OUT}, False),
        ('the same, one preference at a time', False,
         LATE_SENDER + in_turn('private suspend fun sendPreference(late: Boolean = false) {'), {}, False),
    ],
    'turn': [
        ('changed tests, one preference at a time', False, IN_TURN, {}, False),
    ],
    'kit': [
        ('changed tests, code as it is', False, [], {}, False),
        ('old tests, unlucky order', True,
         HOLD_SEED_OLD + HOLD_WAKE + HOLD_PENALTY + HOLD_PROBE + late_listeners(False),
         {SEED: TIMED_OUT, WAKE: TIMED_OUT, PENALTY: TIMED_OUT, RECOVER: TIMED_OUT, TOKEN: TIMED_OUT,
          ORDER: r'Timed out waiting for 2000 ms'}, False),
        ('changed tests, unlucky order', False,
         HOLD_SEED_NEW + HOLD_WAKE + HOLD_PENALTY + HOLD_PROBE + late_listeners(True), {}, False),
        ('changed tests, a seeded address is not kept', False,
         [(SERVICE, '''                        bucket.add(origin)
''', '')], {SEED: TIMED_OUT}, True),
        ('old tests, seeding does not ask for the list', True,
         [(SERVICE, 'if (hasPendingUnknown) failed()', 'if (hasPendingUnknown) Unit')], {}, False),
        ('changed tests, seeding does not ask for the list', False,
         [(SERVICE, 'if (hasPendingUnknown) failed()', 'if (hasPendingUnknown) Unit')], {SEED: TIMED_OUT}, True),
        ('changed tests, healing an unchanged route redials', False,
         [(CHANNEL, 'else -> 0 // no-op while Connecting/Reconnecting with identical route', 'else -> 2')],
         {SEED: r'expected: <false> but was: <true>'}, True),
        ('changed tests, a new list does not wake the channel', False,
         [(CHANNEL, 'if (positiveReadinessChange) {', 'if (false && positiveReadinessChange) {')],
         {WAKE: TIMED_OUT}, True),
        ('changed tests, every change wakes the channel', False,
         [(CHANNEL, 'if (positiveReadinessChange) {', 'if (true || positiveReadinessChange) {')],
         {WAKE: r'must not wake backoff loop|Timed out'}, True),
        ("changed tests, a node's penalty is not weighed", False,
         [(CHANNEL, 'val penalties = snap.svc?.regionPenalties() ?: emptyMap()', 'val penalties = emptyMap<String, Int>()')],
         {PENALTY: TIMED_OUT}, True),
        ('changed tests, a network that returns does not probe /v1 again', False,
         [(SERVICE, '''            if (features == null || refreshRegions) {
                featuresAtMs = null
            }
''', '')], {RECOVER: TIMED_OUT}, True),
        ("old tests, a network that returns leaves the list's retry gap", True,
         [(SERVICE, '''            if (refreshRegions) {
                lastReadMs = null
            }
''', '')], {}, False),
        ("changed tests, a network that returns leaves the list's retry gap", False,
         [(SERVICE, '''            if (refreshRegions) {
                lastReadMs = null
            }
''', '')], {RECOVER: TIMED_OUT}, True),
        ('changed tests, a network that returns leaves the cooldowns', False,
         [(SERVICE, '''            regionFailures.clear()
            regionRepeatedCooldownUntil.clear()
''', '')], {RECOVER: r'expected: <false> but was: <true>'}, True),
        ('changed tests, a new token tells no one', False,
         [(SERVICE, '''                    if (changed) emitChanged()
                }
                created
''', '''                }
                created
''')], {TOKEN: TIMED_OUT}, True),
        ('changed tests, a cooldown tells no one', False,
         [(SERVICE, 'if (shouldNotify) emitChanged()', 'if (shouldNotify) Unit')],
         {ORDER: r'Timed out waiting for 2000 ms'}, True),
    ],
    'app': [
        ('changed test, code as it is', False, [], {}, False),
        ('old test, unlucky order', True, LATE_MESSAGE, {BRIDGE: r'expected: <Online> but was: <Connecting>'}, False),
        ('changed test, unlucky order', False, LATE_MESSAGE, {}, False),
        ('changed test, keep-alive does not reach the channel', False,
         [(MODEL, '        remote?.setBackgroundKeepAlive(enabled)\n', '')],
         {BRIDGE: r'Timed out waiting for 10000 ms'}, False),
        ("changed test, the model does not follow the channel's state", False,
         [(MODEL, 'applyConnectionState(msg.state, shouldRefreshIfOnline = shouldRefresh)', 'Unit')],
         {BRIDGE: r'Timed out waiting for 10000 ms'}, False),
        ('changed test, the foreground drops the connection', False,
         [(CHANNEL, '''                p2pBackoff.reset()
                val current = session
                if (current != null) {
''', '''                p2pBackoff.reset()
                val current = session
                if (current != null) {
                    current.transport.close()
''')], {BRIDGE: r'expected: <2> but was: <3>'}, False),
    ],
}

SUITES['turn'] = SUITES['kit']


def git(*args):
    return subprocess.run(['git', *args], cwd=ROOT, check=True, capture_output=True, text=True).stdout


def contents(old, patches):
    """The files of a case by path, with every patch found exactly once."""
    paths = dict.fromkeys([*TESTS, *(p for p, _, _ in patches)])
    files = {p: git('show', f'{BASE if old and p in TESTS else "HEAD"}:{p}') for p in paths}
    for path, before, after in patches:
        found = files[path].count(before)
        if found != 1:
            raise SystemExit(f'{path}: found {found} times:\n{before}')
        files[path] = files[path].replace(before, after)
    return files


def say(line):
    print(line, flush=True)
    summary = os.environ.get('GITHUB_STEP_SUMMARY')
    if summary:
        with open(summary, 'a', encoding='utf8') as out:
            out.write(line + '\n')


def run(suite):
    """Runs a suite's classes in a JVM of their own. Returns the tests run and the failures by test."""
    s = SUITES[suite]
    shutil.rmtree(s['results'], ignore_errors=True)
    began = time.time()
    args = ['./gradlew', '--no-parallel', '--continue', s['task'], '--rerun']
    for name in s.get('tests', s['classes']):
        args += ['--tests', name]
    out = subprocess.run(args, cwd=ANDROID, capture_output=True, text=True)
    failures, count = {}, 0
    for name, expected in s['classes'].items():
        report = s['results'] / f'TEST-{name}.xml'
        if not report.exists() or report.stat().st_mtime < began:
            print(out.stdout[-6000:], out.stderr[-6000:])
            raise SystemExit(f'{name} did not run')
        root = ET.parse(report).getroot()
        for line in (root.findtext('system-out') or '').splitlines():
            if line.startswith('PREFER '):
                say(f'    {line}')
        cases = root.findall('testcase')
        if len(cases) != expected:
            raise SystemExit(f'{name}: {len(cases)} tests instead of {expected}')
        count += len(cases)
        for case in cases:
            failure = case.find('failure')
            if failure is not None:
                failures[case.get('name')] = failure.text or failure.get('message') or ''
    return count, failures, time.time() - began


def where(text):
    first = text.strip().splitlines()[0][:220]
    lines = re.findall(r'\((\w+Test\.kt:\d+)\)', text)
    return f'{first} [{", ".join(dict.fromkeys(lines[:4]))}]'


def proof(suite):
    wrong = 0
    say(f'### {suite}: the order that failed, and code broken on purpose\n')
    for name, old, patches, expected, others in CASES[suite]:
        for path, text in contents(old, patches).items():
            (ROOT / path).write_text(text, encoding='utf8')
        count, failures, took = run(suite)
        problems = []
        for test, pattern in expected.items():
            text = next((t for n, t in failures.items() if test in n), None)
            if text is None:
                problems.append(f'did not fail: {test}')
            elif not re.search(pattern, text):
                problems.append(f'failed for another reason: {test}')
        extra = [n for n in failures if not any(test in n for test in expected)]
        if extra and not others:
            problems.append(f'failed too: {extra}')
        wrong += bool(problems)
        verdict = 'WRONG' if problems else 'as expected'
        say(f'- **{name}**: {len(failures)} of {count} failed, {verdict} ({took:.0f} s)')
        for test, text in failures.items():
            say(f'  - `{test[:110]}`: {where(text)}')
        for problem in problems:
            say(f'  - PROBLEM {problem}')
        for path in {*TESTS, *(p for p, _, _ in patches)}:
            (ROOT / path).write_text(git('show', f'HEAD:{path}'), encoding='utf8')
    return wrong


def pin(cores):
    """Keeps the Gradle daemon, and the test JVMs it starts, on these cores."""
    pids = subprocess.run(['pgrep', '-f', 'GradleDaemon'], capture_output=True, text=True).stdout.split()
    print(f'pinning {pids} to {cores}', flush=True)
    assert pids
    for pid in pids:
        subprocess.run(['taskset', '-a', '-c', '-p', cores, pid], check=True, capture_output=True)


def repeat(suite, calm, busy, one):
    failed = 0
    say(f'### {suite}: the changed tests again and again, a new JVM each time\n')
    for label, times, load, core in (('nothing beside them', calm, 0, None),
                                     ('every core busy', busy, os.cpu_count() or 4, None),
                                     ('all on one core', one, 0, '0')):
        if core:
            pin(core)  # The daemon is up by now, and this is the last round.
        burners = [subprocess.Popen(['sh', '-c', 'while :; do :; done']) for _ in range(load)]
        green, tests, spent = 0, 0, 0.0
        try:
            for i in range(times):
                count, failures, took = run(suite)
                tests += count
                spent += took
                green += not failures
                print(f'{label} {i + 1}/{times}: {count} tests, {len(failures)} failed, {took:.1f} s', flush=True)
                for test, text in failures.items():
                    say(f'  - run {i + 1}, `{test[:110]}`: {where(text)}')
                    print(text[:3000], flush=True)
        finally:
            for burner in burners:
                burner.kill()
        failed += times - green
        say(f'- **{label}**: {green} of {times} runs passed, {tests} tests, {spent / max(times, 1):.1f} s each')
    return failed


def many(patches, times):
    """One test many times over with every core busy, to compare how often it fails."""
    test = '`RemoteChannel avoids just-dropped low-RTT relay, pushes updated prefer, and moves off penalized relay`'
    again = (STABLE, f'''    @Test
    fun {test}''', f'''    @org.junit.jupiter.api.RepeatedTest({times})
    fun {test}''')
    SUITES['prefer']['classes'] = dict.fromkeys(SUITES['prefer']['classes'], times)
    for path, text in contents(False, [*patches, again]).items():
        (ROOT / path).write_text(text, encoding='utf8')
    burners = [subprocess.Popen(['sh', '-c', 'while :; do :; done']) for _ in range(os.cpu_count() or 4)]
    try:
        count, failures, took = run('prefer')
    finally:
        for burner in burners:
            burner.kill()
    say(f'- **{len(failures)} of {count} failed** with every core busy ({took:.0f} s)')
    for name, text in failures.items():
        say(f'  - `{name}`: {where(text)}')
    return 0


def main():
    mode = sys.argv[1]
    if mode == 'patches':
        for suite, cases in CASES.items():
            for name, old, patches, _, _ in cases:
                contents(old, patches)
                print(f'{suite}: {name}: {len(patches)} patches fit')
        return 0
    if mode in ('many-before', 'many-after'):
        return many(IN_TURN if mode == 'many-after' else [], int(sys.argv[2]))
    kind, suite = mode.split('-')
    if kind == 'proof':
        return 1 if proof(suite) else 0
    return 1 if repeat(suite, *map(int, sys.argv[2:5])) else 0


if __name__ == '__main__':
    sys.exit(main())
