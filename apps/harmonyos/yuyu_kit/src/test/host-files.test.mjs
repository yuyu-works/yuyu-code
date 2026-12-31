import test from 'node:test';
import assert from 'node:assert/strict';
import { HostFilesState, uploadDestination } from '../../../entry/src/main/ets/state/HostFilesState.ts';
import { HostCallError } from '../../../entry/src/main/ets/state/HostSessions.ts';
import { LiveSessions } from '../../../entry/src/main/ets/state/LiveSessions.ts';
import { hostFolderJoin, MAX_UPLOAD_BYTES } from '../main/ets/index.ts';

const fail = code => Object.assign(new Error(code), { code });
const file = (folder, name = '鱼 #1.txt') => ({
  path: hostFolderJoin(folder, name), name, kind: 'file', size: 5, mtimeMs: 12,
  readable: true, writable: true, hidden: false,
});
const listing = path => ({ path, entries: [file(path)], parent: '/', truncated: false });

function phone(host = 'mac', home = '/Users/鱼', platform = 'darwin') {
  const calls = [];
  const wire = new LiveSessions(host, host);
  const client = {
    wire,
    async call(request, bytes) {
      const { method, params } = request;
      calls.push({ method, params, bytes });
      const result = await f.answer(method, params);
      return wire.receive({ type: 'response', id: request.id, result });
    },
  };
  let listener;
  const f = {
    gen: 1, online: true, calls, projects: [{ path: home }],
    answer: (method, params) => {
      if (method === 'fs.roots') return {
        home, sep: platform === 'win32' ? '\\' : '/', roots: [{ label: 'Home', path: home, kind: 'home' }],
      };
      if (method === 'fs.stat') throw fail('not_found');
      if (method === 'fs.listDir') return listing(params.path);
      throw fail('unexpected');
    },
    requireHostClient: id => {
      assert.equal(id, host);
      if (!f.online) throw new Error('offline');
      return client;
    },
    hostOnline: () => f.online,
    hostConnectionGeneration: () => f.gen,
    onHostConnectionChange: fn => { listener = fn; return () => { listener = undefined; }; },
    projectsForHost: () => f.projects,
    hostById: () => ({ platform }),
    connect: online => { f.online = online; f.gen++; listener?.(host); },
    changes: () => calls.filter(c => !['fs.roots', 'fs.listDir', 'fs.stat', 'fs.read'].includes(c.method)),
  };
  f.state = new HostFilesState(f, host, () => {});
  return f;
}

const settle = () => new Promise(resolve => setImmediate(resolve));

test('home, parent and crumbs retain Windows drives, UNC shares, macOS and Linux names', async () => {
  for (const [platform, root, sep] of [
    ['win32', 'C:\\', '\\'], ['win32', '\\\\server\\share\\', '\\'], ['darwin', '/', '/'], ['linux', '/', '/'],
  ]) {
    const home = root + '资料 #1' + sep + '子 目录';
    const f = phone('host', home, platform);
    await f.state.start();
    assert.equal(f.state.path, home);
    assert.equal(f.state.parent(), root + '资料 #1');
    assert.deepEqual(f.state.crumbs().map(c => c.name), [root, '资料 #1', '子 目录']);
    await f.state.list(root);
    assert.equal(f.state.parent(), undefined);
    const base = f.answer;
    f.answer = (m, p) => m === 'fs.mkdir' ? null : base(m, p);
    await f.state.name(null, '新 #1');
    assert.equal(f.changes()[0].params.path, root + '新 #1');
    assert.equal(f.changes()[0].params.parent, root);
  }
});

