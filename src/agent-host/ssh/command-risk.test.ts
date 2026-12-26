import { describe, expect, it } from 'vitest'
import { detectHighRiskSshCommand } from './command-risk'

const risks = (command: string, cwd?: string): string[] =>
  detectHighRiskSshCommand(command, cwd).map((match) => match.id)

/** Every way to put one of each part together. */
const all = (...parts: readonly (readonly string[])[]): string[] =>
  parts.reduce<string[]>((made, part) => made.flatMap((a) => part.map((b) => a + b)), [''])
const asks = (id: string, commands: readonly string[], cwd?: string): void => {
  for (const command of commands) expect(risks(command, cwd), command).toContain(id)
}
const runs = (commands: readonly string[], cwd?: string): void => {
  for (const command of commands) expect(risks(command, cwd), command).toEqual([])
}

const TOOL = ['rm', '/bin/rm']
const FORCE = [' -rf ', ' -r -f ', ' --recursive --force ']
const SYSTEM = ['/', '/etc', '/usr/local', '/boot']
const PERSONAL = ['~', '$HOME', '/home/a']
const OWN = ['./build', 'node_modules', 'dist/*', '/tmp/a']
/** What may stand before and after a command. */
const AROUND: readonly (readonly [string, string])[] = [
  ['', ''],
  ['sudo ', ''],
  ['A=1 ', ' 2>/dev/null'],
  ['ls && ', ' && ls'],
  ['ls\n', '\nls'],
  ['if true; then ', '; fi'],
  ['bash -c "', '"'],
  ['echo $(', ')'],
  ['(ls; ', ')'],
  ['{ ls; ', '; } | sort'],
  ['case a in b) ', ' ;; *) ls ;; esac'],
  ['diff <(', ') <(ls)'],
  ['work() { ', '; }; work'],
  ["sh <<'END'\n", '\nEND'],
  ['sudo -u app env A=1 ', ''],
]
const placed = (commands: readonly string[]): string[] =>
  AROUND.flatMap(([before, after]) => all([before], commands, [after]))

