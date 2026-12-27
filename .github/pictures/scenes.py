#!/usr/bin/env python3
"""Made-up computers for the pictures of the new Routines page, as in the approved drawings. usage: scenes.py <out>
A scene is a folder: mac/ and studio/ hold one <method>.json per request, or <method>@<id>.json for one session or routine.
The clock of the pictures stands at Thursday 2026-12-24 14:33 in Shanghai; drive.py sets the emulator to it."""
import datetime as dt, json, os, sys
ZONE = dt.timezone(dt.timedelta(hours=8))
TODAY = dt.datetime(2026, 12, 24, tzinfo=ZONE)
MIN, HOUR = 60_000, 3_600_000
def ms(d): return int(d.timestamp() * 1000)
NOW = ms(TODAY.replace(hour=14, minute=33))
def at(days, clock):
    """That clock, so many days ago; a negative number is ahead."""
    h, m = map(int, clock.split(":"))
    return ms(TODAY.replace(hour=h, minute=m) - dt.timedelta(days=days))
CLAUDE, CODEX = "claude-code", "codex"
P = "/Users/demo/Projects/"
REPORT, RELEASE, HELPER = ("bot-report", "反馈管家", "owl", "slate", CLAUDE), ("bot-release", "发版协调", "whale", "amber", CODEX), ("bot-helper", "我的助理", "fox", "fox", CLAUDE)
DAILY, WORKDAYS = [0, 1, 2, 3, 4, 5, 6], [1, 2, 3, 4, 5]
def weekly(days, time): return dict(kind="weekly", days=days, time=time)
def every(minutes, start="00:05"): return dict(kind="every", minutes=minutes, **{"from": at(0, start)})

