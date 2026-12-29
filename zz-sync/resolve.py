#!/usr/bin/env python3
"""解带共同祖先的冲突：列、看、取哪边、写入、替换。改文件都走它，不用自己的改文件工具。

在 yuyu-code 工作树的根目录里跑：

  python3 -I zz-sync/resolve.py list <文件或组名>            每个文件还剩几块；给文件就列出每块的编号
  python3 -I zz-sync/resolve.py show <文件> [编号 …]         看冲突：我们改了什么、上游改了什么（不写编号就从头看，太长会分页）
  python3 -I zz-sync/resolve.py show <文件> <编号> --raw     看原样的三段
  python3 -I zz-sync/resolve.py take <文件> <编号 …|all> ours|theirs|ours+theirs|theirs+ours|base
  python3 -I zz-sync/resolve.py put  <文件> <编号> <<'EOF'   用标准输入的内容换掉这一块（连标记一起）
  python3 -I zz-sync/resolve.py sub  <文件> <<'EOF'          改没有标记的地方，一次可以好几处：
      @@@@ old
      原来的几行（必须一字不差，全文件只出现一次）
      @@@@ new
      改成的几行（可以空着，就是删掉）
      @@@@ end

编号由内容算出来，解掉别的块以后不会变。写文件前都先核对，不对就报错，一个字也不写。
"""
import difflib
import hashlib
import pathlib
import re
import sys

HERE = pathlib.Path(__file__).resolve().parent
PAGE = 700


def die(msg):
    print("错：" + msg)
    raise SystemExit(1)


def read(path):
    try:
        return pathlib.Path(path).read_bytes().decode("utf-8")
    except FileNotFoundError:
        die(f"没有这个文件：{path}")
    except UnicodeDecodeError:
        die(f"不是文本文件：{path}")


def write(path, text):
    pathlib.Path(path).write_bytes(text.encode("utf-8"))


class Block:
    __slots__ = ("start", "end", "ours", "base", "theirs", "raw", "id")


def parse(text):
    """按行切。返回行（带换行符）和冲突块；start、end 是行号，左闭右开。"""
    lines = text.splitlines(keepends=True)
    blocks, seen, i = [], {}, 0
    while i < len(lines):
        if not re.match(r"<<<<<<< ", lines[i]):
            i += 1
            continue
        b, part, where = Block(), {"ours": [], "base": [], "theirs": []}, "ours"
        b.start, j = i, i + 1
        while j < len(lines):
            s = lines[j]
            if where == "ours" and s.startswith("|||||||"):
                where = "base"
            elif where in ("ours", "base") and s.rstrip("\r\n") == "=======":
                where = "theirs"
            elif where == "theirs" and s.startswith(">>>>>>> "):
                break
            else:
                part[where].append(s)
            j += 1
        else:
            die(f"第 {i + 1} 行的标记没有收尾，先看一眼这个文件")
        b.end = j + 1
        b.ours, b.base, b.theirs = part["ours"], part["base"], part["theirs"]
        b.raw = lines[b.start : b.end]
        h = hashlib.sha1("".join(b.raw).encode()).hexdigest()[:4]
        seen[h] = seen.get(h, 0) + 1
        b.id = h if seen[h] == 1 else f"{h}-{seen[h]}"
        blocks.append(b)
        i = b.end
    return lines, blocks


def pick(blocks, ids):
    if ids == ["all"]:
        return blocks
    by = {b.id: b for b in blocks}
    miss = [x for x in ids if x not in by]
    if miss:
        die(f"没有这个编号：{' '.join(miss)}。现在有：{' '.join(by) or '一块都没有了'}")
    return [by[x] for x in ids]


def udiff(a, b):
    out = list(difflib.unified_diff([x.rstrip("\r\n") for x in a], [x.rstrip("\r\n") for x in b], lineterm="", n=2))
    return out[2:] if out else ["（没改）"]


def show_block(lines, b, raw):
    out = [f"━━ [{b.id}] 第 {b.start + 1}-{b.end} 行：我们 {len(b.ours)}，底 {len(b.base)}，上游 {len(b.theirs)} 行"]
    before = [x.rstrip("\r\n") for x in lines[max(0, b.start - 4) : b.start]]
    after = [x.rstrip("\r\n") for x in lines[b.end : b.end + 3]]
    out += ["  " + x for x in before]
    if raw or not b.base:
        out += ["┌ 我们"] + [x.rstrip("\r\n") for x in b.ours]
        if raw:
            out += ["├ 底"] + [x.rstrip("\r\n") for x in b.base]
        out += ["├ 上游"] + [x.rstrip("\r\n") for x in b.theirs] + ["└"]
    else:
        out += ["┌ 底 → 我们"] + udiff(b.base, b.ours) + ["├ 底 → 上游"] + udiff(b.base, b.theirs) + ["└"]
    return out + ["  " + x for x in after]


def group_files(name):
    f = HERE / "groups" / f"{name}.txt"
    if not f.is_file():
        return None
    return [x.split("\t")[0] for x in f.read_text().splitlines() if x.strip()]


