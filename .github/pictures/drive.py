#!/usr/bin/env python3
"""Photographs one scene of the new Routines page. usage: drive.py <serial> <scene>, or drive.py list <part>"""
import datetime as dt, os, re, subprocess, sys, time, traceback, xml.etree.ElementTree as ET
SER, PART = sys.argv[1:3]
T = os.environ.get("SHOTS", "/tmp"); OUT = T + "/png"; os.makedirs(OUT, exist_ok=True)
PKG = "com.anzhiyu.yuyucode.android"; MAIN = f"{PKG}/{PKG}.launcher.DefaultIcon"
START = time.time(); MISSED = []; SIZE = [1080, 2400]; DENSITY = [420]
CLOCK = int(dt.datetime(2026, 12, 24, 14, 33, tzinfo=dt.timezone(dt.timedelta(hours=8))).timestamp())
def log(*a): print(f"[{time.time()-START:6.1f}]", *a, flush=True)
def lost():
    log("LOST the emulator"); os._exit(42)
def adb(*a, raw=False, t=60):
    try: r = subprocess.run(["adb", "-s", SER, *a], capture_output=True, timeout=t)
    except subprocess.TimeoutExpired: return lost()
    if r.returncode and re.search(rb"not found|offline|closed|no devices", r.stderr): lost()
    return r.stdout if raw else r.stdout.decode("utf8", "replace")
def sh(cmd, t=60): return adb("shell", cmd, t=t)
def tree():
    for _ in range(4):
        sh("rm -f /sdcard/u.xml; uiautomator dump /sdcard/u.xml >/dev/null 2>&1"); x = adb("shell", "cat /sdcard/u.xml").strip()
        if x.startswith("<"): return [n for n in ET.fromstring(x).iter("node")]
        time.sleep(0.5)
    return []
def box(n):
    m = re.match(r"\[(-?\d+),(-?\d+)\]\[(-?\d+),(-?\d+)\]", n.get("bounds", ""))
    return tuple(map(int, m.groups())) if m else (0, 0, 0, 0)
def nodes(): return [(t, box(n)) for n in tree() for t in (n.get("text"), n.get("content-desc")) if t]
def shot(name, wait=0.5, words=False):
    time.sleep(wait); b = adb("exec-out", "screencap", "-p", raw=True); b or lost(); open(f"{OUT}/{name}.png", "wb").write(b); log("shot", name, len(b))
    if words: check(name)
def check(tag):
    """The words on the screen, and what a finger or a screen reader would trip over."""
    ns = tree(); dp = DENSITY[0] / 160; words = []
    for n in ns:
        for t in (n.get("text"), n.get("content-desc")):
            if t and (not words or words[-1] != t): words.append(t.replace("\n", " ")[:90])
        if n.get("clickable") == "true":
            a, b, c, d = box(n); w, h = (c - a) / dp, (d - b) / dp
            inside = b > SIZE[1] * .08 and d < SIZE[1] * .9 and w > 0 and h > 0
            if inside and (w < 43.5 or h < 43.5): log("SMALL", tag, f"{w:.0f}x{h:.0f}", (n.get("text") or n.get("content-desc") or "?")[:40])
    log(tag + ":", " / ".join(words))
def find(rx, last=False, ns=None):
    hit = [b for t, b in (ns or nodes()) if re.search(rx, t) and b[3] > b[1]]
    return (hit[-1] if last else hit[0]) if hit else None
def mid(b): return (b[0] + b[2]) // 2, (b[1] + b[3]) // 2
def tap(rx, tries=3, last=False, hold=False, need=True):
    for _ in range(tries):
        b = find(rx, last)
        if b:
            x, y = mid(b); sh(f"input swipe {x} {y} {x} {y} 700" if hold else f"input tap {x} {y}"); log("tap", rx, x, y); time.sleep(0.9); return b
        time.sleep(0.6)
    if need: log("MISS", rx); MISSED.append(rx)
    return None
