import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { previewFiles, sideload, signalProcess } from '../../../tools/preview.mjs';

function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), 'preview ✨ (build) $&; '));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const bytes = Buffer.from('unsigned fixture');
  const release = previewFiles('0.2.5', bytes, 'preview');
  const hap = join(dir, release.name);
  const sums = join(dir, 'SHA256SUMS');
  writeFileSync(hap, bytes);
  writeFileSync(sums, release.sums);
  const files = ['tool.jar', 'local.p12', 'debug.cer', 'debug.p7b'].map(name => join(dir, name));
  for (const file of files) writeFileSync(file, 'fixture');
  const target = '127.0.0.1:12345';
  const args = [target, hap, release.manifest.sha256, '--tool', files[0], '--keystore', files[1],
    '--alias', "local 'signing' & $key", '--cert', files[2], '--profile', files[3]];
  const f = { args, hap, sums, calls: [], bundle: 'com.anzhiyu.yuyucode.harmonyos', answer: '[Info]App install path:/tmp/entry-signed.hap msg:install bundle successfully. \nAppMod finish' };
  const run = (command, argv, options) => {
    f.calls.push(command);
    if (command === 'unzip') {
      assert.equal(argv.at(-1), 'module.json');
      assert.notEqual(argv[1], hap);
      assert.deepEqual(readFileSync(argv[1]), bytes);
      f.copy = argv[1];
      // A changed download must not replace the checked input between steps.
      writeFileSync(hap, 'changed');
      return JSON.stringify({ app: { bundleName: f.bundle, minAPIVersion: 60100023 } });
    }
    if (command === 'java') {
      assert.deepEqual(argv.slice(0, 3), ['-jar', files[0], 'sign-app']);
      const flags = argv.slice(3);
      const option = key => flags[flags.indexOf(key) + 1];
      assert.equal(option('-mode'), 'localSign');
      assert.equal(option('-pwdInputMode'), '1');
      assert.equal(option('-compatibleVersion'), '60100023');
      assert.equal(option('-keyAlias'), "local 'signing' & $key");
      assert.equal(option('-appCertFile'), files[2]);
      assert.equal(option('-profileFile'), files[3]);
      assert.equal(option('-keystoreFile'), files[1]);
      assert.equal(option('-signAlg'), 'SHA256withECDSA');
      assert.equal(option('-signCode'), '1');
      assert.ok(flags.every(value => !/^-.*(password|pwd)$/i.test(value)));
      assert.equal(options.stdio, 'inherit');
      assert.equal(option('-inFile'), f.copy);
      assert.deepEqual(readFileSync(f.copy), bytes);
      f.signed = option('-outFile');
      if (f.fail) throw new Error('Signing failed');
      if (!f.missing) writeFileSync(f.signed, 'signed fixture');
      return;
    }
    assert.equal(command, 'hdc');
    assert.equal(options.timeout, 120_000);
    assert.equal(options.killSignal, 'SIGKILL');
    assert.deepEqual(argv, ['-t', target, 'install', '-r', f.signed]);
    assert.equal(readFileSync(f.signed, 'utf8'), 'signed fixture');
    assert.deepEqual(readdirSync(dirname(f.signed)).sort(), [f.copy, f.signed].map(s => basename(s)).sort());
    if (f.error) throw f.error;
    return f.answer;
  };
  f.start = (tty = true) => sideload(f.args, run, tty);
  return f;
}

test('sideload signs the checked bytes with an interactive prompt and updates just the selected device', async t => {
  for (const file of [false, true]) {
    const f = fixture(t);
    if (file) f.args[2] = f.sums;
    await f.start();
    assert.deepEqual(f.calls, ['unzip', 'java', 'hdc']);
    assert.equal(existsSync(dirname(f.signed)), false);
  }
});

