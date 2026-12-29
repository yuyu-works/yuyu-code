#!/usr/bin/env python3
"""同步上游分组解冲突，交之前自己过一遍：标记清没清、动没动别组的文件、语法对不对、两边加的行少没少。

在自己的 yuyu-code 工作树里跑（没提交的改动也算在内）：
  python3 -I zz-sync/check.py <组名>

它从旁边的 refs.tsv（端、我们合并前的提交、改名后的底、改名后的目标、装好依赖的目录，制表符隔开）和
groups/<组名>.txt（路径、块数、种类）读要比什么。
「没了」是整棵树里都找不到的行，要逐条说清为什么；「挪走了」是别的文件里有同样的一行，扫一眼就行。
有标记、动了别组的文件、语法错，退出码是 1；少了行不算错，由人判断。"""
import collections
import json
import os
import re
import subprocess
import sys
from pathlib import Path

MARK = re.compile(r'^(<{7} |\|{7} |>{7} )', re.M)
CODE = {'.ts', '.tsx', '.mjs', '.js', '.css', '.json', '.swift', '.kt', '.kts', '.ets', '.xml', '.md', '.yml', '.html'}
MOST = 60   # 一个文件最多印这么多行，多的只报数


def git(*args):
    return subprocess.run(['git', *args], capture_output=True).stdout.decode('utf-8', 'replace')


def count(text):
    return collections.Counter(s for s in (x.strip() for x in text.splitlines()) if len(s) > 6)


def here(path):
    try:
        return Path(path).read_text('utf-8')
    except (OSError, UnicodeDecodeError):
        return ''


def everywhere(tops):
    """整棵树里现在有的行。带标记的文件不算，里面两边的都有。"""
    seen = set()
    for path in git('ls-files', '--', *tops).splitlines():
        if Path(path).suffix in CODE:
            text = here(path)
            if not MARK.search(text):
                seen.update(count(text))
    return seen


def syntax(paths, deps):
    bad = []
    swift = [p for p in paths if p.endswith('.swift')]
    if swift:
        run = subprocess.run(['xcrun', 'swiftc', '-frontend', '-parse', *swift], capture_output=True, text=True)
        found = [x for x in run.stderr.splitlines() if ': error:' in x]
        bad += found
        if run.returncode and not found:   # 没跑起来，不是代码的错
            print('Swift 语法没查成：', run.stderr.strip()[-200:])
    script = [p for p in paths if p.endswith(('.ts', '.tsx', '.mjs', '.js'))]
    if script and deps:
        code = ("const ts=require(process.argv[1]);const fs=require('fs');for(const p of process.argv.slice(2)){"
                "const r=ts.transpileModule(fs.readFileSync(p,'utf8'),{fileName:p,reportDiagnostics:true,compilerOptions:{jsx:4,target:99,module:99}});"
                "for(const d of r.diagnostics){const at=d.file.getLineAndCharacterOfPosition(d.start);"
                "console.log(p+':'+(at.line+1)+': '+ts.flattenDiagnosticMessageText(d.messageText,' '))}}")
        run = subprocess.run(['node', '-e', code, os.path.join(deps, 'node_modules/typescript'), *script], capture_output=True, text=True)
        bad += run.stdout.splitlines()
        if run.returncode:
            print('TypeScript 语法没查成：', run.stderr.strip()[-200:])
    for p in paths:
        if p.endswith('.json'):
            try:
                json.loads(here(p), object_pairs_hook=lambda pairs, p=p: twice(pairs, p, bad))
            except ValueError as e:
                bad.append(f'{p}: {e}')
    return bad


def twice(pairs, path, bad):
    for key, n in collections.Counter(k for k, _ in pairs).items():
        if n > 1:
            bad.append(f'{path}: 「{key}」写了 {n} 遍')
    return dict(pairs)


def opened():
    """自己的分支是从哪个提交开出来的：和各条 sync/ 分支的共同祖先里，离现在最近的那个。"""
    refs = git('for-each-ref', '--format=%(refname)', 'refs/heads/sync-112-work/').split()
    found = [x for x in (git('merge-base', 'HEAD', ref).strip() for ref in refs) if x]
    return min(found, key=lambda x: int(git('rev-list', '--count', f'{x}..HEAD') or 0), default='')


ENDS = {'ios': 'ios', 'android': 'android', 'harmonyos': 'harmonyos'}


def main(name):
    here_dir = Path(__file__).resolve().parent
    mine = [x.split('\t')[0] for x in (here_dir / 'groups' / f'{name}.txt').read_text('utf-8').splitlines() if x.strip()]
    _, ours, base, tip, deps = next(x for x in (y.split('\t') for y in (here_dir / 'refs.tsv').read_text('utf-8').splitlines()) if x[0] == ENDS.get(name, 'main'))
    marked = {p: len(re.findall(r'^<{7} ', here(p), re.M)) for p in mine if MARK.search(here(p))}
    start = opened()
    changed = set(git('diff', '--name-only', start).splitlines()) | set(git('ls-files', '--others', '--exclude-standard').splitlines()) if start else set()
    outside = sorted(p for p in changed - set(mine) if not p.startswith('zz-sync/'))
    tops = sorted({p.split('/')[0] if not p.startswith(('apps/', 'services/')) else '/'.join(p.split('/')[:2]) for p in mine})
    tree = everywhere(tops)
    gone = moved = 0
    for path in mine:
        if path in marked:
            continue
        b, t, o = (count(git('show', f'{ref}:{path}')) for ref in (base, tip, ours))
        text = here(path)
        m = count(text)
        found = [('我们加的', s) for s in o if o[s] > b[s] and m[s] - t[s] < o[s] - b[s]]
        found += [('上游加的', s) for s in t if t[s] > b[s] and m[s] - o[s] < t[s] - b[s]]
        back = [('我们删的，回来了', s) for s in b if o[s] < b[s] and m[s] - o[s] > max(0, t[s] - b[s])] if o else []
        lost = [(w, s) for w, s in found if s not in tree]
        gone += len(lost)
        moved += len(found) - len(lost)
        if lost or back:
            print(f"## {path}{'' if os.path.exists(path) else '（已删）'}：没了 {len(lost)}，挪走了 {len(found) - len(lost)}，回来了 {len(back)}")
            for what, s in (lost + back)[:MOST]:
                print(f'  {what}：{s[:170]}')
            if len(lost + back) > MOST:
                print(f'  …还有 {len(lost + back) - MOST} 行')
    bad = syntax([p for p in mine if os.path.exists(p) and p not in marked], deps)
    print(f'\n{len(mine)} 个文件：还有标记的 {len(marked)} 个（{sum(marked.values())} 块）；没了 {gone} 行，挪走了 {moved} 行；语法错 {len(bad)} 处；动了组外的 {len(outside)} 个')
    for p, n in marked.items():
        print(f'  还有标记：{p}（{n} 块）')
    for x in bad[:MOST]:
        print(f'  语法：{x}')
    for p in outside[:MOST]:
        print(f'  组外：{p}')
    return 1 if marked or bad or outside else 0


if __name__ == '__main__':
    if len(sys.argv) != 2:
        sys.exit(__doc__)
    sys.exit(main(sys.argv[1]))
