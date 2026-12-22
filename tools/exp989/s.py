import json
import os
import re
import subprocess
import sys
import time

REPO = os.environ['GH_REPO']
EVENT_NAME = os.environ['GITHUB_EVENT_NAME']
EVENT_PATH = os.environ['GITHUB_EVENT_PATH']
ZERO_SHA = '0' * 40
SHA_RE = re.compile(r'^[0-9a-fA-F]{7,40}$')
PR_SUFFIX_RE = re.compile(r'\(#(\d+)\)\s*$')
# What gh prints when it got no answer at all.
NETWORK_ERROR_RE = re.compile(
    r'(?i)error connecting to|timeout|timed out|connection re(?:set|fused)|unexpected EOF'
)
REPO_ESCAPED = re.escape(REPO)
CLOSING_RE = re.compile(
    rf'(?i)(?<![A-Za-z0-9_./-])'
    rf'(?:close[sd]?|fix(?:e[sd])?|resolve[sd]?):?\s+'
    rf'(?:(?:{REPO_ESCAPED})?#|https://github\.com/{REPO_ESCAPED}/issues/)(\d+)\b'
)


def run_gh(*args):
    """Runs gh, up to 3 times while GitHub fails to answer or answers with a 5xx."""
    for attempt in range(1, 4):
        proc = subprocess.run(['gh', *args], capture_output=True, text=True)
        status = re.search(r'(?:HTTP|status code:) (\d{3})', proc.stderr)
        transient = (
            status.group(1).startswith('5')
            if status
            else NETWORK_ERROR_RE.search(proc.stderr) is not None
        )
        if proc.returncode == 0 or not transient or attempt == 3:
            return proc
        print(f'gh {args[0]} failed, trying again: {proc.stderr.strip()}', flush=True)
        time.sleep(5 * attempt)


def gh_api_json(endpoint, *, allow_not_found=True):
    proc = run_gh('api', endpoint)
    if proc.returncode != 0:
        stderr = proc.stderr.strip()
        if allow_not_found and ('HTTP 404' in stderr or 'HTTP 410' in stderr):
            return None
        raise RuntimeError(f'gh api {endpoint} failed: {stderr or proc.returncode}')
    return json.loads(proc.stdout)


def is_merged_into_dev(pr):
    return bool(
        isinstance(pr, dict)
        and pr.get('merged_at')
        and (pr.get('base') or {}).get('ref') == 'dev'
    )


def find_dev_prs_for_commit(sha, message=''):
    pulls = gh_api_json(f'repos/{REPO}/commits/{sha}/pulls', allow_not_found=False)
    matched = [pr for pr in (pulls or []) if is_merged_into_dev(pr)]
    if matched:
        return matched

    first_line = (message or '').splitlines()[0] if message else ''
    if not first_line:
        commit_data = gh_api_json(f'repos/{REPO}/commits/{sha}')
        raw_msg = ((commit_data or {}).get('commit') or {}).get('message') or ''
        first_line = raw_msg.splitlines()[0] if raw_msg else ''

    m = PR_SUFFIX_RE.search(first_line)
    if not m:
        return []

    pr_num = m.group(1)
    for attempt in range(2):
        pr = gh_api_json(f'repos/{REPO}/pulls/{pr_num}')
        if is_merged_into_dev(pr) and pr.get('merge_commit_sha') == sha:
            return [pr]
        if attempt == 0:
            time.sleep(3)
            pulls = gh_api_json(
                f'repos/{REPO}/commits/{sha}/pulls',
                allow_not_found=False,
            )
            matched = [p for p in (pulls or []) if is_merged_into_dev(p)]
            if matched:
                return matched
    return []


with open(EVENT_PATH, encoding='utf-8') as f:
    event = json.load(f)

commits = []
if EVENT_NAME == 'workflow_dispatch':
    sha = ((event.get('inputs') or {}).get('commit') or '').strip()
    if not sha:
        sha = os.environ['GITHUB_SHA']
    if not SHA_RE.fullmatch(sha):
        raise SystemExit(f'Invalid commit SHA: {sha!r}')
    commits = [(sha, '')]
else:
    if event.get('deleted') or event.get('forced') or event.get('before') == ZERO_SHA:
        print('Skipping non-merge push event.')
        sys.exit(0)
    raw_commits = event.get('commits') or []
    if raw_commits:
        commits = [
            (c['id'], c.get('message') or '')
            for c in raw_commits
            if isinstance(c, dict) and c.get('id')
        ]
    else:
        head = event.get('head_commit') or {}
        sha = head.get('id') or event.get('after')
        if sha and sha != ZERO_SHA:
            commits = [(sha, head.get('message') or '')]

prs_by_num = {}
for sha, message in commits:
    for pr in find_dev_prs_for_commit(sha, message):
        num = pr.get('number')
        if num is not None:
            prs_by_num[int(num)] = pr

issue_numbers = set()
for pr in prs_by_num.values():
    body = pr.get('body') or ''
    for num in CLOSING_RE.findall(body):
        issue_numbers.add(int(num))

if not issue_numbers:
    print('No linked issues found in pull requests merged into dev.')
    sys.exit(0)

for number in sorted(issue_numbers):
    info = gh_api_json(f'repos/{REPO}/issues/{number}')
    if not isinstance(info, dict):
        continue
    if info.get('pull_request') is not None:
        continue
    if info.get('state') != 'open':
        continue

    labels = [l.get('name') for l in (info.get('labels') or []) if isinstance(l, dict)]
    has_in_dev = 'in-dev' in labels
    remove_labels = [l for l in labels if l in ('in-progress', 'ready')]

    args = []
    if not has_in_dev:
        args += ['--add-label', 'in-dev']
    if remove_labels:
        args += ['--remove-label', ','.join(remove_labels)]
    if args:
        print(f'Updating issue #{number}: {" ".join(args)}')
        proc = run_gh('issue', 'edit', str(number), *args)
        if proc.returncode != 0:
            raise SystemExit(f'gh issue edit {number} failed: {proc.stderr.strip()}')