test('sideload refuses a bad digest, another filename, implicit device, password flags or noninteractive input', async t => {
  for (const problem of ['digest', 'filename', 'target', 'wildcard', 'alias', 'password', 'tty']) {
    const f = fixture(t);
    if (problem === 'digest') f.args[2] = '0'.repeat(64);
    if (problem === 'filename') {
      writeFileSync(f.sums, f.args[2] + '  other.hap\n');
      f.args[2] = f.sums;
    }
    if (problem === 'target') f.args[0] = '-a';
    if (problem === 'wildcard') f.args[0] = 'any';
    if (problem === 'alias') f.args[8] = '-keyPwd';
    if (problem === 'password') f.args.push('--keyPwd', 'dummy');
    await assert.rejects(() => f.start(problem !== 'tty'));
    assert.deepEqual(f.calls, []);
  }
});

test('sideload stops on a foreign bundle, signer failure, missing output or a failed hdc result and removes temporary files', async t => {
  const deviceErrors = ['device', 'ambiguous', 'unconfirmed'];
  for (const problem of ['bundle', 'fail', 'missing', ...deviceErrors]) {
    const f = fixture(t);
    if (problem === 'bundle') f.bundle = 'other.app';
    if (problem === 'fail') f.fail = true;
    if (problem === 'missing') f.missing = true;
    if (problem === 'device') f.answer = '[Failure] install failed.\nAppMod finish';
    if (problem === 'unconfirmed') f.answer = 'AppMod finish';
    if (problem === 'ambiguous') f.answer += '\n[Fail] install failed';
    await assert.rejects(() => f.start());
    assert.deepEqual(f.calls, problem === 'bundle' ? ['unzip'] :
      deviceErrors.includes(problem) ? ['unzip', 'java', 'hdc'] : ['unzip', 'java']);
    assert.equal(existsSync(dirname(f.copy)), false);
  }
});

test('sideload keeps the hdc failure reason even when hdc exits successfully', async t => {
  const f = fixture(t);
  f.answer = '[Fail] install failed due to an incompatible signature.\nAppMod finish';
  await assert.rejects(() => f.start(), /hdc.*incompatible signature/s);
  assert.equal(existsSync(dirname(f.signed)), false);
});

test('sideload reports an hdc timeout with the device output and cleans up', async t => {
  const f = fixture(t);
  f.error = Object.assign(new Error('Command failed: hdc'), {
    killed: true, signal: 'SIGKILL', stdout: '[Fail] device offline', stderr: 'transport stopped',
  });
  await assert.rejects(f.start(), /hdc timed out after 120 seconds.*device offline.*transport stopped/s);
  assert.equal(existsSync(dirname(f.signed)), false);
});

test('sideload does not report a maxBuffer error as an hdc timeout', async t => {
  const f = fixture(t);
  f.error = Object.assign(new Error('stdout maxBuffer length exceeded'), {
    code: 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER',
    killed: true,
    signal: 'SIGKILL',
    stdout: '[Info] noisy device log',
    stderr: '',
  });
  await assert.rejects(f.start(), error => {
    assert.match(error.message, /hdc installation failed.*noisy device log/s);
    assert.doesNotMatch(error.message, /timed out/i);
    return true;
  });
  assert.equal(existsSync(dirname(f.signed)), false);
});

const preview = fileURLToPath(new URL('../../../tools/preview.mjs', import.meta.url));

test('EPERM keeps a preview process group present but still fails for a single process', t => {
  const denied = Object.assign(new Error('Operation not permitted'), { code: 'EPERM' });
  t.mock.method(process, 'kill', () => { throw denied; });
  assert.equal(signalProcess(123, true, 0), true);
  assert.equal(signalProcess(123, true, 'SIGTERM'), true);
  assert.throws(() => signalProcess(123, false, 'SIGTERM'), { code: 'EPERM' });
});