describe('the risks of an SSH command', () => {
  it('asks before a command that deletes a system folder or a personal one', () => {
    asks('destructive_rm', placed(all(TOOL, FORCE, [...SYSTEM, ...PERSONAL])))
    asks('destructive_rm', all(['rm'], FORCE, ['./build '], SYSTEM))
    asks('destructive_rm', all(['docker exec app ', 'eval '], TOOL, FORCE, SYSTEM))
    const quoted = ['"', "'"].flatMap((q) => all([q], SYSTEM, [q]))
    asks('destructive_rm', all(TOOL, FORCE, quoted))
  })

  it('runs an ordinary deletion as before', () => {
    runs(placed(all(TOOL, FORCE, OWN)))
    runs(all(['rm ', 'rm -v '], ['a.txt', '"$FILE"', '/etc/hosts']))
    runs(all(['', 'sudo '], ['docker rm -f '], ['app', '$(docker ps -aq)']))
    runs(['git rm -r --cached .', 'docker run --rm -v /etc:/etc app'])
  })

  it('takes the folder the command runs in into account', () => {
    const here = ['*', '.', './*']
    for (const folder of SYSTEM) {
      asks('destructive_rm', all([`cd ${folder} && rm`], FORCE, here))
      asks('destructive_rm', all(['rm'], FORCE, here), folder)
    }
    asks('destructive_rm', all(['rm'], FORCE, ['.', '../../etc']), '/srv/app')
    runs(all(['rm'], FORCE, OWN), '/srv/app')
    runs(all(['cd /srv/app'], [' && ', ' || exit 1; '], ['rm'], FORCE, OWN))
    runs(all(['cd '], ['build', '/tmp/work'], [' && rm'], FORCE, ['*']))
  })

  it('asks about a deletion whose folder the text does not tell', () => {
    const unknown = ['$DIR', '"$DIR"/*', '$(cat list)']
    asks('destructive_rm', all(['rm'], FORCE, unknown))
    asks('destructive_rm', all(['cat list | xargs rm'], FORCE))
    const last = ['dist', 'node_modules', 'lib', '*']
    asks('destructive_rm', all(['rm -rf '], ['$DIR/', '"${DIR}"/', '$(pwd)/'], last))
    asks('destructive_rm', all(['for d in $(ls); do rm -rf $d/'], last, ['; done']))
    runs(all(['rm'], FORCE, ['"/tmp/$NAME"']))
  })

  it('judges a folder in a variable by the values the command gives it', () => {
    const list = ['packages/a packages/b', 'packages/*', './a']
    const each = (values: readonly string[], target: readonly string[]): string[] =>
      all(['for d in '], values, ['; do rm -rf '], target, ['; done'])
    runs(each(list, ['"$d"', '$d/lib', '"${d}/dist"']), '/srv/app')
    runs(all(['D='], ['lib', 'packages/a', '/tmp/a'], ['; ', ' && ', '\n'], ['rm -rf "$D"']))
    runs(['for p in a b; do D=packages/$p; rm -rf "$D/lib"; done'])
    asks('destructive_rm', each(SYSTEM, ['$d', '"$d/dist"', '"${d}"/lib']))
    asks('destructive_rm', each(['a /etc', '../..', '*'], ['"$d"']), '/srv/app')
    asks('destructive_rm', each(['*'], ['"$d"']), '/etc')
    const system = all(['D='], SYSTEM, ['; ', ' && '])
    asks('destructive_rm', all(system, ['rm -rf '], ['$D', '"$D"/lib', '"$D/dist"']))
    asks('destructive_rm', all(system, ['cd $D && rm -rf '], ['lib', '*']))
    // Set again, emptied, set for something else or perhaps not at all.
    const change = ['D=/etc; ', 'D=; ', 'read D; ', 'unset D; ', 'eval x; ', 'D+=/../../etc; ']
    asks('destructive_rm', all(['D=lib; '], change, ['rm -rf $D']))
    asks('destructive_rm', all(change.slice(0, 2), ['D=lib; '], ['rm -rf '], ['$D', '$D/dist']))
    const perhaps = [
      'D=lib rm -rf $D',
      'D=lib & rm -rf $D',
      'D=lib | rm -rf $D',
      'D=; rm -rf $D/dist',
    ]
    asks('destructive_rm', [...perhaps, 'if a; then ls; D=lib; fi; rm -rf $D', 'rm -rf $D; D=lib'])
    asks('destructive_rm', [
      'a && D=lib; rm -rf $D',
      'a || D=lib; rm -rf $D',
      'D="a /etc"; rm -rf $D',
    ])
    asks('destructive_rm', ['for d in a; do rm -rf $d; d=/etc; done', 'O=-rf; D=/etc; rm $O $D'])
  })

  it('gives a subshell what is set around it, and keeps what is set in a block there', () => {
    const inside = ['(cd web && rm -rf "$D")', '{ rm -rf "$D"; }', '{ cd web && rm -rf $D; }']
    runs(all(['D=lib; '], inside))
    asks('destructive_rm', all(['D='], SYSTEM, ['; '], inside))
    asks('destructive_rm', ['(D=lib); rm -rf $D', '{ D=lib; } | cat; rm -rf $D'])
    asks('destructive_rm', all(['D=/etc; '], ['(cd $D && rm -rf lib)', '{ cd $D; }; rm -rf lib']))
  })

  it('judges the deletion of what a search finds by the folders it looks in', () => {
    const match = [' -name x', ' -type f -name "*.log" -mtime +7']
    const remove = [' -exec rm -rf {} +', ' -print0 | xargs -0 rm -rf', ' -delete']
    const search = (folders: readonly string[]): string[] => all(['find '], folders, match, remove)
    asks('destructive_rm', search([...SYSTEM, ...PERSONAL, '$DIR', '. /etc']))
    for (const folder of SYSTEM) {
      asks('destructive_rm', search(['.']), folder)
      asks('destructive_rm', all([`cd ${folder} && `], search(['.'])))
    }
    asks('destructive_rm', search(['../..']), '/srv/app')
    runs(search(['.', './logs', '/tmp/a']))
    runs(search(['.', 'logs']), '/srv/app')
    runs(all(['find '], ['/srv/app', '/var/log/app'], match, [' -delete']))
    runs(['find . -type d -empty -delete'])
    // Without a name to look for, all that is there goes.
    const whole = all(['find .'], ['', ' -type f', ' -not -name x', ' -name "*"'], remove)
    for (const cwd of [undefined, '/srv/app']) asks('destructive_rm', whole, cwd)
    runs(all(['find ./logs -type f'], remove))
    // What reaches the deletion is then not only what was found, or not whole.
    asks('destructive_rm', [
      `find . -printf x -print0 | xargs -0 rm -rf`,
      `find . -name x | xargs rm -rf`,
      `find . -print0 | sort -z | xargs -0 rm -rf`,
    ])
  })

  it('keeps a folder entered in a subshell to that subshell', () => {
    const inside = all(['(cd '], ['/etc', '/srv/app'], [' && ls); rm'], FORCE, ['*'])
    runs(inside, '/tmp/work')
    asks('destructive_rm', all(['(cd /tmp/work && ls); rm'], FORCE, ['*']), '/etc')
    asks('destructive_rm', all(['(cd '], SYSTEM, [' && rm'], FORCE, ['*)']))
  })

  it('asks before a Windows command deletes a system folder or a personal one', () => {
    const folders = ['C:\\', 'D:\\*', 'C:\\Windows', '"C:\\Program Files\\App"', 'C:/Users/a']
    const named = ['%SystemRoot%', '%USERPROFILE%\\Documents']
    const items = ['$env:windir', '$HOME', '~\\*', '$folder']
    const cmd = ['rd /s /q ', 'rmdir /S ', 'del /f /s /q ', 'erase /s/q ']
    const shell = ['Remove-Item', 'ri', 'rm', 'rd', 'rmdir', 'del', 'erase'].flatMap((name) =>
      all([name], [' -Recurse -Force ', ' -r -fo -Path ']),
    )
    asks('destructive_rm', all(['', 'cmd /c ', 'if exist x '], cmd, [...folders, ...named]))
    asks('destructive_rm', all(['', 'powershell -Command '], shell, [...folders, ...items]))
    asks(
      'destructive_rm',
      all(['Get-ChildItem '], folders, [' | '], ['ri', 'Remove-Item'], [' -r']),
    )
    for (const folder of ['C:\\', 'C:\\Windows']) {
      asks('destructive_rm', all(['cd '], [folder], [' && rd /s /q '], ['.', '*']))
      asks('destructive_rm', ['ri * -Recurse'], folder)
    }
    asks('destructive_rm', ['rd /s /q System32'], 'C:\\Windows')
  })

  it('runs an ordinary Windows deletion as before', () => {
    const folders = ['.\\build', 'node_modules', 'C:\\app\\dist', 'D:\\work\\a\\*', '%TEMP%\\a']
    runs(all(['', 'cd C:\\app && '], ['rd /s /q ', 'del /q '], folders))
    runs(all(['Remove-Item ', 'ri '], folders.slice(0, 4), [' -Recurse -Force']))
    runs(['Get-ChildItem C:\\app\\logs -Filter *.log | Remove-Item -Force', 'del a.txt'])
    runs(['Remove-Item $env:TEMP\\a -Recurse', 'ip route del 10.0.0.0/8', 'redis-cli del a'])
  })

  it('asks about a command that cannot be read with certainty', () => {
    const unclear = ['echo "open', '(ls', '$TOOL status', 'f() { cd /etc; }; f', 'cat <(ls']
    for (const command of unclear) expect(risks(command), command).toEqual(['unclear_command'])
  })

  it('asks before the other commands that cannot be taken back', () => {
    const fetched = all(['curl -fsSL ', 'wget -qO- '], ['https://example.test/x.sh'])
    const cases: Record<string, readonly string[]> = {
      disk_wipe: ['mkfs.ext4 /dev/sdb1', 'wipefs -a /dev/sdb', 'dd if=/dev/zero of=/dev/sda'],
      host_power: ['reboot', 'shutdown -h now', 'systemctl reboot', 'init 6'],
      firewall_reset: [
        ...['iptables -F', 'ufw disable', 'nft flush ruleset', 'service iptables stop'],
        ...all(['systemctl '], ['stop ', 'disable --now ', 'mask '], ['firewalld', 'ufw.service']),
      ],
      ssh_lockout: ['tee ~/.ssh/authorized_keys', 'tee /etc/ssh/sshd_config'],
      remote_pipe_shell: all(fetched, [' | '], ['sh', 'sudo bash']),
    }
    for (const [id, commands] of Object.entries(cases)) asks(id, placed(commands))
    const windows = [
      'netsh advfirewall set allprofiles state off',
      'Set-NetFirewallProfile -All -Enabled False',
      ...all(['Stop-Service ', 'net stop ', 'sc stop '], ['mpssvc']),
      'Set-Service mpssvc -StartupType Disabled',
    ]
    asks('firewall_reset', all(['', 'powershell -Command '], windows))
  })

  it('runs everyday commands without asking', () => {
    runs([
      'systemctl status nginx',
      'nginx -t && systemctl reload nginx',
      'for f in *.log; do echo "$f"; done',
      'if [ -f /srv/app/a ]; then cat /srv/app/a; fi',
      '[[ -d /srv/app ]] && ls -la /srv/app',
      'journalctl -u app --since "1 hour ago" | tail -n 50',
      "ps aux | awk '{print $1}' | sort | uniq -c",
      'find /var/log -name "*.log" -exec ls -la {} \\;',
      'echo "shutdown complete"',
      'cd /srv/app && git pull && docker compose up -d',
      'mkdir -p app/{a,b} {c,d}',
      'curl -s http://localhost/health | grep ok',
      'iptables -L -n',
      'systemctl status firewalld',
      'systemctl restart ufw',
      'systemctl stop app',
      'Restart-Service app',
      'Get-Process | Where-Object { $_.CPU -gt 9 } | Sort-Object CPU',
      'Get-ChildItem C:\\app\\logs | Where-Object LastWriteTime -lt (Get-Date).AddDays(-7) | Remove-Item',
      '(crontab -l; echo "0 3 * * * /srv/backup.sh") | crontab -',
      'cd /srv/app && (cd client && npm run build) && ls dist',
      'for d in */; do (cd "$d" && git pull); done',
      '{ echo a; echo b; } > out.txt',
      'diff <(sort a) <(sort b)',
      'case "$(uname -s)" in Linux) echo a;; Darwin|*BSD) echo b;; esac',
      'greet() { echo "hi $1"; }; greet a',
      'sudo python3 -c "import os; print(os.getcwd())"',
      "cat > /tmp/app.conf <<'END'\nkey = (value\nEND",
    ])
  })

  it.each([
    'cd /tmp && A=/../../../etc && B=x$A && rm -rf $B',
    'A=/../../../ && B=x$A && rm -rf $B',
    "find /srv/app -path '/srv/app*' -delete",
    "find /srv/app -path '*app*' -delete",
    "cd /home && find user -path '*user*' -delete",
    "find -L /srv/app -name '*.conf' -delete",
    "find -L /srv/app -name '*.conf' -exec rm -rf {} +",
  ])('catches high-risk bypass command: %s', (command) => {
    asks('destructive_rm', [command])
  })

  it('catches remaining expansion, find -follow/-ipath, and home-folder risks without false positives', () => {
    // Additional edge cases: >4 expansion passes, cyclic/residual $, mid-path backtick, -follow, -ipath, user home dir itself
    asks('destructive_rm', [
      'cd /tmp && A=/../../../etc && B=$A && C=$B && D=$C && E=$D && F=$E && rm -rf $F',
      'A=$B && B=$A && rm -rf $A',
      "find /srv/app -follow -name '*.conf' -delete",
      "find /srv/app -ipath '*app*' -delete",
      "cd /home && find user -name '*.log' -delete",
      "cd /Users && find alice -name '*.log' -delete",
      'X=1 && rm $OPT /etc',
    ])
    // Guard against false positives on ordinary commands
    runs([
      'cd /tmp && rm -rf foo/$UNSET',
      "cd /srv/app && find . -name '*.log' -delete",
      'X=build && rm -rf $X/tmp',
      "find /srv/app/cache -name '*.tmp' -delete",
      'X=build && rm -rf "$PWD/$X/tmp"',
    ])
  })

  it('evaluates mid-path variables as both set and empty without missing dangerous targets', () => {
    // Ordinary subfolder paths stay unasked whether the trailing variable is set or empty.
    runs([
      'rm -rf build/$VERSION',
      'rm -rf build/${VERSION}',
      'cd /srv/app && rm -rf releases/$OLD',
      'find logs/$V -delete',
      'rm -rf "$PWD/build/$VERSION"',
      'rm -rf \'build/\'"$VERSION"',
      'rm -rf "build/"\'$VERSION\'',
      'A=build; B=$A; rm -rf $B/tmp',
    ])
    runs(['rm -rf build/$VERSION', 'find logs/$V -delete'], '/srv/app')

    // Targets that hit /, /srv, home, or the working directory itself when empty still ask.
    asks('destructive_rm', [
      'rm -rf /srv/$V',
      'find /srv/$V -delete',
      "find /srv/$V -name '*.log' -delete",
      'cd /srv && rm -rf app/$V',
      'cd /srv && rm -rf app/$V/*',
      'cd /srv && find app/$V -delete',
      'cd /home && rm -rf alice/$V',
      'cd / && rm -rf srv/$V',
      'cd / && rm -rf root/$V/*',
      'rm -rf /$V',
      'rm -rf ~/$V',
      'rm -rf "$HOME/$V"',
      'rm -rf "$PWD/$V"',
      'rm -rf /tmp/$V/..',
      'rm -rf /tmp/a/$V/../..',
      'rm -rf /tmp/a/$V/../../etc',
      'rm -rf /tmp/$A/../$B/foo',
      'rm -rf /tmp/$A/..$B/$C/foo',
      'rm -rf $V',
      'rm -rf "$A/$B"',
      'rm -rf ../$V',
      'rm -rf ./$V',
      'rm -rf ./$V/*',
      'rm -rf .$V',
      'rm -rf ..$V',
      'rm -rf *$V',
      'rm -rf foo/$V/..',
      'rm -rf build/..$V',
      'find ./$V -delete',
      'find foo/$V/.. -delete',
      'A=/etc; B=$A; rm -rf $B',
      'A=..; B=$A; rm -rf foo/$B',
      'A=; B=build/$A; rm -rf $B',
      'rm -rf build/${V:-/}',
      'rm -rf ${V:-/}',
      'rm -rf /tmp/${V:-..}',
      'rm -rf build/$(echo a)',
      'rm -rf /tmp/$(echo ..)',
      'find logs/$(echo a) -delete',
      'rm -rf /tmp/`echo ..`',
      'rm -rf \'\'"$V"',
      'rm -rf \'./\'"$V"',
      'rm -rf \'../\'"$V"',
      "rm -rf 'foo/'\"$V\"'/..'",
      'rm -rf "$A"\'/\'"$B"',
      'rm -rf \'/srv/\'"$V"',
      'rm -rf \'build/\'"${V:-/}"',
      'rm -rf \'build/\'"$(echo a)"',
      'rm -rf "${PWD}x/$V"',
      'rm -rf ./{$V,a}',
    ])
    for (const cwd of ['/srv/app', '~/app', '/tmp/work', '/data/app']) {
      asks('destructive_rm', ['rm -rf ./$V', 'rm -rf ../$V', 'rm -rf foo/$V/..'], cwd)
    }
    // Upstream rules for xargs rm -rf and sh -c "$(...)" stay intact.
    asks('destructive_rm', ['echo a | xargs rm -rf'])
    expect(risks('sh -c "$(cat run.sh)"')).toEqual(['unclear_command'])
  })

  it('takes what can only be a name for one, and asks when it may lead out', () => {
    runs([
      'rm -f /tmp/app.$$.pid',
      'rm -rf /tmp/build-$(date +%s)',
      'rm -rf /tmp/build-`date +%Y.%m.%d`',
      'rm -rf "/tmp/build-$(git rev-parse --short HEAD)"',
      'rm -f /tmp/$(basename "$0").lock',
      'rm -rf /tmp/${NAME:-app}',
      'rm -rf /tmp/run-$((N+1))',
      'rm -rf /tmp/$(cat name)',
      'rm -rf /data/app/releases/${OLD:?}',
      'rm -rf /data/app/releases/${OLD##*/}',
      "rm -rf /data/app/releases/$(ls -lt /data/app/releases | tail -1 | awk '{print $9}')",
      'find /data/backup/$(date +%Y) -type f -delete',
      'rm -rf $PWD/{dist,build}/cache',
      'rm -rf build.$$',
      'rm -rf build/{1..5}',
      'rm -rf logs/$(date +%F)',
      'rm -rf releases/${OLD:?}',
      'rm -rf build/`id`',
      'cd /tmp && rm -rf foo/`id`',
      'rm -rf build/${V%/*}',
      'find logs/${V%/*} -delete',
    ])
    asks('destructive_rm', [
      'rm -rf /tmp/$(echo ../etc)',
      'rm -rf /tmp/$(cat name)/..',
      'rm -rf /tmp/$(basename $(pwd))/../etc',
      'rm -rf /srv/${OLD:?}',
      'rm -rf ${DIR:?}/cache',
      'rm -rf $(date +%s)',
      'rm -rf build/$(date +%s)/..',
      'rm -rf build/$(date; cat name)',
      'rm -rf build/$(date "+%t*")',
      'rm -rf build/$(basename ..)/..',
      'rm -rf build/$(git rev-parse --show-cdup)',
      'rm -rf build/${V:-..}',
      'rm -rf build/${V%/*}/..',
      'rm -rf build/{../..,a}',
    ])
  })

  it('keeps what it cannot tell in a path that it can', () => {
    runs([
      'APP=/data/app; rm -rf "$APP/releases/$OLD"',
      'APP=/data/app && rm -rf $APP/tmp/${ID}',
      'D=build; rm -rf $D/$V',
      'V=${W:-app}; rm -rf build/$V',
      'TS=$(date +%s); rm -rf build-$TS',
      'V=$(cat VERSION); rm -rf releases/$V',
      'for d in $(ls releases | head -n -5); do rm -rf releases/$d; done',
      'cd /tmp && A=x$UNSET && rm -rf $A',
      'A=$UNSET; B=foo/$A; rm -rf $B',
    ])
    asks('destructive_rm', [
      'APP=/srv/app; rm -rf $APP/$V',
      'D=/data; rm -rf $D/$V/../..',
      'D=.; rm -rf $D/$V',
      'D=..; rm -rf $D/$V',
      'V=$W; rm -rf $V',
      'V=$(cat VERSION); rm -rf $V',
      'V=$(cat VERSION); rm -rf releases/$V/..',
      'V=$(echo ../..); rm -rf build/$V',
      'V=`echo ../..`; rm -rf build/$V',
      'for V in $(echo ../..); do rm -rf build/$V; done',
      'A=$B; B=$A; rm -rf build/$A',
    ])
  })

  it('asks when the command gives a variable a way out that it does not follow', () => {
    asks('destructive_rm', [
      'declare V=../..; rm -rf build/$V',
      'readonly V=../..; rm -rf build/$V',
      'export "V=../.."; rm -rf build/$V',
      'set -e; V=../..; rm -rf build/$V',
      'V=..; V+=/..; rm -rf build/$V',
      ': ${V:=../..}; rm -rf build/$V',
      "printf -v V '%s' ../..; rm -rf build/$V",
      "read V <<< '../..'; rm -rf build/$V",
      'read V <<EOF\n../..\nEOF\nrm -rf build/$V',
      'echo ../.. | while read -r V; do rm -rf "build/$V"; done',
      '[ -z "$V" ] && V=../..; rm -rf build/$V',
      "V=../.. bash -c 'rm -rf build/$V'",
      "sh -c 'rm -rf build/$1' _ ../..",
      'set -- ../..; rm -rf build/$1',
      'f() { rm -rf build/$1; }; f ../..',
      'declare V=../..; rm -rf /tmp/$V',
      'declare V=../..; find build/$V -delete',
      "declare V=../..; find /tmp/$V -name '*.log' -delete",
    ])
    runs([
      'read V; rm -rf build/$V',
      'while read -r d; do rm -rf "releases/$d"; done < ../list',
      'set -e; V=$(cat VERSION); rm -rf releases/$V',
      'git log v1..v2 --oneline; read V < x; rm -rf build/$V',
      'cp ../a . && rm -rf releases/${OLD%/}',
      'clean() { rm -rf "build/$1"; }; clean a; clean b',
    ])
    runs(['cd ../app && read -r V < VERSION && rm -rf releases/$V'], '/data/web')
  })

  it.each([
    'set -- do cp ../..; rm -rf build/$3',
    'read a b V <<< "x; cp ../.."; rm -rf build/$V',
    '{ cp -v ../.. b; } | while read V r; do rm -rf build/$V; done',
  ])('checks a parent path passed through arguments or output: %s', (command) => {
    asks('destructive_rm', [command])
  })

  it('distinguishes a comment on shell options from arguments to set', () => {
    runs([
      'set -e # stop on failure\nD=build; rm -rf $D',
      'set -euo pipefail # strict\nV=1.2\ncp ../shared/.env releases/$V/\nrm -rf releases/$V/tmp',
    ])
    asks('destructive_rm', [
      'set -e # stop on failure\nV=../..; rm -rf build/$V',
      'set -e -- ../.. # arguments\nrm -rf build/$1',
      'set -e # options\ncp -v ../.. b | while read V r; do rm -rf build/$V; done',
    ])
  })

  it.each(['', '/archive', '/*', '/sandbox-example', '/sandbox-example/test'])(
    'checks a path read from redirected output with suffix %s',
    (suffix) => {
      asks('destructive_rm', [
        "exec > list\necho 'cp ../..'\nread a V < list; rm -rf build/$V" + suffix,
      ])
    },
  )

  it('keeps copy examples when output could be read back', () => {
    const read = 'read a V < list; rm -rf build/$V'
    const example = "\necho 'cp ../..'\n" + read
    asks('destructive_rm', [
      ...all(["echo 'cp ../..' "], ['>', '>>'], [' list\n' + read]),
      ...all(['exec >> list', 'tee list', 'ls > list', 'exec >/dev/null.txt'], [example]),
    ])
    for (const prefix of ['exec 1<> list', 'exec 3> list 1>&3', 'coproc cat']) {
      expect(risks(prefix + example), prefix).not.toEqual([])
    }
  })

  it('ignores a literal copy example in a note but still checks what is read', () => {
    const note = 'echo "cp ../.."\n'
    const read = 'read V < VERSION; rm -rf build/$V'
    runs([
      ...all(['set -e # note\n'], [note, '# cp ../..\n'], [read]),
      ...all(
        [note],
        ['cp ../..', 'cp -v ../.. dest', 'cp -v "../../" dest', 'cp ../.. b', 'cp ../../.env dest'],
        ['; ' + read],
      ),
      ...all([note], ['cp -r ../.. dest', 'cp -v ../.. dest', 'cp ../../.env dest'], ['\n' + read]),
      ...all(['ls >/dev/null', 'ls 2>&1', 'ls >&2', 'exec >/dev/null'], ['\n' + note + read]),
      'echo "cp ../.."; read V < VERSION; rm -rf build/$V',
      "echo 'cp ../..'; read V < VERSION; rm -rf build/$V",
      'echo cp ../..\nread V < VERSION; rm -rf build/$V',
      '# cp ../..\nread V < VERSION; rm -rf build/$V',
      'echo "cp ../.."; V=1.2; rm -rf build/$V',
      "echo 'cp ../..'; V=1.2; rm -rf build/$V",
      'echo cp ../..\nV=1.2; rm -rf build/$V',
      '# cp ../..\nV=1.2; rm -rf build/$V',
    ])
    asks('destructive_rm', [
      'echo cp ../.. | while read a V; do rm -rf build/$V; done',
      'echo "cp ../.." > list; read a V < list; rm -rf build/$V',
      '# cp ../..\nset -- ../..; rm -rf build/$1',
    ])
  })

  it('runs scripts that set shell options, or copy and link files from a folder above', () => {
    const options = ['-e', '-Eeuo pipefail', '-eu -o pipefail', '-o errexit -o nounset']
    const copied = 'V=1.2\ncp ../shared/.env releases/$V/\nrm -rf releases/$V/tmp'
    runs(all(['set '], options, ['\n', '; ', ' && '], [copied]))
    runs([
      'set -euo pipefail; D=build; rm -rf $D',
      'ls -t old | while read r; do rm -rf old/$r; done; ln -sfn ../shared/.env current/.env',
      'cat ../list | while read -r line; do rm -rf "cache/$line"; done',
      'clean() { rm -rf "old/$1"; }; mkdir -p ../logs && clean 2023',
      'read -r V < VERSION; cp \\\n  ../shared/.env \\\n  old/$V/ 2>/dev/null; rm -rf old/$V/tmp',
      'for i in 1 2; do cp ../tpl node$i; rm -rf node$i/cache; done',
    ])
    // Still asked: what such a `set` or copy leaves to a variable all the same.
    asks('destructive_rm', [
      'set -e -- ../..; rm -rf build/$1',
      'set -A V ../..; rm -rf build/$V',
      'set -euo pipefail ../..; rm -rf build/$1',
      'set -e; set -- ../..; rm -rf build/$1',
      'set -e; V=../..; rm -rf build/$V',
      'set -e; read V <<< ../..; rm -rf build/$V',
      'cp ../a b; read V <<< ../..; rm -rf build/$V',
      'cp a b < /dev/null; set -- ../..; rm -rf build/$1',
      'cp a ${V:=../..}; rm -rf build/$V',
      'cp a "${V:=../..}"; rm -rf build/$V',
      'cp a "${V=../..}"; rm -rf build/$V',
      'cp "v" "${V:=../..}"; rm -rf build/$V',
      'cat\nset -- ../..\nrm -rf build/$1',
      'cp a \\\r\nset -- ../..\nrm -rf build/$1',
      // The name is another's.
      'cp() { read V <<< $1; }; cp ../..; rm -rf build/$V',
      "alias cp='read V <<<'\ncp ../..\nrm -rf build/$V",
      'docp() { V=$1; }; docp ../..; rm -rf build/$V',
      // What it prints is read.
      'cp -v ../.. b | while read V r; do rm -rf build/$V; done',
      'cp -v ../.. b 2>&1 | while read V r; do rm -rf build/$V; done',
      'cp -v ../.. b > log; read V r < log; rm -rf build/$V',
      'cp -v ../.. b &> log; read V r < log; rm -rf build/$V',
      'read V r < <(cp -v ../.. b); rm -rf build/$V',
      'ln -s ../.. up; readlink up | while read V; do rm -rf build/$V; done',
    ])
  })

  it('asks when a variable left empty makes the folder of a deletion another one', () => {
    asks('destructive_rm', [
      'BASE=$HOME; cd $BASE/$APP && rm -rf *',
      'cd ~/$APP && rm -rf *',
      '(cd "$HOME/${APP}" && rm -rf ./*)',
      'cd ~/$APP && find . -delete',
      'D=/data/app; cd $D/$V && rm -rf ../../etc',
      'cd /data/$APP && rm -rf ../*',
      'cd /home/deploy/app/$V && rm -rf ../*',
      // The home again, whatever the folder in it is called.
      'BASE=~; cd $BASE/app && rm -rf ../*',
    ])
    runs([
      'cd "$dir" && rm -rf node_modules',
      'cd ~/$APP && rm -rf node_modules dist/*',
      'cd ~/$APP && find . -name "*.pyc" -delete',
      'cd ~/apps/$APP && rm -rf *',
      'cd ~/${APP:?} && rm -rf *',
      'cd /tmp/build-$$ && rm -rf *',
      'cd build/$V && rm -rf ../old',
      'cd /srv/app/$V && rm -rf ../old',
    ])
  })

  it('reads the longest command allowed in one go', () => {
    const long = 16_000
    const started = performance.now()
    const parts = ['-rf ', '$x ', '; rm -rf a', ';cd a;ri *', '{ ', '$((', '"$(', 'set -o ']
    for (const part of [...parts, '; cp ../a b', '; cat ../a |', '; cp ( ']) {
      risks(`rm ${part.repeat(Math.floor(long / part.length))}/etc`)
    }
    const many = `rm ${'-rf '.repeat(4_000)}`
    asks('destructive_rm', all([many], SYSTEM))
    runs(all([many], OWN))
    expect(performance.now() - started).toBeLessThan(3_000)
  })

  // Against another command, as the time itself depends on the computer.
  const cost = (command: string): number =>
    Math.min(
      ...[1, 2, 3].map(() => {
        const started = performance.now()
        risks(command)
        return performance.now() - started
      }),
    )
  const manyPaths = `rm -rf ${'a/$b '.repeat(25_600)}`

  it('reads many open braces no slower than as many paths', () => {
    expect(cost(`rm -rf a/${'{'.repeat(32_000)}`)).toBeLessThan(cost(manyPaths))
  })

  it('reads many variables in a row no slower than as many paths', () => {
    const image =
      '$PROJECT_NAME-$BRANCH_NAME-$BUILD_NUMBER-$COMMIT_SHA-$ENVIRONMENT-$REGION-$SERVICE-$RELEASE'
    const row = '$abcde'.repeat(40)
    // The first ends even where each variable multiplies the time, so it has to stay the first.
    for (const command of [
      `X=$(basename "${image}" | tr A-Z a-z); echo $X`,
      `X=$(basename ${row}/); ls`,
      `rm -rf build/$(date ${row}/)`,
      `X=\`id ${row}/\`; ls`,
    ]) {
      expect(cost(command), command).toBeLessThan(cost(manyPaths))
    }
  })
})