test('uploads use the innermost project and a relative name without interpreting # or spaces', () => {
  for (const [folder, paths, expected] of [
    ['/p/里 #/下', ['/p', '/p/里 #/'], '下/'],
    ['/p', ['/'], 'p/'],
    ['C:\\P\\a #\\里', ['C:\\', 'c:/p/a #'], '里/'],
    ['\\\\server\\share\\家', ['\\\\SERVER\\Share'], '家/'],
    ['/Users/a', ['/Users/a'], ''],
  ]) {
    const projects = paths.map(path => ({ path })).reverse();
    assert.deepEqual(uploadDestination(folder, projects, '鱼 #1'), { projectPath: paths.at(-1), path: expected + '鱼 #1' });
  }
  for (const folder of ['/p2', '/P', '/p/../other', '/p/./bad']) {
    assert.equal(uploadDestination(folder, [{ path: '/p' }], 'x'), undefined);
  }
  for (const name of ['../a', '..', '', 'x\\a', 'a/b', 'a\0b']) {
    assert.equal(uploadDestination('/p', [{ path: '/p' }], name), undefined);
  }
});

test('late listings cannot replace another folder, a newer visit or another computer', async () => {
  const f = phone();
  await f.state.start();
  const base = f.answer;
  const first = Promise.withResolvers();
  f.answer = () => first.promise;
  const slow = f.state.list('/old');
  f.answer = base;
  await f.state.list('/new');
  await f.state.list('/old', true);
  assert.equal(f.calls.at(-1).params.includeHidden, true);
  first.resolve({ ...listing('/old'), entries: [] });
  await slow;
  assert.equal(f.state.entries[0]?.path, '/old/鱼 #1.txt');
  const next = Promise.withResolvers();
  f.answer = () => next.promise;
  const last = f.state.list('/late');
  f.state.close();
  const other = phone('other', '/home');
  await other.state.start();
  next.resolve(listing('/late'));
  await last;
  assert.equal(f.state.entries.length, 0);
  assert.equal(other.state.entries[0].path, '/home/鱼 #1.txt');
});

test('forbidden is distinct from empty and truncation keeps the actual count', async () => {
  const f = phone();
  await f.state.start();
  f.answer = () => { throw fail('forbidden'); };
  await f.state.list('/private');
  assert.equal(f.state.error, 'forbidden');
  assert.equal(f.state.entries.length, 0);
  f.answer = () => ({ ...listing('/many'), entries: Array.from({ length: 5000 }, (_, i) => file('/many', String(i))), truncated: true });
  await f.state.list('/many');
  assert.equal(f.state.error, '');
  assert.equal(f.state.entries.length, 5000);
  assert.equal(f.state.truncated, true);
  assert.equal(f.calls.at(-1).params.limit, 5000);
});

test('mkdir and rename never invent a free name or act on a previous folder', async () => {
  const f = phone();
  await f.state.start();
  const old = f.state.entries[0];
  await f.state.name(null, old.name);
  assert.equal(f.state.error, 'conflict');
  await f.state.name(null, '../other');
  assert.equal(f.state.error, 'invalidName');
  assert.equal(f.changes().length, 0);
  const base = f.answer;
  f.answer = () => { throw fail('conflict'); };
  await f.state.name(old, '同名 #');
  assert.equal(f.state.error, 'conflict');
  assert.deepEqual(f.changes().map(c => c.params), [{ from: old.path, to: '/Users/鱼/同名 #' }]);
  f.answer = base;
  await f.state.list('/other');
  await f.state.name(old, 'bad');
  assert.equal(f.changes().length, 1);
});

test('trash requires consent and only unavailable plus a second yes permanently deletes', async () => {
  for (const [code, yes, expected] of [
    ['unavailable', 0, 0], ['unavailable', 1, 1], ['unavailable', 2, 2], ['forbidden', 2, 1], ['', 2, 1],
  ]) {
    const f = phone();
    await f.state.start();
    const original = f.answer;
    const prompts = [];
    const entry = f.state.entries[0];
    f.answer = (m, p) => {
      if (m !== 'fs.delete') return original(m, p);
      if (code && !p.permanently) throw fail(code);
      return null;
    };
    await f.state.remove(entry, async action => { prompts.push(action); return prompts.length <= yes; });
    assert.deepEqual(prompts, code === 'unavailable' && yes > 0 ? ['trash', 'permanent'] : ['trash']);
    assert.deepEqual(f.changes().map(c => c.params),
      [{ paths: [entry.path] }, { paths: [entry.path], permanently: true }].slice(0, expected));
  }
});