def back(): sh("input keyevent 4"); time.sleep(0.9)
def drag(dy, times=1):
    x, top, low = SIZE[0] // 2, int(SIZE[1] * .3), int(SIZE[1] * .75)
    for _ in range(times):
        a, b = (low, max(top, low - abs(dy))) if dy > 0 else (top, min(low, top + abs(dy)))
        sh(f"input swipe {x} {a} {x} {b} 600"); time.sleep(0.7)
def seek(rx, dy=700, tries=10):
    """Scrolls until the words are on the middle of the screen, away from the bars."""
    for _ in range(tries):
        b = find(rx)
        if b and SIZE[1] * .12 < b[1] and b[3] < SIZE[1] * .84: return b
        drag(dy)
    log("MISS", rx); MISSED.append(rx); return None
def go(rx, **k): return seek(rx) and tap(rx, **k)
def dark(on): sh(f"cmd uimode night {'yes' if on else 'no'}"); time.sleep(1.2)
def font(x): sh(f"settings put system font_scale {x}"); time.sleep(1)
def size(w, h, d):
    SIZE[:] = [w, h]; DENSITY[0] = d; sh(f"wm size {w}x{h}; wm density {d}"); time.sleep(2)
SKIP = r"^(Skip version|Skip this version|跳过此版本|跳过这个版本|跳过版本)$"
READY = r"个开着|\d+ on\b|都关着|All off|从例子开始|Start with an example|没读到|正在读|Reading|添加电脑|Add a computer|离线了"
def start(scene, lang="zh", want=READY, extra="--ez yuyu_routine_cards true", host="", wait=1.5):
    sh(f"cmd locale set-app-locales {PKG} --locales {'zh-Hans' if lang == 'zh' else 'en'}; am force-stop {PKG}")
    sh(f"date @{CLOCK} >/dev/null 2>&1 || cmd alarm set-time {CLOCK}000 >/dev/null 2>&1")
    sh(f"run-as {PKG} rm -f shared_prefs/kettu_app_prefs.xml")
    sh(f"run-as {PKG} sh -c 'rm -rf files/demo; mkdir -p files/demo; cp -r /data/local/tmp/scenes/{scene}/* files/demo/'")
    sh(f"am start -W -n {MAIN} --ez kettu_demo true {extra} --es open_routines_host_id '{host}'")
    for _ in range(25):
        ns = nodes()
        if any(re.search(SKIP, t) for t, _ in ns): tap(SKIP, 1); continue
        if any("isn't responding" in t or "没有响应" in t for t, _ in ns): log("hung"); tap(r"^(Wait|等待)$", 1); time.sleep(2); continue
        if any(re.search(want, t) for t, _ in ns): time.sleep(wait); log("open", scene, lang, sh("date").strip()); return True
        time.sleep(1)
    log("NOT OPEN", scene, lang); check("instead"); shot(f"instead-{PART}"); MISSED.append(scene); return False
def row(name): return rf"^{name}[，,]"
def detail(scene, rx, lang="zh", **k):
    """Opens a task from the list, as a finger does."""
    return start(scene, lang, **k) and go(rx)

# The list
def two():
    start("two"); shot("l01-top", words=True)
    for i in (2, 3): drag(1000); shot(f"l0{i}-more", words=True)
def night():
    dark(True); start("two"); shot("l04-dark"); drag(1000); shot("l04-dark-more"); dark(False)
def asks():
    start("asks"); shot("l05-asks", words=True); drag(1000); shot("l05-asks-more", words=True)
    dark(True); start("asks"); shot("l05-asks-dark"); dark(False)
def longs(): start("long"); shot("l06-long", words=True); drag(700); shot("l06-long-more")
def few():
    start("empty"); shot("l07-empty", words=True); start("broken", wait=3); shot("l08-broken", words=True)
    start("bones"); shot("l09-bones", words=True); start("alloff"); shot("l10-alloff", words=True)
def nohost(): start("nohost"); shot("l11-nohost", words=True)
def off():
    start("off", wait=8); shot("l12-off", words=True); seek("离线了，这是上次看到的"); shot("l12-off-more", words=True); tap(row("夜间测试")); shot("l12-off-open", 1.5, words=True)
