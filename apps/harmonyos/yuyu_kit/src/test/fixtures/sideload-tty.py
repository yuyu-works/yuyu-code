"""Exercise sideload with a controlling terminal and no real SDK or device."""

import errno
import hashlib
import json
import os
from pathlib import Path
import pty
import shlex
import shutil
import signal
import stat
import subprocess
import sys
import tempfile
import termios
import time


# The tool stops first and the CLI itself never gets the signal, so its handler cannot win the race.
CHILD_FIRST = {
    'install-int-first': signal.SIGINT,
    'install-term-first': signal.SIGTERM,
    'install-hup-first': signal.SIGHUP,
    'sign-int-first': signal.SIGINT,
    'sign-exit-first': signal.SIGINT,
}


def wait_for_signals():
    # A signal just before pause() can leave its Python handler pending until the next signal.
    while True:
        time.sleep(0.02)


def fake(tool, args):
    signal.alarm(4)
    signal.signal(signal.SIGINT, signal.SIG_DFL)
    scenario = os.environ['SCENARIO']
    if tool == 'git':
        assert args[0] == 'archive'
        if scenario == 'build':
            print('Archiving fixture', flush=True)
            signal.pause()
        output = Path(args[args.index('--output') + 1])
        output.write_bytes(b'tar fixture')
    elif tool == 'tar':
        Path('build-profile.json5').write_text(json.dumps({'app': {'signingConfigs': []}}))
        Path('AppScope').mkdir(exist_ok=True)
        Path('AppScope/app.json5').write_text(json.dumps({'app': {}}))
    elif tool == 'ohpm':
        if scenario == 'build-term':
            subprocess.Popen([sys.executable, '-I', str(Path(__file__).resolve()), 'grandchild', 'term'])
            while True:
                signal.pause()
    elif tool == 'hvigorw':
        if scenario == 'build-stuck':
            def refuse(*_):
                print('Build interrupt received', flush=True)

            signal.signal(signal.SIGINT, refuse)
            subprocess.Popen([sys.executable, '-I', str(Path(__file__).resolve()), 'grandchild', 'stuck'])
            wait_for_signals()
    elif tool == 'grandchild':
        mode = args[0]

        def expired(*_):
            Path(os.environ['TMPDIR'], 'grandchild survived').touch()
            sys.exit(2)

        if mode == 'stuck':
            signal.signal(signal.SIGINT, lambda *_: None)
        signal.signal(signal.SIGALRM, expired)
        signal.alarm(2)
        pid_file = Path(os.environ['GRANDCHILD_PID_FILE'])
        tmp_pid = pid_file.with_suffix('.tmp')
        tmp_pid.write_text(str(os.getpid()))
        os.replace(tmp_pid, pid_file)
        print('Installing deps' if mode == 'term' else 'Building hap', flush=True)
        devnull = os.open(os.devnull, os.O_RDWR)
        try:
            for fd in (0, 1, 2):
                os.dup2(devnull, fd)
        finally:
            os.close(devnull)
        wait_for_signals()
    elif tool == 'unzip':
        print('{"app":{"bundleName":"com.anzhiyu.yuyucode.harmonyos","minAPIVersion":60100023}}')
    elif tool == 'java':
        assert all(os.isatty(fd) for fd in range(3))
        assert args[args.index('-pwdInputMode') + 1] == '1'
        source = Path(args[args.index('-inFile') + 1])
        assert source.parent.parent == Path(os.environ['TMPDIR'])
        assert stat.S_IMODE(source.parent.stat().st_mode) == 0o700
        assert stat.S_IMODE(source.stat().st_mode) == 0o600
        saved = termios.tcgetattr(0)
        prompt = saved.copy()
        prompt[3] &= ~termios.ECHO
        termios.tcsetattr(0, termios.TCSANOW, prompt)
        try:
            print('SDK prompt', flush=True)
            assert sys.stdin.readline() == '\n'
        finally:
            termios.tcsetattr(0, termios.TCSANOW, saved)
        if scenario == 'sign-int-first':
            os.kill(os.getpid(), signal.SIGINT)
        if scenario == 'sign-exit-first':
            # A JVM handles the signal and exits with 128 + its number.
            sys.exit(128 + signal.SIGINT)
        Path(args[args.index('-outFile') + 1]).write_bytes(b'signed fixture')
    elif tool == 'hdc':
        assert args[:4] == ['-t', 'fixture', 'install', '-r']
        assert Path(args[4]).read_bytes() == b'signed fixture'
        if scenario == 'failure':
            print('install bundle successfully.')
            print('[Fail] Incompatible signing identity', file=sys.stderr)
            return
        if scenario == 'nonzero':
            print('[Fail] Device rejected the update')
            sys.exit(1)
        if scenario in CHILD_FIRST:
            os.kill(os.getpid(), CHILD_FIRST[scenario])
        if scenario in ('stuck', 'api-stuck'):
            def refuse(*_):
                with open('/dev/tty', 'w') as tty:
                    print('Interrupt received', file=tty)

            def expired(*_):
                Path(os.environ['TMPDIR'], 'child survived').touch()
                sys.exit(2)

            signal.signal(signal.SIGINT, refuse)
            signal.signal(signal.SIGALRM, expired)
            signal.alarm(2)
        # The CLI captures hdc output. Signal readiness on the controlling terminal.
        with open('/dev/tty', 'w') as tty:
            print('Installing fixture', file=tty)
        wait_for_signals()