test('a late permanent confirmation cannot cross folders or connections', async () => {
  for (const change of ['connection', 'folder', 'close']) {
    const f = phone();
    await f.state.start();
    const base = f.answer;
    f.answer = (m, p) => { if (m === 'fs.delete') throw fail('unavailable'); return base(m, p); };
    await f.state.remove(f.state.entries[0], async action => {
      if (action === 'permanent') {
        if (change === 'connection') { f.connect(false); f.connect(true); }
        if (change === 'folder') await f.state.list('/new');
        if (change === 'close') f.state.close();
      }
      return true;
    });
    assert.equal(f.changes().length, 1);
  }
});

test('uploads send bytes separately, stay under 20 MiB and replace only after a fresh yes', async () => {
  for (const response of ['cancel', 'yes', 'offline', 'moved', 'oversize', 'noProject', 'success']) {
    const f = phone();
    await f.state.start();
    const base = f.answer;
    const bytes = new Uint8Array(response === 'oversize' ? MAX_UPLOAD_BYTES + 1 : 1);
    if (response === 'noProject') f.projects = [];
    f.answer = (m, p) => {
      if (m !== 'files.upload') return base(m, p);
      if (!p.replace && response !== 'success') throw fail('conflict');
      return null;
    };
    const prompts = [];
    await f.state.upload(async () => ({ name: '鱼 #1', bytes }), async action => {
      prompts.push(action);
      if (response === 'offline') { f.connect(false); f.connect(true); }
      if (response === 'moved') f.projects = [{ path: '/Users' }];
      return response !== 'cancel';
    });
    const sent = f.changes();
    if (response === 'oversize' || response === 'noProject') {
      assert.equal(sent.length, 0);
      if (response === 'oversize') assert.equal(f.state.error, 'tooLarge');
      continue;
    }
    assert.deepEqual(prompts, response === 'success' ? [] : ['replace']);
    const params = { projectPath: '/Users/鱼', path: '鱼 #1', source: { bytes: null } };
    assert.deepEqual(sent.map(c => c.params), response === 'yes' ? [params, { ...params, replace: true }] : [params]);
    assert.ok(sent.every(c => c.bytes === bytes));
  }
});

test('a file change refused before sending reports offline without a missing receipt', async () => {
  const f = phone();
  await f.state.start();
  f.answer = () => { throw new Error('offline'); };
  await f.state.name(f.state.entries[0], 'new');
  assert.equal(f.state.error, 'offline');
  assert.equal(f.state.uncertain, false);
});

test('the host saying offline cannot clear an in-flight file receipt as unsent', async () => {
  const f = phone();
  await f.state.start();
  const refusal = new HostCallError('offline', 'Remote folder offline');
  f.answer = () => { throw refusal; };
  const pending = [];
  const editor = f.state.editor(f.state.entries[0]);
  await assert.rejects(editor.write('new', 'old', flag => pending.push(flag)), error => error === refusal);
  assert.deepEqual(pending, [true]);
});

test('lost mutation receipts stay uncertain and reconnect refreshes only the current directory', async () => {
  for (const action of ['rename', 'delete', 'upload', 'write']) {
    const f = phone();
    await f.state.start();
    const base = f.answer;
    const blocked = Promise.withResolvers();
    const entry = f.state.entries[0];
    f.answer = (m, p) => m === 'fs.listDir' || m === 'fs.roots' ? base(m, p) : blocked.promise;
    const yes = async () => true;
    const call = action === 'rename' ? f.state.name(entry, 'new') :
      action === 'delete' ? f.state.remove(entry, yes) :
      action === 'upload' ? f.state.upload(async () => ({ name: 'a', bytes: Uint8Array.of(1) }), yes) :
      f.state.editor(entry).write('new', 'old').catch(e => e);
    await settle();
    assert.equal(f.changes().length, 1);
    f.connect(false);
    blocked.reject(new Error('Request cancelled'));
    await call;
    assert.equal(f.state.uncertain, true);
    f.connect(true);
    await settle();
    assert.equal(f.calls.at(-1).method, 'fs.listDir');
    assert.equal(f.calls.at(-1).params.path, '/Users/鱼');
    assert.equal(f.changes().length, 1);
    assert.equal(f.state.uncertain, true);
    assert.equal(f.state.busy, false);
  }
});

