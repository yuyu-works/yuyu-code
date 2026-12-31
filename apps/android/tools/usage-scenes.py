"""Create synthetic demo-computer answers for usage screenshots.

Run with the scenes output directory as the only argument. Each scene has
the same mac/<method>.json layout as the other demo scenes. Open each with
the demo driver, switch tabs and capture both light and dark appearances.
For the offline scene, disconnect after the first successful read.
"""

from datetime import date, timedelta
import json
from pathlib import Path
import sys
import time


NOW = int(time.time() * 1000)
HOUR = 3_600_000
DAY = 24 * HOUR
FAMILIES = (("codex", "Codex"), ("claude-code", "Claude Code"), ("gemini", "Gemini CLI"))


def account(index, trouble):
    family, name = FAMILIES[index % len(FAMILIES)]
    number = index // len(FAMILIES) + 1
    agent = family if number == 1 else f"{family}~sample-{number}"
    email = f"sample-{index}@example.invalid"
    left = (index * 13) % 57 + 9
    if trouble and index == 2:
        left = 3
    plan = dict(date=dict(day=str(date.today() + timedelta(days=left)),
                          source="estimated" if index % 4 == 1 else "exact"),
                renews=index % 3 == 1)
    if trouble and index == 0:
        plan["stopped"] = dict(at=NOW - DAY)
    windows = []
    for window, duration, percent in (("seven_day", DAY, (index * 31 + 13) % 93),
                                      ("five_hour", HOUR, (index * 17 + 32) % 79)):
        if window == "five_hour" and index % 13 == 4:
            percent = 100
        windows.append(dict(window=window, label=window, usedPercent=percent,
                            state="reached" if percent == 100 else "ok",
                            resetsAt=NOW + duration * (1 + index % 3), observedAt=NOW - 120000))
    result = dict(id=agent, name=f"{name} {number}", harnessId=family, harnessName=name,
                  registered=True, state="ready", signIn="signed-in", subscription=plan,
                  account=dict(kind="account", label=email, email=email, tier="Pro"),
                  limits=windows, limitsReadAt=NOW - 120000)
    if trouble:
        if index == 1:
            result.update(signIn="expired", credentialExpired=True)
        elif index == 3:
            result.update(limitsError="Network timeout", limitsReadAt=NOW - 2 * HOUR)
        elif index == 5:
            result.update(limits=[], limitsError="Verification required",
                          limitsErrorAction=dict(kind="verify-account", url="https://example.invalid/verify"))
        elif index == 6:
            result.update(limits=[])
    return result


def providers(scene):
    result = []
    for i, name in enumerate(("DeepSeek", "OpenRouter", "Kimi", "Gateway", "Unlimited", "OpenAI")):
        provider = dict(id=f"sample-{i}", name=name, icon=name.lower(), presetId=name.lower())
        if scene != "metered" and i != 5:
            dollar = i == 1
            provider["balanceSpec"] = dict(reader="auto" if i in (3, 4) else name.lower())
            b = dict(currency="USD" if dollar else "CNY", total=12.30 if dollar else 38.75, fetchedAt=NOW)
            if i in (0, 2):
                b.update(parts=[dict(kind="topped_up", currency="CNY", amount=30),
                                dict(kind="granted", currency="CNY", amount=8.75)])
            if i == 3:
                b.update(limit=200)
            if i == 4:
                b.update(unlimited=True, total=None)
            if scene == "provider-errors":
                if i == 0:
                    b.update(total=0, parts=[])
                elif i == 1:
                    b.update(error="Denied (HTTP 401)")
                elif i == 2:
                    b.update(error="Timeout", fetchedAt=NOW - HOUR)
            provider["balance"] = b
        result.append(provider)
    return result


def usage(agents, dual):
    days, models, projects, clock = [], [], [], []
    for i, a in enumerate(agents[:3]):
        def parts(n):
            p = dict(input=n * 11, cacheRead=n * 140, cacheWrite=n * 4, output=n * 6,
                     reasoning=n, requests=n // 250, turns=n // 500, cost=n / 5000, cacheSaved=n / 800)
            if dual and i == 0:
                p["currencies"] = [dict(p, currency="CNY")]
            return dict(p, agentId=a["id"])
        for day in range(371):
            if (day + i) % 17:
                days.append(dict(parts(5000 + (day * 7111 + i * 2017) % 41000), day=day))
        for j in range(4):
            models.append(dict(parts(13000 * (j + 1)), model=f"Example-{i}-{j}"))
            projects.append(dict(parts(13000 * (j + 1)), project=f"/sample/project-{j}"))
        for h in range(24):
            clock.append(dict(parts(2000 + 800 * (h % 11)), hour=h))
    return dict(days=days, clock=clock, models=models, projects=projects,
                agents=[a["id"] for a in agents], pricesAsOf="2026-04-01", first=NOW - 340 * DAY)


def write_scenes(out):
    for scene, count in (("standard", 15), ("attention", 15), ("one", 1), ("two", 2),
                         ("hundred", 100), ("thousand", 1000), ("api", 0), ("provider-errors", 0),
                         ("metered", 0), ("currencies", 0), ("mixed", 2), ("empty", 0), ("offline", 15)):
        agents = [account(i, scene in ("attention", "hundred", "thousand")) for i in range(count)]
        vendors = providers(scene) if scene in ("api", "provider-errors", "metered", "currencies", "mixed") else []
        if vendors and not agents:
            agents = [dict(id=h, name=n, state="ready", officialDisabled=True) for h, n in FAMILIES]
        config = {a["id"]: dict(bindings=[dict(providerId=v["id"]) for v in vendors]) for a in agents[:2]}
        path = out / f"usage-{scene}"
        (path / "mac").mkdir(exist_ok=True, parents=True)
        (path / "alone").touch()
        (path / "go.json").write_text(json.dumps(dict(type="sh.kettu.android.app.AppRoute.Usage", quota=False)))
        answers = {"agents.list": agents, "providers.list": vendors, "agentProviders.listAll": config,
                   "usage.status": dict(fromComputer=True), "usage.summary": usage(agents, scene == "currencies")}
        for method, value in answers.items():
            (path / "mac" / f"{method}.json").write_text(json.dumps(value))


if __name__ == "__main__":
    write_scenes(Path(sys.argv[1]))