def timeout(*_):
    raise TimeoutError('Timed out waiting for sideload')


def pid_alive(pid):
    try:
        os.kill(pid, 0)
        return True
    except ProcessLookupError:
        return False


def run(root, node, preview, scenario):
    assert scenario in ('sign', 'install', 'failure', 'nonzero', 'stuck', 'api-stuck', 'build', 'build-term', 'build-stuck', *CHILD_FIRST)
    scratch = root / 'tmp'
    scratch.mkdir()
    pid_file = root / 'grandchild.pid'
    for tool in ('unzip', 'java', 'hdc', 'git', 'tar', 'ohpm', 'hvigorw'):
        cmd = shlex.join([sys.executable, '-I', str(Path(__file__).resolve()), tool])
        (root / tool).write_text(f'#!/bin/sh\nexec {cmd} "$@"\n')
        (root / tool).chmod(0o700)
    hap = root / 'fixture-unsigned.hap'
    hap.write_bytes(b'unsigned fixture')
    args = ['sideload', 'fixture', str(hap), hashlib.sha256(hap.read_bytes()).hexdigest()]
    for key, name in [('tool', 'tool.jar'), ('keystore', 'local.p12'), ('cert', 'debug.cer'), ('profile', 'debug.p7b')]:
        (root / name).write_bytes(b'fixture')
        args.extend(['--' + key, str(root / name)])
    env = dict(
        HOME=str(root),
        PATH=str(root),
        TMPDIR=str(scratch),
        SCENARIO=scenario,
        GRANDCHILD_PID_FILE=str(pid_file),
    )
    preview = os.path.abspath(preview)
    args.extend(['--alias', 'fixture'])
    exec_argv = [node, preview, *args]
    if scenario == 'api-stuck':
        harness = root / 'api-harness.mjs'
        harness.write_text(
            "import { pathToFileURL } from 'node:url';\n"
            "const { sideload } = await import(pathToFileURL(process.argv[2]).href);\n"
            "try {\n"
            "  await sideload(process.argv.slice(3));\n"
            "  console.error('API_UNEXPECTED_OK');\n"
            "  process.exitCode = 2;\n"
            "} catch (error) {\n"
            "  console.error('API_ERROR:' + error.message);\n"
            "}\n"
        )
        exec_argv = [node, str(harness), preview, *args[1:]]
    elif scenario.startswith('build'):
        script = root / 'apps/harmonyos/tools/preview.mjs'
        script.parent.mkdir(parents=True)
        shutil.copyfile(preview, script)
        preview = str(script.resolve())
        exec_argv = [node, preview, 'build', '0.2.5', str(hap)]
        scratch = root / 'out/harmonyos'
    pid, master = pty.fork()
    if not pid:
        try:
            os.chdir(root)
            os.execve(node, exec_argv, env)
        finally:
            os._exit(127)

    captured = bytearray()

    def expect(marker):
        output = b''
        while marker not in output:
            chunk = os.read(master, 4096)
            assert chunk, output
            output += chunk
            captured.extend(chunk)

    exited = False
    try:
        if scenario == 'build':
            expect(b'Archiving fixture')
            assert list(scratch.glob('source-*'))
            os.write(master, b'\x03')
        elif scenario == 'build-term':
            expect(b'Installing deps')
            assert list(scratch.glob('source-*'))
            os.kill(pid, signal.SIGTERM)
        elif scenario == 'build-stuck':
            expect(b'Building hap')
            assert list(scratch.glob('source-*'))
            os.write(master, b'\x03')
            expect(b'Build interrupt received')
            os.write(master, b'\x03')
        else:
            expect(b'SDK prompt')
            assert not termios.tcgetattr(master)[3] & termios.ECHO
            if scenario != 'sign':
                os.write(master, b'\n')
            if scenario == 'failure':
                expect(b'Incompatible signing identity')
            elif scenario == 'nonzero':
                expect(b'Device rejected the update')
            elif scenario in CHILD_FIRST:
                expect(b'sideload interrupted')
            else:
                if scenario in ('install', 'stuck', 'api-stuck'):
                    expect(b'Installing fixture')
                if scenario in ('stuck', 'api-stuck'):
                    os.kill(pid, signal.SIGINT)
                    expect(b'Interrupt received')
                os.write(master, b'\x03')
        # macOS can wait for pending terminal output to drain on exit.
        try:
            while True:
                chunk = os.read(master, 4096)
                if not chunk:
                    break
                captured.extend(chunk)
        except OSError as error:
            if error.errno != errno.EIO:  # Linux PTY hangup
                raise
        _, status = os.waitpid(pid, 0)
        exited = True
        code = os.waitstatus_to_exitcode(status)
        leftovers = list(scratch.iterdir())
        if scenario in ('failure', 'nonzero'):
            expected = (1,)
        elif scenario == 'build-term':
            expected = (128 + signal.SIGTERM,)
        elif scenario in CHILD_FIRST:
            expected = (128 + CHILD_FIRST[scenario],)
        else:
            expected = (130,)
        assert code in expected and not leftovers, (code, leftovers)
        if scenario == 'api-stuck':
            text = captured.decode('utf-8', 'replace')
            assert 'API_ERROR:Interrupted' in text, text
            assert 'timed out' not in text and 'installation failed' not in text, text
        if scenario in ('build-term', 'build-stuck'):
            gpid = int(pid_file.read_text().strip())
            assert not pid_alive(gpid), f'grandchild {gpid} still alive'
            assert not (root / 'tmp' / 'grandchild survived').exists()
    finally:
        os.close(master)
        if pid_file.exists():
            try:
                gpid = int(pid_file.read_text().strip())
                os.kill(gpid, signal.SIGKILL)
            except (ValueError, ProcessLookupError, PermissionError):
                pass
        if not exited:
            try:
                os.killpg(pid, signal.SIGKILL)
            except PermissionError:
                os.kill(pid, signal.SIGKILL)
            except ProcessLookupError:
                pass
            os.waitpid(pid, 0)


if sys.argv[1] in ('java', 'hdc', 'unzip', 'git', 'tar', 'ohpm', 'hvigorw', 'grandchild'):
    fake(sys.argv[1], sys.argv[2:])
else:
    signal.signal(signal.SIGALRM, timeout)
    signal.alarm(5)
    with tempfile.TemporaryDirectory() as directory:
        run(Path(directory), *sys.argv[1:])
