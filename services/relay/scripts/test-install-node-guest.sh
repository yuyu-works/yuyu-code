#!/bin/sh
# What scripts/test-install-node.sh runs inside a container, one part of it:
#
#   guest.sh install|update|fail|disk|old|taken
set -u
cd /
bad=0
ok() { echo "  ok    $1"; }
no() {
	echo "  FAIL  $1"
	bad=1
}
check() {
	what=$1
	shift
	if "$@" >/dev/null 2>&1; then ok "$what"; else no "$what"; fi
}
api() { curl -fsS "http://127.0.0.1:8080/control/$1"; }
# publish <version> makes it the latest release and the only one; offer <version> only adds it.
publish() { rm -rf /test/site/*; cp -R "/test/$1/." /test/site/; }
offer() { rm -rf "/test/site/download/v$1"; cp -R "/test/$1/download/." /test/site/download/; }
# soon <seconds> <command...> waits for it to succeed.
soon() {
	left=$(($1 * 4))
	shift
	until "$@" >/dev/null 2>&1; do
		left=$((left - 1))
		[ "$left" -gt 0 ] || return 1
		sleep 0.25
	done
}
script=install.sh
# run <expected status> <text the output has> <arguments...>
run() {
	want=$1 text=$2
	shift 2
	out=$(sh -s -- --lang en "$@" <"/test/$script" 2>&1)
	got=$?
	if [ "$got" = "$want" ] && printf '%s' "$out" | grep -q "$text"; then return 0; fi
	printf '%s\n' "--- exit $got, wanted $want and '$text':" "$out" | sed 's/^/        /' >&3
	return 1
}
exec 3>&1
# Every file but those that a running system and the user tools change by themselves.
snapshot() {
	find / -xdev \( -path /proc -o -path /sys -o -path /run -o -path /tmp -o -path /test -o -path /var/log -o -path /var/tmp -o -path /var/lib/systemd -o -path /var/lib/dnf -o -path /var/cache \) -prune \
		-o \( -type f -o -type l -o -type d \) ! -name 'passwd-' ! -name 'shadow-' ! -name 'group-' ! -name 'gshadow-' ! -name '.pwd.lock' ! -name '.updated' ! -name '__db.*' \
		-printf '%p %y %m %U %G %s %l' \( -type f -printf ' %T@' -o -true \) -printf '\n' 2>/dev/null |
		sed -E 's/^(\/[^ ]* d [0-9]+ [0-9]+ [0-9]+) [0-9]+/\1/; s/^(\/etc\/(passwd|shadow|group|gshadow) .*) [0-9.]+$/\1/' | sort
	sha256sum /etc/passwd /etc/group /etc/shadow
}
ports() { cat /proc/net/tcp /proc/net/tcp6 | awk '$4 == "0A" { print $2 }' | sort -u; }

bin=/opt/yuyu-node/bin
data=/var/lib/yuyu-node
env_file=/etc/yuyu-node.env
unit=/etc/systemd/system/yuyu-node.service
both="yuyu-node-launcher yuyu-relay"
pin() { api node | sed 's/.*"pin":"\([^"]*\)".*/\1/'; }
beats() { api node | sed 's/.*"beats":\([0-9]*\).*/\1/'; }
port() { sed -n 's/^KETTU_RELAY_LISTEN=.*:\([0-9]*\)$/\1/p' $env_file; }
setting() { sed -n 's/^KETTU_RELAY_AUTO_UPDATE=//p' $env_file; }
turn() {
	sed -i "s/^KETTU_RELAY_AUTO_UPDATE=.*/KETTU_RELAY_AUTO_UPDATE=$1/" $env_file
	systemctl restart yuyu-node
}
active() { systemctl is-active --quiet yuyu-node; }
version_is() { [ "$($bin/yuyu-relay version)" = "$1" ]; }
launcher_is() { [ "$($bin/yuyu-node-launcher version)" = "$1" ]; }
answers() { [ "$(curl -sk -o /dev/null -w '%{http_code}' "https://127.0.0.1:$(port)/v1")" = 200 ]; }
main_pid() { systemctl show -p MainPID --value yuyu-node; }
program_pid() { pgrep -P "$(main_pid)"; }
home_is() { [ "$(getent passwd yuyu-node | cut -d : -f 6)" = "$1" ]; }
as_node() { setpriv --reuid yuyu-node --regid yuyu-node --clear-groups "$@"; }
same() { [ "$1" = "$2" ]; }
holds() { [ "$(ls "$1" | tr '\n' ' ')" = "${2:+$2 }" ]; }
more_beats() { [ "$(beats)" -gt "$1" ]; }
# What the last heartbeat said: which version runs, and how it is with updates.
runs() { api node | grep -q "\"version\":\"$1\"}\$"; }
says() { [ "$(api node | sed 's/.*"updater":\(.*\),"version":.*/\1/')" = "$1" ]; }
idle='{"launcher":1,"enabled":true}'
off='{"launcher":1,"enabled":false}'
# is <what> <command...> is that command, and says which step of a check failed.
is() {
	step=$1
	shift
	"$@" && return 0
	echo "        missing: $step" >&3
	return 1
}
passes() {
	said=$(curl -sS http://127.0.0.1:8080/control/pass 2>&1)
	[ -z "$said" ] || echo "        $said" >&3
	[ -z "$said" ]
}
# Whether the node is what it was: version $1 runs, with the port and the certificate in $first,
# says so in its heartbeats, and passes messages between a computer and a device.
goes_on() {
	is "heartbeats" soon 30 more_beats "$(beats)" && is "version $1" runs "$1" &&
		is "its port and certificate" same "$(port) $(pin)" "$first" && is "an answer to clients" answers &&
		is "messages passed on" passes
}
beating() {
	before=$(beats)
	systemctl restart yuyu-node
	soon 30 more_beats "$before"
}
theirs() {
	[ "$(ps -o uid= -p "$(main_pid),$(program_pid)" | tr -d ' ' | sort -u)" = "$(id -u yuyu-node)" ] &&
		[ "$(ps -o comm= -p "$(program_pid)")" = yuyu-relay ]
}
confined() {
	status=/proc/$(program_pid)/status
	grep -q '^NoNewPrivs:.1$' "$status" && grep -q '^CapBnd:.0*$' "$status" && grep -q '^CapEff:.0*$' "$status" && grep -q '^Seccomp:.2$' "$status"
}
limited() {
	awk -v most="$(systemctl show -p MemoryMax --value yuyu-node)" '/^MemTotal/ { share = most / $2 / 1024; exit !(share > 0.595 && share < 0.605) }' /proc/meminfo &&
		[ "$(systemctl show -p TasksMax --value yuyu-node)" = 1024 ] &&
		[ "$(awk '/^Max open files/ { print $4, $5 }' "/proc/$(program_pid)/limits")" = '65536 65536' ] &&
		[ "$(cat "/proc/$(program_pid)/oom_score_adj")" = 500 ]
}

# What the limits of the service let a program use, one of each kind that the processor runs.
reaches() {
	for reach in reach reach-32; do
		sed -e "s|^ExecStart=.*|ExecStart=/test/$reach\nType=oneshot\nStandardOutput=file:/run/$reach.out|" -e '/^Restart/d' -e '/^EnvironmentFile=/d' $unit >/run/systemd/system/reach.service
		systemctl daemon-reload
		systemctl start reach
		cat "/run/$reach.out"
	done
	rm -f /run/systemd/system/reach.service
	systemctl daemon-reload
	systemctl reset-failed reach
}
# systemd says so in the log of a line that it does not know. Before version 243 that is OOMPolicy, for
# what it did not do yet: end a service in which the kernel killed something.
understood() { ! journalctl --no-pager | grep -E '(yuyu-node|reach)\.service:[0-9]+:' | grep -v "Unknown lvalue 'OOMPolicy'"; }

# The install command run again after the node's key was lost, and the key then put back.
other_key() {
	mv $data /tmp/kept
	run 1 "wrong, expired or used" "$1"
	refused=$?
	systemctl stop yuyu-node
	rm -rf $data
	mv /tmp/kept $data
	systemctl reset-failed yuyu-node
	systemctl restart yuyu-node
	sleep 3
	return $refused
}
# An upgrade killed once it has put version $1 in place.
cut_short() {
	sh -s -- upgrade </test/install.sh >/dev/null 2>&1 &
	upgrading=$!
	soon 40 version_is "$1"
	kill -9 "$upgrading"
	version_is "$1" && [ -e $bin/yuyu-relay.old ]
}
# An upgrade that loses its terminal while the node is stopped, which takes longer here for that.
hung_up() {
	mkdir $unit.d
	printf '[Service]\nExecStop=/bin/sleep 3\n' >$unit.d/slow.conf
	systemctl daemon-reload
	setsid sh -s -- upgrade </test/install.sh >/dev/null 2>&1 &
	upgrading=$!
	soon 40 stopping
	kill -HUP -- "-$upgrading"
	wait "$upgrading"
	[ $? = 143 ] && stopping
}
stopping() { [ "$(systemctl show -p ActiveState --value yuyu-node)" = deactivating ]; }
# What an upgrade does before it replaces anything.
keep() {
	ln $bin/yuyu-node-launcher $bin/yuyu-node-launcher.old
	ln $bin/yuyu-relay $bin/yuyu-relay.old
	cp $unit $bin/yuyu-node.service.old
}

part_install() {
	code=$(api code)
	snapshot >/tmp/before
	ports >/tmp/ports-before

	echo " N27: refused, and nothing changed"
	printf 'x' >>/test/site/latest/download/SHA256SUMS
	check "wrong signature" run 1 "signature is wrong" "$code"
	publish 0.3.0
	for f in /test/site/download/v0.3.0/*.tar.gz; do printf 'x' >>"$f"; done
	check "wrong checksum" run 1 "does not match its signed checksum" "$code"
	publish 0.2.9
	check "a release from before the launcher" run 1 "does not hold the node's files" "$code"
	publish 0.3.0
	check "no signature" sh -c 'mv /test/site/latest/download/SHA256SUMS.sig /tmp/sig; sh -s -- --lang en "$1" </test/install.sh 2>&1 | grep "could not download"; mv /tmp/sig /test/site/latest/download/SHA256SUMS.sig' sh "$code"
	check "port in use" run 1 "in use by another program" "$code" --port 8080
	check "port below 1024" run 1 "1024 to 65535" "$code" --port 443
	check "malformed code" run 1 "cut short" "yn1_abc"
	check "not root" sh -c 'setpriv --reuid 65534 --regid 65534 --clear-groups sh -s -- --lang en "$1" </test/install.sh 2>&1 | grep "as root"' sh "$code"
	check "no systemd" sh -c 'unshare -m sh -c "mount -t tmpfs none /run/systemd && sh -s -- --lang en $1 </test/install.sh 2>&1" | grep "no systemd"' sh "$code"
	mkdir /tmp/few
	for tool in $(ls /usr/bin /usr/sbin /bin /sbin 2>/dev/null | grep -v '^openssl$' | grep -v ':' | sort -u); do ln -s "$(command -v "$tool" 2>/dev/null || echo /nonexistent)" "/tmp/few/$tool" 2>/dev/null; done
	check "a tool missing" sh -c 'PATH=/tmp/few sh -s -- --lang en "$1" </test/install.sh 2>&1 | grep "install -y openssl"' sh "$code"
	check "upgrade without a node" run 1 "no node on this machine" upgrade
	snapshot >/tmp/after
	ports >/tmp/ports-after
	if diff /tmp/before /tmp/after && diff /tmp/ports-before /tmp/ports-after; then ok "files and ports as before"; else no "files and ports as before"; fi

	echo " Install"
	api 'fail?call=join&status=424&error=unreachable'
	(sleep 6; api 'fail?call=join&status=0') &
	check "waits for the port, then joins" run 0 "cannot be reached from outside" "$code"
	check "runs" active
	check "answers clients" answers
	first="$(port) $(pin)"
	check "port from 20000 to 32000" test "$(port)" -ge 20000 -a "$(port)" -le 32000
	check "the launcher and the program run as its user" theirs
	check "without any right of root's" confined
	check "limits in force" limited
	check "which leave it the network and no more" same "$(reaches 2>/dev/null)" inet
	check "and are all known to this system" understood
	check "a home that nobody can write in" home_is /nonexistent
	check "data closed to others" sh -c '[ "$(stat -c "%a %U" /var/lib/yuyu-node)" = "700 yuyu-node" ] && [ "$(stat -c "%a %U" /etc/yuyu-node.env)" = "600 root" ]'
	check "programs only root can write" sh -c '[ "$(stat -c "%a %U" /opt/yuyu-node /opt/yuyu-node/bin /opt/yuyu-node/bin/* | sort -u)" = "755 root" ]'
	check "the code is gone" sh -c '! grep -rqF "$1" /var/lib/yuyu-node /etc /opt' sh "$code"
	check "the code is in no log" sh -c '! journalctl --no-pager 2>/dev/null | grep -qF "$1"' sh "$code"
	check "it updates itself" same "$(setting)" on
	check "and says so" soon 10 says "$idle"
	snapshot | grep -v 'yuyu-node' >/tmp/with
	grep -v yuyu-node /tmp/before >/tmp/without
	if diff /tmp/without /tmp/with | grep '^[<>]' | grep -vE '/etc/(passwd|shadow|group|gshadow|subuid|subgid)|/etc/systemd/system'; then no "other files as before"; else ok "other files as before"; fi

	echo " Install again"
	check "a used code still works for its own machine" run 0 "The node is running" "$code"
	check "the node goes on" goes_on 0.3.0
	check "a used code is refused with another key" other_key "$code"
	check "the node goes on after that" answers
	check "so does its port" run 1 "wrong, expired or used" "$code" --port 33333
	sleep 3
	check "with a port it was not told of" same "$(port) $(pin)" "$first"
	check "and answers" answers
	mkdir /tmp/elsewhere
	ln -s /tmp/elsewhere $data/join-code
	check "a new code" run 0 "updates itself from now on" "$(api code)"
	check "which follows no link" holds /tmp/elsewhere ""
	systemctl stop yuyu-node
	usermod --home $data yuyu-node
	rm $data/status
	as_node mkdir -p $data/status/x $data/join-code/x
	systemctl start yuyu-node
	check "folders in the place of what the script reads and writes" run 0 "The node is running" "$(api code)"
	check "and a home inside of its data" home_is /nonexistent
	check "same port and certificate" same "$(port) $(pin)" "$first"
	check "another port" run 0 "The node is running" "$(api code)" --port 23456
	first="23456 ${first#* }"
	check "is used" same "$(port) $(pin)" "$first"

	echo " N28: upgrade"
	check "nothing newer" run 0 "already the latest" upgrade
	publish 0.4.0
	check "to 0.4.0" run 0 "Upgraded from 0.3.0 to 0.4.0" upgrade
	check "both programs" sh -c '[ "$(/opt/yuyu-node/bin/yuyu-relay version) $(/opt/yuyu-node/bin/yuyu-node-launcher version)" = "0.4.0 0.4.0" ]'
	check "same port and certificate" goes_on 0.4.0
	check "heartbeats go on" beating
	publish 0.5.0
	check "one that does not start" run 1 "0.4.0 is back and running" upgrade
	check "the old one runs" goes_on 0.4.0
	check "with its launcher" launcher_is 0.4.0
	check "cut short after the switch" cut_short 0.5.0
	publish 0.4.0
	check "the old one comes back" run 0 "the version from before it is back" upgrade
	check "and runs" goes_on 0.4.0
	check "with its launcher" launcher_is 0.4.0
	# Killed with everything kept and nothing replaced yet.
	keep
	check "cut short before the switch" run 0 "the version from before it is back" upgrade
	# Killed on the way back, with the launcher from before in place and the program not.
	keep
	cp /test/serve $bin/new && mv $bin/new $bin/yuyu-relay
	: >$unit
	check "the way back cut short" run 0 "the version from before it is back" upgrade
	check "and runs" goes_on 0.4.0
	publish 0.3.0
	check "never to an older one" run 1 "is newer than" upgrade
	check "nothing left beside the programs" holds $bin "$both"
	check "nor beside the settings" sh -c '[ "$(ls -d /etc/yuyu-node*)" = /etc/yuyu-node.env ]'
	check "a stopped node" sh -c 'systemctl stop yuyu-node'
	publish 0.4.0
	rm -f $bin/yuyu-node-launcher
	check "is given its launcher and not started" run 0 "was not running before" upgrade
	check "and stays stopped" sh -c '! systemctl is-active --quiet yuyu-node'
	systemctl start yuyu-node
	check "until it is started" goes_on 0.4.0

	echo " Taken offline, uninstall"
	api 'node?status=removed' >/dev/null
	systemctl restart yuyu-node
	stopped() { ! active && [ "$(systemctl show -p SubState --value yuyu-node)" != auto-restart ] && [ "$(systemctl show -p SubState --value yuyu-node)" != running ]; }
	check "it stops" soon 90 stopped
	sleep 7
	check "and stays so" stopped
	check "asks first" run 1 "add --yes" uninstall
	check "uninstalls" run 0 "Uninstalled" uninstall --yes
	check "twice does no harm" run 0 "no node on this machine" uninstall --yes
	snapshot >/tmp/after
	ports >/tmp/ports-after
	if diff /tmp/before /tmp/after && diff /tmp/ports-before /tmp/ports-after; then ok "nothing left"; else no "nothing left"; fi

	echo " Updates turned off"
	check "installs without them" run 0 "does not update itself" "$(api code)" --no-auto-update
	check "says so" soon 10 says "$off"
	check "installing again leaves them off" run 0 "does not update itself" "$(api code)"
	check "in the settings too" same "$(setting)" off
	turn on
	check "their owner turns them on" soon 10 says "$idle"
	check "and off with an upgrade" run 0 "does not update itself" upgrade --no-auto-update
	check "which the node follows" soon 10 says "$off"
	turn on
	check "on again" soon 10 says "$idle"
	# systemd takes a setting with spaces around it.
	sed -i 's/^KETTU_RELAY_AUTO_UPDATE=.*/  KETTU_RELAY_AUTO_UPDATE = off/' $env_file
	systemctl restart yuyu-node
	check "and off in another spelling" soon 10 says "$off"
	check "which installing again leaves off too" run 0 "does not update itself" "$(api code)"
	check "uninstalls" run 0 "卸载好了" uninstall --yes --lang zh
}

# order <version> tells the node to switch to it.
order() { api "order?version=$1&switch=true"; }
# What earlier failures add to what the node says.
failed=
# stays <version> <the one it is told to take> <why it does not>
stays() {
	order "$2"
	soon 20 says "{\"launcher\":1,\"enabled\":true,${failed}\"problem\":{\"version\":\"$2\",\"reason\":\"$3\"}}" && goes_on "$1"
	stayed=$?
	api order
	return $stayed
}
# switches <version> <version before>
switches() {
	order "$1"
	is "a switch" soon 60 runs "$1" && goes_on "$1" &&
		is "the program from there" same "$(readlink "/proc/$(program_pid)/exe")" "$data/versions/$1/yuyu-relay"
}
# comes_back <version> <version that fails> <why>: it is tried, given up for the one before, and not
# tried again, though the node is still told to take it.
comes_back() {
	order "$2"
	failed="\"failed\":{\"version\":\"$2\",\"reason\":\"$3\"},"
	soon 90 says "{\"launcher\":1,\"enabled\":true,${failed}\"problem\":{\"version\":\"$2\",\"reason\":\"failed\"}}" && goes_on "$1"
	back=$?
	api order
	return $back
}
tries() { journalctl -u yuyu-node --no-pager | grep -c "starting $1, which is new here"; }
fetching() { [ -n "$(ls $data/staged/"$1"/*.tar.gz)" ]; }
told() { api held | grep -q told; }
killed_downloading() {
	order "$2"
	soon 20 fetching "$2" || return 1
	api order
	kill -9 "$(program_pid)"
	goes_on "$1" && soon 5 says "$idle" && [ ! -e $data/staged ]
}
killed_leaving() {
	api hold
	order "$2"
	soon 30 told || return 1
	api order
	kill -9 "$(program_pid)"
	goes_on "$1" && soon 5 says "$idle"
}
# killed <version> <command that names the process> kills it four times.
killed() {
	for _ in 1 2 3 4; do
		kill -9 "$($2)"
		goes_on "$1" || return 1
	done
	[ "$(pgrep -c -x yuyu-relay)" = 1 ]
}

part_update() {
	check "installs" run 0 "updates itself from now on" "$(api code)"
	first="$(port) $(pin)"
	check "says that it can update itself" soon 10 says "$idle"
	check "passes messages" goes_on 0.3.0

	echo " New versions that are not taken; 0.3.0 goes on"
	site=/test/site/download
	offer 0.4.0
	cp -R $site/v0.4.0 $site/v0.4.1
	printf 'x' >>$site/v0.4.1/SHA256SUMS
	check "wrong signature" stays 0.3.0 0.4.1 signature
	offer 0.7.0
	for f in $site/v0.7.0/*.tar.gz; do printf 'x' >>"$f"; done
	check "changed archive" stays 0.3.0 0.7.0 checksum
	cp -R /test/0.3.0/download/v0.3.0 $site/v0.4.2
	for f in $site/v0.4.2/*.tar.gz; do mv "$f" "$(echo "$f" | sed 's/relay-0\.3\.0/relay-0.4.2/')"; done
	check "an older one under a newer name" stays 0.3.0 0.4.2 checksum
	check "an older one" stays 0.3.0 0.2.9 not_newer
	check "one that is not there" stays 0.3.0 0.9.0 download
	offer 0.7.0
	api 'archives?end=cut'
	check "a download that is cut short" stays 0.3.0 0.7.0 download
	api 'archives?end=stall'
	check "killed during the download" killed_downloading 0.3.0 0.7.0
	api archives
	check "killed while its clients leave" killed_leaving 0.3.0 0.4.0
	check "no version was put in place" holds $data/versions ""

	echo " An update"
	api 'hold?leave=true'
	check "switches by itself, same port and certificate" switches 0.4.0
	check "had its clients leave first and cut none off" sh -c 'curl -fsS http://127.0.0.1:8080/control/held | grep "^left told"'
	check "runs as its user" theirs
	check "without any right of root's" confined
	check "is on trial" says '{"launcher":1,"enabled":true,"trial":true}'
	check "proves itself" soon 30 says "$idle"
	api order

	echo " Its owner turns updates off, and upgrades"
	turn off
	order 0.7.0
	sleep 4
	check "takes no orders" goes_on 0.4.0
	check "and says so" says "$off"
	api order
	publish 0.7.0
	check "install-node.sh upgrade" run 0 "Upgraded from 0.3.0 to 0.7.0" upgrade
	check "goes on" goes_on 0.7.0
	check "with the program beside the launcher" same "$(readlink "/proc/$(program_pid)/exe")" $bin/yuyu-relay
	check "and no other version left" holds $data/versions ""
	check "and updates still off" same "$(setting)" off
}

part_fail() {
	check "installs" run 0 "updates itself from now on" "$(api code)"
	first="$(port) $(pin)"
	offer 0.4.0
	check "switches by itself" switches 0.4.0
	check "proves itself" soon 30 says "$idle"
	api order

	echo " New versions that fail; 0.4.0 is back"
	offer 0.5.0
	check "one that ends as it starts" comes_back 0.4.0 0.5.0 exited
	check "after three tries" same "$(tries 0.5.0)" 3
	offer 0.5.1
	check "one that asks not to be started again" comes_back 0.4.0 0.5.1 stopped
	offer 0.6.0
	api 'refuse?version=0.6.0'
	check "one whose heartbeats are not taken" comes_back 0.4.0 0.6.0 no_heartbeat

	echo " And on"
	offer 0.7.0
	check "switches to one that works" switches 0.7.0
	for _ in 1 2 3 4; do
		systemctl restart yuyu-node
		sleep 1
	done
	check "being stopped while on trial is no failure" goes_on 0.7.0
	check "proves itself" soon 40 says "$idle"
	check "keeps the version before and no other" holds $data/versions "0.4.0 0.7.0"
	check "goes on when the program is killed" killed 0.7.0 program_pid
	check "and when the launcher is" killed 0.7.0 main_pid
	check "and gives up no version that worked" says "$idle"

	echo " Somebody stuffs the versions folder; the version that came with the launcher starts, and clears it"
	as_node sh -c 'cd /var/lib/yuyu-node/versions && seq 300000 | xargs touch && seq 5000 | sed "s/^/9.9./" | xargs mkdir'
	began=$(date +%s%N)
	systemctl restart yuyu-node
	soon 120 answers
	took=$((($(date +%s%N) - began) / 1000000))
	echo "        with 300000 names and 5000 versions in there, it answers after $took ms"
	check "within ten seconds" test $took -lt 10000
	check "in place of the newer one" goes_on 0.3.0
	check "the log has a line about it" same "$(journalctl -u yuyu-node --no-pager | grep -c 'more in it than a node puts there')" 1
	check "the folder is cleared" holds $data/versions ""
	check "and all of it deleted" soon 120 holds $data/trash ""
	failed=
	check "switches once more" switches 0.7.0
	check "proves itself" soon 40 says "$idle"
	api order

	echo " The folder cannot be cleared"
	(cd $data/versions && seq 100 | xargs touch)
	chown root $data/versions
	chmod 755 $data/versions
	systemctl restart yuyu-node
	check "0.3.0 again" goes_on 0.3.0
	pid=$(program_pid)
	api 'hold?leave=true'
	check "it says so, and does not switch" stays 0.3.0 0.7.0 blocked
	check "nor sends anybody away" sh -c 'curl -fsS http://127.0.0.1:8080/control/held | grep "^going [0-9]"'
	check "nor starts again" same "$(program_pid)" "$pid"
	chown yuyu-node $data/versions
	check "switches once it can" switches 0.7.0
}

# remount <options> changes the file system the node's data is on.
remount() { mount -o "remount,$1" $data; }

part_disk() {
	mkdir $data
	mount -t tmpfs -o size=200m tmpfs $data
	check "installs" run 0 "The node is running" "$(api code)"
	first="$(port) $(pin)"

	echo " Too little room; 0.3.0 goes on"
	offer 0.4.0
	remount size=60m
	check "for a download" stays 0.3.0 0.4.0 no_space
	remount size=200m
	api 'order?version=0.4.0'
	check "downloads once there is room" soon 20 says '{"launcher":1,"enabled":true,"ready":"0.4.0"}'
	# Not a byte is free.
	remount "size=$(($(df -k --output=used $data | tail -n 1)))k"
	check "for the switch" stays 0.3.0 0.4.0 no_space
	check "which leaves no half of it" sh -c '[ -z "$(ls -A /var/lib/yuyu-node/versions 2>/dev/null)" ]'
	remount size=200m
	check "switches once there is room" switches 0.4.0
	check "proves itself" soon 30 says "$idle"
	api order

	echo " No programs may run there; the version that came with the launcher goes on"
	remount noexec
	systemctl restart yuyu-node
	check "in place of the newer one" goes_on 0.3.0
	offer 0.7.0
	check "and takes no other" stays 0.3.0 0.7.0 cannot_run
	remount exec
	systemctl restart yuyu-node
	check "the newer one is back once they may" goes_on 0.4.0

	echo " Somebody stuffs the versions folder until there is no room for another file"
	as_node sh -c 'cd /var/lib/yuyu-node/versions && seq 100 | xargs touch'
	rm -rf $data/trash
	remount "nr_inodes=$(df --output=iused $data | tail -n 1 | tr -d ' ')"
	check "there is none" sh -c '! touch /var/lib/yuyu-node/another'
	systemctl restart yuyu-node
	check "0.3.0 is back" goes_on 0.3.0
	check "and clears the folder" soon 20 holds $data/versions ""
	check "to the last file" soon 20 holds $data/trash ""
	check "so it switches again" switches 0.7.0
}

confinement() {
	systemctl show yuyu-node -p User -p Group -p UMask -p CapabilityBoundingSet -p AmbientCapabilities -p NoNewPrivileges -p ProtectSystem -p ProtectHome \
		-p PrivateTmp -p PrivateDevices -p ProtectKernelTunables -p ProtectKernelModules -p ProtectControlGroups \
		-p RestrictNamespaces -p RestrictRealtime -p LockPersonality -p MemoryDenyWriteExecute -p ReadWritePaths -p Restart -p RestartUSec \
		-p RestartPreventExitStatus -p TimeoutStopUSec | sort
}

part_old() {
	for version in 0.2.2 0.2.5 0.2.8; do
		echo " From $version, as it was published"
		publish $version
		script=install-old.sh
		check "installs" run 0 "The node is running" "$(api code)"
		script=install.sh
		first="$(port) $(pin)"
		check "runs, and knows of no updates" says null
		check "passes messages" goes_on $version
		confinement >/tmp/confined-before
		if [ $version = 0.2.8 ]; then
			publish 0.5.0
			check "to one that does not start" run 1 "0.2.8 is back and running" upgrade
			check "is back as it was" goes_on 0.2.8
			check "but for its user's home" home_is /nonexistent
			check "without a launcher" holds $bin yuyu-relay
			check "cut short after the switch" cut_short 0.5.0
			publish 0.3.0
			# It goes on to 0.3.0 at once.
			check "comes back, then upgrades" run 0 "the version from before it is back" upgrade
		elif [ $version = 0.2.5 ]; then
			publish 0.3.0
			check "loses its terminal while the node is stopped" hung_up
			check "which starts all the same" soon 20 runs 0.3.0
			check "with another home for its user" home_is /nonexistent
			rm -r $unit.d
			systemctl daemon-reload
			check "comes back, then upgrades" run 0 "the version from before it is back" upgrade
		else
			publish 0.3.0
			check "upgrades" run 0 "Upgraded from $version to 0.3.0" upgrade
		fi
		check "same port and certificate" goes_on 0.3.0
		check "has the launcher" holds $bin "$both"
		check "says that it can update itself" soon 10 says "$idle"
		check "is told how to turn that off" same "$(setting)" on
		check "runs as its user" theirs
		check "limits in force" limited
		check "which leave it the network and no more" same "$(reaches 2>/dev/null)" inet
		check "a home that nobody can write in" home_is /nonexistent
		confinement >/tmp/confined-after
		if diff /tmp/confined-before /tmp/confined-after; then ok "confined as before"; else no "confined as before"; fi
		offer 0.4.0
		check "then updates by itself" switches 0.4.0
		api order
		check "uninstalls" run 0 "Uninstalled" uninstall --yes
	done

	echo " The script from before the launcher, with a release that has one"
	publish 0.3.0
	script=install-old.sh
	check "installs" run 0 "The node is running" "$(api code)"
	first="$(port) $(pin)"
	check "a node as they were" says null
	check "that passes messages" goes_on 0.3.0
	check "without a launcher" holds $bin yuyu-relay
	script=install.sh
	as_node sleep 1000 &
	check "which the new script upgrades, though it is the same version" run 0 "Upgraded from 0.3.0 to 0.3.0" upgrade
	check "same port and certificate" goes_on 0.3.0
	check "says that it can update itself" soon 10 says "$idle"
	check "but for its user's home, since something else runs as that user" home_is $data
	check "which it says" run 0 "The home of the user yuyu-node could not be changed" upgrade
	pkill -x -u yuyu-node sleep
	check "and changes once it can" run 0 "already the latest" upgrade
	check "to one that nobody can write in" home_is /nonexistent
	check "and the node goes on" goes_on 0.3.0
}

# What runs as the node's user, but not in its service.
outside() { ps -o cgroup= -u yuyu-node | grep -v '/yuyu-node\.service$'; }
planted() { outside | grep '/planted\.service$'; }
# Logs in with their key, as far as anybody can without a shell: to have connections forwarded.
log_in() {
	timeout 15 ssh -N -L 9999:127.0.0.1:8080 -i /root/theirs -o BatchMode=yes -o StrictHostKeyChecking=no \
		-o UserKnownHostsFile=/dev/null yuyu-node@127.0.0.1 2>&1
}
denied() { log_in | grep 'Permission denied'; }
# Has the service run what they put in place of the program.
taken() {
	rm -f $data/done
	systemctl daemon-reload
	systemctl restart yuyu-node
	soon 20 test -e $data/done
}

part_taken() {
	check "installs" run 0 "updates itself from now on" "$(api code)"
	check "users can have programs run without the service" loginctl list-users
	ssh-keygen -q -t ed25519 -N '' -f /root/theirs
	cp /root/theirs.pub /test/
	cat >/test/taken.sh <<'SH'
cd /var/lib/yuyu-node
mkdir -p .ssh .config/systemd/user/default.target.wants
cp /test/theirs.pub .ssh/authorized_keys
printf '[Service]\nExecStart=/bin/sleep 1000\n' >.config/systemd/user/planted.service
ln -sf ../planted.service .config/systemd/user/default.target.wants/
loginctl enable-linger yuyu-node
: >done
exec sleep 1000
SH
	mkdir $unit.d
	printf '[Service]\nExecStart=\nExecStart=/bin/sh /test/taken.sh\n' >$unit.d/taken.conf

	echo " Somebody has taken the program over"
	check "and does what they can" taken
	check "which leaves nothing that runs without the service" sh -c '[ -z "$(ls /var/lib/systemd/linger)" ]'
	check "nor lets them log in" denied
	check "and nothing runs outside of it" same "$(outside)" ""

	echo " The same with Unix sockets, and then with the data folder as the user's home"
	sed -i 's/^RestrictAddressFamilies=.*/& AF_UNIX/' $unit
	check "does what they can" taken
	check "which gets them out of the service" soon 10 outside
	loginctl disable-linger yuyu-node
	systemctl stop yuyu-node "user@$(id -u yuyu-node)"
	usermod --home $data yuyu-node
	log_in >/dev/null &
	check "or lets them log in" soon 10 curl -fsS http://127.0.0.1:9999/control/node
	check "and runs what they planted" soon 10 planted
}

. /etc/os-release
echo " -- $1: $PRETTY_NAME, $(systemctl --version | head -n 1), $(openssl version | cut -d ' ' -f 1,2), data on $(stat -f -c %T /var/lib)"
publish 0.3.0
/test/serve 127.0.0.1:8080 /test/site 2>/test/serve.log &
sleep 1
"part_$1"
if [ $bad = 1 ]; then
	echo "        the last of the node's log, and of the account service's:"
	journalctl -u yuyu-node --no-pager 2>/dev/null | tail -n 40 | cut -c 1-300 | sed 's/^/        /'
	tail -n 5 /test/serve.log | cut -c 1-300 | sed 's/^/        /'
fi
exit $bad