test('the host editor requires a version, keeps conflicts and consumes explicit overwrite once', async () => {
  const f = phone();
  await f.state.start();
  const entry = f.state.entries[0];
  const io = f.state.editor(entry);
  const base = f.answer;
  f.answer = (m, p) => {
    if (m === 'fs.read') return { kind: 'text', path: entry.path, editable: true, text: 'old', version: 'v1' };
    if (m === 'fs.write') {
      if (p.version === 'v1') throw fail('conflict');
      return { version: 'v2', size: 4 };
    }
    return base(m, p);
  };
  assert.equal((await io.read()).version, 'v1');
  assert.equal(f.calls.at(-1).params.asText, true);
  await assert.rejects(io.write('mine', ''));
  await assert.rejects(io.write('mine', null));
  await assert.rejects(io.write('mine', 'v1'), /conflict/);
  assert.deepEqual(f.changes().map(c => c.params.version), ['v1']);
  assert.deepEqual(await io.write('mine', null), { version: 'v2', size: 4 });
  await assert.rejects(io.write('mine', null));
  assert.deepEqual(f.changes().map(c => c.params.version), ['v1', null]);
  await assert.rejects(io.write('mine', 'v1'), /conflict/);
  f.connect(false);
  f.connect(true);
  await settle();
  await assert.rejects(io.write('mine', null));
  assert.equal(f.changes().length, 3);
});

test('downloads discard short, empty, failed, changed or stale streams before export', async () => {
  for (const mode of ['append', 'rewrite', 'replace', 'conflict', 'failed', 'empty', 'size', 'offset', 'short', 'disk', 'stale', 'ok', 'zero']) {
    const f = phone();
    await f.state.start();
    const entry = f.state.entries[0];
    if (mode === 'zero') entry.size = 0;
    const parts = [];
    let discarded = false;
    const base = f.answer;
    f.answer = async (m, p) => {
      if (m !== 'file.read') return base(m, p);
      if (p.offset === 0 && p.length === 3) {
        assert.equal(mode, 'append');
        return { kind: 'granted', size: 6, offset: 0, length: 3,
          fileId: 'first', mtimeMs: 200, bytes: Buffer.alloc(3, 7).toString('base64url') };
      }
      assert.equal(p.length, p.offset ? 2 : 2 * 1024 * 1024);
      if (p.offset > 0) {
        if (mode === 'conflict') throw fail('conflict');
        if (mode === 'failed') throw fail('offline');
        if (mode === 'stale') await f.state.list('/new');
      }
      const count = mode === 'zero' ? 0 : p.offset === 0 ? 3 : mode === 'empty' ? 0 : 2;
      return { kind: 'granted', size: p.offset && mode === 'size' ? 4 : entry.size + (p.offset && mode === 'append' ? 1 : 0),
        fileId: p.offset && mode === 'replace' ? 'next' : 'first',
        mtimeMs: p.offset && ['append', 'rewrite'].includes(mode) ? 200 : 100,
        offset: p.offset && mode === 'offset' ? 1 : p.offset, length: count,
        bytes: Buffer.alloc(count, 7).toString('base64url') };
    };
    const ok = await f.state.download(entry, {
      async write(bytes) { parts.push(bytes.length); return mode === 'short' ? 1 : bytes.length; },
      async finish() { return mode === 'disk' ? 4 : parts.reduce((a, b) => a + b, 0); },
      async discard() { discarded = true; },
    });
    assert.equal(ok, ['ok', 'zero', 'append'].includes(mode), mode);
    assert.equal(discarded, !ok, mode);
    if (mode === 'ok' || mode === 'append') assert.deepEqual(parts, [3, 2]);
    const reasons = { rewrite: 'fileChanged', replace: 'fileChanged', conflict: 'fileChanged',
      failed: 'offline', size: 'fileChanged', short: 'localWrite', disk: 'localWrite' };
    if (!ok && mode !== 'stale') assert.equal(f.state.error, reasons[mode] ?? 'incomplete', mode);
  }
});