def hold():
    start("two"); go(row("发版"), hold=True); shot("l13-hold", words=True); back()
    go(row("更新日志草稿"), hold=True); shot("l13-hold-off", words=True)
def picker():
    """From a computer's page: a back button, no tab bar and the name of the computer."""
    start("two", host="ae216c2ef5247a3782c135efa279a3e4"); shot("l14-only", words=True)
def onceleft(): start("once"); seek(row("导出上月账单")); shot("l15-once", words=True)
def today(): start("two", extra="", want="."); time.sleep(3); shot("l16-as-now", words=True)

# One task
def opened():
    detail("two", row("发版")); shot("d01-top", 1.5, words=True); drag(900); shot("d01-more"); drag(1100); shot("d01-end", words=True)
    if go("^更早的运行记录$"): drag(1100); shot("d01-older", words=True)
def opened_dark():
    dark(True); detail("two", row("发版")); shot("d02-dark", 1.5); tap("^设置$"); shot("d02-dark-settings"); dark(False)
def waiting():
    detail("two", "^依赖检查$"); shot("d03-wait", 1.5, words=True); tap("^更多$", last=True); shot("d03-wait-more")
def failed(): detail("two", "^文档链接检查$"); shot("d04-failed", 1.5, words=True)
def working(): detail("two", row("反馈整理")); shot("d05-run", 1.5, words=True)
def paused(): detail("two", row("客服问题归类")); shot("d06-paused", 1.5, words=True)
def offtask(): detail("two", row("更新日志草稿")); shot("d07-off", 1.5, words=True)
def never(): detail("two", row("每周回顾")); shot("d08-never", 1.5, words=True)
def done(): detail("once", row("导出上月账单")); shot("d09-done", 1.5, words=True)
def menu():
    detail("two", row("夜间测试")); time.sleep(1); tap("^更多$"); shot("d10-menu", words=True); tap("^删除…$"); shot("d11-delete", words=True); tap("^取消$")
    tap("^更多$"); tap("^重命名…$"); shot("d12-rename", 1.5, words=True)
def question(): detail("asks", "^接口文档整理$"); shot("d13-question", 1.5, words=True)
def danger():
    detail("asks", "^清理旧分支$"); shot("d14-danger", 1.5, words=True)
    detail("asks", "^官网巡检$"); shot("d14-many", 1.5, words=True); detail("asks", "^换目录跑测试$"); shot("d14-folder", 1.5, words=True)

# Its settings
def settings():
    detail("two", row("夜间测试")); tap("^设置$"); shot("s01-settings", words=True); drag(900); shot("s01-more", words=True)
    detail("two", row("发版")); tap("^设置$"); shot("s02-bot", words=True)
def times():
    detail("two", row("夜间测试")); tap("^设置$"); tap("^时间$"); shot("s03-daily", 1.2, words=True)
    for name, rx in (("s04-weekly", "^每周$"), ("s05-once", "^一次$"), ("s06-every", "^每隔…$"), ("s07-cron", "^Cron$")): tap(rx); shot(name, 1, words=True)
    tap("^每周$"); tap("^保存$"); shot("s08-saved", 1.5, words=True)
def times_dark():
    dark(True); detail("two", row("夜间测试")); tap("^设置$"); tap("^时间$"); shot("s16-dark-time", 1.2); tap("^每隔…$"); shot("s16-dark-every", 1); dark(False)
def level():
    detail("two", row("夜间测试")); tap("^设置$"); drag(400); tap("^权限$"); shot("s09-level", 1.2, words=True); back()
    detail("two", row("发版")); tap("^设置$"); drag(400); tap("^权限$"); shot("s10-full", 1.2, words=True); tap("^完全访问$"); shot("s10-full-on", words=True); tap("^保存$"); shot("s10-confirm", 1, words=True)