class Host:
    def __init__(self, zone="Asia/Shanghai"):
        self.routines, self.runs, self.sessions, self.asks, self.arts, self.zone, self.problem = [], {}, [], {}, [], zone, None
        self.more = {}

    def session(self, sid, title, agent, status, path, activity=None, asks=0, since=NOW):
        s = dict(id=sid, agentId=agent, projectPath=P + path if path else "/Users/demo/Bots/work", scratch=path is None, title=title, status=status,
                 attention="permission" if asks else "none", permissionCount=asks, createdAt=since - HOUR, updatedAt=since, origin="routine", branch="main")
        if status in ("running", "awaiting_permission"): s["turnStartedAt"] = since - 6 * MIN
        if activity: s["activity"] = dict(entryId="e-" + sid, toolKind="execute", title="Shell", detail=activity, startedAt=NOW - MIN); s["description"] = activity
        self.sessions.append(s)

    def add(self, rid, name, schedule, prompt, runs, agent=CLAUDE, bot=None, path=None, nxt=None, state="on", level="commands", web=True, limit=30,
            fresh=0, failed=0, ask=None, doing=None, pause=None, options=None, full=None, older=None):
        """runs: (days ago, clock, seconds, words, more), the newest first."""
        rows = []
        for i, (days, clock, took, say, more) in enumerate(runs):
            more = dict(more); start = at(days, clock); status = more.pop("status", "succeeded"); art = more.pop("art", None)
            sid = f"s-{rid}-{i}"; live = status in ("running", "waiting", "queued", "starting")
            row = dict(id=f"run-{rid}-{i}", routineId=rid, trigger=more.pop("trigger", "schedule"), scheduledFor=start, count=more.pop("count", 1), status=status, reason=None,
                       sessionId=None if status in ("skipped", "queued") else sid, startedAt=None if status in ("skipped", "queued") else start,
                       endedAt=None if live else start + took * 1000, workingMs=0 if status == "skipped" else took * 1000, output=None, error=None, changedFiles=[], seen=i >= fresh)
            if status in ("failed", "timed_out"): row["error"] = dict(message=say, detail=more.pop("detail", None))
            elif not live: row["output"] = say
            row.update(more); rows.append(row)
            if art: self.arts.append(dict(id=f"art-{rid}-{i}", title=art, project=P + (path or "work"), sessionId=sid, version=1, updatedAt=start, type="document"))
            self.session(sid, name, agent, {"running": "running", "waiting": "awaiting_permission"}.get(status, "ready"), path,
                         activity=doing if status == "running" else None, asks=len(ask or []) if status == "waiting" else 0, since=start + took * 1000)
            if status == "waiting" and ask is not None:
                self.asks[sid] = dict(entries=ask, askedAt={e["id"]: start + took * 1000 for e in ask}, suggestions=[])
        active = rows[0] if rows and rows[0]["endedAt"] is None and rows[0]["status"] != "skipped" else None
        ended = [r for r in rows if r is not active]
        self.routines.append(dict(id=rid, name=name, prompt=prompt, agentId=agent, botId=bot[0] if bot else None, projectPath=P + path if path else None,
            options=[dict(id=k, value=v) for k, v in (options or {}).items()], trigger=dict(kind="schedule", schedule=schedule), scope=dict(level=level, web=web),
            timeLimitMinutes=limit, enabled=state not in ("off", "done"), createdAt=at(30, "09:00"), updatedAt=at(2, "09:00"), checkedThrough=NOW, state=state, nextRunAt=nxt, pause=pause,
            activeRun=active, lastRun=ended[0] if ended else None, unseen=dict(failed=failed, ended=fresh), sessions=len(rows) + 8, pausePercent=90, **({} if full is None else dict(botFullAccess=full))))
        self.runs[rid] = dict(runs=rows, older=rows[-1]["scheduledFor"] if older else None)
        if older:
            back = []
            for i, (days, clock, took, say) in enumerate(older):
                start = at(days, clock)
                back.append(dict(id=f"run-{rid}-old-{i}", routineId=rid, trigger="schedule", scheduledFor=start, count=1, status="succeeded", sessionId=f"s-{rid}-old-{i}", startedAt=start,
                                 endedAt=start + took * 1000, workingMs=took * 1000, output=say, changedFiles=[], seen=True))
            self.more[rid] = dict(runs=back, older=None)

    def files(self, name, system):
        bots, chats = [], []
        for bid, label, preset, palette, agent in (REPORT, RELEASE, HELPER):
            sid = bid + "-main"
            chats.append(dict(id=sid, agentId=agent, projectPath="/Users/demo/Bots/" + bid, scratch=True, title="主对话", status="ready", attention="none", permissionCount=0, createdAt=at(20, "09:00"),
                              updatedAt=at(1, "18:00"), origin="bot_main", branch="main", bot=dict(botId=bid, role="main", botName=label, botHandle=bid[4:], homeHostId=None)))
            bots.append(dict(id=bid, name=label, handle=bid[4:], description=label, avatar=dict(kind="preset", preset=preset, palette=palette), agentId=agent,
                model="claude-opus-4-6" if agent == CLAUDE else "gpt-5.3-codex", effort="medium", paused=False, mainSessionId=sid, defaultChatId="main", status="idle", activeCount=0, needsYouCount=0,
                todayCount=4, memoryCount=2, roleMarkdown="# " + label, showWorkInProjects=True, createdAt=at(30, "09:00"), updatedAt=at(1, "18:00"), lastActivityAt=at(1, "18:00"), unread=False,
                chats=[dict(id="main", kind="main", title="主对话", sessionId=sid, updatedAt=at(1, "18:00"), createdAt=at(20, "09:00"), archived=False, unread=False)]))
        paths = sorted({r["projectPath"] for r in self.routines if r["projectPath"]})
        out = {
            "host.info": dict(name=name, version="0.2.16", system=system, sharing=True, updates=True, remoteUpdateFlow=True, remoteSwitch=True, remoteReset=True, ownRelay=True),
            "projects.list": [dict(path=p, name=p.rsplit("/", 1)[1], missing=False, lastOpenedAt=NOW - i * HOUR, order=i) for i, p in enumerate(paths)],
            "sessions.list": self.sessions + chats, "tasks.list": [], "bots.list": dict(bots=bots, requests=[], channels=[], routingMode="auto", order=[b["id"] for b in bots]),
            "agentInbox.list": dict(items=[]), "sessions.requests": dict(entries=[]), "artifacts.list": self.arts,
            "routines.list": dict(routines=self.routines, problem=self.problem, timeZone=self.zone), "routines.runs": dict(runs=[], older=None),
            "agents.list": [dict(id=i, name=n, state="ready", version=v, capabilities=dict(rewind=True), limits=[]) for i, n, v in ((CLAUDE, "Claude Code", "2.0.14"), (CODEX, "Codex", "0.9.4"))],
            "agents.options": [dict(agentId=CLAUDE, config=[select("model", "Model", "model", "claude-sonnet-4-6", MODELS), select("mode", "Permission mode", "mode", "ask", dict(ask="Ask before edits", plan="Plan mode")),
                                                            select("thought", "Thinking effort", "thought_level", "medium", dict(low="Low", medium="Medium", high="High"))]),
                               dict(agentId=CODEX, config=[select("model", "Model", "model", "gpt-5.3-codex", {"gpt-5.3-codex": "GPT-5.3 Codex", "gpt-5.2-codex": "GPT-5.2 Codex"}), select("mode", "Permission mode", "mode", "ask", dict(ask="Ask before edits"))])],
        }
        for sid, ask in self.asks.items(): out["sessions.requests@" + sid] = ask
        for rid, page in self.runs.items(): out["routines.runs@" + rid] = page
        for rid, page in self.more.items(): out[f"routines.runs@{rid}+older"] = page
        return out