for (const change of ['grown with a changed tail', 'same size with a middle edit']) {
  test('rejects a download ' + change, async () => {
    const f = phone();
    await f.state.start();
    const size = 160 * 1024;
    const original = Buffer.alloc(size + 1, 7);
    const grew = change.startsWith('grown');
    const edited = grew ? Buffer.concat([original, Buffer.of(8)]) : Buffer.from(original);
    edited[grew ? size - 1 : 80 * 1024] = 9;
    const reads = [];
    f.answer = async (_, p) => {
      const first = reads.length === 0;
      const data = first ? original : edited;
      reads.push([p.offset, p.length]);
      const bytes = data.subarray(p.offset, first ? size : p.offset + p.length);
      return { kind: 'granted', size: data.length, mtimeMs: first ? 100 : 200, offset: p.offset,
        length: bytes.length, bytes: bytes.toString('base64url') };
    };
    let discarded = false;
    const ok = await f.state.download(f.state.entries[0], {
      async write(bytes) { return bytes.length; }, async finish() { return original.length; },
      async discard() { discarded = true; },
    });
    assert.equal(ok, false);
    assert.equal(f.state.error, 'fileChanged');
    assert.equal(discarded, true);
    assert.deepEqual(reads.slice(2), grew ? [[0, 65536], [size - 65536, 65536]] : []);
  });
}

test('a hidden or truncated existing folder is not a successful mkdir', async () => {
  const f = phone();
  await f.state.start();
  const base = f.answer;
  f.answer = (m, p) => m === 'fs.stat' ? { path: p.path, kind: 'dir' } : base(m, p);
  await f.state.name(null, '.already');
  assert.equal(f.state.error, 'conflict');
  assert.equal(f.calls.at(-1).method, 'fs.stat');
});

test('a short chunk is discarded even when a later chunk could fill the gap', async () => {
  const f = phone();
  await f.state.start();
  f.answer = (_, p) => ({ kind: 'granted', size: 5, offset: p.offset,
    length: 5 - p.offset, bytes: p.offset === 0 ? 'AQID' : 'BAU' });
  let writes = 0;
  assert.equal(await f.state.download(f.state.entries[0], {
    write: async bytes => { writes++; return bytes.length; }, finish: async () => 5, discard: async () => {},
  }), false);
  assert.equal(writes, 0);
});

test('a mismatched listing or entry cannot redirect an operation away from the open folder', async () => {
  const f = phone();
  await f.state.start();
  f.answer = () => listing('/other');
  await f.state.list('/p');
  assert.equal(f.state.listed, false);
  f.answer = () => ({ ...listing('/p'), entries: [file('/other')] });
  await f.state.list('/p');
  assert.equal(f.state.listed, false);
});

for (const [projectPath, folder, expected] of [
  ['C:\\İ', 'C:\\İ\\X', 'C:\\İ\\X\\a.txt'],
  ['\\\\server\\İ', '\\\\server\\İ\\X', '\\\\server\\İ\\X\\a.txt'],
  ['c:/Repo/', 'C:\\repo\\X', 'c:\\Repo\\X\\a.txt'],
]) {
  test('upload confirmation follows the wire target under ' + projectPath, async () => {
    const f = phone('win', folder, 'win32');
    f.projects = [{ path: projectPath }];
    await f.state.start();
    const base = f.answer;
    f.answer = (m, p) => {
      if (m !== 'files.upload') return base(m, p);
      if (!p.replace) throw fail('conflict');
      return null;
    };
    const prompts = [];
    await f.state.upload(async () => ({ name: 'a.txt', bytes: Uint8Array.of(1) }),
      async (action, path) => { prompts.push([action, path]); return true; });
    const params = { projectPath, path: 'X/a.txt', source: { bytes: null } };
    assert.deepEqual(f.changes().map(c => c.params), [params, { ...params, replace: true }]);
    assert.deepEqual(prompts, [['replace', expected]]);
  });
}