def others():
    detail("two", row("夜间测试")); tap("^设置$"); tap("^模型$"); shot("s11-model", 1.2, words=True); back(); tap("^智能体$"); shot("s12-agent", 1.2, words=True); back()
    drag(500); tap("^时限$"); shot("s13-limit", words=True); back(); drag(900); tap("把测试全跑一遍"); shot("s14-prompt", 1.2, words=True)
def zone(): detail("zone", "^依赖检查$"); tap("^设置$"); tap("^时间$"); shot("s15-zone", 1.2, words=True)

# What happens after a tap
def allow():
    start("two"); shot("m01-before"); tap("^允许一次$"); shot("m02-after", 2.5, words=True)
def deny(): start("two"); tap("^拒绝$"); shot("m03-denied", 2.5, words=True)
def switch():
    start("two"); seek("^更新日志草稿$"); tap("^更新日志草稿$", last=True); shot("m04-on", 2, words=True)
def seen():
    detail("two", row("发版")); time.sleep(2); back(); shot("m05-seen", 1.5, words=True)
def again(): start("two"); go("^再跑一次$"); shot("m06-again", 2.5, words=True)
def pull():
    """The ring goes away again, also when the computer answers at once."""
    start("two"); drag(-900); shot("m08-pulled", 2.5, words=True); detail("two", row("夜间测试")); drag(-900); shot("m08-pulled-open", 2.5, words=True)
def unfold():
    detail("two", row("夜间测试")); seek("^收起$|1279 条全过"); tap("1279 条全过"); shot("m07-unfold", words=True)

# Sizes and languages
def narrow():
    size(1080, 2400, 480); start("two"); shot("z01-narrow", words=True); go(row("发版")); shot("z01-narrow-open", 1.5); tap("^设置$"); tap("^时间$"); shot("z01-narrow-time", 1.2)
def big(f, n):
    font(f); start("two"); shot(f"{n}-list", words=True); drag(1100); shot(f"{n}-list-2"); drag(1100); shot(f"{n}-list-3")
    detail("two", "^依赖检查$"); shot(f"{n}-open", 1.5, words=True); tap("^设置$"); shot(f"{n}-settings"); tap("^时间$", need=False) and shot(f"{n}-time", 1.2)
def large(): big(1.3, "z02-large")
def largest(): big(2.0, "z03-largest")
def english():
    start("asks", "en"); shot("z04-en", words=True); drag(1000); shot("z04-en-2", words=True); drag(1000); shot("z04-en-3", words=True)
def english_open():
    detail("two", "^依赖检查$", "en"); shot("z05-en-wait", 1.5, words=True); back(); go(row("发版")); shot("z05-en-open", 1.5, words=True); drag(1100); shot("z05-en-more", words=True)
    drag(-1200, 4); tap("^Settings$"); shot("z05-en-settings", words=True); tap("^Time$"); shot("z05-en-time", 1.2, words=True)
def twelve():
    sh("settings put system time_12_24 12"); start("two"); shot("z06-12h", words=True); go(row("发版")); shot("z06-12h-open", 1.5, words=True); tap("^设置$"); tap("^时间$"); shot("z06-12h-time", 1.2, words=True)
    sh("settings delete system time_12_24")
def tablet():
    size(2560, 1600, 320); start("two"); shot("z07-tablet", 1.5, words=True); tap(row("发版")); shot("z07-tablet-open", 1.5)
def fold(): size(1840, 2208, 420); start("two"); shot("z08-fold", 1.5)
PARTS = dict(list="two night asks longs few off hold onceleft picker nohost today", open="opened opened_dark waiting failed working paused offtask never done menu question danger",
             edit="settings times times_dark level others zone", tap="allow deny switch seen again unfold pull", size="narrow large english english_open twelve tablet fold largest")
if SER == "list": print(PARTS[PART]); sys.exit()
sh("settings put system font_scale 1.0; wm size reset; wm density reset; cmd uimode night no")
try: log("scene", PART); globals()[PART]()
except Exception: traceback.print_exc(file=sys.stdout)
log("done", PART, len(os.listdir(OUT)), "missed", MISSED)
sys.exit(0)