MODELS = {"claude-opus-4-6": "Claude Opus 4.6", "claude-sonnet-4-6": "Claude Sonnet 4.6", "claude-haiku-4-5": "Claude Haiku 4.5"}
def select(oid, name, category, value, choices):
    return dict(id=oid, name=name, category=category, type="select", value=value, choices=[dict(value=k, name=v) for k, v in choices.items()])

def tool(tid, title, kind, raw, risk="safe", **more):
    perm = dict(requestId="ask-" + tid, risk=risk, options=[dict(id="yes", name="Allow once", kind="allow_once"), dict(id="no", name="Deny", kind="reject_once")])
    perm.update(more.pop("permission", {}))
    return dict(kind="tool", id=tid, title=title, toolKind=kind, status="pending", content=more.pop("content", []), locations=[], rawInput=raw, permission=perm, **more)

def sheet(h, mac=True):
    """The eleven tasks of the drawings."""
    if mac:
        h.add("dep", "依赖检查", weekly(WORKDAYS, "09:00"), "看看 web-shop 的依赖有没有要紧的更新。安全修补直接升，大版本先问我。升完跑一遍测试，没过就退回去。",
              [(0, "09:00", 180, "", dict(status="waiting")), (1, "09:00", 250, "没有要紧的更新。", {}), (2, "09:00", 232, "有 2 个依赖出了修补版本，已经升好，测试都过了。", {}), (3, "09:00", 271, "没有要紧的更新。", {})],
              path="web-shop", nxt=at(-1, "09:00"), options=dict(model="claude-opus-4-6", thought="high"),
              ask=[tool("dep", "pnpm up --latest", "execute", "pnpm up --latest", description="有 7 个依赖出了新版，升上去才能接着检查。")])
        h.add("link", "文档链接检查", weekly(DAILY, "08:30"), "打开文档站的每一页，把点不开的链接列出来，写明在哪一页。能直接改对的就改好。",
              [(0, "08:30", 40, "连不上文档站：502 Bad Gateway", dict(status="failed", detail="试了 4 次，每次都是 502。昨天和前天也停在这一步。")), (1, "08:30", 41, "连不上文档站：502 Bad Gateway", dict(status="failed")),
               (2, "08:30", 40, "连不上文档站：502 Bad Gateway", dict(status="failed")), (3, "08:30", 108, "没有失效的链接。", {})],
              agent=CODEX, path="docs-site", nxt=at(-1, "08:30"), level="edit", limit=15, fresh=1, failed=1, options=dict(model="gpt-5.3-codex"))
        h.add("loop", "反馈整理", every(30, "00:27"), "收一遍新反馈，重复的合在一起，能直接回的先回。拿不准的留给我。",
              [(0, "14:27", 360, "", dict(status="running")), (0, "13:57", 680, "收了 4 条新反馈，2 条已经回好，1 条在等复查。没有卡住的。", {}), (0, "13:27", 485, "新来 1 条：手机上切到后台再回来，列表会跳到顶上。", {}), (0, "12:57", 401, "没有新反馈。", {})],
              bot=REPORT, nxt=at(0, "14:57"), limit=60, doing="正在看第 1866 条反馈")
        h.add("rel", "发版", every(30, "00:05"), "看测试版装了多少台、有没有新的崩溃。到时间、又没有问题，就准备放给所有人；有问题先停下来告诉我。更新说明只写用户看得见的改动。",
              [(0, "14:05", 72, "测试版装了 41 台，没有新的崩溃。还没到放给所有人的时间，先不动。", {}), (0, "13:35", 276, "新的测试包打好了，已经发给 12 个测试的人。", dict(art="更新说明")),
               (0, "13:12", 140, "更新说明改好了：新增 6 条，修复 11 条，少了两句重复的。", dict(trigger="manual")), (0, "12:35", 58, "没有要发的。", {}), (0, "12:05", 63, "没有要发的。", {}),
               (1, "23:35", 70, "今天发了 1 个测试版，正式版明天再说。", {}), (1, "21:05", 0, "", dict(status="skipped", reason="plan_limit", count=3, pausePercent=92)), (1, "20:35", 327, "三端的包都打好了，正在等签名。", dict(trigger="catch-up"))],
              agent=CODEX, bot=RELEASE, nxt=at(0, "14:35"), limit=60, fresh=4, full=False, older=[(2, "20:05", 64, "没有要发的。"), (2, "19:35", 188, "补了一条截图，更新说明跟着改了。"), (3, "20:05", 61, "没有要发的。")])
        h.add("watch", "构建看守", every(15, "00:10"), "看一遍在跑的构建，停了十分钟以上的催一声。磁盘不够了马上告诉我。",
              [(0, "14:25", 48, "9 个构建都过了，没有停下的。", {}), (0, "14:10", 62, "有 1 个构建停了 12 分钟，已经重开。", {}), (0, "13:55", 39, "9 个构建都过了。", {})],
              agent=CODEX, path="mobile-app", nxt=at(0, "14:40"), level="read", web=False, limit=15, fresh=9, options=dict(model="gpt-5.3-codex"))
        h.add("patrol", "代码巡检", every(30, "00:18"), "看一遍所有在改的地方：检查过了的说一声，卡住的说清卡在哪。",
              [(0, "14:18", 584, "看了 3 个合并请求，2 个没问题，1 个少了深色的截图。", {}), (0, "13:48", 440, "没有要看的。", {})], agent=CODEX, bot=RELEASE, nxt=at(0, "14:48"), limit=60, fresh=4, full=False)
        h.add("day", "收工小结", weekly(WORKDAYS, "18:30"), "把今天做完的、没做完的各写一段，最后列出明天先做哪三件。用大白话，别超过半屏。",
              [(1, "18:30", 220, "昨天合了 31 个改动：桌面 12 个，手机 9 个，别的 10 个。3 件留到今天。", dict(art="12 月 23 日小结")), (2, "18:30", 192, "合了 24 个改动，没有留下的。", dict(art="12 月 22 日小结"))],
              bot=HELPER, nxt=at(0, "18:30"), level="read", web=False)
        h.add("week", "每周回顾", weekly([5], "18:00"), "回头看这一周：做成了什么，哪件比想的慢，下周先做什么。", [], bot=HELPER, nxt=at(-1, "18:00"), level="read", web=False)
        h.add("log", "更新日志草稿", weekly([1], "10:00"), "把上周合进去的改动按模块理一遍，写成更新日志草稿。用户看得见的放前面，内部的一句带过。",
              [(3, "10:00", 262, "草稿写好了：新增 6 条，修复 11 条。", dict(art="更新日志草稿"))], path="web-shop", state="off", level="edit", web=False, options=dict(model="claude-opus-4-6", thought="high"))
    else:
        h.add("help", "客服问题归类", every(120, "00:00"), "把新的客服问题按登录、付款、别的分好类，同一件事超过 5 个人问，就写一段给我。",
              [(0, "14:00", 0, "", dict(status="skipped", reason="plan_limit", pausePercent=92)), (0, "12:00", 312, "新问题 14 条：登录 6 条，付款 5 条，别的 3 条。", {}), (1, "22:00", 288, "新问题 9 条，都是问怎么改绑手机号的。", {})],
              path="help-center", state="paused", level="read", pause=dict(agentId=CLAUDE, window="five_hour", usedPercent=92, resetsAt=at(0, "16:40")), options=dict(model="claude-sonnet-4-6"))
        h.add("night", "夜间测试", weekly(DAILY, "02:00"), "把测试全跑一遍。没过的先看是代码坏了还是测试写错了，能改好的改好再跑一遍，改不好的写清楚原因。",
              [(0, "02:00", 1880, "1284 条全过，没有新毛病，用了 31 分钟。", {}), (1, "02:00", 1984, "1279 条全过。最慢的还是结账那一组，占了一半时间。", {}), (2, "02:00", 1791, "1271 条里有 2 条没过，都是时区写死了，已经改好再跑过。", {})],
              path="web-shop", nxt=at(-1, "02:00"), web=False, limit=120, options=dict(model="claude-opus-4-6", thought="high"))
    return h

