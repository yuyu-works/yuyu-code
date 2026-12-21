"""Exercise sideload with a controlling terminal and no real SDK or device."""

import errno
import hashlib
import os
from pathlib import Path
import pty
import shlex
import shutil
import signal
import stat
import sys
import tempfile
import termios


def fake(tool, args):
    signal.alarm(4)
    signal.signal(signal.SIGINT, signal.SIG_DFL)
    if tool == 'git':
        assert args[0] == 'archive'
        with open('/dev/tty', 'w') as tty:
            print('Archiving fixture', file=tty)
        signal.pause()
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
        Path(args[args.index('-outFile') + 1]).write_bytes(b'signed fixture')
    elif tool == 'hdc':
        assert args[:4] == ['-t', 'fixture', 'install', '-r']
        assert Path(args[4]).read_bytes() == b'signed fixture'
        if os.environ['SCENARIO'] == 'failure':
            print('install bundle successfully.')
            print('[Fail] Incompatible signing identity', file=sys.stderr)
            return
        if os.environ['SCENARIO'] == 'nonzero':
            print('[Fail] Device rejected the update')
            sys.exit(1)
        if os.environ['SCENARIO'] == 'stuck':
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
        while True:
            signal.pause()


def timeout(*_):
    raise TimeoutError('Timed out waiting for sideload')


def run(root, node, preview, scenario):
    assert scenario in ('sign', 'install', 'failure', 'nonzero', 'stuck', 'build')
    scratch = root / 'tmp'
    scratch.mkdir()
    for tool in ('unzip', 'java', 'hdc', 'git'):
        cmd = shlex.join([sys.executable, '-I', str(Path(__file__).resolve()), tool])
        (root / tool).write_text(f'#!/bin/sh\nexec {cmd} "$@"\n')
        (root / tool).chmod(0o700)
    hap = root / 'fixture-unsigned.hap'
    hap.write_bytes(b'unsigned fixture')
    args = ['sideload', 'fixture', str(hap), hashlib.sha256(hap.read_bytes()).hexdigest()]
    for key, name in [('tool', 'tool.jar'), ('keystore', 'local.p12'), ('cert', 'debug.cer'), ('profile', 'debug.p7b')]:
        (root / name).write_bytes(b'fixture')
        args.extend(['--' + key, str(root / name)])
    env = dict(HOME=str(root), PATH=str(root), TMPDIR=str(scratch), SCENARIO=scenario)
    preview = os.path.abspath(preview)
    args.extend(['--alias', 'fixture'])
    if scenario == 'build':
        script = root / 'apps/harmonyos/tools/preview.mjs'
        script.parent.mkdir(parents=True)
        shutil.copyfile(preview, script)
        preview = str(script.resolve())
        args = ['build', '0.2.5', str(hap)]
        scratch = root / 'out/harmonyos'
    pid, master = pty.fork()
    if not pid:
        try:
            os.chdir(root)
            os.execve(node, [node, preview, *args], env)
        finally:
            os._exit(127)

    def expect(marker):
        output = b''
        while marker not in output:
            chunk = os.read(master, 4096)
            assert chunk, output
            output += chunk

    exited = False
    try:
        if scenario == 'build':
            expect(b'Archiving fixture')
            assert list(scratch.glob('source-*'))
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
            else:
                if scenario in ('install', 'stuck'):
                    expect(b'Installing fixture')
                if scenario == 'stuck':
                    os.kill(pid, signal.SIGINT)
                    expect(b'Interrupt received')
                os.write(master, b'\x03')
        # macOS can wait for pending terminal output to drain on exit.
        try:
            while os.read(master, 4096):
                pass
        except OSError as error:
            if error.errno != errno.EIO:  # Linux PTY hangup
                raise
        _, status = os.waitpid(pid, 0)
        exited = True
        code = os.waitstatus_to_exitcode(status)
        leftovers = list(scratch.iterdir())
        expected = (1,) if scenario in ('failure', 'nonzero') else (130,)
        assert code in expected and not leftovers, (code, leftovers)
    finally:
        os.close(master)
        if not exited:
            try:
                os.killpg(pid, signal.SIGKILL)
            except PermissionError:
                os.kill(pid, signal.SIGKILL)
            except ProcessLookupError:
                pass
            os.waitpid(pid, 0)


if sys.argv[1] in ('java', 'hdc', 'unzip', 'git'):
    fake(sys.argv[1], sys.argv[2:])
else:
    signal.signal(signal.SIGALRM, timeout)
    signal.alarm(5)
    with tempfile.TemporaryDirectory() as directory:
        run(Path(directory), *sys.argv[1:])