test('preview build extracts source.tar by relative name and cleans up', {
  skip: process.platform === 'win32' && 'Requires POSIX shell stubs',
}, t => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'preview:build-')));
  const bin = mkdtempSync(join(tmpdir(), 'preview-bin-'));
  t.after(() => {
    rmSync(root, { recursive: true, force: true });
    rmSync(bin, { recursive: true, force: true });
  });
  const script = join(root, 'apps/harmonyos/tools/preview.mjs');
  mkdirSync(dirname(script), { recursive: true });
  copyFileSync(preview, script);
  const notes = join(root, 'notes.md');
  writeFileSync(notes, 'preview notes\n');

  const writeStub = (name, body) => {
    const file = join(bin, name);
    writeFileSync(file, `#!/bin/sh\nset -e\n${body}\n`);
    chmodSync(file, 0o700);
  };
  writeStub('git', 'if [ "$1" != "archive" ] || [ "$2" != "--output" ]; then exit 2; fi\nprintf tar > "$3"');
  writeStub('tar',
    'if [ "$1" != "-xf" ] || [ "$2" != "source.tar" ] || [ "$#" -ne 2 ]; then\n' +
    '  echo "unexpected tar args: $*" >&2\n' +
    '  exit 3\n' +
    'fi\n' +
    'test -f source.tar\n' +
    'printf \'{"app":{"signingConfigs":[]}}\' > build-profile.json5\n' +
    'mkdir -p AppScope\n' +
    'printf \'{"app":{}}\' > AppScope/app.json5');
  writeStub('ohpm', 'if [ "$1" != "install" ] || [ "$2" != "--all" ]; then exit 4; fi');
  writeStub('hvigorw',
    'mkdir -p entry/build/default/outputs/default\n' +
    'printf "unsigned hap" > entry/build/default/outputs/default/entry-default-unsigned.hap');

  const result = spawnSync(process.execPath, [script, 'build', '0.2.5', notes], {
    cwd: root,
    stdio: 'pipe',
    encoding: 'utf8',
    timeout: 5000,
    env: { ...process.env, PATH: `${bin}:${process.env.PATH ?? ''}` },
  });
  assert.equal(result.error, undefined);
  assert.equal(result.status, 0, result.stderr);
  const out = join(root, 'out/harmonyos');
  assert.equal(result.stdout.trim(), join(out, '0.2.5'));
  assert.deepEqual(readdirSync(out), ['0.2.5']);
  assert.equal(readFileSync(join(out, '0.2.5/Yuyu-Code-0.2.5-harmonyos-unsigned.hap'), 'utf8'), 'unsigned hap');
  assert.ok(existsSync(join(out, '0.2.5/SHA256SUMS')));
  assert.ok(existsSync(join(out, '0.2.5/harmonyos/latest.json')));
});

test('sideload refuses a redirected terminal before starting any tools', t => {
  const f = fixture(t);
  const result = spawnSync(process.execPath, [preview, 'sideload', ...f.args], {
    stdio: 'pipe', encoding: 'utf8', timeout: 3000, env: { ...process.env, PATH: dirname(f.hap) },
  });
  assert.equal(result.error, undefined);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /interactive terminal/);
  assert.doesNotMatch(result.stderr, /ENOENT/);
});

for (const [step, title] of [
  ['sign', 'Ctrl-C at the SDK prompt removes private HAPs with terminal echo disabled'],
  ['install', 'Ctrl-C during installation removes both temporary HAPs'],
  ['install-int-first', 'sideload reports an interrupt when SIGINT ends hdc before the CLI sees it'],
  ['install-term-first', 'sideload reports an interrupt when SIGTERM ends hdc before the CLI sees it'],
  ['install-hup-first', 'sideload reports an interrupt when SIGHUP ends hdc before the CLI sees it'],
  ['sign-int-first', 'sideload reports an interrupt when SIGINT ends the signer before the CLI sees it'],
  ['sign-exit-first', 'sideload reports an interrupt when the signer exits with 130 before the CLI sees it'],
  ['nonzero', 'sideload reports the failure on stdout when hdc exits non-zero'],
  ['stuck', 'a second interrupt ends an unresponsive hdc before cleanup'],
  ['api-stuck', 'exported sideload reports Interrupted rather than a timeout after a second interrupt'],
  ['build', 'interrupting a preview build removes the temporary source directory'],
  ['build-term', 'SIGTERM during a preview build stops grandchild processes before cleanup'],
  ['build-stuck', 'a second interrupt during a preview build kills unresponsive grandchild processes'],
  ['failure', 'sideload reports an hdc error on stderr even when stdout says success'],
]) {
  test(title, {
    skip: process.platform === 'win32' && 'Requires a POSIX terminal',
  }, () => {
    const helper = fileURLToPath(new URL('./fixtures/sideload-tty.py', import.meta.url));
    execFileSync('python3', [helper, process.execPath, preview, step], { timeout: 6500 });
  });
}