def asking(h):
    """What cannot be answered in one step: a question, a destructive command, several at once."""
    h.add("q1", "接口文档整理", weekly(DAILY, "14:00"), "把接口文档和代码对一遍，对不上的改好。", [(0, "14:15", 360, "", dict(status="waiting"))], path="docs-site", nxt=at(-1, "14:00"),
          ask=[tool("q1", "AskUserQuestion", "other", None, permission=dict(options=[], questions=[dict(header="旧接口", question="3 个旧接口没人用了，要不要一起删掉？", multiSelect=False,
               options=[dict(label="一起删掉", description="2 月以前的旧版应用会连不上。"), dict(label="先留着")])]))])
    h.add("q2", "清理旧分支", weekly([4], "13:00"), "把合过的旧分支删掉。", [(0, "13:20", 420, "", dict(status="waiting"))], path="web-shop", nxt=at(-7, "13:00"),
          ask=[tool("q2", "git push origin --delete old/checkout", "execute", "git push origin --delete old/checkout", risk="destructive", description="这个分支 4 个月没动过，里面的改动都合过了。")])
    h.add("q3", "官网巡检", weekly(DAILY, "12:00"), "看一遍官网。", [(0, "12:20", 600, "", dict(status="waiting"))], agent=CODEX, path="docs-site", nxt=at(-1, "12:00"),
          ask=[tool("q3a", "pnpm lint", "execute", "pnpm lint"), tool("q3b", "pnpm build", "execute", "pnpm build"), tool("q3c", "Edit pages/index.vue", "edit", "pages/index.vue")])
    h.add("q4", "官网发布检查", weekly(DAILY, "14:00"), "看一遍发布页。", [(0, "14:25", 60, "", dict(status="waiting"))], path="docs-site", nxt=at(-1, "14:00"),
          ask=[tool("q4", "Fetch", "fetch", "https://docs.example.com/release/0.4.0")])
    h.add("q5", "换目录跑测试", weekly(DAILY, "11:00"), "在另一个文件夹里跑测试。", [(0, "11:00", 60, "", dict(status="waiting"))], path="web-shop", nxt=at(-1, "11:00"),
          ask=[tool("q5", "pnpm test", "execute", "pnpm test", commandInput=json.dumps(dict(command="pnpm test", cwd="/Users/demo/other")))])
    return h