def cmd_list(args):
    if len(args) != 1:
        die("list 后面写一个文件或组名")
    files = group_files(args[0])
    if files is None:
        _, blocks = parse(read(args[0]))
        for b in blocks:
            print(f"[{b.id}] 第 {b.start + 1}-{b.end} 行：我们 {len(b.ours)}，底 {len(b.base)}，上游 {len(b.theirs)} 行")
        print(f"还剩 {len(blocks)} 块")
        return
    total = 0
    for f in files:
        p = pathlib.Path(f)
        if not p.is_file():
            print(f"（已经没有）\t{f}")
            continue
        try:
            n = len(re.findall(r"(?m)^<<<<<<< ", p.read_bytes().decode("utf-8")))
        except UnicodeDecodeError:
            continue
        total += n
        if n:
            print(f"{n} 块\t{f}")
    print(f"这组还剩 {total} 块")


def cmd_show(args):
    raw = "--raw" in args
    args = [a for a in args if a != "--raw"]
    if not args:
        die("show 后面写文件")
    lines, blocks = parse(read(args[0]))
    if not blocks:
        print("这个文件没有冲突了")
        return
    chosen = pick(blocks, args[1:]) if len(args) > 1 else blocks
    used = 0
    for k, b in enumerate(chosen):
        part = show_block(lines, b, raw)
        if used and used + len(part) > PAGE:
            print(f"…后面还有 {len(chosen) - k} 块，接着看：show {args[0]} {' '.join(x.id for x in chosen[k:])}")
            break
        print("\n".join(part))
        used += len(part)
    print(f"（这个文件一共还剩 {len(blocks)} 块）")


def replace(path, lines, blocks, new):
    """new：编号 → 换上去的那些行。"""
    out, at = [], 0
    for b in blocks:
        if b.id in new:
            out += lines[at : b.start] + new[b.id]
            at = b.end
    text = "".join(out + lines[at:])
    write(path, text)
    left = len(parse(text)[1])
    print(f"改好 {len(new)} 块，这个文件还剩 {left} 块")


def cmd_take(args):
    ways = {
        "ours": lambda b: b.ours,
        "theirs": lambda b: b.theirs,
        "base": lambda b: b.base,
        "ours+theirs": lambda b: b.ours + b.theirs,
        "theirs+ours": lambda b: b.theirs + b.ours,
    }
    if len(args) < 3 or args[-1] not in ways:
        die("写法：take <文件> <编号 …|all> ours|theirs|ours+theirs|theirs+ours|base")
    lines, blocks = parse(read(args[0]))
    replace(args[0], lines, blocks, {b.id: ways[args[-1]](b) for b in pick(blocks, args[1:-1])})


def cmd_put(args):
    if len(args) != 2:
        die("写法：put <文件> <编号> <<'EOF'")
    lines, blocks = parse(read(args[0]))
    b = pick(blocks, [args[1]])[0]
    body = sys.stdin.read()
    if re.search(r"(?m)^(<<<<<<< |\|\|\|\|\|\|\||>>>>>>> )", body):
        die("写入的内容里还有冲突标记")
    if body and not body.endswith("\n"):
        body += "\n"
    if any(x.endswith("\r\n") for x in b.raw):
        body = body.replace("\r\n", "\n").replace("\n", "\r\n")
    replace(args[0], lines, blocks, {b.id: body.splitlines(keepends=True)})


def cmd_sub(args):
    if len(args) != 1:
        die("写法：sub <文件> <<'EOF'")
    text, script = read(args[0]), sys.stdin.read()
    pairs, where, old, new = [], None, [], []
    for s in script.splitlines(keepends=True):
        tag = s.strip()
        if tag == "@@@@ old" and where is None:
            where, old, new = "old", [], []
        elif tag == "@@@@ new" and where == "old":
            where = "new"
        elif tag == "@@@@ end" and where == "new":
            pairs.append(("".join(old), "".join(new)))
            where = None
        elif where == "old":
            old.append(s)
        elif where == "new":
            new.append(s)
        elif tag:
            die(f"这一行不在 old / new 里：{tag[:80]}")
    if where is not None or not pairs:
        die("每一处都要有 @@@@ old、@@@@ new、@@@@ end")
    for k, (a, b) in enumerate(pairs, 1):
        if not a.strip():
            die(f"第 {k} 处的 old 是空的")
        n = text.count(a)
        if n != 1:
            hint = ""
            if n == 0:
                first = next(x for x in a.splitlines() if x.strip()).strip()
                near = [str(i) for i, x in enumerate(text.splitlines(), 1) if first in x][:6]
                hint = f"。第一行出现在：{'、'.join(near)} 行" if near else "。第一行也找不到"
            die(f"第 {k} 处的 old 在文件里出现 {n} 次，要正好一次{hint}。什么都没改")
        text = text.replace(a, b)
    write(args[0], text)
    print(f"改好 {len(pairs)} 处")


def main():
    cmds = {"list": cmd_list, "show": cmd_show, "take": cmd_take, "put": cmd_put, "sub": cmd_sub}
    if len(sys.argv) < 2 or sys.argv[1] not in cmds:
        print(__doc__)
        raise SystemExit(2)
    cmds[sys.argv[1]](sys.argv[2:])


if __name__ == "__main__":
    main()