def longs(h):
    h.add("x1", "每天早上把昨天所有仓库里合进去的改动按模块理一遍", weekly(DAILY, "15:00"), "理一遍。", [(1, "15:00", 584, "昨天合了 31 个改动：桌面 12 个，手机三端 9 个，云服务 6 个，官网 4 个。其中 3 个改了设置项的名字。", {})], bot=RELEASE, nxt=at(0, "15:00"), fresh=1)
    h.add("x3", "Nightly regression sweep for web-shop", weekly(DAILY, "02:00"), "Run every test.", [(0, "02:00", 1880, "All 1,284 tests passed in 31 minutes, nothing new to look at.", {})], path="web-shop", nxt=at(-1, "02:00"))
    h.add("x4", "构建看守", every(15, "00:10"), "看一遍。", [(0, "14:25", 48, "9 个构建都过了，没有停下的。", {})], agent=CODEX, path="mobile-app", nxt=at(0, "14:40"), fresh=1)
    h.routines[-1]["unseen"]["ended"] = 128
    h.add("x5", "每天早上把昨天所有仓库里没跑成的构建找出来说清楚", weekly(DAILY, "08:00"), "找出来。", [(0, "08:00", 48, "连不上打包的电脑，它可能在睡觉，或者换了网络；叫醒以后再跑一次。", dict(status="failed"))], agent=CODEX, path="mobile-app", nxt=at(-1, "08:00"), fresh=1, failed=1)
    h.add("x6", "一条很长的命令", weekly(DAILY, "09:00"), "跑一下。", [(0, "09:00", 48, "", dict(status="waiting"))], path="mobile-app", nxt=at(-1, "09:00"),
          ask=[tool("x6", "pnpm --filter web-shop test --run --coverage", "execute", "pnpm --filter web-shop test --run --coverage")])
    return h

def once(h):
    h.add("o2", "导出上月账单", dict(kind="once", at="2026-12-24T09:30"), "把上个月的发票都存下来，合计写在第一行。", [(0, "09:30", 128, "12 张发票都存好了，合计写在第一行。", dict(art="11 月账单"))], path="web-shop", state="done", fresh=1)
    h.add("o3", "节前最后一次备份", dict(kind="once", at="2026-12-24T20:00"), "备份一遍。", [], path="web-shop", nxt=at(0, "20:00"))
    return h

def write(name, mac, other, marks=()):
    for folder, host, label, system in (("mac", mac, "MacBook Pro", "macOS 15.3 (arm64)"), ("studio", other, "工作室", "Ubuntu 24.04 (x86_64)")):
        d = f"{OUT}/{name}/{folder}"; os.makedirs(d, exist_ok=True)
        for k, v in host.files(label, system).items(): json.dump(v, open(f"{d}/{k}.json", "w"), ensure_ascii=False)
    for path, text in marks: open(f"{OUT}/{name}/{path}", "w").write(text)

if __name__ == "__main__":
    OUT = sys.argv[1]
    two = lambda: (sheet(Host()), sheet(Host(), mac=False))
    write("two", *two())
    write("asks", asking(sheet(Host())), sheet(Host(), mac=False))
    write("long", longs(Host()), Host())
    write("once", once(sheet(Host())), sheet(Host(), mac=False))
    write("off", *two(), marks=[("studio/offline", "")])
    write("empty", Host(), Host())
    broken = Host(); broken.problem = dict(reason="routines.json 第 3 行读不出来，已经另存了一份备份。")
    write("broken", broken, Host(), marks=[("studio/routines.list.error", "连接超时，电脑没有回应。")])
    write("bones", *two(), marks=[("mac/routines.list.hang", ""), ("studio/routines.list.hang", "")])
    write("nohost", *two(), marks=[("nohost", "")])
    alloff = sheet(Host())
    alloff.routines = [r for r in alloff.routines if r["id"] in ("log", "day")]
    for r in alloff.routines: r.update(enabled=False, state="off", nextRunAt=None)
    write("alloff", alloff, Host())
    away = sheet(Host(zone="America/New_York")); away.routines = [r for r in away.routines if r["id"] in ("dep", "log", "day")]
    write("zone", away, Host())
    print("scenes", sorted(os.listdir(OUT)))
